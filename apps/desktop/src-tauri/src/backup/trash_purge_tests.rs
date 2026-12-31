//! `trash_purge` (spec trash 5.1 and 8) and the trash through the backups.

use super::commands::acknowledge_markers;
use super::create::create_backup;
use super::daily::daily_due;
use super::error::BackupError;
use super::list::list_backups;
use super::names::{BackupKind, BackupName};
use super::paths::DataRoot;
use super::restore::{confirm_restore, stage_restore};
use super::sqlite::supported_schema_version;
use super::startup::startup_sequence;
use super::status::{read_last_restore, write_last_restore, RestoreOutcome, RestoreReport};
use super::test_support::run;
use super::trash_purge::purge_trash;
use super::BackupState;
use crate::data::tests::support::{uid, Fixture, T0};
use crate::data::trash::{erase_expired, trash_one_dashboard, trash_one_widget};
use crate::time::clock::Clock;
use jiff::SignedDuration;
use std::fs;
use std::sync::Arc;

const HOME: u32 = 1;
const WORK: u32 = 2;
const WIDGET: u32 = 11;
const G1: u32 = 91;
const G2: u32 = 92;

/// Home and Work, a notes widget (with its note) on Work; the widget then Work in the trash.
fn setup() -> (Fixture, BackupState) {
    let f = Fixture::create();
    f.exec(&format!(
        "INSERT INTO dashboards (id, name, sort_order, created_at, updated_at)
         VALUES ('{h}', 'Home', 0, '{T0}', '{T0}'), ('{w}', 'Work', 1, '{T0}', '{T0}');
         INSERT INTO widget_instances (id, dashboard_id, widget_type, grid_x, grid_y, grid_w,
           grid_h, config, config_version, created_at, updated_at)
         VALUES ('{i}', '{w}', 'notes', 0, 0, 2, 2, '{{}}', 1, '{T0}', '{T0}');
         INSERT INTO notes (id, widget_instance_id, title, body, created_at, updated_at)
         VALUES ('{n}', '{i}', 't', 'b', '{T0}', '{T0}')",
        h = uid(HOME),
        w = uid(WORK),
        i = uid(WIDGET),
        n = uid(31),
    ));
    run(trash_one_widget(&f.ctx, &uid(G1), &uid(WIDGET))).expect("widget");
    run(trash_one_dashboard(&f.ctx, &uid(G2), &uid(WORK))).expect("dashboard");
    let root = DataRoot::new(f.dir.path().to_path_buf());
    let state = BackupState::new(root, f.clock.clone(), None);
    (f, state)
}

fn groups(f: &Fixture) -> i64 {
    f.scalar("SELECT COUNT(*) FROM trash_groups")
}

fn archives(state: &BackupState) -> usize {
    list_backups(&state.root).len()
}

/// CA-13 on the manual path.
#[test]
fn erases_after_a_database_only_archive() {
    let (f, state) = setup();
    // An unknown id among known ones is ignored.
    assert_eq!(run(purge_trash(&state, &[uid(G2), uid(999)])), Ok(1));
    let list = list_backups(&state.root);
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].kind, BackupKind::PreDelete);
    assert_eq!(list[0].includes_images, Some(false));
    assert_eq!(list[0].image_count, Some(0));
    assert_eq!(list[0].schema_version, Some(supported_schema_version()));
    assert!(!list[0].damaged);
    assert_eq!(groups(&f), 1);
    assert_eq!(f.scalar("SELECT COUNT(*) FROM dashboards"), 1);
    assert_eq!(
        f.text("SELECT dashboard_id || ' ' || trash_detached FROM widget_instances"),
        format!("{} 1", uid(HOME))
    );
    assert_eq!(f.scalar("SELECT COUNT(*) FROM notes"), 1);
}

#[test]
fn refusals_make_no_archive_and_erase_nothing() {
    let (f, state) = setup();
    for bad in [
        Vec::new(),
        (0..100_001).map(uid).collect(),
        vec![uid(G1), uid(G1)],
        vec!["x".to_owned()],
        vec![uid(0xab).to_uppercase()],
    ] {
        assert_eq!(run(purge_trash(&state, &bad)), Err(BackupError::InvalidId));
    }
    assert_eq!(
        run(purge_trash(&state, &[uid(999)])),
        Err(BackupError::NotFound)
    );
    assert_eq!(archives(&state), 0);
    assert_eq!(groups(&f), 2);
}

