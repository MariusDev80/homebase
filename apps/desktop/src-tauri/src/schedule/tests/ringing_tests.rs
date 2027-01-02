//! Ringing, pause and restart (spec timers-ringing, CA-T1 to CA-T5): the commands and the passes
//! on a real database, with `FixedClock` and a `RecordingRinger` (no test ever plays a sound).

use crate::backup::sqlite::supported_schema_version;
use crate::backup::test_support::{make_database, run};
use crate::schedule::commands::{
    acknowledge_session, create_reminder, delete_reminder, delete_session, history_sessions,
    mark_deliveries_seen, pause_session, restart_session, resume_session, running_sessions,
    start_session, stop_session, unseen_deliveries, update_reminder, MarkSeenDto,
    ReminderCreateDto, ReminderInputDto, SeenKeyDto, SessionDto, SessionStartDto,
};
use crate::schedule::error::ScheduleError;
use crate::schedule::notice::Toast;
use crate::schedule::notifier::RecordingNotifier;
use crate::schedule::ring::{Ring, RingEntry, RingItem};
use crate::schedule::ringer::{RecordingRinger, Ringer};
use crate::schedule::session::SessionKind;
use crate::schedule::store;
use crate::schedule::tick::{tick, Phase, TickReport};
use crate::schedule::worker::{capped_by_ring, WakeSignal};
use crate::schedule::{SchedulerCtx, RING_MAX, WAKE_MARGIN};
use crate::time::clock::FixedClock;
use crate::time::formats::{format_instant, parse_instant};
use jiff::{SignedDuration, Timestamp};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;
use tempfile::TempDir;

/// 09:00 in Paris (CET).
const NOW: &str = "2026-11-16T08:00:00.000Z";
const PARIS: &str = "Europe/Paris";
const MIN: i64 = 60;
const TEN_MIN_MS: i64 = 600_000;

fn entry(n: u32, max: Duration) -> RingEntry {
    RingEntry {
        item: RingItem::Session(uuid(n)),
        max,
    }
}

fn uuid(n: u32) -> String {
    format!("00000000-0000-4000-8000-{n:012x}")
}

fn at(s: &str) -> Timestamp {
    parse_instant(s).expect("instant")
}

fn later(seconds: i64) -> String {
    format_instant(
        at(NOW)
            .checked_add(SignedDuration::from_secs(seconds))
            .expect("add"),
    )
}

/// A recording ringer that also notes whether the gate was held at each start (the time limit
/// and the tray stop without it, by design).
#[derive(Default)]
struct GateRinger {
    inner: RecordingRinger,
    ctx: OnceLock<Weak<SchedulerCtx>>,
    outside_gate: Mutex<u32>,
}

impl GateRinger {
    fn check(&self) {
        if let Some(ctx) = self.ctx.get().and_then(Weak::upgrade) {
            if ctx.gate.try_lock().is_ok() {
                *self.outside_gate.lock().expect("lock") += 1;
            }
        }
    }
}

impl Ringer for GateRinger {
    fn start(&self) -> bool {
        self.check();
        self.inner.start()
    }

    fn stop(&self) {
        self.inner.stop();
    }
}

struct Fx {
    dir: Arc<TempDir>,
    ctx: Arc<SchedulerCtx>,
    clock: Arc<FixedClock>,
    notifier: Arc<RecordingNotifier>,
    ringer: Arc<GateRinger>,
}

impl Fx {
    fn new() -> Self {
        let dir = Arc::new(TempDir::new().expect("tmp"));
        make_database(
            &dir.path().join("homebase.db"),
            supported_schema_version(),
            false,
        );
        Self::on(dir, NOW)
    }

    /// A process on an existing database: nothing in memory.
    fn on(dir: Arc<TempDir>, now: &str) -> Self {
        let clock = Arc::new(FixedClock::new(at(now)));
        let notifier = Arc::new(RecordingNotifier::default());
        let ringer = Arc::new(GateRinger::default());
        let ctx = Arc::new(SchedulerCtx {
            db: dir.path().join("homebase.db"),
            clock: clock.clone(),
            notifier: notifier.clone(),
            ring: Ring::new(ringer.clone()),
            gate: tokio::sync::Mutex::new(()),
            busy_timeout: Duration::from_millis(200),
            signal: WakeSignal::default(),
        });
        ringer.ctx.set(Arc::downgrade(&ctx)).expect("once");
        Self {
            dir,
            ctx,
            clock,
            notifier,
            ringer,
        }
    }

    /// Sets the clock `seconds` after `NOW`.
    fn to(&self, seconds: i64) {
        self.clock.set(at(&later(seconds)));
    }

    fn starts(&self) -> usize {
        assert_eq!(*self.ringer.outside_gate.lock().expect("lock"), 0);
        self.ringer.inner.starts()
    }

    fn stops(&self) -> usize {
        assert_eq!(*self.ringer.outside_gate.lock().expect("lock"), 0);
        self.ringer.inner.stops()
    }

    fn playing(&self) -> bool {
        self.ringer.inner.is_playing()
    }

    fn toasts(&self) -> Vec<Toast> {
        self.notifier.shown.lock().expect("lock").clone()
    }

    async fn tick(&self) -> TickReport {
        tick(&self.ctx, Phase::Regular).await.expect("tick")
    }

    async fn start(&self, n: u32, kind: SessionKind, duration_ms: Option<i64>) -> SessionDto {
        start_session(&self.ctx, start_dto(n, kind, duration_ms))
            .await
            .expect("start")
    }

    async fn timer(&self, n: u32) -> SessionDto {
        self.start(n, SessionKind::Countdown, Some(TEN_MIN_MS))
            .await
    }

    async fn running(&self) -> Vec<SessionDto> {
        running_sessions(&self.ctx).await.expect("running")
    }

    async fn session(&self, n: u32) -> SessionDto {
        let mut all = self.running().await;
        all.extend(self.history().await);
        all.into_iter().find(|s| s.id == uuid(n)).expect("session")
    }

    async fn history(&self) -> Vec<SessionDto> {
        history_sessions(&self.ctx, None, 200)
            .await
            .expect("history")
    }

    /// A one-off alarm (or ordinary reminder) at 09:10 in Paris, ten minutes after `NOW`.
    async fn reminder(&self, n: u32, alarm: bool) {
        create_reminder(&self.ctx, reminder_dto(n, "2026-11-16T09:10:00", alarm))
            .await
            .expect("create");
    }

    async fn see(&self, n: u32) -> u64 {
        mark_deliveries_seen(
            &self.ctx,
            MarkSeenDto::One {
                reminder_id: uuid(n),
                occurrence_key: "2026-11-16T09:10:00".to_owned(),
            },
        )
        .await
        .expect("seen")
    }
}

fn start_dto(n: u32, kind: SessionKind, duration_ms: Option<i64>) -> SessionStartDto {
    SessionStartDto {
        id: uuid(n),
        kind,
        label: String::new(),
        duration_ms,
    }
}

fn reminder_dto(n: u32, start_local: &str, alarm: bool) -> ReminderCreateDto {
    ReminderCreateDto {
        id: uuid(n),
        title: format!("R{n}"),
        start_local: start_local.to_owned(),
        time_zone: PARIS.to_owned(),
        rrule: None,
        exdates: Vec::new(),
        enabled: true,
        alarm,
    }
}

