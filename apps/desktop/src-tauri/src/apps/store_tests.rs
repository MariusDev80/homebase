//! Tests of the `app_launchers` store and of the V10 schema, against a real temporary database
//! built with the real migrations (CA-AL-6).

use super::store::{
    count, delete, find, id_of_path, insert, list, reconfirm, set_label, InsertOutcome, NewApp,
    Reconfirmed, MAX_APPS,
};
use crate::backup::test_support::run;
use crate::data::error::DataError;
use crate::data::tests::support::{uid, Fixture, T0};

const MAC: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

/// Signature plus filler: the column only checks the length and the signature.
fn png_of(len: usize) -> Vec<u8> {
    let mut bytes = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    bytes.resize(len, 7);
    bytes
}

fn path_of(n: u32) -> String {
    format!(r"C:\Apps\app{n}.exe")
}

fn new_app<'a>(id: &'a str, path: &'a str, icon: Option<&'a [u8]>) -> NewApp<'a> {
    NewApp {
        id,
        label: "App",
        path,
        file_size: 1234,
        file_write_time: 133_000_000_000_000_000,
        icon_png: icon,
        consent_mac: MAC,
    }
}

fn inserted(outcome: InsertOutcome) -> super::store::AppRow {
    match outcome {
        InsertOutcome::Inserted(row) => row,
        other => panic!("not inserted: {other:?}"),
    }
}

#[test]
fn an_insertion_is_read_back_with_the_clock_instant() {
    let fx = Fixture::create();
    let id = uid(1);
    let path = path_of(1);
    let icon = png_of(100);
    let row = inserted(run(insert(&fx.ctx, &new_app(&id, &path, Some(&icon)))).expect("insert"));
    assert_eq!(row.id, id);
    assert_eq!(row.label, "App");
    assert_eq!(row.path, path);
    assert_eq!(row.file_size, 1234);
    assert_eq!(row.file_write_time, 133_000_000_000_000_000);
    assert_eq!(row.icon_png.as_deref(), Some(icon.as_slice()));
    assert_eq!(row.consent_mac, MAC);
    assert_eq!(row.consented_at, T0);
    assert_eq!(row.created_at, T0);
    assert_eq!(row.updated_at, T0);
    assert_eq!(run(find(&fx.ctx, &id)).expect("find"), Some(row.clone()));
    assert_eq!(run(list(&fx.ctx)).expect("list"), vec![row]);
    assert_eq!(run(count(&fx.ctx)).expect("count"), 1);
    assert_eq!(run(id_of_path(&fx.ctx, &path)).expect("path"), Some(id));
    assert_eq!(
        run(id_of_path(&fx.ctx, r"C:\Apps\other.exe")).expect("path"),
        None
    );
    assert_eq!(run(find(&fx.ctx, &uid(2))).expect("find"), None);
}

#[test]
fn a_row_without_icon_keeps_a_null_icon() {
    let fx = Fixture::create();
    let id = uid(1);
    let path = path_of(1);
    let row = inserted(run(insert(&fx.ctx, &new_app(&id, &path, None))).expect("insert"));
    assert_eq!(row.icon_png, None);
}

#[test]
fn the_same_path_or_id_is_reported_as_existing() {
    let fx = Fixture::create();
    let (first, path) = (uid(1), path_of(1));
    inserted(run(insert(&fx.ctx, &new_app(&first, &path, None))).expect("insert"));
    let by_path = run(insert(&fx.ctx, &new_app(&uid(2), &path, None))).expect("insert");
    assert_eq!(by_path, InsertOutcome::Exists(first.clone()));
    let other_path = path_of(2);
    let by_id = run(insert(&fx.ctx, &new_app(&first, &other_path, None))).expect("insert");
    assert_eq!(by_id, InsertOutcome::Exists(first));
    assert_eq!(run(count(&fx.ctx)).expect("count"), 1);
}

#[test]
fn the_list_stops_at_thirty_programs_inside_the_transaction() {
    let fx = Fixture::create();
    for n in 0..MAX_APPS as u32 {
        let (id, path) = (uid(n + 1), path_of(n));
        inserted(run(insert(&fx.ctx, &new_app(&id, &path, None))).expect("insert"));
    }
    let (id, path) = (uid(99), path_of(99));
    assert_eq!(
        run(insert(&fx.ctx, &new_app(&id, &path, None))).expect("insert"),
        InsertOutcome::LimitReached
    );
    assert_eq!(run(count(&fx.ctx)).expect("count"), MAX_APPS);
    // A duplicate is reported as such even at the limit.
    let dup = run(insert(&fx.ctx, &new_app(&uid(98), &path_of(0), None))).expect("insert");
    assert_eq!(dup, InsertOutcome::Exists(uid(1)));
}

