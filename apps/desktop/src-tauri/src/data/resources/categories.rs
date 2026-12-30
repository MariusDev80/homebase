//! Category tree of the resources: commands `resource_category_*` (spec resources §2.5). The
//! depth and the absence of cycles are guaranteed here, not by the schema.

use super::{
    ResourceCategoryDto, ResourceCategoryInputDto, ResourceCategoryNewDto, MAX_CATEGORIES,
    MAX_CATEGORY_DEPTH, MAX_CATEGORY_NAME_CHARS,
};
use crate::backup::BackupState;
use crate::data::error::DataError;
use crate::data::{validate, DataCtx};
use sqlx::{Connection, SqliteConnection};
use std::collections::HashSet;
use tauri::State;

#[cfg(test)]
#[path = "categories_tests.rs"]
mod tests;

/// Text columns are read as bytes and decoded one row at a time: a forged row with invalid UTF-8
/// must not fail the whole list.
macro_rules! category_columns {
    () => {
        "CAST(id AS BLOB), CAST(parent_id AS BLOB), CAST(name AS BLOB), \
         CAST(created_at AS BLOB), CAST(updated_at AS BLOB)"
    };
}
const SELECT_ALL_SQL: &str = concat!(
    "SELECT ",
    category_columns!(),
    " FROM resource_categories ORDER BY name_key, id"
);
const SELECT_ONE_SQL: &str = concat!(
    "SELECT ",
    category_columns!(),
    " FROM resource_categories WHERE id = ?1"
);
const SELECT_NODES_SQL: &str = "SELECT id, parent_id FROM resource_categories";
const INSERT_SQL: &str = "INSERT INTO resource_categories
       (id, parent_id, name, name_key, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?5)";
const UPDATE_SQL: &str = "UPDATE resource_categories
       SET parent_id = ?2, name = ?3, name_key = ?4, updated_at = ?5
       WHERE id = ?1";
const SELECT_PARENT_SQL: &str = "SELECT parent_id FROM resource_categories WHERE id = ?1";
const HAS_CHILD_SQL: &str =
    "SELECT EXISTS (SELECT 1 FROM resource_categories WHERE parent_id = ?1)";
/// The articles go up one level; their `updated_at` does not move.
const MOVE_ARTICLES_SQL: &str =
    "UPDATE resource_articles SET category_id = ?2 WHERE category_id = ?1";
const DELETE_SQL: &str = "DELETE FROM resource_categories WHERE id = ?1";

type Row = (Vec<u8>, Option<Vec<u8>>, Vec<u8>, Vec<u8>, Vec<u8>);

/// `None` if a text column is not valid UTF-8.
fn to_dto(row: Row) -> Option<ResourceCategoryDto> {
    let text = |bytes: Vec<u8>| String::from_utf8(bytes).ok();
    let parent_id = match row.1 {
        None => None,
        Some(bytes) => Some(text(bytes)?),
    };
    Some(ResourceCategoryDto {
        id: text(row.0)?,
        parent_id,
        name: text(row.2)?,
        created_at: text(row.3)?,
        updated_at: text(row.4)?,
    })
}

async fn must_fetch(
    conn: &mut SqliteConnection,
    id: &str,
) -> Result<ResourceCategoryDto, DataError> {
    let row = sqlx::query_as::<_, Row>(SELECT_ONE_SQL)
        .bind(id)
        .fetch_optional(conn)
        .await?
        .ok_or(DataError::NotFound)?;
    to_dto(row).ok_or(DataError::CorruptData)
}

async fn fetch_nodes(
    conn: &mut SqliteConnection,
) -> Result<Vec<(String, Option<String>)>, DataError> {
    Ok(sqlx::query_as(SELECT_NODES_SQL).fetch_all(conn).await?)
}

/// `None` = placement of `id` under `parent` accepted (`id` may not exist yet). Bounded by the
/// number of nodes: a stored cycle does not loop.
pub(crate) fn placement_error(
    nodes: &[(String, Option<String>)],
    id: &str,
    parent: Option<&str>,
) -> Option<&'static str> {
    const REFUSED: Option<&str> = Some("parentId");

    // Climb from the parent to the root: its depth (a root is at depth 1).
    let mut depth = 0;
    let mut seen = HashSet::new();
    let mut current = parent;
    while let Some(ancestor) = current {
        if ancestor == id || !seen.insert(ancestor) {
            return REFUSED;
        }
        let Some((_, next)) = nodes.iter().find(|(node, _)| node == ancestor) else {
            return REFUSED;
        };
        depth += 1;
        current = next.as_deref();
    }

    // Height of the subtree of `id`, level by level; each node is visited once.
    let mut height = 1;
    let mut visited = HashSet::from([id]);
    let mut level = HashSet::from([id]);
    loop {
        level = nodes
            .iter()
            .filter(|(_, up)| up.as_deref().is_some_and(|up| level.contains(up)))
            .map(|(node, _)| node.as_str())
            .filter(|node| visited.insert(node))
            .collect();
        if level.is_empty() {
            break;
        }
        height += 1;
    }

    if depth + height > MAX_CATEGORY_DEPTH {
        REFUSED
    } else {
        None
    }
}

