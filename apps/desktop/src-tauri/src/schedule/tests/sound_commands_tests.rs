//! The four commands of the sound bar (spec reliable-reminders 4.4, criteria of lot R2) on a real
//! database, with `FixedClock` and a `RecordingRinger` (no test ever plays a sound).

use crate::backup::sqlite::supported_schema_version;
use crate::backup::test_support::{make_database, run};
use crate::schedule::commands::{
    create_reminder, mark_deliveries_seen, running_sessions, start_session, unseen_deliveries,
    MarkSeenDto, ReminderCreateDto, SessionStartDto,
};
use crate::schedule::error::ScheduleError;
use crate::schedule::habit_commands::{
    create_habit, HabitCreateDto, HabitReminderInputDto, HabitScheduleDto,
};
use crate::schedule::notifier::RecordingNotifier;
use crate::schedule::ring::{Ring, RingItem};
use crate::schedule::ringer::RecordingRinger;
use crate::schedule::session::SessionKind;
use crate::schedule::sound_commands::{
    close_alerts, read_sound_state, set_muted, stop_sound, AlertDto, AlertKeyDto, SoundStateDto,
};
use crate::schedule::store::{self, OPEN_ALERTS_SQL};
use crate::schedule::tick::{tick, Phase};
use crate::schedule::worker::WakeSignal;
use crate::schedule::SchedulerCtx;
use crate::time::clock::FixedClock;
use crate::time::formats::{format_instant, parse_instant};
use jiff::{SignedDuration, Timestamp};
use serde_json::json;
use sqlx::Row;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;
use tempfile::TempDir;

/// Monday 09:00 in Paris (CET).
pub(super) const NOW: &str = "2026-11-16T08:00:00.000Z";
const PARIS: &str = "Europe/Paris";
/// The nominal time of every reminder here, ten minutes after `NOW`.
const AT_0910: &str = "2026-11-16T09:10:00";
const MIN: i64 = 60;

// Identifiers, in the order the lines of `everything_rings` come out.
pub(super) const REMINDER: u32 = 1;
pub(super) const ALARM: u32 = 2;
const HABIT: u32 = 3;
pub(super) const HABIT_REMINDER: u32 = 4;
pub(super) const POMODORO: u32 = 5;
pub(super) const TIMER: u32 = 6;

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

pub(super) fn reminder_key(n: u32) -> AlertKeyDto {
    AlertKeyDto::Reminder {
        reminder_id: uuid(n),
        occurrence_key: AT_0910.to_owned(),
    }
}

fn session_key(n: u32) -> AlertKeyDto {
    AlertKeyDto::Session { id: uuid(n) }
}

fn delivery(n: u32) -> RingItem {
    RingItem::Delivery {
        reminder_id: uuid(n),
        occurrence_key: AT_0910.to_owned(),
    }
}

fn session_item(n: u32) -> RingItem {
    RingItem::Session(uuid(n))
}

/// The identifier of a line and its remaining ring time.
fn line(alert: &AlertDto) -> (String, Option<u64>) {
    match alert {
        AlertDto::Reminder {
            reminder_id,
            left_ms,
            ..
        } => (reminder_id.clone(), *left_ms),
        AlertDto::Session { id, left_ms, .. } => (id.clone(), *left_ms),
    }
}

fn ids(state: &SoundStateDto) -> Vec<String> {
    state.alerts.iter().map(|a| line(a).0).collect()
}

fn uuids(list: &[u32]) -> Vec<String> {
    list.iter().map(|n| uuid(*n)).collect()
}

/// Nothing rings and nothing has a time left.
fn assert_silent_lines(state: &SoundStateDto) {
    assert!(state.alerts.iter().all(|a| line(a).1.is_none()));
}

pub(super) struct Fx {
    dir: Arc<TempDir>,
    pub(super) ctx: Arc<SchedulerCtx>,
    clock: Arc<FixedClock>,
    pub(super) ringer: Arc<RecordingRinger>,
}

