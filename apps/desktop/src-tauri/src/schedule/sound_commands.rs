//! The four commands of the sound bar (spec reliable-reminders 4.4). Same shape as `commands`:
//! a thin Tauri wrapper over a business function that takes the [`SchedulerCtx`]. The inputs, a
//! boolean and a bounded list of keys, are checked before any disk access. Titles and labels are
//! returned to the front and never logged.

use super::commands::{forget_handled, now_of, seen_key};
use super::error::ScheduleError;
use super::ring::RingItem;
use super::session::SessionKind;
use super::store::{self, OpenAlert};
use super::text::check_id;
use super::{SchedulerCtx, SchedulerState, LIST_MAX_LIMIT};
use crate::time::formats::format_instant;
use std::collections::HashMap;
use std::time::Duration;
use tauri::State;

/// An open line. `left_ms` is the ring time left, `None` if the item does not ring.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum AlertDto {
    /// A reminder, an alarm or a habit reminder.
    #[serde(rename_all = "camelCase")]
    Reminder {
        reminder_id: String,
        occurrence_key: String,
        habit: bool,
        name: String,
        time_zone: String,
        due_at: String,
        /// `on_time`, `late` or `missed`.
        outcome: String,
        rang: bool,
        skipped_count: u32,
        left_ms: Option<u64>,
    },
    /// A timer or a pomodoro phase.
    #[serde(rename_all = "camelCase")]
    Session {
        id: String,
        session_kind: SessionKind,
        name: String,
        due_at: String,
        left_ms: Option<u64>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundStateDto {
    pub muted: bool,
    /// By `due_at` descending, [`LIST_MAX_LIMIT`] at most.
    pub alerts: Vec<AlertDto>,
    /// Number of all the open lines.
    pub total: u64,
    pub next_due_at: Option<String>,
}

/// What holds a line, as sent back by the front.
#[derive(Debug, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum AlertKeyDto {
    #[serde(rename_all = "camelCase")]
    Reminder {
        reminder_id: String,
        occurrence_key: String,
    },
    Session {
        id: String,
    },
}

/// A checked key, in its canonical form (the checks of `reminder_mark_seen`).
fn ring_item(key: &AlertKeyDto) -> Result<RingItem, ScheduleError> {
    match key {
        AlertKeyDto::Reminder {
            reminder_id,
            occurrence_key,
        } => {
            let key = seen_key(reminder_id, occurrence_key)?;
            Ok(RingItem::Delivery {
                reminder_id: key.reminder_id,
                occurrence_key: key.occurrence_key,
            })
        }
        AlertKeyDto::Session { id } => {
            check_id(id)?;
            Ok(RingItem::Session(id.clone()))
        }
    }
}

fn alert_dto(alert: OpenAlert, ringing: &HashMap<RingItem, Duration>) -> AlertDto {
    let left_ms = ringing
        .get(&alert.item())
        .map(|left| u64::try_from(left.as_millis()).unwrap_or(u64::MAX));
    match alert {
        OpenAlert::Reminder {
            reminder_id,
            occurrence_key,
            habit,
            name,
            time_zone,
            due_at,
            outcome,
            rang,
            skipped_count,
        } => AlertDto::Reminder {
            reminder_id,
            occurrence_key,
            habit,
            name,
            time_zone,
            due_at,
            outcome: outcome.as_sql().to_owned(),
            rang,
            skipped_count,
            left_ms,
        },
        OpenAlert::Session {
            id,
            kind,
            name,
            due_at,
        } => AlertDto::Session {
            id,
            session_kind: kind,
            name,
            due_at,
            left_ms,
        },
    }
}

/// Read only: no pass is run.
pub(crate) async fn read_sound_state(ctx: &SchedulerCtx) -> Result<SoundStateDto, ScheduleError> {
    locked!(ctx, conn => {
        let muted = store::sound_muted(&mut conn).await?;
        let (alerts, total) = store::open_alerts(&mut conn, LIST_MAX_LIMIT).await?;
        let next_due_at = store::next_due(&mut conn).await?;
        let ringing: HashMap<_, _> = ctx.ring.active(ctx.clock.as_ref()).into_iter().collect();
        Ok(SoundStateDto {
            muted,
            alerts: alerts
                .into_iter()
                .map(|alert| alert_dto(alert, &ringing))
                .collect(),
            total,
            next_due_at,
        })
    })
}

/// Silence, like the tray entry: neither the gate nor the database, so it is immediate and
/// cannot fail. No line is closed.
pub(crate) fn stop_sound(ctx: &SchedulerCtx) {
    ctx.ring.silence();
}

/// Under the gate, so that it cannot slip between a pass reading the mute and starting the sound.
/// A failed write changes nothing and the sound goes on. Unmuting replays nothing.
pub(crate) async fn set_muted(ctx: &SchedulerCtx, muted: bool) -> Result<(), ScheduleError> {
    locked!(ctx, conn => {
        let now = format_instant(now_of(ctx)?);
        store::set_sound_muted(&mut conn, muted, &now).await?;
        if muted {
            ctx.ring.silence();
        }
        Ok(())
    })
}

/// Closes lines, then stops their sound: only once the write is committed. Neither `seen_at`,
/// `ringing` nor a habit check is touched.
pub(crate) async fn close_alerts(
    ctx: &SchedulerCtx,
    items: Vec<AlertKeyDto>,
) -> Result<u64, ScheduleError> {
    if items.is_empty() || items.len() > LIST_MAX_LIMIT as usize {
        return Err(ScheduleError::invalid("items"));
    }
    let items: Vec<RingItem> = items.iter().map(ring_item).collect::<Result<_, _>>()?;
    locked!(ctx, conn => {
        let now = format_instant(now_of(ctx)?);
        let closed = store::close_alerts(&mut conn, &items, &now).await?;
        // An item whose time is over must not keep the sound on once the last active one is closed.
        ctx.ring.expire(ctx.clock.as_ref());
        forget_handled(ctx, &mut conn, &items).await;
        Ok(closed)
    })
}

#[tauri::command]
pub async fn sound_state(state: State<'_, SchedulerState>) -> Result<SoundStateDto, ScheduleError> {
    read_sound_state(&state.ctx).await
}

/// A `Result` only because an async command with a borrowed argument must return one.
#[tauri::command]
pub async fn sound_stop(state: State<'_, SchedulerState>) -> Result<(), ScheduleError> {
    stop_sound(&state.ctx);
    Ok(())
}

#[tauri::command]
pub async fn sound_set_muted(
    state: State<'_, SchedulerState>,
    muted: bool,
) -> Result<(), ScheduleError> {
    set_muted(&state.ctx, muted).await
}

#[tauri::command]
pub async fn sound_close(
    state: State<'_, SchedulerState>,
    items: Vec<AlertKeyDto>,
) -> Result<u64, ScheduleError> {
    close_alerts(&state.ctx, items).await
}
