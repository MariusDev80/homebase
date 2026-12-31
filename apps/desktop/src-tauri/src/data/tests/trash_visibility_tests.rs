//! CA-4, CA-5 and CA-12 (spec trash 4): with a dashboard and a widget in the trash (marked here
//! with raw SQL), every function behind a command reads as if they did not exist and refuses to
//! write on them. A function added to the commands must be added here.

use super::support::{uid, Fixture, T0};
use crate::backup::dashboard_delete::delete_dashboard;
use crate::backup::error::BackupError;
use crate::backup::list::list_backups;
use crate::backup::paths::DataRoot;
use crate::backup::test_support::run;
use crate::backup::BackupState;
use crate::data::dashboards::*;
use crate::data::error::DataError;
use crate::data::notes::*;
use crate::data::todos::*;
use crate::data::trash::{trash_one_dashboard, trash_one_widget};
use crate::data::widgets::*;
use crate::data::{MAX_DASHBOARDS, MAX_WIDGETS, MAX_WIDGETS_PER_DASHBOARD};

// Visible dashboard and the trashed one (first in the sidebar order).
const HOME: u32 = 1;
const GONE: u32 = 2;
// Widgets of HOME: notes, todo, then the one trashed on its own (note and list).
const W_NOTE: u32 = 11;
const W_TODO: u32 = 12;
const W_TRASHED: u32 = 13;
// Widgets of GONE.
const G_NOTE: u32 = 21;
const G_TODO: u32 = 22;
const G_BARE: u32 = 23;
// Notes: the orphan has no widget.
const NOTE: u32 = 31;
const NOTE_TRASHED: u32 = 32;
const NOTE_GONE: u32 = 33;
const NOTE_ORPHAN: u32 = 34;
const LIST: u32 = 41;
const LIST_TRASHED: u32 = 42;
const LIST_GONE: u32 = 43;
const LIST_ORPHAN: u32 = 44;
/// Each list has four todos: open overdue, open repeating, completed, undated.
const LISTS: [u32; 4] = [LIST, LIST_TRASHED, LIST_GONE, LIST_ORPHAN];
const GROUP_DASHBOARD: u32 = 91;
const GROUP_WIDGET: u32 = 92;
const NEW: u32 = 500;

const TRASHED_WIDGETS: [u32; 4] = [W_TRASHED, G_NOTE, G_TODO, G_BARE];
const TRASHED_NOTES: [u32; 2] = [NOTE_TRASHED, NOTE_GONE];
const TRASHED_LISTS: [u32; 2] = [LIST_TRASHED, LIST_GONE];

/// Todo `k` (0 overdue, 1 repeating, 2 completed, 3 undated) of `list`.
fn todo(list: u32, k: u32) -> u32 {
    list * 10 + k
}

fn widget_sql(id: u32, dashboard: u32, kind: &str, y: u32) -> String {
    format!(
        "INSERT INTO widget_instances (id, dashboard_id, widget_type, grid_x, grid_y, grid_w,
           grid_h, config, config_version, created_at, updated_at)
         VALUES ('{}', '{}', '{kind}', 0, {y}, 2, 2, '{{}}', 1, '{T0}', '{T0}');",
        uid(id),
        uid(dashboard)
    )
}

fn owner(widget: Option<u32>) -> String {
    widget.map_or("NULL".to_owned(), |w| format!("'{}'", uid(w)))
}