impl Fx {
    pub(super) fn new() -> Self {
        let dir = Arc::new(TempDir::new().expect("tmp"));
        make_database(
            &dir.path().join("homebase.db"),
            supported_schema_version(),
            false,
        );
        Self::on(dir, "homebase.db", NOW)
    }

    /// Any command that reaches the disk fails with `Database`.
    pub(super) fn without_database() -> Self {
        Self::on(Arc::new(TempDir::new().expect("tmp")), "missing.db", NOW)
    }

    /// A process on an existing database: nothing in memory.
    fn on(dir: Arc<TempDir>, file: &str, now: &str) -> Self {
        let clock = Arc::new(FixedClock::new(at(now)));
        let ringer = Arc::new(RecordingRinger::default());
        let ctx = Arc::new(SchedulerCtx {
            db: dir.path().join(file),
            clock: clock.clone(),
            notifier: Arc::new(RecordingNotifier::default()),
            ring: Ring::new(ringer.clone()),
            gate: tokio::sync::Mutex::new(()),
            busy_timeout: Duration::from_millis(200),
            signal: WakeSignal::default(),
        });
        Self {
            dir,
            ctx,
            clock,
            ringer,
        }
    }

    /// Sets the clock `seconds` after `NOW`.
    pub(super) fn to(&self, seconds: i64) {
        self.clock.set(at(&later(seconds)));
    }

    pub(super) async fn tick(&self) {
        tick(&self.ctx, Phase::Regular).await.expect("tick");
    }

    pub(super) async fn state(&self) -> SoundStateDto {
        read_sound_state(&self.ctx).await.expect("state")
    }

    pub(super) async fn close(&self, items: Vec<AlertKeyDto>) -> u64 {
        close_alerts(&self.ctx, items).await.expect("close")
    }

    pub(super) async fn reminder(&self, n: u32, alarm: bool) {
        create_reminder(
            &self.ctx,
            ReminderCreateDto {
                id: uuid(n),
                title: format!("R{n}"),
                start_local: AT_0910.to_owned(),
                time_zone: PARIS.to_owned(),
                rrule: None,
                exdates: Vec::new(),
                enabled: true,
                alarm,
            },
        )
        .await
        .expect("reminder");
    }

    /// A daily habit whose reminder rings at 09:10.
    pub(super) async fn habit(&self) {
        let week: Vec<String> = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"]
            .map(str::to_owned)
            .to_vec();
        create_habit(
            &self.ctx,
            HabitCreateDto {
                id: uuid(HABIT),
                title: "Méditer".to_owned(),
                schedule: HabitScheduleDto::Days { days: week.clone() },
                start_on: "2026-11-09".to_owned(),
                reminder: Some(HabitReminderInputDto {
                    id: uuid(HABIT_REMINDER),
                    time: "09:10".to_owned(),
                    days: week,
                    time_zone: PARIS.to_owned(),
                    enabled: true,
                }),
            },
        )
        .await
        .expect("habit");
    }

    pub(super) async fn session(&self, n: u32, kind: SessionKind, label: &str, minutes: i64) {
        start_session(
            &self.ctx,
            SessionStartDto {
                id: uuid(n),
                kind,
                label: label.to_owned(),
                duration_ms: Some(minutes * MIN * 1000),
            },
        )
        .await
        .expect("start");
    }

    /// A reminder, an alarm, a habit, a pomodoro phase and a timer, all ringing at 09:10. The
    /// lines by `dueAt` descending: the three reminders (by id), the phase (09:09), the timer
    /// (09:08).
    async fn everything_rings(&self) {
        self.reminder(REMINDER, false).await;
        self.reminder(ALARM, true).await;
        self.habit().await;
        self.session(POMODORO, SessionKind::PomodoroWork, "Rédaction", 9)
            .await;
        self.session(TIMER, SessionKind::Countdown, "Pâtes", 8)
            .await;
        self.to(10 * MIN);
        self.tick().await;
    }

