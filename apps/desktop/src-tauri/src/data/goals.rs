//! Goal commands (spec goals-widget §4). The only module that touches the `goals` table of V11.
//! Every text, number and date is bounded and checked by Rust before the disk (the `CHECK`s of V11
//! are the safety net). Lengths count code points (GT2).

use super::error::DataError;
use super::{validate, DataCtx, MAX_GOALS};
use crate::backup::BackupState;
use crate::time::formats::parse_local_date;
use serde::{Deserialize, Serialize};
use sqlx::{Connection, SqliteConnection};
use tauri::State;

/// Instant shape of the `CHECK`s (fixed `YYYY-MM-DDTHH:MM:SS.mmmZ`).
macro_rules! instant_glob {
    () => {
        "'[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'"
    };
}

/// An instant column that must satisfy the `CHECK` of V11 (`$col` is the column name).
macro_rules! instant_check {
    ($col:literal) => {
        concat!(
            $col,
            " GLOB ",
            instant_glob!(),
            " AND strftime('%Y-%m-%dT%H:%M:%fZ', ",
            $col,
            ", '+0 seconds') IS ",
            $col,
            " AND ",
            $col,
            " BETWEEN '1900-01-01' AND '2200-01-01'"
        )
    };
}

/// Conjunction of the expressions of every `CHECK` of `migrations/V11__goals.sql` (copied as is,
/// to keep identical to it: the tests of `goals_tests` and `backup/validate_tests` forge one
/// row per `CHECK`) and of the storage types. The source of truth for `goal_list` (the
/// restoration checks the rows generically, in `backup/rows.rs`). Defence in depth for
/// `goal_list` only: it drops a forged row instead of failing the whole list. Always used
/// between parentheses; its negation is `NOT COALESCE((GOAL_SANE_SQL), 0)` (a `NULL` expression counts as false).
macro_rules! goal_sane {
    () => {
        concat!(
    "typeof(id) = 'text' AND typeof(title) = 'text' AND typeof(tag) IN ('text', 'null') ",
    "AND typeof(unit) IN ('text', 'null') AND typeof(current_value) = 'integer' ",
    "AND typeof(target_value) = 'integer' AND typeof(due_on) IN ('text', 'null') ",
    "AND typeof(completed_at) IN ('text', 'null') AND typeof(archived_at) IN ('text', 'null') ",
    "AND typeof(created_at) = 'text' AND typeof(updated_at) = 'text' ",
    "AND (length(id) = 36 AND id NOT GLOB '*[^0-9a-f-]*' AND instr(id, char(0)) = 0 ",
    "AND substr(id, 9, 1) = '-' AND substr(id, 14, 1) = '-' ",
    "AND substr(id, 19, 1) = '-' AND substr(id, 24, 1) = '-' ",
    "AND length(replace(id, '-', '')) = 32) ",
    "AND (length(trim(title)) >= 1 AND length(title) <= 200 ",
    "AND length(CAST(title AS BLOB)) <= 800 AND instr(title, char(0)) = 0) ",
    "AND (tag IS NULL OR (length(trim(tag)) >= 1 AND length(tag) <= 32 ",
    "AND length(CAST(tag AS BLOB)) <= 128 AND instr(tag, char(0)) = 0)) ",
    "AND (unit IS NULL OR (length(trim(unit)) >= 1 AND length(unit) <= 24 ",
    "AND length(CAST(unit AS BLOB)) <= 96 AND instr(unit, char(0)) = 0)) ",
    "AND (current_value BETWEEN 0 AND 1000000000000) ",
    "AND (target_value BETWEEN 1 AND 1000000000000) ",
    "AND (due_on IS NULL OR (due_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' ",
    "AND date(due_on) IS due_on AND due_on BETWEEN '1900-01-01' AND '2199-12-31')) ",
    "AND (completed_at IS NULL OR (",
    instant_check!("completed_at"),
    ")) ",
    "AND (archived_at IS NULL OR (",
    instant_check!("archived_at"),
    ")) ",
    "AND (",
    instant_check!("created_at"),
    ") ",
    "AND (",
    instant_check!("updated_at"),
    ") ",
    "AND ((completed_at IS NOT NULL) = (current_value >= target_value))"
        )
    };
}

/// Production code uses it through `SELECT_SANE_SQL` and `COUNT_INVALID_SQL`; the tests read it.
#[cfg(test)]
pub(crate) const GOAL_SANE_SQL: &str = goal_sane!();

