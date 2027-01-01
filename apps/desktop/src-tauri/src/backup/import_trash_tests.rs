//! The import sends what it replaces to the trash (spec trash 5.2; CA-9, 10, 18, 20, 21, 23).

use super::config_transfer::*;
use super::error::{BackupError, ImportProblem};
use super::names::is_uuid_shape;
use super::paths::DataRoot;
use super::sqlite::supported_schema_version;
use super::test_support::{make_database, run};
use super::trash_purge::purge_trash;
use super::BackupState;
use crate::data::error::DataError;
use crate::data::notes::{create_note, get_note_for_widget, NoteDto, NoteNewDto};
use crate::data::trash::{
    erase_groups, list_trash, restore_group, Selection, TrashOrigin, TrashPlacementDto,
};
use crate::data::widgets::GridDto;
use crate::data::DataCtx;
use crate::time::clock::{Clock, FixedClock};
use crate::time::formats::parse_instant;
use serde_json::{json, Value};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{Connection, SqliteConnection};
use std::collections::BTreeMap;
use std::fs;
use std::sync::Arc;
use std::time::Duration;
use tempfile::TempDir;

const AT: &str = "2026-10-20T08:00:00.000Z";
const NOW: &str = "2026-10-22T09:30:00.500Z";

/// The dashboard created by `make_database`.
const D1: &str = "3f0c2a5e-8f0b-4c55-9a43-0d2a1d6c9b11";
const D2: &str = "4a1d3b6f-9a1c-4d66-8b54-1e3b2e7d0c22";

fn id(prefix: char, n: u32) -> String {
    format!("{prefix}0000000-0000-4000-8000-{n:012}")
}
fn w(n: u32) -> String {
    id('b', n)
}

struct Db {
    _dir: TempDir,
    root: DataRoot,
}

impl Db {
    /// Dashboards D1 (Home) and D2 (Second), no widget.
    fn new() -> Self {
        let dir = TempDir::new().expect("tmp");
        let root = DataRoot::new(dir.path().to_path_buf());
        make_database(&root.db(), supported_schema_version(), true);
        let db = Self { _dir: dir, root };
        db.exec(
            "INSERT INTO dashboards (id, name, sort_order, created_at, updated_at) VALUES (?1, 'Second', 1, ?2, ?2)",
            &[D2, AT],
        );
        db
    }

    fn connect(&self) -> SqliteConnection {
        let options = SqliteConnectOptions::new()
            .filename(self.root.db())
            .foreign_keys(true);
        run(SqliteConnection::connect_with(&options)).expect("connect")
    }

    fn exec(&self, sql: &str, binds: &[&str]) {
        let mut conn = self.connect();
        let mut query = sqlx::query(sqlx::AssertSqlSafe(sql.to_string()));
        for bind in binds {
            query = query.bind(*bind);
        }
        run(query.execute(&mut conn)).expect(sql);
        run(conn.close()).expect("close");
    }

    fn text(&self, sql: &str, binds: &[&str]) -> String {
        let mut conn = self.connect();
        let mut query = sqlx::query_scalar::<_, String>(sqlx::AssertSqlSafe(sql.to_string()));
        for bind in binds {
            query = query.bind(*bind);
        }
        let value = run(query.fetch_one(&mut conn)).expect(sql);
        run(conn.close()).expect("close");
        value
    }

    fn number(&self, sql: &str) -> i64 {
        let mut conn = self.connect();
        let value = run(
            sqlx::query_scalar::<_, i64>(sqlx::AssertSqlSafe(sql.to_string())).fetch_one(&mut conn),
        )
        .expect(sql);
        run(conn.close()).expect("close");
        value
    }

    fn count(&self, table: &str) -> i64 {
        self.number(&format!("SELECT COUNT(*) FROM {table}"))
    }

    /// `marker` goes into the configuration: it recognises the widget after an id change.
    fn widget(&self, widget: &str, dashboard: &str, kind: &str, marker: &str) {
        let config = format!("{{\"m\":\"{marker}\"}}");
        self.exec(
            "INSERT INTO widget_instances (id, dashboard_id, widget_type, grid_x, grid_y, grid_w, grid_h, config, config_version, created_at, updated_at) VALUES (?1, ?2, ?3, 1, 2, 3, 4, ?4, 1, ?5, ?5)",
            &[widget, dashboard, kind, &config, AT],
        );
    }

    /// A Notes widget with its note.
    fn notes_widget(&self, n: u32, dashboard: &str) {
        self.widget(&w(n), dashboard, "notes", &format!("m{n}"));
        self.exec(
            "INSERT INTO notes (id, widget_instance_id, title, body, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            &[&id('a', n), &w(n), &format!("title {n}"), &format!("body {n}"), AT],
        );
    }

    /// A Tasks widget with its list and one task.
    fn todo_widget(&self, n: u32, dashboard: &str) {
        self.widget(&w(n), dashboard, "todo", &format!("m{n}"));
        self.exec(
            "INSERT INTO todo_lists (id, widget_instance_id, name, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
            &[&id('c', n), &w(n), &format!("list {n}"), AT],
        );
        self.exec(
            "INSERT INTO todos (id, list_id, title, due_on, sort_order, description, important, created_at, updated_at) VALUES (?1, ?2, ?3, '2026-11-02', 0, 'details', 1, ?4, ?4)",
            &[&id('d', n), &id('c', n), &format!("task {n}"), AT],
        );
    }

