//! Configuration export / import, Rust side (spec D9, 4.12). The front validates and previews;
//! this module re-checks the structure, takes a `pre-import` safety backup, then replaces the
//! configuration in a single `BEGIN IMMEDIATE` transaction. What the file replaces is not
//! deleted: it goes to the trash (docs/specs/trash.md 5.2). Every SQL value is a bound parameter.

use super::create::create_backup;
use super::error::{BackupError, ImportProblem};
use super::external::{check_export_destination, recover_orphan_tmp};
use super::fsutil::rename_with_retry;
use super::names::{hb_trim, is_uuid_shape, BackupKind};
use super::paths::DataRoot;
use super::MAX_CONFIG_FILE_BYTES;
use crate::data::trash::{after_retention, TrashOrigin, MAX_TRASH_GROUPS};
pub use crate::data::validate::is_secret_setting_key;
use crate::data::validate::{
    is_dashboard_icon_shape, is_setting_key_shape, is_widget_type_shape, MAX_CONFIG_VERSION,
    MAX_GRID, MAX_THEME_CHARS,
};
use crate::time::clock::Clock;
use crate::time::formats::format_instant;
use jiff::Timestamp;
use serde::Deserialize;
use serde_json::Value;
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{Connection, SqliteConnection};
use std::ffi::OsString;
use std::fs;
use std::io::{self, Read, Write};
use std::path::Path;
use std::time::Duration;

pub const CONFIG_FORMAT: &str = "homebase/dashboard-config";

// Single source: the data commands enforce the same limits (T6).
const MAX_DASHBOARDS: usize = crate::data::MAX_DASHBOARDS as usize;
const MAX_WIDGETS_PER_DASHBOARD: usize = crate::data::MAX_WIDGETS_PER_DASHBOARD as usize;
const MAX_WIDGETS: usize = crate::data::MAX_WIDGETS as usize;
const MAX_SETTINGS: usize = crate::data::MAX_SETTINGS as usize;

