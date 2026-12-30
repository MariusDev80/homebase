//! Sweep of the orphaned article images (docs/specs/resources.md §2.9).
//!
//! The only place where an image file is erased. It touches nothing but `<uuid>.webp`,
//! `<uuid>.gif` and their `.tmp`, regular files of a real `<root>\images` directory.

use super::image_format::{inspect, ImageFormat, MAX_IMAGE_BYTES};
use super::images::{file_name, images_dir, stored_path, ImagesDir};
use super::ORPHAN_RETENTION_DAYS;
use crate::backup::names::is_uuid_shape;
use crate::backup::paths::DataRoot;
use crate::backup::sqlite::read_schema_version;
use crate::data::error::DataError;
use crate::data::{close, BUSY_TIMEOUT};
use crate::time::clock::Clock;
use crate::time::formats::format_instant;
use jiff::{SignedDuration, Timestamp};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{Connection, SqliteConnection};
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::Path;

#[cfg(test)]
#[path = "sweep_tests.rs"]
mod tests;

/// First schema holding the image table.
const MIN_SCHEMA: i64 = 12;
/// A temporary file older than this belongs to no running addition.
const TEMPORARY_MAX_AGE: SignedDuration = SignedDuration::from_hours(24);

/// The text of its own article holds the identifier of the image. The front displays an image by
/// its identifier, whatever the extension or the Markdown escapes: looking for the exact `path`
/// would erase images that are on screen.
macro_rules! cited {
    () => {
        "EXISTS (SELECT 1 FROM resource_articles AS a WHERE a.id = resource_images.article_id \
         AND instr(a.body, resource_images.id) > 0)"
    };
}
const MARK_SQL: &str = concat!(
    "UPDATE resource_images SET orphaned_at = ?1, updated_at = ?1 \
     WHERE orphaned_at IS NULL AND NOT ",
    cited!()
);
/// `updated_at` never goes down: the clock guard of [`LATEST_WRITE_SQL`] relies on it.
const UNMARK_SQL: &str = concat!(
    "UPDATE resource_images SET orphaned_at = NULL, updated_at = max(updated_at, ?1) \
     WHERE orphaned_at IS NOT NULL AND ",
    cited!()
);
/// Newest instant written by the application: a clock behind it cannot be trusted.
const LATEST_WRITE_SQL: &str = "SELECT max(updated_at) FROM (
       SELECT updated_at FROM resource_images
       UNION ALL SELECT updated_at FROM resource_articles)";
/// `?1`: the latest `orphaned_at` old enough; a date in the future never is.
const EXPIRED_SQL: &str = concat!(
    "SELECT CAST(id AS BLOB), CAST(path AS BLOB) FROM resource_images \
     WHERE orphaned_at <= ?1 AND NOT ",
    cited!()
);
/// Same condition as [`EXPIRED_SQL`], checked again under the write lock.
const DELETE_EXPIRED_SQL: &str = concat!(
    "DELETE FROM resource_images WHERE id = ?2 AND orphaned_at <= ?1 AND NOT ",
    cited!()
);
const SELECT_PATH_SQL: &str = "SELECT CAST(path AS BLOB) FROM resource_images WHERE id = ?1";
const ADOPT_SQL: &str = "INSERT INTO resource_images
       (id, article_id, path, width, height, byte_size, orphaned_at, created_at, updated_at)
       VALUES (?1, NULL, ?2, ?3, ?4, ?5, ?6, ?6, ?6)";

/// Counts only: no file name is ever logged.
#[derive(Debug, Default, PartialEq, Eq)]
struct Report {
    adopted: usize,
    erased: usize,
    temporaries: usize,
    /// Entries of the folder the sweep does not own or cannot accept.
    left: usize,
    failed: usize,
}

/// A conforming image file name, final or temporary.
struct ImageName<'a> {
    id: &'a str,
    format: ImageFormat,
    temporary: bool,
}

fn parse_name(name: &str) -> Option<ImageName<'_>> {
    let (stem, temporary) = match name.strip_suffix(".tmp") {
        Some(stem) => (stem, true),
        None => (name, false),
    };
    let (id, ext) = stem.split_once('.')?;
    let format = match ext {
        "webp" => ImageFormat::Webp,
        "gif" => ImageFormat::Gif,
        _ => return None,
    };
    is_uuid_shape(id).then_some(ImageName {
        id,
        format,
        temporary,
    })
}

