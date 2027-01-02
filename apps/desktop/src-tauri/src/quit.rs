//! « Quitter » of the tray menu (spec reliable-reminders 7): a native warning when a reminder is
//! due within 24 hours. Every doubt lets the user leave: a busy database, a timeout, a lost task
//! or a dialog that cannot be shown close the application without warning (R-T13).
//!
//! Only the tray calls [`request`]: a Windows shutdown, the restart after a restoration and the
//! window close box never come through here.

use crate::data::validate::is_hidden_char;
use crate::net::targets::task_dialog::{Answer, Labels};
use crate::schedule::error::ScheduleError;
use crate::schedule::store::Imminent;
use crate::schedule::{self, SchedulerCtx, SchedulerState};
use crate::time::clock::{display_system_zone, Clock, SystemClock};
use jiff::tz::TimeZone;
use jiff::{civil, SignedDuration, Timestamp};
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager, Runtime};

/// An elapsed time, not a calendar day.
const WITHIN: SignedDuration = SignedDuration::from_hours(24);
/// Whole bound of the read, the wait for the gate included.
const READ_BOUND: Duration = Duration::from_secs(2);
/// A read still running after this long is stuck, as it is bounded by [`READ_BOUND`]: the next
/// click exits.
const STUCK_AFTER: Duration = Duration::from_secs(5);
const _: () = assert!(STUCK_AFTER.as_millis() > READ_BOUND.as_millis());
const TITLE_SHOWN_CHARS: usize = 80;

const DIALOG_TITLE: &str = "Quitter Homebase ?";
const STAY_NOTE: &str =
    "« Réduire » garde Homebase dans la zone de notification : les rappels continuent.";
/// « Réduire » is the safe button, so the default one.
const LABELS: Labels = Labels {
    proceed: "Quitter",
    stay: "Réduire",
};

const IDLE: u8 = 0;
const READING: u8 = 1;
const ASKING: u8 = 2;

/// Where the one « Quitter » in progress stands.
struct QuitState {
    step: AtomicU8,
    /// Monotonic time of the click that started the read, in milliseconds.
    reading_since_ms: AtomicU64,
}

/// What a click on « Quitter » does.
#[derive(Debug, PartialEq, Eq)]
enum Click {
    Start,
    Ignore,
    Exit,
}

impl QuitState {
    const fn new() -> Self {
        Self {
            step: AtomicU8::new(IDLE),
            reading_since_ms: AtomicU64::new(0),
        }
    }

    /// A second click is ignored during the read, unless the read is stuck; while the dialog is
    /// open, the user insists. `now` is a monotonic time. Clicks all come from the UI thread.
    fn click(&self, now: Duration) -> Click {
        let now_ms = u64::try_from(now.as_millis()).unwrap_or(u64::MAX);
        match self
            .step
            .compare_exchange(IDLE, READING, Ordering::SeqCst, Ordering::SeqCst)
        {
            Ok(_) => {
                self.reading_since_ms.store(now_ms, Ordering::SeqCst);
                Click::Start
            }
            Err(ASKING) => Click::Exit,
            Err(_) => {
                let since = self.reading_since_ms.load(Ordering::SeqCst);
                if u128::from(now_ms.saturating_sub(since)) > STUCK_AFTER.as_millis() {
                    Click::Exit
                } else {
                    Click::Ignore
                }
            }
        }
    }

    fn set(&self, value: u8) {
        self.step.store(value, Ordering::SeqCst);
    }
}

static STATE: QuitState = QuitState::new();

/// What « Quitter » does to the application.
trait QuitHost: Send + Sync {
    fn exit(&self);
    /// Hides the main window, as its close box does.
    fn hide_window(&self);
}

/// Blocking: called inside `spawn_blocking`.
trait QuitPrompt: Send + Sync {
    fn ask(&self, title: &str, body: &str) -> Answer;
}

struct AppHost<R: Runtime>(AppHandle<R>);

impl<R: Runtime> QuitHost for AppHost<R> {
    fn exit(&self) {
        self.0.exit(0);
    }

    fn hide_window(&self) {
        if let Some(window) = self.0.get_webview_window("main") {
            let _ = window.hide();
        }
    }
}

/// Task dialog without an owner window: it opens from any thread, so the tray menu and a Windows
/// shutdown keep working while it is open (R-T12).
#[cfg(all(windows, not(test)))]
struct NativeQuitPrompt;

