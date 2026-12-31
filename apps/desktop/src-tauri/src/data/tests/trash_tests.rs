//! Trash commands and the automatic erasure (spec trash 5 and 8), with an injected clock. The
//! permanent erasure with its archive is in `backup/trash_purge_tests.rs`.

use super::support::{uid, Fixture, T0};
use crate::backup::names::BackupKind;
use crate::backup::paths::DataRoot;
use crate::backup::restore::RestoreInfo;
use crate::backup::status::{acknowledge, write_last_restore, RestoreOutcome, RestoreReport};
use crate::backup::test_support::run;
use crate::data::dashboards::*;
use crate::data::error::DataError;
use crate::data::notes::*;
use crate::data::todos::*;
use crate::data::trash::*;
use crate::data::widgets::*;
use crate::data::{MAX_DASHBOARDS, MAX_WIDGETS, MAX_WIDGETS_PER_DASHBOARD};
use crate::schedule::reminder::ReminderRow;
use crate::schedule::store;
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{Connection, SqliteConnection};
use std::fs;

const HOME: u32 = 1;
const WORK: u32 = 2;
const HOME_NOTES: u32 = 11;
const HOME_TODO: u32 = 12;
const WORK_NOTES: u32 = 21;
const WORK_TODO: u32 = 22;
const G1: u32 = 91;
const G2: u32 = 92;
const G3: u32 = 93;
const NEW: u32 = 500;

const LATER: &str = "2026-02-10T12:00:00.000Z";

fn dashboard(id: u32, name: &str) -> DashboardNewDto {
    DashboardNewDto {
        id: uid(id),
        name: name.to_owned(),
        icon: None,
        theme_json: None,
        theme_version: None,
    }
}

fn grid(x: i64, y: i64) -> GridDto {
    GridDto { x, y, w: 2, h: 2 }
}

fn widget(f: &Fixture, id: u32, home: u32, kind: &str, y: i64) {
    run(create_widget(
        &f.ctx,
        &WidgetNewDto {
            id: uid(id),
            dashboard_id: uid(home),
            widget_type: kind.to_owned(),
            grid: grid(0, y),
            config_json: "{\"a\":1}".to_owned(),
            config_version: 3,
        },
    ))
    .expect("widget");
}

fn note(f: &Fixture, id: u32, owner: u32, title: &str, body: &str) {
    run(create_note(
        &f.ctx,
        &NoteNewDto {
            id: uid(id),
            widget_instance_id: Some(uid(owner)),
            title: title.to_owned(),
            body: body.to_owned(),
        },
    ))
    .expect("note");
}

fn list(f: &Fixture, id: u32, owner: u32, todos: u32) {
    run(create_list(
        &f.ctx,
        &TodoListNewDto {
            id: uid(id),
            widget_instance_id: Some(uid(owner)),
            name: "L".to_owned(),
        },
    ))
    .expect("list");
    for k in 0..todos {
        run(create_todo(
            &f.ctx,
            &TodoNewDto {
                id: uid(id * 10 + k),
                list_id: uid(id),
                title: "t".to_owned(),
                due_on: None,
            },
        ))
        .expect("todo");
    }
}

/// Home and Work, each with a note widget and a todo widget.
fn fixture() -> Fixture {
    let f = Fixture::create();
    run(create_dashboard(&f.ctx, &dashboard(HOME, "Home"))).expect("home");
    run(create_dashboard(&f.ctx, &dashboard(WORK, "Work"))).expect("work");
    widget(&f, HOME_NOTES, HOME, "notes", 0);
    widget(&f, HOME_TODO, HOME, "todo", 2);
    widget(&f, WORK_NOTES, WORK, "notes", 0);
    widget(&f, WORK_TODO, WORK, "todo", 2);
    note(&f, 31, HOME_NOTES, "Courses", "du pain");
    note(&f, 32, WORK_NOTES, "", "projet");
    list(&f, 41, HOME_TODO, 2);
    list(&f, 42, WORK_TODO, 1);
    f
}

/// Every column of every row of the trash and of the filtered tables.
fn rows(f: &Fixture) -> String {
    [
        "trash_groups",
        "dashboards",
        "widget_instances",
        "notes",
        "todo_lists",
        "todos",
    ]
    .map(|table| {
        let columns = f.text(&format!(
            "SELECT group_concat('quote(' || name || ')', ' || '','' || ')
             FROM pragma_table_info('{table}')"
        ));
        f.text(&format!(
            "SELECT coalesce(group_concat(line, char(10)), '') FROM
               (SELECT {columns} AS line FROM {table} ORDER BY id)"
        ))
    })
    .join("\n")
}

fn trash_w(f: &Fixture, group: u32, id: u32) {
    run(trash_one_widget(&f.ctx, &uid(group), &uid(id))).expect("trash widget");
}

fn trash_d(f: &Fixture, group: u32, id: u32) {
    run(trash_one_dashboard(&f.ctx, &uid(group), &uid(id))).expect("trash dashboard");
}

fn place(widget: u32, home: u32) -> TrashPlacementDto {
    TrashPlacementDto {
        widget_id: uid(widget),
        dashboard_id: uid(home),
        grid: grid(4, 4),
    }
}