/// Called by `backup::daily::tick`, which already holds the `BusyGuard`. Never returns an error:
/// it logs. `may_erase` is false while the last automatic backup is in error: no row and no file
/// is then removed.
pub(crate) fn sweep(root: &DataRoot, clock: &dyn Clock, may_erase: bool) {
    match tauri::async_runtime::block_on(run_sweep(root, clock.now(), may_erase)) {
        Ok(report) => {
            if report != Report::default() {
                eprintln!("resources: image sweep: {report:?}");
            }
        }
        Err(e) => eprintln!("resources: image sweep failed: {e:?}"),
    }
}

async fn run_sweep(root: &DataRoot, now: Timestamp, may_erase: bool) -> Result<Report, DataError> {
    let db = root.db();
    if !db.is_file() {
        return Ok(Report::default());
    }
    let version = read_schema_version(&db)
        .await
        .map_err(|_| DataError::Database)?;
    if version.is_none_or(|v| v < MIN_SCHEMA) {
        return Ok(Report::default());
    }
    let options = SqliteConnectOptions::new()
        .filename(&db)
        .create_if_missing(false)
        .busy_timeout(BUSY_TIMEOUT)
        .foreign_keys(true);
    let mut conn = SqliteConnection::connect_with(&options).await?;
    let result = sweep_with(&mut conn, &root.images(), now, may_erase).await;
    close(conn).await;
    result
}

async fn sweep_with(
    conn: &mut SqliteConnection,
    dir: &Path,
    now: Timestamp,
    may_erase: bool,
) -> Result<Report, DataError> {
    let mut report = Report::default();
    let at = format_instant(now);
    let latest: Option<String> = sqlx::query_scalar(LATEST_WRITE_SQL)
        .fetch_one(&mut *conn)
        .await?;
    // Fixed format: the text order is the chronological order.
    let clock_behind = latest.is_some_and(|latest| at < latest);
    if !clock_behind {
        sqlx::query(MARK_SQL).bind(&at).execute(&mut *conn).await?;
    }
    sqlx::query(UNMARK_SQL)
        .bind(&at)
        .execute(&mut *conn)
        .await?;

    if clock_behind {
        eprintln!("resources: the clock is behind the last write, images are only recovered");
        return Ok(report);
    }

    let folder = images_dir(dir).unwrap_or(ImagesDir::Foreign);
    if folder == ImagesDir::Foreign {
        eprintln!("resources: the images folder is not a directory, no file is touched");
        return Ok(report);
    }
    let names = if folder == ImagesDir::Real {
        list_names(dir, &mut report)
    } else {
        Vec::new()
    };
    for name in &names {
        match parse_name(name) {
            Some(image) if !image.temporary => {
                adopt(conn, dir, &image, &at, &mut report).await?;
            }
            Some(_) => {}
            None => report.left += 1,
        }
    }
    if !may_erase {
        return Ok(report);
    }
    let retention = SignedDuration::from_hours(ORPHAN_RETENTION_DAYS * 24);
    if let Ok(cutoff) = now.checked_sub(retention) {
        erase_expired(conn, dir, &format_instant(cutoff), &mut report).await?;
    }
    for name in &names {
        if parse_name(name).is_some_and(|image| image.temporary) {
            remove_stale_temporary(&dir.join(name), now, &mut report);
        }
    }
    Ok(report)
}

/// Sorted, so that the same folder is always treated in the same order.
fn list_names(dir: &Path, report: &mut Report) -> Vec<String> {
    let Ok(entries) = fs::read_dir(dir) else {
        report.failed += 1;
        return Vec::new();
    };
    let mut names = Vec::new();
    for entry in entries {
        match entry.map(|e| e.file_name().into_string()) {
            Ok(Ok(name)) => names.push(name),
            Ok(Err(_)) => report.left += 1,
            Err(_) => report.failed += 1,
        }
    }
    names.sort();
    names
}

async fn row_path(conn: &mut SqliteConnection, id: &str) -> Result<Option<Vec<u8>>, DataError> {
    Ok(sqlx::query_scalar::<_, Vec<u8>>(SELECT_PATH_SQL)
        .bind(id)
        .fetch_optional(conn)
        .await?)
}

