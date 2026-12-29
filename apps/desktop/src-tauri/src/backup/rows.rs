//! Row checks of the restored database (spec backup-restore-checks): the `CHECK`s of every table
//! by `PRAGMA quick_check` on a private writable copy, and the size of the text of each row.
//!
//! Table and column names come only from the trusted in-memory schema (`trusted_text_columns`),
//! never from the archive, and are always written between double quotes. The archive and the
//! prepared database are never opened for writing.

use super::error::{ArchiveProblem, BackupError};
use super::fsutil::remove_with_retry;
use super::validate::{corruption, SQLX_MIGRATIONS_DDL};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{Connection, Row, SqliteConnection};
use std::fs::{self, OpenOptions};
use std::io;
use std::path::Path;
use std::str::FromStr;

/// Largest size, in bytes, of the `TEXT` and `BLOB` values of one row (the legitimate maximum is about 410 000 bytes).
pub(super) const MAX_ROW_BYTES: i64 = 1_048_576;

/// Rows read per page by the UTF-8 scan (bounds the memory to a few pages of values).
pub(super) const TEXT_SCAN_PAGE_ROWS: i64 = 32;

/// Name of the private directory holding the copy, next to the database.
const INSPECT_DIR: &str = ".inspect";

/// Tables of the trusted schema that have at least one `TEXT` column.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct TextColumns {
    pub table: String,
    pub columns: Vec<String>,
}

/// A text anomaly found in a row; the table is journaled, never the content.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum TextFault {
    RowTooLarge { table: String },
    InvalidUtf8 { table: String, column: String },
}

fn invalid(problem: ArchiveProblem) -> BackupError {
    BackupError::InvalidArchive { problem }
}

/// `"name"`, with the quotes doubled.
fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// Removes the directory on drop: also runs on error, panic or cancellation.
struct InspectDir(std::path::PathBuf);

impl Drop for InspectDir {
    fn drop(&mut self) {
        let _ = remove_with_retry(&self.0);
    }
}

/// Byte for byte copy of `from` into the new file `to`. No `sync_all`: the copy is disposable.
fn copy_disposable(from: &Path, to: &Path) -> io::Result<()> {
    let mut source = fs::File::open(from)?;
    let mut target = OpenOptions::new().write(true).create_new(true).open(to)?;
    io::copy(&mut source, &mut target)?;
    Ok(())
}

/// Step 5b: CHECK, NOT NULL and STRICT types of every row, by `PRAGMA quick_check` on a private
/// writable copy of `db` at `<db dir>/.inspect/homebase.db`. The archive and `db` are never
/// opened for writing; the copy and its companions are always removed.
pub(super) async fn check_constraints_on_copy(db: &Path) -> Result<(), BackupError> {
    let dir = db
        .parent()
        .ok_or_else(|| BackupError::Io {
            code: "InvalidInput".into(),
        })?
        .join(INSPECT_DIR);
    fs::create_dir(&dir)?;
    // Created before the copy and the connection, so that it is dropped after them.
    let _guard = InspectDir(dir.clone());
    let copy = dir.join("homebase.db");
    copy_disposable(db, &copy)?;
    quick_check(&copy).await?;
    // On the success path a leftover would make the staged directory refused at startup.
    remove_with_retry(&dir)?;
    Ok(())
}

async fn quick_check(copy: &Path) -> Result<(), BackupError> {
    let options = SqliteConnectOptions::new()
        .filename(copy)
        .read_only(false)
        .create_if_missing(false)
        .foreign_keys(false)
        .pragma("trusted_schema", "OFF")
        .pragma("ignore_check_constraints", "OFF")
        .pragma("cell_size_check", "ON")
        .pragma("mmap_size", "0")
        .pragma("query_only", "ON");
    let mut conn = SqliteConnection::connect_with(&options)
        .await
        .map_err(|e| corruption(e.into()))?;
    let result = async {
        let rows = sqlx::query("PRAGMA quick_check")
            .fetch_all(&mut conn)
            .await
            .map_err(|e| corruption(e.into()))?;
        let ok = rows.len() == 1 && rows[0].try_get::<String, _>(0).is_ok_and(|s| s == "ok");
        if !ok {
            // Names only (never a value), at most 5 lines.
            for row in rows.iter().take(5) {
                match row.try_get::<String, _>(0) {
                    Ok(line) => eprintln!("backup: quick_check on the copy: {line}"),
                    Err(_) => eprintln!("backup: quick_check on the copy: unreadable line"),
                }
            }
            return Err(invalid(ArchiveProblem::IntegrityFailed));
        }
        Ok(())
    }
    .await;
    let closed = conn.close().await;
    result?;
    closed?;
    Ok(())
}

/// Tables of the trusted schema at `version`: an in-memory database built from `db::migrations()`
/// like `expected_schema` (`_sqlx_migrations` included, `sqlite_%` excluded), read by
/// `text_columns_of`.
pub(super) async fn trusted_text_columns(version: i64) -> Result<Vec<TextColumns>, BackupError> {
    trusted_columns(version, &["TEXT"]).await
}

/// Like `trusted_text_columns`, but with the `TEXT` and `BLOB` columns: the columns whose size is
/// capped by step 4c.
pub(super) async fn trusted_sized_columns(version: i64) -> Result<Vec<TextColumns>, BackupError> {
    trusted_columns(version, &["TEXT", "BLOB"]).await
}