fn restore(
    f: &Fixture,
    group: u32,
    placements: &[TrashPlacementDto],
    new: Option<&DashboardNewDto>,
) -> Result<TrashRestoreResult, DataError> {
    run(restore_group(&f.ctx, &uid(group), placements, &[], new))
}

/// The refusal, after checking that not a byte nor a row changed.
fn refused(
    f: &Fixture,
    group: u32,
    placements: &[TrashPlacementDto],
    new: Option<&DashboardNewDto>,
) -> DataError {
    let bytes = fs::read(&f.ctx.db).expect("read");
    let before = rows(f);
    let error = restore(f, group, placements, new).expect_err("refused");
    assert_eq!(rows(f), before);
    assert!(fs::read(&f.ctx.db).expect("read") == bytes, "file changed");
    error
}

fn root(f: &Fixture) -> DataRoot {
    DataRoot::new(f.dir.path().to_path_buf())
}

fn count(f: &Fixture, table: &str) -> i64 {
    f.scalar(&format!("SELECT COUNT(*) FROM {table}"))
}

// ---- trashing ------------------------------------------------------------------------------

/// CA-2: trash, list, restore from another connection: every column identical.
#[test]
fn a_trashed_widget_and_dashboard_come_back_identical() {
    let f = fixture();
    let before = rows(&f);
    f.at(LATER);

    trash_w(&f, G1, HOME_NOTES);
    assert_eq!(run(get_widget(&f.ctx, &uid(HOME_NOTES))), Ok(None));
    let restored = restore(&f, G1, &[], None).expect("restore widget");
    assert!(restored.dashboards.is_empty() && restored.new_dashboard.is_none());
    assert_eq!(restored.widgets.len(), 1);
    assert_eq!(restored.widgets[0].id, uid(HOME_NOTES));
    assert_eq!(restored.widgets[0].updated_at, T0);
    assert_eq!(rows(&f), before);

    trash_d(&f, G2, WORK);
    let restored = restore(&f, G2, &[], None).expect("restore dashboard");
    assert_eq!(restored.dashboards.len(), 1);
    assert_eq!(restored.dashboards[0].id, uid(WORK));
    assert!(restored.widgets.is_empty());
    assert_eq!(rows(&f), before);
}

#[test]
fn the_group_lasts_thirty_days_and_only_the_element_is_marked() {
    let f = fixture();
    // A stale flag is rewritten.
    f.exec(&format!(
        "UPDATE widget_instances SET trash_detached = 1 WHERE id = '{}'",
        uid(HOME_NOTES)
    ));
    f.at(LATER);
    trash_w(&f, G1, HOME_NOTES);
    trash_d(&f, G2, WORK);
    let group = |column: &str| {
        f.text(&format!(
            "SELECT {column} FROM trash_groups WHERE id = '{}'",
            uid(G1)
        ))
    };
    assert_eq!(group("origin"), "widget");
    assert_eq!(group("deleted_at"), LATER);
    assert_eq!(group("purge_after"), "2026-03-12T12:00:00.000Z");
    assert_eq!(
        f.scalar("SELECT SUM(trash_detached) FROM widget_instances"),
        0
    );
    assert_eq!(
        f.scalar("SELECT COUNT(*) FROM widget_instances WHERE trash_group_id IS NOT NULL"),
        1
    );
    assert_eq!(
        f.scalar("SELECT COUNT(*) FROM dashboards WHERE trash_group_id IS NOT NULL"),
        1
    );
}

#[test]
fn trashing_is_refused_without_changing_anything() {
    let f = fixture();
    trash_w(&f, G1, HOME_NOTES);
    trash_d(&f, G2, WORK);
    let before = rows(&f);
    let widget = |group: u32, id: u32| run(trash_one_widget(&f.ctx, &uid(group), &uid(id)));
    let dash = |group: u32, id: u32| run(trash_one_dashboard(&f.ctx, &uid(group), &uid(id)));
    // Already trashed, inside a trashed dashboard, unknown.
    for id in [HOME_NOTES, WORK_TODO, NEW] {
        assert_eq!(widget(G3, id), Err(DataError::NotFound), "{id}");
    }
    assert_eq!(dash(G3, WORK), Err(DataError::NotFound));
    // CA-12: the last visible one, even with others in the trash.
    assert_eq!(dash(G3, HOME), Err(DataError::LastDashboard));
    assert_eq!(widget(G1, HOME_TODO), Err(DataError::Conflict));
    assert_eq!(
        run(trash_one_widget(&f.ctx, "x", &uid(HOME_TODO))),
        Err(DataError::invalid("groupId"))
    );
    assert_eq!(
        run(trash_one_dashboard(&f.without_disk(), &uid(G3), "x")),
        Err(DataError::invalid("id"))
    );
    assert_eq!(rows(&f), before);
}

/// CA-23: no limit on the number of groups.
#[test]
fn more_than_500_groups_still_take_one_more_and_are_listed() {
    let f = fixture();
    f.exec(&format!(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 600)
         INSERT INTO trash_groups (id, origin, deleted_at, purge_after, created_at, updated_at)
         SELECT printf('00000000-0000-4000-8000-%012x', 10000 + i), 'widget', '{T0}',
                '2026-01-31T00:00:00.000Z', '{T0}', '{T0}' FROM n"
    ));
    run(trash_one_widget(&f.ctx, &uid(G1), &uid(HOME_NOTES))).expect("widget");
    run(trash_one_dashboard(&f.ctx, &uid(G2), &uid(WORK))).expect("dashboard");
    assert_eq!(run(list_trash(&f.ctx)).expect("list").len(), 602);
}