/// Text columns are read as bytes (`CAST(.. AS BLOB)`) and decoded one row at a time: a forged
/// row with invalid UTF-8 passes the `CHECK`s, and must not fail the whole list.
macro_rules! goal_columns {
    () => {
        concat!(
            "CAST(id AS BLOB), CAST(title AS BLOB), CAST(tag AS BLOB), CAST(unit AS BLOB), ",
            "current_value, target_value, CAST(due_on AS BLOB), CAST(completed_at AS BLOB), ",
            "CAST(archived_at AS BLOB), CAST(created_at AS BLOB), CAST(updated_at AS BLOB)"
        )
    };
}
const SELECT_ONE_SQL: &str = concat!("SELECT ", goal_columns!(), " FROM goals WHERE id = ?1");
const SELECT_SANE_SQL: &str = concat!(
    "SELECT ",
    goal_columns!(),
    " FROM goals WHERE (",
    goal_sane!(),
    ") ORDER BY created_at, id"
);
pub(super) const COUNT_INVALID_SQL: &str = concat!(
    "SELECT count(*) FROM goals WHERE NOT COALESCE((",
    goal_sane!(),
    "), 0)"
);
const COUNT_SQL: &str = "SELECT count(*) FROM goals";
/// `?5` / `?6`: current and target values; `?8`: now. Reached on creation: `completed_at` = now.
const INSERT_SQL: &str = "INSERT INTO goals (id, title, tag, unit, current_value, target_value,
       due_on, completed_at, archived_at, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, CASE WHEN ?5 >= ?6 THEN ?8 END, NULL, ?8, ?8)";
/// Full replacement; a goal already reached keeps its `completed_at` while it stays reached.
const UPDATE_SQL: &str = "UPDATE goals
       SET title = ?2, tag = ?3, unit = ?4, current_value = ?5, target_value = ?6, due_on = ?7,
           completed_at = CASE WHEN ?5 >= ?6 THEN COALESCE(completed_at, ?8) ELSE NULL END,
           updated_at = ?8
       WHERE id = ?1";
/// `?2`: delta, `?3`: now, `?4`: largest value. One atomic statement: no step is lost, and
/// nothing is written when the value would not change (a bound already reached).
const ADD_PROGRESS_SQL: &str = "UPDATE goals
       SET current_value = MIN(MAX(current_value + ?2, 0), ?4),
           completed_at = CASE WHEN MIN(MAX(current_value + ?2, 0), ?4) >= target_value
                               THEN COALESCE(completed_at, ?3) ELSE NULL END,
           updated_at = ?3
       WHERE id = ?1 AND MIN(MAX(current_value + ?2, 0), ?4) <> current_value";
const ARCHIVE_SQL: &str = "UPDATE goals
       SET archived_at = CASE WHEN ?2 = 1 THEN COALESCE(archived_at, ?3) ELSE NULL END,
           updated_at = ?3
       WHERE id = ?1";
const DELETE_SQL: &str = "DELETE FROM goals WHERE id = ?1";

/// A creation: `tag`, `unit` and `dueOn` are required (`null` = none, an absent key is a
/// deserialization error), like the habit reminder.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GoalNewDto {
    pub id: String,
    pub title: String,
    #[serde(deserialize_with = "Option::deserialize")]
    pub tag: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub unit: Option<String>,
    pub current_value: i64,
    pub target_value: i64,
    #[serde(deserialize_with = "Option::deserialize")]
    pub due_on: Option<String>,
}