async fn trusted_columns(version: i64, types: &[&str]) -> Result<Vec<TextColumns>, BackupError> {
    let options = SqliteConnectOptions::from_str("sqlite::memory:")?;
    let mut conn = SqliteConnection::connect_with(&options).await?;
    let result = async {
        sqlx::raw_sql(SQLX_MIGRATIONS_DDL)
            .execute(&mut conn)
            .await?;
        for m in crate::db::migrations()
            .into_iter()
            .filter(|m| m.version <= version)
        {
            sqlx::raw_sql(m.sql).execute(&mut conn).await?;
        }
        if types.len() == 1 {
            text_columns_of(&mut conn).await
        } else {
            columns_of_types(&mut conn, types).await
        }
    }
    .await;
    let closed = conn.close().await;
    let columns = result?;
    closed?;
    Ok(columns)
}

/// Columns whose declared type is `TEXT` (ASCII case-insensitive, `pragma_table_xinfo`) of every
/// table of `conn` (`sqlite_%` excluded). Tables without a TEXT column are left out.
/// Order: table name, then `cid` (deterministic). Only ever called on a trusted database.
pub(super) async fn text_columns_of(
    conn: &mut SqliteConnection,
) -> Result<Vec<TextColumns>, BackupError> {
    columns_of_types(conn, &["TEXT"]).await
}

/// Columns of the given declared types (at most two, upper case) of every table of `conn`.
async fn columns_of_types(
    conn: &mut SqliteConnection,
    types: &[&str],
) -> Result<Vec<TextColumns>, BackupError> {
    let first = types.first().copied().unwrap_or("TEXT");
    let second = types.get(1).copied().unwrap_or(first);
    let rows = sqlx::query(
        "SELECT m.name, p.name FROM sqlite_schema AS m, pragma_table_xinfo(m.name) AS p \
         WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite\\_%' ESCAPE '\\' \
         AND upper(p.type) IN (?1, ?2) ORDER BY m.name, p.cid",
    )
    .bind(first)
    .bind(second)
    .fetch_all(conn)
    .await?;
    let mut tables: Vec<TextColumns> = Vec::new();
    for row in &rows {
        let table: String = row.try_get(0)?;
        let column: String = row.try_get(1)?;
        match tables.last_mut() {
            Some(last) if last.table == table => last.columns.push(column),
            _ => tables.push(TextColumns {
                table,
                columns: vec![column],
            }),
        }
    }
    Ok(tables)
}

/// Step 5c: per table, keyset pages. The first page is `SELECT rowid, CAST("c1" AS BLOB), …
/// FROM "t" ORDER BY rowid LIMIT 32`, without a lower bound (a forged `rowid` can be negative).
/// The next ones add `WHERE rowid > ?1` (last `rowid` seen). The scan stops after a page of fewer
/// than 32 rows. Each non-null value goes through `std::str::from_utf8`, the decoding of sqlx.
/// `Ok(Some(_))` names the first table and column at fault.
pub(super) async fn scan_text(
    conn: &mut SqliteConnection,
    tables: &[TextColumns],
) -> Result<Option<TextFault>, BackupError> {
    for t in tables {
        let casts: Vec<String> = t
            .columns
            .iter()
            .map(|c| format!("CAST({} AS BLOB)", quote(c)))
            .collect();
        let select = format!(
            "SELECT rowid, {} FROM {}",
            casts.join(", "),
            quote(&t.table)
        );
        let first = format!("{select} ORDER BY rowid LIMIT {TEXT_SCAN_PAGE_ROWS}");
        let next = format!("{select} WHERE rowid > ?1 ORDER BY rowid LIMIT {TEXT_SCAN_PAGE_ROWS}");
        let mut last: Option<i64> = None;
        loop {
            let query = match last {
                None => sqlx::query(sqlx::AssertSqlSafe(first.as_str())),
                Some(rowid) => sqlx::query(sqlx::AssertSqlSafe(next.as_str())).bind(rowid),
            };
            let rows = query
                .fetch_all(&mut *conn)
                .await
                .map_err(|e| corruption(e.into()))?;
            for row in &rows {
                for (i, column) in t.columns.iter().enumerate() {
                    let value: Option<Vec<u8>> =
                        row.try_get(i + 1).map_err(|e| corruption(e.into()))?;
                    if value.is_some_and(|bytes| std::str::from_utf8(&bytes).is_err()) {
                        eprintln!("backup: invalid UTF-8 in {}.{}", t.table, column);
                        return Ok(Some(TextFault::InvalidUtf8 {
                            table: t.table.clone(),
                            column: column.clone(),
                        }));
                    }
                }
            }
            if (rows.len() as i64) < TEXT_SCAN_PAGE_ROWS {
                break;
            }
            last = match rows.last() {
                Some(row) => Some(row.try_get(0).map_err(|e| corruption(e.into()))?),
                None => break,
            };
        }
    }
    Ok(None)
}

/// Step 4c: per table (`TEXT` and `BLOB` columns, see `trusted_sized_columns`), `SELECT count(*) FROM "t" WHERE coalesce(octet_length("c1"), 0) + … > ?1`.
/// No value is loaded. `Ok(Some(_))` names the first table at fault.
pub(super) async fn check_row_sizes(
    conn: &mut SqliteConnection,
    tables: &[TextColumns],
) -> Result<Option<TextFault>, BackupError> {
    for t in tables {
        let sum: Vec<String> = t
            .columns
            .iter()
            .map(|c| format!("coalesce(octet_length({}), 0)", quote(c)))
            .collect();
        let sql = format!(
            "SELECT count(*) FROM {} WHERE {} > ?1",
            quote(&t.table),
            sum.join(" + ")
        );
        let too_large: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(sql.as_str()))
            .bind(MAX_ROW_BYTES)
            .fetch_one(&mut *conn)
            .await
            .map_err(|e| corruption(e.into()))?;
        if too_large > 0 {
            eprintln!("backup: oversized text row in {}", t.table);
            return Ok(Some(TextFault::RowTooLarge {
                table: t.table.clone(),
            }));
        }
    }
    Ok(None)
}