/// Elapsed time of a finished or paused session (spec 3.2), in seconds.
fn elapsed_secs(s: &SessionDto) -> i64 {
    let end = s
        .ended_at
        .as_deref()
        .or(s.paused_at.as_deref())
        .expect("end");
    (at(end).duration_since(at(&s.started_at)).as_secs()) - s.paused_ms / 1000
}

// ---- CA-T1 ----

#[test]
fn several_items_ring_once_and_the_ring_stops_with_the_last_acknowledgement() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.timer(2).await;
        fx.reminder(3, true).await;
        assert_eq!(fx.starts(), 0);

        fx.to(10 * MIN);
        fx.tick().await;
        assert_eq!(fx.starts(), 1);
        assert_eq!(fx.toasts().len(), 3);
        // A later pass has nothing new: the ring is not restarted.
        fx.to(10 * MIN + 30);
        fx.tick().await;
        assert_eq!(fx.starts(), 1);

        let first = acknowledge_session(&fx.ctx, uuid(1)).await.expect("ack");
        assert!(!first.ringing);
        assert_eq!(first.end_reason.as_deref(), Some("completed"));
        assert_eq!(fx.see(3).await, 1);
        assert!(fx.playing());
        assert_eq!(fx.stops(), 0);
        acknowledge_session(&fx.ctx, uuid(2)).await.expect("ack");
        assert!(!fx.playing());
        assert_eq!(fx.stops(), 1);
    });
}

#[test]
fn a_pass_with_many_items_starts_one_ring_and_groups_the_toasts() {
    let fx = Fx::new();
    run(async {
        for n in 1..=5 {
            fx.timer(n).await;
        }
        fx.reminder(6, false).await;
        fx.to(10 * MIN);
        fx.tick().await;
        assert_eq!(fx.starts(), 1);
        let toasts = fx.toasts();
        assert_eq!(toasts.len(), 4);
        assert_eq!(toasts[3].title, "Homebase");
        assert_eq!(fx.ctx.ring.items().len(), 6);
    });
}

#[test]
fn ordinary_reminders_and_pomodoros_ring() {
    let fx = Fx::new();
    run(async {
        fx.reminder(1, false).await;
        fx.start(2, SessionKind::PomodoroWork, Some(TEN_MIN_MS))
            .await;
        fx.to(10 * MIN);
        fx.tick().await;
        assert_eq!(fx.starts(), 1);
        assert_eq!(fx.ctx.ring.items().len(), 2);
        assert_eq!(fx.toasts().len(), 2);
        // A pomodoro still never waits to be acknowledged.
        assert!(!fx.session(2).await.ringing);
        assert!(fx.running().await.is_empty());
    });
}

#[test]
fn a_command_that_settles_a_due_timer_starts_the_ring_under_the_gate() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.to(10 * MIN);
        fx.start(2, SessionKind::Stopwatch, None).await;
        assert_eq!(fx.starts(), 1);
        assert!(fx.session(1).await.ringing);
    });
}

// ---- CA-T2 and CA-T3: pause ----

#[test]
fn a_pause_pushes_the_end_back_and_nothing_rings_during_it() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.to(4 * MIN);
        let paused = pause_session(&fx.ctx, uuid(1)).await.expect("pause");
        assert_eq!(paused.paused_at.as_deref(), Some(later(4 * MIN).as_str()));
        assert_eq!(elapsed_secs(&paused), 4 * MIN);

        // Long after the former end: not due, and not the next deadline.
        fx.to(64 * MIN);
        let report = fx.tick().await;
        assert_eq!(report.sessions_completed, 0);
        assert_eq!(report.next_due, None);
        assert_eq!(fx.starts(), 0);
        assert!(fx.toasts().is_empty());

        let resumed = resume_session(&fx.ctx, uuid(1)).await.expect("resume");
        assert_eq!(resumed.paused_at, None);
        assert_eq!(resumed.paused_ms, 60 * MIN * 1000);
        assert_eq!(resumed.ends_at.as_deref(), Some(later(70 * MIN).as_str()));
        assert_eq!(fx.tick().await.next_due, Some(at(&later(70 * MIN))));

        fx.to(70 * MIN - 1);
        fx.tick().await;
        assert_eq!(fx.starts(), 0);
        fx.to(70 * MIN);
        fx.tick().await;
        assert_eq!(fx.starts(), 1);
        // The toast's planned duration leaves the pause out.
        assert_eq!(fx.toasts()[0].body, "Minuteur de 10 min");
    });
}

#[test]
fn pause_and_resume_are_idempotent_and_leave_finished_sessions_alone() {
    let fx = Fx::new();
    run(async {
        fx.start(1, SessionKind::Stopwatch, None).await;
        fx.to(MIN);
        let not_paused = resume_session(&fx.ctx, uuid(1)).await.expect("resume");
        assert_eq!(not_paused.paused_ms, 0);
        assert_eq!(not_paused.updated_at, NOW);
        let paused = pause_session(&fx.ctx, uuid(1)).await.expect("pause");
        let wakes = fx.ctx.signal.wake_count();
        fx.to(2 * MIN);
        let again = pause_session(&fx.ctx, uuid(1)).await.expect("again");
        assert_eq!(again.paused_at, paused.paused_at);
        assert_eq!(again.updated_at, paused.updated_at);
        assert_eq!(fx.ctx.signal.wake_count(), wakes);
        let resumed = resume_session(&fx.ctx, uuid(1)).await.expect("resume");
        assert_eq!((resumed.paused_ms, resumed.ends_at), (60_000, None));
        let twice = resume_session(&fx.ctx, uuid(1)).await.expect("twice");
        assert_eq!(twice.paused_ms, 60_000);

        let stopped = stop_session(&fx.ctx, uuid(1)).await.expect("stop");
        for result in [
            pause_session(&fx.ctx, uuid(1)).await,
            resume_session(&fx.ctx, uuid(1)).await,
        ] {
            let same = result.expect("finished");
            assert_eq!(same.ended_at, stopped.ended_at);
            assert_eq!(same.paused_at, None);
        }
    });
}

#[test]
fn a_stop_during_a_pause_leaves_the_pause_out_of_the_duration() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.start(2, SessionKind::Stopwatch, None).await;
        fx.to(4 * MIN);
        pause_session(&fx.ctx, uuid(1)).await.expect("pause");
        pause_session(&fx.ctx, uuid(2)).await.expect("pause");
        // Past the former end of the timer: it must be stopped, not completed.
        fx.to(64 * MIN);
        for n in [1, 2] {
            let stopped = stop_session(&fx.ctx, uuid(n)).await.expect("stop");
            assert_eq!(stopped.end_reason.as_deref(), Some("stopped"));
            assert_eq!(stopped.paused_at, None);
            assert_eq!(stopped.paused_ms, 60 * MIN * 1000);
            assert!(!stopped.ringing);
            assert_eq!(elapsed_secs(&stopped), 4 * MIN);
        }
        assert_eq!(fx.starts(), 0);
    });
}