const MAX_NAME_CHARS: usize = 100;
const MAX_JSON_CHARS: usize = 65_536;
const MAX_SORT_ORDER: i64 = 1_000_000;
/// How long the write transaction waits for another writer (the data commands).
const WRITE_BUSY_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConfigImportPlan {
    pub dashboards: Vec<PlanDashboard>,
    pub settings: Vec<PlanSetting>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanDashboard {
    pub id: String,
    pub name: String,
    pub sort_order: i64,
    pub icon: String,
    /// Serialized JSON object (opaque: the front validates it).
    pub theme: String,
    pub theme_version: i64,
    pub widgets: Vec<PlanWidget>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanWidget {
    pub id: String,
    pub widget_type: String,
    pub grid: PlanGrid,
    /// Serialized JSON object.
    pub config: String,
    pub config_version: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PlanGrid {
    pub x: i64,
    pub y: i64,
    pub w: i64,
    pub h: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanSetting {
    pub key: String,
    /// Serialized JSON value.
    pub value: String,
}

/// Rows written (upserts), then what was sent to the trash.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportOutcome {
    pub dashboards: u32,
    pub widgets: u32,
    pub settings: u32,
    /// The `import` group, `None` when the import replaced nothing.
    pub trash_group_id: Option<String>,
    /// Dashboards and widgets marked with that group; the widgets inside a marked dashboard are
    /// not counted.
    pub trashed: u32,
}

fn problem(p: ImportProblem) -> BackupError {
    BackupError::InvalidImport { problem: p }
}

fn char_count(s: &str) -> usize {
    s.chars().count()
}

/// Setting never written by an import (defence in depth: the front already drops it).
const EXCLUDED_SETTING_KEY: &str = "dashboard.last";

fn json_within(text: &str, max_chars: usize) -> Option<Value> {
    if char_count(text) > max_chars {
        return None;
    }
    serde_json::from_str(text).ok()
}

/// Pure structural validation (spec 4.12 step 1). Nothing is written, nothing is created.
pub fn validate_plan(plan: &ConfigImportPlan) -> Result<(), BackupError> {
    if plan.dashboards.is_empty() {
        return Err(problem(ImportProblem::NoDashboard));
    }
    if plan.dashboards.len() > MAX_DASHBOARDS {
        return Err(problem(ImportProblem::TooManyDashboards));
    }
    if plan.settings.len() > MAX_SETTINGS {
        return Err(problem(ImportProblem::TooManySettings));
    }
    let total_widgets: usize = plan.dashboards.iter().map(|d| d.widgets.len()).sum();
    if total_widgets > MAX_WIDGETS {
        return Err(problem(ImportProblem::TooManyWidgets));
    }
    let mut dashboard_ids = std::collections::HashSet::new();
    let mut widget_ids = std::collections::HashSet::new();
    for dashboard in &plan.dashboards {
        if !is_uuid_shape(&dashboard.id) {
            return Err(problem(ImportProblem::InvalidId));
        }
        if !dashboard_ids.insert(dashboard.id.as_str()) {
            return Err(problem(ImportProblem::DuplicateId));
        }
        let name_len = char_count(&dashboard.name);
        if name_len == 0
            || name_len > MAX_NAME_CHARS
            || dashboard.name.contains('\0')
            || dashboard.name != hb_trim(&dashboard.name)
        {
            return Err(problem(ImportProblem::InvalidName));
        }
        if !is_dashboard_icon_shape(&dashboard.icon) {
            return Err(problem(ImportProblem::InvalidIcon));
        }
        if !(1..=MAX_CONFIG_VERSION).contains(&dashboard.theme_version)
            || !matches!(
                json_within(&dashboard.theme, MAX_THEME_CHARS),
                Some(Value::Object(_))
            )
        {
            return Err(problem(ImportProblem::InvalidTheme));
        }
        if !(0..=MAX_SORT_ORDER).contains(&dashboard.sort_order) {
            return Err(problem(ImportProblem::InvalidSortOrder));
        }
        if dashboard.widgets.len() > MAX_WIDGETS_PER_DASHBOARD {
            return Err(problem(ImportProblem::TooManyWidgets));
        }
        for widget in &dashboard.widgets {
            if !is_uuid_shape(&widget.id) {
                return Err(problem(ImportProblem::InvalidId));
            }
            if !widget_ids.insert(widget.id.as_str()) {
                return Err(problem(ImportProblem::DuplicateId));
            }
            if !is_widget_type_shape(&widget.widget_type) {
                return Err(problem(ImportProblem::InvalidWidgetType));
            }
            let g = widget.grid;
            let origin_ok = (0..=MAX_GRID).contains(&g.x) && (0..=MAX_GRID).contains(&g.y);
            let size_ok = (1..=MAX_GRID).contains(&g.w) && (1..=MAX_GRID).contains(&g.h);
            if !origin_ok || !size_ok {
                return Err(problem(ImportProblem::InvalidGrid));
            }
            if !(1..=MAX_CONFIG_VERSION).contains(&widget.config_version) {
                return Err(problem(ImportProblem::InvalidConfigVersion));
            }
            match json_within(&widget.config, MAX_JSON_CHARS) {
                Some(Value::Object(_)) => {}
                _ => return Err(problem(ImportProblem::InvalidConfig)),
            }
        }
    }
    if widget_ids.len() > MAX_WIDGETS {
        return Err(problem(ImportProblem::TooManyWidgets));
    }
    let mut keys = std::collections::HashSet::new();
    for setting in &plan.settings {
        if is_secret_setting_key(&setting.key) {
            return Err(problem(ImportProblem::SecretSetting));
        }
        if !is_setting_key_shape(&setting.key) {
            return Err(problem(ImportProblem::InvalidSettingKey));
        }
        if !keys.insert(setting.key.as_str()) {
            return Err(problem(ImportProblem::DuplicateId));
        }
        if json_within(&setting.value, MAX_JSON_CHARS).is_none() {
            return Err(problem(ImportProblem::InvalidSettingValue));
        }
    }
    Ok(())
}

/// SQLite primary code 19 (`SQLITE_CONSTRAINT`) is in the low byte of every extended code.
fn map_write_error(e: sqlx::Error) -> BackupError {
    let constraint = e
        .as_database_error()
        .and_then(|d| d.code())
        .and_then(|c| c.parse::<i64>().ok())
        .is_some_and(|code| code & 0xff == 19);
    if constraint {
        eprintln!("backup: config import rejected by a constraint: {e}");
        return problem(ImportProblem::Constraint);
    }
    e.into()
}

const UPSERT_DASHBOARD: &str = "INSERT INTO dashboards (id, name, sort_order, icon, theme, theme_version, created_at, updated_at) VALUES (?1, ?2, ?3, ?5, ?6, ?7, ?4, ?4) \
ON CONFLICT (id) DO UPDATE SET name = excluded.name, sort_order = excluded.sort_order, icon = excluded.icon, theme = excluded.theme, theme_version = excluded.theme_version, updated_at = excluded.updated_at";
const UPSERT_WIDGET: &str = "INSERT INTO widget_instances (id, dashboard_id, widget_type, grid_x, grid_y, grid_w, grid_h, config, config_version, created_at, updated_at) \
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10) \
ON CONFLICT (id) DO UPDATE SET dashboard_id = excluded.dashboard_id, widget_type = excluded.widget_type, \
grid_x = excluded.grid_x, grid_y = excluded.grid_y, grid_w = excluded.grid_w, grid_h = excluded.grid_h, \
config = excluded.config, config_version = excluded.config_version, updated_at = excluded.updated_at";
const UPSERT_SETTING: &str =
    "INSERT INTO settings (key, value, created_at, updated_at) VALUES (?1, ?2, ?3, ?3) \
ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at";

const COUNT_TRASH_GROUPS: &str = "SELECT COUNT(*) FROM trash_groups";
const INSERT_TRASH_GROUP: &str =
    "INSERT INTO trash_groups (id, origin, deleted_at, purge_after, created_at, updated_at) \
VALUES (?1, ?2, ?3, ?4, ?3, ?3)";
const DELETE_TRASH_GROUP: &str = "DELETE FROM trash_groups WHERE id = ?1";
const COUNT_GROUP_ELEMENTS: &str =
    "SELECT (SELECT COUNT(*) FROM dashboards WHERE trash_group_id = ?1) \
+ (SELECT COUNT(*) FROM widget_instances WHERE trash_group_id = ?1)";

/// Dashboards of the file whose id belongs to a dashboard in the trash.
const TRASHED_DASHBOARD_IDS: &str = "SELECT id FROM dashboards \
WHERE id IN (SELECT value FROM json_each(?1)) AND id NOT IN (SELECT id FROM live_dashboards)";
/// Same for widgets: marked, or inside a marked dashboard.
const TRASHED_WIDGET_IDS: &str = "SELECT id FROM widget_instances \
WHERE id IN (SELECT value FROM json_each(?1)) AND id NOT IN (SELECT id FROM live_widgets)";
/// The dashboard of a visible widget with this id and another type.
const OTHER_TYPE_WIDGET: &str =
    "SELECT dashboard_id FROM live_widgets WHERE id = ?1 AND widget_type <> ?2";

const MARK_WIDGET: &str = "UPDATE widget_instances SET trash_group_id = ?2, trash_detached = 0 \
WHERE id = ?1 AND id IN (SELECT id FROM live_widgets)";
/// Visible widgets absent from the file, on a dashboard that stays.
const MARK_ABSENT_WIDGETS: &str =
    "UPDATE widget_instances SET trash_group_id = ?1, trash_detached = 0 \
WHERE id IN (SELECT id FROM live_widgets) AND id NOT IN (SELECT value FROM json_each(?2)) \
AND dashboard_id IN (SELECT value FROM json_each(?3))";
const MARK_ABSENT_DASHBOARDS: &str = "UPDATE dashboards SET trash_group_id = ?1 \
WHERE id IN (SELECT id FROM live_dashboards) AND id NOT IN (SELECT value FROM json_each(?2))";

const COUNT_VISIBLE: &str =
    "SELECT (SELECT COUNT(*) FROM live_dashboards WHERE id IN (SELECT value FROM json_each(?1))) \
+ (SELECT COUNT(*) FROM live_widgets WHERE id IN (SELECT value FROM json_each(?2)))";

/// How to give an element a new id: the row itself, then every column that references it
/// (`(table, column, statement)`, `?1` the old id, `?2` the new one). A guard test compares the
/// children with the foreign keys of the schema (spec trash 5.2, T-P4).
pub(super) struct IdChange {
    /// The table whose id changes (the guard test matches it with the foreign keys).
    #[cfg_attr(not(test), expect(dead_code))]
    pub(super) table: &'static str,
    pub(super) own: &'static str,
    pub(super) children: &'static [(&'static str, &'static str, &'static str)],
}

pub(super) const DASHBOARD_ID_CHANGE: IdChange = IdChange {
    table: "dashboards",
    own: "UPDATE dashboards SET id = ?2 WHERE id = ?1",
    children: &[(
        "widget_instances",
        "dashboard_id",
        "UPDATE widget_instances SET dashboard_id = ?2 WHERE dashboard_id = ?1",
    )],
};

pub(super) const WIDGET_ID_CHANGE: IdChange = IdChange {
    table: "widget_instances",
    own: "UPDATE widget_instances SET id = ?2 WHERE id = ?1",
    children: &[
        (
            "notes",
            "widget_instance_id",
            "UPDATE notes SET widget_instance_id = ?2 WHERE widget_instance_id = ?1",
        ),
        (
            "todo_lists",
            "widget_instance_id",
            "UPDATE todo_lists SET widget_instance_id = ?2 WHERE widget_instance_id = ?1",
        ),
    ],
};

/// A random (version 4) UUID in its lowercase text form.
fn new_uuid() -> Result<String, BackupError> {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| BackupError::Io {
        code: "random".into(),
    })?;
    bytes[6] = bytes[6] & 0x0f | 0x40;
    bytes[8] = bytes[8] & 0x3f | 0x80;
    let hex = format!("{:032x}", u128::from_be_bytes(bytes));
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    ))
}

