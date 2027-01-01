//! Trash commands (spec trash 5). With the import, the only code allowed to see the trash: the
//! tables are read and written directly here (see the guard of `tests/guard_tests.rs`).
//!
//! `trash_purge` lives in `backup/` (it takes the backup lock and makes an archive); its SQL is
//! here ([`check_erasable`], [`erase_groups`]), shared with the automatic erasure at startup.

use super::dashboards::{self, DashboardDto, DashboardNewDto};
use super::error::DataError;
use super::widgets::{self, GridDto, LayoutItemDto, WidgetDto};
use super::{validate, DataCtx, MAX_BATCH, MAX_DASHBOARDS, MAX_WIDGETS, MAX_WIDGETS_PER_DASHBOARD};
use crate::backup::names::is_uuid_shape;
use crate::backup::paths::DataRoot;
use crate::backup::restore::RestoreInfo;
use crate::backup::status::{read_last_restore, RestoreOutcome};
use crate::backup::BackupState;
use crate::time::formats::{format_instant, parse_instant};
use jiff::{SignedDuration, Timestamp};
use serde::{Deserialize, Serialize};
use sqlx::{Connection, SqliteConnection};
use std::collections::{HashMap, HashSet};
use tauri::{AppHandle, Manager, Runtime, State};

/// Time spent in the trash before the automatic erasure: 30 days of 24 h.
pub const TRASH_RETENTION: SignedDuration = SignedDuration::from_hours(30 * 24);
/// Characters of a note label taken from its body.
const LABEL_CHARS: usize = 80;

const INSERT_GROUP_SQL: &str = "INSERT INTO trash_groups
         (id, origin, deleted_at, purge_after, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?3, ?3)";
const GROUP_EXISTS_SQL: &str = "SELECT EXISTS (SELECT 1 FROM trash_groups WHERE id = ?1)";
const DELETE_GROUP_SQL: &str = "DELETE FROM trash_groups WHERE id = ?1";

const WIDGET_IS_LIVE_SQL: &str = "SELECT EXISTS (SELECT 1 FROM live_widgets WHERE id = ?1)";
const DASHBOARD_IS_LIVE_SQL: &str = "SELECT EXISTS (SELECT 1 FROM live_dashboards WHERE id = ?1)";
const OTHER_LIVE_DASHBOARD_SQL: &str =
    "SELECT EXISTS (SELECT 1 FROM live_dashboards WHERE id <> ?1)";
/// `updated_at` does not change (T-D2).
const MARK_WIDGET_SQL: &str = "UPDATE widget_instances SET trash_group_id = ?2, trash_detached = 0
       WHERE id = ?1 AND EXISTS (SELECT 1 FROM live_widgets WHERE id = ?1)";
const MARK_DASHBOARD_SQL: &str = "UPDATE dashboards SET trash_group_id = ?2
       WHERE id = ?1 AND EXISTS (SELECT 1 FROM live_dashboards WHERE id = ?1)";

const LIST_GROUPS_SQL: &str = "SELECT id, origin, deleted_at, purge_after FROM trash_groups
       ORDER BY deleted_at DESC, id";
const LIST_DASHBOARDS_SQL: &str = "SELECT d.trash_group_id, d.id, d.name, d.icon,
         (SELECT COUNT(*) FROM widget_instances AS w
            WHERE w.dashboard_id = d.id AND w.trash_group_id IS NULL)
       FROM dashboards AS d WHERE d.trash_group_id IS NOT NULL
       ORDER BY d.sort_order, d.created_at, d.id";
/// Only a bounded start of a note body is read.
const LIST_WIDGETS_SQL: &str = "SELECT w.trash_group_id, w.id, w.widget_type,
         w.grid_x, w.grid_y, w.grid_w, w.grid_h, w.trash_detached,
         d.id, d.name, d.trash_group_id IS NULL,
         n.title, substr(n.body, 1, 512),
         CASE WHEN l.id IS NULL THEN NULL
              ELSE (SELECT COUNT(*) FROM todos AS t WHERE t.list_id = l.id) END
       FROM widget_instances AS w
       JOIN dashboards AS d ON d.id = w.dashboard_id
       LEFT JOIN notes AS n ON n.widget_instance_id = w.id
       LEFT JOIN todo_lists AS l ON l.widget_instance_id = w.id
       WHERE w.trash_group_id IS NOT NULL
       ORDER BY d.sort_order, d.created_at, d.id, w.grid_y, w.grid_x, w.created_at, w.id";

