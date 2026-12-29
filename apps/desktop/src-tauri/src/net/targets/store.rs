//! SQL of `net_targets` (spec http-client §12: the only place, with `net::settings` and `feed`).
//! Same model as the data commands: dedicated connection, `BEGIN IMMEDIATE` for every write that
//! reads first, bound parameters only, rows revalidated on read.

use super::{revalidate, NetTarget, PendingTarget, StoredRow, MAX_TARGETS};
use crate::data::error::DataError;
use crate::data::with_conn;
use crate::data::DataCtx;
use sqlx::{Row, SqliteConnection};

const COLUMNS: &str =
    "id, kind, scope, url, host, port, label, consented_at, created_at, updated_at";
const IDENTITY_SQL: &str = "SELECT id FROM net_targets
       WHERE kind = ?1 AND COALESCE(url, '') = ?2 AND host = ?3 AND COALESCE(port, 0) = ?4";
const INSERT_SQL: &str = "INSERT INTO net_targets
       (id, kind, scope, url, host, port, label, consented_at, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?8)";
const UPDATE_IDENTITY_SQL: &str = "UPDATE net_targets
       SET kind = ?2, scope = ?3, url = ?4, host = ?5, port = ?6, label = ?7,
           consented_at = ?8, updated_at = ?8
       WHERE id = ?1";
const UPDATE_LABEL_SQL: &str = "UPDATE net_targets SET label = ?2, updated_at = ?3 WHERE id = ?1";

type Raw = (
    String,
    String,
    String,
    Option<String>,
    String,
    Option<i64>,
    String,
    Option<String>,
    String,
    String,
);

fn to_row(raw: Raw) -> StoredRow {
    StoredRow {
        id: raw.0,
        kind: raw.1,
        scope: raw.2,
        url: raw.3,
        host: raw.4,
        port: raw.5,
        label: raw.6,
        consented_at: raw.7,
        created_at: raw.8,
        updated_at: raw.9,
    }
}

/// Revalidates a row; an invalid one is ignored (journal: the kind only, never the content).
fn checked(raw: Raw) -> Option<NetTarget> {
    let kind = raw.1.clone();
    let target = revalidate(to_row(raw));
    if target.is_none() {
        eprintln!("net: ignoring an invalid stored target (kind {kind})");
    }
    target
}