    /// Puts elements in the trash, as the trash commands will.
    fn trash(&self, group: u32, table: &str, element: &str) {
        let group = id('e', group);
        self.exec(
            "INSERT OR IGNORE INTO trash_groups (id, origin, deleted_at, purge_after, created_at, updated_at) VALUES (?1, 'widget', ?2, '2026-11-19T08:00:00.000Z', ?2, ?2)",
            &[&group, AT],
        );
        self.exec(
            &format!("UPDATE {table} SET trash_group_id = ?1 WHERE id = ?2"),
            &[&group, element],
        );
    }

    fn ctx(&self) -> DataCtx {
        DataCtx {
            db: self.root.db(),
            clock: Arc::new(clock()),
            busy_timeout: Duration::from_secs(1),
            writes_allowed: true,
        }
    }

    /// `trash_restore` on every group. A widget whose dashboard is in another group is refused
    /// until that one is back.
    fn restore_all(&self) {
        let ctx = self.ctx();
        let mut left: Vec<String> = run(list_trash(&ctx))
            .expect("list")
            .into_iter()
            .map(|g| g.id)
            .collect();
        while !left.is_empty() {
            let before = left.len();
            left.retain(
                |group| match run(restore_group(&ctx, group, &[], &[], None)) {
                    Ok(_) => false,
                    Err(DataError::Conflict) => true,
                    Err(error) => panic!("restore: {error:?}"),
                },
            );
            assert!(left.len() < before, "no group can be restored");
        }
    }

    /// Every row of a table, by id (settings: by key), every column.
    fn rows(&self, table: &str) -> BTreeMap<String, Value> {
        let key = if table == "settings" { "key" } else { "id" };
        let mut conn = self.connect();
        let columns: Vec<String> = run(sqlx::query_scalar(
            "SELECT name FROM pragma_table_info(?1) ORDER BY cid",
        )
        .bind(table)
        .fetch_all(&mut conn))
        .expect("columns");
        run(conn.close()).expect("close");
        let pairs: Vec<String> = columns.iter().map(|c| format!("'{c}', {c}")).collect();
        let all = self.text(
            &format!(
                "SELECT json_group_array(json_object({})) FROM {table}",
                pairs.join(", ")
            ),
            &[],
        );
        let rows: Vec<Value> = serde_json::from_str(&all).expect("rows");
        rows.into_iter()
            .map(|r| (r[key].as_str().expect("key").to_owned(), r))
            .collect()
    }

    fn dump(&self) -> Vec<BTreeMap<String, Value>> {
        [
            "settings",
            "trash_groups",
            "dashboards",
            "widget_instances",
            "notes",
            "todo_lists",
            "todos",
        ]
        .into_iter()
        .map(|t| self.rows(t))
        .collect()
    }

    /// Notes, lists and tasks, every column, the owning widget replaced by its marker (so that
    /// an id change that follows the widget does not show).
    fn content(&self) -> Vec<BTreeMap<String, Value>> {
        let widgets = self.rows("widget_instances");
        ["notes", "todo_lists", "todos"]
            .into_iter()
            .map(|table| {
                let mut rows = self.rows(table);
                for row in rows.values_mut() {
                    if let Some(owner) = row.get("widget_instance_id").and_then(Value::as_str) {
                        row["widget_instance_id"] = widgets[owner]["config"].clone();
                    }
                }
                rows
            })
            .collect()
    }

    /// The widgets without their ids, by marker: grid, type, dates and dashboard name.
    fn widgets_by_marker(&self) -> BTreeMap<String, Value> {
        let dashboards = self.rows("dashboards");
        self.rows("widget_instances")
            .into_values()
            .map(|mut row| {
                let dashboard = row["dashboard_id"].as_str().expect("dashboard").to_owned();
                row["dashboard_id"] = dashboards[&dashboard]["name"].clone();
                row.as_object_mut().expect("object").remove("id");
                (row["config"].as_str().expect("config").to_owned(), row)
            })
            .collect()
    }

    fn group_of(&self, table: &str, marker_or_id: &str) -> Option<String> {
        let column = if table == "widget_instances" {
            "config"
        } else {
            "name"
        };
        let value = if table == "widget_instances" {
            format!("{{\"m\":\"{marker_or_id}\"}}")
        } else {
            marker_or_id.to_owned()
        };
        let group = self.text(
            &format!("SELECT IFNULL(trash_group_id, '') FROM {table} WHERE {column} = ?1"),
            &[&value],
        );
        (!group.is_empty()).then_some(group)
    }

    fn visible_widgets(&self) -> Vec<String> {
        let all = self.text("SELECT json_group_array(id) FROM live_widgets", &[]);
        let mut ids: Vec<String> = serde_json::from_str(&all).expect("ids");
        ids.sort();
        ids
    }

    fn apply(&self, plan: &ConfigImportPlan) -> Result<ImportOutcome, BackupError> {
        run(apply_config_import(&self.root, &clock(), plan))
    }