    pub(super) async fn exec(&self, sql: &str) {
        let mut conn = store::connect(&self.ctx.db).await.expect("connect");
        sqlx::query(sqlx::AssertSqlSafe(sql.to_string()))
            .execute(&mut conn)
            .await
            .expect("exec");
        store::close(conn).await;
    }

    async fn number(&self, sql: &str) -> i64 {
        let mut conn = store::connect(&self.ctx.db).await.expect("connect");
        let n = sqlx::query_scalar(sqlx::AssertSqlSafe(sql.to_string()))
            .fetch_one(&mut conn)
            .await
            .expect("number");
        store::close(conn).await;
        n
    }

    async fn muted_value(&self) -> Option<String> {
        let mut conn = store::connect(&self.ctx.db).await.expect("connect");
        let value = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'sound.muted'")
            .fetch_optional(&mut conn)
            .await
            .expect("value");
        store::close(conn).await;
        value
    }

    /// Takes the write lock of the database: reads still work, every write fails.
    pub(super) async fn lock_database(&self) -> sqlx::SqliteConnection {
        let mut conn = store::connect(&self.ctx.db).await.expect("connect");
        sqlx::query("BEGIN IMMEDIATE")
            .execute(&mut conn)
            .await
            .expect("lock");
        conn
    }
}

/// Polls a future long enough for it to queue on the gate, which must keep it pending.
pub(super) async fn assert_waits<T>(future: &mut Pin<Box<impl Future<Output = T>>>) {
    assert!(
        tokio::time::timeout(Duration::from_millis(100), future)
            .await
            .is_err(),
        "the gate was not taken"
    );
}

// ---------------------------------------------------------------------------------------------
// sound_state
// ---------------------------------------------------------------------------------------------

#[test]
fn an_empty_base_has_no_line_and_no_deadline() {
    let fx = Fx::new();
    run(async {
        assert_eq!(
            serde_json::to_value(fx.state().await).expect("json"),
            json!({"muted": false, "volume": 100, "alerts": [], "total": 0, "nextDueAt": null})
        );
    });
}

#[test]
fn the_state_has_the_shape_of_the_contract() {
    let fx = Fx::new();
    run(async {
        fx.reminder(REMINDER, false).await;
        fx.session(TIMER, SessionKind::Countdown, "Pâtes", 8).await;
        fx.to(10 * MIN);
        fx.tick().await;
        fx.to(10 * MIN + 10);
        assert_eq!(
            serde_json::to_value(fx.state().await).expect("json"),
            json!({
                "muted": false,
                "volume": 100,
                "total": 2,
                "nextDueAt": null,
                "alerts": [
                    {
                        "kind": "reminder",
                        "reminderId": uuid(REMINDER),
                        "occurrenceKey": AT_0910,
                        "habit": false,
                        "name": "R1",
                        "timeZone": PARIS,
                        "dueAt": later(10 * MIN),
                        "outcome": "on_time",
                        "rang": true,
                        "skippedCount": 0,
                        "leftMs": 50_000
                    },
                    {
                        "kind": "session",
                        "id": uuid(TIMER),
                        "sessionKind": "countdown",
                        "name": "Pâtes",
                        "dueAt": later(8 * MIN),
                        "leftMs": 590_000
                    }
                ]
            })
        );
    });
}