/// Full replacement of a goal.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GoalInputDto {
    pub title: String,
    #[serde(deserialize_with = "Option::deserialize")]
    pub tag: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub unit: Option<String>,
    pub current_value: i64,
    pub target_value: i64,
    #[serde(deserialize_with = "Option::deserialize")]
    pub due_on: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalDto {
    pub id: String,
    pub title: String,
    pub tag: Option<String>,
    pub unit: Option<String>,
    pub current_value: i64,
    pub target_value: i64,
    pub due_on: Option<String>,
    pub completed_at: Option<String>,
    pub archived_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// A row as stored: texts as bytes, decoded by [`to_dto`].
type Row = (
    Vec<u8>,
    Vec<u8>,
    Option<Vec<u8>>,
    Option<Vec<u8>>,
    i64,
    i64,
    Option<Vec<u8>>,
    Option<Vec<u8>>,
    Option<Vec<u8>>,
    Vec<u8>,
    Vec<u8>,
);

fn text(bytes: Vec<u8>) -> Option<String> {
    String::from_utf8(bytes).ok()
}

fn opt_text(bytes: Option<Vec<u8>>) -> Option<Option<String>> {
    match bytes {
        None => Some(None),
        Some(b) => text(b).map(Some),
    }
}

/// `None` if a text column is not valid UTF-8.
fn to_dto(row: Row) -> Option<GoalDto> {
    Some(GoalDto {
        id: text(row.0)?,
        title: text(row.1)?,
        tag: opt_text(row.2)?,
        unit: opt_text(row.3)?,
        current_value: row.4,
        target_value: row.5,
        due_on: opt_text(row.6)?,
        completed_at: opt_text(row.7)?,
        archived_at: opt_text(row.8)?,
        created_at: text(row.9)?,
        updated_at: text(row.10)?,
    })
}

async fn must_fetch(conn: &mut SqliteConnection, id: &str) -> Result<GoalDto, DataError> {
    let row = sqlx::query_as::<_, Row>(SELECT_ONE_SQL)
        .bind(id)
        .fetch_optional(conn)
        .await?
        .ok_or(DataError::NotFound)?;
    to_dto(row).ok_or(DataError::CorruptData)
}

/// The fields of a goal, once checked: texts trimmed, empty ones refused.
struct Checked<'a> {
    title: &'a str,
    tag: Option<&'a str>,
    unit: Option<&'a str>,
    current_value: i64,
    target_value: i64,
    due_on: Option<&'a str>,
}

/// In order: title, tag, unit, current value, target value, due date.
fn check_fields<'a>(
    title: &'a str,
    tag: Option<&'a str>,
    unit: Option<&'a str>,
    current_value: i64,
    target_value: i64,
    due_on: Option<&'a str>,
) -> Result<Checked<'a>, DataError> {
    let title = validate::plain_text(title, validate::MAX_GOAL_TITLE_CHARS, "title")?;
    let tag = tag
        .map(|t| validate::plain_text(t, validate::MAX_GOAL_TAG_CHARS, "tag"))
        .transpose()?;
    let unit = unit
        .map(|u| validate::plain_text(u, validate::MAX_GOAL_UNIT_CHARS, "unit"))
        .transpose()?;
    if !(0..=validate::MAX_GOAL_VALUE).contains(&current_value) {
        return Err(DataError::invalid("currentValue"));
    }
    if !(1..=validate::MAX_GOAL_VALUE).contains(&target_value) {
        return Err(DataError::invalid("targetValue"));
    }
    if let Some(due_on) = due_on {
        parse_local_date(due_on).map_err(|_| DataError::invalid("dueOn"))?;
    }
    Ok(Checked {
        title,
        tag,
        unit,
        current_value,
        target_value,
        due_on,
    })
}

/// Goals that satisfy [`GOAL_SANE_SQL`], oldest first; the number of the others is logged
/// (never their content).
pub(crate) async fn list_goals(ctx: &DataCtx) -> Result<Vec<GoalDto>, DataError> {
    with_conn!(ctx, conn => {
        let rows = sqlx::query_as::<_, Row>(SELECT_SANE_SQL)
            .fetch_all(&mut conn)
            .await?;
        let mut skipped = sqlx::query_scalar::<_, i64>(COUNT_INVALID_SQL)
            .fetch_one(&mut conn)
            .await?;
        let mut goals = Vec::with_capacity(rows.len());
        for row in rows {
            match to_dto(row) {
                Some(goal) => goals.push(goal),
                None => skipped += 1,
            }
        }
        if skipped > 0 {
            eprintln!("goals: {skipped} invalid row(s) skipped");
        }
        Ok(goals)
    })
}

/// An id already used is a `Conflict`, checked before the limit of 200 goals (archived ones
/// included).
pub(crate) async fn create_goal(ctx: &DataCtx, input: &GoalNewDto) -> Result<GoalDto, DataError> {
    ctx.ensure_writable()?;
    validate::new_id(&input.id)?;
    let c = check_fields(
        &input.title,
        input.tag.as_deref(),
        input.unit.as_deref(),
        input.current_value,
        input.target_value,
        input.due_on.as_deref(),
    )?;
    let now = ctx.now();
    with_conn!(ctx, conn => {
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query(INSERT_SQL)
            .bind(&input.id)
            .bind(c.title)
            .bind(c.tag)
            .bind(c.unit)
            .bind(c.current_value)
            .bind(c.target_value)
            .bind(c.due_on)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
        let count = sqlx::query_scalar::<_, i64>(COUNT_SQL)
            .fetch_one(&mut *tx)
            .await?;
        if count > MAX_GOALS {
            tx.rollback().await?;
            return Err(DataError::LimitReached);
        }
        tx.commit().await?;
        must_fetch(&mut conn, &input.id).await
    })
}