#[test]
fn nothing_is_written_while_a_restoration_is_staged() {
    let f = fixture();
    trash_w(&f, G1, HOME_NOTES);
    let before = rows(&f);
    let ctx = f.read_only();
    assert_eq!(
        run(trash_one_widget(&ctx, &uid(G2), &uid(HOME_TODO))),
        Err(DataError::Unavailable)
    );
    assert_eq!(
        run(trash_one_dashboard(&ctx, &uid(G2), &uid(WORK))),
        Err(DataError::Unavailable)
    );
    assert_eq!(
        run(restore_group(&ctx, &uid(G1), &[], &[], None)),
        Err(DataError::Unavailable)
    );
    assert_eq!(
        run(erase_groups(&ctx, Selection::Ids(&[uid(G1)]))),
        Err(EraseError::Data(DataError::Unavailable))
    );
    f.at("2027-01-01T00:00:00.000Z");
    assert!(run(erase_expired(&ctx, &root(&f), true, None)).is_err());
    assert_eq!(rows(&f), before);
}

// ---- listing -------------------------------------------------------------------------------

#[test]
fn the_list_describes_each_group_from_the_newest() {
    let f = fixture();
    assert_eq!(run(list_trash(&f.ctx)), Ok(Vec::new()));
    trash_w(&f, G1, HOME_TODO);
    f.at("2026-01-02T00:00:00.000Z");
    trash_w(&f, G2, WORK_NOTES);
    f.at("2026-01-03T00:00:00.000Z");
    trash_d(&f, G3, WORK);

    let groups = run(list_trash(&f.ctx)).expect("list");
    let ids: Vec<&str> = groups.iter().map(|g| g.id.as_str()).collect();
    assert_eq!(ids, [uid(G3), uid(G2), uid(G1)]);

    let dashboard = &groups[0];
    assert_eq!(dashboard.origin, TrashOrigin::Dashboard);
    assert_eq!(dashboard.deleted_at, "2026-01-03T00:00:00.000Z");
    assert_eq!(dashboard.purge_after, "2026-02-02T00:00:00.000Z");
    assert!(dashboard.widgets.is_empty());
    assert_eq!(
        dashboard.dashboards,
        [TrashDashboardDto {
            id: uid(WORK),
            name: "Work".to_owned(),
            icon: "th-large".to_owned(),
            // The widget trashed on its own does not come back with it.
            widget_count: 1,
        }]
    );

    let note = &groups[1].widgets[0];
    assert_eq!(note.label.as_deref(), Some("projet"));
    assert_eq!(note.todo_count, None);
    assert_eq!(note.grid, grid(0, 0));
    assert_eq!(
        note.home,
        Some(TrashHomeDto {
            dashboard_id: uid(WORK),
            name: "Work".to_owned(),
            visible: false,
        })
    );

    let todo = &groups[2].widgets[0];
    assert_eq!(todo.widget_type, "todo");
    assert_eq!(todo.label, None);
    assert_eq!(todo.todo_count, Some(2));
    assert!(todo.home.as_ref().expect("home").visible);
}

#[test]
fn note_labels_are_one_bounded_line_of_plain_text() {
    let f = fixture();
    // Title first; then 80 characters of the body, counted in characters, not bytes.
    let body = format!("\n\t  é🎉\u{1}\r\n\r\n  {}", "ü🎉".repeat(2_000));
    run(update_note(&f.ctx, &uid(31), "  A\u{7}  titre\n ", "x")).expect("title");
    run(update_note(&f.ctx, &uid(32), " \u{2}", &body)).expect("body");
    widget(&f, 13, HOME, "notes", 6);
    note(&f, 33, 13, "", " \n\u{3} ");
    trash_w(&f, G1, HOME_NOTES);
    trash_w(&f, G2, WORK_NOTES);
    trash_w(&f, G3, 13);

    let groups = run(list_trash(&f.ctx)).expect("list");
    let label = |group: u32| {
        groups
            .iter()
            .find(|g| g.id == uid(group))
            .expect("group")
            .widgets[0]
            .label
            .clone()
    };
    assert_eq!(label(G1).as_deref(), Some("A titre"));
    let expected = format!("é🎉 {}", "ü🎉".repeat(38) + "ü");
    assert_eq!(expected.chars().count(), 80);
    assert_eq!(label(G2), Some(expected));
    assert_eq!(label(G3), None);
}

#[test]
fn note_labels_drop_invisible_and_direction_characters() {
    let f = fixture();
    let hidden = "\u{202E}\u{2066}\u{200B}\u{FEFF}";
    run(update_note(
        &f.ctx,
        &uid(31),
        &format!("{hidden}fac\u{202E}ture\u{2069}"),
        "x",
    ))
    .expect("title");
    // A title made only of them counts as empty: the body is used.
    run(update_note(
        &f.ctx,
        &uid(32),
        hidden,
        &format!("a{hidden}b\u{2028}c"),
    ))
    .expect("body");
    trash_w(&f, G1, HOME_NOTES);
    f.at(LATER);
    trash_w(&f, G2, WORK_NOTES);
    let groups = run(list_trash(&f.ctx)).expect("list");
    assert_eq!(groups[0].widgets[0].label.as_deref(), Some("ab c"));
    assert_eq!(groups[1].widgets[0].label.as_deref(), Some("facture"));
}

