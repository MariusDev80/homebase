//! Articles and tags: commands `resource_article_*` and `resource_search_page` (spec resources
//! §2.5). Every bound is checked by Rust before the disk (the `CHECK`s of V12 are the safety net).
//! `body` is the last column of V12: only `resource_article_get` and the search pages read it.

use super::{
    ResourceArticleDto, ResourceArticleInputDto, ResourceArticleNewDto, ResourceArticleSummaryDto,
    ResourceImageDto, ResourceSearchDocDto, ResourceSearchPageDto, MAX_ARTICLES,
    MAX_ARTICLE_TITLE_CHARS, MAX_CORPUS_BYTES, MAX_TAGS_PER_ARTICLE, MAX_TAG_CHARS,
    SEARCH_PAGE_BYTES, SEARCH_PAGE_ROWS,
};
use crate::backup::BackupState;
use crate::data::error::DataError;
use crate::data::{validate, DataCtx};
use sqlx::{Connection, SqliteConnection};
use std::collections::{HashMap, HashSet};
use tauri::State;

const LIST_SQL: &str = "SELECT id, title, category_id, created_at, updated_at
       FROM resource_articles ORDER BY updated_at DESC, id";
const LIST_TAGS_SQL: &str =
    "SELECT article_id, tag FROM resource_article_tags ORDER BY article_id, tag_key";
const SELECT_SUMMARY_SQL: &str = "SELECT id, title, category_id, created_at, updated_at
       FROM resource_articles WHERE id = ?1";
const SELECT_BODY_SQL: &str = "SELECT body FROM resource_articles WHERE id = ?1";
const SELECT_TAGS_SQL: &str =
    "SELECT tag FROM resource_article_tags WHERE article_id = ?1 ORDER BY tag_key";
/// Images waiting for deletion included: a text rewritten just now shows them at once.
const SELECT_IMAGES_SQL: &str = "SELECT id, path, width, height, byte_size
       FROM resource_images WHERE article_id = ?1 ORDER BY created_at, id";
const EXISTS_SQL: &str = "SELECT count(*) FROM resource_articles WHERE id = ?1";
const CATEGORY_EXISTS_SQL: &str = "SELECT count(*) FROM resource_categories WHERE id = ?1";
const COUNT_SQL: &str = "SELECT count(*) FROM resource_articles";
const OTHER_BODY_BYTES_SQL: &str =
    "SELECT COALESCE(SUM(octet_length(body)), 0) FROM resource_articles WHERE id <> ?1";
const INSERT_SQL: &str = "INSERT INTO resource_articles
       (id, category_id, title, created_at, updated_at, body)
       VALUES (?1, ?2, ?3, ?4, ?4, '')";
const UPDATE_SQL: &str = "UPDATE resource_articles
       SET category_id = ?2, title = ?3, body = ?4, updated_at = ?5 WHERE id = ?1";
const DELETE_SQL: &str = "DELETE FROM resource_articles WHERE id = ?1";
const DELETE_TAGS_SQL: &str = "DELETE FROM resource_article_tags WHERE article_id = ?1";
/// `?1`: tag key, `?2`: the article being written (its own spelling is never reused).
const OTHER_SPELLING_SQL: &str = "SELECT tag FROM resource_article_tags
       WHERE tag_key = ?1 AND article_id <> ?2 ORDER BY created_at, article_id LIMIT 1";
const INSERT_TAG_SQL: &str =
    "INSERT INTO resource_article_tags (article_id, tag_key, tag, created_at)
       VALUES (?1, ?2, ?3, ?4)";
const ORPHAN_IMAGES_SQL: &str = "UPDATE resource_images SET orphaned_at = ?2, updated_at = ?2
       WHERE article_id = ?1 AND orphaned_at IS NULL";
/// `?1`: last id of the previous page (empty for the first one), `?2`: rows.
const PAGE_SIZES_SQL: &str = "SELECT id, octet_length(title) + octet_length(body)
       FROM resource_articles WHERE id > ?1 ORDER BY id LIMIT ?2";
/// `?1` excluded, `?2` included.
const PAGE_DOCS_SQL: &str = "SELECT id, title, category_id, body
       FROM resource_articles WHERE id > ?1 AND id <= ?2 ORDER BY id";