/// Everything, nothing in the trash yet.
fn fixture() -> Fixture {
    let f = Fixture::create();
    let mut sql = String::new();
    for (id, name, order) in [(HOME, "Home", 1), (GONE, "Gone", 0)] {
        sql += &format!(
            "INSERT INTO dashboards (id, name, sort_order, created_at, updated_at)
             VALUES ('{}', '{name}', {order}, '{T0}', '{T0}');",
            uid(id)
        );
    }
    sql += &widget_sql(W_NOTE, HOME, "notes", 0);
    sql += &widget_sql(W_TODO, HOME, "todo", 2);
    sql += &widget_sql(W_TRASHED, HOME, "search", 4);
    sql += &widget_sql(G_NOTE, GONE, "notes", 0);
    sql += &widget_sql(G_TODO, GONE, "todo", 2);
    sql += &widget_sql(G_BARE, GONE, "pomodoro", 4);
    for (id, widget) in [
        (NOTE, Some(W_NOTE)),
        (NOTE_TRASHED, Some(W_TRASHED)),
        (NOTE_GONE, Some(G_NOTE)),
        (NOTE_ORPHAN, None),
    ] {
        sql += &format!(
            "INSERT INTO notes (id, widget_instance_id, title, body, created_at, updated_at)
             VALUES ('{}', {}, 'needle {id}', 'body', '{T0}', '{T0}');",
            uid(id),
            owner(widget)
        );
    }
    for (list, widget) in [
        (LIST, Some(W_TODO)),
        (LIST_TRASHED, Some(W_TRASHED)),
        (LIST_GONE, Some(G_TODO)),
        (LIST_ORPHAN, None),
    ] {
        sql += &format!(
            "INSERT INTO todo_lists (id, widget_instance_id, name, created_at, updated_at)
             VALUES ('{}', {}, 'L', '{T0}', '{T0}');",
            uid(list),
            owner(widget)
        );
        for (k, due, rrule, completed) in [
            (0, "'2026-01-05'", "NULL", "NULL"),
            (1, "'2026-01-06'", "'FREQ=DAILY'", "NULL"),
            (2, "'2026-01-07'", "NULL", "'2026-01-01T00:00:00.000Z'"),
            (3, "NULL", "NULL", "NULL"),
        ] {
            sql += &format!(
                "INSERT INTO todos (id, list_id, title, due_on, rrule, completed_at, sort_order,
                   created_at, updated_at)
                 VALUES ('{}', '{}', 'needle {}', {due}, {rrule}, {completed}, {k}, '{T0}', '{T0}');",
                uid(todo(list, k)),
                uid(list),
                todo(list, k)
            );
        }
    }
    f.exec(&sql);
    f
}

fn group_sql(group: u32, origin: &str) -> String {
    format!(
        "INSERT INTO trash_groups (id, origin, deleted_at, purge_after, created_at, updated_at)
         VALUES ('{}', '{origin}', '{T0}', '2026-01-31T00:00:00.000Z', '{T0}', '{T0}');",
        uid(group)
    )
}

fn trash(f: &Fixture) {
    f.exec(&format!(
        "{}{}
         UPDATE dashboards SET trash_group_id = '{}' WHERE id = '{}';
         UPDATE widget_instances SET trash_group_id = '{}' WHERE id = '{}';",
        group_sql(GROUP_DASHBOARD, "dashboard"),
        group_sql(GROUP_WIDGET, "widget"),
        uid(GROUP_DASHBOARD),
        uid(GONE),
        uid(GROUP_WIDGET),
        uid(W_TRASHED)
    ));
}

fn unmark(f: &Fixture) {
    f.exec(
        "UPDATE dashboards SET trash_group_id = NULL;
         UPDATE widget_instances SET trash_group_id = NULL, trash_detached = 0;
         DELETE FROM trash_groups;",
    );
}

/// Every column of every row of the five tables.
fn snapshot(f: &Fixture) -> String {
    [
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
            "SELECT group_concat(line, char(10)) FROM
               (SELECT {columns} AS line FROM {table} ORDER BY id)"
        ))
    })
    .join("\n")
}

fn ids<T>(items: Vec<T>, id: impl Fn(T) -> String) -> Vec<String> {
    let mut ids: Vec<String> = items.into_iter().map(id).collect();
    ids.sort();
    ids
}

fn uids(numbers: &[u32]) -> Vec<String> {
    let mut ids: Vec<String> = numbers.iter().map(|n| uid(*n)).collect();
    ids.sort();
    ids
}