/// CA-23: the whole of a large trash is erased in one call, with one archive.
#[test]
fn more_than_500_groups_are_erased_at_once() {
    let (f, state) = setup();
    let extra: Vec<String> = (0..600).map(|i| uid(20_000 + i)).collect();
    for id in &extra {
        f.exec(&format!(
            "INSERT INTO trash_groups (id, origin, deleted_at, purge_after, created_at, updated_at)
             VALUES ('{id}', 'widget', '2026-01-01T00:00:00.000Z', '2026-01-31T00:00:00.000Z',
                     '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')"
        ));
    }
    let mut all = vec![uid(G1), uid(G2)];
    all.extend(extra);
    assert_eq!(run(purge_trash(&state, &all)), Ok(602));
    assert_eq!(groups(&f), 0);
    assert_eq!(archives(&state), 1);
}

/// CA-24.
#[test]
fn a_taken_lock_or_a_staged_restoration_erases_nothing() {
    let (f, state) = setup();
    let guard = state.try_acquire().expect("lock");
    assert_eq!(run(purge_trash(&state, &[uid(G1)])), Err(BackupError::Busy));
    drop(guard);
    state.mark_restart_pending();
    assert_eq!(
        run(purge_trash(&state, &[uid(G1)])),
        Err(BackupError::RestartPending)
    );
    assert_eq!(archives(&state), 0);
    assert_eq!(groups(&f), 2);
}

/// CA-24.
#[test]
fn an_impossible_archive_erases_nothing() {
    let (f, state) = setup();
    // The archive name of this very instant is already taken.
    let name = BackupName::new(state.clock.now(), BackupKind::PreDelete).file_name();
    fs::create_dir_all(state.root.backups()).expect("dir");
    fs::write(state.root.backups().join(&name), b"x").expect("write");
    assert_eq!(
        run(purge_trash(&state, &[uid(G1), uid(G2)])),
        Err(BackupError::Io {
            code: "AlreadyExists".into()
        })
    );
    assert_eq!(groups(&f), 2);
    assert_eq!(f.scalar("SELECT COUNT(*) FROM notes"), 1);
}

#[test]
fn an_impossible_rescue_is_refused_before_the_archive() {
    let (f, state) = setup();
    f.exec(&format!(
        "UPDATE dashboards SET trash_group_id = '{}'",
        uid(G2)
    ));
    assert_eq!(
        run(purge_trash(&state, &[uid(G2)])),
        Err(BackupError::Database {
            code: "no_visible_dashboard".into()
        })
    );
    assert_eq!(archives(&state), 0);
    assert_eq!(groups(&f), 2);
}

#[test]
fn a_missing_database_is_reported() {
    let (_f, state) = setup();
    fs::remove_file(state.root.db()).expect("remove");
    assert_eq!(
        run(purge_trash(&state, &[uid(G1)])),
        Err(BackupError::NoDatabase)
    );
}

/// CA-16: safety copies neither evict nor delay the daily ones.
#[test]
fn imports_and_permanent_erasures_leave_the_daily_archives() {
    let (f, state) = setup();
    let make = |kind| run(create_backup(&state.root, f.clock.as_ref(), kind, &[])).expect("create");
    let daily: Vec<String> = (0..7)
        .map(|_| {
            f.clock.advance(SignedDuration::from_hours(25));
            make(BackupKind::Daily).id
        })
        .collect();
    for i in 0..6 {
        f.clock.advance(SignedDuration::from_secs(60));
        make(BackupKind::PreImport);
        f.clock.advance(SignedDuration::from_secs(60));
        let (group, dashboard) = (uid(200 + i), uid(300 + i));
        f.exec(&format!(
            "INSERT INTO dashboards (id, name, sort_order, created_at, updated_at)
             VALUES ('{dashboard}', 'D', 9, '{T0}', '{T0}')"
        ));
        run(trash_one_dashboard(&f.ctx, &group, &dashboard)).expect("trash");
        assert_eq!(run(purge_trash(&state, &[group])), Ok(1));
    }
    let list = list_backups(&state.root);
    for id in &daily {
        assert!(list.iter().any(|b| &b.id == id), "{id}");
    }
    // A recent pre-restore does not stand for the daily one.
    f.clock.advance(SignedDuration::from_hours(24));
    make(BackupKind::PreRestore);
    assert!(daily_due(&list_backups(&state.root), f.clock.now()));
}