#[test]
fn the_list_is_ordered_by_creation_then_id() {
    let fx = Fixture::create();
    let (a, b, c) = (uid(3), uid(2), uid(1));
    fx.at("2026-01-01T00:00:00.000Z");
    inserted(run(insert(&fx.ctx, &new_app(&a, &path_of(1), None))).expect("a"));
    fx.at("2026-01-02T00:00:00.000Z");
    inserted(run(insert(&fx.ctx, &new_app(&b, &path_of(2), None))).expect("b"));
    fx.at("2026-01-01T00:00:00.000Z");
    inserted(run(insert(&fx.ctx, &new_app(&c, &path_of(3), None))).expect("c"));
    let ids: Vec<String> = run(list(&fx.ctx))
        .expect("list")
        .into_iter()
        .map(|r| r.id)
        .collect();
    // Same instant: by id (c before a); then the later one.
    assert_eq!(ids, vec![c, a, b]);
}

#[test]
fn renaming_changes_the_label_and_the_instant_only() {
    let fx = Fixture::create();
    let (id, path) = (uid(1), path_of(1));
    let icon = png_of(80);
    let before = inserted(run(insert(&fx.ctx, &new_app(&id, &path, Some(&icon)))).expect("insert"));
    fx.at("2026-02-01T00:00:00.000Z");
    let after = run(set_label(&fx.ctx, &id, "Renamed"))
        .expect("rename")
        .expect("row");
    assert_eq!(after.label, "Renamed");
    assert_eq!(after.updated_at, "2026-02-01T00:00:00.000Z");
    assert_eq!(after.consent_mac, before.consent_mac);
    assert_eq!(after.icon_png, before.icon_png);
    assert_eq!(after.consented_at, T0);
    assert_eq!(run(set_label(&fx.ctx, &uid(2), "x")).expect("rename"), None);
}

#[test]
fn a_reconfirmation_replaces_the_fingerprint_icon_and_seal() {
    let fx = Fixture::create();
    let (id, path) = (uid(1), path_of(1));
    let icon = png_of(80);
    inserted(run(insert(&fx.ctx, &new_app(&id, &path, Some(&icon)))).expect("insert"));
    fx.at("2026-03-01T00:00:00.000Z");
    let new_mac = "f".repeat(64);
    let row = run(reconfirm(
        &fx.ctx,
        &id,
        &Reconfirmed {
            file_size: 99,
            file_write_time: 5,
            icon_png: None,
            consent_mac: &new_mac,
        },
    ))
    .expect("reconfirm")
    .expect("row");
    assert_eq!((row.file_size, row.file_write_time), (99, 5));
    assert_eq!(row.icon_png, None, "the old icon is not kept");
    assert_eq!(row.consent_mac, new_mac);
    assert_eq!(row.consented_at, "2026-03-01T00:00:00.000Z");
    assert_eq!(row.updated_at, "2026-03-01T00:00:00.000Z");
    assert_eq!(row.created_at, T0);
    assert_eq!(row.label, "App");
    let gone = run(reconfirm(
        &fx.ctx,
        &uid(2),
        &Reconfirmed {
            file_size: 1,
            file_write_time: 1,
            icon_png: None,
            consent_mac: &new_mac,
        },
    ))
    .expect("reconfirm");
    assert_eq!(gone, None);
}

#[test]
fn deletion_is_idempotent() {
    let fx = Fixture::create();
    let (id, path) = (uid(1), path_of(1));
    inserted(run(insert(&fx.ctx, &new_app(&id, &path, None))).expect("insert"));
    run(delete(&fx.ctx, &id)).expect("delete");
    run(delete(&fx.ctx, &id)).expect("delete again");
    run(delete(&fx.ctx, &uid(7))).expect("delete unknown");
    assert_eq!(run(count(&fx.ctx)).expect("count"), 0);
}

#[test]
fn writes_are_refused_while_a_restoration_is_staged() {
    let fx = Fixture::create();
    let ctx = fx.read_only();
    let (id, path) = (uid(1), path_of(1));
    assert_eq!(
        run(insert(&ctx, &new_app(&id, &path, None))).expect_err("insert"),
        DataError::Unavailable
    );
    assert_eq!(
        run(set_label(&ctx, &id, "x")).expect_err("rename"),
        DataError::Unavailable
    );
    assert_eq!(
        run(delete(&ctx, &id)).expect_err("delete"),
        DataError::Unavailable
    );
    assert!(run(reconfirm(
        &ctx,
        &id,
        &Reconfirmed {
            file_size: 1,
            file_write_time: 1,
            icon_png: None,
            consent_mac: MAC,
        },
    ))
    .is_err());
    // Reading still works.
    assert!(run(list(&ctx)).expect("list").is_empty());
}

#[test]
fn a_missing_database_is_unavailable_not_created() {
    let fx = Fixture::create();
    let ctx = fx.without_disk();
    assert!(run(list(&ctx)).is_err());
    assert!(!fx.dir.path().join("missing.db").exists());
}

// ---- The CHECKs of V10 are a safety net behind the commands ----

const GOOD_AT: &str = "2026-01-01T00:00:00.000Z";