fn todos_of(lists: &[u32], ks: &[u32]) -> Vec<String> {
    let numbers: Vec<u32> = lists
        .iter()
        .flat_map(|l| ks.iter().map(|k| todo(*l, *k)))
        .collect();
    uids(&numbers)
}

/// The answer of every read command.
fn readout(f: &Fixture) -> Vec<String> {
    let ctx = &f.ctx;
    let mut out = vec![format!("{:?}", run(list_dashboards(ctx)))];
    for d in [HOME, GONE] {
        out.push(format!("{:?}", run(get_dashboard(ctx, &uid(d)))));
        out.push(format!("{:?}", run(list_widgets(ctx, &uid(d)))));
    }
    for w in [W_NOTE, W_TODO, W_TRASHED, G_NOTE, G_TODO, G_BARE] {
        out.push(format!("{:?}", run(get_widget(ctx, &uid(w)))));
        out.push(format!("{:?}", run(get_list_for_widget(ctx, &uid(w)))));
        out.push(format!("{:?}", run(get_note_for_widget(ctx, &uid(w)))));
    }
    for kind in ["notes", "todo", "search", "pomodoro"] {
        out.push(format!("{:?}", run(find_first_widget_of_type(ctx, kind))));
    }
    for n in [NOTE, NOTE_TRASHED, NOTE_GONE, NOTE_ORPHAN] {
        out.push(format!("{:?}", run(get_note(ctx, &uid(n)))));
    }
    out.push(format!("{:?}", run(search_notes(ctx, "needle", 20))));
    for l in LISTS {
        out.push(format!("{:?}", run(list_todos(ctx, &uid(l)))));
    }
    out.push(format!("{:?}", run(search_todos(ctx, "needle", 20))));
    out.push(format!(
        "{:?}",
        run(list_due(ctx, "2026-01-01", "2026-12-31", 100))
    ));
    out.push(format!("{:?}", run(list_overdue(ctx, "2026-06-01", 100))));
    out.push(format!(
        "{:?}",
        run(list_repeating_due(ctx, "2026-06-01", 100))
    ));
    out
}

#[test]
fn nothing_in_the_trash_is_read() {
    let f = fixture();
    trash(&f);
    let ctx = &f.ctx;
    assert_eq!(
        ids(run(list_dashboards(ctx)).expect("list"), |d| d.id),
        uids(&[HOME])
    );
    assert_eq!(run(get_dashboard(ctx, &uid(GONE))), Ok(None));
    assert!(run(get_dashboard(ctx, &uid(HOME))).expect("get").is_some());
    assert_eq!(
        ids(run(list_widgets(ctx, &uid(HOME))).expect("list"), |w| w.id),
        uids(&[W_NOTE, W_TODO])
    );
    assert_eq!(run(list_widgets(ctx, &uid(GONE))), Ok(Vec::new()));
    for w in TRASHED_WIDGETS {
        assert_eq!(run(get_widget(ctx, &uid(w))), Ok(None), "{w}");
        assert_eq!(run(get_list_for_widget(ctx, &uid(w))), Ok(None), "{w}");
        assert_eq!(run(get_note_for_widget(ctx, &uid(w))), Ok(None), "{w}");
    }
    let first = |kind: &str| {
        run(find_first_widget_of_type(ctx, kind))
            .expect("find")
            .map(|w| w.id)
    };
    // GONE comes first in the order: its widgets are skipped.
    assert_eq!(first("notes"), Some(uid(W_NOTE)));
    assert_eq!(first("todo"), Some(uid(W_TODO)));
    assert_eq!(first("search"), None);
    assert_eq!(first("pomodoro"), None);
    for n in TRASHED_NOTES {
        assert_eq!(run(get_note(ctx, &uid(n))), Ok(None), "{n}");
    }
    assert_eq!(
        ids(run(search_notes(ctx, "needle", 20)).expect("search"), |n| n
            .id),
        uids(&[NOTE, NOTE_ORPHAN])
    );
    for l in TRASHED_LISTS {
        assert_eq!(run(list_todos(ctx, &uid(l))), Ok(Vec::new()), "{l}");
    }
    let visible = [LIST, LIST_ORPHAN];
    assert_eq!(
        ids(run(search_todos(ctx, "needle", 20)).expect("search"), |t| t
            .id),
        todos_of(&visible, &[0, 1, 2, 3])
    );
    assert_eq!(
        ids(
            run(list_due(ctx, "2026-01-01", "2026-12-31", 100)).expect("due"),
            |t| t.id
        ),
        todos_of(&visible, &[0, 1])
    );
    assert_eq!(
        ids(
            run(list_overdue(ctx, "2026-06-01", 100)).expect("overdue"),
            |t| t.id
        ),
        todos_of(&visible, &[0, 1])
    );
    assert_eq!(
        ids(
            run(list_repeating_due(ctx, "2026-06-01", 100)).expect("repeating"),
            |t| t.id
        ),
        todos_of(&visible, &[1])
    );
}