const GROUP_WIDGETS_SQL: &str = "SELECT id, dashboard_id, trash_detached FROM widget_instances
       WHERE trash_group_id = ?1 ORDER BY dashboard_id, grid_y, grid_x, created_at, id";
const GROUP_DASHBOARDS_SQL: &str = "SELECT id FROM dashboards WHERE trash_group_id = ?1
       ORDER BY sort_order, created_at, id";
const UNMARK_DASHBOARDS_SQL: &str =
    "UPDATE dashboards SET trash_group_id = NULL WHERE trash_group_id = ?1";
const UNMARK_WIDGETS_SQL: &str = "UPDATE widget_instances
       SET trash_group_id = NULL, trash_detached = 0 WHERE trash_group_id = ?1";
const PLACE_WIDGET_SQL: &str = "UPDATE widget_instances
       SET dashboard_id = ?2, grid_x = ?3, grid_y = ?4, grid_w = ?5, grid_h = ?6, updated_at = ?7
       WHERE id = ?1";
const LIVE_DASHBOARD_IDS_SQL: &str = "SELECT id FROM live_dashboards";
const COUNT_LIVE_WIDGETS_IN_SQL: &str =
    "SELECT COUNT(*) FROM live_widgets WHERE id IN (SELECT value FROM json_each(?1))";
const COUNT_LIVE_DASHBOARDS_IN_SQL: &str =
    "SELECT COUNT(*) FROM live_dashboards WHERE id IN (SELECT value FROM json_each(?1))";
const COUNT_LIVE_DASHBOARDS_SQL: &str = "SELECT COUNT(*) FROM live_dashboards";
const COUNT_LIVE_WIDGETS_SQL: &str = "SELECT COUNT(*) FROM live_widgets";
const OVERFULL_DASHBOARD_SQL: &str = "SELECT EXISTS (SELECT 1 FROM live_widgets
       WHERE dashboard_id IN (SELECT value FROM json_each(?1))
       GROUP BY dashboard_id HAVING COUNT(*) > ?2)";

/// The groups among the JSON array `?1`.
const KNOWN_GROUPS_SQL: &str =
    "SELECT COUNT(*) FROM trash_groups WHERE id IN (SELECT value FROM json_each(?1))";
const DUE_GROUPS_SQL: &str =
    "SELECT json_group_array(id) FROM trash_groups WHERE purge_after <= ?1";
/// Widgets trashed on their own (group outside `?1`) on a dashboard that `?1` erases.
const COUNT_STRANDED_SQL: &str = "SELECT COUNT(*) FROM widget_instances
       WHERE trash_group_id NOT IN (SELECT value FROM json_each(?1))
         AND dashboard_id IN (SELECT id FROM dashboards
               WHERE trash_group_id IN (SELECT value FROM json_each(?1)))";
const RESCUE_STRANDED_SQL: &str = "UPDATE widget_instances
       SET dashboard_id = ?2, trash_detached = 1
       WHERE trash_group_id NOT IN (SELECT value FROM json_each(?1))
         AND dashboard_id IN (SELECT id FROM dashboards
               WHERE trash_group_id IN (SELECT value FROM json_each(?1)))";
const FIRST_LIVE_DASHBOARD_SQL: &str =
    "SELECT id FROM live_dashboards ORDER BY sort_order, created_at, id LIMIT 1";
const ERASE_GROUPS_SQL: &str =
    "DELETE FROM trash_groups WHERE id IN (SELECT value FROM json_each(?1))";

const POSTPONE_SQL: &str = "UPDATE trash_groups SET purge_after = ?1, updated_at = ?2
       WHERE purge_after < ?1";

/// What made a group (a closed list: the `CHECK` of V15 only checks the shape).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TrashOrigin {
    Widget,
    Dashboard,
    Import,
}

