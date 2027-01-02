//! Reminder and timer scheduling (docs/specs/timers-reminders.md). Storage and pure planning
//! (lot R1), the pass, the worker thread and the wiring (lot R2), the Tauri commands (lot R3).

use crate::backup::BackupState;
use crate::time::clock::Clock;
use jiff::SignedDuration;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;
use tauri::{AppHandle, Manager, Runtime};

/// Runs the body under the module gate (D3) on a dedicated connection, closed afterwards. The
/// gate is released when the macro's block ends, so a caller that wakes the scheduler afterwards
/// does it outside the gate and after the commit. Defined before the submodules so that their
/// code sees it (textual scope); the paths are absolute, so it works from any of them.
macro_rules! locked {
    ($ctx:expr, $conn:ident => $body:expr) => {{
        let _gate = $ctx.gate.lock().await;
        let mut $conn =
            $crate::schedule::store::connect_with_timeout(&$ctx.db, $ctx.busy_timeout).await?;
        let result: Result<_, $crate::schedule::error::ScheduleError> = async { $body }.await;
        $crate::schedule::store::close($conn).await;
        result
    }};
}

pub mod commands;
pub mod error;
pub mod habit;
pub mod habit_commands;
pub mod habit_store;
pub mod notice;
pub mod notifier;
pub mod reminder;
pub mod ring;
pub mod ringer;
pub mod session;
pub mod sound_commands;
pub mod store;
pub mod text;
pub mod tick;
pub mod volume;
pub mod worker;

use notifier::{Notifier, TauriNotifier};
use ring::Ring;
use ringer::SystemRinger;
use worker::WakeSignal;

/// Longest sleep of the scheduler thread (ADR-003 section 3.10).
pub const MAX_SLEEP: Duration = Duration::from_secs(30);
pub const ERROR_RETRY: Duration = Duration::from_secs(5);
pub const WAKE_MARGIN: Duration = Duration::from_millis(20);
/// A prudence bound, kept under the wait for the process lock. Tauri runs the `Exit` callback
/// (and so both waits) before `process::restart`, so this does not protect against a concurrent
/// instance.
pub const EXIT_JOIN_MAX: Duration = Duration::from_secs(3);
const _: () = assert!(EXIT_JOIN_MAX.as_millis() < crate::backup::lock::ACQUIRE_TOTAL.as_millis());
/// A delay of at most this long still counts as "on time" (M2).
pub const GRACE: SignedDuration = SignedDuration::from_mins(5);
/// Older missed occurrences are recorded as missed, without a notification (M2).
pub const CATCHUP_WINDOW: SignedDuration = SignedDuration::from_hours(7 * 24);
/// Look-back used to count the occurrences skipped in one pass (D6).
pub const COUNT_WINDOW: SignedDuration = SignedDuration::from_hours(399 * 24);
/// A timer or an alarm nobody answers stops ringing after this long (T-D2). Each item of the
/// ring has its own time.
pub const RING_MAX: Duration = Duration::from_secs(10 * 60);
/// Same for a reminder or a habit reminder.
pub const RING_REMINDER: Duration = Duration::from_secs(60);
/// Same for the end of a pomodoro phase (R-10).
pub const RING_POMODORO: Duration = RING_REMINDER;
// A ring started by a command that does not wake the thread is still seen before its end.
const _: () = assert!(MAX_SLEEP.as_secs() < RING_REMINDER.as_secs());
pub const MAX_TOASTS_PER_TICK: usize = 4;
pub const DUE_BATCH: i64 = 200;
pub const MAX_REMINDERS: i64 = 1000;
pub const MAX_HABITS: i64 = 100;
/// Widest range of `habit_checks`, bounds included.
pub const HABIT_RANGE_MAX_DAYS: i64 = 400;
pub const HABIT_CHECKS_MAX_ROWS: i64 = 50_000;
pub const MAX_RUNNING_SESSIONS: i64 = 20;
pub const TITLE_MAX_CHARS: usize = 200;
pub const LABEL_MAX_CHARS: usize = 100;
pub const DURATION_MIN_MS: i64 = 1_000;
pub const DURATION_MAX_MS: i64 = 86_400_000;
pub const LIST_MAX_LIMIT: u32 = 200;