#[test]
fn a_clock_set_back_during_a_pause_adds_nothing() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.to(4 * MIN);
        pause_session(&fx.ctx, uuid(1)).await.expect("pause");
        fx.to(-60 * MIN);
        let resumed = resume_session(&fx.ctx, uuid(1)).await.expect("resume");
        assert_eq!(resumed.paused_ms, 0);
        assert_eq!(resumed.ends_at.as_deref(), Some(later(10 * MIN).as_str()));
        // A pause asked before the start is dated at the start.
        let paused = pause_session(&fx.ctx, uuid(1)).await.expect("pause");
        assert_eq!(paused.paused_at.as_deref(), Some(NOW));
    });
}

// ---- restart, acknowledge ----

#[test]
fn restart_of_a_running_or_paused_timer_stops_it_and_starts_the_same_again() {
    let fx = Fx::new();
    run(async {
        start_session(
            &fx.ctx,
            SessionStartDto {
                label: "Thé".to_owned(),
                ..start_dto(1, SessionKind::Countdown, Some(TEN_MIN_MS))
            },
        )
        .await
        .expect("start");
        fx.to(4 * MIN);
        let second = restart_session(&fx.ctx, uuid(1), uuid(2))
            .await
            .expect("restart");
        assert_eq!(second.id, uuid(2));
        assert_eq!(second.label, "Thé");
        assert_eq!(second.ends_at.as_deref(), Some(later(14 * MIN).as_str()));
        let first = fx.session(1).await;
        assert_eq!(first.end_reason.as_deref(), Some("stopped"));
        assert_eq!(first.ended_at.as_deref(), Some(later(4 * MIN).as_str()));

        // Paused after one more minute, restarted an hour later: same planned duration.
        fx.to(5 * MIN);
        pause_session(&fx.ctx, uuid(2)).await.expect("pause");
        fx.to(65 * MIN);
        let third = restart_session(&fx.ctx, uuid(2), uuid(3))
            .await
            .expect("restart");
        assert_eq!(third.ends_at.as_deref(), Some(later(75 * MIN).as_str()));
        assert_eq!((third.paused_at, third.paused_ms), (None, 0));
        let second = fx.session(2).await;
        assert_eq!(second.end_reason.as_deref(), Some("stopped"));
        assert_eq!(elapsed_secs(&second), MIN);
        assert_eq!(fx.starts(), 0);
    });
}

#[test]
fn restart_of_a_ringing_timer_acknowledges_it_and_of_an_acknowledged_one_is_allowed() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.to(10 * MIN);
        fx.tick().await;
        let second = restart_session(&fx.ctx, uuid(1), uuid(2))
            .await
            .expect("restart");
        assert!(!fx.playing());
        assert!(!second.ringing);
        let first = fx.session(1).await;
        assert!(!first.ringing);
        assert_eq!(first.end_reason.as_deref(), Some("completed"));

        fx.to(11 * MIN);
        let third = restart_session(&fx.ctx, uuid(1), uuid(3))
            .await
            .expect("restart of an acknowledged timer");
        assert_eq!(third.ends_at.as_deref(), Some(later(21 * MIN).as_str()));
        // The finished one is not rewritten.
        assert_eq!(fx.session(1).await.updated_at, first.updated_at);
        assert_eq!(fx.running().await.len(), 2);
    });
}

#[test]
fn acknowledge_changes_only_a_ringing_session() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        let running = acknowledge_session(&fx.ctx, uuid(1))
            .await
            .expect("running");
        assert_eq!(running.ended_at, None);
        assert_eq!(running.updated_at, NOW);
        fx.to(10 * MIN);
        fx.tick().await;
        let done = acknowledge_session(&fx.ctx, uuid(1)).await.expect("ack");
        fx.to(11 * MIN);
        let again = acknowledge_session(&fx.ctx, uuid(1)).await.expect("again");
        assert_eq!(again.updated_at, done.updated_at);
        assert_eq!(fx.stops(), 1);
    });
}

#[test]
fn the_new_commands_refuse_bad_input() {
    let fx = Fx::new();
    run(async {
        fx.start(1, SessionKind::PomodoroWork, Some(TEN_MIN_MS))
            .await;
        fx.start(2, SessionKind::Stopwatch, None).await;
        fx.timer(3).await;
        let kind = ScheduleError::invalid("kind");
        assert_eq!(
            pause_session(&fx.ctx, uuid(1)).await.err(),
            Some(kind.clone())
        );
        assert_eq!(
            resume_session(&fx.ctx, uuid(1)).await.err(),
            Some(kind.clone())
        );
        for n in [1, 2] {
            assert_eq!(
                restart_session(&fx.ctx, uuid(n), uuid(9)).await.err(),
                Some(kind.clone())
            );
        }
        for result in [
            pause_session(&fx.ctx, uuid(8)).await,
            resume_session(&fx.ctx, uuid(8)).await,
            acknowledge_session(&fx.ctx, uuid(8)).await,
            restart_session(&fx.ctx, uuid(8), uuid(9)).await,
        ] {
            assert_eq!(result.err(), Some(ScheduleError::NotFound));
        }
        let bad = || "nope".to_owned();
        for result in [
            pause_session(&fx.ctx, bad()).await,
            resume_session(&fx.ctx, bad()).await,
            acknowledge_session(&fx.ctx, bad()).await,
            restart_session(&fx.ctx, bad(), uuid(9)).await,
        ] {
            assert_eq!(result.err(), Some(ScheduleError::invalid("id")));
        }
        assert_eq!(
            restart_session(&fx.ctx, uuid(3), bad()).await.err(),
            Some(ScheduleError::invalid("newId"))
        );
        // An id already taken: nothing is written, the old timer still runs.
        assert_eq!(
            restart_session(&fx.ctx, uuid(3), uuid(2)).await.err(),
            Some(ScheduleError::Conflict)
        );
        assert_eq!(fx.session(3).await.ended_at, None);
    });
}

#[test]
fn the_limit_of_twenty_counts_the_ringing_timers() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.to(10 * MIN);
        fx.tick().await;
        for n in 2..=20 {
            fx.start(n, SessionKind::Stopwatch, None).await;
        }
        assert_eq!(
            start_session(&fx.ctx, start_dto(21, SessionKind::Stopwatch, None))
                .await
                .err(),
            Some(ScheduleError::LimitReached)
        );
        // Restarting the ringing one does not go over the limit.
        restart_session(&fx.ctx, uuid(1), uuid(30))
            .await
            .expect("restart");
        assert_eq!(fx.running().await.len(), 20);
        // Restarting the now acknowledged one would.
        assert_eq!(
            restart_session(&fx.ctx, uuid(1), uuid(31)).await.err(),
            Some(ScheduleError::LimitReached)
        );
        assert_eq!(fx.running().await.len(), 20);
    });
}

#[test]
fn a_ringing_timer_stays_listed_and_out_of_the_history_until_acknowledged() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.to(10 * MIN);
        fx.tick().await;
        let listed = fx.running().await;
        assert_eq!(listed.len(), 1);
        assert!(listed[0].ringing);
        assert_eq!(listed[0].end_reason.as_deref(), Some("completed"));
        assert!(fx.history().await.is_empty());
        // Stopping what is over changes nothing.
        assert!(stop_session(&fx.ctx, uuid(1)).await.expect("stop").ringing);
        acknowledge_session(&fx.ctx, uuid(1)).await.expect("ack");
        assert!(fx.running().await.is_empty());
        assert_eq!(fx.history().await.len(), 1);
    });
}