/// Gives the element `id` a new one, without copying any row. Until the end of the current
/// transaction, foreign keys are only checked at COMMIT (SQLite then resets the pragma by itself).
/// A forgotten child is refused there only if the old id is not used again: the guard test on
/// [`IdChange`] is the real protection. Must run inside a transaction.
pub(super) async fn change_id(
    conn: &mut SqliteConnection,
    change: &IdChange,
    id: &str,
) -> Result<String, BackupError> {
    let new = new_uuid()?;
    sqlx::query("PRAGMA defer_foreign_keys = ON")
        .execute(&mut *conn)
        .await?;
    let children = change.children.iter().map(|(_, _, sql)| *sql);
    for sql in std::iter::once(change.own).chain(children) {
        sqlx::query(sql)
            .bind(id)
            .bind(&new)
            .execute(&mut *conn)
            .await
            .map_err(map_write_error)?;
    }
    Ok(new)
}

fn json_list(ids: &[&str]) -> Result<String, BackupError> {
    serde_json::to_string(ids).map_err(|_| BackupError::Io {
        code: "serialize".into(),
    })
}

async fn connect(db: &Path, busy_timeout: Duration) -> Result<SqliteConnection, BackupError> {
    let options = SqliteConnectOptions::new()
        .filename(db)
        .create_if_missing(false)
        .busy_timeout(busy_timeout)
        .foreign_keys(true);
    Ok(SqliteConnection::connect_with(&options).await?)
}