pub(crate) async fn fetch_one(
    conn: &mut SqliteConnection,
    id: &str,
) -> Result<Option<NetTarget>, DataError> {
    let sql = format!("SELECT {COLUMNS} FROM net_targets WHERE id = ?1");
    let raw = sqlx::query_as::<_, Raw>(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(id)
        .fetch_optional(conn)
        .await?;
    Ok(raw.and_then(checked))
}

/// Creation order, then id. Invalid rows are left out.
pub(crate) async fn list(ctx: &DataCtx) -> Result<Vec<NetTarget>, DataError> {
    with_conn!(ctx, conn => {
        let sql = format!("SELECT {COLUMNS} FROM net_targets ORDER BY created_at, id");
        let rows = sqlx::query_as::<_, Raw>(sqlx::AssertSqlSafe(sql.as_str())).fetch_all(&mut conn).await?;
        Ok(rows.into_iter().filter_map(checked).collect())
    })
}

/// `None` when absent or invalid.
pub(crate) async fn find(ctx: &DataCtx, id: &str) -> Result<Option<NetTarget>, DataError> {
    with_conn!(ctx, conn => fetch_one(&mut conn, id).await)
}

/// What stands in the way of a new identity: an existing target (id of the first one found,
/// ignoring `except`), or nothing.
async fn conflicting(
    conn: &mut SqliteConnection,
    pending: &PendingTarget,
    except: Option<&str>,
) -> Result<Option<String>, DataError> {
    let rows = sqlx::query(IDENTITY_SQL)
        .bind(pending.kind.as_str())
        .bind(pending.url_text().unwrap_or(""))
        .bind(&pending.host)
        .bind(pending.port.map_or(0_i64, i64::from))
        .fetch_all(conn)
        .await?;
    for row in rows {
        let id: String = row.try_get(0)?;
        if Some(id.as_str()) != except {
            return Ok(Some(id));
        }
    }
    Ok(None)
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Precheck {
    Free,
    /// Same id or same identity already stored: the id of that target.
    Exists(String),
    LimitReached,
}

async fn precheck_on(
    conn: &mut SqliteConnection,
    id: &str,
    pending: &PendingTarget,
) -> Result<Precheck, DataError> {
    if let Some(existing) = conflicting(conn, pending, None).await? {
        return Ok(Precheck::Exists(existing));
    }
    let same_id: Option<String> = sqlx::query_scalar("SELECT id FROM net_targets WHERE id = ?1")
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
    if let Some(existing) = same_id {
        return Ok(Precheck::Exists(existing));
    }
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM net_targets")
        .fetch_one(conn)
        .await?;
    Ok(if count >= MAX_TARGETS {
        Precheck::LimitReached
    } else {
        Precheck::Free
    })
}

/// Read-only check before the dialog (§5.3 step 2): duplicate first, then the limit.
pub(crate) async fn precheck_new(
    ctx: &DataCtx,
    id: &str,
    pending: &PendingTarget,
) -> Result<Precheck, DataError> {
    with_conn!(ctx, conn => precheck_on(&mut conn, id, pending).await)
}

/// Another target (not `id`) already has this identity: its id.
pub(crate) async fn identity_owner(
    ctx: &DataCtx,
    pending: &PendingTarget,
    id: &str,
) -> Result<Option<String>, DataError> {
    with_conn!(ctx, conn => conflicting(&mut conn, pending, Some(id)).await)
}

pub(crate) enum InsertOutcome {
    Inserted(NetTarget),
    Exists(String),
    LimitReached,
}

/// §5.3 step 6: one `BEGIN IMMEDIATE`, the checks again, the insert, the re-read.
pub(crate) async fn insert(
    ctx: &DataCtx,
    id: &str,
    pending: &PendingTarget,
) -> Result<InsertOutcome, DataError> {
    ctx.ensure_writable()?;
    let now = ctx.now();
    with_conn!(ctx, conn => {
        let mut tx = sqlx::Connection::begin_with(&mut conn, "BEGIN IMMEDIATE").await?;
        match precheck_on(&mut tx, id, pending).await? {
            Precheck::Exists(existing) => return Ok(InsertOutcome::Exists(existing)),
            Precheck::LimitReached => return Ok(InsertOutcome::LimitReached),
            Precheck::Free => {}
        }
        sqlx::query(INSERT_SQL)
            .bind(id)
            .bind(pending.kind.as_str())
            .bind(pending.scope.as_str())
            .bind(pending.url_text())
            .bind(&pending.host)
            .bind(pending.port.map(i64::from))
            .bind(pending.effective_label())
            .bind(&now)
            .execute(&mut *tx)
            .await?;
        let target = fetch_one(&mut tx, id).await?.ok_or(DataError::CorruptData)?;
        tx.commit().await?;
        Ok(InsertOutcome::Inserted(target))
    })
}

pub(crate) enum UpdateOutcome {
    Updated(NetTarget),
    Exists(String),
    NotFound,
}

/// §5.8 step 5: new identity (and label if given), `consented_at` = `updated_at` = now, same id.
pub(crate) async fn update_identity(
    ctx: &DataCtx,
    id: &str,
    pending: &PendingTarget,
) -> Result<UpdateOutcome, DataError> {
    ctx.ensure_writable()?;
    let now = ctx.now();
    with_conn!(ctx, conn => {
        let mut tx = sqlx::Connection::begin_with(&mut conn, "BEGIN IMMEDIATE").await?;
        let Some(current) = fetch_one(&mut tx, id).await? else {
            return Ok(UpdateOutcome::NotFound);
        };
        if let Some(other) = conflicting(&mut tx, pending, Some(id)).await? {
            return Ok(UpdateOutcome::Exists(other));
        }
        let label = pending.label.clone().unwrap_or(current.label);
        sqlx::query(UPDATE_IDENTITY_SQL)
            .bind(id)
            .bind(pending.kind.as_str())
            .bind(pending.scope.as_str())
            .bind(pending.url_text())
            .bind(&pending.host)
            .bind(pending.port.map(i64::from))
            .bind(label)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
        let target = fetch_one(&mut tx, id).await?.ok_or(DataError::CorruptData)?;
        tx.commit().await?;
        Ok(UpdateOutcome::Updated(target))
    })
}

/// Label only (no dialog). `None` when the target is absent or invalid.
pub(crate) async fn set_label(
    ctx: &DataCtx,
    id: &str,
    label: &str,
) -> Result<Option<NetTarget>, DataError> {
    ctx.ensure_writable()?;
    let now = ctx.now();
    with_conn!(ctx, conn => {
        let mut tx = sqlx::Connection::begin_with(&mut conn, "BEGIN IMMEDIATE").await?;
        if fetch_one(&mut tx, id).await?.is_none() {
            return Ok(None);
        }
        sqlx::query(UPDATE_LABEL_SQL)
            .bind(id)
            .bind(label)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
        let target = fetch_one(&mut tx, id).await?;
        tx.commit().await?;
        Ok(target)
    })
}

/// Idempotent. Foreign keys are on: the filter and the history go with the row.
pub(crate) async fn delete(ctx: &DataCtx, id: &str) -> Result<(), DataError> {
    ctx.ensure_writable()?;
    with_conn!(ctx, conn => {
        sqlx::query("DELETE FROM net_targets WHERE id = ?1")
            .bind(id)
            .execute(&mut conn)
            .await?;
        Ok(())
    })
}