#[test]
fn an_unknown_stored_origin_is_corrupt_data() {
    let f = fixture();
    trash_w(&f, G1, HOME_NOTES);
    f.exec("UPDATE trash_groups SET origin = 'other'");
    assert_eq!(run(list_trash(&f.ctx)), Err(DataError::CorruptData));
}

// ---- restoring -----------------------------------------------------------------------------

#[test]
fn placements_move_the_widget_and_touch_only_it() {
    let f = fixture();
    trash_w(&f, G1, HOME_NOTES);
    f.at(LATER);
    let restored = restore(&f, G1, &[place(HOME_NOTES, WORK)], None).expect("restore");
    let widget = &restored.widgets[0];
    assert_eq!(widget.dashboard_id, uid(WORK));
    assert_eq!(widget.grid, grid(4, 4));
    assert_eq!(widget.updated_at, LATER);
    assert_eq!(count(&f, "trash_groups"), 0);
    assert_eq!(
        f.scalar(&format!(
            "SELECT COUNT(*) FROM widget_instances WHERE updated_at <> '{T0}'"
        )),
        1
    );
}

#[test]
fn a_new_dashboard_takes_the_next_rank() {
    let f = fixture();
    trash_d(&f, G1, WORK);
    trash_w(&f, G2, HOME_NOTES);
    let new = dashboard(NEW, " Retour ");
    let restored = restore(&f, G2, &[place(HOME_NOTES, NEW)], Some(&new)).expect("restore");
    let created = restored.new_dashboard.expect("new");
    assert_eq!(created.name, "Retour");
    assert_eq!(created.sort_order, 1);
    assert_eq!(restored.widgets[0].dashboard_id, uid(NEW));
    assert!(restored.dashboards.is_empty());
}

#[test]
fn every_refusal_of_a_restoration_leaves_the_database_unchanged() {
    let f = fixture();
    trash_w(&f, G1, HOME_NOTES);
    trash_d(&f, G2, WORK);
    f.at(LATER);
    let invalid = DataError::invalid;

    assert_eq!(refused(&f, NEW, &[], None), DataError::NotFound);
    assert_eq!(
        refused(&f, G1, &[place(HOME_TODO, HOME)], None),
        invalid("placements")
    );
    assert_eq!(
        refused(
            &f,
            G1,
            &[place(HOME_NOTES, HOME), place(HOME_NOTES, HOME)],
            None
        ),
        invalid("placements")
    );
    let mut bad = place(HOME_NOTES, HOME);
    bad.widget_id = "x".to_owned();
    assert_eq!(refused(&f, G1, &[bad], None), invalid("placements"));
    let mut bad = place(HOME_NOTES, HOME);
    bad.grid.w = 0;
    assert_eq!(refused(&f, G1, &[bad], None), invalid("grid"));
    // A trashed or unknown target.
    for target in [WORK, NEW] {
        assert_eq!(
            refused(&f, G1, &[place(HOME_NOTES, target)], None),
            DataError::Conflict
        );
    }
    let new = dashboard(NEW, "N");
    assert_eq!(
        refused(&f, G1, &[place(HOME_NOTES, HOME)], Some(&new)),
        invalid("newDashboard")
    );
    assert_eq!(
        refused(
            &f,
            G1,
            &[place(HOME_NOTES, HOME)],
            Some(&dashboard(HOME, "N"))
        ),
        DataError::Conflict
    );
    assert_eq!(
        refused(
            &f,
            G1,
            &[place(HOME_NOTES, NEW)],
            Some(&dashboard(NEW, " "))
        ),
        invalid("name")
    );
}

/// The dashboard and a widget trashed on it before are two groups.
#[test]
fn a_widget_of_a_trashed_dashboard_needs_the_dashboard_or_a_placement() {
    let f = fixture();
    trash_w(&f, G1, WORK_NOTES);
    trash_d(&f, G2, WORK);
    assert_eq!(refused(&f, G1, &[], None), DataError::Conflict);

    restore(&f, G1, &[place(WORK_NOTES, HOME)], None).expect("placed");
    assert_eq!(
        run(get_widget(&f.ctx, &uid(WORK_NOTES)))
            .expect("get")
            .expect("visible")
            .dashboard_id,
        uid(HOME)
    );
}

#[test]
fn restoring_a_dashboard_leaves_a_separately_trashed_widget_in_the_trash() {
    let f = fixture();
    trash_w(&f, G1, WORK_NOTES);
    trash_d(&f, G2, WORK);
    let restored = restore(&f, G2, &[], None).expect("restore");
    assert!(restored.widgets.is_empty());
    assert_eq!(run(get_widget(&f.ctx, &uid(WORK_NOTES))), Ok(None));
    assert!(run(get_widget(&f.ctx, &uid(WORK_TODO)))
        .expect("get")
        .is_some());
    let groups = run(list_trash(&f.ctx)).expect("list");
    assert_eq!(groups.len(), 1);
    assert_eq!(groups[0].id, uid(G1));
}