async fn close(conn: SqliteConnection) {
    // The work is already committed or rolled back: a close error changes nothing.
    if let Err(e) = conn.close().await {
        eprintln!("backup: closing the config import connection failed: {e}");
    }
}

async fn refuse_full_trash(conn: &mut SqliteConnection) -> Result<(), BackupError> {
    let groups: i64 = sqlx::query_scalar(COUNT_TRASH_GROUPS)
        .fetch_one(conn)
        .await?;
    if groups >= MAX_TRASH_GROUPS {
        return Err(BackupError::TrashFull);
    }
    Ok(())
}

/// Replaces the configuration inside one `BEGIN IMMEDIATE` transaction, in the order of spec
/// trash 5.2. The plan is not re-validated here.
pub async fn write_plan(
    db: &Path,
    plan: &ConfigImportPlan,
    now: Timestamp,
    busy_timeout: Duration,
) -> Result<ImportOutcome, BackupError> {
    let mut conn = connect(db, busy_timeout).await?;
    let result = write_in_transaction(db, &mut conn, plan, now).await;
    close(conn).await;
    result
}

/// Test seam: async hook run right after `BEGIN IMMEDIATE`, keyed by database path.
#[cfg(test)]
pub(super) type AfterBeginHook =
    fn(std::path::PathBuf) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>;
