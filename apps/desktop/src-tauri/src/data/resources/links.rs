//! Remembered choices on external links: commands `resource_link_*` (spec resources §2.5). The
//! addresses are stored data: this module never opens nor fetches them, and never logs them.

use super::{
    LinkChoice, ResourceLinkChoiceDto, ResourceLinkChoiceInputDto, MAX_LINK_CHOICES,
    MAX_LINK_URL_BYTES,
};
use crate::backup::BackupState;
use crate::data::error::DataError;
use crate::data::{validate, DataCtx};
use reqwest::Url;
use sqlx::{Connection, SqliteConnection};
use tauri::State;

#[cfg(test)]
#[path = "links_tests.rs"]
mod tests;

/// Text columns are read as bytes and decoded one row at a time.
macro_rules! link_columns {
    () => {
        "CAST(id AS BLOB), CAST(url AS BLOB), CAST(choice AS BLOB), \
         CAST(created_at AS BLOB), CAST(updated_at AS BLOB)"
    };
}
const SELECT_ALL_SQL: &str = concat!(
    "SELECT ",
    link_columns!(),
    " FROM resource_link_choices ORDER BY url"
);
const SELECT_BY_URL_SQL: &str = concat!(
    "SELECT ",
    link_columns!(),
    " FROM resource_link_choices WHERE url = ?1"
);
const EXISTS_SQL: &str = "SELECT EXISTS (SELECT 1 FROM resource_link_choices WHERE url = ?1)";
const COUNT_SQL: &str = "SELECT count(*) FROM resource_link_choices";
const INSERT_SQL: &str = "INSERT INTO resource_link_choices
       (id, url, choice, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)";
/// The identifier and `created_at` of a known address are kept.
const UPDATE_SQL: &str = "UPDATE resource_link_choices
       SET choice = ?2, updated_at = ?3 WHERE url = ?1";
const DELETE_SQL: &str = "DELETE FROM resource_link_choices WHERE id = ?1";

type Row = (Vec<u8>, Vec<u8>, Vec<u8>, Vec<u8>, Vec<u8>);

fn choice_text(choice: LinkChoice) -> &'static str {
    match choice {
        LinkChoice::Trusted => "trusted",
        LinkChoice::Blocked => "blocked",
    }
}

/// `None` if a column cannot be decoded.
fn to_dto(row: Row) -> Option<ResourceLinkChoiceDto> {
    let text = |bytes: Vec<u8>| String::from_utf8(bytes).ok();
    let choice = match row.2.as_slice() {
        b"trusted" => LinkChoice::Trusted,
        b"blocked" => LinkChoice::Blocked,
        _ => return None,
    };
    Some(ResourceLinkChoiceDto {
        id: text(row.0)?,
        url: text(row.1)?,
        choice,
        created_at: text(row.3)?,
        updated_at: text(row.4)?,
    })
}

async fn must_fetch(
    conn: &mut SqliteConnection,
    url: &str,
) -> Result<ResourceLinkChoiceDto, DataError> {
    let row = sqlx::query_as::<_, Row>(SELECT_BY_URL_SQL)
        .bind(url)
        .fetch_optional(conn)
        .await?
        .ok_or(DataError::NotFound)?;
    to_dto(row).ok_or(DataError::CorruptData)
}

/// Accepts only an address already normalised: http(s), a host, no credentials, printable ASCII,
/// 2 048 bytes at most, and unchanged by the URL parser.
pub(crate) fn link_url(raw: &str) -> Result<(), DataError> {
    let refused = || DataError::invalid("url");
    if raw.len() > MAX_LINK_URL_BYTES || !raw.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(refused());
    }
    let url = Url::parse(raw).map_err(|_| refused())?;
    let accepted = matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some_and(|host| !host.is_empty())
        && url.username().is_empty()
        && url.password().is_none()
        && url.as_str() == raw;
    if accepted {
        Ok(())
    } else {
        Err(refused())
    }
}

pub(crate) async fn list_links(ctx: &DataCtx) -> Result<Vec<ResourceLinkChoiceDto>, DataError> {
    with_conn!(ctx, conn => {
        let rows = sqlx::query_as::<_, Row>(SELECT_ALL_SQL)
            .fetch_all(&mut conn)
            .await?;
        let total = rows.len();
        let choices: Vec<_> = rows.into_iter().filter_map(to_dto).collect();
        if choices.len() < total {
            eprintln!(
                "resource links: {} invalid row(s) skipped",
                total - choices.len()
            );
        }
        Ok(choices)
    })
}

/// A known address changes its choice (even at the limit); a new one is inserted with the
/// received id.
pub(crate) async fn set_link(
    ctx: &DataCtx,
    input: &ResourceLinkChoiceInputDto,
) -> Result<ResourceLinkChoiceDto, DataError> {
    ctx.ensure_writable()?;
    validate::new_id(&input.id)?;
    link_url(&input.url)?;
    let choice = choice_text(input.choice);
    let now = ctx.now();
    with_conn!(ctx, conn => {
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        let known = sqlx::query_scalar::<_, bool>(EXISTS_SQL)
            .bind(&input.url)
            .fetch_one(&mut *tx)
            .await?;
        if known {
            sqlx::query(UPDATE_SQL)
                .bind(&input.url)
                .bind(choice)
                .bind(&now)
                .execute(&mut *tx)
                .await?;
        } else {
            let count = sqlx::query_scalar::<_, i64>(COUNT_SQL)
                .fetch_one(&mut *tx)
                .await?;
            if count >= MAX_LINK_CHOICES {
                return Err(DataError::LimitReached);
            }
            sqlx::query(INSERT_SQL)
                .bind(&input.id)
                .bind(&input.url)
                .bind(choice)
                .bind(&now)
                .execute(&mut *tx)
                .await?;
        }
        let saved = must_fetch(&mut tx, &input.url).await?;
        tx.commit().await?;
        Ok(saved)
    })
}

/// `true` if a choice was removed.
pub(crate) async fn delete_link(ctx: &DataCtx, id: &str) -> Result<bool, DataError> {
    ctx.ensure_writable()?;
    with_conn!(ctx, conn => {
        let result = sqlx::query(DELETE_SQL).bind(id).execute(&mut conn).await?;
        Ok(result.rows_affected() > 0)
    })
}

#[tauri::command]
pub async fn resource_link_list(
    backup: State<'_, BackupState>,
) -> Result<Vec<ResourceLinkChoiceDto>, DataError> {
    list_links(&DataCtx::from_backup(&backup)).await
}

#[tauri::command]
pub async fn resource_link_set(
    backup: State<'_, BackupState>,
    input: ResourceLinkChoiceInputDto,
) -> Result<ResourceLinkChoiceDto, DataError> {
    set_link(&DataCtx::from_backup(&backup), &input).await
}

#[tauri::command]
pub async fn resource_link_delete(
    backup: State<'_, BackupState>,
    id: String,
) -> Result<bool, DataError> {
    delete_link(&DataCtx::from_backup(&backup), &id).await
}