#[test]
fn a_late_line_says_how_many_occurrences_were_skipped() {
    let fx = Fx::new();
    run(async {
        create_reminder(
            &fx.ctx,
            ReminderCreateDto {
                id: uuid(REMINDER),
                title: "R1".to_owned(),
                start_local: AT_0910.to_owned(),
                time_zone: PARIS.to_owned(),
                rrule: Some("FREQ=DAILY".to_owned()),
                exdates: Vec::new(),
                enabled: true,
                alarm: false,
            },
        )
        .await
        .expect("reminder");
        // Thursday 09:40: Monday to Wednesday were missed, today is half an hour late.
        fx.to(3 * 24 * 60 * MIN + 40 * MIN);
        fx.tick().await;
        let state = serde_json::to_value(fx.state().await).expect("json");
        assert_eq!(
            state["alerts"],
            json!([{
                "kind": "reminder",
                "reminderId": uuid(REMINDER),
                "occurrenceKey": "2026-11-19T09:10:00",
                "habit": false,
                "name": "R1",
                "timeZone": PARIS,
                "dueAt": later(3 * 24 * 60 * MIN + 10 * MIN),
                "outcome": "late",
                "rang": false,
                "skippedCount": 3,
                "leftMs": null
            }])
        );
    });
}

#[test]
fn every_kind_has_its_line_and_keeps_it_when_the_sound_ends_by_itself() {
    let fx = Fx::new();
    run(async {
        fx.everything_rings().await;
        let state = fx.state().await;
        assert_eq!(state.total, 5);
        assert_eq!(
            ids(&state),
            uuids(&[REMINDER, ALARM, HABIT_REMINDER, POMODORO, TIMER])
        );
        let left: Vec<Option<u64>> = state.alerts.iter().map(|a| line(a).1).collect();
        assert_eq!(left, [60_000, 600_000, 60_000, 60_000, 600_000].map(Some));
        let habits: Vec<bool> = state
            .alerts
            .iter()
            .filter_map(|a| match a {
                AlertDto::Reminder { habit, .. } => Some(*habit),
                AlertDto::Session { .. } => None,
            })
            .collect();
        assert_eq!(habits, [false, false, true]);
        assert!(matches!(
            &state.alerts[3],
            AlertDto::Session { session_kind: SessionKind::PomodoroWork, name, .. }
                if name == "Rédaction"
        ));
        // The habit reminder of tomorrow is the next deadline.
        assert_eq!(state.next_due_at, Some(later(24 * 60 * MIN + 10 * MIN)));

        // One minute later only the alarm and the timer still ring; no pass ran in between.
        fx.to(11 * MIN);
        let left: Vec<bool> = fx
            .state()
            .await
            .alerts
            .iter()
            .map(|a| line(a).1.is_some())
            .collect();
        assert_eq!(left, [false, true, false, false, true]);

        fx.to(20 * MIN);
        fx.tick().await;
        let state = fx.state().await;
        assert_eq!(state.total, 5);
        assert_silent_lines(&state);
    });
}

#[test]
fn the_name_is_the_current_one() {
    let fx = Fx::new();
    run(async {
        fx.reminder(REMINDER, false).await;
        fx.to(10 * MIN);
        fx.tick().await;
        fx.exec("UPDATE reminders SET title = 'Renommé'").await;
        assert!(matches!(
            &fx.state().await.alerts[0],
            AlertDto::Reminder { name, .. } if name == "Renommé"
        ));
    });
}

#[test]
fn reading_the_state_runs_no_pass() {
    let fx = Fx::new();
    run(async {
        fx.reminder(REMINDER, false).await;
        fx.to(30 * MIN);
        let state = fx.state().await;
        assert_eq!(state.total, 0);
        assert_eq!(state.next_due_at, Some(later(10 * MIN)));
        assert_eq!(fx.ringer.starts(), 0);
        assert_eq!(
            fx.number("SELECT COUNT(*) FROM reminder_deliveries").await,
            0
        );
    });
}