#[cfg(test)]
pub(super) static AFTER_BEGIN: std::sync::Mutex<Option<(std::path::PathBuf, AfterBeginHook)>> =
    std::sync::Mutex::new(None);

async fn write_in_transaction(
    db: &Path,
    conn: &mut SqliteConnection,
    plan: &ConfigImportPlan,
    now: Timestamp,
) -> Result<ImportOutcome, BackupError> {
    let mut tx = conn.begin_with("BEGIN IMMEDIATE").await?;
    #[cfg(test)]
    {
        let hook = AFTER_BEGIN
            .lock()
            .ok()
            .and_then(|g| g.as_ref().filter(|(p, _)| p == db).map(|(_, h)| *h));
        if let Some(hook) = hook {
            hook(db.to_path_buf()).await;
        }
    }
    #[cfg(not(test))]
    let _ = db;
    let outcome = match run_statements(&mut tx, plan, now).await {
        Ok(outcome) => outcome,
        Err(e) => {
            if let Err(rollback) = tx.rollback().await {
                eprintln!("backup: rollback of the config import failed: {rollback}");
            }
            return Err(e);
        }
    };
    // Foreign keys deferred by `change_id` are reported here.
    tx.commit().await.map_err(map_write_error)?;
    Ok(outcome)
}

async fn run_statements(
    conn: &mut SqliteConnection,
    plan: &ConfigImportPlan,
    now: Timestamp,
) -> Result<ImportOutcome, BackupError> {
    let purge_after = after_retention(now).map_err(|_| BackupError::Database {
        code: "other".into(),
    })?;
    let now = &format_instant(now);
    let dashboard_ids: Vec<&str> = plan.dashboards.iter().map(|d| d.id.as_str()).collect();
    let widgets: Vec<(&PlanDashboard, &PlanWidget)> = plan
        .dashboards
        .iter()
        .flat_map(|d| d.widgets.iter().map(move |w| (d, w)))
        .collect();
    let widget_ids: Vec<&str> = widgets.iter().map(|(_, w)| w.id.as_str()).collect();
    let dashboard_list = json_list(&dashboard_ids)?;
    let widget_list = json_list(&widget_ids)?;

    // 1. The group of this import.
    refuse_full_trash(conn).await?;
    let group = new_uuid()?;
    sqlx::query(INSERT_TRASH_GROUP)
        .bind(&group)
        .bind(TrashOrigin::Import.as_str())
        .bind(now)
        .bind(purge_after)
        .execute(&mut *conn)
        .await
        .map_err(map_write_error)?;

    // 2. Ids of the file held by the trash are freed, dashboards first: no upsert below may
    // write on an element of the trash.
    for (select, list, change) in [
        (TRASHED_DASHBOARD_IDS, &dashboard_list, &DASHBOARD_ID_CHANGE),
        (TRASHED_WIDGET_IDS, &widget_list, &WIDGET_ID_CHANGE),
    ] {
        let taken: Vec<String> = sqlx::query_scalar(select)
            .bind(list)
            .fetch_all(&mut *conn)
            .await?;
        for id in taken {
            change_id(conn, change, &id).await?;
        }
    }

    // 3. Visible widgets that change type: the old one keeps its data under a new id. It is
    // marked when its dashboard stays, otherwise it follows its dashboard (step 5).
    for (_, widget) in &widgets {
        let old_dashboard: Option<String> = sqlx::query_scalar(OTHER_TYPE_WIDGET)
            .bind(&widget.id)
            .bind(&widget.widget_type)
            .fetch_optional(&mut *conn)
            .await?;
        if let Some(dashboard) = old_dashboard {
            let renamed = change_id(conn, &WIDGET_ID_CHANGE, &widget.id).await?;
            if dashboard_ids.contains(&dashboard.as_str()) {
                sqlx::query(MARK_WIDGET)
                    .bind(&renamed)
                    .bind(&group)
                    .execute(&mut *conn)
                    .await
                    .map_err(map_write_error)?;
            }
        }
    }

    // 4. The dashboards and widgets of the file.
    let mut written = ImportOutcome {
        dashboards: 0,
        widgets: 0,
        settings: 0,
        trash_group_id: None,
        trashed: 0,
    };
    for dashboard in &plan.dashboards {
        let done = sqlx::query(UPSERT_DASHBOARD)
            .bind(&dashboard.id)
            .bind(&dashboard.name)
            .bind(dashboard.sort_order)
            .bind(now)
            .bind(&dashboard.icon)
            .bind(&dashboard.theme)
            .bind(dashboard.theme_version)
            .execute(&mut *conn)
            .await
            .map_err(map_write_error)?;
        written.dashboards += done.rows_affected() as u32;
    }
    for (dashboard, widget) in &widgets {
        let done = sqlx::query(UPSERT_WIDGET)
            .bind(&widget.id)
            .bind(&dashboard.id)
            .bind(&widget.widget_type)
            .bind(widget.grid.x)
            .bind(widget.grid.y)
            .bind(widget.grid.w)
            .bind(widget.grid.h)
            .bind(&widget.config)
            .bind(widget.config_version)
            .bind(now)
            .execute(&mut *conn)
            .await
            .map_err(map_write_error)?;
        written.widgets += done.rows_affected() as u32;
    }

    // 5. What the file no longer holds: widgets of the dashboards that stay, then dashboards.
    sqlx::query(MARK_ABSENT_WIDGETS)
        .bind(&group)
        .bind(&widget_list)
        .bind(&dashboard_list)
        .execute(&mut *conn)
        .await
        .map_err(map_write_error)?;
    sqlx::query(MARK_ABSENT_DASHBOARDS)
        .bind(&group)
        .bind(&dashboard_list)
        .execute(&mut *conn)
        .await
        .map_err(map_write_error)?;

    // 6. Settings.
    for setting in &plan.settings {
        // The last opened dashboard is local to this installation: never written by an import.
        if setting.key == EXCLUDED_SETTING_KEY {
            continue;
        }
        let done = sqlx::query(UPSERT_SETTING)
            .bind(&setting.key)
            .bind(&setting.value)
            .bind(now)
            .execute(&mut *conn)
            .await
            .map_err(map_write_error)?;
        written.settings += done.rows_affected() as u32;
    }

    // 7. No empty group.
    let trashed: i64 = sqlx::query_scalar(COUNT_GROUP_ELEMENTS)
        .bind(&group)
        .fetch_one(&mut *conn)
        .await?;
    if trashed == 0 {
        sqlx::query(DELETE_TRASH_GROUP)
            .bind(&group)
            .execute(&mut *conn)
            .await
            .map_err(map_write_error)?;
    } else {
        written.trash_group_id = Some(group);
        written.trashed = u32::try_from(trashed).unwrap_or(u32::MAX);
    }

    // 8. Everything the file holds is visible, or nothing is imported.
    let visible: i64 = sqlx::query_scalar(COUNT_VISIBLE)
        .bind(&dashboard_list)
        .bind(&widget_list)
        .fetch_one(&mut *conn)
        .await?;
    if usize::try_from(visible).ok() != Some(dashboard_ids.len() + widget_ids.len()) {
        eprintln!("backup: config import would leave elements of the file hidden");
        return Err(problem(ImportProblem::Constraint));
    }
    Ok(written)
}

