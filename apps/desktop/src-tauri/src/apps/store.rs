//! SQL of `app_launchers` (spec app-launchers §5.1: the only place). Same model as the other
//! stores: a dedicated connection, `BEGIN IMMEDIATE` for every write that reads first, bound
//! parameters only.

use crate::data::error::DataError;
use crate::data::with_conn;
use crate::data::DataCtx;
use sqlx::{Row, SqliteConnection};

/// Most programs in the list (A15).
pub const MAX_APPS: i64 = 30;

const COLUMNS: &str = "id, label, path, file_size, file_write_time, icon_png, consent_mac, \
     consented_at, created_at, updated_at";

/// A stored row, as the commands use it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AppRow {
    pub id: String,
    pub label: String,
    pub path: String,
    pub file_size: u64,
    pub file_write_time: u64,
    pub icon_png: Option<Vec<u8>>,
    pub consent_mac: String,
    pub consented_at: String,
    pub created_at: String,
    pub updated_at: String,
}

/// What an insertion needs; the instants come from the clock of the context.
pub(crate) struct NewApp<'a> {
    pub id: &'a str,
    pub label: &'a str,
    pub path: &'a str,
    pub file_size: u64,
    pub file_write_time: u64,
    pub icon_png: Option<&'a [u8]>,
    pub consent_mac: &'a str,
}

/// New fingerprint, icon and seal of a reconfirmed program.
pub(crate) struct Reconfirmed<'a> {
    pub file_size: u64,
    pub file_write_time: u64,
    pub icon_png: Option<&'a [u8]>,
    pub consent_mac: &'a str,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum InsertOutcome {
    Inserted(AppRow),
    /// Same id or same path already stored: the id of that row.
    Exists(String),
    LimitReached,
}

fn row_of(row: &sqlx::sqlite::SqliteRow) -> Result<AppRow, DataError> {
    let unsigned = |index: usize| -> Result<u64, DataError> {
        u64::try_from(row.try_get::<i64, _>(index)?).map_err(|_| DataError::CorruptData)
    };
    Ok(AppRow {
        id: row.try_get(0)?,
        label: row.try_get(1)?,
        path: row.try_get(2)?,
        file_size: unsigned(3)?,
        file_write_time: unsigned(4)?,
        icon_png: row.try_get(5)?,
        consent_mac: row.try_get(6)?,
        consented_at: row.try_get(7)?,
        created_at: row.try_get(8)?,
        updated_at: row.try_get(9)?,
    })
}

