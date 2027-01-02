//! The only file with SQL on `reminders`, `reminder_deliveries` and `time_sessions` (spec D2),
//! and the mute in `settings`: read by the scheduler, written by `sound_set_muted` only.
//! Reminders owned by a habit (`habit_id` set, spec habits) are invisible to `get_reminder`,
//! `list_reminders`, `replace_reminder`, `delete_reminder` and `unseen_deliveries`; they are
//! reachable through the `*_habit_reminder*` functions. The scheduler functions (`due_reminders`,
//! `enabled_reminders`, `write_cache`, `record_firing*`, `next_due`, `count_reminders`) see all.
//! Every value is a bound parameter. Functions take a connection: the caller (tick, commands)
//! opens one per operation with [`connect`] under the module gate (D3) and closes it with
//! [`close`]. Instants are the stored text form (`time::formats`); this file only stores them.

use super::error::ScheduleError;
use super::reminder::{Outcome, ReminderRow};
use super::ring::RingItem;
use super::session::{SessionKind, SessionRow};
use crate::data::validate::SOUND_MUTED_KEY;
use sqlx::sqlite::{SqliteConnectOptions, SqliteRow};
use sqlx::{Connection, Row, SqliteConnection};
use std::path::Path;
use std::time::Duration;

/// Production wait for a busy database.
pub const BUSY_TIMEOUT: Duration = Duration::from_secs(5);

/// A dedicated connection (D3): never creates the file, waits for a busy database, enforces
/// foreign keys (the delivery cascade).
#[cfg_attr(
    not(test),
    expect(dead_code, reason = "tests only; production uses connect_with_timeout")
)]
pub async fn connect(db: &Path) -> Result<SqliteConnection, ScheduleError> {
    connect_with_timeout(db, BUSY_TIMEOUT).await
}

/// Same as [`connect`] with an explicit busy timeout (the scheduler context carries it).
pub async fn connect_with_timeout(
    db: &Path,
    busy_timeout: Duration,
) -> Result<SqliteConnection, ScheduleError> {
    let options = SqliteConnectOptions::new()
        .filename(db)
        .create_if_missing(false)
        .busy_timeout(busy_timeout)
        .foreign_keys(true);
    Ok(SqliteConnection::connect_with(&options).await?)
}

pub async fn close(conn: SqliteConnection) {
    // The statements are already committed or failed: a close error changes nothing.
    if conn.close().await.is_err() {
        eprintln!("schedule: closing a database connection failed");
    }
}

/// A row of `reminder_deliveries`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeliveryRow {
    pub reminder_id: String,
    pub occurrence_key: String,
    pub due_at: String,
    pub outcome: Outcome,
    pub skipped_count: u32,
    pub seen_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// An unseen delivery joined with its reminder's title and time zone.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnseenDelivery {
    pub reminder_id: String,
    pub title: String,
    pub time_zone: String,
    pub occurrence_key: String,
    pub due_at: String,
    pub outcome: Outcome,
    pub skipped_count: u32,
    pub seen_at: Option<String>,
    pub created_at: String,
    pub alarm: bool,
    pub rang: bool,
}

/// One delivery, by its primary key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SeenKey {
    pub reminder_id: String,
    pub occurrence_key: String,
}

/// Which deliveries `mark_seen` touches.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SeenTarget<'a> {
    All,
    Keys(&'a [SeenKey]),
}

/// Keyset cursor of the session history: `(started_at, id)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HistoryCursor<'a> {
    pub started_at: &'a str,
    pub id: &'a str,
}

macro_rules! reminder_select {
    ($tail:literal) => {
        concat!(
            "SELECT id, title, start_local, time_zone, rrule, exdates, enabled, ",
            "next_fire_at, next_fire_key, habit_id, alarm, created_at, updated_at ",
            $tail
        )
    };
}

macro_rules! session_select {
    ($tail:literal) => {
        concat!(
            "SELECT id, kind, label, started_at, ends_at, ended_at, end_reason, ",
            "paused_at, paused_ms, ringing, created_at, updated_at ",
            $tail
        )
    };
}

fn corrupt() -> ScheduleError {
    eprintln!("schedule: unreadable row");
    ScheduleError::Database
}