fn check_placement(
    nodes: &[(String, Option<String>)],
    id: &str,
    parent: Option<&str>,
) -> Result<(), DataError> {
    match placement_error(nodes, id, parent) {
        None => Ok(()),
        Some(field) => Err(DataError::invalid(field)),
    }
}

pub(crate) async fn list_categories(ctx: &DataCtx) -> Result<Vec<ResourceCategoryDto>, DataError> {
    with_conn!(ctx, conn => {
        let rows = sqlx::query_as::<_, Row>(SELECT_ALL_SQL)
            .fetch_all(&mut conn)
            .await?;
        let total = rows.len();
        let categories: Vec<_> = rows.into_iter().filter_map(to_dto).collect();
        if categories.len() < total {
            eprintln!(
                "resource categories: {} invalid row(s) skipped",
                total - categories.len()
            );
        }
        Ok(categories)
    })
}

/// An id already used is a `Conflict`, checked before the limit; a name already taken by a
/// sibling is a `Conflict` from the unique index.
pub(crate) async fn create_category(
    ctx: &DataCtx,
    input: &ResourceCategoryNewDto,
) -> Result<ResourceCategoryDto, DataError> {
    ctx.ensure_writable()?;
    validate::new_id(&input.id)?;
    let name = validate::plain_text(&input.name, MAX_CATEGORY_NAME_CHARS, "name")?;
    let parent = input.parent_id.as_deref();
    let now = ctx.now();
    with_conn!(ctx, conn => {
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        let nodes = fetch_nodes(&mut tx).await?;
        if nodes.iter().any(|(id, _)| *id == input.id) {
            return Err(DataError::Conflict);
        }
        if i64::try_from(nodes.len()).map_or(true, |count| count >= MAX_CATEGORIES) {
            return Err(DataError::LimitReached);
        }
        check_placement(&nodes, &input.id, parent)?;
        sqlx::query(INSERT_SQL)
            .bind(&input.id)
            .bind(parent)
            .bind(name)
            .bind(name.to_lowercase())
            .bind(&now)
            .execute(&mut *tx)
            .await?;
        let category = must_fetch(&mut tx, &input.id).await?;
        tx.commit().await?;
        Ok(category)
    })
}

/// Renames and moves a category.
pub(crate) async fn update_category(
    ctx: &DataCtx,
    id: &str,
    input: &ResourceCategoryInputDto,
) -> Result<ResourceCategoryDto, DataError> {
    ctx.ensure_writable()?;
    let name = validate::plain_text(&input.name, MAX_CATEGORY_NAME_CHARS, "name")?;
    let parent = input.parent_id.as_deref();
    let now = ctx.now();
    with_conn!(ctx, conn => {
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        let nodes = fetch_nodes(&mut tx).await?;
        if !nodes.iter().any(|(node, _)| node == id) {
            return Err(DataError::NotFound);
        }
        check_placement(&nodes, id, parent)?;
        sqlx::query(UPDATE_SQL)
            .bind(id)
            .bind(parent)
            .bind(name)
            .bind(name.to_lowercase())
            .bind(&now)
            .execute(&mut *tx)
            .await?;
        let category = must_fetch(&mut tx, id).await?;
        tx.commit().await?;
        Ok(category)
    })
}

/// `true` if a category was removed. Refused (`Conflict`) while it has subcategories; its
/// articles move to its parent. The pins of its view go by cascade, the other pins of the moved
/// articles stay. (Moving a category elsewhere, in `update_category`, leaves every pin as it is:
/// the front only reads the pins of the displayed view.)
pub(crate) async fn delete_category(ctx: &DataCtx, id: &str) -> Result<bool, DataError> {
    ctx.ensure_writable()?;
    with_conn!(ctx, conn => {
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        let found = sqlx::query_scalar::<_, Option<String>>(SELECT_PARENT_SQL)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
        let Some(parent) = found else {
            return Ok(false);
        };
        let has_child = sqlx::query_scalar::<_, bool>(HAS_CHILD_SQL)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        if has_child {
            return Err(DataError::Conflict);
        }
        sqlx::query(MOVE_ARTICLES_SQL)
            .bind(id)
            .bind(parent)
            .execute(&mut *tx)
            .await?;
        sqlx::query(DELETE_SQL).bind(id).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(true)
    })
}

#[tauri::command]
pub async fn resource_category_list(
    backup: State<'_, BackupState>,
) -> Result<Vec<ResourceCategoryDto>, DataError> {
    list_categories(&DataCtx::from_backup(&backup)).await
}

#[tauri::command]
pub async fn resource_category_create(
    backup: State<'_, BackupState>,
    input: ResourceCategoryNewDto,
) -> Result<ResourceCategoryDto, DataError> {
    create_category(&DataCtx::from_backup(&backup), &input).await
}

#[tauri::command]
pub async fn resource_category_update(
    backup: State<'_, BackupState>,
    id: String,
    input: ResourceCategoryInputDto,
) -> Result<ResourceCategoryDto, DataError> {
    update_category(&DataCtx::from_backup(&backup), &id, &input).await
}

#[tauri::command]
pub async fn resource_category_delete(
    backup: State<'_, BackupState>,
    id: String,
) -> Result<bool, DataError> {
    delete_category(&DataCtx::from_backup(&backup), &id).await
}