async fn fetch_one(conn: &mut SqliteConnection, id: &str) -> Result<Option<AppRow>, DataError> {
    let sql = format!("SELECT {COLUMNS} FROM app_launchers WHERE id = ?1");
    let row = sqlx::query(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(id)
        .fetch_optional(conn)
        .await?;
    row.as_ref().map(row_of).transpose()
}

/// Creation order, then id.
pub(crate) async fn list(ctx: &DataCtx) -> Result<Vec<AppRow>, DataError> {
    with_conn!(ctx, conn => {
        let sql = format!("SELECT {COLUMNS} FROM app_launchers ORDER BY created_at, id");
        let rows = sqlx::query(sqlx::AssertSqlSafe(sql.as_str())).fetch_all(&mut conn).await?;
        rows.iter().map(row_of).collect()
    })
}

pub(crate) async fn find(ctx: &DataCtx, id: &str) -> Result<Option<AppRow>, DataError> {
    with_conn!(ctx, conn => fetch_one(&mut conn, id).await)
}

pub(crate) async fn count(ctx: &DataCtx) -> Result<i64, DataError> {
    with_conn!(ctx, conn => {
        Ok(sqlx::query_scalar("SELECT COUNT(*) FROM app_launchers")
            .fetch_one(&mut conn)
            .await?)
    })
}

/// Id of the row that already holds this canonical path.
pub(crate) async fn id_of_path(ctx: &DataCtx, path: &str) -> Result<Option<String>, DataError> {
    with_conn!(ctx, conn => {
        Ok(sqlx::query_scalar("SELECT id FROM app_launchers WHERE path = ?1")
            .bind(path)
            .fetch_optional(&mut conn)
            .await?)
    })
}

fn signed(value: u64) -> Result<i64, DataError> {
    i64::try_from(value).map_err(|_| DataError::invalid("fileInfo"))
}

/// One `BEGIN IMMEDIATE`: duplicate (id or path), limit, insert, re-read.
/// `consented_at`, `created_at` and `updated_at` are all the current instant.
pub(crate) async fn insert(ctx: &DataCtx, new: &NewApp<'_>) -> Result<InsertOutcome, DataError> {
    ctx.ensure_writable()?;
    let now = ctx.now();
    let size = signed(new.file_size)?;
    let write_time = signed(new.file_write_time)?;
    with_conn!(ctx, conn => {
        let mut tx = sqlx::Connection::begin_with(&mut conn, "BEGIN IMMEDIATE").await?;
        let existing: Option<String> =
            sqlx::query_scalar("SELECT id FROM app_launchers WHERE id = ?1 OR path = ?2")
                .bind(new.id)
                .bind(new.path)
                .fetch_optional(&mut *tx)
                .await?;
        if let Some(existing) = existing {
            return Ok(InsertOutcome::Exists(existing));
        }
        let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM app_launchers")
            .fetch_one(&mut *tx)
            .await?;
        if total >= MAX_APPS {
            return Ok(InsertOutcome::LimitReached);
        }
        sqlx::query(
            "INSERT INTO app_launchers
               (id, label, path, file_size, file_write_time, icon_png, consent_mac,
                consented_at, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?8)",
        )
        .bind(new.id)
        .bind(new.label)
        .bind(new.path)
        .bind(size)
        .bind(write_time)
        .bind(new.icon_png)
        .bind(new.consent_mac)
        .bind(&now)
        .execute(&mut *tx)
        .await?;
        let row = fetch_one(&mut tx, new.id).await?.ok_or(DataError::CorruptData)?;
        tx.commit().await?;
        Ok(InsertOutcome::Inserted(row))
    })
}

/// A reconfirmation: new fingerprint, icon (NULL when the extraction failed: an old icon is
/// never kept), seal, `consented_at` and `updated_at`. `None` when the row is gone.
pub(crate) async fn reconfirm(
    ctx: &DataCtx,
    id: &str,
    next: &Reconfirmed<'_>,
) -> Result<Option<AppRow>, DataError> {
    ctx.ensure_writable()?;
    let now = ctx.now();
    let size = signed(next.file_size)?;
    let write_time = signed(next.file_write_time)?;
    with_conn!(ctx, conn => {
        let mut tx = sqlx::Connection::begin_with(&mut conn, "BEGIN IMMEDIATE").await?;
        if fetch_one(&mut tx, id).await?.is_none() {
            return Ok(None);
        }
        sqlx::query(
            "UPDATE app_launchers
             SET file_size = ?2, file_write_time = ?3, icon_png = ?4, consent_mac = ?5,
                 consented_at = ?6, updated_at = ?6
             WHERE id = ?1",
        )
        .bind(id)
        .bind(size)
        .bind(write_time)
        .bind(next.icon_png)
        .bind(next.consent_mac)
        .bind(&now)
        .execute(&mut *tx)
        .await?;
        let row = fetch_one(&mut tx, id).await?;
        tx.commit().await?;
        Ok(row)
    })
}

/// Label only: the seal does not cover it. `None` when the row is gone.
pub(crate) async fn set_label(
    ctx: &DataCtx,
    id: &str,
    label: &str,
) -> Result<Option<AppRow>, DataError> {
    ctx.ensure_writable()?;
    let now = ctx.now();
    with_conn!(ctx, conn => {
        let mut tx = sqlx::Connection::begin_with(&mut conn, "BEGIN IMMEDIATE").await?;
        if fetch_one(&mut tx, id).await?.is_none() {
            return Ok(None);
        }
        sqlx::query("UPDATE app_launchers SET label = ?2, updated_at = ?3 WHERE id = ?1")
            .bind(id)
            .bind(label)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
        let row = fetch_one(&mut tx, id).await?;
        tx.commit().await?;
        Ok(row)
    })
}

/// Idempotent.
pub(crate) async fn delete(ctx: &DataCtx, id: &str) -> Result<(), DataError> {
    ctx.ensure_writable()?;
    with_conn!(ctx, conn => {
        sqlx::query("DELETE FROM app_launchers WHERE id = ?1")
            .bind(id)
            .execute(&mut conn)
            .await?;
        Ok(())
    })
}