#[test]
fn deleting_the_ringing_session_stops_the_ring() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.start(2, SessionKind::Stopwatch, None).await;
        fx.to(10 * MIN);
        fx.tick().await;
        assert!(delete_session(&fx.ctx, uuid(2)).await.expect("watch"));
        assert!(fx.playing());
        assert!(delete_session(&fx.ctx, uuid(1)).await.expect("timer"));
        assert!(!fx.playing());
    });
}

// ---- alarms ----

#[test]
fn an_alarm_rings_until_seen_or_deleted() {
    let fx = Fx::new();
    run(async {
        fx.reminder(1, true).await;
        fx.reminder(2, true).await;
        fx.to(10 * MIN);
        fx.tick().await;
        assert_eq!(fx.starts(), 1);
        let unseen = unseen_deliveries(&fx.ctx, 10).await.expect("unseen");
        assert!(unseen.iter().all(|d| d.alarm && d.outcome == "on_time"));
        assert_eq!(fx.see(1).await, 1);
        assert!(fx.playing());
        assert!(delete_reminder(&fx.ctx, uuid(2)).await.expect("delete"));
        assert!(!fx.playing());

        // A list stops it too.
        create_reminder(&fx.ctx, reminder_dto(3, "2026-11-16T09:20:00", true))
            .await
            .expect("create");
        fx.to(20 * MIN);
        fx.tick().await;
        assert!(fx.playing());
        let listed = MarkSeenDto::Many {
            items: vec![SeenKeyDto {
                reminder_id: uuid(3),
                occurrence_key: "2026-11-16T09:20:00".to_owned(),
            }],
        };
        assert_eq!(
            mark_deliveries_seen(&fx.ctx, listed).await.expect("many"),
            1
        );
        assert!(!fx.playing());
    });
}

#[test]
fn an_update_keeps_the_alarm_flag() {
    let fx = Fx::new();
    run(async {
        for (n, alarm) in [(1, true), (2, false)] {
            fx.reminder(n, alarm).await;
            let updated = update_reminder(
                &fx.ctx,
                uuid(n),
                ReminderInputDto {
                    title: "Nouveau".to_owned(),
                    start_local: "2026-11-16T09:30:00".to_owned(),
                    time_zone: PARIS.to_owned(),
                    rrule: None,
                    exdates: Vec::new(),
                    enabled: true,
                },
            )
            .await
            .expect("update");
            assert_eq!(updated.alarm, alarm);
        }
        fx.to(30 * MIN);
        fx.tick().await;
        assert_eq!(fx.starts(), 1);
        let unseen = unseen_deliveries(&fx.ctx, 10).await.expect("unseen");
        assert_eq!(unseen.iter().filter(|d| d.alarm).count(), 1);
    });
}

// ---- lateness and CA-T4 ----

#[test]
fn a_late_timer_or_alarm_waits_without_sound() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.reminder(2, true).await;
        fx.to(15 * MIN + 1);
        fx.tick().await;
        assert_eq!(fx.starts(), 0);
        assert!(fx.session(1).await.ringing);
        assert_eq!(fx.toasts().len(), 2);
    });
}

#[test]
fn a_timer_late_by_the_grace_delay_exactly_still_rings() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.to(15 * MIN);
        fx.tick().await;
        assert_eq!(fx.starts(), 1);
    });
}

#[test]
fn a_timer_older_than_the_catch_up_window_is_not_to_be_acknowledged() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.to(8 * 24 * 60 * MIN);
        fx.tick().await;
        assert!(!fx.session(1).await.ringing);
        assert!(fx.running().await.is_empty());
        assert_eq!(fx.starts(), 0);
    });
}

#[test]
fn after_a_restart_old_items_are_listed_silently_and_a_new_deadline_rings() {
    let first = Fx::new();
    run(async {
        first.timer(1).await;
        first.reminder(2, true).await;
        first
            .start(3, SessionKind::Countdown, Some(3_600_000))
            .await;
        first.to(10 * MIN);
        first.tick().await;
        assert_eq!(first.starts(), 1);

        let second = Fx::on(first.dir.clone(), &later(11 * MIN));
        tick(&second.ctx, Phase::Startup).await.expect("startup");
        assert_eq!(second.starts(), 0);
        assert!(second.toasts().is_empty());
        assert!(second.session(1).await.ringing);

        second.to(60 * MIN);
        second.tick().await;
        assert_eq!(second.starts(), 1);
        // The old, silent items do not prolong the new ring.
        acknowledge_session(&second.ctx, uuid(3))
            .await
            .expect("ack");
        assert!(!second.playing());
        assert!(second.session(1).await.ringing);
        assert_eq!(second.see(2).await, 1);
        assert_eq!(second.starts(), 1);
    });
}

// ---- time limit and items of the ring (T-D2, T-D8) ----

#[test]
fn a_ring_nobody_answers_stops_after_ten_minutes_and_the_rows_still_wait() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.reminder(2, true).await;
        fx.to(10 * MIN);
        fx.tick().await;
        let ended = fx.session(1).await;
        fx.to(20 * MIN - 1);
        fx.tick().await;
        assert!(fx.playing());
        fx.to(20 * MIN);
        fx.tick().await;
        assert!(!fx.playing());
        assert_eq!((fx.starts(), fx.stops()), (1, 1));
        let still = fx.session(1).await;
        assert!(still.ringing);
        assert_eq!(still.updated_at, ended.updated_at);
        assert_eq!(
            unseen_deliveries(&fx.ctx, 10).await.expect("unseen").len(),
            1
        );
        // Later passes and acknowledgements have nothing left to stop.
        fx.to(21 * MIN);
        fx.tick().await;
        acknowledge_session(&fx.ctx, uuid(1)).await.expect("ack");
        assert_eq!((fx.starts(), fx.stops()), (1, 1));
    });
}

#[test]
fn a_new_item_joins_the_ring_without_restarting_it_and_keeps_its_own_time() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.start(2, SessionKind::Countdown, Some(15 * 60_000)).await;
        fx.to(10 * MIN);
        fx.tick().await;
        fx.to(15 * MIN);
        fx.tick().await;
        assert_eq!((fx.starts(), fx.stops()), (1, 0));
        // The first item leaves at its own time, the second one plays on.
        fx.to(20 * MIN);
        fx.tick().await;
        assert!(fx.playing());
        assert_eq!(fx.ctx.ring.items(), [RingItem::Session(uuid(2))]);
        fx.to(25 * MIN - 1);
        fx.tick().await;
        assert!(fx.playing());
        fx.to(25 * MIN);
        fx.tick().await;
        assert!(!fx.playing());
        assert_eq!((fx.starts(), fx.stops()), (1, 1));
    });
}