const PAGE_TAGS_SQL: &str = "SELECT article_id, tag FROM resource_article_tags
       WHERE article_id > ?1 AND article_id <= ?2 ORDER BY article_id, tag_key";

type SummaryRow = (String, String, Option<String>, String, String);

fn to_summary(row: SummaryRow, tags: Vec<String>) -> ResourceArticleSummaryDto {
    ResourceArticleSummaryDto {
        id: row.0,
        title: row.1,
        category_id: row.2,
        tags,
        created_at: row.3,
        updated_at: row.4,
    }
}

/// `(article id, tag)` rows, already sorted by tag key, grouped by article.
fn group_tags(rows: Vec<(String, String)>) -> HashMap<String, Vec<String>> {
    let mut tags: HashMap<String, Vec<String>> = HashMap::new();
    for (article_id, tag) in rows {
        tags.entry(article_id).or_default().push(tag);
    }
    tags
}

async fn fetch_summary(
    conn: &mut SqliteConnection,
    id: &str,
) -> Result<ResourceArticleSummaryDto, DataError> {
    let row = sqlx::query_as::<_, SummaryRow>(SELECT_SUMMARY_SQL)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or(DataError::NotFound)?;
    let tags = sqlx::query_scalar::<_, String>(SELECT_TAGS_SQL)
        .bind(id)
        .fetch_all(conn)
        .await?;
    Ok(to_summary(row, tags))
}

/// Trimmed title of 1..=200 code points.
fn valid_title(raw: &str) -> Result<&str, DataError> {
    validate::plain_text(raw, MAX_ARTICLE_TITLE_CHARS, "title")
}

/// The bounds of a note body and no NUL; the text is stored as is.
fn valid_body(body: &str) -> Result<(), DataError> {
    validate::note_body(body)?;
    if body.contains('\0') {
        return Err(DataError::invalid("body"));
    }
    Ok(())
}

/// `(key, spelling)` of each tag, duplicates (same key) merged on the first one; at most 10 once
/// merged.
fn valid_tags(raw: &[String]) -> Result<Vec<(String, &str)>, DataError> {
    let mut seen = HashSet::new();
    let mut tags = Vec::new();
    for entry in raw {
        let tag = validate::plain_text(entry, MAX_TAG_CHARS, "tags")?;
        let key = tag.to_lowercase();
        if seen.insert(key.clone()) {
            if tags.len() == MAX_TAGS_PER_ARTICLE {
                return Err(DataError::invalid("tags"));
            }
            tags.push((key, tag));
        }
    }
    Ok(tags)
}

async fn check_category(
    conn: &mut SqliteConnection,
    category_id: Option<&str>,
) -> Result<(), DataError> {
    let Some(category_id) = category_id else {
        return Ok(());
    };
    let found = sqlx::query_scalar::<_, i64>(CATEGORY_EXISTS_SQL)
        .bind(category_id)
        .fetch_one(conn)
        .await?;
    if found == 0 {
        return Err(DataError::invalid("categoryId"));
    }
    Ok(())
}

/// Most recently updated first, without the bodies.
pub(crate) async fn list_articles(
    ctx: &DataCtx,
) -> Result<Vec<ResourceArticleSummaryDto>, DataError> {
    with_conn!(ctx, conn => {
        // One snapshot for the articles and their tags.
        let mut tx = conn.begin().await?;
        let rows = sqlx::query_as::<_, SummaryRow>(LIST_SQL)
            .fetch_all(&mut *tx)
            .await?;
        let mut tags = group_tags(
            sqlx::query_as::<_, (String, String)>(LIST_TAGS_SQL)
                .fetch_all(&mut *tx)
                .await?,
        );
        tx.commit().await?;
        Ok(rows
            .into_iter()
            .map(|row| {
                let own = tags.remove(&row.0).unwrap_or_default();
                to_summary(row, own)
            })
            .collect())
    })
}