/// CA-6, CA-7 (database-only archive) and CA-8: the erased trash comes back with the archive, and
/// is not erased again at the next startup.
#[test]
fn a_restored_archive_brings_the_trash_back() {
    let (f, state) = setup();
    assert_eq!(run(purge_trash(&state, &[uid(G1), uid(G2)])), Ok(2));
    let archive = list_backups(&state.root)[0].id.clone();
    // Long after the retention of what the archive holds.
    f.clock.advance(SignedDuration::from_hours(24 * 90));
    let clock: Arc<dyn Clock> = f.clock.clone();
    run(stage_restore(
        state.root.clone(),
        clock,
        state.root.backups().join(&archive),
        vec![archive.clone()],
    ))
    .expect("stage");
    let outcome = startup_sequence(&state.root, f.clock.as_ref()).expect("start");
    assert!(outcome.swapped);
    confirm_restore(&state.root, f.clock.as_ref(), outcome.swap_info.as_ref()).expect("confirm");

    assert_eq!(
        run(erase_expired(
            &f.ctx,
            &state.root,
            outcome.restore_attempted,
            outcome.swap_info.as_ref()
        )),
        Ok(0)
    );
    assert_eq!(groups(&f), 2);
    assert_eq!(f.scalar("SELECT COUNT(*) FROM notes"), 1);
    assert_eq!(
        f.text("SELECT MIN(purge_after) FROM trash_groups"),
        "2026-05-01T00:00:00.000Z"
    );
}

/// Every column of the trash and of the filtered tables, the two columns of a group that a
/// restoration changes left out.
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
             FROM pragma_table_info('{table}')
             WHERE '{table}' <> 'trash_groups' OR name NOT IN ('purge_after', 'updated_at')"
        ));
        f.text(&format!(
            "SELECT coalesce(group_concat(line, char(10)), '') FROM
               (SELECT {columns} AS line FROM {table} ORDER BY id)"
        ))
    })
    .join("\n")
}

/// CA-6 with a complete archive.
#[test]
fn a_complete_archive_holds_the_same_trash() {
    let (f, state) = setup();
    f.exec(&format!(
        "INSERT INTO todo_lists (id, widget_instance_id, name, created_at, updated_at)
         VALUES ('{l}', '{i}', 'L', '{T0}', '{T0}');
         INSERT INTO todos (id, list_id, title, sort_order, created_at, updated_at)
         VALUES ('{t}', '{l}', 'x', 0, '{T0}', '{T0}')",
        l = uid(41),
        i = uid(WIDGET),
        t = uid(410),
    ));
    let before = rows(&f);
    let archive = run(create_backup(
        &state.root,
        f.clock.as_ref(),
        BackupKind::Manual,
        &[],
    ))
    .expect("backup");
    assert_eq!(archive.includes_images, Some(true));
    f.clock.advance(SignedDuration::from_secs(60));
    assert_eq!(run(purge_trash(&state, &[uid(G1), uid(G2)])), Ok(2));
    assert_ne!(rows(&f), before);

    f.clock.advance(SignedDuration::from_hours(24 * 90));
    let clock: Arc<dyn Clock> = f.clock.clone();
    run(stage_restore(
        state.root.clone(),
        clock,
        state.root.backups().join(&archive.id),
        vec![archive.id.clone()],
    ))
    .expect("stage");
    let outcome = startup_sequence(&state.root, f.clock.as_ref()).expect("start");
    confirm_restore(&state.root, f.clock.as_ref(), outcome.swap_info.as_ref()).expect("confirm");
    assert_eq!(
        run(erase_expired(
            &f.ctx,
            &state.root,
            outcome.restore_attempted,
            outcome.swap_info.as_ref()
        )),
        Ok(0)
    );
    assert_eq!(rows(&f), before);
}