    fn write(&self, plan: &ConfigImportPlan) -> Result<ImportOutcome, BackupError> {
        run(write_plan(
            &self.root.db(),
            plan,
            clock().now(),
            Duration::from_secs(1),
        ))
    }

    fn assert_sound(&self) {
        assert_eq!(
            self.number("SELECT COUNT(*) FROM pragma_foreign_key_check"),
            0
        );
        assert_eq!(self.text("SELECT * FROM pragma_integrity_check", &[]), "ok");
    }

    fn archives(&self) -> usize {
        fs::read_dir(self.root.backups()).map_or(0, |rd| {
            rd.filter_map(Result::ok)
                .filter(|e| e.file_name().to_string_lossy().ends_with("-pre-import.zip"))
                .count()
        })
    }
}

fn clock() -> FixedClock {
    FixedClock::new(parse_instant(NOW).expect("instant"))
}

fn item(widget: &str, kind: &str, marker: &str) -> Value {
    json!({"id": widget, "widgetType": kind, "grid": {"x": 0, "y": 0, "w": 2, "h": 2},
           "config": format!("{{\"m\":\"{marker}\"}}"), "configVersion": 1})
}

/// Dashboards as `(id, name, widgets)`.
fn plan(dashboards: &[(&str, &str, Vec<Value>)]) -> ConfigImportPlan {
    let dashboards: Vec<Value> = dashboards
        .iter()
        .enumerate()
        .map(|(order, (id, name, widgets))| {
            json!({"id": id, "name": name, "sortOrder": order, "icon": "th-large", "theme": "{}",
                   "themeVersion": 1, "widgets": widgets})
        })
        .collect();
    serde_json::from_value(json!({"dashboards": dashboards, "settings": []})).expect("plan")
}

/// Everything `before` held is visible again and unchanged.
fn assert_all_restored(
    db: &Db,
    widgets: &BTreeMap<String, Value>,
    content: &[BTreeMap<String, Value>],
) {
    db.restore_all();
    db.assert_sound();
    let now = db.widgets_by_marker();
    for (marker, row) in widgets {
        let mut expected = row.clone();
        let restored = &now[marker];
        // Only the marks were cleared, and `restore_all` cleared them.
        expected["trash_group_id"] = Value::Null;
        assert_eq!(restored, &expected, "{marker}");
    }
    assert_eq!(db.content(), content);
    assert_eq!(db.count("live_widgets"), db.count("widget_instances"));
    assert_eq!(db.count("live_dashboards"), db.count("dashboards"));
    for table in ["notes", "todo_lists", "todos"] {
        assert_eq!(
            db.count(&format!("live_{table}")),
            db.count(table),
            "{table}"
        );
    }
}

#[test]
fn an_import_that_replaces_nothing_leaves_no_group() {
    let db = Db::new();
    db.notes_widget(1, D1);
    db.todo_widget(2, D2);
    let out = db
        .apply(&plan(&[
            (D1, "Home", vec![item(&w(1), "notes", "m1")]),
            (D2, "Second", vec![item(&w(2), "todo", "m2")]),
        ]))
        .expect("apply");
    assert_eq!((out.trash_group_id, out.trashed), (None, 0));
    assert_eq!(db.count("trash_groups"), 0);
}

#[test]
fn everything_replaced_is_one_group_and_comes_back() {
    let db = Db::new();
    db.notes_widget(1, D1); // removed
    db.todo_widget(2, D1); // kept
    db.notes_widget(3, D1); // changes type
    db.notes_widget(4, D2); // on the removed dashboard
    db.todo_widget(5, D2);
    db.notes_widget(6, D1); // already in the trash, its id is reused
    db.trash(1, "widget_instances", &w(6));
    let (mut widgets, content) = (db.widgets_by_marker(), db.content());

    let out = db
        .apply(&plan(&[(
            D1,
            "Home",
            vec![
                item(&w(2), "todo", "m2"),
                item(&w(3), "clock", "n3"),
                item(&w(6), "todo", "n6"),
            ],
        )]))
        .expect("apply");

    // W1, the old W3 and D2; the widgets inside D2 are not counted.
    assert_eq!(out.trashed, 3);
    let group = out.trash_group_id.expect("group");
    assert!(is_uuid_shape(&group));
    assert_eq!(db.count("trash_groups"), 2);
    assert_eq!(
        db.rows("trash_groups")[&group],
        json!({"id": group, "origin": "import", "deleted_at": NOW,
               "purge_after": "2026-11-21T09:30:00.500Z", "created_at": NOW, "updated_at": NOW})
    );
    assert_eq!(db.group_of("widget_instances", "m1"), Some(group.clone()));
    assert_eq!(db.group_of("widget_instances", "m3"), Some(group.clone()));
    assert_eq!(db.group_of("dashboards", "Second"), Some(group));
    assert_eq!(db.group_of("widget_instances", "m4"), None);
    assert_eq!(db.group_of("widget_instances", "m5"), None);
    assert_eq!(db.group_of("widget_instances", "m6"), Some(id('e', 1)));
    assert_eq!(db.visible_widgets(), [w(2), w(3), w(6)]);
    // Marked elements keep their dates.
    assert_eq!(
        db.number(&format!(
            "SELECT COUNT(*) FROM widget_instances WHERE trash_group_id IS NOT NULL AND updated_at <> '{AT}'"
        )),
        0
    );
    assert_eq!(
        db.text(
            "SELECT updated_at FROM dashboards WHERE name = 'Second'",
            &[]
        ),
        AT
    );
    db.assert_sound();
    // The kept widget takes the grid of the file: it was not replaced, nothing to restore.
    widgets.remove("{\"m\":\"m2\"}");
    assert_all_restored(&db, &widgets, &content);
}

