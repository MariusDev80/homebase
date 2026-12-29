//! Feed history, filters and their SQL (spec http-client §9.7, §12). The merge writes only if the
//! target still exists with the URL that was requested (L19, L44); every row read is revalidated.

use super::filter::{self, FeedFilter};
use super::parse::{EXCERPT_MAX, MAX_FUTURE, MIN_PUBLISHED, TITLE_MAX};
use super::text::clean_text;
use super::FeedItem;
use crate::data::error::DataError;
use crate::data::with_conn;
use crate::data::DataCtx;
use crate::net::targets::store::fetch_one;
use crate::net::targets::TargetKind;
use crate::net::url_policy::{check_link_url, parse_target_url};
use crate::time::formats::parse_instant;
use jiff::Timestamp;
use serde::Serialize;
use sqlx::{Connection, SqliteConnection};

/// Articles kept per source (§9.7).
pub const HISTORY_MAX: i64 = 200;
/// Articles returned by a read.
pub const READ_MAX: usize = 50;
const AUTHOR_MAX: usize = 100;
const URL_MAX: usize = 2048;

/// One stored article as sent to the front (§11.3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredItem {
    pub id: String,
    pub title: Option<String>,
    pub url: Option<String>,
    pub published_at: Option<String>,
    pub first_seen_at: String,
    pub excerpt: Option<String>,
    pub author: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum MergeOutcome {
    Merged,
    /// The target was deleted or now has another URL: nothing was written.
    TargetChanged,
}

type FilterRow = (String, String);

/// `None` when there is no filter or when the stored one is invalid (ignored, kind only).
async fn load_filter_on(
    conn: &mut SqliteConnection,
    target_id: &str,
) -> Result<Option<FeedFilter>, DataError> {
    let row: Option<FilterRow> =
        sqlx::query_as("SELECT authors, title_contains FROM feed_filters WHERE target_id = ?1")
            .bind(target_id)
            .fetch_optional(conn)
            .await?;
    let Some((authors, title_contains)) = row else {
        return Ok(None);
    };
    let parsed = serde_json::from_str::<Vec<String>>(&authors)
        .ok()
        .zip(serde_json::from_str::<Vec<String>>(&title_contains).ok())
        .and_then(|(authors, title_contains)| {
            filter::validate(&FeedFilter {
                authors,
                title_contains,
            })
            .ok()
        });
    match parsed {
        Some(filter) => Ok(filter),
        None => {
            eprintln!("feed: ignoring an invalid stored filter");
            Ok(None)
        }
    }
}

/// `false` when the target is absent or not a feed (nothing written). `None` removes the filter.
pub(crate) async fn save_filter(
    ctx: &DataCtx,
    target_id: &str,
    filter: Option<&FeedFilter>,
) -> Result<bool, DataError> {
    ctx.ensure_writable()?;
    let now = ctx.now();
    with_conn!(ctx, conn => {
        let mut tx = Connection::begin_with(&mut conn, "BEGIN IMMEDIATE").await?;
        let is_feed = fetch_one(&mut tx, target_id)
            .await?
            .is_some_and(|t| t.kind == TargetKind::Feed);
        if !is_feed {
            return Ok(false);
        }
        match filter {
            None => {
                sqlx::query("DELETE FROM feed_filters WHERE target_id = ?1")
                    .bind(target_id)
                    .execute(&mut *tx)
                    .await?;
            }
            Some(filter) => {
                let authors = serde_json::to_string(&filter.authors).map_err(|_| DataError::Database)?;
                let titles =
                    serde_json::to_string(&filter.title_contains).map_err(|_| DataError::Database)?;
                sqlx::query(
                    "INSERT INTO feed_filters (target_id, authors, title_contains, updated_at)
                     VALUES (?1, ?2, ?3, ?4)
                     ON CONFLICT (target_id) DO UPDATE SET
                       authors = excluded.authors,
                       title_contains = excluded.title_contains,
                       updated_at = excluded.updated_at",
                )
                .bind(target_id)
                .bind(authors)
                .bind(titles)
                .bind(&now)
                .execute(&mut *tx)
                .await?;
            }
        }
        tx.commit().await?;
        Ok(true)
    })
}