/// The `pre-delete` archive shares the safety pool with the other safety copies.
#[test]
fn a_sixth_safety_backup_evicts_the_oldest_of_any_safety_type() {
    let (f, state) = setup();
    let ids: Vec<String> = (0..5)
        .map(|i| {
            f.clock.advance(SignedDuration::from_secs(60));
            let kind = if i % 2 == 0 {
                BackupKind::PreRestore
            } else {
                BackupKind::PreImport
            };
            run(create_backup(&state.root, f.clock.as_ref(), kind, &[]))
                .expect("create")
                .id
        })
        .collect();
    f.clock.advance(SignedDuration::from_secs(60));
    assert_eq!(run(purge_trash(&state, &[uid(G1)])), Ok(1));
    let list = list_backups(&state.root);
    assert_eq!(list.len(), 5);
    assert!(list.iter().all(|b| b.id != ids[0]));
    assert!(list.iter().any(|b| b.kind == BackupKind::PreDelete));
}

// ---- acknowledging the report of a restoration ----------------------------------------------

const PAST: &str = "2026-06-01T00:00:00.000Z";
/// Makes any postponement fail, the rest of the database staying usable.
const BLOCK: &str = "CREATE TRIGGER block BEFORE UPDATE ON trash_groups
     BEGIN SELECT RAISE(ABORT, 'blocked'); END";

fn report(state: &BackupState, outcome: RestoreOutcome, at: &str) {
    write_last_restore(
        &state.root,
        &RestoreReport {
            outcome,
            at: at.to_owned(),
            backup_created_at: None,
            backup_kind: None,
        },
    )
    .expect("report");
}

/// Both groups past their date, after a restoration applied the day before.
fn restored() -> (Fixture, BackupState) {
    let (f, state) = setup();
    f.at(PAST);
    report(&state, RestoreOutcome::Applied, "2026-05-31T00:00:00.000Z");
    (f, state)
}

fn floor(f: &Fixture) -> String {
    f.text("SELECT MIN(purge_after) FROM trash_groups")
}

#[test]
fn a_failed_postponement_keeps_the_report_until_it_succeeds() {
    let (f, state) = restored();
    f.exec(BLOCK);
    let startup = |attempted| run(erase_expired(&f.ctx, &state.root, attempted, None));
    assert!(startup(true).is_err());
    assert!(matches!(
        run(acknowledge_markers(&state)),
        Err(BackupError::Database { .. })
    ));
    assert!(read_last_restore(&state.root).is_some());
    // Second startup: still nothing erased.
    assert!(startup(false).is_err());
    assert_eq!(groups(&f), 2);

    f.exec("DROP TRIGGER block");
    assert_eq!(run(acknowledge_markers(&state)), Ok(()));
    assert!(read_last_restore(&state.root).is_none());
    assert_eq!(floor(&f), "2026-06-30T00:00:00.000Z");
    assert_eq!(startup(false), Ok(0));
    assert_eq!(groups(&f), 2);
}

#[test]
fn a_staged_restoration_keeps_the_report() {
    let (_f, state) = restored();
    state.mark_restart_pending();
    assert_eq!(
        run(acknowledge_markers(&state)),
        Err(BackupError::RestartPending)
    );
    assert!(read_last_restore(&state.root).is_some());
}

#[test]
fn a_report_can_be_acknowledged_without_a_database() {
    let (_f, state) = restored();
    fs::remove_file(state.root.db()).expect("remove");
    assert_eq!(run(acknowledge_markers(&state)), Ok(()));
    assert!(read_last_restore(&state.root).is_none());
    assert!(!state.root.db().exists());
}

#[test]
fn an_unusable_date_postpones_from_now() {
    for at in ["2199-12-20T00:00:00.000Z", "yesterday"] {
        let (f, state) = restored();
        report(&state, RestoreOutcome::Applied, at);
        assert_eq!(run(acknowledge_markers(&state)), Ok(()), "{at}");
        assert_eq!(floor(&f), "2026-07-01T00:00:00.000Z", "{at}");
    }
}

#[test]
fn a_restoration_that_was_not_applied_postpones_nothing() {
    for outcome in [RestoreOutcome::Failed, RestoreOutcome::RolledBack] {
        let (f, state) = restored();
        report(&state, outcome, "2026-05-31T00:00:00.000Z");
        let before = floor(&f);
        assert_eq!(run(acknowledge_markers(&state)), Ok(()));
        assert_eq!(floor(&f), before, "{outcome:?}");
    }
}