/// Gives a row to an image file that has none, under its own transaction. A failure of this file
/// is counted and does not stop the others; a database that cannot be locked stops the sweep.
async fn adopt(
    conn: &mut SqliteConnection,
    dir: &Path,
    image: &ImageName<'_>,
    at: &str,
    report: &mut Report,
) -> Result<(), DataError> {
    let path = stored_path(image.id, image.format);
    if let Some(stored) = row_path(conn, image.id).await? {
        // Same identifier under the other extension: left as it is.
        if stored != path.as_bytes() {
            report.left += 1;
        }
        return Ok(());
    }
    let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
    // Checked again under the write lock: an addition may have just committed.
    if row_path(&mut tx, image.id).await?.is_some() {
        tx.rollback().await?;
        return Ok(());
    }
    let file = dir.join(file_name(image.id, image.format));
    let Some((info, byte_size)) = accepted(&file)
        .and_then(|(info, size)| (info.format == image.format).then_some((info, size)))
    else {
        report.left += 1;
        tx.rollback().await?;
        return Ok(());
    };
    let inserted = sqlx::query(ADOPT_SQL)
        .bind(image.id)
        .bind(&path)
        .bind(i64::from(info.width))
        .bind(i64::from(info.height))
        .bind(byte_size)
        .bind(at)
        .execute(&mut *tx)
        .await;
    // A transaction that is dropped here is rolled back.
    if inserted.is_ok() && tx.commit().await.is_ok() {
        report.adopted += 1;
    } else {
        report.failed += 1;
    }
    Ok(())
}

/// Header and size of a regular file that `inspect` accepts.
fn accepted(file: &Path) -> Option<(super::image_format::ImageInfo, i64)> {
    let meta = fs::symlink_metadata(file).ok()?;
    if !meta.is_file() || meta.len() > MAX_IMAGE_BYTES as u64 {
        return None;
    }
    let mut bytes = Vec::new();
    File::open(file)
        .ok()?
        .take(MAX_IMAGE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    let info = inspect(&bytes)?;
    Some((info, i64::try_from(bytes.len()).ok()?))
}

/// One transaction per image: the row is deleted, the file erased, then the commit. A file that
/// cannot be erased keeps its row; a row left after a crash is erased at the next turn.
async fn erase_expired(
    conn: &mut SqliteConnection,
    dir: &Path,
    cutoff: &str,
    report: &mut Report,
) -> Result<(), DataError> {
    let rows = sqlx::query_as::<_, (Vec<u8>, Vec<u8>)>(EXPIRED_SQL)
        .bind(cutoff)
        .fetch_all(&mut *conn)
        .await?;
    for (id, path) in rows {
        let known = String::from_utf8(id)
            .ok()
            .filter(|id| is_uuid_shape(id))
            .and_then(|id| {
                [ImageFormat::Webp, ImageFormat::Gif]
                    .into_iter()
                    .find(|f| stored_path(&id, *f).as_bytes() == path.as_slice())
                    .map(|format| (id, format))
            });
        let Some((id, format)) = known else {
            report.failed += 1;
            continue;
        };
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        let deleted = sqlx::query(DELETE_EXPIRED_SQL)
            .bind(cutoff)
            .bind(&id)
            .execute(&mut *tx)
            .await;
        match deleted {
            Ok(done) if done.rows_affected() == 1 => {}
            other => {
                report.failed += usize::from(other.is_err());
                tx.rollback().await?;
                continue;
            }
        }
        if let Err(e) = erase(dir, &file_name(&id, format)) {
            eprintln!("resources: cannot erase an image: {:?}", e.kind());
            report.failed += 1;
            tx.rollback().await?;
            continue;
        }
        match tx.commit().await {
            Ok(()) => report.erased += 1,
            Err(_) => report.failed += 1,
        }
    }
    Ok(())
}

/// Erases a regular file of a real images folder. Already absent is a success.
fn erase(dir: &Path, name: &str) -> io::Result<()> {
    match images_dir(dir)? {
        ImagesDir::Real => {}
        ImagesDir::Absent => return Ok(()),
        ImagesDir::Foreign => return Err(io::ErrorKind::Unsupported.into()),
    }
    let file = dir.join(name);
    let removed = fs::symlink_metadata(&file).and_then(|meta| {
        if meta.is_file() {
            fs::remove_file(&file)
        } else {
            Err(io::ErrorKind::Unsupported.into())
        }
    });
    match removed {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

/// A modification date in the future (the clock went back) keeps the file.
fn remove_stale_temporary(file: &Path, now: Timestamp, report: &mut Report) {
    let Ok(meta) = fs::symlink_metadata(file) else {
        return;
    };
    if !meta.is_file() {
        report.left += 1;
        return;
    }
    let stale = meta
        .modified()
        .ok()
        .and_then(|at| Timestamp::try_from(at).ok())
        .is_some_and(|at| now.duration_since(at) > TEMPORARY_MAX_AGE);
    if !stale {
        return;
    }
    match fs::remove_file(file) {
        Ok(()) => report.temporaries += 1,
        Err(_) => report.failed += 1,
    }
}