pub(crate) async fn get_article(ctx: &DataCtx, id: &str) -> Result<ResourceArticleDto, DataError> {
    with_conn!(ctx, conn => {
        let mut tx = conn.begin().await?;
        let summary = fetch_summary(&mut tx, id).await?;
        let body = sqlx::query_scalar::<_, String>(SELECT_BODY_SQL)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        let images = sqlx::query_as::<_, (String, String, i64, i64, i64)>(SELECT_IMAGES_SQL)
            .bind(id)
            .fetch_all(&mut *tx)
            .await?
            .into_iter()
            .map(|(id, path, width, height, byte_size)| ResourceImageDto {
                id,
                path,
                width,
                height,
                byte_size,
            })
            .collect();
        tx.commit().await?;
        Ok(ResourceArticleDto {
            id: summary.id,
            title: summary.title,
            body,
            category_id: summary.category_id,
            tags: summary.tags,
            images,
            created_at: summary.created_at,
            updated_at: summary.updated_at,
        })
    })
}

/// An empty article. An id already used is a `Conflict`, checked before the limit.
pub(crate) async fn create_article(
    ctx: &DataCtx,
    input: &ResourceArticleNewDto,
) -> Result<ResourceArticleSummaryDto, DataError> {
    ctx.ensure_writable()?;
    validate::new_id(&input.id)?;
    let title = valid_title(&input.title)?;
    let now = ctx.now();
    with_conn!(ctx, conn => {
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        check_category(&mut tx, input.category_id.as_deref()).await?;
        sqlx::query(INSERT_SQL)
            .bind(&input.id)
            .bind(input.category_id.as_deref())
            .bind(title)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
        let count = sqlx::query_scalar::<_, i64>(COUNT_SQL)
            .fetch_one(&mut *tx)
            .await?;
        if count > MAX_ARTICLES {
            tx.rollback().await?;
            return Err(DataError::LimitReached);
        }
        tx.commit().await?;
        fetch_summary(&mut conn, &input.id).await
    })
}

