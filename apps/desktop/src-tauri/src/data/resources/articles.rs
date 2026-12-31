//! Articles, tags and pins: commands `resource_article_*` and `resource_search_page` (spec
//! resources §2.5, spec resource-pins). Every bound is checked by Rust before the disk (the `CHECK`s of V12 and V14 are the safety net).
//! `body` is the last column of V12: only `resource_article_get` and the search pages read it.

use super::{
    ResourceArticleDto, ResourceArticleInputDto, ResourceArticleNewDto, ResourceArticleSummaryDto,
    ResourceImageDto, ResourcePinDto, ResourceSearchDocDto, ResourceSearchPageDto, MAX_ARTICLES,
    MAX_ARTICLE_TITLE_CHARS, MAX_CORPUS_BYTES, MAX_PINS_PER_VIEW, MAX_TAGS_PER_ARTICLE,
    MAX_TAG_CHARS, SEARCH_PAGE_BYTES, SEARCH_PAGE_ROWS,
};
use crate::backup::names::is_uuid_shape;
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
const SELECT_CATEGORY_SQL: &str = "SELECT category_id FROM resource_articles WHERE id = ?1";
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
const LIST_PINS_SQL: &str = "SELECT article_id, view, created_at FROM resource_pins
       ORDER BY article_id, created_at DESC, view";
const SELECT_PINS_SQL: &str = "SELECT view, created_at FROM resource_pins
       WHERE article_id = ?1 ORDER BY created_at DESC, view";
/// `?1`: category of an article, `?2`: a category. 1 if `?2` is `?1` or one of its ancestors
/// (`UNION` ends a stored cycle).
const CONTAINS_SQL: &str = "WITH RECURSIVE up(id) AS (
         SELECT ?1
         UNION SELECT c.parent_id FROM resource_categories c JOIN up ON c.id = up.id)
       SELECT count(*) FROM up WHERE id = ?2";
/// An existing pin keeps its date.
const INSERT_PIN_SQL: &str = "INSERT INTO resource_pins (article_id, view, category_id, created_at)
       VALUES (?1, ?2, ?3, ?4) ON CONFLICT (article_id, view) DO NOTHING";
const DELETE_PIN_SQL: &str = "DELETE FROM resource_pins WHERE article_id = ?1 AND view = ?2";
/// Pins of the view `?1` whose article the view still contains: a moved category can leave a pin
/// behind, which is kept but does not count. No category has the id `all` or `none`.
const COUNT_VIEW_PINS_SQL: &str = "WITH RECURSIVE down(id) AS (
         SELECT ?1
         UNION SELECT c.id FROM resource_categories c JOIN down ON c.parent_id = down.id)
       SELECT count(*) FROM resource_pins p JOIN resource_articles a ON a.id = p.article_id
       WHERE p.view = ?1 AND (?1 = 'all' OR (?1 = 'none' AND a.category_id IS NULL)
         OR a.category_id IN (SELECT id FROM down))";
/// P-D5, `?1`: the article, `?2`: its new category. Keeps the pin of `all`, of `none` if it has
/// no category any more, and of the categories that still contain it.
const DROP_PINS_SQL: &str = "WITH RECURSIVE up(id) AS (
         SELECT ?2
         UNION SELECT c.parent_id FROM resource_categories c JOIN up ON c.id = up.id)
       DELETE FROM resource_pins
       WHERE article_id = ?1 AND view <> 'all' AND NOT (view = 'none' AND ?2 IS NULL)
         AND view NOT IN (SELECT id FROM up WHERE id IS NOT NULL)";
/// `?1`: last id of the previous page (empty for the first one), `?2`: rows.
const PAGE_SIZES_SQL: &str = "SELECT id, octet_length(title) + octet_length(body)
       FROM resource_articles WHERE id > ?1 ORDER BY id LIMIT ?2";
/// `?1` excluded, `?2` included.
const PAGE_DOCS_SQL: &str = "SELECT id, title, category_id, body
       FROM resource_articles WHERE id > ?1 AND id <= ?2 ORDER BY id";
const PAGE_TAGS_SQL: &str = "SELECT article_id, tag FROM resource_article_tags
       WHERE article_id > ?1 AND article_id <= ?2 ORDER BY article_id, tag_key";

type SummaryRow = (String, String, Option<String>, String, String);

/// `(view, pinned at)`.
type PinRow = (String, String);

fn to_pin((view, pinned_at): PinRow) -> ResourcePinDto {
    ResourcePinDto { view, pinned_at }
}