#[test]
fn a_row_left_by_an_expired_ring_does_not_prolong_the_next_one() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.start(2, SessionKind::Countdown, Some(30 * 60_000)).await;
        fx.to(10 * MIN);
        fx.tick().await;
        fx.to(30 * MIN);
        fx.tick().await;
        assert_eq!(fx.starts(), 2);
        assert!(fx.playing());
        acknowledge_session(&fx.ctx, uuid(2)).await.expect("ack");
        assert!(!fx.playing());
        assert!(fx.session(1).await.ringing);
    });
}

#[test]
fn a_command_that_settles_after_the_limit_starts_a_fresh_ring() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.start(2, SessionKind::Countdown, Some(30 * 60_000)).await;
        fx.to(10 * MIN);
        fx.tick().await;
        // No pass in between: the command itself sees that the first ring is over.
        fx.to(30 * MIN);
        fx.start(3, SessionKind::Stopwatch, None).await;
        assert_eq!((fx.starts(), fx.stops()), (2, 1));
        acknowledge_session(&fx.ctx, uuid(2)).await.expect("ack");
        assert!(!fx.playing());
    });
}

#[test]
fn every_way_of_handling_the_items_of_the_ring_ends_it() {
    let fx = Fx::new();
    run(async {
        for n in 1..=3 {
            fx.timer(n).await;
        }
        fx.reminder(4, true).await;
        fx.reminder(5, true).await;
        fx.reminder(6, true).await;
        fx.to(10 * MIN);
        fx.tick().await;
        acknowledge_session(&fx.ctx, uuid(1)).await.expect("ack");
        restart_session(&fx.ctx, uuid(2), uuid(20))
            .await
            .expect("restart");
        assert!(delete_session(&fx.ctx, uuid(3)).await.expect("delete"));
        assert_eq!(fx.see(4).await, 1);
        assert!(delete_reminder(&fx.ctx, uuid(5)).await.expect("delete"));
        assert!(fx.playing());
        assert_eq!(fx.see_many(&[6]).await, 1);
        assert!(!fx.playing());
        assert_eq!((fx.starts(), fx.stops()), (1, 1));
    });
}

#[test]
fn the_tray_silence_forgets_the_ring_and_acknowledges_nothing() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.start(2, SessionKind::Countdown, Some(15 * 60_000)).await;
        fx.to(10 * MIN);
        fx.tick().await;
        // What `mute` does.
        fx.ctx.ring.silence();
        assert!(!fx.playing());
        assert!(fx.ctx.ring.items().is_empty());
        assert_eq!(fx.ctx.ring.time_left(fx.clock.as_ref()), None);
        assert!(fx.session(1).await.ringing);

        // A new item rings again, and alone decides when the ring stops.
        fx.to(15 * MIN);
        fx.tick().await;
        assert_eq!(fx.starts(), 2);
        acknowledge_session(&fx.ctx, uuid(2)).await.expect("ack");
        assert!(!fx.playing());
    });
}

#[test]
fn a_change_of_the_system_time_neither_cuts_nor_prolongs_the_ring() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.to(10 * MIN);
        fx.tick().await;
        for minutes in [-60, 180] {
            fx.clock.adjust(SignedDuration::from_mins(minutes));
            fx.tick().await;
            assert!(fx.playing());
        }
        fx.clock.advance(SignedDuration::from_secs(10 * MIN - 1));
        fx.tick().await;
        assert!(fx.playing());
        fx.clock.advance(SignedDuration::from_secs(1));
        fx.tick().await;
        assert!(!fx.playing());
    });
}

#[test]
fn a_silence_from_another_thread_never_leaves_a_sound_without_state() {
    let ringer = Arc::new(RecordingRinger::default());
    let ring = Ring::new(ringer.clone());
    let clock = FixedClock::new(at(NOW));
    for _ in 0..200 {
        std::thread::scope(|scope| {
            scope.spawn(|| ring.add(vec![entry(1, RING_MAX)], &clock));
            scope.spawn(|| ring.silence());
        });
        assert_eq!(ringer.is_playing(), !ring.items().is_empty());
    }
}

#[test]
fn acknowledging_again_still_stops_a_ring_left_behind() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.to(10 * MIN);
        fx.tick().await;
        acknowledge_session(&fx.ctx, uuid(1)).await.expect("ack");
        // What a failed check after the first acknowledgement would leave.
        let left = vec![entry(1, RING_MAX)];
        let gate = fx.ctx.gate.lock().await;
        fx.ctx.ring.add(left, fx.clock.as_ref());
        drop(gate);
        assert!(fx.playing());
        acknowledge_session(&fx.ctx, uuid(1)).await.expect("ack");
        assert!(!fx.playing());
    });
}

#[test]
fn a_failing_pass_still_ends_the_ring_at_its_limit() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.to(10 * MIN);
        fx.tick().await;
        std::fs::remove_file(&fx.ctx.db).expect("remove the database");
        fx.to(15 * MIN);
        assert!(tick(&fx.ctx, Phase::Regular).await.is_err());
        assert!(fx.playing());
        assert_eq!(
            fx.ctx.ring.time_left(fx.clock.as_ref()),
            Some(Duration::from_secs(300))
        );
        fx.to(20 * MIN);
        assert!(tick(&fx.ctx, Phase::Regular).await.is_err());
        assert!(!fx.playing());
    });
}

#[test]
fn the_scheduler_does_not_sleep_past_the_limit_of_the_ring() {
    let max = Duration::from_secs(30);
    assert_eq!(capped_by_ring(max, None), max);
    assert_eq!(capped_by_ring(max, Some(Duration::from_secs(600))), max);
    assert_eq!(
        capped_by_ring(max, Some(Duration::from_secs(3))),
        Duration::from_secs(3) + WAKE_MARGIN
    );
    assert_eq!(capped_by_ring(max, Some(Duration::ZERO)), WAKE_MARGIN);
}

// ---- reliable-reminders (redesign lot 2): what rings, how long, `rang` and the open lines ----

impl Fx {
    async fn sql(&self, sql: &str) {
        let mut conn = store::connect(&self.ctx.db).await.expect("connect");
        sqlx::raw_sql(sqlx::AssertSqlSafe(sql.to_owned()))
            .execute(&mut conn)
            .await
            .expect("sql");
        store::close(conn).await;
    }

    /// `(rang, alert_open)` of the deliveries of reminder `n`.
    async fn marks(&self, n: u32) -> Vec<(i64, i64)> {
        let mut conn = store::connect(&self.ctx.db).await.expect("connect");
        let rows = sqlx::query_as(
            "SELECT rang, alert_open FROM reminder_deliveries WHERE reminder_id = ?1 \
             ORDER BY occurrence_key",
        )
        .bind(uuid(n))
        .fetch_all(&mut conn)
        .await
        .expect("marks");
        store::close(conn).await;
        rows
    }

    /// Ids of the reminders and sessions whose line is open.
    async fn open_lines(&self) -> Vec<String> {
        let mut conn = store::connect(&self.ctx.db).await.expect("connect");
        let rows = sqlx::query_scalar(
            "SELECT reminder_id FROM reminder_deliveries WHERE alert_open = 1 \
             UNION ALL SELECT id FROM time_sessions WHERE alert_open = 1 ORDER BY 1",
        )
        .fetch_all(&mut conn)
        .await
        .expect("lines");
        store::close(conn).await;
        rows
    }