#[test]
fn an_import_group_is_restored_at_once() {
    let f = fixture();
    run(create_dashboard(&f.ctx, &dashboard(3, "Third"))).expect("third");
    let before = rows(&f);
    f.exec(&format!(
        "INSERT INTO trash_groups (id, origin, deleted_at, purge_after, created_at, updated_at)
         VALUES ('{g}', 'import', '{T0}', '2026-01-31T00:00:00.000Z', '{T0}', '{T0}');
         UPDATE dashboards SET trash_group_id = '{g}' WHERE id IN ('{w}', '{t}');
         UPDATE widget_instances SET trash_group_id = '{g}' WHERE id IN ('{a}', '{b}')",
        g = uid(G1),
        w = uid(WORK),
        t = uid(3),
        a = uid(HOME_NOTES),
        b = uid(HOME_TODO),
    ));
    let listed = run(list_trash(&f.ctx)).expect("list");
    assert_eq!(listed[0].origin, TrashOrigin::Import);
    assert_eq!(listed[0].dashboards.len(), 2);
    assert_eq!(listed[0].widgets.len(), 2);

    let restored = restore(&f, G1, &[], None).expect("restore");
    assert_eq!(restored.dashboards.len(), 2);
    assert_eq!(restored.widgets.len(), 2);
    assert_eq!(rows(&f), before);
}

#[test]
fn a_placement_may_target_a_dashboard_restored_by_the_same_group() {
    let f = fixture();
    f.exec(&format!(
        "INSERT INTO trash_groups (id, origin, deleted_at, purge_after, created_at, updated_at)
         VALUES ('{g}', 'import', '{T0}', '2026-01-31T00:00:00.000Z', '{T0}', '{T0}');
         UPDATE dashboards SET trash_group_id = '{g}' WHERE id = '{w}';
         UPDATE widget_instances SET trash_group_id = '{g}' WHERE id = '{a}'",
        g = uid(G1),
        w = uid(WORK),
        a = uid(HOME_NOTES),
    ));
    let restored = restore(&f, G1, &[place(HOME_NOTES, WORK)], None).expect("restore");
    assert_eq!(restored.dashboards[0].id, uid(WORK));
    assert_eq!(restored.widgets[0].dashboard_id, uid(WORK));
}

#[test]
fn erasing_a_group_already_restored_does_nothing() {
    let f = fixture();
    trash_w(&f, G1, HOME_NOTES);
    restore(&f, G1, &[], None).expect("restore");
    let before = rows(&f);
    assert_eq!(run(erase_groups(&f.ctx, Selection::Ids(&[uid(G1)]))), Ok(0));
    assert_eq!(rows(&f), before);
}

/// CA-23.
#[test]
fn the_limits_are_checked_again_at_restoration() {
    let many_dashboards = |f: &Fixture, n: i64| {
        f.exec(&format!(
            "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < {n})
             INSERT INTO dashboards (id, name, sort_order, created_at, updated_at)
             SELECT printf('00000000-0000-4000-8000-%012x', 10000 + i), 'D', i, '{T0}', '{T0}'
             FROM n"
        ));
    };
    let many_widgets = |f: &Fixture, home: u32, first: i64, n: i64| {
        f.exec(&format!(
            "WITH RECURSIVE n(i) AS (SELECT {first} UNION ALL SELECT i + 1 FROM n WHERE i < {})
             INSERT INTO widget_instances (id, dashboard_id, widget_type, grid_x, grid_y, grid_w,
               grid_h, config, config_version, created_at, updated_at)
             SELECT printf('00000000-0000-4000-8000-%012x', i), '{}', 'todo', 0, 0, 2, 2, '{{}}', 1,
                    '{T0}', '{T0}' FROM n",
            first + n - 1,
            uid(home)
        ));
    };

    // 100 dashboards.
    let f = fixture();
    trash_d(&f, G1, WORK);
    many_dashboards(&f, MAX_DASHBOARDS - 1);
    assert_eq!(refused(&f, G1, &[], None), DataError::LimitReached);
    // Exactly 100 once restored.
    f.exec(&format!(
        "DELETE FROM dashboards WHERE id = '{}'",
        uid(10_001)
    ));
    restore(&f, G1, &[], None).expect("the 100th");
    assert_eq!(
        f.scalar("SELECT COUNT(*) FROM live_dashboards"),
        MAX_DASHBOARDS
    );

    // 200 widgets on the dashboard concerned.
    let f = fixture();
    trash_w(&f, G1, HOME_NOTES);
    many_widgets(&f, HOME, 20_000, MAX_WIDGETS_PER_DASHBOARD - 1);
    assert_eq!(refused(&f, G1, &[], None), DataError::LimitReached);
    restore(&f, G1, &[place(HOME_NOTES, WORK)], None).expect("elsewhere there is room");

    // Exactly 200 on the dashboard once restored.
    let f = fixture();
    trash_w(&f, G1, HOME_NOTES);
    many_widgets(&f, HOME, 20_000, MAX_WIDGETS_PER_DASHBOARD - 2);
    restore(&f, G1, &[], None).expect("the 200th");
    assert_eq!(
        f.scalar(&format!(
            "SELECT COUNT(*) FROM live_widgets WHERE dashboard_id = '{}'",
            uid(HOME)
        )),
        MAX_WIDGETS_PER_DASHBOARD
    );

    // 1 000 widgets in total.
    let f = fixture();
    trash_w(&f, G1, HOME_NOTES);
    many_dashboards(&f, 5);
    for d in 0..5 {
        let n = if d < 4 {
            MAX_WIDGETS_PER_DASHBOARD
        } else {
            MAX_WIDGETS - 4 * MAX_WIDGETS_PER_DASHBOARD - 3
        };
        many_widgets(&f, 10_001 + d, 20_000 + i64::from(d) * 1_000, n);
    }
    assert_eq!(f.scalar("SELECT COUNT(*) FROM live_widgets"), MAX_WIDGETS);
    assert_eq!(refused(&f, G1, &[], None), DataError::LimitReached);
    // Exactly 1 000 once restored.
    f.exec(&format!(
        "DELETE FROM widget_instances WHERE id = '{}'",
        uid(20_000)
    ));
    restore(&f, G1, &[], None).expect("the 1000th");
    assert_eq!(f.scalar("SELECT COUNT(*) FROM live_widgets"), MAX_WIDGETS);
}