#[cfg(all(windows, not(test)))]
impl QuitPrompt for NativeQuitPrompt {
    fn ask(&self, title: &str, body: &str) -> Answer {
        crate::net::targets::task_dialog::show(0, title, body, LABELS)
    }
}

/// Test stand-in: nothing in a test binary reaches the native dialog.
#[cfg(test)]
struct NativeQuitPrompt;

#[cfg(test)]
impl QuitPrompt for NativeQuitPrompt {
    fn ask(&self, _title: &str, _body: &str) -> Answer {
        Answer::Failed
    }
}

/// Tray entry « Quitter ». Returns at once: this runs on the UI thread.
pub fn request<R: Runtime>(app: &AppHandle<R>) {
    let ctx = app
        .try_state::<SchedulerState>()
        .map(|state| state.ctx.clone());
    let flow = Flow {
        ctx,
        host: Arc::new(AppHost(app.clone())),
        prompt: Arc::new(NativeQuitPrompt),
        system: display_system_zone(),
        read_bound: READ_BOUND,
    };
    start(&STATE, flow, SystemClock.monotonic());
}

#[derive(Clone)]
struct Flow {
    /// `None` if the scheduler never started: nothing to warn about.
    ctx: Option<Arc<SchedulerCtx>>,
    host: Arc<dyn QuitHost>,
    prompt: Arc<dyn QuitPrompt>,
    system: TimeZone,
    read_bound: Duration,
}

/// The task of the flow, `None` when the click was answered at once.
fn start(
    state: &'static QuitState,
    flow: Flow,
    now: Duration,
) -> Option<tauri::async_runtime::JoinHandle<()>> {
    match state.click(now) {
        Click::Ignore => None,
        Click::Exit => {
            flow.host.exit();
            None
        }
        Click::Start => Some(tauri::async_runtime::spawn(async move {
            let host = flow.host.clone();
            // A panic must not leave the state busy, which would swallow every later click.
            if tauri::async_runtime::spawn(run(state, flow)).await.is_err() {
                host.exit();
            }
        })),
    }
}

async fn run(state: &'static QuitState, flow: Flow) {
    let Some(ctx) = flow.ctx else {
        flow.host.exit();
        return;
    };
    let now = ctx.clock.now();
    let read = read_imminent(ctx, flow.read_bound).await;
    let imminent = match (next_step(&read), read) {
        (Step::Ask, Ok(Some(imminent))) => imminent,
        _ => {
            flow.host.exit();
            return;
        }
    };
    let (title, body) = quit_text(&imminent, now, &flow.system);
    state.set(ASKING);
    let prompt = flow.prompt;
    let answer = tauri::async_runtime::spawn_blocking(move || prompt.ask(&title, &body))
        .await
        .unwrap_or(Answer::Failed);
    match answer {
        Answer::Stay => {
            flow.host.hide_window();
            state.set(IDLE);
        }
        Answer::Proceed | Answer::Failed => flow.host.exit(),
    }
}