    async fn mute(&self, value: &str) {
        self.sql(&format!(
            "INSERT OR REPLACE INTO settings (key, value, created_at, updated_at) \
             VALUES ('sound.muted', '{value}', '{NOW}', '{NOW}')"
        ))
        .await;
    }

    async fn see_many(&self, ns: &[u32]) -> u64 {
        mark_deliveries_seen(&self.ctx, many(ns))
            .await
            .expect("seen")
    }
}

const KEY_0910: &str = "2026-11-16T09:10:00";

fn many(ns: &[u32]) -> MarkSeenDto {
    MarkSeenDto::Many {
        items: ns
            .iter()
            .map(|n| SeenKeyDto {
                reminder_id: uuid(*n),
                occurrence_key: KEY_0910.to_owned(),
            })
            .collect(),
    }
}

/// Every kind but the habit (`habit_commands_tests`), each due ten minutes after `NOW`.
#[derive(Debug, Clone, Copy)]
enum Kind {
    Reminder,
    Alarm,
    Session(SessionKind),
}

const KINDS: [Kind; 6] = [
    Kind::Reminder,
    Kind::Alarm,
    Kind::Session(SessionKind::Countdown),
    Kind::Session(SessionKind::PomodoroWork),
    Kind::Session(SessionKind::PomodoroShortBreak),
    Kind::Session(SessionKind::PomodoroLongBreak),
];

async fn due_in_ten_minutes(fx: &Fx, n: u32, kind: Kind) {
    match kind {
        Kind::Reminder => fx.reminder(n, false).await,
        Kind::Alarm => fx.reminder(n, true).await,
        Kind::Session(kind) => {
            fx.start(n, kind, Some(TEN_MIN_MS)).await;
        }
    }
}

/// CA-1.
#[test]
fn every_item_rings_on_time_and_up_to_five_minutes_late() {
    for kind in KINDS {
        for (late, starts) in [(0, 1), (5 * MIN, 1), (5 * MIN + 1, 0)] {
            let fx = Fx::new();
            run(async {
                due_in_ten_minutes(&fx, 1, kind).await;
                fx.to(10 * MIN + late);
                fx.tick().await;
                assert_eq!(fx.starts(), starts, "{kind:?} {late}");
                // Late or not, the line is there.
                assert_eq!(fx.open_lines().await, [uuid(1)], "{kind:?} {late}");
            });
        }
    }
}

/// CA-2.
#[test]
fn every_item_alone_stops_at_its_own_limit() {
    for kind in KINDS {
        let limit = match kind {
            Kind::Alarm | Kind::Session(SessionKind::Countdown) => 10 * MIN,
            _ => MIN,
        };
        let fx = Fx::new();
        run(async {
            due_in_ten_minutes(&fx, 1, kind).await;
            fx.to(10 * MIN);
            fx.tick().await;
            fx.to(10 * MIN + limit - 1);
            fx.tick().await;
            assert!(fx.playing(), "{kind:?}");
            fx.to(10 * MIN + limit);
            fx.tick().await;
            assert!(!fx.playing(), "{kind:?}");
            assert_eq!((fx.starts(), fx.stops()), (1, 1), "{kind:?}");
            assert_eq!(fx.open_lines().await, [uuid(1)], "the line stays");
        });
    }
}

/// CA-3, the reminder second.
#[test]
fn a_reminder_leaving_the_ring_does_not_stop_the_timer() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        create_reminder(&fx.ctx, reminder_dto(2, "2026-11-16T09:13:00", false))
            .await
            .expect("create");
        fx.to(10 * MIN);
        fx.tick().await;
        fx.to(13 * MIN);
        fx.tick().await;
        assert_eq!(fx.ctx.ring.items().len(), 2);
        // The thread wakes at the first deadline.
        assert_eq!(
            fx.ctx.ring.time_left(fx.clock.as_ref()),
            Some(Duration::from_secs(60))
        );
        fx.to(14 * MIN);
        fx.tick().await;
        assert_eq!(fx.ctx.ring.items(), [RingItem::Session(uuid(1))]);
        fx.to(20 * MIN - 1);
        fx.tick().await;
        assert!(fx.playing());
        fx.to(20 * MIN);
        fx.tick().await;
        assert!(!fx.playing());
        assert_eq!((fx.starts(), fx.stops()), (1, 1));
    });
}

/// CA-3, the reminder first.
#[test]
fn a_timer_joining_a_reminder_plays_for_its_own_ten_minutes() {
    let fx = Fx::new();
    run(async {
        fx.reminder(1, false).await;
        fx.start(2, SessionKind::Countdown, Some(10 * 60_000 + 30_000))
            .await;
        fx.to(10 * MIN);
        fx.tick().await;
        fx.to(10 * MIN + 30);
        fx.tick().await;
        fx.to(11 * MIN);
        fx.tick().await;
        assert!(fx.playing());
        fx.to(20 * MIN + 29);
        fx.tick().await;
        assert!(fx.playing());
        fx.to(20 * MIN + 30);
        fx.tick().await;
        assert!(!fx.playing());
        assert_eq!((fx.starts(), fx.stops()), (1, 1));
    });
}

/// CA-4 (the habit check is in `habit_commands_tests`).
#[test]
fn only_a_new_phase_silences_a_ringing_pomodoro() {
    let fx = Fx::new();
    run(async {
        fx.start(1, SessionKind::PomodoroWork, Some(TEN_MIN_MS))
            .await;
        fx.reminder(2, false).await;
        fx.to(10 * MIN);
        fx.tick().await;
        assert_eq!(fx.see(2).await, 1);
        assert!(fx.playing());
        assert_eq!(fx.ctx.ring.items(), [RingItem::Session(uuid(1))]);

        // A countdown is not a phase.
        fx.timer(3).await;
        assert!(fx.playing());

        // A refused start changes nothing.
        for n in 100..119 {
            fx.start(n, SessionKind::Stopwatch, None).await;
        }
        assert_eq!(
            start_session(
                &fx.ctx,
                start_dto(4, SessionKind::PomodoroShortBreak, Some(300_000))
            )
            .await
            .err(),
            Some(ScheduleError::LimitReached)
        );
        assert!(fx.playing());
        assert_eq!(fx.open_lines().await, [uuid(1)]);

        stop_session(&fx.ctx, uuid(100)).await.expect("stop");
        fx.start(4, SessionKind::PomodoroShortBreak, Some(300_000))
            .await;
        assert!(!fx.playing());
        assert!(fx.open_lines().await.is_empty());
    });
}

/// CA-5 and CA-7 side of the scheduler.
#[test]
fn rang_records_that_the_sound_was_played() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.reminder(2, false).await;
        create_reminder(&fx.ctx, reminder_dto(3, "2026-11-16T09:10:30", false))
            .await
            .expect("create");
        fx.to(10 * MIN);
        fx.tick().await;
        assert_eq!(fx.marks(2).await, [(1, 1)]);
        // Already playing: no new start, and the sound is heard.
        fx.ringer.inner.set_failing(true);
        fx.to(10 * MIN + 30);
        fx.tick().await;
        assert_eq!(fx.starts(), 1);
        assert_eq!(fx.marks(3).await, [(1, 1)]);
        let unseen = unseen_deliveries(&fx.ctx, 10).await.expect("unseen");
        assert!(unseen.iter().all(|d| d.rang));
    });
}