/// Full replacement, tags included. Returns the summary only: no echo of the body.
pub(crate) async fn update_article(
    ctx: &DataCtx,
    id: &str,
    input: &ResourceArticleInputDto,
) -> Result<ResourceArticleSummaryDto, DataError> {
    ctx.ensure_writable()?;
    let title = valid_title(&input.title)?;
    valid_body(&input.body)?;
    let tags = valid_tags(&input.tags)?;
    let now = ctx.now();
    with_conn!(ctx, conn => {
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        let found = sqlx::query_scalar::<_, i64>(EXISTS_SQL)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        if found == 0 {
            return Err(DataError::NotFound);
        }
        check_category(&mut tx, input.category_id.as_deref()).await?;
        let others = sqlx::query_scalar::<_, i64>(OTHER_BODY_BYTES_SQL)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        // `valid_body` bounds the length to 400 000 bytes: the conversion cannot fail.
        let own = i64::try_from(input.body.len()).unwrap_or(i64::MAX);
        if others.saturating_add(own) > MAX_CORPUS_BYTES {
            return Err(DataError::LimitReached);
        }
        sqlx::query(UPDATE_SQL)
            .bind(id)
            .bind(input.category_id.as_deref())
            .bind(title)
            .bind(&input.body)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
        sqlx::query(DELETE_TAGS_SQL)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        for (key, typed) in &tags {
            let other = sqlx::query_scalar::<_, String>(OTHER_SPELLING_SQL)
                .bind(key)
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?;
            sqlx::query(INSERT_TAG_SQL)
                .bind(id)
                .bind(key)
                .bind(other.as_deref().unwrap_or(typed))
                .bind(&now)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        fetch_summary(&mut conn, id).await
    })
}

/// `true` if an article was removed. Its images become orphans (the sweep deletes the files
/// later), its tags go with it.
pub(crate) async fn delete_article(ctx: &DataCtx, id: &str) -> Result<bool, DataError> {
    ctx.ensure_writable()?;
    let now = ctx.now();
    with_conn!(ctx, conn => {
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        sqlx::query(ORPHAN_IMAGES_SQL)
            .bind(id)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
        let result = sqlx::query(DELETE_SQL).bind(id).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(result.rows_affected() > 0)
    })
}

/// Number of documents of a page, from the sizes (title + body, in bytes) of the next rows: at
/// most 50, at most 1 MiB, but always at least one.
fn page_len(sizes: impl IntoIterator<Item = i64>) -> usize {
    let max_bytes = i64::try_from(SEARCH_PAGE_BYTES).unwrap_or(i64::MAX);
    let max_rows = usize::try_from(SEARCH_PAGE_ROWS).unwrap_or(usize::MAX);
    let mut total: i64 = 0;
    let mut taken = 0;
    for size in sizes.into_iter().take(max_rows) {
        total = total.saturating_add(size);
        if taken > 0 && total > max_bytes {
            break;
        }
        taken += 1;
    }
    taken
}

/// Articles by id after `after`, with their bodies, for the search index.
pub(crate) async fn search_page(
    ctx: &DataCtx,
    after: Option<&str>,
) -> Result<ResourceSearchPageDto, DataError> {
    let after = after.unwrap_or_default();
    with_conn!(ctx, conn => {
        let mut tx = conn.begin().await?;
        // Sizes first: only the bodies of the page are loaded. One row more tells if some remain.
        let sizes = sqlx::query_as::<_, (String, i64)>(PAGE_SIZES_SQL)
            .bind(after)
            .bind(SEARCH_PAGE_ROWS + 1)
            .fetch_all(&mut *tx)
            .await?;
        let taken = page_len(sizes.iter().map(|(_, size)| *size));
        let Some((last, _)) = taken.checked_sub(1).and_then(|i| sizes.get(i)) else {
            return Ok(ResourceSearchPageDto {
                documents: Vec::new(),
                next: None,
            });
        };
        let rows = sqlx::query_as::<_, (String, String, Option<String>, String)>(PAGE_DOCS_SQL)
            .bind(after)
            .bind(last)
            .fetch_all(&mut *tx)
            .await?;
        let mut tags = group_tags(
            sqlx::query_as::<_, (String, String)>(PAGE_TAGS_SQL)
                .bind(after)
                .bind(last)
                .fetch_all(&mut *tx)
                .await?,
        );
        tx.commit().await?;
        let documents = rows
            .into_iter()
            .map(|(id, title, category_id, body)| {
                let tags = tags.remove(&id).unwrap_or_default();
                ResourceSearchDocDto {
                    id,
                    title,
                    body,
                    category_id,
                    tags,
                }
            })
            .collect();
        Ok(ResourceSearchPageDto {
            documents,
            next: (sizes.len() > taken).then(|| last.clone()),
        })
    })
}

#[tauri::command]
pub async fn resource_article_list(
    backup: State<'_, BackupState>,
) -> Result<Vec<ResourceArticleSummaryDto>, DataError> {
    list_articles(&DataCtx::from_backup(&backup)).await
}

#[tauri::command]
pub async fn resource_article_get(
    backup: State<'_, BackupState>,
    id: String,
) -> Result<ResourceArticleDto, DataError> {
    get_article(&DataCtx::from_backup(&backup), &id).await
}

#[tauri::command]
pub async fn resource_article_create(
    backup: State<'_, BackupState>,
    input: ResourceArticleNewDto,
) -> Result<ResourceArticleSummaryDto, DataError> {
    create_article(&DataCtx::from_backup(&backup), &input).await
}

#[tauri::command]
pub async fn resource_article_update(
    backup: State<'_, BackupState>,
    id: String,
    input: ResourceArticleInputDto,
) -> Result<ResourceArticleSummaryDto, DataError> {
    update_article(&DataCtx::from_backup(&backup), &id, &input).await
}

#[tauri::command]
pub async fn resource_article_delete(
    backup: State<'_, BackupState>,
    id: String,
) -> Result<bool, DataError> {
    delete_article(&DataCtx::from_backup(&backup), &id).await
}

#[tauri::command]
pub async fn resource_search_page(
    backup: State<'_, BackupState>,
    after: Option<String>,
) -> Result<ResourceSearchPageDto, DataError> {
    search_page(&DataCtx::from_backup(&backup), after.as_deref()).await
}

#[cfg(test)]
#[path = "articles_tests.rs"]
mod tests;
