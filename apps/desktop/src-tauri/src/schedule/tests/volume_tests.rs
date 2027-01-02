//! The volume of the rings (spec sound-volume, criteria CA-56 to CA-60) on a real database, with
//! a `RecordingRinger` (no test ever plays a sound).

use super::sound_commands_tests::{
    assert_waits, reminder_key, Fx, ALARM, HABIT_REMINDER, NOW, POMODORO, REMINDER, TIMER,
};
use crate::backup::test_support::run;
use crate::schedule::error::ScheduleError;
use crate::schedule::ring::TestOutcome;
use crate::schedule::session::SessionKind;
use crate::schedule::sound_commands::{set_muted, set_volume, stop_sound, test_sound};
use crate::schedule::store;
use crate::schedule::volume::{sound_volume, Volume};
use std::time::Duration;

const MIN: i64 = 60;

/// The database as another writer would leave it, checks ignored.
async fn store_volume(fx: &Fx, value: &str) {
    let mut conn = store::connect(&fx.ctx.db).await.expect("connect");
    sqlx::query("PRAGMA ignore_check_constraints = ON")
        .execute(&mut conn)
        .await
        .expect("pragma");
    sqlx::query(
        "INSERT OR REPLACE INTO settings (key, value, created_at, updated_at) \
         VALUES ('sound.volume', ?1, ?2, ?2)",
    )
    .bind(value)
    .bind(NOW)
    .execute(&mut conn)
    .await
    .expect("insert");
    store::close(conn).await;
}

async fn stored(fx: &Fx) -> Option<String> {
    let mut conn = store::connect(&fx.ctx.db).await.expect("connect");
    let value = sqlx::query_scalar("SELECT value FROM settings WHERE key = 'sound.volume'")
        .fetch_optional(&mut conn)
        .await
        .expect("value");
    store::close(conn).await;
    value
}

async fn read(fx: &Fx) -> u8 {
    let mut conn = store::connect(&fx.ctx.db).await.expect("connect");
    let volume = sound_volume(&mut conn).await.expect("volume").value();
    store::close(conn).await;
    volume
}

/// One reminder that rings at 09:10.
async fn ringing_reminder(fx: &Fx) {
    fx.reminder(REMINDER, false).await;
    fx.to(10 * MIN);
    fx.tick().await;
    assert!(fx.ringer.is_playing());
}

// ---------------------------------------------------------------------------------------------
// The stored value
// ---------------------------------------------------------------------------------------------

#[test]
fn only_a_listed_number_is_read_and_anything_else_is_100() {
    let fx = Fx::new();
    run(async {
        assert_eq!(read(&fx).await, 100, "absent");
        for value in ["10", "70", "100"] {
            store_volume(&fx, value).await;
            assert_eq!(read(&fx).await.to_string(), value);
            assert_eq!(fx.state().await.volume.to_string(), value);
        }
        for value in [
            "\"70\"", "true", "0", "5", "75", "110", "70.5", "-70", "326", "loud",
        ] {
            store_volume(&fx, value).await;
            assert_eq!(read(&fx).await, 100, "{value}");
        }
    });
}

// ---------------------------------------------------------------------------------------------
// sound_set_volume
// ---------------------------------------------------------------------------------------------

#[test]
fn a_volume_outside_the_list_is_refused_before_the_disk() {
    let fx = Fx::without_database();
    run(async {
        for value in [0, 15, 110, -10, 266] {
            assert_eq!(
                set_volume(&fx.ctx, value).await,
                Err(ScheduleError::invalid("volume")),
                "{value}"
            );
            assert_eq!(
                test_sound(&fx.ctx, value),
                Err(ScheduleError::invalid("volume")),
                "{value}"
            );
        }
        assert!(fx.ringer.volume_calls().is_empty());
        assert!(fx.ringer.once().is_empty());
    });
}

#[test]
fn a_change_is_written_and_kept_for_the_next_ring() {
    let fx = Fx::new();
    run(async {
        set_volume(&fx.ctx, 70).await.expect("set");
        assert_eq!(stored(&fx).await.as_deref(), Some("70"));
        assert_eq!(fx.state().await.volume, 70);
        assert_eq!(fx.ringer.volume_calls(), [(70, false)]);
        assert_eq!(fx.ringer.starts(), 0);
        ringing_reminder(&fx).await;
        assert_eq!(fx.ringer.start_volumes(), [70]);
    });
}

#[test]
fn a_failed_write_changes_neither_the_base_nor_the_ring() {
    let fx = Fx::new();
    run(async {
        ringing_reminder(&fx).await;
        let lock = fx.lock_database().await;
        assert!(set_volume(&fx.ctx, 30).await.is_err());
        store::close(lock).await;
        assert_eq!(stored(&fx).await, None);
        assert!(fx.ringer.volume_calls().is_empty());
        assert_eq!(fx.ringer.volume(), 100);
    });
}