fn reminder_from(row: &SqliteRow) -> Result<ReminderRow, ScheduleError> {
    Ok(ReminderRow {
        id: row.try_get("id")?,
        title: row.try_get("title")?,
        start_local: row.try_get("start_local")?,
        time_zone: row.try_get("time_zone")?,
        rrule: row.try_get("rrule")?,
        exdates: row.try_get("exdates")?,
        enabled: row.try_get::<i64, _>("enabled")? != 0,
        next_fire_at: row.try_get("next_fire_at")?,
        next_fire_key: row.try_get("next_fire_key")?,
        habit_id: row.try_get("habit_id")?,
        alarm: row.try_get::<i64, _>("alarm")? != 0,
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

fn session_from(row: &SqliteRow) -> Result<SessionRow, ScheduleError> {
    let kind: String = row.try_get("kind")?;
    Ok(SessionRow {
        id: row.try_get("id")?,
        kind: SessionKind::from_sql(&kind).ok_or_else(corrupt)?,
        label: row.try_get("label")?,
        started_at: row.try_get("started_at")?,
        ends_at: row.try_get("ends_at")?,
        ended_at: row.try_get("ended_at")?,
        end_reason: row.try_get("end_reason")?,
        paused_at: row.try_get("paused_at")?,
        paused_ms: row.try_get("paused_ms")?,
        ringing: row.try_get::<i64, _>("ringing")? != 0,
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

#[cfg_attr(
    not(test),
    expect(dead_code, reason = "tests only; used by get_delivery")
)]
fn delivery_from(row: &SqliteRow) -> Result<DeliveryRow, ScheduleError> {
    let outcome: String = row.try_get("outcome")?;
    let skipped: i64 = row.try_get("skipped_count")?;
    Ok(DeliveryRow {
        reminder_id: row.try_get("reminder_id")?,
        occurrence_key: row.try_get("occurrence_key")?,
        due_at: row.try_get("due_at")?,
        outcome: Outcome::from_sql(&outcome).ok_or_else(corrupt)?,
        skipped_count: u32::try_from(skipped).map_err(|_| corrupt())?,
        seen_at: row.try_get("seen_at")?,
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

fn unseen_from(row: &SqliteRow) -> Result<UnseenDelivery, ScheduleError> {
    let outcome: String = row.try_get("outcome")?;
    let skipped: i64 = row.try_get("skipped_count")?;
    Ok(UnseenDelivery {
        reminder_id: row.try_get("reminder_id")?,
        title: row.try_get("title")?,
        time_zone: row.try_get("time_zone")?,
        occurrence_key: row.try_get("occurrence_key")?,
        due_at: row.try_get("due_at")?,
        outcome: Outcome::from_sql(&outcome).ok_or_else(corrupt)?,
        skipped_count: u32::try_from(skipped).map_err(|_| corrupt())?,
        seen_at: row.try_get("seen_at")?,
        created_at: row.try_get("created_at")?,
        alarm: row.try_get::<i64, _>("alarm")? != 0,
        rang: row.try_get::<i64, _>("rang")? != 0,
    })
}

// ---------------------------------------------------------------------------------------------
// reminders
// ---------------------------------------------------------------------------------------------

pub async fn insert_reminder(
    conn: &mut SqliteConnection,
    row: &ReminderRow,
) -> Result<(), ScheduleError> {
    sqlx::query(
        "INSERT INTO reminders (id, title, start_local, time_zone, rrule, exdates, enabled, \
         next_fire_at, next_fire_key, created_at, updated_at, habit_id, alarm) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
    )
    .bind(&row.id)
    .bind(&row.title)
    .bind(&row.start_local)
    .bind(&row.time_zone)
    .bind(row.rrule.as_deref())
    .bind(&row.exdates)
    .bind(i64::from(row.enabled))
    .bind(row.next_fire_at.as_deref())
    .bind(row.next_fire_key.as_deref())
    .bind(&row.created_at)
    .bind(&row.updated_at)
    .bind(row.habit_id.as_deref())
    .bind(i64::from(row.alarm))
    .execute(conn)
    .await?;
    Ok(())
}

/// Inserts a reminder inside a `BEGIN IMMEDIATE` transaction after checking that fewer than
/// `max` exist (`LimitReached`). An existing id gives `Conflict`.
pub async fn insert_reminder_limited(
    conn: &mut SqliteConnection,
    row: &ReminderRow,
    max: i64,
) -> Result<(), ScheduleError> {
    let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
    if count_reminders(&mut tx).await? >= max {
        return Err(ScheduleError::LimitReached);
    }
    insert_reminder(&mut tx, row).await?;
    tx.commit().await?;
    Ok(())
}

/// Replaces the editable fields and the cache of a reminder (`created_at` is kept). `false` if
/// the reminder does not exist.
pub async fn replace_reminder(
    conn: &mut SqliteConnection,
    row: &ReminderRow,
) -> Result<bool, ScheduleError> {
    let result = sqlx::query(
        "UPDATE reminders SET title = ?2, start_local = ?3, time_zone = ?4, rrule = ?5, \
         exdates = ?6, enabled = ?7, next_fire_at = ?8, next_fire_key = ?9, updated_at = ?10 \
         WHERE id = ?1 AND habit_id IS NULL",
    )
    .bind(&row.id)
    .bind(&row.title)
    .bind(&row.start_local)
    .bind(&row.time_zone)
    .bind(row.rrule.as_deref())
    .bind(&row.exdates)
    .bind(i64::from(row.enabled))
    .bind(row.next_fire_at.as_deref())
    .bind(row.next_fire_key.as_deref())
    .bind(&row.updated_at)
    .execute(conn)
    .await?;
    Ok(result.rows_affected() > 0)
}

/// Deletes a reminder; its deliveries go with it (cascade). `false` if absent.
pub async fn delete_reminder(conn: &mut SqliteConnection, id: &str) -> Result<bool, ScheduleError> {
    let result = sqlx::query("DELETE FROM reminders WHERE id = ?1 AND habit_id IS NULL")
        .bind(id)
        .execute(conn)
        .await?;
    Ok(result.rows_affected() > 0)
}

pub async fn get_reminder(
    conn: &mut SqliteConnection,
    id: &str,
) -> Result<Option<ReminderRow>, ScheduleError> {
    let row = sqlx::query(reminder_select!(
        "FROM reminders WHERE id = ?1 AND habit_id IS NULL"
    ))
    .bind(id)
    .fetch_optional(conn)
    .await?;
    row.as_ref().map(reminder_from).transpose()
}

/// All reminders: scheduled first by next occurrence, then the others by title.
pub async fn list_reminders(
    conn: &mut SqliteConnection,
) -> Result<Vec<ReminderRow>, ScheduleError> {
    let rows = sqlx::query(reminder_select!(
        "FROM reminders WHERE habit_id IS NULL \
         ORDER BY next_fire_at IS NULL, next_fire_at, title COLLATE NOCASE, id"
    ))
    .fetch_all(conn)
    .await?;
    rows.iter().map(reminder_from).collect()
}

pub async fn count_reminders(conn: &mut SqliteConnection) -> Result<i64, ScheduleError> {
    Ok(sqlx::query_scalar("SELECT COUNT(*) FROM reminders")
        .fetch_one(conn)
        .await?)
}

/// Enabled reminders whose cached next occurrence is `<= now`, oldest first.
pub async fn due_reminders(
    conn: &mut SqliteConnection,
    now: &str,
    limit: i64,
) -> Result<Vec<ReminderRow>, ScheduleError> {
    let rows = sqlx::query(reminder_select!(
        "FROM reminders \
         WHERE enabled = 1 AND next_fire_at IS NOT NULL AND next_fire_at <= ?1 \
         ORDER BY next_fire_at, id LIMIT ?2"
    ))
    .bind(now)
    .bind(limit)
    .fetch_all(conn)
    .await?;
    rows.iter().map(reminder_from).collect()
}

/// Every enabled reminder (startup safety net: the cache is recomputed for all of them).
pub async fn enabled_reminders(
    conn: &mut SqliteConnection,
) -> Result<Vec<ReminderRow>, ScheduleError> {
    let rows = sqlx::query(reminder_select!(
        "FROM reminders WHERE enabled = 1 ORDER BY id"
    ))
    .fetch_all(conn)
    .await?;
    rows.iter().map(reminder_from).collect()
}

/// Compare-and-write of the cache: only if `next_fire_at` still equals `expected`. `updated_at`
/// is left alone (the cache is not a user edit). Returns the rows changed.
pub async fn write_cache(
    conn: &mut SqliteConnection,
    id: &str,
    expected: Option<&str>,
    next: Option<(&str, &str)>,
) -> Result<u64, ScheduleError> {
    let result = sqlx::query(
        "UPDATE reminders SET next_fire_at = ?2, next_fire_key = ?3 \
         WHERE id = ?1 AND next_fire_at IS ?4",
    )
    .bind(id)
    .bind(next.map(|(at, _)| at))
    .bind(next.map(|(_, key)| key))
    .bind(expected)
    .execute(conn)
    .await?;
    Ok(result.rows_affected())
}

/// One transaction (`BEGIN IMMEDIATE`): records the delivery (if any) and advances the cache
/// (D5). The line of the sound bar is opened with it (`alert_open`), except for a habit reminder
/// that is not on time; an on time habit delivery closes the older lines of the same habit.
/// Returns `true` when the delivery row was created by this call (so the caller may show
/// its toast), `false` when it already existed, when there was no delivery, or when the cache
/// no longer held `expected` (then nothing is written).
#[cfg_attr(
    not(test),
    expect(dead_code, reason = "tests only; the pass uses record_firing_detailed")
)]
pub async fn record_firing(
    conn: &mut SqliteConnection,
    reminder_id: &str,
    expected: Option<&str>,
    delivery: Option<&DeliveryRow>,
    next: Option<(&str, &str)>,
) -> Result<bool, ScheduleError> {
    Ok(
        record_firing_detailed(conn, reminder_id, expected, delivery, next)
            .await?
            .inserted,
    )
}

/// What [`record_firing_detailed`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Firing {
    /// The compare-and-write on the cache changed a row (otherwise nothing was written).
    pub written: bool,
    /// The delivery row was created by this call.
    pub inserted: bool,
}

/// [`record_firing`] that also tells whether the compare-and-write wrote.
pub async fn record_firing_detailed(
    conn: &mut SqliteConnection,
    reminder_id: &str,
    expected: Option<&str>,
    delivery: Option<&DeliveryRow>,
    next: Option<(&str, &str)>,
) -> Result<Firing, ScheduleError> {
    let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
    // Compare-and-write first: a reminder that was deleted or whose cache moved writes nothing.
    let changed = write_cache(&mut tx, reminder_id, expected, next).await?;
    if changed == 0 {
        tx.rollback().await?;
        return Ok(Firing {
            written: false,
            inserted: false,
        });
    }
    let inserted =
        match delivery {
            Some(d) => sqlx::query(
                "INSERT INTO reminder_deliveries (reminder_id, occurrence_key, due_at, outcome, \
                 skipped_count, seen_at, created_at, updated_at, alert_open) \
                 VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, ?6, \
                 ?4 = 'on_time' OR (SELECT habit_id FROM reminders WHERE id = ?1) IS NULL) \
                 ON CONFLICT (reminder_id, occurrence_key) DO NOTHING",
            )
            .bind(&d.reminder_id)
            .bind(&d.occurrence_key)
            .bind(&d.due_at)
            .bind(d.outcome.as_sql())
            .bind(i64::from(d.skipped_count))
            .bind(&d.created_at)
            .execute(&mut *tx)
            .await?
            .rows_affected()
                > 0,
            None => false,
        };
    // A habit has at most one line: the new one replaces those of the days before.
    if let Some(d) = delivery.filter(|d| inserted && d.outcome == Outcome::OnTime) {
        sqlx::query(
            "UPDATE reminder_deliveries SET alert_open = 0, updated_at = ?3 \
             WHERE reminder_id = ?1 AND occurrence_key <> ?2 AND alert_open = 1 \
             AND (SELECT habit_id FROM reminders WHERE id = ?1) IS NOT NULL",
        )
        .bind(&d.reminder_id)
        .bind(&d.occurrence_key)
        .bind(&d.updated_at)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(Firing {
        written: true,
        inserted,
    })
}

// ---------------------------------------------------------------------------------------------
// reminders owned by a habit (spec habits 4.2)
// ---------------------------------------------------------------------------------------------

/// The reminder owned by `habit_id`, if any.
pub async fn get_habit_reminder(
    conn: &mut SqliteConnection,
    habit_id: &str,
) -> Result<Option<ReminderRow>, ScheduleError> {
    let row = sqlx::query(reminder_select!("FROM reminders WHERE habit_id = ?1"))
        .bind(habit_id)
        .fetch_optional(conn)
        .await?;
    row.as_ref().map(reminder_from).transpose()
}

/// Every reminder owned by a habit, by owner.
pub async fn list_habit_reminders(
    conn: &mut SqliteConnection,
) -> Result<Vec<ReminderRow>, ScheduleError> {
    let rows = sqlx::query(reminder_select!(
        "FROM reminders WHERE habit_id IS NOT NULL ORDER BY habit_id"
    ))
    .fetch_all(conn)
    .await?;
    rows.iter().map(reminder_from).collect()
}

/// Same as `replace_reminder` but only for the reminder owned by `row.habit_id`.
pub async fn replace_habit_reminder(
    conn: &mut SqliteConnection,
    row: &ReminderRow,
) -> Result<bool, ScheduleError> {
    let result = sqlx::query(
        "UPDATE reminders SET title = ?2, start_local = ?3, time_zone = ?4, rrule = ?5, \
         exdates = ?6, enabled = ?7, next_fire_at = ?8, next_fire_key = ?9, updated_at = ?10 \
         WHERE id = ?1 AND habit_id = ?11",
    )
    .bind(&row.id)
    .bind(&row.title)
    .bind(&row.start_local)
    .bind(&row.time_zone)
    .bind(row.rrule.as_deref())
    .bind(&row.exdates)
    .bind(i64::from(row.enabled))
    .bind(row.next_fire_at.as_deref())
    .bind(row.next_fire_key.as_deref())
    .bind(&row.updated_at)
    .bind(row.habit_id.as_deref())
    .execute(conn)
    .await?;
    Ok(result.rows_affected() > 0)
}

/// Deletes the reminder owned by `habit_id` (its deliveries go with it). `false` if none.
pub async fn delete_habit_reminder(
    conn: &mut SqliteConnection,
    habit_id: &str,
) -> Result<bool, ScheduleError> {
    let result = sqlx::query("DELETE FROM reminders WHERE habit_id = ?1")
        .bind(habit_id)
        .execute(conn)
        .await?;
    Ok(result.rows_affected() > 0)
}

/// Disables the reminder owned by `habit_id` and clears its cache. `false` if none.
pub async fn disable_habit_reminder(
    conn: &mut SqliteConnection,
    habit_id: &str,
    now: &str,
) -> Result<bool, ScheduleError> {
    let result = sqlx::query(
        "UPDATE reminders SET enabled = 0, next_fire_at = NULL, next_fire_key = NULL, \
         updated_at = ?2 WHERE habit_id = ?1",
    )
    .bind(habit_id)
    .bind(now)
    .execute(conn)
    .await?;
    Ok(result.rows_affected() > 0)
}

/// Compare-and-write of the derived exceptions and of the cache: only if `next_fire_at` still
/// equals `expected_cache`. `updated_at` is left alone (derived state, like the cache). Returns
/// the rows changed.
pub async fn write_reminder_exdates(
    conn: &mut SqliteConnection,
    id: &str,
    exdates_json: &str,
    expected_cache: Option<&str>,
    new_cache: Option<(&str, &str)>,
) -> Result<u64, ScheduleError> {
    let result = sqlx::query(
        "UPDATE reminders SET exdates = ?2, next_fire_at = ?3, next_fire_key = ?4 \
         WHERE id = ?1 AND habit_id IS NOT NULL AND next_fire_at IS ?5",
    )
    .bind(id)
    .bind(exdates_json)
    .bind(new_cache.map(|(at, _)| at))
    .bind(new_cache.map(|(_, key)| key))
    .bind(expected_cache)
    .execute(conn)
    .await?;
    Ok(result.rows_affected())
}

// ---------------------------------------------------------------------------------------------
// deliveries
// ---------------------------------------------------------------------------------------------

#[cfg_attr(not(test), expect(dead_code, reason = "tests only"))]
pub async fn get_delivery(
    conn: &mut SqliteConnection,
    reminder_id: &str,
    occurrence_key: &str,
) -> Result<Option<DeliveryRow>, ScheduleError> {
    let row = sqlx::query(
        "SELECT reminder_id, occurrence_key, due_at, outcome, skipped_count, seen_at, \
         created_at, updated_at FROM reminder_deliveries \
         WHERE reminder_id = ?1 AND occurrence_key = ?2",
    )
    .bind(reminder_id)
    .bind(occurrence_key)
    .fetch_optional(conn)
    .await?;
    row.as_ref().map(delivery_from).transpose()
}

pub async fn unseen_deliveries(
    conn: &mut SqliteConnection,
    limit: i64,
) -> Result<Vec<UnseenDelivery>, ScheduleError> {
    let rows = sqlx::query(
        "SELECT d.reminder_id, r.title, r.time_zone, d.occurrence_key, d.due_at, d.outcome, \
         d.skipped_count, d.seen_at, d.created_at, r.alarm, d.rang \
         FROM reminder_deliveries d JOIN reminders r ON r.id = d.reminder_id \
         WHERE d.seen_at IS NULL AND r.habit_id IS NULL \
         ORDER BY d.created_at DESC, d.reminder_id, d.occurrence_key LIMIT ?1",
    )
    .bind(limit)
    .fetch_all(conn)
    .await?;
    rows.iter().map(unseen_from).collect()
}

/// Marks unseen deliveries as seen, which closes their line; returns the number of rows changed.
/// A list is one transaction; an item already seen or deleted is ignored.
pub async fn mark_seen(
    conn: &mut SqliteConnection,
    target: SeenTarget<'_>,
    now: &str,
) -> Result<u64, ScheduleError> {
    match target {
        SeenTarget::All => mark_seen_where(conn, None, now).await,
        SeenTarget::Keys(keys) => {
            let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
            let mut changed = 0;
            for key in keys {
                changed += mark_seen_where(&mut tx, Some(key), now).await?;
            }
            tx.commit().await?;
            Ok(changed)
        }
    }
}

async fn mark_seen_where(
    conn: &mut SqliteConnection,
    key: Option<&SeenKey>,
    now: &str,
) -> Result<u64, ScheduleError> {
    let result = sqlx::query(
        "UPDATE reminder_deliveries SET seen_at = ?1, alert_open = 0, updated_at = ?1 \
         WHERE seen_at IS NULL AND (?2 IS NULL OR (reminder_id = ?2 AND occurrence_key = ?3))",
    )
    .bind(now)
    .bind(key.map(|k| k.reminder_id.as_str()))
    .bind(key.map(|k| k.occurrence_key.as_str()))
    .execute(conn)
    .await?;
    Ok(result.rows_affected())
}

// ---------------------------------------------------------------------------------------------
// sound bar (spec reliable-reminders)
// ---------------------------------------------------------------------------------------------

/// Muted only if the setting is exactly `true`: an absent or unreadable value rings.
pub async fn sound_muted(conn: &mut SqliteConnection) -> Result<bool, ScheduleError> {
    let value: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = ?1")
        .bind(SOUND_MUTED_KEY)
        .fetch_optional(conn)
        .await?;
    Ok(value.as_deref() == Some("true"))
}

/// Writes the mute. The caller holds the module gate (spec reliable-reminders R-T5); the generic
/// settings commands refuse this key. Deliberately outside the `MAX_SETTINGS` bound: refusing the
/// row would leave no way to mute the sound.
pub async fn set_sound_muted(
    conn: &mut SqliteConnection,
    muted: bool,
    now: &str,
) -> Result<(), ScheduleError> {
    sqlx::query(
        "INSERT INTO settings (key, value, created_at, updated_at) VALUES (?1, ?2, ?3, ?3) \
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
    .bind(SOUND_MUTED_KEY)
    .bind(if muted { "true" } else { "false" })
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}

/// An open line of the sound bar, with the current title or label.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OpenAlert {
    /// A reminder, an alarm or a habit reminder.
    Reminder {
        reminder_id: String,
        occurrence_key: String,
        habit: bool,
        name: String,
        time_zone: String,
        due_at: String,
        outcome: Outcome,
        rang: bool,
        skipped_count: u32,
    },
    /// A timer or a pomodoro phase.
    Session {
        id: String,
        kind: SessionKind,
        name: String,
        due_at: String,
    },
}

impl OpenAlert {
    /// What it is in the ring.
    pub fn item(&self) -> RingItem {
        match self {
            Self::Reminder {
                reminder_id,
                occurrence_key,
                ..
            } => RingItem::Delivery {
                reminder_id: reminder_id.clone(),
                occurrence_key: occurrence_key.clone(),
            },
            Self::Session { id, .. } => RingItem::Session(id.clone()),
        }
    }
}

/// `alert_open = 1` must stay a literal: with a bound parameter, SQLite does not use the partial
/// indexes of V16, and the whole history would be read every time. `CROSS JOIN` is only a
/// precaution that pins the deliveries as the outer loop: the plan is the same without it.
/// Habits are not filtered out.
pub(crate) const OPEN_ALERTS_SQL: &str = "\
    SELECT a.*, COUNT(*) OVER () AS total FROM (\
    SELECT d.reminder_id AS id, d.occurrence_key AS occurrence_key, \
    r.habit_id IS NOT NULL AS habit, r.title AS name, r.time_zone AS time_zone, \
    d.due_at AS due_at, d.outcome AS outcome, d.rang AS rang, \
    d.skipped_count AS skipped_count, NULL AS kind \
    FROM reminder_deliveries d CROSS JOIN reminders r ON r.id = d.reminder_id \
    WHERE d.alert_open = 1 \
    UNION ALL \
    SELECT id, NULL, 0, label, NULL, ends_at, NULL, 0, 0, kind \
    FROM time_sessions WHERE alert_open = 1) AS a \
    ORDER BY a.due_at DESC, a.id, a.occurrence_key LIMIT ?1";

fn open_alert_from(row: &SqliteRow) -> Result<OpenAlert, ScheduleError> {
    if let Some(kind) = row.try_get::<Option<String>, _>("kind")? {
        return Ok(OpenAlert::Session {
            id: row.try_get("id")?,
            kind: SessionKind::from_sql(&kind).ok_or_else(corrupt)?,
            name: row.try_get("name")?,
            due_at: row.try_get("due_at")?,
        });
    }
    let outcome: String = row.try_get("outcome")?;
    let skipped: i64 = row.try_get("skipped_count")?;
    Ok(OpenAlert::Reminder {
        reminder_id: row.try_get("id")?,
        occurrence_key: row.try_get("occurrence_key")?,
        habit: row.try_get::<i64, _>("habit")? != 0,
        name: row.try_get("name")?,
        time_zone: row.try_get("time_zone")?,
        due_at: row.try_get("due_at")?,
        outcome: Outcome::from_sql(&outcome).ok_or_else(corrupt)?,
        rang: row.try_get::<i64, _>("rang")? != 0,
        skipped_count: u32::try_from(skipped).map_err(|_| corrupt())?,
    })
}

/// The `limit` most recent open lines, by `due_at` descending, and the number of all of them.
pub async fn open_alerts(
    conn: &mut SqliteConnection,
    limit: u32,
) -> Result<(Vec<OpenAlert>, u64), ScheduleError> {
    let rows = sqlx::query(OPEN_ALERTS_SQL)
        .bind(i64::from(limit))
        .fetch_all(conn)
        .await?;
    let total = match rows.first() {
        Some(row) => u64::try_from(row.try_get::<i64, _>("total")?).map_err(|_| corrupt())?,
        None => 0,
    };
    let alerts = rows.iter().map(open_alert_from).collect::<Result<_, _>>()?;
    Ok((alerts, total))
}

/// Closes, in one transaction, the lines of `items` that are still open, and returns their number.
/// An item already closed, seen or deleted is ignored. Nothing is acknowledged.
pub async fn close_alerts(
    conn: &mut SqliteConnection,
    items: &[RingItem],
    now: &str,
) -> Result<u64, ScheduleError> {
    let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
    let mut closed = 0;
    for item in items {
        let query = match item {
            RingItem::Session(id) => sqlx::query(
                "UPDATE time_sessions SET alert_open = 0, updated_at = ?2 \
                 WHERE id = ?1 AND alert_open = 1",
            )
            .bind(id)
            .bind(now),
            RingItem::Delivery {
                reminder_id,
                occurrence_key,
            } => sqlx::query(
                "UPDATE reminder_deliveries SET alert_open = 0, updated_at = ?3 \
                 WHERE reminder_id = ?1 AND occurrence_key = ?2 AND alert_open = 1",
            )
            .bind(reminder_id)
            .bind(occurrence_key)
            .bind(now),
        };
        closed += query.execute(&mut *tx).await?.rows_affected();
    }
    tx.commit().await?;
    Ok(closed)
}

/// Records, in one transaction, that the sound was played for the deliveries of `items` (the
/// sessions have no such mark).
pub async fn mark_rang(
    conn: &mut SqliteConnection,
    items: &[&RingItem],
    now: &str,
) -> Result<(), ScheduleError> {
    if !items
        .iter()
        .any(|item| matches!(item, RingItem::Delivery { .. }))
    {
        return Ok(());
    }
    let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
    for item in items {
        let RingItem::Delivery {
            reminder_id,
            occurrence_key,
        } = item
        else {
            continue;
        };
        sqlx::query(
            "UPDATE reminder_deliveries SET rang = 1, updated_at = ?3 \
             WHERE reminder_id = ?1 AND occurrence_key = ?2",
        )
        .bind(reminder_id)
        .bind(occurrence_key)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// Closes the open lines of the habit `habit_id`: those of the day `day` (`YYYY-MM-DD`, the
/// date of the nominal time, as for the exceptions), or all of them.
pub async fn close_habit_alerts(
    conn: &mut SqliteConnection,
    habit_id: &str,
    day: Option<&str>,
    now: &str,
) -> Result<(), ScheduleError> {
    sqlx::query(
        "UPDATE reminder_deliveries SET alert_open = 0, updated_at = ?3 \
         WHERE alert_open = 1 \
         AND reminder_id IN (SELECT id FROM reminders WHERE habit_id = ?1) \
         AND (?2 IS NULL OR substr(occurrence_key, 1, 10) = ?2)",
    )
    .bind(habit_id)
    .bind(day)
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// sessions
// ---------------------------------------------------------------------------------------------

/// What « Quitter » has to warn about (spec reliable-reminders 7.1).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Imminent {
    /// How many reminders are due within the bound.
    pub count: u32,
    /// Title, time zone and nominal key of the first one.
    pub title: String,
    pub time_zone: String,
    pub key: String,
}

/// Enabled reminders and alarms, habit reminders excluded, due at `until` at the latest: an
/// overdue one that no pass has handled yet counts too. `until` must be written by
/// `format_instant`, as the texts are compared.
pub async fn imminent_reminders(
    conn: &mut SqliteConnection,
    until: &str,
) -> Result<Option<Imminent>, ScheduleError> {
    let row = sqlx::query(
        "SELECT title, time_zone, next_fire_key, COUNT(*) OVER () AS total FROM reminders \
         WHERE enabled = 1 AND habit_id IS NULL AND next_fire_at IS NOT NULL \
         AND next_fire_at <= ?1 ORDER BY next_fire_at, id LIMIT 1",
    )
    .bind(until)
    .fetch_optional(conn)
    .await?;
    row.map(|row| {
        let total: i64 = row.try_get("total")?;
        Ok(Imminent {
            count: u32::try_from(total).unwrap_or(u32::MAX),
            title: row.try_get("title")?,
            time_zone: row.try_get("time_zone")?,
            key: row.try_get("next_fire_key")?,
        })
    })
    .transpose()
}

/// Sessions that are running or wait for an acknowledgement: what the limit of
/// `MAX_RUNNING_SESSIONS` counts.
async fn count_active_sessions(conn: &mut SqliteConnection) -> Result<i64, ScheduleError> {
    Ok(sqlx::query_scalar(
        "SELECT COUNT(*) FROM time_sessions WHERE ended_at IS NULL OR ringing = 1",
    )
    .fetch_one(conn)
    .await?)
}

/// The insert itself; the callers check the bounds in the same transaction.
async fn insert_session_row(
    conn: &mut SqliteConnection,
    row: &SessionRow,
) -> Result<(), ScheduleError> {
    sqlx::query(
        "INSERT INTO time_sessions (id, kind, label, started_at, ends_at, ended_at, end_reason, \
         paused_at, paused_ms, ringing, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
    )
    .bind(&row.id)
    .bind(row.kind.as_sql())
    .bind(&row.label)
    .bind(&row.started_at)
    .bind(row.ends_at.as_deref())
    .bind(row.ended_at.as_deref())
    .bind(row.end_reason.as_deref())
    .bind(row.paused_at.as_deref())
    .bind(row.paused_ms)
    .bind(i64::from(row.ringing))
    .bind(&row.created_at)
    .bind(&row.updated_at)
    .execute(conn)
    .await?;
    Ok(())
}

/// Inserts a new running session inside a `BEGIN IMMEDIATE` transaction after checking the
/// bounds: at most `max_running` active sessions (`LimitReached`) and a single running
/// pomodoro (`AlreadyRunning`). An existing id gives `Conflict`.
pub async fn insert_session(
    conn: &mut SqliteConnection,
    row: &SessionRow,
    max_running: i64,
) -> Result<(), ScheduleError> {
    let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
    if count_active_sessions(&mut tx).await? >= max_running {
        return Err(ScheduleError::LimitReached);
    }
    if row.kind.is_pomodoro() {
        let pomodoros: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM time_sessions WHERE ended_at IS NULL AND kind IN \
             ('pomodoro_work', 'pomodoro_short_break', 'pomodoro_long_break')",
        )
        .fetch_one(&mut *tx)
        .await?;
        if pomodoros > 0 {
            return Err(ScheduleError::AlreadyRunning);
        }
    }
    insert_session_row(&mut tx, row).await?;
    // Starting a phase handles the previous one: at most one pomodoro line.
    if row.kind.is_pomodoro() {
        sqlx::query(
            "UPDATE time_sessions SET alert_open = 0, updated_at = ?2 \
             WHERE alert_open = 1 AND id <> ?1 AND kind IN \
             ('pomodoro_work', 'pomodoro_short_break', 'pomodoro_long_break')",
        )
        .bind(&row.id)
        .bind(&row.created_at)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

/// How a running session is closed by a stop, a pause being over at the same time.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionClose {
    pub ended_at: String,
    /// The end pushed back by the current pause (`None` for a stopwatch).
    pub ends_at: Option<String>,
    /// Length of the current pause, 0 if not paused.
    pub added_pause_ms: i64,
}

/// Stops a running session, paused or not, in one statement. `false` if it was not running.
pub async fn close_session(
    conn: &mut SqliteConnection,
    id: &str,
    close: &SessionClose,
    now: &str,
) -> Result<bool, ScheduleError> {
    let result = sqlx::query(
        "UPDATE time_sessions SET ended_at = ?2, end_reason = 'stopped', ends_at = ?3, \
         paused_ms = paused_ms + ?4, paused_at = NULL, updated_at = ?5 \
         WHERE id = ?1 AND ended_at IS NULL",
    )
    .bind(id)
    .bind(&close.ended_at)
    .bind(close.ends_at.as_deref())
    .bind(close.added_pause_ms)
    .bind(now)
    .execute(conn)
    .await?;
    Ok(result.rows_affected() > 0)
}

/// Pauses a running session. `false` if it was not running or already paused.
pub async fn pause_session(
    conn: &mut SqliteConnection,
    id: &str,
    paused_at: &str,
    now: &str,
) -> Result<bool, ScheduleError> {
    let result = sqlx::query(
        "UPDATE time_sessions SET paused_at = ?2, updated_at = ?3 \
         WHERE id = ?1 AND ended_at IS NULL AND paused_at IS NULL",
    )
    .bind(id)
    .bind(paused_at)
    .bind(now)
    .execute(conn)
    .await?;
    Ok(result.rows_affected() > 0)
}

/// Ends a pause: adds its length to the total and sets the pushed back end. `false` if the
/// session was not paused.
pub async fn resume_session(
    conn: &mut SqliteConnection,
    id: &str,
    added_pause_ms: i64,
    ends_at: Option<&str>,
    now: &str,
) -> Result<bool, ScheduleError> {
    let result = sqlx::query(
        "UPDATE time_sessions SET paused_at = NULL, paused_ms = paused_ms + ?2, ends_at = ?3, \
         updated_at = ?4 WHERE id = ?1 AND ended_at IS NULL AND paused_at IS NOT NULL",
    )
    .bind(id)
    .bind(added_pause_ms)
    .bind(ends_at)
    .bind(now)
    .execute(conn)
    .await?;
    Ok(result.rows_affected() > 0)
}

/// Acknowledges a ringing session. `false` if it was not ringing.
pub async fn acknowledge_session(
    conn: &mut SqliteConnection,
    id: &str,
    now: &str,
) -> Result<bool, ScheduleError> {
    let result = sqlx::query(
        "UPDATE time_sessions SET ringing = 0, alert_open = 0, updated_at = ?2 \
         WHERE id = ?1 AND ringing = 1",
    )
    .bind(id)
    .bind(now)
    .execute(conn)
    .await?;
    Ok(result.rows_affected() > 0)
}

/// One transaction: closes `old_id` if it still runs (`close`), otherwise acknowledges it, then
/// inserts `row` if the limit allows it (`LimitReached`, and nothing is written). An existing id
/// gives `Conflict`.
pub async fn restart_session(
    conn: &mut SqliteConnection,
    old_id: &str,
    close: Option<&SessionClose>,
    row: &SessionRow,
    max_running: i64,
) -> Result<(), ScheduleError> {
    let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
    match close {
        Some(close) => close_session(&mut tx, old_id, close, &row.created_at).await?,
        None => acknowledge_session(&mut tx, old_id, &row.created_at).await?,
    };
    if count_active_sessions(&mut tx).await? >= max_running {
        return Err(ScheduleError::LimitReached);
    }
    insert_session_row(&mut tx, row).await?;
    tx.commit().await?;
    Ok(())
}

/// Those of `items` that no longer wait for the user: their line is closed or their row is gone.
/// One rule for all, as everything that handles an item closes its line.
pub async fn handled_items(
    conn: &mut SqliteConnection,
    items: Vec<RingItem>,
) -> Result<Vec<RingItem>, ScheduleError> {
    let mut handled = Vec::new();
    for item in items {
        let query = match &item {
            RingItem::Session(id) => {
                sqlx::query("SELECT 1 FROM time_sessions WHERE id = ?1 AND alert_open = 1").bind(id)
            }
            RingItem::Delivery {
                reminder_id,
                occurrence_key,
            } => sqlx::query(
                "SELECT 1 FROM reminder_deliveries \
                 WHERE reminder_id = ?1 AND occurrence_key = ?2 AND alert_open = 1",
            )
            .bind(reminder_id)
            .bind(occurrence_key),
        };
        if query.fetch_optional(&mut *conn).await?.is_none() {
            handled.push(item);
        }
    }
    Ok(handled)
}

pub async fn get_session(
    conn: &mut SqliteConnection,
    id: &str,
) -> Result<Option<SessionRow>, ScheduleError> {
    let row = sqlx::query(session_select!("FROM time_sessions WHERE id = ?1"))
        .bind(id)
        .fetch_optional(conn)
        .await?;
    row.as_ref().map(session_from).transpose()
}

pub async fn list_running_sessions(
    conn: &mut SqliteConnection,
) -> Result<Vec<SessionRow>, ScheduleError> {
    let rows = sqlx::query(session_select!(
        "FROM time_sessions WHERE ended_at IS NULL OR ringing = 1 \
         ORDER BY started_at, id"
    ))
    .fetch_all(conn)
    .await?;
    rows.iter().map(session_from).collect()
}

/// Finished sessions (those that still ring excluded), newest first, after `before` (exclusive) when given.
pub async fn session_history(
    conn: &mut SqliteConnection,
    before: Option<HistoryCursor<'_>>,
    limit: i64,
) -> Result<Vec<SessionRow>, ScheduleError> {
    let rows = sqlx::query(session_select!(
        "FROM time_sessions \
         WHERE ended_at IS NOT NULL AND ringing = 0 \
         AND (?1 IS NULL OR started_at < ?1 OR (started_at = ?1 AND id < ?2)) \
         ORDER BY started_at DESC, id DESC LIMIT ?3"
    ))
    .bind(before.map(|c| c.started_at))
    .bind(before.map(|c| c.id))
    .bind(limit)
    .fetch_all(conn)
    .await?;
    rows.iter().map(session_from).collect()
}

/// Running, not paused countdowns and pomodoro phases whose `ends_at` is `<= now`, oldest first.
pub async fn due_sessions(
    conn: &mut SqliteConnection,
    now: &str,
    limit: i64,
) -> Result<Vec<SessionRow>, ScheduleError> {
    let rows = sqlx::query(session_select!(
        "FROM time_sessions \
         WHERE ended_at IS NULL AND paused_at IS NULL AND ends_at IS NOT NULL AND ends_at <= ?1 \
         ORDER BY ends_at, id LIMIT ?2"
    ))
    .bind(now)
    .bind(limit)
    .fetch_all(conn)
    .await?;
    rows.iter().map(session_from).collect()
}

/// Completes a running session at its own `ends_at`. `false` if it was not running (so the
/// caller shows no toast). With `recent` (ended within the catch-up window), its line is opened
/// in the sound bar, and a countdown then waits to be acknowledged; a pomodoro never does.
pub async fn complete_session(
    conn: &mut SqliteConnection,
    id: &str,
    now: &str,
    recent: bool,
) -> Result<bool, ScheduleError> {
    let result = sqlx::query(
        "UPDATE time_sessions SET ended_at = ends_at, end_reason = 'completed', updated_at = ?2, \
         ringing = (kind = 'countdown' AND ?3), alert_open = (kind <> 'stopwatch' AND ?3) \
         WHERE id = ?1 AND ended_at IS NULL AND paused_at IS NULL AND ends_at IS NOT NULL",
    )
    .bind(id)
    .bind(now)
    .bind(i64::from(recent))
    .execute(conn)
    .await?;
    Ok(result.rows_affected() > 0)
}

pub async fn rename_session(
    conn: &mut SqliteConnection,
    id: &str,
    label: &str,
    now: &str,
) -> Result<bool, ScheduleError> {
    let result = sqlx::query("UPDATE time_sessions SET label = ?2, updated_at = ?3 WHERE id = ?1")
        .bind(id)
        .bind(label)
        .bind(now)
        .execute(conn)
        .await?;
    Ok(result.rows_affected() > 0)
}

pub async fn delete_session(conn: &mut SqliteConnection, id: &str) -> Result<bool, ScheduleError> {
    let result = sqlx::query("DELETE FROM time_sessions WHERE id = ?1")
        .bind(id)
        .execute(conn)
        .await?;
    Ok(result.rows_affected() > 0)
}

// ---------------------------------------------------------------------------------------------
// next wake-up
// ---------------------------------------------------------------------------------------------

/// Earliest of the next reminder occurrence and the next running (not paused) session end.
pub async fn next_due(conn: &mut SqliteConnection) -> Result<Option<String>, ScheduleError> {
    Ok(sqlx::query_scalar(
        "SELECT MIN(t) FROM (\
         SELECT MIN(next_fire_at) AS t FROM reminders \n         WHERE enabled = 1 AND next_fire_at IS NOT NULL \
         UNION ALL \
         SELECT MIN(ends_at) FROM time_sessions \
         WHERE ended_at IS NULL AND paused_at IS NULL AND ends_at IS NOT NULL)",
    )
    .fetch_one(conn)
    .await?)
}