/// CA-18 and CA-21: trashed elements whose ids come back keep their data.
#[test]
fn reused_ids_of_trashed_elements_leave_their_data_behind() {
    let db = Db::new();
    db.notes_widget(1, D1);
    db.todo_widget(2, D1);
    db.todo_widget(3, D2);
    db.trash(1, "widget_instances", &w(1));
    db.trash(2, "widget_instances", &w(2));
    db.trash(3, "dashboards", D2);
    let (widgets, content) = (db.widgets_by_marker(), db.content());

    let out = db
        .apply(&plan(&[
            (
                D1,
                "Home",
                vec![item(&w(1), "notes", "n1"), item(&w(2), "todo", "n2")],
            ),
            (D2, "Imported", vec![]),
        ]))
        .expect("apply");

    assert_eq!((out.trash_group_id, out.trashed), (None, 0));
    assert_eq!(db.visible_widgets(), [w(1), w(2)]);
    // The imported widgets own nothing: the note named by the imported configuration stays
    // with the widget in the trash.
    for table in ["live_notes", "live_todo_lists", "live_todos"] {
        assert_eq!(db.count(table), 0, "{table}");
    }
    assert_ne!(db.text("SELECT widget_instance_id FROM notes", &[]), w(1));
    for (marker, group) in [("m1", 1), ("m2", 2)] {
        assert_eq!(
            db.group_of("widget_instances", marker),
            Some(id('e', group))
        );
    }
    assert_eq!(db.group_of("dashboards", "Second"), Some(id('e', 3)));
    let imported_widgets = db.widgets_by_marker();
    let imported_dashboard = db.rows("dashboards")[D2].clone();
    db.assert_sound();

    assert_all_restored(&db, &widgets, &content);
    for marker in ["{\"m\":\"n1\"}", "{\"m\":\"n2\"}"] {
        assert_eq!(db.widgets_by_marker()[marker], imported_widgets[marker]);
    }
    assert_eq!(db.rows("dashboards")[D2], imported_dashboard);
}

#[test]
fn a_reused_trashed_dashboard_and_its_widgets_come_back_apart() {
    let db = Db::new();
    db.notes_widget(1, D2);
    db.todo_widget(2, D2);
    db.trash(1, "dashboards", D2);
    let (widgets, content) = (db.widgets_by_marker(), db.content());

    db.apply(&plan(&[
        (D1, "Home", vec![]),
        (
            D2,
            "Imported",
            vec![item(&w(1), "notes", "n1"), item(&w(2), "todo", "n2")],
        ),
    ]))
    .expect("apply");

    assert_eq!(db.visible_widgets(), [w(1), w(2)]);
    assert_eq!(db.count("live_notes") + db.count("live_todos"), 0);
    assert_eq!(db.group_of("dashboards", "Second"), Some(id('e', 1)));
    db.assert_sound();
    assert_all_restored(&db, &widgets, &content);
}

/// A widget of one group inside a dashboard of another group.
#[test]
fn reused_ids_across_two_groups_come_back() {
    let db = Db::new();
    db.notes_widget(1, D2);
    db.todo_widget(2, D2);
    db.trash(1, "widget_instances", &w(1));
    db.trash(2, "dashboards", D2);
    let (widgets, content) = (db.widgets_by_marker(), db.content());

    db.apply(&plan(&[
        (D1, "Home", vec![item(&w(1), "notes", "n1")]),
        (D2, "Imported", vec![item(&w(2), "todo", "n2")]),
    ]))
    .expect("apply");

    assert_eq!(db.visible_widgets(), [w(1), w(2)]);
    assert_eq!(db.group_of("widget_instances", "m1"), Some(id('e', 1)));
    assert_eq!(db.group_of("widget_instances", "m2"), None);
    db.assert_sound();
    assert_all_restored(&db, &widgets, &content);
}

#[test]
fn a_widget_moved_off_a_removed_dashboard_is_not_trashed() {
    let db = Db::new();
    db.notes_widget(1, D2);
    db.todo_widget(2, D2);
    let content = db.content();

    let out = db
        .apply(&plan(&[(
            D1,
            "Home",
            vec![item(&w(1), "notes", "m1"), item(&w(2), "todo", "m2")],
        )]))
        .expect("apply");

    assert_eq!(out.trashed, 1);
    assert_eq!(db.visible_widgets(), [w(1), w(2)]);
    assert_eq!(db.content(), content);
    db.restore_all();
    assert_eq!(db.count("live_dashboards"), 2);
    assert_eq!(
        db.number(&format!(
            "SELECT COUNT(*) FROM live_widgets WHERE dashboard_id = '{D1}'"
        )),
        2
    );
}