#[test]
fn only_the_two_hundred_most_recent_lines_are_read_but_all_are_counted() {
    let fx = Fx::new();
    run(async {
        // 201 finished timers, one second apart; the first one is the oldest.
        fx.exec(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 201) \
             INSERT INTO time_sessions (id, kind, label, started_at, ends_at, ended_at, \
             end_reason, paused_at, paused_ms, ringing, created_at, updated_at, alert_open) \
             SELECT printf('00000000-0000-4000-8000-%012x', 1000 + i), 'countdown', '', \
             '2026-11-14T00:00:00.000Z', \
             strftime('%Y-%m-%dT%H:%M:%fZ', '2026-11-15 00:00:00', '+' || i || ' seconds'), \
             strftime('%Y-%m-%dT%H:%M:%fZ', '2026-11-15 00:00:00', '+' || i || ' seconds'), \
             'completed', NULL, 0, 1, '2026-11-14T00:00:00.000Z', \
             '2026-11-14T00:00:00.000Z', 1 FROM n",
        )
        .await;
        fx.reminder(REMINDER, false).await;
        fx.to(10 * MIN);
        fx.tick().await;
        let state = fx.state().await;
        assert_eq!(state.total, 202);
        assert_eq!(state.alerts.len(), 200);
        assert_eq!(line(&state.alerts[0]).0, uuid(REMINDER));
        assert_eq!(line(&state.alerts[1]).0, uuid(1201));
        assert_eq!(line(&state.alerts[199]).0, uuid(1003));
    });
}

#[test]
fn a_new_process_finds_the_open_lines_and_rings_nothing() {
    let fx = Fx::new();
    run(async {
        fx.everything_rings().await;
        assert_eq!(fx.close(vec![reminder_key(ALARM)]).await, 1);
        // Quit while it rings, and started again at once.
        let again = Fx::on(fx.dir.clone(), "homebase.db", &later(10 * MIN));
        again.tick().await;
        let state = again.state().await;
        assert_eq!(
            ids(&state),
            uuids(&[REMINDER, HABIT_REMINDER, POMODORO, TIMER])
        );
        assert_silent_lines(&state);
        assert_eq!(again.ringer.starts(), 0);
    });
}

#[test]
fn the_open_lines_are_read_through_the_partial_indexes() {
    let fx = Fx::new();
    run(async {
        let mut conn = store::connect(&fx.ctx.db).await.expect("connect");
        let sql = format!("EXPLAIN QUERY PLAN {OPEN_ALERTS_SQL}");
        let plan: Vec<String> = sqlx::query(sqlx::AssertSqlSafe(sql))
            .bind(200_i64)
            .fetch_all(&mut conn)
            .await
            .expect("plan")
            .iter()
            .map(|row| row.get("detail"))
            .collect();
        store::close(conn).await;
        for index in [
            "INDEX reminder_deliveries_alert_open_idx",
            "INDEX time_sessions_alert_open_idx",
        ] {
            assert!(
                plan.iter().any(|step| step.contains(index)),
                "{index} not used: {plan:?}"
            );
        }
    });
}

// ---------------------------------------------------------------------------------------------
// sound_stop
// ---------------------------------------------------------------------------------------------

#[test]
fn stop_is_silent_at_once_and_closes_nothing() {
    let fx = Fx::new();
    run(async {
        fx.everything_rings().await;
        // Neither the gate nor the database: a pass or a write may hold both.
        let gate = fx.ctx.gate.lock().await;
        let lock = fx.lock_database().await;
        stop_sound(&fx.ctx);
        assert!(!fx.ringer.is_playing());
        drop(gate);
        store::close(lock).await;

        let state = fx.state().await;
        assert_eq!(state.total, 5);
        assert_silent_lines(&state);
        assert_eq!(running_sessions(&fx.ctx).await.expect("running").len(), 1);
    });
}

// ---------------------------------------------------------------------------------------------
// sound_set_muted
// ---------------------------------------------------------------------------------------------