/// The caller holds the backup lock. Validation and trash limit, then the `pre-import` backup
/// (database only; its failure cancels the import), then the transaction.
pub async fn apply_config_import(
    root: &DataRoot,
    clock: &dyn Clock,
    plan: &ConfigImportPlan,
) -> Result<ImportOutcome, BackupError> {
    apply_config_import_with(root, clock, plan, WRITE_BUSY_TIMEOUT).await
}

pub async fn apply_config_import_with(
    root: &DataRoot,
    clock: &dyn Clock,
    plan: &ConfigImportPlan,
    busy_timeout: Duration,
) -> Result<ImportOutcome, BackupError> {
    validate_plan(plan)?;
    // A full trash is refused before any archive is created. Without a database, `create_backup`
    // reports it.
    if root.db().try_exists()? {
        let mut conn = connect(&root.db(), busy_timeout).await?;
        let room = refuse_full_trash(&mut conn).await;
        close(conn).await;
        room?;
    }
    create_backup(root, clock, BackupKind::PreImport, &[]).await?;
    write_plan(&root.db(), plan, clock.now(), busy_timeout).await
}

/// Parses `text` as a JSON object whose `format` is `homebase/dashboard-config`.
fn parse_config_object(text: &str) -> Result<serde_json::Map<String, Value>, BackupError> {
    match serde_json::from_str::<Value>(text) {
        Ok(Value::Object(map))
            if map.get("format").and_then(Value::as_str) == Some(CONFIG_FORMAT) =>
        {
            Ok(map)
        }
        _ => Err(problem(ImportProblem::NotConfig)),
    }
}