#[test]
fn a_late_reminder_has_not_rung() {
    let fx = Fx::new();
    run(async {
        fx.reminder(1, false).await;
        fx.to(15 * MIN + 1);
        fx.tick().await;
        assert_eq!(fx.marks(1).await, [(0, 1)]);
        assert!(!unseen_deliveries(&fx.ctx, 10).await.expect("unseen")[0].rang);
    });
}

/// CA-5.
#[test]
fn a_sound_that_cannot_start_leaves_no_state_and_the_next_item_tries_again() {
    let fx = Fx::new();
    run(async {
        fx.reminder(1, false).await;
        create_reminder(&fx.ctx, reminder_dto(2, "2026-11-16T09:11:00", false))
            .await
            .expect("create");
        fx.ringer.inner.set_failing(true);
        fx.to(10 * MIN);
        fx.tick().await;
        assert_eq!(fx.starts(), 1);
        assert!(fx.ctx.ring.items().is_empty());
        assert_eq!(fx.marks(1).await, [(0, 1)]);

        fx.ringer.inner.set_failing(false);
        fx.to(11 * MIN);
        fx.tick().await;
        assert_eq!(fx.starts(), 2);
        assert_eq!(fx.marks(2).await, [(1, 1)]);
        assert_eq!(fx.marks(1).await, [(0, 1)]);
    });
}

/// CA-5.
#[test]
fn a_failing_write_of_rang_lets_the_sound_play() {
    let fx = Fx::new();
    run(async {
        fx.reminder(1, false).await;
        fx.sql(
            "CREATE TRIGGER no_rang BEFORE UPDATE OF rang ON reminder_deliveries \
             BEGIN SELECT RAISE(ABORT, 'no'); END",
        )
        .await;
        fx.to(10 * MIN);
        fx.tick().await;
        assert!(fx.playing());
        assert_eq!(fx.marks(1).await, [(0, 1)]);
    });
}

/// CA-5: the rules of the ring itself.
#[test]
fn the_ring_ignores_an_empty_list_and_never_stops_what_does_not_ring() {
    let ringer = Arc::new(RecordingRinger::default());
    let ring = Ring::new(ringer.clone());
    let clock = FixedClock::new(at(NOW));
    assert!(!ring.add(Vec::new(), &clock));
    ring.forget(&[RingItem::Session(uuid(1))]);
    ring.expire(&clock);
    assert_eq!((ringer.starts(), ringer.stops()), (0, 0));

    assert!(ring.add(vec![entry(1, RING_MAX)], &clock));
    assert!(ring.add(vec![entry(2, Duration::from_secs(60))], &clock));
    clock.advance(SignedDuration::from_secs(40));
    let mut active = ring.active(&clock);
    active.sort_by_key(|(_, left)| *left);
    assert_eq!(
        active,
        [
            (RingItem::Session(uuid(2)), Duration::from_secs(20)),
            (RingItem::Session(uuid(1)), Duration::from_secs(560)),
        ]
    );
    clock.advance(SignedDuration::from_secs(20));
    assert_eq!(ring.active(&clock).len(), 1);
    // An item already there is replaced.
    assert!(ring.add(vec![entry(1, Duration::from_secs(5))], &clock));
    assert_eq!(ring.time_left(&clock), Some(Duration::from_secs(5)));
    assert_eq!((ringer.starts(), ringer.stops()), (1, 0));
    // An expired ring is stopped before it starts again.
    clock.advance(SignedDuration::from_secs(5));
    assert!(ring.add(vec![entry(3, Duration::from_secs(5))], &clock));
    assert_eq!((ringer.starts(), ringer.stops()), (2, 1));
}

/// CA-8.
#[test]
fn no_notification_asks_for_a_sound() {
    assert!(!include_str!("../notifier.rs").contains(".sound("));
}

/// CA-9, CA-10 (nothing is replayed) and CA-32.
#[test]
fn muted_nothing_starts_and_every_item_still_opens_its_line() {
    let fx = Fx::new();
    run(async {
        fx.mute("true").await;
        fx.timer(1).await;
        fx.reminder(2, false).await;
        fx.start(3, SessionKind::PomodoroWork, Some(TEN_MIN_MS))
            .await;
        fx.to(10 * MIN);
        fx.tick().await;
        assert_eq!(fx.starts(), 0);
        assert!(fx.ctx.ring.items().is_empty());
        assert_eq!(fx.open_lines().await, [uuid(1), uuid(2), uuid(3)]);
        assert_eq!(fx.marks(2).await, [(0, 1)]);
        assert!(fx.session(1).await.ringing);
        assert_eq!(fx.toasts().len(), 3);

        fx.mute("false").await;
        fx.to(10 * MIN + 30);
        fx.tick().await;
        assert_eq!(fx.starts(), 0);
    });
}

/// CA-11.
#[test]
fn anything_but_true_rings() {
    for value in [Some("false"), Some("1"), Some("\"true\""), None] {
        let fx = Fx::new();
        run(async {
            if let Some(value) = value {
                fx.mute(value).await;
            }
            fx.reminder(1, false).await;
            fx.to(10 * MIN);
            fx.tick().await;
            assert_eq!(fx.starts(), 1, "{value:?}");
        });
    }
}

/// CA-11.
#[test]
fn an_unreadable_mute_rings() {
    let fx = Fx::new();
    run(async {
        fx.mute("true").await;
        fx.reminder(1, false).await;
        fx.sql("ALTER TABLE settings RENAME TO gone").await;
        fx.to(10 * MIN);
        fx.tick().await;
        assert_eq!(fx.starts(), 1);
    });
}

/// CA-19.
#[test]
fn a_reminder_that_fell_while_the_app_was_closed_has_not_rung() {
    let first = Fx::new();
    run(async {
        create_reminder(&first.ctx, reminder_dto(1, "2026-11-16T10:00:00", false))
            .await
            .expect("create");
        let second = Fx::on(first.dir.clone(), &later(2 * 60 * MIN));
        tick(&second.ctx, Phase::Startup).await.expect("startup");
        assert_eq!(second.starts(), 0);
        let unseen = unseen_deliveries(&second.ctx, 10).await.expect("unseen");
        assert_eq!(unseen[0].outcome, "late");
        assert!(!unseen[0].rang);
        assert_eq!(second.marks(1).await, [(0, 1)]);
    });
}

/// CA-36.
#[test]
fn open_lines_survive_a_restart_and_nothing_rings_again() {
    let first = Fx::new();
    run(async {
        first.timer(1).await;
        first.reminder(2, false).await;
        first.reminder(3, false).await;
        first
            .start(4, SessionKind::PomodoroWork, Some(TEN_MIN_MS))
            .await;
        first.to(10 * MIN);
        first.tick().await;
        first.see(3).await;
        assert!(first.playing());

        // The process is gone while it rings.
        let second = Fx::on(first.dir.clone(), &later(11 * MIN));
        tick(&second.ctx, Phase::Startup).await.expect("startup");
        assert_eq!(second.starts(), 0);
        assert_eq!(second.open_lines().await, [uuid(1), uuid(2), uuid(4)]);
        assert_eq!(second.marks(2).await, [(1, 1)]);
    });
}