#[test]
fn muting_writes_the_setting_and_stops_the_ring_but_keeps_the_lines() {
    let fx = Fx::new();
    run(async {
        fx.reminder(REMINDER, false).await;
        fx.to(10 * MIN);
        fx.tick().await;
        assert!(fx.ringer.is_playing());

        set_muted(&fx.ctx, true).await.expect("mute");
        assert!(!fx.ringer.is_playing());
        assert_eq!(fx.muted_value().await.as_deref(), Some("true"));
        let state = fx.state().await;
        assert!(state.muted);
        assert_silent_lines(&state);
        // It did ring: it stays a rung one.
        assert!(matches!(
            state.alerts[0],
            AlertDto::Reminder { rang: true, .. }
        ));

        set_muted(&fx.ctx, false).await.expect("unmute");
        fx.tick().await;
        assert_eq!(fx.muted_value().await.as_deref(), Some("false"));
        assert!(!fx.state().await.muted);
        // Nothing is replayed.
        assert_eq!(fx.ringer.starts(), 1);
        assert!(!fx.ringer.is_playing());
    });
}

#[test]
fn what_falls_due_while_muted_has_its_line_without_sound() {
    let fx = Fx::new();
    run(async {
        set_muted(&fx.ctx, true).await.expect("mute");
        fx.everything_rings().await;
        assert_eq!(fx.ringer.starts(), 0);
        let state = fx.state().await;
        assert!(state.muted);
        assert_eq!(state.total, 5);
        assert_silent_lines(&state);
        assert!(state
            .alerts
            .iter()
            .all(|a| !matches!(a, AlertDto::Reminder { rang: true, .. })));
    });
}

#[test]
fn a_failed_mute_changes_nothing_and_the_sound_goes_on() {
    let fx = Fx::new();
    run(async {
        fx.reminder(REMINDER, false).await;
        fx.to(10 * MIN);
        fx.tick().await;
        let lock = fx.lock_database().await;
        assert!(set_muted(&fx.ctx, true).await.is_err());
        assert!(fx.ringer.is_playing());
        assert_eq!(fx.ringer.stops(), 0);
        store::close(lock).await;
        assert_eq!(fx.muted_value().await, None);
    });
}

#[test]
fn the_mute_is_written_even_when_the_settings_are_full() {
    let fx = Fx::new();
    run(async {
        fx.exec(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200) \
             INSERT INTO settings (key, value, created_at, updated_at) \
             SELECT 'k.' || i, '1', '2026-11-16T08:00:00.000Z', '2026-11-16T08:00:00.000Z' FROM n",
        )
        .await;
        assert_eq!(crate::data::MAX_SETTINGS, 200);
        set_muted(&fx.ctx, true).await.expect("mute");
        assert!(fx.state().await.muted);
        assert_eq!(fx.number("SELECT COUNT(*) FROM settings").await, 201);
    });
}

#[test]
fn a_pass_queued_behind_the_mute_starts_nothing() {
    let fx = Fx::new();
    run(async {
        fx.reminder(REMINDER, false).await;
        fx.to(10 * MIN);
        let gate = fx.ctx.gate.lock().await;
        let mut muting = Box::pin(set_muted(&fx.ctx, true));
        assert_waits(&mut muting).await;
        let mut pass = Box::pin(fx.tick());
        assert_waits(&mut pass).await;
        drop(gate);
        muting.await.expect("mute");
        pass.await;
        assert_eq!(fx.ringer.starts(), 0);
        assert!(!fx.ringer.is_playing());
    });
}

#[test]
fn a_mute_queued_behind_a_pass_silences_what_it_started() {
    let fx = Fx::new();
    run(async {
        fx.reminder(REMINDER, false).await;
        fx.to(10 * MIN);
        let gate = fx.ctx.gate.lock().await;
        let mut pass = Box::pin(fx.tick());
        assert_waits(&mut pass).await;
        let mut muting = Box::pin(set_muted(&fx.ctx, true));
        assert_waits(&mut muting).await;
        assert_eq!(fx.muted_value().await, None);
        drop(gate);
        pass.await;
        muting.await.expect("mute");
        assert_eq!(fx.ringer.starts(), 1);
        assert!(!fx.ringer.is_playing());
    });
}

// ---------------------------------------------------------------------------------------------
// sound_close
// ---------------------------------------------------------------------------------------------