#[test]
fn a_type_change_on_a_removed_dashboard_follows_that_dashboard() {
    let db = Db::new();
    db.notes_widget(1, D2);
    let (widgets, content) = (db.widgets_by_marker(), db.content());

    let out = db
        .apply(&plan(&[(D1, "Home", vec![item(&w(1), "clock", "n1")])]))
        .expect("apply");

    // Only the dashboard: the old widget is hidden with it, unmarked.
    assert_eq!(out.trashed, 1);
    assert_eq!(db.group_of("widget_instances", "m1"), None);
    assert_eq!(db.visible_widgets(), [w(1)]);
    assert_eq!(db.count("live_notes"), 0);
    db.assert_sound();
    assert_all_restored(&db, &widgets, &content);
}

/// CA-10: a failure after ids were changed or elements marked leaves nothing behind.
#[test]
fn a_failed_import_leaves_neither_import_nor_group() {
    let db = Db::new();
    db.notes_widget(1, D1);
    db.notes_widget(2, D1);
    db.todo_widget(3, D2);
    db.notes_widget(4, D1);
    db.trash(1, "widget_instances", &w(4));
    let before = db.dump();
    let base = plan(&[(
        D1,
        "Renamed",
        vec![item(&w(2), "clock", "n2"), item(&w(4), "clock", "n4")],
    )]);
    // A widget refused by a CHECK (step 4), then a setting refused after the marking (step 6).
    let mut bad_widget = base.clone();
    bad_widget.dashboards[0].widgets[1].grid.w = 0;
    let mut bad_setting = base.clone();
    bad_setting.settings = vec![PlanSetting {
        key: "theme".into(),
        value: "not json".into(),
    }];
    for plan in [bad_widget, bad_setting] {
        assert_eq!(
            db.write(&plan),
            Err(BackupError::InvalidImport {
                problem: ImportProblem::Constraint
            })
        );
        assert_eq!(db.dump(), before);
    }
    db.write(&base).expect("the plan itself is fine");
}

/// Step 8: whatever hides an element of the file cancels the import.
#[test]
fn a_hidden_element_of_the_file_cancels_the_import() {
    let db = Db::new();
    db.notes_widget(1, D2);
    db.exec(
        "CREATE TRIGGER hide AFTER INSERT ON settings BEGIN UPDATE dashboards SET trash_group_id = (SELECT id FROM trash_groups LIMIT 1); END",
        &[],
    );
    let before = db.dump();
    let mut p = plan(&[(D1, "Home", vec![])]);
    p.settings = vec![PlanSetting {
        key: "locale".into(),
        value: "\"fr\"".into(),
    }];
    assert_eq!(
        db.write(&p),
        Err(BackupError::InvalidImport {
            problem: ImportProblem::Constraint
        })
    );
    assert_eq!(db.dump(), before);
}

/// CA-23, import part: no limit on the number of groups.
#[test]
fn an_import_still_works_with_more_than_500_groups_in_the_trash() {
    let db = Db::new();
    db.notes_widget(1, D2);
    db.exec(
        &format!(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 600) \
INSERT INTO trash_groups (id, origin, deleted_at, purge_after, created_at, updated_at) \
SELECT printf('f0000000-0000-4000-8000-%012d', i), 'widget', '{AT}', '2026-11-19T08:00:00.000Z', '{AT}', '{AT}' FROM n"
        ),
        &[],
    );
    let p = plan(&[(D1, "Home", vec![])]);
    assert_eq!(db.apply(&p).expect("import").trashed, 1);
    assert_eq!(db.count("trash_groups"), 601);
    assert_eq!(db.archives(), 1);
}

/// SQLite with sqlx: a forgotten child is refused at COMMIT and the pragma falls back by itself.
#[test]
fn a_forgotten_child_is_refused_at_commit() {
    let db = Db::new();
    db.notes_widget(1, D1);
    db.exec(
        "INSERT INTO todo_lists (id, widget_instance_id, name, created_at, updated_at) VALUES (?1, ?2, 'L', ?3, ?3)",
        &[&id('c', 1), &w(1), AT],
    );
    let before = db.dump();
    let forgetful = IdChange {
        table: WIDGET_ID_CHANGE.table,
        own: WIDGET_ID_CHANGE.own,
        children: &WIDGET_ID_CHANGE.children[..1],
    };
    let mut conn = db.connect();
    run(async {
        let deferred = "PRAGMA defer_foreign_keys";
        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await.expect("begin");
        change_id(&mut tx, &forgetful, &w(1)).await.expect("update");
        let error = tx.commit().await.expect_err("commit must fail");
        let code = error.as_database_error().and_then(|d| d.code());
        assert_eq!(code.as_deref(), Some("787"));
        sqlx::query("ROLLBACK").execute(&mut conn).await.ok();
        let value: i64 = sqlx::query_scalar(deferred)
            .fetch_one(&mut conn)
            .await
            .expect("pragma");
        assert_eq!(value, 0, "after a refused commit");

        let mut tx = conn.begin_with("BEGIN IMMEDIATE").await.expect("begin");
        let new = change_id(&mut tx, &WIDGET_ID_CHANGE, &w(1))
            .await
            .expect("update");
        assert!(is_uuid_shape(&new));
        assert_eq!(&new[14..15], "4");
        tx.commit().await.expect("commit");
        let value: i64 = sqlx::query_scalar(deferred)
            .fetch_one(&mut conn)
            .await
            .expect("pragma");
        assert_eq!(value, 0, "after a commit");
        // Immediate again: the faulty statement itself fails.
        sqlx::query("UPDATE notes SET widget_instance_id = 'b9999999-0000-4000-8000-000000000000'")
            .execute(&mut conn)
            .await
            .expect_err("immediate check");
    });
    run(conn.close()).expect("close");
    db.assert_sound();
    assert_ne!(db.dump(), before);
}