/// The read in its own task, so that the bound holds whatever the task does. The gate and the
/// connection are released when it ends, before any dialog.
async fn read_imminent(
    ctx: Arc<SchedulerCtx>,
    bound: Duration,
) -> Result<Option<Imminent>, ScheduleError> {
    let read = tauri::async_runtime::spawn(async move { schedule::imminent(&ctx, WITHIN).await });
    match tokio::time::timeout(bound, read).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err(ScheduleError::Database),
        Err(_) => Err(ScheduleError::Busy),
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Step {
    Exit,
    Ask,
}

fn next_step(read: &Result<Option<Imminent>, ScheduleError>) -> Step {
    match read {
        Ok(Some(_)) => Step::Ask,
        Ok(None) | Err(_) => Step::Exit,
    }
}

/// (title, body) of the warning. The reminder title is shown as plain text, on one line, cut.
fn quit_text(imminent: &Imminent, now: Timestamp, system: &TimeZone) -> (String, String) {
    let title = shown_title(&imminent.title);
    let when = when_text(imminent, now, system);
    let first = if imminent.count <= 1 {
        format!("Le rappel « {title} » est prévu {when}.")
    } else {
        format!(
            "{} rappels sont prévus dans les 24 prochaines heures. Le premier, « {title} », est \
             prévu {when}.",
            imminent.count
        )
    };
    let body = format!(
        "{first} Si vous quittez Homebase, vous ne serez pas prévenu à l'heure.\n\n{STAY_NOTE}"
    );
    (DIALOG_TITLE.to_owned(), body)
}

/// Invisible and control characters (a restored database may hold some) become spaces: a NUL
/// would otherwise make the dialog fail.
fn shown_title(raw: &str) -> String {
    let mut chars = raw.chars().map(|c| if is_hidden_char(c) { ' ' } else { c });
    let mut title: String = chars.by_ref().take(TITLE_SHOWN_CHARS).collect();
    if chars.next().is_some() {
        title.push('…');
    }
    title
}

/// « aujourd'hui à HH:MM », « demain à HH:MM » or « le JJ/MM à HH:MM », in the zone of the
/// reminder, with its city if it is not the one of the computer.
fn when_text(imminent: &Imminent, now: Timestamp, system: &TimeZone) -> String {
    // V7 guarantees the shape of the key; a vague wording rather than a panic otherwise.
    let Ok(nominal) = imminent.key.parse::<civil::DateTime>() else {
        return "dans les 24 prochaines heures".to_owned();
    };
    let time = format!("{:02}:{:02}", nominal.hour(), nominal.minute());
    let Ok(zone) = TimeZone::get(&imminent.time_zone) else {
        return format!("à {time}");
    };
    let today = zone.to_datetime(now).date();
    let date = nominal.date();
    let day = if date == today {
        "aujourd'hui".to_owned()
    } else if today.tomorrow().is_ok_and(|tomorrow| date == tomorrow) {
        "demain".to_owned()
    } else {
        format!("le {:02}/{:02}", date.day(), date.month())
    };
    let elsewhere = !system
        .iana_name()
        .is_some_and(|name| name.eq_ignore_ascii_case(&imminent.time_zone));
    if elsewhere {
        let name = imminent.time_zone.as_str();
        let city = name.rsplit('/').next().unwrap_or(name).replace('_', " ");
        format!("{day} à {time} ({city})")
    } else {
        format!("{day} à {time}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backup::sqlite::supported_schema_version;
    use crate::backup::test_support::{make_database, run as block_on};
    use crate::schedule::notifier::RecordingNotifier;
    use crate::schedule::reminder::ReminderRow;
    use crate::schedule::ring::Ring;
    use crate::schedule::ringer::RecordingRinger;
    use crate::schedule::store;
    use crate::schedule::worker::WakeSignal;
    use crate::time::clock::{Clock, FixedClock};
    use crate::time::formats::parse_instant;
    use std::path::Path;
    use std::sync::atomic::AtomicUsize;
    use std::sync::{mpsc, Mutex};
    use tempfile::TempDir;

    /// Monday 09:00 in Paris.
    const NOW: &str = "2026-11-16T08:00:00.000Z";
    const PARIS: &str = "Europe/Paris";

    fn at(s: &str) -> Timestamp {
        parse_instant(s).expect("instant")
    }

    fn zone(name: &str) -> TimeZone {
        TimeZone::get(name).expect("zone")
    }

    fn one(title: &str, key: &str, time_zone: &str) -> Imminent {
        Imminent {
            count: 1,
            title: title.to_owned(),
            time_zone: time_zone.to_owned(),
            key: key.to_owned(),
        }
    }

    fn body(imminent: &Imminent) -> String {
        quit_text(imminent, at(NOW), &zone(PARIS)).1
    }

    const NOTE: &str = "\n\n« Réduire » garde Homebase dans la zone de notification : les rappels \
                        continuent.";

    #[test]
    fn one_reminder_today_has_the_exact_text() {
        let (title, text) = quit_text(
            &one("Appeler Léa", "2026-11-16T18:30:00", PARIS),
            at(NOW),
            &zone(PARIS),
        );
        assert_eq!(title, "Quitter Homebase ?");
        assert_eq!(
            text,
            format!(
                "Le rappel « Appeler Léa » est prévu aujourd'hui à 18:30. Si vous quittez \
                 Homebase, vous ne serez pas prévenu à l'heure.{NOTE}"
            )
        );
    }

    #[test]
    fn several_reminders_name_the_first_one_and_the_total() {
        let mut several = one("Poubelles", "2026-11-17T07:05:00", PARIS);
        several.count = 3;
        assert_eq!(
            body(&several),
            format!(
                "3 rappels sont prévus dans les 24 prochaines heures. Le premier, « Poubelles », \
                 est prévu demain à 07:05. Si vous quittez Homebase, vous ne serez pas prévenu à \
                 l'heure.{NOTE}"
            )
        );
    }

    #[test]
    fn another_date_is_written_day_then_month() {
        // Overdue by more than a day and not handled yet.
        assert!(body(&one("a", "2026-11-03T09:00:00", PARIS)).contains("prévu le 03/11 à 09:00."));
    }

    #[test]
    fn another_zone_adds_its_city_and_compares_days_there() {
        // 03:00 on Monday in New York: its « tomorrow » is Tuesday.
        let text = body(&one("a", "2026-11-17T09:00:00", "America/New_York"));
        assert!(text.contains("prévu demain à 09:00 (New York)."), "{text}");
        // 17:00 on Monday in Tokyo; Tuesday 00:30 is tomorrow there.
        let text = body(&one("a", "2026-11-17T00:30:00", "Asia/Tokyo"));
        assert!(text.contains("prévu demain à 00:30 (Tokyo)."), "{text}");
        // At 08:00 UTC it is still Sunday 21:00 in Pago Pago: Monday is tomorrow.
        let text = body(&one("a", "2026-11-16T09:00:00", "Pacific/Pago_Pago"));
        assert!(text.contains("prévu demain à 09:00 (Pago Pago)."), "{text}");
        let text = body(&one("a", "2026-11-16T09:00:00", "America/Argentina/Salta"));
        assert!(text.contains("(Salta)."), "{text}");
    }

    #[test]
    fn an_unreadable_zone_leaves_the_time_alone() {
        let text = body(&one("a", "2026-11-17T09:05:00", "Nowhere/Nothing"));
        assert!(text.contains("est prévu à 09:05. Si"), "{text}");
    }

    #[test]
    fn a_long_title_is_cut_at_80_characters() {
        assert_eq!(shown_title(&"é".repeat(80)), "é".repeat(80));
        let cut = format!("{}…", "é".repeat(80));
        assert_eq!(shown_title(&"é".repeat(81)), cut);
        assert_eq!(shown_title(&"é".repeat(200)), cut);
        assert!(body(&one(&"é".repeat(200), "2026-11-16T10:00:00", PARIS))
            .contains(&format!("« {cut} »")));
    }

    #[test]
    fn invisible_characters_of_a_title_become_spaces() {
        assert_eq!(
            shown_title("a\0b\nc\rd\u{202E}e\u{2028}f\u{200B}g"),
            "a b c d e f g"
        );
        let text = body(&one("a\0b\nc", "2026-11-16T10:00:00", PARIS));
        assert!(text.contains("« a b c »"), "{text}");
        // What the task dialog would refuse.
        assert!(!text.contains('\0'));
        // Markup stays text: hyperlinks are never enabled in the dialog.
        assert_eq!(shown_title("<a href=\"x\">y</a>"), "<a href=\"x\">y</a>");
    }

    #[test]
    fn only_a_found_reminder_asks() {
        let found = Ok(Some(one("a", "2026-11-16T10:00:00", PARIS)));
        assert_eq!(next_step(&found), Step::Ask);
        assert_eq!(next_step(&Ok(None)), Step::Exit);
        assert_eq!(next_step(&Err(ScheduleError::Busy)), Step::Exit);
        assert_eq!(next_step(&Err(ScheduleError::Database)), Step::Exit);
    }

    #[test]
    fn a_second_click_is_ignored_while_reading_and_exits_while_asking() {
        let state = QuitState::new();
        assert_eq!(state.click(Duration::ZERO), Click::Start);
        assert_eq!(state.click(Duration::ZERO), Click::Ignore);
        assert_eq!(state.click(Duration::ZERO), Click::Ignore);
        state.set(ASKING);
        assert_eq!(state.click(Duration::ZERO), Click::Exit);
        state.set(IDLE);
        assert_eq!(state.click(Duration::ZERO), Click::Start);
    }

    #[test]
    fn a_read_stuck_for_more_than_five_seconds_lets_the_next_click_exit() {
        let state = QuitState::new();
        let began = Duration::from_secs(100);
        assert_eq!(state.click(began), Click::Start);
        assert_eq!(state.click(began + STUCK_AFTER), Click::Ignore);
        // An ignored click does not restart the count.
        let after = began + STUCK_AFTER + Duration::from_millis(1);
        assert_eq!(state.click(after), Click::Exit);
        // A new read counts from its own click.
        state.set(IDLE);
        assert_eq!(state.click(after), Click::Start);
        assert_eq!(state.click(after + STUCK_AFTER), Click::Ignore);
    }

    #[test]
    fn a_click_on_a_stuck_read_exits_the_application() {
        let (host, prompt) = (Arc::new(Host::default()), Prompt::new(Answer::Stay));
        let state = state();
        assert_eq!(state.click(Duration::ZERO), Click::Start);
        let late = Duration::from_secs(6);
        assert!(start(state, flow(None, &host, &prompt), late).is_none());
        assert_eq!((prompt.count(), host.seen()), (0, (1, 0)));
    }

    #[test]
    fn the_buttons_are_quit_then_the_safe_reduce() {
        assert_eq!((LABELS.proceed, LABELS.stay), ("Quitter", "Réduire"));
    }

    #[test]
    fn the_production_bounds_are_24_hours_and_2_seconds() {
        assert_eq!(WITHIN.as_secs(), 24 * 3600);
        assert_eq!(READ_BOUND, Duration::from_secs(2));
    }

    // ---- The whole flow, on a real database ----

    #[derive(Default)]
    struct Host {
        exits: AtomicUsize,
        hides: AtomicUsize,
        hide_panics: bool,
    }

    impl Host {
        fn seen(&self) -> (usize, usize) {
            (
                self.exits.load(Ordering::SeqCst),
                self.hides.load(Ordering::SeqCst),
            )
        }
    }

    impl QuitHost for Host {
        fn exit(&self) {
            self.exits.fetch_add(1, Ordering::SeqCst);
        }

        fn hide_window(&self) {
            assert!(!self.hide_panics, "hide");
            self.hides.fetch_add(1, Ordering::SeqCst);
        }
    }

    type Check = Box<dyn Fn() + Send + Sync>;

    struct Prompt {
        answer: Answer,
        asked: Mutex<Vec<(String, String)>>,
        while_open: Mutex<Option<Check>>,
    }

    impl Prompt {
        fn new(answer: Answer) -> Arc<Self> {
            Arc::new(Self {
                answer,
                asked: Mutex::new(Vec::new()),
                while_open: Mutex::new(None),
            })
        }

        fn count(&self) -> usize {
            self.asked.lock().expect("asked").len()
        }
    }

    impl QuitPrompt for Prompt {
        fn ask(&self, title: &str, body: &str) -> Answer {
            self.asked
                .lock()
                .expect("asked")
                .push((title.to_owned(), body.to_owned()));
            if let Some(check) = self.while_open.lock().expect("check").as_ref() {
                check();
            }
            self.answer
        }
    }

    struct PanicClock;

    impl Clock for PanicClock {
        fn now(&self) -> Timestamp {
            panic!("clock")
        }

        fn monotonic(&self) -> Duration {
            Duration::ZERO
        }
    }

    fn ctx(path: &Path, clock: Arc<dyn Clock>) -> Arc<SchedulerCtx> {
        Arc::new(SchedulerCtx {
            db: path.to_owned(),
            clock,
            notifier: Arc::new(RecordingNotifier::default()),
            ring: Ring::new(Arc::new(RecordingRinger::default())),
            gate: tokio::sync::Mutex::new(()),
            busy_timeout: Duration::from_secs(5),
            signal: WakeSignal::default(),
        })
    }

    /// A database holding one reminder due in ten minutes (`due`), or nothing.
    fn fixture(due: bool) -> (TempDir, Arc<SchedulerCtx>) {
        let dir = TempDir::new().expect("tmp");
        let path = dir.path().join("homebase.db");
        make_database(&path, supported_schema_version(), false);
        if due {
            let row = ReminderRow {
                id: "00000000-0000-4000-8000-000000000001".to_owned(),
                title: "Appeler Léa".to_owned(),
                start_local: "2026-11-16T09:10:00".to_owned(),
                time_zone: PARIS.to_owned(),
                rrule: None,
                exdates: "[]".to_owned(),
                enabled: true,
                next_fire_at: Some("2026-11-16T08:10:00.000Z".to_owned()),
                next_fire_key: Some("2026-11-16T09:10:00".to_owned()),
                habit_id: None,
                alarm: false,
                created_at: NOW.to_owned(),
                updated_at: NOW.to_owned(),
            };
            block_on(async {
                let mut conn = store::connect(&path).await.expect("connect");
                store::insert_reminder(&mut conn, &row)
                    .await
                    .expect("insert");
                store::close(conn).await;
            });
        }
        let ctx = ctx(&path, Arc::new(FixedClock::new(at(NOW))));
        (dir, ctx)
    }

    fn state() -> &'static QuitState {
        Box::leak(Box::new(QuitState::new()))
    }

    fn flow(ctx: Option<Arc<SchedulerCtx>>, host: &Arc<Host>, prompt: &Arc<Prompt>) -> Flow {
        Flow {
            ctx,
            host: host.clone(),
            prompt: prompt.clone(),
            system: zone(PARIS),
            read_bound: READ_BOUND,
        }
    }

    /// Clicks « Quitter » once and waits for the flow to end.
    fn quit(state: &'static QuitState, flow: Flow) {
        let task = start(state, flow, Duration::ZERO).expect("a started flow");
        tauri::async_runtime::block_on(task).expect("flow");
    }

    #[test]
    fn without_a_near_reminder_or_a_scheduler_it_exits_at_once() {
        let (_dir, empty) = fixture(false);
        for ctx in [Some(empty), None] {
            let (host, prompt) = (Arc::new(Host::default()), Prompt::new(Answer::Stay));
            quit(state(), flow(ctx, &host, &prompt));
            assert_eq!(host.seen(), (1, 0));
            assert_eq!(prompt.count(), 0);
        }
    }

    #[test]
    fn reduce_hides_the_window_and_frees_the_state() {
        let (_dir, ctx) = fixture(true);
        let (host, prompt) = (Arc::new(Host::default()), Prompt::new(Answer::Stay));
        let state = state();
        quit(state, flow(Some(ctx.clone()), &host, &prompt));
        assert_eq!(host.seen(), (0, 1));
        let (title, text) = prompt.asked.lock().expect("asked")[0].clone();
        assert_eq!(title, DIALOG_TITLE);
        assert!(
            text.contains("« Appeler Léa » est prévu aujourd'hui à 09:10."),
            "{text}"
        );
        // The next « Quitter » asks again.
        quit(state, flow(Some(ctx), &host, &prompt));
        assert_eq!((prompt.count(), host.seen()), (2, (0, 2)));
    }

    #[test]
    fn quit_and_a_dialog_that_cannot_be_shown_exit() {
        let (_dir, ctx) = fixture(true);
        for answer in [Answer::Proceed, Answer::Failed] {
            let (host, prompt) = (Arc::new(Host::default()), Prompt::new(answer));
            quit(state(), flow(Some(ctx.clone()), &host, &prompt));
            assert_eq!(host.seen(), (1, 0), "{answer:?}");
            assert_eq!(prompt.count(), 1);
        }
    }

    #[test]
    fn nothing_is_locked_while_the_dialog_is_open_and_a_second_click_exits() {
        let (_dir, ctx) = fixture(true);
        let (host, prompt) = (Arc::new(Host::default()), Prompt::new(Answer::Stay));
        let state = state();
        let (done, checked) = mpsc::channel();
        let seen = (ctx.clone(), flow(Some(ctx.clone()), &host, &prompt));
        *prompt.while_open.lock().expect("check") = Some(Box::new(move || {
            let (ctx, second) = &seen;
            // The gate is free for the scheduler, and no connection is left open on the database.
            assert!(ctx.gate.try_lock().is_ok());
            block_on(async {
                let mut conn = store::connect_with_timeout(&ctx.db, Duration::ZERO)
                    .await
                    .expect("connect");
                sqlx::raw_sql("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT")
                    .execute(&mut conn)
                    .await
                    .expect("exclusive");
                store::close(conn).await;
            });
            assert!(start(state, second.clone(), Duration::ZERO).is_none());
            done.send(()).expect("send");
        }));
        quit(state, flow(Some(ctx), &host, &prompt));
        // A panic in the check would turn into `Failed`, hence an exit without this message.
        checked.try_recv().expect("the checks ran to the end");
        // One exit by the second click; the dialog then answered « Réduire ».
        assert_eq!(host.seen(), (1, 1));
        assert_eq!(prompt.count(), 1);
        *prompt.while_open.lock().expect("check") = None;
    }

    #[test]
    fn a_second_click_during_the_read_is_ignored() {
        let (_dir, ctx) = fixture(true);
        let (host, prompt) = (Arc::new(Host::default()), Prompt::new(Answer::Stay));
        let state = state();
        let gate = ctx.gate.try_lock().expect("gate");
        let task = start(
            state,
            flow(Some(ctx.clone()), &host, &prompt),
            Duration::ZERO,
        )
        .expect("started");
        assert!(start(
            state,
            flow(Some(ctx.clone()), &host, &prompt),
            Duration::ZERO
        )
        .is_none());
        assert_eq!(host.seen(), (0, 0));
        drop(gate);
        tauri::async_runtime::block_on(task).expect("flow");
        assert_eq!((prompt.count(), host.seen()), (1, (0, 1)));
    }

    /// CA-24: the gate held by a pass, then the database held by a writer.
    #[test]
    fn a_locked_gate_or_database_exits_after_the_bound_without_a_dialog() {
        let (_dir, ctx) = fixture(true);
        let short = |host: &Arc<Host>, prompt: &Arc<Prompt>| Flow {
            read_bound: Duration::from_millis(300),
            ..flow(Some(ctx.clone()), host, prompt)
        };

        let (host, prompt) = (Arc::new(Host::default()), Prompt::new(Answer::Stay));
        let gate = ctx.gate.try_lock().expect("gate");
        quit(state(), short(&host, &prompt));
        assert_eq!((prompt.count(), host.seen()), (0, (1, 0)));
        drop(gate);

        let (host, prompt) = (Arc::new(Host::default()), Prompt::new(Answer::Stay));
        block_on(async {
            let mut writer = store::connect(&ctx.db).await.expect("connect");
            sqlx::raw_sql("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT")
                .execute(&mut writer)
                .await
                .expect("lock");
            let began = std::time::Instant::now();
            let task = start(state(), short(&host, &prompt), Duration::ZERO).expect("started");
            task.await.expect("flow");
            // Well under the 5 s busy timeout of the connection.
            assert!(began.elapsed() < Duration::from_secs(3));
            store::close(writer).await;
        });
        assert_eq!((prompt.count(), host.seen()), (0, (1, 0)));
    }

    #[test]
    fn a_lost_read_or_a_panic_of_the_flow_still_exits() {
        let (_dir, sound) = fixture(true);
        // The read task panics (its own clock read).
        let calls = Arc::new(AtomicUsize::new(0));
        struct SecondPanics(Arc<AtomicUsize>);
        impl Clock for SecondPanics {
            fn now(&self) -> Timestamp {
                assert_eq!(self.0.fetch_add(1, Ordering::SeqCst), 0, "clock");
                at(NOW)
            }
            fn monotonic(&self) -> Duration {
                Duration::ZERO
            }
        }
        for broken in [
            ctx(&sound.db, Arc::new(SecondPanics(calls))),
            // The flow itself panics before the read.
            ctx(&sound.db, Arc::new(PanicClock)),
        ] {
            let (host, prompt) = (Arc::new(Host::default()), Prompt::new(Answer::Stay));
            quit(state(), flow(Some(broken), &host, &prompt));
            assert_eq!((prompt.count(), host.seen()), (0, (1, 0)));
        }
        // And after the dialog.
        let host = Arc::new(Host {
            hide_panics: true,
            ..Host::default()
        });
        let prompt = Prompt::new(Answer::Stay);
        quit(state(), flow(Some(sound), &host, &prompt));
        assert_eq!(host.seen(), (1, 0));
    }

    #[test]
    fn a_dialog_that_panics_exits() {
        let (_dir, ctx) = fixture(true);
        let (host, prompt) = (Arc::new(Host::default()), Prompt::new(Answer::Stay));
        *prompt.while_open.lock().expect("check") = Some(Box::new(|| panic!("dialog")));
        let state = state();
        quit(state, flow(Some(ctx), &host, &prompt));
        assert_eq!(host.seen(), (1, 0));
    }
}
