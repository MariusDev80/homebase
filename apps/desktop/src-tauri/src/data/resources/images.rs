//! Article images: commands `resource_image_*` (docs/specs/resources.md §2.7, §2.8).
//!
//! The front never names a file: the path is built here, from a checked identifier and from the
//! format read in the bytes. Nothing but `<root>\images\<uuid>.webp|gif` (and its `.tmp`) is
//! written or read, and neither a link nor a junction is followed.

use super::image_format::{inspect, ImageFormat, ImageInfo, MAX_IMAGE_BYTES};
use super::{ResourceImageDto, MAX_IMAGES, MAX_IMAGES_PER_ARTICLE, MAX_IMAGES_TOTAL_BYTES};
use crate::backup::fsutil::{image_signature_matches, rename_with_retry};
use crate::backup::names::is_uuid_shape;
use crate::backup::paths::DataRoot;
use crate::backup::BackupState;
use crate::data::error::DataError;
use crate::data::DataCtx;
use sqlx::{Connection, SqliteConnection};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use tauri::http::HeaderMap;
use tauri::ipc::InvokeBody;
use tauri::State;

#[cfg(test)]
#[path = "images_tests.rs"]
pub(super) mod tests;

const IMAGE_ID_HEADER: &str = "x-hb-image-id";
const ARTICLE_ID_HEADER: &str = "x-hb-article-id";

const ARTICLE_EXISTS_SQL: &str = "SELECT count(*) FROM resource_articles WHERE id = ?1";
const COUNT_SQL: &str = "SELECT count(*) FROM resource_images";
const ARTICLE_COUNT_SQL: &str =
    "SELECT count(*) FROM resource_images WHERE article_id = ?1 AND orphaned_at IS NULL";
const TOTAL_BYTES_SQL: &str = "SELECT COALESCE(SUM(byte_size), 0) FROM resource_images";
const INSERT_SQL: &str = "INSERT INTO resource_images
       (id, article_id, path, width, height, byte_size, orphaned_at, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, ?7, ?7)";
/// Read as bytes: a forged value must give `CorruptData`, not a decoding error.
const SELECT_PATH_SQL: &str = "SELECT CAST(path AS BLOB) FROM resource_images WHERE id = ?1";

pub(super) fn extension(format: ImageFormat) -> &'static str {
    match format {
        ImageFormat::Webp => "webp",
        ImageFormat::Gif => "gif",
    }
}

/// `<id>.<ext>`: the only name an image file may have.
pub(super) fn file_name(id: &str, format: ImageFormat) -> String {
    format!("{id}.{}", extension(format))
}

/// Value of the `path` column: relative to the data root.
pub(super) fn stored_path(id: &str, format: ImageFormat) -> String {
    format!("images/{}", file_name(id, format))
}

/// What is at `<root>\images`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ImagesDir {
    Absent,
    /// A real directory: the only case where files are touched.
    Real,
    /// A file, a symbolic link, a junction: neither followed nor changed.
    Foreign,
}

pub(super) fn images_dir(dir: &Path) -> io::Result<ImagesDir> {
    match fs::symlink_metadata(dir) {
        // `is_dir` is false for a symbolic link and for a junction.
        Ok(meta) if meta.is_dir() => Ok(ImagesDir::Real),
        Ok(_) => Ok(ImagesDir::Foreign),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(ImagesDir::Absent),
        Err(e) => Err(e),
    }
}

/// Only the kind of the error is logged, never the path.
fn storage(e: io::Error) -> DataError {
    eprintln!("resources: image file error: {:?}", e.kind());
    DataError::Storage
}

async fn blocking<T: Send + 'static>(
    op: impl FnOnce() -> Result<T, DataError> + Send + 'static,
) -> Result<T, DataError> {
    tauri::async_runtime::spawn_blocking(op)
        .await
        .map_err(|_| {
            eprintln!("resources: a file task failed");
            DataError::Storage
        })?
}

/// The file operations of an addition, replaced by the tests to make one step fail.
#[derive(Clone, Copy)]
struct FileOps {
    write: fn(&mut File, &[u8]) -> io::Result<()>,
    publish: fn(&Path, &Path) -> io::Result<()>,
}

fn write_and_sync(file: &mut File, bytes: &[u8]) -> io::Result<()> {
    file.write_all(bytes)?;
    file.sync_all()
}

const FILE_OPS: FileOps = FileOps {
    write: write_and_sync,
    publish: rename_with_retry,
};