/// `(parent, table, column, referenced column)` of the schema that no [`IdChange`] handles, and
/// the handled children the schema does not have.
fn unhandled_references(db: &Db) -> Vec<(String, String, String, String)> {
    let all = db.text(
        "SELECT json_group_array(json_array(f.\"table\", m.name, f.\"from\", f.\"to\")) \
FROM sqlite_master m, pragma_foreign_key_list(m.name) f \
WHERE m.type = 'table' AND lower(f.\"table\") IN ('dashboards', 'widget_instances')",
        &[],
    );
    let schema: Vec<(String, String, String, String)> = serde_json::from_str(&all).expect("keys");
    let handled: Vec<(String, String, String, String)> = [&DASHBOARD_ID_CHANGE, &WIDGET_ID_CHANGE]
        .into_iter()
        .flat_map(|change| {
            change.children.iter().map(|(table, column, _)| {
                (
                    change.table.to_owned(),
                    (*table).to_owned(),
                    (*column).to_owned(),
                    "id".to_owned(),
                )
            })
        })
        .collect();
    let only = |a: &[(String, String, String, String)], b: &[(String, String, String, String)]| {
        a.iter()
            .filter(|x| !b.contains(x))
            .cloned()
            .collect::<Vec<_>>()
    };
    [only(&schema, &handled), only(&handled, &schema)].concat()
}

/// T-P4: a table that references a widget or a dashboard cannot be forgotten.
#[test]
fn every_reference_to_an_id_is_handled_by_the_id_change() {
    let db = Db::new();
    assert_eq!(unhandled_references(&db), []);
    for change in [&DASHBOARD_ID_CHANGE, &WIDGET_ID_CHANGE] {
        for (table, column, sql) in change.children {
            assert_eq!(
                *sql,
                format!("UPDATE {table} SET {column} = ?2 WHERE {column} = ?1")
            );
        }
    }
    db.exec(
        "CREATE TABLE widget_images (id TEXT PRIMARY KEY, widget_id TEXT REFERENCES widget_instances (id))",
        &[],
    );
    assert_eq!(
        unhandled_references(&db),
        [(
            "widget_instances".to_owned(),
            "widget_images".to_owned(),
            "widget_id".to_owned(),
            "id".to_owned()
        )]
    );
}

/// M1: the refusal of a deferred foreign key at COMMIT is an import problem. The extra table
/// references `(id, created_at)`: a plain reference to `id` would be satisfied again by the widget
/// the file puts back under the old id, and only the T-P4 guard protects that case.
#[test]
fn a_reference_left_behind_is_refused_at_commit_as_a_constraint() {
    let db = Db::new();
    db.notes_widget(1, D1);
    db.exec(
        "CREATE UNIQUE INDEX widget_birth ON widget_instances (id, created_at)",
        &[],
    );
    db.exec(
        "CREATE TABLE widget_extra (widget_id TEXT, born TEXT, FOREIGN KEY (widget_id, born) REFERENCES widget_instances (id, created_at))",
        &[],
    );
    db.exec("INSERT INTO widget_extra VALUES (?1, ?2)", &[&w(1), AT]);
    let before = db.dump();
    assert_eq!(
        db.write(&plan(&[(D1, "Home", vec![item(&w(1), "clock", "n1")])])),
        Err(BackupError::InvalidImport {
            problem: ImportProblem::Constraint
        })
    );
    assert_eq!(db.dump(), before);
}

#[test]
fn a_detached_widget_stays_detached_when_its_id_is_reused() {
    let db = Db::new();
    db.notes_widget(1, D1);
    db.trash(1, "widget_instances", &w(1));
    db.exec("UPDATE widget_instances SET trash_detached = 1", &[]);

    db.apply(&plan(&[(D1, "Home", vec![item(&w(1), "notes", "n1")])]))
        .expect("apply");

    assert_eq!(
        db.number("SELECT trash_detached FROM widget_instances WHERE config = '{\"m\":\"m1\"}'"),
        1
    );
    assert_eq!(db.group_of("widget_instances", "m1"), Some(id('e', 1)));
}

#[test]
fn widgets_swapped_between_two_kept_dashboards_are_not_trashed() {
    let db = Db::new();
    db.notes_widget(1, D1);
    db.todo_widget(2, D2);
    let content = db.content();

    let out = db
        .apply(&plan(&[
            (D1, "Home", vec![item(&w(2), "todo", "m2")]),
            (D2, "Second", vec![item(&w(1), "notes", "m1")]),
        ]))
        .expect("apply");

    assert_eq!((out.trash_group_id, out.trashed), (None, 0));
    assert_eq!(db.content(), content);
    for (widget, dashboard) in [(1, D2), (2, D1)] {
        assert_eq!(
            db.text(
                "SELECT dashboard_id FROM live_widgets WHERE id = ?1",
                &[&w(widget)]
            ),
            dashboard
        );
    }
}