// ---- erasing -------------------------------------------------------------------------------

/// CA-13 and CA-22, on the automatic path.
#[test]
fn erasing_a_dashboard_keeps_a_widget_trashed_on_its_own() {
    let f = fixture();
    trash_w(&f, G2, WORK_NOTES);
    trash_d(&f, G1, WORK);
    // Only the group of the dashboard is past its date.
    f.exec(&format!(
        "UPDATE trash_groups SET purge_after = '2026-06-01T00:00:00.000Z' WHERE id = '{}'",
        uid(G2)
    ));
    f.at("2026-03-01T00:00:00.000Z");
    assert_eq!(run(erase_expired(&f.ctx, &root(&f), false, None)), Ok(1));

    assert_eq!(count(&f, "dashboards"), 1);
    assert_eq!(count(&f, "trash_groups"), 1);
    assert_eq!(
        f.text(&format!(
            "SELECT dashboard_id || ' ' || trash_detached || ' ' || updated_at
             FROM widget_instances WHERE id = '{}'",
            uid(WORK_NOTES)
        )),
        format!("{} 1 {T0}", uid(HOME))
    );
    assert_eq!(count(&f, "notes"), 2);
    let listed = run(list_trash(&f.ctx)).expect("list");
    assert_eq!(listed[0].widgets[0].home, None);
    assert_eq!(refused(&f, G2, &[], None), DataError::Conflict);
    restore(&f, G2, &[place(WORK_NOTES, HOME)], None).expect("placed");
    assert_eq!(
        f.scalar("SELECT SUM(trash_detached) FROM widget_instances"),
        0
    );
}

#[test]
fn a_group_erased_in_the_same_call_is_not_rescued() {
    let f = fixture();
    trash_w(&f, G2, WORK_NOTES);
    trash_d(&f, G1, WORK);
    assert_eq!(
        run(erase_groups(&f.ctx, Selection::Ids(&[uid(G1), uid(G2)]))),
        Ok(2)
    );
    assert_eq!(count(&f, "widget_instances"), 2);
    assert_eq!(count(&f, "notes"), 1);
    assert_eq!(count(&f, "todos"), 2);
}

#[test]
fn nothing_is_erased_when_a_rescue_has_nowhere_to_go() {
    let f = fixture();
    trash_w(&f, G2, WORK_NOTES);
    trash_d(&f, G1, WORK);
    // Forged: every dashboard is in the trash.
    f.exec(&format!(
        "UPDATE dashboards SET trash_group_id = '{}'",
        uid(G1)
    ));
    let before = rows(&f);
    assert_eq!(
        run(erase_groups(&f.ctx, Selection::Ids(&[uid(G1)]))),
        Err(EraseError::NoVisibleDashboard)
    );
    f.at("2027-01-01T00:00:00.000Z");
    f.exec(&format!(
        "UPDATE trash_groups SET purge_after = '2028-01-01T00:00:00.000Z' WHERE id = '{}'",
        uid(G2)
    ));
    let before_auto = rows(&f);
    assert_eq!(
        run(erase_expired(&f.ctx, &root(&f), false, None)),
        Err(EraseError::NoVisibleDashboard)
    );
    assert_eq!(rows(&f), before_auto);
    assert_ne!(before, before_auto);
}

/// CA-14.
#[test]
fn a_group_is_erased_at_thirty_days_not_before() {
    let f = fixture();
    trash_w(&f, G1, HOME_NOTES);
    let root = root(&f);
    f.at("2026-01-30T23:59:59.999Z");
    assert_eq!(run(erase_expired(&f.ctx, &root, false, None)), Ok(0));
    assert_eq!(count(&f, "trash_groups"), 1);
    f.at("2026-01-31T00:00:00.000Z");
    assert_eq!(run(erase_expired(&f.ctx, &root, false, None)), Ok(1));
    assert_eq!(count(&f, "trash_groups"), 0);
    assert_eq!(count(&f, "notes"), 1);
    // No archive on the automatic path.
    assert!(!root.backups().exists());
}