/// Orphans (no widget) stay visible, and unmarking gives everything back identical.
#[test]
fn unmarking_brings_everything_back_identical() {
    let f = fixture();
    let before = readout(&f);
    let rows = snapshot(&f);
    trash(&f);
    assert_ne!(readout(&f), before);
    assert!(run(get_note(&f.ctx, &uid(NOTE_ORPHAN)))
        .expect("get")
        .is_some());
    assert_eq!(
        run(list_todos(&f.ctx, &uid(LIST_ORPHAN)))
            .expect("items")
            .len(),
        4
    );
    unmark(&f);
    assert_eq!(readout(&f), before);
    assert_eq!(snapshot(&f), rows);
}

fn new_dashboard(id: u32) -> DashboardNewDto {
    DashboardNewDto {
        id: uid(id),
        name: "New".to_owned(),
        icon: None,
        theme_json: None,
        theme_version: None,
    }
}

fn layout(id: u32) -> LayoutItemDto {
    LayoutItemDto {
        id: uid(id),
        grid: GridDto {
            x: 5,
            y: 5,
            w: 3,
            h: 3,
        },
    }
}

fn overflow(source: u32, widget: u32) -> DashboardWithWidgetsDto {
    DashboardWithWidgetsDto {
        dashboard: new_dashboard(NEW),
        source_dashboard_id: uid(source),
        items: vec![layout(widget)],
    }
}

fn new_widget(id: u32, dashboard: u32) -> WidgetNewDto {
    WidgetNewDto {
        id: uid(id),
        dashboard_id: uid(dashboard),
        widget_type: "notes".to_owned(),
        grid: layout(id).grid,
        config_json: "{}".to_owned(),
        config_version: 1,
    }
}

fn new_note(id: u32, widget: u32) -> NoteNewDto {
    NoteNewDto {
        id: uid(id),
        widget_instance_id: Some(uid(widget)),
        title: String::new(),
        body: String::new(),
    }
}

fn new_list(id: u32, widget: u32) -> TodoListNewDto {
    TodoListNewDto {
        id: uid(id),
        widget_instance_id: Some(uid(widget)),
        name: "L".to_owned(),
    }
}

fn new_todo(id: u32, list: u32) -> TodoNewDto {
    TodoNewDto {
        id: uid(id),
        list_id: uid(list),
        title: "t".to_owned(),
        due_on: None,
    }
}