/// Export, delete the widget, import, write a note, import again: the command still gives the note
/// of the imported widget, and the old note comes back with the restored widget.
#[test]
fn a_second_import_keeps_the_note_of_the_imported_widget() {
    let db = Db::new();
    db.notes_widget(1, D1);
    let exported = plan(&[(D1, "Home", vec![item(&w(1), "notes", "m1")])]);
    let ctx = db.ctx();
    let note_of = |widget: &str| -> Option<NoteDto> {
        run(get_note_for_widget(&ctx, widget)).expect("note_for_widget")
    };
    assert_eq!(note_of(&w(1)).map(|n| n.id), Some(id('a', 1)));
    for unknown in [w(99), "../etc".to_owned()] {
        assert_eq!(note_of(&unknown), None, "{unknown}");
    }
    db.trash(1, "widget_instances", &w(1));
    assert_eq!(note_of(&w(1)), None, "trashed widget");

    db.apply(&exported).expect("first import");
    assert_eq!(note_of(&w(1)), None, "the imported widget owns no note");
    let created = run(create_note(
        &ctx,
        &NoteNewDto {
            id: id('a', 2),
            widget_instance_id: Some(w(1)),
            title: "new".to_owned(),
            body: String::new(),
        },
    ))
    .expect("create");
    // `write`: a second `pre-import` archive at the same fixed instant would collide.
    db.write(&exported).expect("second import");
    assert_eq!(note_of(&w(1)), Some(created));

    let old = db.text(
        "SELECT widget_instance_id FROM notes WHERE id = ?1",
        &[&id('a', 1)],
    );
    assert_eq!(note_of(&old), None);
    db.restore_all();
    assert_eq!(note_of(&old).map(|n| n.id), Some(id('a', 1)));
    db.trash(2, "dashboards", D1);
    assert_eq!(note_of(&old), None, "trashed dashboard");
}

/// A dashboard removed, a widget removed, one changing type, an id taken back from the trash:
/// what the import leaves is listed and restored by the trash commands.
#[test]
fn an_import_group_is_listed_and_restored_by_the_trash_commands() {
    let db = Db::new();
    db.notes_widget(1, D1); // removed
    db.notes_widget(3, D1); // changes type
    db.todo_widget(5, D2); // on the removed dashboard
    db.notes_widget(6, D1); // already in the trash, its id is reused
    db.trash(1, "widget_instances", &w(6));
    let (widgets, content) = (db.widgets_by_marker(), db.content());

    let group = db
        .apply(&plan(&[(
            D1,
            "Home",
            vec![item(&w(3), "clock", "n3"), item(&w(6), "todo", "n6")],
        )]))
        .expect("apply")
        .trash_group_id
        .expect("group");
    let imported = db.widgets_by_marker();

    let ctx = db.ctx();
    let listed = run(list_trash(&ctx)).expect("list");
    let entry = listed.iter().find(|g| g.id == group).expect("listed");
    assert_eq!(entry.origin, TrashOrigin::Import);
    assert_eq!(entry.purge_after, "2026-11-21T09:30:00.500Z");
    assert_eq!(entry.dashboards.len(), 1);
    assert_eq!(entry.dashboards[0].id, D2);
    assert_eq!(entry.dashboards[0].widget_count, 1);
    let mut kinds: Vec<&str> = entry
        .widgets
        .iter()
        .map(|w| w.widget_type.as_str())
        .collect();
    kinds.sort_unstable();
    assert_eq!(kinds, ["notes", "notes"]);

    let restored = run(restore_group(&ctx, &group, &[], &[], None)).expect("restore");
    assert_eq!((restored.dashboards.len(), restored.widgets.len()), (1, 2));
    db.assert_sound();
    let now = db.widgets_by_marker();
    for marker in ["m1", "m3", "m5"] {
        let marker = format!("{{\"m\":\"{marker}\"}}");
        assert_eq!(now[&marker], widgets[&marker], "{marker}");
    }
    for marker in ["{\"m\":\"n3\"}", "{\"m\":\"n6\"}"] {
        assert_eq!(now[marker], imported[marker], "{marker}");
    }
    assert_eq!(db.content(), content);

    // The widget trashed before the import comes back with its own group.
    db.restore_all();
    assert_eq!(db.count("live_widgets"), db.count("widget_instances"));
    assert_eq!(db.count("live_notes"), db.count("notes"));
    assert_eq!(db.count("trash_groups"), 0);
}

/// D2 holds a widget trashed on its own and another one; the import removes D2.
fn removed_dashboard_with_a_trashed_widget() -> (Db, String) {
    let db = Db::new();
    db.notes_widget(1, D2);
    db.todo_widget(2, D2);
    db.trash(1, "widget_instances", &w(1));
    let group = db
        .apply(&plan(&[(D1, "Home", vec![])]))
        .expect("apply")
        .trash_group_id
        .expect("group");
    (db, group)
}