/// An INSERT with valid values, except for the column `column` whose SQL expression is `value`.
fn insert_with(column: &str, value: &str) -> String {
    let mut values = vec![
        ("id", format!("'{}'", uid(1))),
        ("label", "'App'".to_owned()),
        ("path", r"'C:\Apps\app.exe'".to_owned()),
        ("file_size", "10".to_owned()),
        ("file_write_time", "10".to_owned()),
        ("icon_png", "NULL".to_owned()),
        ("consent_mac", format!("'{MAC}'")),
        ("consented_at", format!("'{GOOD_AT}'")),
        ("created_at", format!("'{GOOD_AT}'")),
        ("updated_at", format!("'{GOOD_AT}'")),
    ];
    let slot = values
        .iter_mut()
        .find(|(name, _)| *name == column)
        .expect("column");
    slot.1 = value.to_owned();
    let names: Vec<&str> = values.iter().map(|(n, _)| *n).collect();
    let literals: Vec<&str> = values.iter().map(|(_, v)| v.as_str()).collect();
    format!(
        "INSERT INTO app_launchers ({}) VALUES ({})",
        names.join(", "),
        literals.join(", ")
    )
}

fn blob_literal(bytes: &[u8]) -> String {
    let hex: String = bytes.iter().map(|b| format!("{b:02X}")).collect();
    format!("X'{hex}'")
}

#[test]
fn the_baseline_row_of_the_checks_tests_is_accepted() {
    let fx = Fixture::create();
    assert!(!fx.exec_fails(&insert_with("label", "'App'")));
    assert_eq!(fx.scalar("SELECT COUNT(*) FROM app_launchers"), 1);
}

#[test]
fn every_check_of_v10_refuses_its_violation() {
    let fx = Fixture::create();
    let long_path = format!(r"'C:\{}.exe'", "a".repeat(1021));
    let refused: Vec<(&str, String)> = vec![
        ("id", "'short'".into()),
        ("id", "'0000000g-0000-4000-8000-000000000001'".into()),
        ("label", "''".into()),
        ("label", "'   '".into()),
        ("label", format!("'{}'", "a".repeat(81))),
        ("label", "'a' || char(0)".into()),
        ("path", r"'relative.exe'".into()),
        ("path", r"'C:\Apps\app.bat'".into()),
        ("path", r"'\\srv\s\x.exe'".into()),
        ("path", r"'C:\Apps\a.exe:stream.exe'".into()),
        ("path", r"'C:/Apps/app.exe'".into()),
        ("path", r"'C:\a'".into()),
        ("path", long_path),
        ("path", r"'C:\Apps\app.exe' || char(0) || '.exe'".into()),
        ("file_size", "0".into()),
        ("file_size", "-1".into()),
        ("file_write_time", "-1".into()),
        ("icon_png", "'a text'".into()),
        ("icon_png", blob_literal(&png_of(56))),
        ("icon_png", blob_literal(&png_of(16_385))),
        ("icon_png", blob_literal(&[0_u8; 100])),
        ("consent_mac", format!("'{}'", "a".repeat(63))),
        ("consent_mac", format!("'{}'", "a".repeat(65))),
        ("consent_mac", format!("'{}A'", "a".repeat(63))),
        ("consent_mac", format!("'{}g'", "a".repeat(63))),
        ("consented_at", "'yesterday'".into()),
        ("created_at", "'2026-01-01 00:00:00'".into()),
        ("updated_at", "'2026-01-01T00:00:00Z'".into()),
    ];
    for (column, value) in refused {
        let message = fx
            .exec_error(&insert_with(column, &value))
            .unwrap_or_else(|| panic!("{column} = {value} must be refused"));
        let expected = if value == "'a text'" {
            "cannot store"
        } else {
            "CHECK constraint failed"
        };
        assert!(
            message.contains(expected),
            "{column} = {value}: unexpected error {message}"
        );
    }
    assert_eq!(fx.scalar("SELECT COUNT(*) FROM app_launchers"), 0);
}

#[test]
fn a_label_of_80_four_byte_characters_is_accepted() {
    // 80 characters is at most 320 bytes: the byte limit of the CHECK cannot be reached on its own.
    let fx = Fixture::create();
    let label = format!("'{}'", "\u{1F600}".repeat(80));
    assert_eq!(fx.exec_error(&insert_with("label", &label)), None);
}

#[test]
fn a_null_icon_and_a_maximal_png_are_accepted() {
    let fx = Fixture::create();
    assert!(!fx.exec_fails(&insert_with("icon_png", "NULL")));
    fx.exec("DELETE FROM app_launchers");
    assert!(!fx.exec_fails(&insert_with("icon_png", &blob_literal(&png_of(16_384)))));
    fx.exec("DELETE FROM app_launchers");
    assert!(!fx.exec_fails(&insert_with("icon_png", &blob_literal(&png_of(57)))));
}

#[test]
fn the_path_is_unique_at_the_schema_level() {
    let fx = Fixture::create();
    fx.exec(&insert_with("label", "'App'"));
    let second = insert_with("label", "'App'").replace(&uid(1), &uid(2));
    assert!(fx.exec_fails(&second));
}