/// §9.7: one `BEGIN IMMEDIATE`; checks that the target still exists with `requested_url`; inserts
/// or updates the articles kept by the current filter; prunes to 200. `first_seen_at` is kept.
pub(crate) async fn merge(
    ctx: &DataCtx,
    target_id: &str,
    requested_url: &str,
    items: &[FeedItem],
) -> Result<MergeOutcome, DataError> {
    ctx.ensure_writable()?;
    let now = ctx.now();
    with_conn!(ctx, conn => {
        let mut tx = Connection::begin_with(&mut conn, "BEGIN IMMEDIATE").await?;
        let same = fetch_one(&mut tx, target_id).await?.is_some_and(|target| {
            target.kind == TargetKind::Feed && target.url.as_deref() == Some(requested_url)
        });
        if !same {
            return Ok(MergeOutcome::TargetChanged);
        }
        let filter = load_filter_on(&mut tx, target_id).await?;
        for item in items {
            if filter.as_ref().is_some_and(|f| !filter::matches(f, item)) {
                continue;
            }
            sqlx::query(
                "INSERT INTO feed_items
                   (target_id, item_id, title, url, published_at, excerpt, author,
                    first_seen_at, last_seen_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
                 ON CONFLICT (target_id, item_id) DO UPDATE SET
                   title = excluded.title,
                   url = excluded.url,
                   published_at = excluded.published_at,
                   excerpt = excluded.excerpt,
                   author = excluded.author,
                   last_seen_at = excluded.last_seen_at",
            )
            .bind(target_id)
            .bind(&item.id)
            .bind(&item.title)
            .bind(&item.url)
            .bind(&item.published_at)
            .bind(&item.excerpt)
            .bind(&item.author)
            .bind(&now)
            .execute(&mut *tx)
            .await?;
        }
        sqlx::query(
            "DELETE FROM feed_items WHERE target_id = ?1 AND item_id IN (
               SELECT item_id FROM feed_items WHERE target_id = ?1
               ORDER BY COALESCE(published_at, first_seen_at) DESC, first_seen_at DESC, item_id
               LIMIT -1 OFFSET ?2)",
        )
        .bind(target_id)
        .bind(HISTORY_MAX)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(MergeOutcome::Merged)
    })
}

type ItemRow = (
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    String,
);

fn text_ok(value: &Option<String>, max: usize) -> bool {
    value
        .as_deref()
        .is_none_or(|text| clean_text(text, max).as_deref() == Some(text))
}

/// The bounds of §9.3 again (a database can have been restored from another source).
fn revalidate(row: ItemRow, now: Timestamp) -> Option<StoredItem> {
    let (id, title, url, published_at, excerpt, author, first_seen_at) = row;
    let id_ok = id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    let url_ok = url.as_deref().is_none_or(|text| {
        text.chars().count() <= URL_MAX
            && parse_target_url(text).is_ok_and(|parsed| check_link_url(&parsed).is_ok())
    });
    // Same window as at parse time (§9.3); a row outside it is ignored, like any invalid row.
    let min: Option<Timestamp> = MIN_PUBLISHED.parse().ok();
    let max = now.checked_add(MAX_FUTURE).unwrap_or(Timestamp::MAX);
    let instants_ok = published_at.as_deref().is_none_or(|t| {
        parse_instant(t).is_ok_and(|at| min.is_some_and(|min| at >= min) && at <= max)
    }) && parse_instant(&first_seen_at).is_ok();
    let valid = id_ok
        && url_ok
        && instants_ok
        && text_ok(&title, TITLE_MAX)
        && text_ok(&excerpt, EXCERPT_MAX)
        && text_ok(&author, AUTHOR_MAX);
    if !valid {
        eprintln!("feed: ignoring an invalid stored article");
        return None;
    }
    Some(StoredItem {
        id,
        title,
        url,
        published_at,
        first_seen_at,
        excerpt,
        author,
    })
}

/// The current filter and up to 50 articles that pass it, most recent first (§9.7).
pub(crate) async fn read(
    ctx: &DataCtx,
    target_id: &str,
) -> Result<(Option<FeedFilter>, Vec<StoredItem>), DataError> {
    let now = ctx.clock.now();
    with_conn!(ctx, conn => {
        let filter = load_filter_on(&mut conn, target_id).await?;
        let rows = sqlx::query_as::<_, ItemRow>(
            "SELECT item_id, title, url, published_at, excerpt, author, first_seen_at
             FROM feed_items WHERE target_id = ?1
             ORDER BY COALESCE(published_at, first_seen_at) DESC, first_seen_at DESC, item_id
             LIMIT ?2",
        )
        .bind(target_id)
        .bind(HISTORY_MAX)
        .fetch_all(&mut conn)
        .await?;
        let items = rows
            .into_iter()
            .filter_map(|row| revalidate(row, now))
            .filter(|stored| {
                filter.as_ref().is_none_or(|f| {
                    filter::matches(
                        f,
                        &FeedItem {
                            id: stored.id.clone(),
                            title: stored.title.clone(),
                            url: stored.url.clone(),
                            published_at: stored.published_at.clone(),
                            excerpt: stored.excerpt.clone(),
                            author: stored.author.clone(),
                        },
                    )
                })
            })
            .take(READ_MAX)
            .collect();
        Ok((filter, items))
    })
}