fn assert_only_the_trashed_widget_survived(db: &Db) {
    db.assert_sound();
    assert_eq!(db.count("dashboards"), 1);
    assert_eq!(db.count("widget_instances"), 1);
    assert_eq!(db.count("todo_lists") + db.count("todos"), 0);
    assert_eq!(
        db.text(
            "SELECT id || dashboard_id || trash_detached FROM widget_instances",
            &[]
        ),
        format!("{}{D1}1", w(1))
    );
    assert_eq!(db.text("SELECT body FROM notes", &[]), "body 1");
}

#[test]
fn erasing_an_import_group_keeps_a_widget_trashed_on_its_own() {
    let (db, group) = removed_dashboard_with_a_trashed_widget();
    let ctx = db.ctx();
    assert_eq!(
        run(erase_groups(
            &ctx,
            Selection::Ids(std::slice::from_ref(&group))
        )),
        Ok(1)
    );
    assert_only_the_trashed_widget_survived(&db);

    let placement = TrashPlacementDto {
        widget_id: w(1),
        dashboard_id: D1.to_owned(),
        grid: GridDto {
            x: 0,
            y: 0,
            w: 2,
            h: 2,
        },
    };
    run(restore_group(&ctx, &id('e', 1), &[placement], &[], None)).expect("restore");
    assert_eq!(db.count("live_notes"), 1);
}

#[test]
fn an_import_group_can_be_purged() {
    let (db, group) = removed_dashboard_with_a_trashed_widget();
    let root = DataRoot::new(db._dir.path().to_path_buf());
    let state = BackupState::new(root, Arc::new(clock()), None);
    assert_eq!(run(purge_trash(&state, &[group])), Ok(1));
    assert_only_the_trashed_widget_survived(&db);
}

/// Spec trash 6.3: a widget without room is stored just under the grid, and an import keeps it.
#[test]
fn a_rect_under_the_grid_passes_the_import() {
    let db = Db::new();
    let mut parked = item(WIDGET_UNDER_GRID, "notes", "parked");
    parked["grid"] = json!({"x": 4, "y": 8, "w": 4, "h": 4});
    db.apply(&plan(&[(D1, "Home", vec![parked])]))
        .expect("import");
    assert_eq!(db.number("SELECT grid_y FROM live_widgets"), 8);
}

const WIDGET_UNDER_GRID: &str = "aaaaaaaa-0000-4000-8000-000000000001";

/// CA-21: a file replaces a Notes widget by another one naming the same note.
#[test]
fn a_replaced_notes_widget_keeps_its_note_once_restored() {
    let db = Db::new();
    db.notes_widget(1, D1);
    let note = id('a', 1);
    let notes_before = db.count("notes");
    let mut replacement = item(&w(9), "notes", "n9");
    replacement["config"] = json!(format!("{{\"noteId\":\"{note}\"}}"));

    let out = db
        .apply(&plan(&[
            (D1, "Home", vec![replacement]),
            (D2, "Second", vec![]),
        ]))
        .expect("apply");
    assert_eq!(out.trashed, 1);
    db.restore_all();
    db.assert_sound();

    let ctx = db.ctx();
    let found = |widget: String| {
        tauri::async_runtime::block_on(get_note_for_widget(&ctx, &widget)).expect("read")
    };
    assert_eq!(db.visible_widgets(), [w(1), w(9)]);
    assert_eq!(found(w(1)).map(|n| n.body), Some("body 1".to_owned()));
    assert!(found(w(9)).is_none());
    assert_eq!(db.count("notes"), notes_before);
    assert_eq!(db.count("live_notes"), notes_before);
}

/// CA-21, the exact path: delete the widget, import the file that holds it, restore.
#[test]
fn a_deleted_notes_widget_imported_again_shows_its_note_once_restored() {
    let db = Db::new();
    db.notes_widget(1, D1);
    let note = id('a', 1);
    let mut same = item(&w(1), "notes", "x");
    same["config"] = json!(format!("{{\"noteId\":\"{note}\"}}"));
    db.exec(
        "UPDATE widget_instances SET config = ?1",
        &[same["config"].as_str().unwrap()],
    );
    let notes_before = db.rows("notes")[&note]["body"].clone();
    db.trash(1, "widget_instances", &w(1));
    let out = db
        .apply(&plan(&[(D1, "Home", vec![same]), (D2, "Second", vec![])]))
        .expect("apply");
    assert_eq!(out.trashed, 0);
    db.restore_all();
    db.assert_sound();
    let ctx = db.ctx();
    let visible = db.visible_widgets();
    assert_eq!(visible.len(), 2);
    let shown: Vec<_> = visible
        .iter()
        .filter_map(|v| tauri::async_runtime::block_on(get_note_for_widget(&ctx, v)).expect("read"))
        .collect();
    assert_eq!(shown.len(), 1);
    assert_eq!(json!(shown[0].body), notes_before);
    assert!(
        tauri::async_runtime::block_on(get_note_for_widget(&ctx, &w(1)))
            .unwrap()
            .is_none()
    );
    assert_eq!(db.count("live_notes"), 1);
}