pub(crate) async fn update_goal(
    ctx: &DataCtx,
    id: &str,
    input: &GoalInputDto,
) -> Result<GoalDto, DataError> {
    ctx.ensure_writable()?;
    let c = check_fields(
        &input.title,
        input.tag.as_deref(),
        input.unit.as_deref(),
        input.current_value,
        input.target_value,
        input.due_on.as_deref(),
    )?;
    let now = ctx.now();
    with_conn!(ctx, conn => {
        let result = sqlx::query(UPDATE_SQL)
            .bind(id)
            .bind(c.title)
            .bind(c.tag)
            .bind(c.unit)
            .bind(c.current_value)
            .bind(c.target_value)
            .bind(c.due_on)
            .bind(&now)
            .execute(&mut conn)
            .await?;
        if result.rows_affected() == 0 {
            return Err(DataError::NotFound);
        }
        must_fetch(&mut conn, id).await
    })
}

/// Adds `delta` (neither 0 nor beyond ±10¹²) to the current value, clamped to 0..=10¹². A step
/// that changes nothing (bound already reached) writes nothing and returns the row as it is.
pub(crate) async fn add_progress(
    ctx: &DataCtx,
    id: &str,
    delta: i64,
) -> Result<GoalDto, DataError> {
    ctx.ensure_writable()?;
    // Never `delta.abs()`: it overflows on `i64::MIN`.
    if delta == 0 || !(-validate::MAX_GOAL_VALUE..=validate::MAX_GOAL_VALUE).contains(&delta) {
        return Err(DataError::invalid("delta"));
    }
    let now = ctx.now();
    with_conn!(ctx, conn => {
        sqlx::query(ADD_PROGRESS_SQL)
            .bind(id)
            .bind(delta)
            .bind(&now)
            .bind(validate::MAX_GOAL_VALUE)
            .execute(&mut conn)
            .await?;
        must_fetch(&mut conn, id).await
    })
}

pub(crate) async fn set_archived(
    ctx: &DataCtx,
    id: &str,
    archived: bool,
) -> Result<GoalDto, DataError> {
    ctx.ensure_writable()?;
    let now = ctx.now();
    with_conn!(ctx, conn => {
        let result = sqlx::query(ARCHIVE_SQL)
            .bind(id)
            .bind(i64::from(archived))
            .bind(&now)
            .execute(&mut conn)
            .await?;
        if result.rows_affected() == 0 {
            return Err(DataError::NotFound);
        }
        must_fetch(&mut conn, id).await
    })
}

/// `true` if a goal was removed.
pub(crate) async fn delete_goal(ctx: &DataCtx, id: &str) -> Result<bool, DataError> {
    ctx.ensure_writable()?;
    with_conn!(ctx, conn => {
        let result = sqlx::query(DELETE_SQL).bind(id).execute(&mut conn).await?;
        Ok(result.rows_affected() > 0)
    })
}

#[tauri::command]
pub async fn goal_list(backup: State<'_, BackupState>) -> Result<Vec<GoalDto>, DataError> {
    list_goals(&DataCtx::from_backup(&backup)).await
}

#[tauri::command]
pub async fn goal_create(
    backup: State<'_, BackupState>,
    input: GoalNewDto,
) -> Result<GoalDto, DataError> {
    create_goal(&DataCtx::from_backup(&backup), &input).await
}

#[tauri::command]
pub async fn goal_update(
    backup: State<'_, BackupState>,
    id: String,
    input: GoalInputDto,
) -> Result<GoalDto, DataError> {
    update_goal(&DataCtx::from_backup(&backup), &id, &input).await
}

#[tauri::command]
pub async fn goal_add_progress(
    backup: State<'_, BackupState>,
    id: String,
    delta: i64,
) -> Result<GoalDto, DataError> {
    add_progress(&DataCtx::from_backup(&backup), &id, delta).await
}

#[tauri::command]
pub async fn goal_set_archived(
    backup: State<'_, BackupState>,
    id: String,
    archived: bool,
) -> Result<GoalDto, DataError> {
    set_archived(&DataCtx::from_backup(&backup), &id, archived).await
}

#[tauri::command]
pub async fn goal_delete(backup: State<'_, BackupState>, id: String) -> Result<bool, DataError> {
    delete_goal(&DataCtx::from_backup(&backup), &id).await
}