fn marker(root: &DataRoot, outcome: RestoreOutcome, at: &str) {
    write_last_restore(
        root,
        &RestoreReport {
            outcome,
            at: at.to_owned(),
            backup_created_at: None,
            backup_kind: None,
        },
    )
    .expect("marker");
}

/// A group trashed at `T0`, startup far past its date.
fn expired() -> (Fixture, DataRoot) {
    let f = fixture();
    trash_w(&f, G1, HOME_NOTES);
    f.at("2026-06-01T00:00:00.000Z");
    let root = root(&f);
    (f, root)
}

fn purge_after(f: &Fixture) -> String {
    f.text("SELECT purge_after || ' ' || updated_at FROM trash_groups")
}

/// CA-8.
#[test]
fn a_restoration_starts_the_retention_again_once() {
    let (f, root) = expired();
    marker(&root, RestoreOutcome::Applied, "2026-05-31T00:00:00.000Z");
    assert_eq!(run(erase_expired(&f.ctx, &root, true, None)), Ok(0));
    let postponed = "2026-06-30T00:00:00.000Z 2026-06-01T00:00:00.000Z";
    assert_eq!(purge_after(&f), postponed);
    // Second start, banner not acknowledged: the same fixed date, nothing changes.
    f.at("2026-06-20T00:00:00.000Z");
    assert_eq!(run(erase_expired(&f.ctx, &root, false, None)), Ok(0));
    assert_eq!(purge_after(&f), postponed);
    // Acknowledged.
    acknowledge(&root).expect("acknowledge");
    assert_eq!(run(erase_expired(&f.ctx, &root, false, None)), Ok(0));
    assert_eq!(purge_after(&f), postponed);
    f.at("2026-06-30T00:00:00.000Z");
    assert_eq!(run(erase_expired(&f.ctx, &root, false, None)), Ok(1));
}

#[test]
fn an_unusable_marker_counts_from_now_only_after_a_restoration_attempt() {
    let bad: [fn(&DataRoot); 3] = [
        |_| {},
        |root| {
            fs::create_dir_all(root.status_dir()).expect("dir");
            fs::write(root.last_restore_marker(), b"{").expect("write");
        },
        |root| marker(root, RestoreOutcome::Applied, "yesterday"),
    ];
    for write in bad {
        let (f, root) = expired();
        write(&root);
        assert_eq!(run(erase_expired(&f.ctx, &root, true, None)), Ok(0));
        assert_eq!(
            purge_after(&f),
            "2026-07-01T00:00:00.000Z 2026-06-01T00:00:00.000Z"
        );
        let (f, root) = expired();
        write(&root);
        assert_eq!(run(erase_expired(&f.ctx, &root, false, None)), Ok(1));
    }
}

#[test]
fn a_failed_or_rolled_back_restoration_postpones_nothing() {
    for outcome in [RestoreOutcome::Failed, RestoreOutcome::RolledBack] {
        let (f, root) = expired();
        marker(&root, outcome, "2026-05-31T00:00:00.000Z");
        assert_eq!(
            run(erase_expired(&f.ctx, &root, true, None)),
            Ok(1),
            "{outcome:?}"
        );
    }
}

#[test]
fn a_failed_postponement_erases_nothing() {
    let (f, root) = expired();
    // 30 days later is out of the range of the `CHECK`.
    marker(&root, RestoreOutcome::Applied, "2199-12-20T00:00:00.000Z");
    let before = rows(&f);
    assert!(run(erase_expired(&f.ctx, &root, false, None)).is_err());
    assert_eq!(rows(&f), before);
}

#[test]
fn a_missing_database_is_an_error_not_a_panic() {
    let f = fixture();
    let ctx = f.without_disk();
    assert_eq!(
        run(erase_expired(&ctx, &root(&f), true, None)),
        Err(EraseError::Data(DataError::Unavailable))
    );
    assert!(!ctx.db.exists());
}

fn swap_info(started_at: &str) -> RestoreInfo {
    RestoreInfo {
        backup_created_at: T0.to_owned(),
        backup_kind: BackupKind::Manual,
        includes_images: true,
        original_had_db: true,
        original_had_wal: false,
        original_had_shm: false,
        original_had_journal: false,
        original_had_images: false,
        started_at: started_at.to_owned(),
    }
}

/// The write of the report can fail and leave the one of an earlier restoration.
#[test]
fn after_an_exchange_an_old_report_does_not_shorten_the_retention() {
    for outcome in [
        RestoreOutcome::Applied,
        RestoreOutcome::Failed,
        RestoreOutcome::RolledBack,
    ] {
        let (f, root) = expired();
        marker(&root, outcome, "2026-01-15T00:00:00.000Z");
        let info = swap_info("2026-05-31T00:00:00.000Z");
        assert_eq!(
            run(erase_expired(&f.ctx, &root, true, Some(&info))),
            Ok(0),
            "{outcome:?}"
        );
        assert_eq!(
            purge_after(&f),
            "2026-06-30T00:00:00.000Z 2026-06-01T00:00:00.000Z"
        );
    }
}

