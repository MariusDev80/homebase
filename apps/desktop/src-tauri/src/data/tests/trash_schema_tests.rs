//! Migration V15 (spec trash 3.1 and 3.2), applied over a version 14 database holding rows.

use super::support::{uid, Fixture, T0};
use crate::backup::test_support::{make_database, run};
use crate::data::{DataCtx, BUSY_TIMEOUT};
use crate::time::clock::FixedClock;
use crate::time::formats::parse_instant;
use std::sync::Arc;
use tempfile::TempDir;

const AT_END: &str = "2026-01-31T00:00:00.000Z";

/// A version 14 database with a dashboard, a widget, a note, a list and a todo, then V15.
fn migrated() -> Fixture {
    let dir = TempDir::new().expect("dir");
    let db = dir.path().join("homebase.db");
    make_database(&db, 14, false);
    let clock = Arc::new(FixedClock::new(parse_instant(T0).expect("instant")));
    let f = Fixture {
        ctx: DataCtx {
            db,
            clock: clock.clone(),
            busy_timeout: BUSY_TIMEOUT,
            writes_allowed: true,
        },
        dir,
        clock,
    };
    f.instance(10);
    f.exec(&format!(
        "INSERT INTO notes (id, widget_instance_id, title, body, created_at, updated_at)
           VALUES ('{note}', '{w}', 't', 'b', '{T0}', '{T0}');
         INSERT INTO todo_lists (id, widget_instance_id, name, created_at, updated_at)
           VALUES ('{list}', '{w}', 'l', '{T0}', '{T0}');
         INSERT INTO todos (id, list_id, title, sort_order, created_at, updated_at)
           VALUES ('{todo}', '{list}', 'x', 0, '{T0}', '{T0}')",
        note = uid(1),
        list = uid(2),
        todo = uid(3),
        w = uid(10),
    ));
    let v15 = crate::db::migrations()
        .into_iter()
        .find(|m| m.version == 15)
        .expect("V15");
    f.exec(v15.sql);
    f
}

fn group_insert(id: &str, origin: &str, deleted: &str, purge: &str, created: &str) -> String {
    format!(
        "INSERT INTO trash_groups (id, origin, deleted_at, purge_after, created_at, updated_at)
         VALUES ('{id}', '{origin}', '{deleted}', '{purge}', '{created}', '{T0}')"
    )
}

fn group(f: &Fixture, id: u32) -> String {
    f.exec(&group_insert(&uid(id), "widget", T0, AT_END, T0));
    uid(id)
}

#[test]
fn existing_rows_stay_visible_and_untouched() {
    let f = migrated();
    for view in [
        "live_dashboards",
        "live_widgets",
        "live_notes",
        "live_todo_lists",
        "live_todos",
    ] {
        assert_eq!(
            f.scalar(&format!(
                "SELECT COUNT(*) FROM {view} WHERE updated_at = '{T0}'"
            )),
            1,
            "{view}"
        );
    }
    assert_eq!(
        f.scalar("SELECT trash_detached FROM widget_instances WHERE trash_group_id IS NULL"),
        0
    );
}

#[test]
fn checks_of_the_groups_and_of_the_detached_flag() {
    let f = migrated();
    let ok = uid(90);
    let refused = [
        ("id", group_insert("nope", "widget", T0, AT_END, T0)),
        ("empty origin", group_insert(&ok, "", T0, AT_END, T0)),
        ("origin shape", group_insert(&ok, "Widget", T0, AT_END, T0)),
        (
            "long origin",
            group_insert(&ok, &"a".repeat(33), T0, AT_END, T0),
        ),
        (
            "deleted_at",
            group_insert(&ok, "widget", "2026-01-01", AT_END, T0),
        ),
        (
            "impossible date",
            group_insert(&ok, "widget", T0, "2026-02-30T00:00:00.000Z", T0),
        ),
        (
            "out of range",
            group_insert(&ok, "widget", T0, "2200-01-02T00:00:00.000Z", T0),
        ),
        ("purge equal", group_insert(&ok, "widget", T0, T0, T0)),
        ("purge before", group_insert(&ok, "widget", AT_END, T0, T0)),
        ("created_at", group_insert(&ok, "widget", T0, AT_END, "x")),
        (
            "detached",
            "UPDATE widget_instances SET trash_detached = 2".to_owned(),
        ),
        (
            "unknown group",
            format!("UPDATE dashboards SET trash_group_id = '{ok}'"),
        ),
    ];
    // A NUL character hides the rest of the text from length() and GLOB.
    let hidden = "' || char(0) || 'X";
    for sql in [
        group_insert(&format!("{ok}{hidden}"), "widget", T0, AT_END, T0),
        group_insert(&ok, &format!("widget{hidden}"), T0, AT_END, T0),
    ] {
        assert!(f.exec_fails(&sql), "{sql}");
    }
    for (label, sql) in &refused {
        assert!(f.exec_fails(sql), "{label}");
    }
    f.exec(&group_insert(&ok, "widget", T0, AT_END, T0));
    f.exec("UPDATE widget_instances SET trash_detached = 1");
}

#[test]
fn deleting_a_group_cascades_to_its_content() {
    let f = migrated();
    let id = group(&f, 90);
    f.exec(&format!(
        "UPDATE widget_instances SET trash_group_id = '{id}'"
    ));
    f.exec("DELETE FROM trash_groups");
    for table in ["widget_instances", "notes", "todo_lists", "todos"] {
        assert_eq!(f.scalar(&format!("SELECT COUNT(*) FROM {table}")), 0);
    }
    assert_eq!(f.scalar("SELECT COUNT(*) FROM dashboards"), 1);
    let id = group(&f, 91);
    f.exec(&format!("UPDATE dashboards SET trash_group_id = '{id}'"));
    f.exec("DELETE FROM trash_groups");
    assert_eq!(f.scalar("SELECT COUNT(*) FROM dashboards"), 0);
}

/// A column added later to a table must be added to its view (read from the schema).
#[test]
fn each_view_has_the_columns_of_its_table_but_the_trash_ones() {
    let f = Fixture::create();
    for (view, table) in [
        ("live_dashboards", "dashboards"),
        ("live_widgets", "widget_instances"),
        ("live_notes", "notes"),
        ("live_todo_lists", "todo_lists"),
        ("live_todos", "todos"),
    ] {
        let columns = |of: &str| {
            f.text(&format!(
                "SELECT group_concat(name) FROM
                   (SELECT name FROM pragma_table_info('{of}')
                    WHERE name NOT IN ('trash_group_id', 'trash_detached') ORDER BY cid)"
            ))
        };
        // Same names; the view itself must not expose the trash columns.
        let exposed = f.text(&format!(
            "SELECT group_concat(name) FROM
               (SELECT name FROM pragma_table_info('{view}') ORDER BY cid)"
        ));
        assert_eq!(exposed, columns(table), "{view}");
    }
}

#[test]
fn the_views_exist_only_from_version_15() {
    let before = run(crate::backup::validate::expected_schema(14)).expect("v14");
    let after = run(crate::backup::validate::expected_schema(15)).expect("v15");
    let views = |rows: &[(String, String, String, Option<String>)]| {
        rows.iter().filter(|r| r.0 == "view").count()
    };
    assert_eq!(views(&before), 0);
    assert_eq!(views(&after), 5);
}