impl TrashOrigin {
    const ALL: [Self; 3] = [Self::Widget, Self::Dashboard, Self::Import];

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Widget => "widget",
            Self::Dashboard => "dashboard",
            Self::Import => "import",
        }
    }

    fn from_stored(value: &str) -> Result<Self, DataError> {
        Self::ALL
            .into_iter()
            .find(|origin| origin.as_str() == value)
            .ok_or(DataError::CorruptData)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashGroupDto {
    pub id: String,
    pub origin: TrashOrigin,
    pub deleted_at: String,
    pub purge_after: String,
    pub dashboards: Vec<TrashDashboardDto>,
    /// The widgets marked with this group (not those inside its dashboards).
    pub widgets: Vec<TrashWidgetDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashDashboardDto {
    pub id: String,
    pub name: String,
    pub icon: String,
    /// Widgets that come back with it.
    pub widget_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashHomeDto {
    pub dashboard_id: String,
    pub name: String,
    pub visible: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashWidgetDto {
    pub id: String,
    pub widget_type: String,
    pub grid: GridDto,
    /// `None` when the original dashboard was erased.
    pub home: Option<TrashHomeDto>,
    /// Plain text recognising a note.
    pub label: Option<String>,
    /// Tasks of its list, `None` without a list.
    pub todo_count: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TrashPlacementDto {
    pub widget_id: String,
    pub dashboard_id: String,
    pub grid: GridDto,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashRestoreResult {
    /// The dashboards of the group.
    pub dashboards: Vec<DashboardDto>,
    /// The widgets that were marked with the group.
    pub widgets: Vec<WidgetDto>,
    pub new_dashboard: Option<DashboardDto>,
}

/// Why groups could not be erased.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum EraseError {
    /// A widget has to move and no dashboard is visible: nothing is erased.
    NoVisibleDashboard,
    Data(DataError),
}

impl From<DataError> for EraseError {
    fn from(e: DataError) -> Self {
        Self::Data(e)
    }
}

impl From<sqlx::Error> for EraseError {
    fn from(e: sqlx::Error) -> Self {
        Self::Data(e.into())
    }
}

/// Which groups to erase.
#[derive(Debug, Clone, Copy)]
pub(crate) enum Selection<'a> {
    Ids(&'a [String]),
    /// `purge_after` at or before this instant.
    Due(&'a str),
}

fn id_array(ids: &[impl AsRef<str>]) -> Result<String, DataError> {
    let ids: Vec<&str> = ids.iter().map(AsRef::as_ref).collect();
    serde_json::to_string(&ids).map_err(|_| DataError::Database)
}

fn shaped(id: &str, field: &str) -> Result<(), DataError> {
    if is_uuid_shape(id) {
        Ok(())
    } else {
        Err(DataError::invalid(field))
    }
}

pub(crate) fn after_retention(from: Timestamp) -> Result<String, DataError> {
    from.checked_add(TRASH_RETENTION)
        .map(format_instant)
        .map_err(|_| DataError::Database)
}

async fn scalar_i64(
    conn: &mut SqliteConnection,
    sql: &'static str,
    bound: Option<&str>,
) -> Result<i64, DataError> {
    let mut query = sqlx::query_scalar::<_, i64>(sql);
    if let Some(value) = bound {
        query = query.bind(value);
    }
    Ok(query.fetch_one(conn).await?)
}

async fn flag(
    conn: &mut SqliteConnection,
    sql: &'static str,
    bound: &str,
) -> Result<bool, DataError> {
    Ok(sqlx::query_scalar::<_, bool>(sql)
        .bind(bound)
        .fetch_one(conn)
        .await?)
}

/// Creates the group of a trashing: a used id is a `Conflict`. The number of groups has no limit
/// (T-D7).
async fn insert_group(
    conn: &mut SqliteConnection,
    group_id: &str,
    origin: TrashOrigin,
    now: Timestamp,
) -> Result<(), DataError> {
    sqlx::query(INSERT_GROUP_SQL)
        .bind(group_id)
        .bind(origin.as_str())
        .bind(format_instant(now))
        .bind(after_retention(now)?)
        .execute(conn)
        .await?;
    Ok(())
}

pub(crate) async fn trash_one_widget(
    ctx: &DataCtx,
    group_id: &str,
    id: &str,
) -> Result<(), DataError> {
    ctx.ensure_writable()?;
    shaped(group_id, "groupId")?;
    validate::new_id(id)?;
    let now = ctx.clock.now();
    with_conn!(ctx, conn => {
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        if !flag(&mut tx, WIDGET_IS_LIVE_SQL, id).await? {
            return Err(DataError::NotFound);
        }
        insert_group(&mut tx, group_id, TrashOrigin::Widget, now).await?;
        sqlx::query(MARK_WIDGET_SQL)
            .bind(id)
            .bind(group_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    })
}

pub(crate) async fn trash_one_dashboard(
    ctx: &DataCtx,
    group_id: &str,
    id: &str,
) -> Result<(), DataError> {
    ctx.ensure_writable()?;
    shaped(group_id, "groupId")?;
    validate::new_id(id)?;
    let now = ctx.clock.now();
    with_conn!(ctx, conn => {
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        if !flag(&mut tx, DASHBOARD_IS_LIVE_SQL, id).await? {
            return Err(DataError::NotFound);
        }
        if !flag(&mut tx, OTHER_LIVE_DASHBOARD_SQL, id).await? {
            return Err(DataError::LastDashboard);
        }
        insert_group(&mut tx, group_id, TrashOrigin::Dashboard, now).await?;
        sqlx::query(MARK_DASHBOARD_SQL)
            .bind(id)
            .bind(group_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    })
}

/// Label of a note: its title, else the start of its body; one line, no control or invisible
/// format character ([`validate::is_hidden_char`]).
fn note_label(title: &str, body_start: &str) -> Option<String> {
    let clean = |text: &str| -> String {
        let spaced: String = text
            .chars()
            .filter(|c| c.is_whitespace() || !validate::is_hidden_char(*c))
            .collect();
        spaced.split_whitespace().collect::<Vec<_>>().join(" ")
    };
    let title = clean(title);
    if !title.is_empty() {
        return Some(title);
    }
    let body: String = clean(body_start).chars().take(LABEL_CHARS).collect();
    let body = body.trim_end();
    (!body.is_empty()).then(|| body.to_owned())
}

type DashboardRow = (String, String, String, String, i64);
type WidgetRow = (
    String,
    String,
    String,
    i64,
    i64,
    i64,
    i64,
    bool,
    String,
    String,
    bool,
    Option<String>,
    Option<String>,
    Option<i64>,
);

fn count_u32(n: i64) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

pub(crate) async fn list_trash(ctx: &DataCtx) -> Result<Vec<TrashGroupDto>, DataError> {
    with_conn!(ctx, conn => {
        // One read transaction: the three queries see the same state.
        let mut tx = conn.begin().await?;
        let groups = sqlx::query_as::<_, (String, String, String, String)>(LIST_GROUPS_SQL)
            .fetch_all(&mut *tx)
            .await?;
        let dashboard_rows = sqlx::query_as::<_, DashboardRow>(LIST_DASHBOARDS_SQL)
            .fetch_all(&mut *tx)
            .await?;
        let widget_rows = sqlx::query_as::<_, WidgetRow>(LIST_WIDGETS_SQL)
            .fetch_all(&mut *tx)
            .await?;
        tx.commit().await?;

        let mut dashboards: HashMap<String, Vec<TrashDashboardDto>> = HashMap::new();
        for (group, id, name, icon, widget_count) in dashboard_rows {
            dashboards.entry(group).or_default().push(TrashDashboardDto {
                id,
                name,
                icon,
                widget_count: count_u32(widget_count),
            });
        }
        let mut widgets: HashMap<String, Vec<TrashWidgetDto>> = HashMap::new();
        for row in widget_rows {
            let (group, id, widget_type, x, y, w, h, detached) =
                (row.0, row.1, row.2, row.3, row.4, row.5, row.6, row.7);
            let home = (!detached).then_some(TrashHomeDto {
                dashboard_id: row.8,
                name: row.9,
                visible: row.10,
            });
            let label = row
                .11
                .and_then(|title| note_label(&title, row.12.as_deref().unwrap_or("")));
            widgets.entry(group).or_default().push(TrashWidgetDto {
                id,
                widget_type,
                grid: GridDto { x, y, w, h },
                home,
                label,
                todo_count: row.13.map(count_u32),
            });
        }
        groups
            .into_iter()
            .map(|(id, origin, deleted_at, purge_after)| {
                Ok(TrashGroupDto {
                    origin: TrashOrigin::from_stored(&origin)?,
                    dashboards: dashboards.remove(&id).unwrap_or_default(),
                    widgets: widgets.remove(&id).unwrap_or_default(),
                    id,
                    deleted_at,
                    purge_after,
                })
            })
            .collect()
    })
}

/// The shape of the placements, checked before the disk.
fn check_placements(placements: &[TrashPlacementDto]) -> Result<(), DataError> {
    if placements.len() > MAX_BATCH {
        return Err(DataError::invalid("placements"));
    }
    for p in placements {
        shaped(&p.widget_id, "placements")?;
        shaped(&p.dashboard_id, "placements")?;
        validate::grid(p.grid.x, p.grid.y, p.grid.w, p.grid.h)?;
    }
    validate::distinct(
        placements.iter().map(|p| p.widget_id.as_str()),
        "placements",
    )
}

/// Ids of a layout that are in the group: marked with it, or inside one of its dashboards.
const LAYOUT_IN_GROUP_SQL: &str = "SELECT COUNT(*) FROM widget_instances
       WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?2))
         AND (trash_group_id = ?1
              OR dashboard_id IN (SELECT id FROM dashboards WHERE trash_group_id = ?1))";
/// Same semantics as `widget_update_layout`, on any dashboard: an id not visible is ignored.
const RESTORE_LAYOUT_SQL: &str = "UPDATE widget_instances
SET grid_x = j.x, grid_y = j.y, grid_w = j.w, grid_h = j.h, updated_at = ?2
FROM (
  SELECT json_extract(value, '$.id') AS id,
         json_extract(value, '$.x')  AS x,
         json_extract(value, '$.y')  AS y,
         json_extract(value, '$.w')  AS w,
         json_extract(value, '$.h')  AS h
  FROM json_each(?1)
) AS j
WHERE widget_instances.id = j.id
  AND widget_instances.id IN (SELECT id FROM live_widgets)";

/// All or nothing: any refusal drops the transaction. `layout` are the rects of the widgets
/// already there, written with the restoration.
pub(crate) async fn restore_group(
    ctx: &DataCtx,
    group_id: &str,
    placements: &[TrashPlacementDto],
    layout: &[LayoutItemDto],
    new_dashboard: Option<&DashboardNewDto>,
) -> Result<TrashRestoreResult, DataError> {
    ctx.ensure_writable()?;
    shaped(group_id, "groupId")?;
    check_placements(placements)?;
    validate::check_items(layout, MAX_BATCH).map_err(|_| DataError::invalid("layout"))?;
    let layout_payload = widgets::layout_payload(layout)?;
    let new_checked = new_dashboard.map(dashboards::check_new).transpose()?;
    if let Some(new) = new_dashboard {
        if !placements.iter().any(|p| p.dashboard_id == new.id) {
            return Err(DataError::invalid("newDashboard"));
        }
    }
    let now = ctx.now();
    with_conn!(ctx, conn => {
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        if !flag(&mut tx, GROUP_EXISTS_SQL, group_id).await? {
            return Err(DataError::NotFound);
        }
        let marked = sqlx::query_as::<_, (String, String, bool)>(GROUP_WIDGETS_SQL)
            .bind(group_id)
            .fetch_all(&mut *tx)
            .await?;
        let dashboard_ids = sqlx::query_scalar::<_, String>(GROUP_DASHBOARDS_SQL)
            .bind(group_id)
            .fetch_all(&mut *tx)
            .await?;
        let marked_ids: HashSet<&str> = marked.iter().map(|w| w.0.as_str()).collect();
        if placements.iter().any(|p| !marked_ids.contains(p.widget_id.as_str())) {
            return Err(DataError::invalid("placements"));
        }
        let placed: HashMap<&str, &str> = placements
            .iter()
            .map(|p| (p.widget_id.as_str(), p.dashboard_id.as_str()))
            .collect();
        // The dashboard of a detached widget is arbitrary: it must not land there silently.
        if marked
            .iter()
            .any(|(id, _, detached)| *detached && !placed.contains_key(id.as_str()))
        {
            return Err(DataError::Conflict);
        }

        // Before the marks are cleared: what comes back is still hidden.
        if !layout.is_empty() {
            let inside = sqlx::query_scalar::<_, i64>(LAYOUT_IN_GROUP_SQL)
                .bind(group_id)
                .bind(&layout_payload)
                .fetch_one(&mut *tx)
                .await?;
            if inside > 0 {
                return Err(DataError::invalid("layout"));
            }
            sqlx::query(RESTORE_LAYOUT_SQL)
                .bind(&layout_payload)
                .bind(&now)
                .execute(&mut *tx)
                .await?;
        }

        for sql in [UNMARK_DASHBOARDS_SQL, UNMARK_WIDGETS_SQL] {
            sqlx::query(sql).bind(group_id).execute(&mut *tx).await?;
        }
        if let Some(checked) = &new_checked {
            dashboards::bind_insert(dashboards::INSERT_SQL, checked, &now)
                .execute(&mut *tx)
                .await?;
        }
        let live: HashSet<String> = sqlx::query_scalar::<_, String>(LIVE_DASHBOARD_IDS_SQL)
            .fetch_all(&mut *tx)
            .await?
            .into_iter()
            .collect();
        for p in placements {
            if !live.contains(&p.dashboard_id) {
                return Err(DataError::Conflict);
            }
            sqlx::query(PLACE_WIDGET_SQL)
                .bind(&p.widget_id)
                .bind(&p.dashboard_id)
                .bind(p.grid.x)
                .bind(p.grid.y)
                .bind(p.grid.w)
                .bind(p.grid.h)
                .bind(&now)
                .execute(&mut *tx)
                .await?;
        }
        // Only now: deleting first would erase what is being restored (cascade).
        sqlx::query(DELETE_GROUP_SQL)
            .bind(group_id)
            .execute(&mut *tx)
            .await?;

        let widget_ids: Vec<&str> = marked.iter().map(|w| w.0.as_str()).collect();
        for (sql, ids, expected) in [
            (COUNT_LIVE_WIDGETS_IN_SQL, id_array(&widget_ids)?, widget_ids.len()),
            (COUNT_LIVE_DASHBOARDS_IN_SQL, id_array(&dashboard_ids)?, dashboard_ids.len()),
        ] {
            let visible = scalar_i64(&mut tx, sql, Some(&ids)).await?;
            if usize::try_from(visible).ok() != Some(expected) {
                return Err(DataError::Conflict);
            }
        }

        let concerned: HashSet<&str> = marked
            .iter()
            .map(|(id, home, _)| placed.get(id.as_str()).copied().unwrap_or(home.as_str()))
            .chain(dashboard_ids.iter().map(String::as_str))
            .collect();
        let concerned = id_array(&concerned.into_iter().collect::<Vec<_>>())?;
        let overfull = sqlx::query_scalar::<_, bool>(OVERFULL_DASHBOARD_SQL)
            .bind(&concerned)
            .bind(MAX_WIDGETS_PER_DASHBOARD)
            .fetch_one(&mut *tx)
            .await?;
        if overfull
            || scalar_i64(&mut tx, COUNT_LIVE_DASHBOARDS_SQL, None).await? > MAX_DASHBOARDS
            || scalar_i64(&mut tx, COUNT_LIVE_WIDGETS_SQL, None).await? > MAX_WIDGETS
        {
            return Err(DataError::LimitReached);
        }

        let mut result = TrashRestoreResult {
            dashboards: Vec::with_capacity(dashboard_ids.len()),
            widgets: Vec::with_capacity(marked.len()),
            new_dashboard: None,
        };
        for id in &dashboard_ids {
            result.dashboards.push(dashboards::must_fetch(&mut tx, id).await?);
        }
        for id in widget_ids {
            let widget = widgets::fetch(&mut tx, id).await?.ok_or(DataError::NotFound)?;
            result.widgets.push(widget);
        }
        if let Some(new) = new_dashboard {
            result.new_dashboard = Some(dashboards::must_fetch(&mut tx, &new.id).await?);
        }
        tx.commit().await?;
        Ok(result)
    })
}

/// Before the archive of a permanent erasure: how many of `ids` exist, refused when a widget
/// would have to move and no dashboard is visible. Reads only.
pub(crate) async fn check_erasable(ctx: &DataCtx, ids: &[String]) -> Result<u64, EraseError> {
    let ids = id_array(ids)?;
    let (known, stranded, target) = with_conn!(ctx, conn => {
        let known = scalar_i64(&mut conn, KNOWN_GROUPS_SQL, Some(&ids)).await?;
        let stranded = scalar_i64(&mut conn, COUNT_STRANDED_SQL, Some(&ids)).await?;
        let target = sqlx::query_scalar::<_, String>(FIRST_LIVE_DASHBOARD_SQL)
            .fetch_optional(&mut conn)
            .await?;
        Ok((known, stranded, target))
    })?;
    if stranded > 0 && target.is_none() {
        return Err(EraseError::NoVisibleDashboard);
    }
    Ok(u64::try_from(known).unwrap_or(0))
}

/// Erases groups and their content in one transaction, the only way out of the trash for both the
/// manual and the automatic path. A widget trashed on its own on an erased dashboard first moves
/// to the first visible dashboard, `trash_detached` (spec 5.1). Returns the number of groups.
pub(crate) async fn erase_groups(
    ctx: &DataCtx,
    selection: Selection<'_>,
) -> Result<u64, EraseError> {
    ctx.ensure_writable()?;
    let outcome = with_conn!(ctx, conn => {
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
        let ids = match selection {
            Selection::Ids(ids) => id_array(ids)?,
            Selection::Due(now) => sqlx::query_scalar::<_, String>(DUE_GROUPS_SQL)
                .bind(now)
                .fetch_one(&mut *tx)
                .await?,
        };
        if scalar_i64(&mut tx, COUNT_STRANDED_SQL, Some(&ids)).await? > 0 {
            let target = sqlx::query_scalar::<_, String>(FIRST_LIVE_DASHBOARD_SQL)
                .fetch_optional(&mut *tx)
                .await?;
            let Some(target) = target else {
                tx.rollback().await?;
                return Ok(Err(EraseError::NoVisibleDashboard));
            };
            sqlx::query(RESCUE_STRANDED_SQL)
                .bind(&ids)
                .bind(target)
                .execute(&mut *tx)
                .await?;
        }
        let erased = sqlx::query(ERASE_GROUPS_SQL)
            .bind(&ids)
            .execute(&mut *tx)
            .await?
            .rows_affected();
        tx.commit().await?;
        Ok(Ok(erased))
    })?;
    outcome
}

/// The date the retention starts again from after a restoration of a backup (spec 5.3). When
/// this process did the exchange (`swap`), the marker is not trusted: its write may have failed
/// and left the report of an earlier restoration.
fn restart_of_retention(
    root: &DataRoot,
    now: Timestamp,
    restore_attempted: bool,
    swap: Option<&RestoreInfo>,
) -> Option<Timestamp> {
    let report = read_last_restore(root);
    let applied = report
        .as_ref()
        .filter(|r| r.outcome == RestoreOutcome::Applied)
        .and_then(|r| parse_instant(&r.at).ok());
    if let Some(info) = swap {
        let swapped_at = parse_instant(&info.started_at).unwrap_or(now);
        return Some(applied.map_or(swapped_at, |at| at.max(swapped_at)));
    }
    let fallback = restore_attempted.then_some(now);
    match report {
        Some(r) if r.outcome == RestoreOutcome::Applied => applied.or(fallback),
        Some(_) => None,
        None => fallback,
    }
}

/// `purge_after` becomes at least `from` + 30 days (idempotent).
async fn postpone(ctx: &DataCtx, from: Timestamp) -> Result<(), DataError> {
    ctx.ensure_writable()?;
    let floor = after_retention(from)?;
    let now = ctx.now();
    with_conn!(ctx, conn => {
        sqlx::query(POSTPONE_SQL)
            .bind(&floor)
            .bind(&now)
            .execute(&mut conn)
            .await?;
        Ok(())
    })
}

/// Before the restoration report is deleted (`backup_acknowledge`): the postponement is done
/// again, so that a startup where it failed cannot lead to an erasure once the report is gone.
/// Nothing to do without an applied restoration, or without a database. A date out of the range
/// of the schema is replaced by now, so that the report can still be acknowledged.
pub(crate) async fn postpone_before_acknowledge(
    ctx: &DataCtx,
    root: &DataRoot,
    swap: Option<&RestoreInfo>,
) -> Result<(), DataError> {
    let applied = swap.is_some()
        || read_last_restore(root).is_some_and(|r| r.outcome == RestoreOutcome::Applied);
    if !applied || !ctx.db.is_file() {
        return Ok(());
    }
    let now = ctx.clock.now();
    let Some(from) = restart_of_retention(root, now, true, swap) else {
        return Ok(());
    };
    // Upper bound of the `CHECK` of V15.
    let storable = after_retention(from).is_ok_and(|floor| floor.as_str() < "2200-01-01");
    postpone(ctx, if storable { from } else { now }).await
}

/// Automatic erasure of the groups past their date, without archive. A failed postponement
/// erases nothing. Returns the number of groups erased.
pub(crate) async fn erase_expired(
    ctx: &DataCtx,
    root: &DataRoot,
    restore_attempted: bool,
    swap: Option<&RestoreInfo>,
) -> Result<u64, EraseError> {
    if let Some(from) = restart_of_retention(root, ctx.clock.now(), restore_attempted, swap) {
        postpone(ctx, from).await?;
    }
    let now = ctx.now();
    erase_groups(ctx, Selection::Due(&now)).await
}

/// Called in `.setup()` after the WAL mode and before the scheduler. Never fails.
pub fn at_startup<R: Runtime>(app: &AppHandle<R>) {
    let Some(state) = app.try_state::<BackupState>() else {
        eprintln!("data: the backup state is not managed, trash not erased");
        return;
    };
    let ctx = DataCtx::from_backup(&state);
    let result = tauri::async_runtime::block_on(erase_expired(
        &ctx,
        &state.root,
        state.restore_attempted,
        state.swap_info.as_ref(),
    ));
    if let Err(error) = result {
        eprintln!("data: cannot erase the expired trash ({error:?})");
    }
}

#[tauri::command]
pub async fn trash_widget(
    backup: State<'_, BackupState>,
    group_id: String,
    id: String,
) -> Result<(), DataError> {
    trash_one_widget(&DataCtx::from_backup(&backup), &group_id, &id).await
}

#[tauri::command]
pub async fn trash_dashboard(
    backup: State<'_, BackupState>,
    group_id: String,
    id: String,
) -> Result<(), DataError> {
    trash_one_dashboard(&DataCtx::from_backup(&backup), &group_id, &id).await
}

#[tauri::command]
pub async fn trash_list(backup: State<'_, BackupState>) -> Result<Vec<TrashGroupDto>, DataError> {
    list_trash(&DataCtx::from_backup(&backup)).await
}

#[tauri::command]
pub async fn trash_restore(
    backup: State<'_, BackupState>,
    group_id: String,
    placements: Vec<TrashPlacementDto>,
    layout: Vec<LayoutItemDto>,
    new_dashboard: Option<DashboardNewDto>,
) -> Result<TrashRestoreResult, DataError> {
    restore_group(
        &DataCtx::from_backup(&backup),
        &group_id,
        &placements,
        &layout,
        new_dashboard.as_ref(),
    )
    .await
}