/// Everything a pass and a command need (D3). One per process.
pub struct SchedulerCtx {
    pub db: std::path::PathBuf,
    pub clock: Arc<dyn Clock>,
    pub notifier: Arc<dyn Notifier>,
    /// Started under `gate`; has its own lock for the tray and the time limit, which only stop.
    pub ring: Ring,
    /// Serialises every operation of the module (passes and commands).
    pub gate: tokio::sync::Mutex<()>,
    /// Wait for a busy database ([`store::BUSY_TIMEOUT`] in production).
    pub busy_timeout: Duration,
    pub signal: WakeSignal,
}

pub struct SchedulerState {
    pub ctx: Arc<SchedulerCtx>,
    handle: Mutex<Option<JoinHandle<()>>>,
}

impl SchedulerState {
    pub fn new(ctx: Arc<SchedulerCtx>) -> Self {
        Self {
            ctx,
            handle: Mutex::new(None),
        }
    }
}

/// Called in `.setup()` after `tray::setup`: database path and clock come from `BackupState`,
/// the notifier is the Tauri one; manages the state, then starts the thread.
pub fn start<R: Runtime>(app: &AppHandle<R>) -> Result<(), Box<dyn std::error::Error>> {
    let backup = app
        .try_state::<BackupState>()
        .ok_or("the backup state must be managed before the scheduler")?;
    let ctx = Arc::new(SchedulerCtx {
        db: backup.root.db(),
        clock: backup.clock.clone(),
        notifier: Arc::new(TauriNotifier::new(app.clone())),
        ring: Ring::new(Arc::new(SystemRinger::new(app.clone()))),
        gate: tokio::sync::Mutex::new(()),
        busy_timeout: store::BUSY_TIMEOUT,
        signal: WakeSignal::default(),
    });
    app.manage(SchedulerState::new(ctx));
    worker::spawn(&app.state::<SchedulerState>());
    Ok(())
}

/// `RunEvent::Exit`: stops the thread and waits for it, at most `EXIT_JOIN_MAX`. Nothing to do if
/// the setup failed before `start`.
pub fn shutdown<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<SchedulerState>() {
        worker::shutdown_within(&state, EXIT_JOIN_MAX);
        // After the thread: no pass can start the ring again. Without the gate, which an
        // abandoned pass may still hold; the process is exiting anyway.
        state.ctx.ring.silence();
    }
}

/// The reminders due within `within` from now, for the warning of « Quitter ». The gate and the
/// connection are released when this returns: nothing is held while the dialog is open.
pub async fn imminent(
    ctx: &SchedulerCtx,
    within: SignedDuration,
) -> Result<Option<store::Imminent>, error::ScheduleError> {
    let until = ctx
        .clock
        .now()
        .checked_add(within)
        .map_err(|_| error::ScheduleError::Database)?;
    let until = crate::time::formats::format_instant(until);
    locked!(ctx, conn => store::imminent_reminders(&mut conn, &until).await)
}

/// Tray entry "Arrêter la sonnerie": stops the sound and acknowledges nothing (T-D4). Never waits
/// for the gate, as this runs on the UI thread. An item that becomes due at this very moment can
/// still ring after the click, as any new deadline does.
pub fn mute<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<SchedulerState>() {
        state.ctx.ring.silence();
    }
}

#[cfg(test)]
mod tests {
    mod commands_tests;
    mod habit_commands_tests;
    mod habit_plan_tests;
    mod habit_store_tests;
    mod plan_tests;
    mod ringing_tests;
    mod sound_commands_tests;
    mod store_tests;
    mod tick_tests;
    mod volume_tests;
    mod worker_tests;
}