/// CA-35: every way of handling an item closes its line at once (habits apart).
#[test]
fn handling_an_item_closes_its_line() {
    let fx = Fx::new();
    run(async {
        for n in 1..=3 {
            fx.timer(n).await;
        }
        for n in 4..=8 {
            fx.reminder(n, false).await;
        }
        fx.start(9, SessionKind::PomodoroWork, Some(TEN_MIN_MS))
            .await;
        fx.to(10 * MIN);
        fx.tick().await;
        let mut open: Vec<u32> = (1..=9).collect();
        let lines = |open: &[u32]| open.iter().map(|n| uuid(*n)).collect::<Vec<_>>();
        assert_eq!(fx.open_lines().await, lines(&open));

        acknowledge_session(&fx.ctx, uuid(1)).await.expect("ack");
        restart_session(&fx.ctx, uuid(2), uuid(20))
            .await
            .expect("restart");
        delete_session(&fx.ctx, uuid(3)).await.expect("delete");
        assert_eq!(fx.see(4).await, 1);
        assert_eq!(fx.see_many(&[5, 6]).await, 2);
        delete_reminder(&fx.ctx, uuid(7)).await.expect("delete");
        fx.start(10, SessionKind::PomodoroShortBreak, Some(300_000))
            .await;
        open = vec![8];
        assert_eq!(fx.open_lines().await, lines(&open));
        assert_eq!(fx.ctx.ring.items().len(), 1);
        assert_eq!(fx.see_many(&[8]).await, 1);
        assert!(fx.open_lines().await.is_empty());
        assert!(!fx.playing());
    });
}

/// CA-40.
#[test]
fn a_session_older_than_seven_days_opens_no_line() {
    for kind in [SessionKind::Countdown, SessionKind::PomodoroWork] {
        for (extra, open) in [(0, 1), (1, 0)] {
            let fx = Fx::new();
            run(async {
                fx.start(1, kind, Some(TEN_MIN_MS)).await;
                fx.to(10 * MIN + 7 * 24 * 60 * MIN + extra);
                fx.tick().await;
                assert_eq!(fx.open_lines().await.len(), open, "{kind:?} {extra}");
                assert_eq!(fx.starts(), 0);
            });
        }
    }
}

/// CA-20: "all seen" of one section leaves the rest alone.
#[test]
fn a_list_marks_only_what_it_names() {
    let fx = Fx::new();
    run(async {
        for n in 1..=3 {
            fx.reminder(n, false).await;
        }
        fx.to(10 * MIN);
        fx.tick().await;
        assert_eq!(fx.see_many(&[1, 2]).await, 2);
        let unseen = unseen_deliveries(&fx.ctx, 10).await.expect("unseen");
        assert_eq!(unseen.len(), 1);
        assert_eq!(unseen[0].reminder_id, uuid(3));
        // Already seen or unknown: ignored.
        assert_eq!(fx.see_many(&[1, 99, 3]).await, 1);
    });
}

/// CA-21.
#[test]
fn a_list_of_seen_items_is_bounded_and_refused_as_a_whole() {
    let fx = Fx::new();
    run(async {
        fx.reminder(1, false).await;
        fx.to(10 * MIN);
        fx.tick().await;
        let good = || SeenKeyDto {
            reminder_id: uuid(1),
            occurrence_key: KEY_0910.to_owned(),
        };
        let refused = [
            (Vec::new(), "items"),
            ((0..201).map(|_| good()).collect(), "items"),
            (
                vec![
                    good(),
                    SeenKeyDto {
                        reminder_id: "nope".to_owned(),
                        occurrence_key: KEY_0910.to_owned(),
                    },
                ],
                "reminderId",
            ),
            (
                vec![
                    good(),
                    SeenKeyDto {
                        reminder_id: uuid(1),
                        occurrence_key: "tomorrow".to_owned(),
                    },
                ],
                "occurrenceKey",
            ),
        ];
        for (items, field) in refused {
            assert_eq!(
                mark_deliveries_seen(&fx.ctx, MarkSeenDto::Many { items })
                    .await
                    .err(),
                Some(ScheduleError::invalid(field))
            );
        }
        assert_eq!(fx.open_lines().await, [uuid(1)]);
        assert_eq!(
            mark_deliveries_seen(
                &fx.ctx,
                MarkSeenDto::Many {
                    items: (0..200).map(|_| good()).collect()
                }
            )
            .await
            .expect("200"),
            1
        );
    });
}

#[test]
fn the_list_of_seen_items_refuses_unknown_fields() {
    let item = r#"{"reminderId":"a","occurrenceKey":"b"}"#;
    let parse = |text: String| serde_json::from_str::<MarkSeenDto>(&text);
    assert!(parse(format!(r#"{{"kind":"many","items":[{item}]}}"#)).is_ok());
    assert!(parse(format!(r#"{{"kind":"many","items":[{item}],"x":1}}"#)).is_err());
    assert!(parse(
        r#"{"kind":"many","items":[{"reminderId":"a","occurrenceKey":"b","x":1}]}"#.to_owned()
    )
    .is_err());
}

/// One line per day: only a habit replaces the line of the day before.
#[test]
fn a_daily_reminder_keeps_a_line_for_each_day() {
    let fx = Fx::new();
    run(async {
        let mut dto = reminder_dto(1, KEY_0910, false);
        dto.rrule = Some("FREQ=DAILY".to_owned());
        create_reminder(&fx.ctx, dto).await.expect("create");
        fx.to(10 * MIN);
        fx.tick().await;
        fx.to(10 * MIN + 24 * 60 * MIN);
        fx.tick().await;
        assert_eq!(fx.marks(1).await, [(1, 1), (1, 1)]);
    });
}

/// A due timer and three due reminders whose writes all fail: the pass completes the timer, then
/// gives up.
async fn timer_due_before_failing_reminders(fx: &Fx) {
    fx.timer(1).await;
    for n in 2..=4 {
        fx.reminder(n, false).await;
    }
    fx.sql("CREATE TRIGGER boom BEFORE UPDATE ON reminders BEGIN SELECT RAISE(ABORT, 'x'); END")
        .await;
    fx.to(10 * MIN);
}

#[test]
fn a_failed_pass_still_rings_for_what_was_written() {
    let fx = Fx::new();
    run(async {
        timer_due_before_failing_reminders(&fx).await;
        assert!(tick(&fx.ctx, Phase::Regular).await.is_err());
        assert!(fx.playing());
        assert_eq!(fx.open_lines().await, [uuid(1)]);
    });
}

#[test]
fn a_command_whose_settle_fails_still_rings_for_what_was_written() {
    let fx = Fx::new();
    run(async {
        timer_due_before_failing_reminders(&fx).await;
        assert!(delete_session(&fx.ctx, uuid(99)).await.is_err());
        assert!(fx.playing());
        assert_eq!(fx.open_lines().await, [uuid(1)]);
    });
}