#[test]
fn the_volume_is_written_even_when_the_settings_are_full() {
    let fx = Fx::new();
    run(async {
        fx.exec(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200) \
             INSERT INTO settings (key, value, created_at, updated_at) \
             SELECT 'k.' || i, '1', '2026-11-16T08:00:00.000Z', '2026-11-16T08:00:00.000Z' FROM n",
        )
        .await;
        set_volume(&fx.ctx, 20).await.expect("set");
        assert_eq!(fx.state().await.volume, 20);
    });
}

#[test]
fn the_change_waits_for_the_gate_like_a_pass() {
    let fx = Fx::new();
    run(async {
        let gate = fx.ctx.gate.lock().await;
        let mut setting = Box::pin(set_volume(&fx.ctx, 40));
        assert_waits(&mut setting).await;
        assert_eq!(stored(&fx).await, None);
        assert!(fx.ringer.volume_calls().is_empty());
        drop(gate);
        setting.await.expect("set");
        assert_eq!(fx.ringer.volume(), 40);
    });
}

#[test]
fn a_change_while_it_rings_resumes_the_loop_and_moves_no_deadline() {
    let fx = Fx::new();
    run(async {
        ringing_reminder(&fx).await;
        fx.to(10 * MIN + 20);
        set_volume(&fx.ctx, 40).await.expect("set");
        assert_eq!(fx.ringer.volume_calls(), [(40, true)]);
        // Not a new start, which would ask for attention again.
        assert_eq!(fx.ringer.starts(), 1);
        assert_eq!(
            fx.ctx.ring.time_left(fx.ctx.clock.as_ref()),
            Some(Duration::from_secs(40))
        );
        // The same level again: the sound is left alone.
        set_volume(&fx.ctx, 40).await.expect("set");
        assert_eq!(fx.ringer.volume_calls(), [(40, true)]);
        fx.to(11 * MIN);
        fx.tick().await;
        assert!(!fx.ringer.is_playing());
    });
}

#[test]
fn an_item_over_but_not_removed_yet_is_not_resumed() {
    let fx = Fx::new();
    run(async {
        ringing_reminder(&fx).await;
        fx.to(11 * MIN);
        set_volume(&fx.ctx, 40).await.expect("set");
        assert_eq!(fx.ringer.volume_calls(), [(40, false)]);
        assert!(!fx.ringer.is_playing());
        assert_eq!(fx.ringer.stops(), 1);
    });
}

// ---------------------------------------------------------------------------------------------
// The ring of a pass
// ---------------------------------------------------------------------------------------------

#[test]
fn every_kind_rings_at_the_stored_volume_from_the_first_ring_of_a_process() {
    for (n, seconds) in [
        (REMINDER, 10 * MIN),
        (ALARM, 10 * MIN),
        (HABIT_REMINDER, 10 * MIN),
        (TIMER, 8 * MIN),
        (POMODORO, 9 * MIN),
    ] {
        let fx = Fx::new();
        run(async {
            match n {
                REMINDER => fx.reminder(n, false).await,
                ALARM => fx.reminder(n, true).await,
                HABIT_REMINDER => fx.habit().await,
                TIMER => fx.session(n, SessionKind::Countdown, "", 8).await,
                _ => fx.session(n, SessionKind::PomodoroWork, "", 9).await,
            }
            // Written by an earlier process: this one has never heard of it.
            store_volume(&fx, "30").await;
            fx.to(seconds);
            fx.tick().await;
            assert_eq!(fx.ringer.start_volumes(), [30], "{n}");
        });
    }
}

#[test]
fn a_restored_value_applies_to_the_next_ring_even_over_a_ring_in_progress() {
    let fx = Fx::new();
    run(async {
        fx.reminder(ALARM, true).await;
        fx.session(TIMER, SessionKind::Countdown, "", 11).await;
        fx.to(10 * MIN);
        fx.tick().await;
        store_volume(&fx, "50").await;
        fx.to(11 * MIN);
        fx.tick().await;
        assert_eq!(fx.ringer.volume_calls(), [(50, true)]);
        assert_eq!(fx.ringer.starts(), 1);
    });
}

#[test]
fn unmuting_keeps_the_chosen_volume() {
    let fx = Fx::new();
    run(async {
        set_volume(&fx.ctx, 60).await.expect("set");
        set_muted(&fx.ctx, true).await.expect("mute");
        set_muted(&fx.ctx, false).await.expect("unmute");
        assert_eq!(fx.state().await.volume, 60);
        ringing_reminder(&fx).await;
        assert_eq!(fx.ringer.start_volumes(), [60]);
    });
}

