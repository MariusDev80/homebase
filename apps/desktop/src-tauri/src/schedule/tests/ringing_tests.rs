//! Ringing, pause and restart (spec timers-ringing, CA-T1 to CA-T5): the commands and the passes
//! on a real database, with `FixedClock` and a `RecordingRinger` (no test ever plays a sound).

use crate::backup::sqlite::supported_schema_version;
use crate::backup::test_support::{make_database, run};
use crate::schedule::commands::{
    acknowledge_session, create_reminder, delete_reminder, delete_session, history_sessions,
    mark_deliveries_seen, pause_session, restart_session, resume_session, running_sessions,
    start_session, stop_session, unseen_deliveries, update_reminder, MarkSeenDto,
    ReminderCreateDto, ReminderInputDto, SessionDto, SessionStartDto,
};
use crate::schedule::error::ScheduleError;
use crate::schedule::notice::Toast;
use crate::schedule::notifier::RecordingNotifier;
use crate::schedule::ring::{Ring, RingItem};
use crate::schedule::ringer::{RecordingRinger, Ringer};
use crate::schedule::session::SessionKind;
use crate::schedule::tick::{tick, Phase, TickReport};
use crate::schedule::worker::{capped_by_ring, WakeSignal};
use crate::schedule::{SchedulerCtx, WAKE_MARGIN};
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
    fn start(&self) {
        self.check();
        self.inner.start();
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
        assert!(fx.toasts().iter().all(|t| t.sound.is_none()));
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
fn the_summary_of_a_ringing_pass_is_silent_and_ordinary_reminders_keep_their_sound() {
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
        assert!(toasts.iter().all(|t| t.sound != Some("Default")));
        assert_eq!(toasts[3].title, "Homebase");
        assert_eq!(toasts[3].sound, None);
    });
}

#[test]
fn ordinary_reminders_and_pomodoros_do_not_ring() {
    let fx = Fx::new();
    run(async {
        fx.reminder(1, false).await;
        fx.start(2, SessionKind::PomodoroWork, Some(TEN_MIN_MS))
            .await;
        fx.to(10 * MIN);
        fx.tick().await;
        assert_eq!(fx.starts(), 0);
        let mut sounds: Vec<_> = fx.toasts().iter().map(|t| t.sound).collect();
        sounds.sort_unstable();
        assert_eq!(sounds, [Some("Alarm"), Some("Reminder")]);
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

        // "All" stops it too.
        create_reminder(&fx.ctx, reminder_dto(3, "2026-11-16T09:20:00", true))
            .await
            .expect("create");
        fx.to(20 * MIN);
        fx.tick().await;
        assert!(fx.playing());
        mark_deliveries_seen(&fx.ctx, MarkSeenDto::All {})
            .await
            .expect("all");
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
        let mut sounds: Vec<_> = fx.toasts().iter().map(|t| t.sound).collect();
        sounds.sort_unstable();
        assert_eq!(sounds, [Some("Alarm"), Some("Reminder")]);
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
fn a_new_item_joins_the_ring_without_restarting_it_and_gives_ten_more_minutes() {
    let fx = Fx::new();
    run(async {
        fx.timer(1).await;
        fx.start(2, SessionKind::Countdown, Some(15 * 60_000)).await;
        fx.to(10 * MIN);
        fx.tick().await;
        fx.to(15 * MIN);
        fx.tick().await;
        assert_eq!((fx.starts(), fx.stops()), (1, 0));
        fx.to(25 * MIN - 1);
        fx.tick().await;
        assert!(fx.playing());
        // Both items are part of the ring: the first one alone does not stop it.
        acknowledge_session(&fx.ctx, uuid(2)).await.expect("ack");
        assert!(fx.playing());
        fx.to(25 * MIN);
        fx.tick().await;
        assert!(!fx.playing());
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
        mark_deliveries_seen(&fx.ctx, MarkSeenDto::All {})
            .await
            .expect("all");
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
            scope.spawn(|| ring.add(vec![RingItem::Session(uuid(1))], &clock));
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
        let left = vec![RingItem::Session(uuid(1))];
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