fn to_summary(
    row: SummaryRow,
    tags: Vec<String>,
    pins: Vec<ResourcePinDto>,
) -> ResourceArticleSummaryDto {
    ResourceArticleSummaryDto {
        id: row.0,
        title: row.1,
        category_id: row.2,
        tags,
        pins,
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
        .fetch_all(&mut *conn)
        .await?;
    let pins = sqlx::query_as::<_, PinRow>(SELECT_PINS_SQL)
        .bind(id)
        .fetch_all(conn)
        .await?
        .into_iter()
        .map(to_pin)
        .collect();
    Ok(to_summary(row, tags, pins))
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
        // One snapshot for the articles, their tags and their pins.
        let mut tx = conn.begin().await?;
        let rows = sqlx::query_as::<_, SummaryRow>(LIST_SQL)
            .fetch_all(&mut *tx)
            .await?;
        let mut tags = group_tags(
            sqlx::query_as::<_, (String, String)>(LIST_TAGS_SQL)
                .fetch_all(&mut *tx)
                .await?,
        );
        let mut pins: HashMap<String, Vec<ResourcePinDto>> = HashMap::new();
        for (article_id, view, pinned_at) in
            sqlx::query_as::<_, (String, String, String)>(LIST_PINS_SQL)
                .fetch_all(&mut *tx)
                .await?
        {
            pins.entry(article_id)
                .or_default()
                .push(to_pin((view, pinned_at)));
        }
        tx.commit().await?;
        Ok(rows
            .into_iter()
            .map(|row| {
                let own = tags.remove(&row.0).unwrap_or_default();
                let pinned = pins.remove(&row.0).unwrap_or_default();
                to_summary(row, own, pinned)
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

/// Full replacement, tags included. A change of category drops the pins of the views that no
/// longer contain the article (P-D5). Returns the summary only: no echo of the body.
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
        let previous = sqlx::query_scalar::<_, Option<String>>(SELECT_CATEGORY_SQL)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(DataError::NotFound)?;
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
        // Only on a change: the autosave calls this often.
        if previous != input.category_id {
            sqlx::query(DROP_PINS_SQL)
                .bind(id)
                .bind(input.category_id.as_deref())
                .execute(&mut *tx)
                .await?;
        }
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

/// `all`, `none` or the shape of an id; the category of the view, if it is one.
fn view_category(view: &str) -> Result<Option<&str>, DataError> {
    match view {
        "all" | "none" => Ok(None),
        id if is_uuid_shape(id) => Ok(Some(id)),
        _ => Err(DataError::invalid("view")),
    }
}

/// Pins or unpins an article in a view. Idempotent, `updated_at` of the article untouched.
/// Only pinning requires the view to contain the article (an absent category contains nothing):
/// a pin left behind by a moved category can still be removed.
pub(crate) async fn set_pinned(
    ctx: &DataCtx,
    id: &str,
    view: &str,
    pinned: bool,
) -> Result<ResourceArticleSummaryDto, DataError> {
    ctx.ensure_writable()?;
    let category = view_category(view)?;
    let now = ctx.now();
    with_conn!(ctx, conn => {
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        let own = sqlx::query_scalar::<_, Option<String>>(SELECT_CATEGORY_SQL)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(DataError::NotFound)?;
        if pinned {
            let contains = match category {
                None => view == "all" || own.is_none(),
                Some(category) => {
                    sqlx::query_scalar::<_, i64>(CONTAINS_SQL)
                        .bind(own.as_deref())
                        .bind(category)
                        .fetch_one(&mut *tx)
                        .await?
                        > 0
                }
            };
            if !contains {
                return Err(DataError::invalid("view"));
            }
            let added = sqlx::query(INSERT_PIN_SQL)
                .bind(id)
                .bind(view)
                .bind(category)
                .bind(&now)
                .execute(&mut *tx)
                .await?
                .rows_affected();
            if added > 0 {
                let count = sqlx::query_scalar::<_, i64>(COUNT_VIEW_PINS_SQL)
                    .bind(view)
                    .fetch_one(&mut *tx)
                    .await?;
                if count > MAX_PINS_PER_VIEW {
                    tx.rollback().await?;
                    return Err(DataError::LimitReached);
                }
            }
        } else {
            sqlx::query(DELETE_PIN_SQL)
                .bind(id)
                .bind(view)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        fetch_summary(&mut conn, id).await
    })
}

/// `true` if an article was removed. Its images become orphans (the sweep deletes the files
/// later), its tags and pins go with it.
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
pub async fn resource_article_pin(
    backup: State<'_, BackupState>,
    id: String,
    view: String,
    pinned: bool,
) -> Result<ResourceArticleSummaryDto, DataError> {
    set_pinned(&DataCtx::from_backup(&backup), &id, &view, pinned).await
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