#[test]
fn closing_acknowledges_nothing() {
    let fx = Fx::new();
    run(async {
        fx.everything_rings().await;
        let closed = fx
            .close(vec![
                reminder_key(REMINDER),
                reminder_key(ALARM),
                reminder_key(HABIT_REMINDER),
                session_key(POMODORO),
                session_key(TIMER),
            ])
            .await;
        assert_eq!(closed, 5);
        assert_eq!(fx.state().await.total, 0);
        assert!(!fx.ringer.is_playing());
        assert_eq!(fx.ringer.stops(), 1);
        assert_eq!(
            fx.number(
                "SELECT COUNT(*) FROM reminder_deliveries WHERE seen_at IS NULL AND rang = 1"
            )
            .await,
            3
        );
        assert_eq!(fx.number("SELECT COUNT(*) FROM habit_checks").await, 0);
        assert_eq!(
            unseen_deliveries(&fx.ctx, 10).await.expect("unseen").len(),
            2
        );
        let running = running_sessions(&fx.ctx).await.expect("running");
        assert_eq!(running.len(), 1);
        assert!(running[0].ringing);
    });
}

#[test]
fn a_closed_line_falls_silent_and_the_others_ring_on() {
    let fx = Fx::new();
    run(async {
        fx.reminder(REMINDER, false).await;
        fx.session(TIMER, SessionKind::Countdown, "", 10).await;
        fx.to(10 * MIN);
        fx.tick().await;
        // Arrives after what the front displayed.
        fx.session(POMODORO, SessionKind::PomodoroWork, "", 1).await;
        fx.to(11 * MIN - 1);
        fx.tick().await;
        fx.to(11 * MIN);
        fx.tick().await;

        assert_eq!(fx.close(vec![reminder_key(REMINDER)]).await, 1);
        assert!(fx.ringer.is_playing());
        assert_eq!(fx.close(vec![session_key(TIMER)]).await, 1);
        assert!(fx.ringer.is_playing());
        assert_eq!(fx.ctx.ring.items(), [session_item(POMODORO)]);
        assert_eq!(ids(&fx.state().await), uuids(&[POMODORO]));
        assert_eq!(fx.close(vec![session_key(POMODORO)]).await, 1);
        assert!(!fx.ringer.is_playing());
        assert_eq!(fx.ringer.stops(), 1);
    });
}

#[test]
fn closing_the_last_active_item_stops_the_sound_despite_an_expired_one() {
    let fx = Fx::new();
    run(async {
        fx.reminder(REMINDER, false).await;
        fx.reminder(ALARM, true).await;
        fx.to(10 * MIN);
        fx.tick().await;
        // The minute of the reminder is over, and no pass has run since.
        fx.to(11 * MIN);
        assert_eq!(fx.close(vec![reminder_key(ALARM)]).await, 1);
        assert!(!fx.ringer.is_playing());
        assert_eq!(fx.ringer.stops(), 1);
        assert_eq!(ids(&fx.state().await), uuids(&[REMINDER]));
    });
}

#[test]
fn unknown_closed_seen_or_repeated_items_are_ignored() {
    let fx = Fx::new();
    run(async {
        fx.reminder(REMINDER, false).await;
        fx.reminder(ALARM, true).await;
        fx.to(10 * MIN);
        fx.tick().await;
        mark_deliveries_seen(
            &fx.ctx,
            MarkSeenDto::One {
                reminder_id: uuid(ALARM),
                occurrence_key: AT_0910.to_owned(),
            },
        )
        .await
        .expect("seen");
        assert_eq!(
            fx.close(vec![reminder_key(99), session_key(98), reminder_key(ALARM)])
                .await,
            0
        );
        // Nothing was handled: the reminder still rings.
        assert_eq!(fx.ctx.ring.items(), [delivery(REMINDER)]);
        assert!(fx.ringer.is_playing());
        assert_eq!(
            fx.close(vec![reminder_key(REMINDER), reminder_key(REMINDER)])
                .await,
            1
        );
        let stamp = fx
            .number("SELECT COUNT(*) FROM reminder_deliveries WHERE updated_at = '2026-11-16T08:10:00.000Z'")
            .await;
        assert_eq!(stamp, 2);
        fx.to(11 * MIN);
        assert_eq!(fx.close(vec![reminder_key(REMINDER)]).await, 0);
        // A line already closed is not rewritten.
        assert_eq!(
            fx.number("SELECT COUNT(*) FROM reminder_deliveries WHERE updated_at > '2026-11-16T08:10:00.000Z'")
                .await,
            0
        );
    });
}