#[test]
fn an_unreadable_volume_still_rings_at_the_last_level() {
    let fx = Fx::new();
    run(async {
        set_volume(&fx.ctx, 60).await.expect("set");
        fx.reminder(REMINDER, false).await;
        // Without its table, the read of the volume fails (that of the mute too).
        fx.exec("ALTER TABLE settings RENAME TO settings_off").await;
        let mut conn = store::connect(&fx.ctx.db).await.expect("connect");
        assert!(sound_volume(&mut conn).await.is_err());
        store::close(conn).await;
        fx.to(10 * MIN);
        fx.tick().await;
        assert!(fx.ringer.is_playing());
        assert_eq!(fx.ringer.start_volumes(), [60]);
    });
}

// ---------------------------------------------------------------------------------------------
// sound_test
// ---------------------------------------------------------------------------------------------

#[test]
fn a_test_plays_once_and_touches_nothing_else() {
    let fx = Fx::new();
    run(async {
        set_volume(&fx.ctx, 80).await.expect("set");
        // Neither the gate nor the database: a pass or a write may hold both.
        let gate = fx.ctx.gate.lock().await;
        let lock = fx.lock_database().await;
        assert_eq!(test_sound(&fx.ctx, 20), Ok(TestOutcome::Played));
        drop(gate);
        store::close(lock).await;

        assert_eq!(fx.ringer.once(), [20]);
        assert_eq!(fx.ringer.starts(), 0);
        assert_eq!(fx.ringer.volume(), 80);
        assert_eq!(stored(&fx).await.as_deref(), Some("80"));
        assert!(fx.ctx.ring.items().is_empty());
        assert_eq!(fx.state().await.total, 0);
        assert_eq!(
            serde_json::to_value(TestOutcome::Played).expect("json"),
            "played"
        );
    });
}

#[test]
fn a_test_does_not_need_the_database() {
    let fx = Fx::without_database();
    assert_eq!(test_sound(&fx.ctx, 50), Ok(TestOutcome::Played));
}

#[test]
fn a_test_while_it_rings_plays_nothing_more() {
    let fx = Fx::new();
    run(async {
        ringing_reminder(&fx).await;
        assert_eq!(test_sound(&fx.ctx, 20), Ok(TestOutcome::Ringing));
        assert!(fx.ringer.once().is_empty());
        // Once its minute is over, even before a pass, the test plays.
        fx.to(11 * MIN);
        assert_eq!(test_sound(&fx.ctx, 20), Ok(TestOutcome::Played));
        assert_eq!(fx.ringer.once(), [20]);
        assert_eq!(
            serde_json::to_value(TestOutcome::Ringing).expect("json"),
            "ringing"
        );
    });
}

#[test]
fn a_muted_test_plays_and_silence_cuts_it() {
    let fx = Fx::new();
    run(async {
        set_muted(&fx.ctx, true).await.expect("mute");
        assert_eq!(test_sound(&fx.ctx, 50), Ok(TestOutcome::Played));
        assert!(fx.ringer.is_playing_once());
        stop_sound(&fx.ctx);
        assert!(!fx.ringer.is_playing_once());
    });
}

#[test]
fn a_refused_test_says_so() {
    let fx = Fx::new();
    fx.ringer.set_failing(true);
    assert_eq!(test_sound(&fx.ctx, 50), Ok(TestOutcome::Failed));
    assert_eq!(
        serde_json::to_value(TestOutcome::Failed).expect("json"),
        "failed"
    );
}

#[test]
fn what_falls_due_during_a_test_starts_and_ends_on_its_own() {
    let fx = Fx::new();
    run(async {
        fx.reminder(REMINDER, false).await;
        fx.to(10 * MIN);
        assert_eq!(test_sound(&fx.ctx, 20), Ok(TestOutcome::Played));
        fx.tick().await;
        assert!(fx.ringer.is_playing());
        // At the stored volume, not at the tested one.
        assert_eq!(fx.ringer.start_volumes(), [100]);
        assert_eq!(
            fx.ctx.ring.time_left(fx.ctx.clock.as_ref()),
            Some(Duration::from_secs(60))
        );
        assert_eq!(fx.close(vec![reminder_key(REMINDER)]).await, 1);
        assert!(!fx.ringer.is_playing());
        assert_eq!(fx.state().await.alerts.len(), 0);
    });
}

#[test]
fn the_default_level_is_100() {
    assert_eq!(Volume::DEFAULT.value(), 100);
    let fx = Fx::new();
    run(async {
        ringing_reminder(&fx).await;
        assert_eq!(fx.ringer.start_volumes(), [100]);
        assert!(fx.ringer.volume_calls().is_empty());
    });
}