#[test]
fn writes_on_the_trash_are_refused_and_change_nothing() {
    let f = fixture();
    trash(&f);
    f.at("2026-02-02T00:00:00.000Z");
    let ctx = &f.ctx;
    let before = snapshot(&f);
    const GONE_ROW: Option<DataError> = Some(DataError::NotFound);

    let gone = uid(GONE);
    assert_eq!(
        run(update_dashboard(ctx, &gone, "x", "home")).err(),
        GONE_ROW
    );
    assert_eq!(
        run(update_dashboard_theme(ctx, &gone, "{}", 1)).err(),
        GONE_ROW
    );
    assert_eq!(
        run(create_with_widgets(ctx, &overflow(GONE, G_NOTE))).err(),
        Some(DataError::Constraint)
    );
    // From a visible source, a widget in the trash is a stale id: nothing moves.
    assert_eq!(
        run(create_with_widgets(ctx, &overflow(HOME, W_TRASHED))).err(),
        Some(DataError::Conflict)
    );
    for w in TRASHED_WIDGETS {
        let id = uid(w);
        assert_eq!(
            run(update_widget_config(ctx, &id, "{}", 2)).err(),
            GONE_ROW,
            "{w}"
        );
        assert_eq!(run(delete_widget(ctx, &id)), Ok(false), "{w}");
        // The parent is checked before the unique index of the existing note or list.
        assert_eq!(
            run(create_note(ctx, &new_note(NEW, w))).err(),
            Some(DataError::Constraint),
            "{w}"
        );
        assert_eq!(
            run(create_list(ctx, &new_list(NEW, w))).err(),
            Some(DataError::Constraint),
            "{w}"
        );
    }
    assert_eq!(
        run(update_widget_layout(ctx, &uid(HOME), &[layout(W_TRASHED)])),
        Ok(0)
    );
    assert_eq!(
        run(update_widget_layout(ctx, &gone, &[layout(G_NOTE)])),
        Ok(0)
    );
    assert_eq!(
        run(create_widget(ctx, &new_widget(NEW, GONE))).err(),
        Some(DataError::Constraint)
    );
    for n in TRASHED_NOTES {
        assert_eq!(
            run(update_note(ctx, &uid(n), "x", "y")).err(),
            GONE_ROW,
            "{n}"
        );
        assert_eq!(run(delete_note(ctx, &uid(n))), Ok(false), "{n}");
    }
    for l in TRASHED_LISTS {
        let list = uid(l);
        assert_eq!(
            run(create_todo(ctx, &new_todo(NEW, l))).err(),
            Some(DataError::Constraint),
            "{l}"
        );
        let changes = TodoChangesDto {
            title: Some(Some("x".to_owned())),
            ..TodoChangesDto::default()
        };
        for k in 0..4 {
            let id = uid(todo(l, k));
            assert_eq!(
                run(update_todo(ctx, &id, &changes)).err(),
                GONE_ROW,
                "{l} {k}"
            );
            for completed in [true, false] {
                assert_eq!(
                    run(set_completed(ctx, &id, completed)).err(),
                    GONE_ROW,
                    "{l} {k}"
                );
            }
            assert_eq!(run(delete_todo(ctx, &id)), Ok(false), "{l} {k}");
        }
        // The expected date is right, then wrong: absent both times, never a conflict.
        for from in ["2026-01-06", "2026-03-03"] {
            assert_eq!(
                run(shift_repeat_due(ctx, &uid(todo(l, 1)), from, "2026-04-04")).err(),
                GONE_ROW
            );
        }
        let reversed: Vec<String> = (0..4).rev().map(|k| uid(todo(l, k))).collect();
        assert_eq!(run(reorder_todos(ctx, &list, &reversed)), Ok(()));
        assert_eq!(run(clear_completed(ctx, &list)), Ok(0));
    }
    // What is hidden cannot be trashed again.
    for w in TRASHED_WIDGETS {
        assert_eq!(
            run(trash_one_widget(ctx, &uid(NEW), &uid(w))).err(),
            GONE_ROW,
            "{w}"
        );
    }
    assert_eq!(
        run(trash_one_dashboard(ctx, &uid(NEW), &gone)).err(),
        GONE_ROW
    );
    assert_eq!(snapshot(&f), before);
}