#[test]
fn an_exchange_counts_from_the_later_date_or_from_now() {
    // A newer applied report wins over the start of the exchange.
    let (f, root) = expired();
    marker(&root, RestoreOutcome::Applied, "2026-05-31T00:00:00.000Z");
    let info = swap_info("2026-05-01T00:00:00.000Z");
    assert_eq!(run(erase_expired(&f.ctx, &root, true, Some(&info))), Ok(0));
    assert!(purge_after(&f).starts_with("2026-06-30T00:00:00.000Z"));
    // No report and an unreadable start: from now.
    let (f, root) = expired();
    let info = swap_info("yesterday");
    assert_eq!(run(erase_expired(&f.ctx, &root, true, Some(&info))), Ok(0));
    assert!(purge_after(&f).starts_with("2026-07-01T00:00:00.000Z"));
}

/// CA-3: a reminder still rings once the reminders widget, then its dashboard, are in the trash.
#[test]
fn a_reminder_stays_due_after_its_widget_and_dashboard_are_trashed() {
    let f = fixture();
    widget(&f, 23, WORK, "reminders", 4);
    let row = ReminderRow {
        id: uid(700),
        title: "Rappel".to_owned(),
        start_local: "2026-02-10T09:00:00".to_owned(),
        time_zone: "Europe/Paris".to_owned(),
        rrule: None,
        exdates: "[]".to_owned(),
        enabled: true,
        next_fire_at: Some(LATER.to_owned()),
        next_fire_key: Some("2026-02-10T13:00:00".to_owned()),
        habit_id: None,
        alarm: false,
        created_at: T0.to_owned(),
        updated_at: T0.to_owned(),
    };
    let due = |f: &Fixture| {
        run(async {
            let options = SqliteConnectOptions::new().filename(&f.ctx.db);
            let mut conn = SqliteConnection::connect_with(&options)
                .await
                .expect("open");
            let rows = store::due_reminders(&mut conn, LATER, 10)
                .await
                .expect("due");
            conn.close().await.expect("close");
            rows
        })
    };
    run(async {
        let options = SqliteConnectOptions::new().filename(&f.ctx.db);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        store::insert_reminder(&mut conn, &row)
            .await
            .expect("reminder");
        conn.close().await.expect("close");
    });
    trash_w(&f, G1, 23);
    assert_eq!(due(&f), std::slice::from_ref(&row));
    trash_d(&f, G2, WORK);
    assert_eq!(due(&f), [row]);
}

// ---- the layout written with a restoration -----------------------------------------------------

fn item(widget: u32, x: i64, y: i64) -> LayoutItemDto {
    LayoutItemDto {
        id: uid(widget),
        grid: grid(x, y),
    }
}

fn restore_with(
    f: &Fixture,
    placements: &[TrashPlacementDto],
    layout: &[LayoutItemDto],
) -> Result<TrashRestoreResult, DataError> {
    run(restore_group(&f.ctx, &uid(G1), placements, layout, None))
}

fn position(f: &Fixture, widget: u32) -> String {
    f.text(&format!(
        "SELECT grid_x || ',' || grid_y FROM widget_instances WHERE id = '{}'",
        uid(widget)
    ))
}

#[test]
fn a_restoration_writes_the_layout_of_visible_widgets_only() {
    let f = fixture();
    trash_w(&f, G1, HOME_NOTES);
    trash_w(&f, G2, WORK_TODO);
    let hidden = position(&f, WORK_TODO);
    restore_with(
        &f,
        &[],
        &[
            item(HOME_TODO, 4, 8),
            item(WORK_NOTES, 6, 2),
            item(WORK_TODO, 8, 4),
            item(NEW, 0, 0),
        ],
    )
    .expect("restore");
    assert_eq!(position(&f, HOME_TODO), "4,8");
    assert_eq!(position(&f, WORK_NOTES), "6,2");
    // In another group of the trash: ignored.
    assert_eq!(position(&f, WORK_TODO), hidden);
}

#[test]
fn a_refused_restoration_leaves_the_layout_as_it_was() {
    let f = fixture();
    trash_w(&f, G1, HOME_NOTES);
    let before = rows(&f);
    // A placement on a dashboard that is not visible: refused after the layout was written.
    assert_eq!(
        restore_with(&f, &[place(HOME_NOTES, NEW)], &[item(HOME_TODO, 4, 8)]),
        Err(DataError::Conflict)
    );
    assert_eq!(rows(&f), before);
}

#[test]
fn an_invalid_layout_is_refused_and_nothing_changes() {
    let f = fixture();
    trash_w(&f, G1, HOME_NOTES);
    let before = rows(&f);
    for bad in [
        vec![item(HOME_NOTES, 0, 0)],
        vec![item(HOME_TODO, 0, 0), item(HOME_TODO, 1, 1)],
        vec![item(HOME_TODO, -1, 0)],
        (0..1_001).map(|i| item(10_000 + i, 0, 0)).collect(),
    ] {
        assert_eq!(
            restore_with(&f, &[], &bad),
            Err(DataError::invalid("layout"))
        );
    }
    assert_eq!(rows(&f), before);
}

#[test]
fn a_widget_inside_a_restored_dashboard_is_not_a_layout_item() {
    let f = fixture();
    trash_d(&f, G1, WORK);
    let before = rows(&f);
    assert_eq!(
        restore_with(&f, &[], &[item(WORK_NOTES, 0, 0)]),
        Err(DataError::invalid("layout"))
    );
    assert_eq!(rows(&f), before);
}