/// Export check (spec 4.12): size, envelope `format`, no secret key in `settings`.
pub fn check_config_export(contents: &str) -> Result<(), BackupError> {
    if contents.len() as u64 > MAX_CONFIG_FILE_BYTES {
        return Err(BackupError::TooLarge);
    }
    let map = parse_config_object(contents)?;
    let Some(Value::Object(settings)) = map.get("settings") else {
        return Err(problem(ImportProblem::NotConfig));
    };
    if settings.keys().any(|k| is_secret_setting_key(k)) {
        return Err(problem(ImportProblem::SecretSetting));
    }
    Ok(())
}

/// Import check at selection time (spec 4.12): only the envelope `format`.
pub fn check_config_import_text(text: &str) -> Result<(), BackupError> {
    parse_config_object(text).map(|_| ())
}

/// Reads the file chosen by the user: at most `MAX_CONFIG_FILE_BYTES` (read bounded, never more
/// than one extra byte), UTF-8, leading BOM removed. Blocking.
pub fn read_config_file(path: &Path) -> Result<String, BackupError> {
    let file = fs::File::open(path)?;
    let mut bytes = Vec::new();
    file.take(MAX_CONFIG_FILE_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_CONFIG_FILE_BYTES {
        return Err(BackupError::TooLarge);
    }
    let text = String::from_utf8(bytes).map_err(|_| problem(ImportProblem::NotUtf8))?;
    Ok(text
        .strip_prefix('\u{FEFF}')
        .map(str::to_owned)
        .unwrap_or(text))
}

/// Writes `contents` to `dest` (chosen in the save dialog) through `.<name>.homebase-tmp`, then
/// renames it over `dest`. `dest` must be a `.json` outside the data root. Blocking.
pub fn write_config_to(root: &DataRoot, dest: &Path, contents: &str) -> Result<(), BackupError> {
    check_export_destination(root, dest, "json")?;
    let mut tmp_name = OsString::from(".");
    tmp_name.push(
        dest.file_name()
            .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?,
    );
    tmp_name.push(".homebase-tmp");
    let tmp = dest.with_file_name(tmp_name);
    recover_orphan_tmp(&tmp)?;
    let result = (|| -> io::Result<()> {
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)?;
        output.write_all(contents.as_bytes())?;
        output.sync_all()?;
        drop(output);
        rename_with_retry(&tmp, dest)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result.map_err(BackupError::from)
}