/// The same writes work on a visible sibling, so the refusals above come from the trash.
#[test]
fn writes_on_visible_rows_still_work_next_to_the_trash() {
    let f = fixture();
    trash(&f);
    let ctx = &f.ctx;
    run(update_widget_config(ctx, &uid(W_NOTE), "{}", 2)).expect("config");
    assert_eq!(
        run(update_widget_layout(
            ctx,
            &uid(HOME),
            &[layout(W_NOTE), layout(W_TRASHED)]
        )),
        Ok(1)
    );
    run(update_note(ctx, &uid(NOTE), "x", "y")).expect("note");
    run(set_completed(ctx, &uid(todo(LIST, 2)), false)).expect("uncheck");
    run(shift_repeat_due(
        ctx,
        &uid(todo(LIST, 1)),
        "2026-01-06",
        "2026-01-08",
    ))
    .expect("shift");
    assert_eq!(run(clear_completed(ctx, &uid(LIST_ORPHAN))), Ok(1));
    run(create_todo(ctx, &new_todo(NEW, LIST))).expect("todo");
    run(create_widget(ctx, &new_widget(NEW + 1, HOME))).expect("widget");
    run(create_note(ctx, &new_note(NEW + 2, NEW + 1))).expect("note");
    run(create_list(ctx, &new_list(NEW + 3, NEW + 1))).expect("list");
}

/// `count` visible dashboards besides the two of the fixture.
fn more_dashboards(f: &Fixture, count: i64) {
    f.exec(&format!(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < {count})
         INSERT INTO dashboards (id, name, sort_order, created_at, updated_at)
         SELECT printf('00000000-0000-4000-8000-%012x', 10000 + i), 'D', i, '{T0}', '{T0}' FROM n"
    ));
}

/// `count` widgets of ids `first..` on `dashboard`.
fn more_widgets(f: &Fixture, dashboard: u32, first: i64, count: i64) {
    f.exec(&format!(
        "WITH RECURSIVE n(i) AS (SELECT {first} UNION ALL SELECT i + 1 FROM n WHERE i < {})
         INSERT INTO widget_instances (id, dashboard_id, widget_type, grid_x, grid_y, grid_w,
           grid_h, config, config_version, created_at, updated_at)
         SELECT printf('00000000-0000-4000-8000-%012x', i), '{}', 'todo', 0, 0, 2, 2, '{{}}', 1,
                '{T0}', '{T0}' FROM n",
        first + count - 1,
        uid(dashboard)
    ));
}

#[test]
fn the_dashboard_limit_ignores_the_trash() {
    let f = fixture();
    trash(&f);
    // HOME and these: one place left.
    more_dashboards(&f, MAX_DASHBOARDS - 2);
    run(create_dashboard(&f.ctx, &new_dashboard(NEW))).expect("the 100th");
    assert_eq!(
        run(create_dashboard(&f.ctx, &new_dashboard(NEW + 1))),
        Err(DataError::LimitReached)
    );
    f.exec(&format!("DELETE FROM dashboards WHERE id = '{}'", uid(NEW)));
    run(create_with_widgets(&f.ctx, &overflow(HOME, W_NOTE))).expect("overflow to the 100th");
}

#[test]
fn the_widget_limits_ignore_the_trash() {
    // Per dashboard: HOME shows two widgets, the trashed one does not count.
    let f = fixture();
    trash(&f);
    more_widgets(&f, HOME, 20_000, MAX_WIDGETS_PER_DASHBOARD - 3);
    run(create_widget(&f.ctx, &new_widget(NEW, HOME))).expect("the 200th");
    assert_eq!(
        run(create_widget(&f.ctx, &new_widget(NEW + 1, HOME))),
        Err(DataError::LimitReached)
    );
    // In total: 999 visible over five dashboards, and widgets in the trash besides.
    let f = fixture();
    trash(&f);
    more_dashboards(&f, 5);
    for d in 0..4 {
        more_widgets(
            &f,
            10_001 + d,
            20_000 + i64::from(d) * 1_000,
            MAX_WIDGETS_PER_DASHBOARD,
        );
    }
    more_widgets(&f, 10_005, 30_000, MAX_WIDGETS - 4 * 200 - 3);
    run(create_widget(&f.ctx, &new_widget(NEW, HOME))).expect("the 1000th");
    assert_eq!(
        run(create_widget(&f.ctx, &new_widget(NEW + 1, HOME))),
        Err(DataError::LimitReached)
    );
}