#[test]
fn a_failed_close_leaves_the_lines_and_the_ring() {
    let fx = Fx::new();
    run(async {
        fx.everything_rings().await;
        let lock = fx.lock_database().await;
        assert!(close_alerts(&fx.ctx, vec![reminder_key(REMINDER)])
            .await
            .is_err());
        assert_eq!(fx.ctx.ring.items().len(), 5);
        assert!(fx.ringer.is_playing());
        // The stop still works.
        stop_sound(&fx.ctx);
        assert!(!fx.ringer.is_playing());
        store::close(lock).await;
        assert_eq!(fx.state().await.total, 5);
    });
}

#[test]
fn close_waits_for_the_gate() {
    let fx = Fx::new();
    run(async {
        fx.reminder(REMINDER, false).await;
        fx.to(10 * MIN);
        fx.tick().await;
        let gate = fx.ctx.gate.lock().await;
        let mut closing = Box::pin(close_alerts(&fx.ctx, vec![reminder_key(REMINDER)]));
        assert_waits(&mut closing).await;
        assert!(fx.ringer.is_playing());
        drop(gate);
        assert_eq!(closing.await, Ok(1));
        assert!(!fx.ringer.is_playing());
    });
}

#[test]
fn close_refuses_bad_lists_before_any_disk_access() {
    let fx = Fx::without_database();
    let many = |n: u32| (0..n).map(session_key).collect::<Vec<_>>();
    let bad_key = |id: &str, key: &str| AlertKeyDto::Reminder {
        reminder_id: id.to_owned(),
        occurrence_key: key.to_owned(),
    };
    run(async {
        for (items, field) in [
            (Vec::new(), "items"),
            (many(201), "items"),
            (vec![bad_key("nope", AT_0910)], "reminderId"),
            (vec![bad_key(&uuid(1), "2026-11-16")], "occurrenceKey"),
            (
                vec![AlertKeyDto::Session {
                    id: "nope".to_owned(),
                }],
                "id",
            ),
            // One bad item refuses the whole list.
            (
                vec![session_key(1), bad_key(&uuid(1), "x")],
                "occurrenceKey",
            ),
        ] {
            assert_eq!(
                close_alerts(&fx.ctx, items).await,
                Err(ScheduleError::invalid(field))
            );
        }
        // 200 pass the checks and reach the disk.
        assert_eq!(
            close_alerts(&fx.ctx, many(200)).await,
            Err(ScheduleError::Database)
        );
    });
}

#[test]
fn an_alert_key_has_exactly_the_fields_of_its_kind() {
    let parse = serde_json::from_value::<AlertKeyDto>;
    assert!(parse(json!({"kind": "session", "id": "a"})).is_ok());
    assert!(parse(json!({"kind": "reminder", "reminderId": "a", "occurrenceKey": "b"})).is_ok());
    for bad in [
        json!({"kind": "session", "id": "a", "extra": 1}),
        json!({"kind": "session", "id": "a", "reminderId": "a"}),
        json!({"kind": "reminder", "reminderId": "a", "occurrenceKey": "b", "id": "a"}),
        json!({"kind": "reminder", "reminderId": "a"}),
        json!({"kind": "habit", "id": "a"}),
        json!({"id": "a"}),
    ] {
        assert!(parse(bad.clone()).is_err(), "{bad}");
    }
}