/// Exactly one header of this name, holding a lowercase UUID.
fn uuid_header(headers: &HeaderMap, name: &str) -> Result<String, DataError> {
    let mut values = headers.get_all(name).iter();
    match (values.next(), values.next()) {
        (Some(value), None) => value
            .to_str()
            .ok()
            .filter(|v| is_uuid_shape(v))
            .map(str::to_owned)
            .ok_or_else(|| DataError::invalid("id")),
        _ => Err(DataError::invalid("id")),
    }
}

/// Writes `<id>.<ext>.tmp`, a name the backup ignores. A temporary file already there belongs
/// to another addition: it is left alone.
fn write_temporary(dir: &Path, tmp: &Path, bytes: &[u8], ops: FileOps) -> Result<(), DataError> {
    if images_dir(dir).map_err(storage)? == ImagesDir::Absent {
        fs::create_dir_all(dir).map_err(storage)?;
    }
    if images_dir(dir).map_err(storage)? != ImagesDir::Real {
        eprintln!("resources: the images folder is not a directory");
        return Err(DataError::Storage);
    }
    let mut file = match OpenOptions::new().write(true).create_new(true).open(tmp) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => return Err(DataError::Conflict),
        Err(e) => return Err(storage(e)),
    };
    let written = (ops.write)(&mut file, bytes);
    drop(file);
    written.map_err(|e| {
        discard(tmp);
        storage(e)
    })
}

/// Best effort: the sweep removes a temporary file that stays.
fn discard(file: &Path) {
    if let Err(e) = fs::remove_file(file) {
        if e.kind() != io::ErrorKind::NotFound {
            eprintln!("resources: cannot remove an image file: {:?}", e.kind());
        }
    }
}

/// `true` if anything, a broken link included, has this name.
fn occupied(file: &Path) -> Result<bool, DataError> {
    match fs::symlink_metadata(file) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(storage(e)),
    }
}

/// A validated addition, its temporary file written.
struct Pending {
    id: String,
    article_id: String,
    info: ImageInfo,
    byte_size: i64,
}

/// The row, then the rename, then the commit, all under the write lock: the sweep never sees
/// the final file without its row while the addition is running.
async fn record_and_publish(
    ctx: &DataCtx,
    dir: &Path,
    tmp: PathBuf,
    image: &Pending,
    ops: FileOps,
) -> Result<ResourceImageDto, DataError> {
    let Pending {
        id,
        article_id,
        info,
        byte_size,
    } = image;
    let (info, byte_size) = (*info, *byte_size);
    let now = ctx.now();
    let path = stored_path(id, info.format);
    let target = dir.join(file_name(id, info.format));
    let others = [ImageFormat::Webp, ImageFormat::Gif].map(|f| dir.join(file_name(id, f)));
    with_conn!(ctx, conn => {
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        check_limits(&mut tx, article_id, byte_size).await?;
        sqlx::query(INSERT_SQL)
            .bind(id)
            .bind(article_id)
            .bind(&path)
            .bind(i64::from(info.width))
            .bind(i64::from(info.height))
            .bind(byte_size)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
        let published = target.clone();
        blocking(move || {
            // The rename would replace an existing file.
            for other in &others {
                if occupied(other)? {
                    return Err(DataError::Conflict);
                }
            }
            (ops.publish)(&tmp, &published).map_err(storage)
        })
        .await?;
        if let Err(e) = tx.commit().await {
            blocking(move || {
                discard(&target);
                Ok(())
            })
            .await?;
            return Err(e.into());
        }
        Ok(ResourceImageDto {
            id: id.to_owned(),
            path,
            width: i64::from(info.width),
            height: i64::from(info.height),
            byte_size,
        })
    })
}

async fn check_limits(
    conn: &mut SqliteConnection,
    article_id: &str,
    byte_size: i64,
) -> Result<(), DataError> {
    let article: i64 = sqlx::query_scalar(ARTICLE_EXISTS_SQL)
        .bind(article_id)
        .fetch_one(&mut *conn)
        .await?;
    if article == 0 {
        return Err(DataError::NotFound);
    }
    let count: i64 = sqlx::query_scalar(COUNT_SQL).fetch_one(&mut *conn).await?;
    let of_article: i64 = sqlx::query_scalar(ARTICLE_COUNT_SQL)
        .bind(article_id)
        .fetch_one(&mut *conn)
        .await?;
    let total: i64 = sqlx::query_scalar(TOTAL_BYTES_SQL)
        .fetch_one(&mut *conn)
        .await?;
    if count >= MAX_IMAGES
        || of_article >= MAX_IMAGES_PER_ARTICLE
        || total.saturating_add(byte_size) > MAX_IMAGES_TOTAL_BYTES
    {
        return Err(DataError::LimitReached);
    }
    Ok(())
}