#[test]
fn ensure_default_creates_one_when_every_dashboard_is_in_the_trash() {
    let f = fixture();
    trash(&f);
    assert_eq!(
        run(ensure_default_dashboard(&f.ctx, &new_dashboard(NEW))),
        Ok(false)
    );
    f.exec(&format!(
        "UPDATE dashboards SET trash_group_id = '{}' WHERE id = '{}'",
        uid(GROUP_DASHBOARD),
        uid(HOME)
    ));
    assert_eq!(
        run(ensure_default_dashboard(&f.ctx, &new_dashboard(NEW))),
        Ok(true)
    );
    assert_eq!(
        ids(run(list_dashboards(&f.ctx)).expect("list"), |d| d.id),
        uids(&[NEW])
    );
}

/// CA-12: the last visible dashboard cannot be deleted, and no archive is made of the refusal.
#[test]
fn dashboard_delete_counts_visible_dashboards_only() {
    let f = fixture();
    trash(&f);
    let root = DataRoot::new(f.dir.path().to_path_buf());
    let state = BackupState::new(root, f.clock.clone(), None);
    let before = snapshot(&f);
    assert_eq!(
        run(delete_dashboard(&state, &uid(HOME))),
        Err(BackupError::LastDashboard)
    );
    assert_eq!(
        run(delete_dashboard(&state, &uid(GONE))),
        Err(BackupError::NotFound)
    );
    assert_eq!(list_backups(&state.root).len(), 0);
    assert_eq!(snapshot(&f), before);
}

/// Every command able to see or change the filtered data. A new one must be added here, with its
/// behaviour towards the trash covered in this file or in `trash_tests.rs`.
const COVERED_COMMANDS: &[&str] = &[
    "dashboard_create",
    "dashboard_create_with_widgets",
    "dashboard_delete",
    "dashboard_ensure_default",
    "dashboard_get",
    "dashboard_list",
    "dashboard_update",
    "dashboard_update_theme",
    "note_create",
    "note_delete",
    "note_for_widget",
    "note_search",
    "note_update",
    "todo_clear_completed",
    "todo_create",
    "todo_delete",
    "todo_due",
    "todo_list_create",
    "todo_list_for_widget",
    "todo_list_items",
    "todo_overdue",
    "todo_reorder",
    "todo_repeating_due",
    "todo_search",
    "todo_set_completed",
    "todo_shift_repeat_due",
    "todo_update",
    "trash_dashboard",
    "trash_list",
    "trash_purge",
    "trash_restore",
    "trash_widget",
    "widget_create",
    "widget_delete",
    "widget_find_first_of_type",
    "widget_get",
    "widget_list",
    "widget_update_config",
    "widget_update_layout",
];

#[test]
fn every_registered_command_of_the_filtered_data_is_declared_here() {
    let source = include_str!("../../lib.rs");
    let lists: Vec<Vec<&str>> = source
        .split("tauri::generate_handler![")
        .skip(1)
        .map(|rest| {
            let block = rest.split(']').next().expect("end of the list");
            let mut names: Vec<&str> = block
                .split(',')
                .filter_map(|path| path.trim().rsplit("::").next())
                .filter(|name| {
                    ["dashboard_", "widget_", "note_", "todo_", "trash_"]
                        .iter()
                        .any(|prefix| name.starts_with(prefix))
                })
                .collect();
            names.sort_unstable();
            names
        })
        .collect();
    assert_eq!(lists.len(), 2, "debug and release");
    for list in lists {
        assert_eq!(list, COVERED_COMMANDS);
    }
}