async fn add_with(
    ctx: &DataCtx,
    root: &DataRoot,
    body: &InvokeBody,
    headers: &HeaderMap,
    ops: FileOps,
) -> Result<ResourceImageDto, DataError> {
    ctx.ensure_writable()?;
    let id = uuid_header(headers, IMAGE_ID_HEADER)?;
    let article_id = uuid_header(headers, ARTICLE_ID_HEADER)?;
    let InvokeBody::Raw(bytes) = body else {
        return Err(DataError::invalid("image"));
    };
    let info = inspect(bytes).ok_or_else(|| DataError::invalid("image"))?;
    let byte_size = i64::try_from(bytes.len()).map_err(|_| DataError::invalid("image"))?;

    let dir = root.images();
    let tmp = dir.join(format!("{}.tmp", file_name(&id, info.format)));
    let (folder, temporary, content) = (dir.clone(), tmp.clone(), bytes.clone());
    blocking(move || write_temporary(&folder, &temporary, &content, ops)).await?;

    let image = Pending {
        id,
        article_id,
        info,
        byte_size,
    };
    let result = record_and_publish(ctx, &dir, tmp.clone(), &image, ops).await;
    if result.is_err() {
        blocking(move || {
            discard(&tmp);
            Ok(())
        })
        .await?;
    }
    result
}

/// Adds the image of a raw request body to an article.
pub(crate) async fn add_image(
    ctx: &DataCtx,
    root: &DataRoot,
    body: &InvokeBody,
    headers: &HeaderMap,
) -> Result<ResourceImageDto, DataError> {
    add_with(ctx, root, body, headers, FILE_OPS).await
}

/// A regular file of the largest accepted size at most, still carrying its signature.
fn read_file(dir: &Path, name: &str, ext: &str) -> Result<Vec<u8>, DataError> {
    match images_dir(dir).map_err(storage)? {
        ImagesDir::Real => {}
        ImagesDir::Absent => return Err(DataError::NotFound),
        ImagesDir::Foreign => return Err(DataError::Storage),
    }
    let file = dir.join(name);
    let meta = match fs::symlink_metadata(&file) {
        Ok(meta) => meta,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Err(DataError::NotFound),
        Err(e) => return Err(storage(e)),
    };
    if !meta.is_file() {
        return Err(DataError::Storage);
    }
    if meta.len() > MAX_IMAGE_BYTES as u64 {
        return Err(DataError::CorruptData);
    }
    let mut bytes = Vec::new();
    File::open(&file)
        .and_then(|f| f.take(MAX_IMAGE_BYTES as u64 + 1).read_to_end(&mut bytes))
        .map_err(storage)?;
    if bytes.len() > MAX_IMAGE_BYTES || !image_signature_matches(ext, &bytes) {
        return Err(DataError::CorruptData);
    }
    Ok(bytes)
}

/// The bytes of an image. Allowed while a restoration is pending.
pub(crate) async fn read_image(
    ctx: &DataCtx,
    root: &DataRoot,
    id: &str,
) -> Result<Vec<u8>, DataError> {
    if !is_uuid_shape(id) {
        return Err(DataError::invalid("id"));
    }
    let stored: Vec<u8> = with_conn!(ctx, conn => {
        sqlx::query_scalar::<_, Vec<u8>>(SELECT_PATH_SQL)
            .bind(id)
            .fetch_optional(&mut conn)
            .await?
            .ok_or(DataError::NotFound)
    })?;
    // The stored path only says which of the two formats; the file path is rebuilt.
    let format = [ImageFormat::Webp, ImageFormat::Gif]
        .into_iter()
        .find(|f| stored_path(id, *f).as_bytes() == stored.as_slice())
        .ok_or(DataError::CorruptData)?;
    let (dir, name) = (root.images(), file_name(id, format));
    blocking(move || read_file(&dir, &name, extension(format))).await
}

#[tauri::command]
pub async fn resource_image_add(
    backup: State<'_, BackupState>,
    request: tauri::ipc::Request<'_>,
) -> Result<ResourceImageDto, DataError> {
    add_image(
        &DataCtx::from_backup(&backup),
        &backup.root,
        request.body(),
        request.headers(),
    )
    .await
}

#[tauri::command]
pub async fn resource_image_read(
    backup: State<'_, BackupState>,
    id: String,
) -> Result<tauri::ipc::Response, DataError> {
    read_image(&DataCtx::from_backup(&backup), &backup.root, &id)
        .await
        .map(tauri::ipc::Response::new)
}
