//! Tests of `rows` (spec backup-restore-checks), and the fixtures shared with `validate_tests`.

use super::rows::*;
use super::sqlite::supported_schema_version;
use super::test_support::{make_database, run};
use super::validate::{expected_schema, SQLX_MIGRATIONS_DDL};
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode};
use sqlx::{Connection, Row, SqliteConnection};
use std::collections::BTreeSet;
use std::path::Path;
use std::str::FromStr;
use tempfile::TempDir;

const AT: &str = "2026-01-01T00:00:00.000Z";
const D1: &str = "00000000-0000-4000-8000-0000000000d1";
const W1: &str = "00000000-0000-4000-8000-0000000000a1";
const REMINDER: &str = "00000000-0000-4000-8000-0000000000b1";
const HABIT: &str = "00000000-0000-4000-8000-0000000000c1";
const TARGET: &str = "00000000-0000-4000-8000-0000000000e1";
pub(super) const CATEGORY: &str = "00000000-0000-4000-8000-000000000f08";
pub(super) const ARTICLE: &str = "00000000-0000-4000-8000-000000000f09";
pub(super) const IMAGE: &str = "00000000-0000-4000-8000-000000000f0a";

/// One valid row per user table at the supported schema version, parents first.
fn healthy_rows_sql() -> String {
    format!("{}{}", v11_rows_sql(), resource_rows_sql())
}

/// One valid row per table of V12, V14 and V15.
fn resource_rows_sql() -> String {
    format!(
        "INSERT INTO resource_categories (id, parent_id, name, name_key, created_at, updated_at)
           VALUES ('{CATEGORY}', NULL, 'Cat', 'cat', '{AT}', '{AT}');
         INSERT INTO resource_articles (id, category_id, title, body, created_at, updated_at)
           VALUES ('{ARTICLE}', '{CATEGORY}', 'Article', 'Body', '{AT}', '{AT}');
         INSERT INTO resource_article_tags (article_id, tag_key, tag, created_at)
           VALUES ('{ARTICLE}', 'tag', 'Tag', '{AT}');
         INSERT INTO resource_images (id, article_id, path, width, height, byte_size, orphaned_at, created_at, updated_at)
           VALUES ('{IMAGE}', '{ARTICLE}', 'images/{IMAGE}.webp', 4096, 1, 5242880, NULL, '{AT}', '{AT}');
         INSERT INTO resource_link_choices (id, url, choice, created_at, updated_at)
           VALUES ('00000000-0000-4000-8000-000000000f0b', 'https://example.com/', 'trusted', '{AT}', '{AT}');
         INSERT INTO resource_pins (article_id, view, category_id, created_at)
           VALUES ('{ARTICLE}', '{CATEGORY}', '{CATEGORY}', '{AT}');
         INSERT INTO trash_groups (id, origin, deleted_at, purge_after, created_at, updated_at)
           VALUES ('00000000-0000-4000-8000-000000000f0c', 'widget', '{AT}', '2026-01-31T00:00:00.000Z', '{AT}', '{AT}');"
    )
}

/// One valid row per user table of version 11, parents first.
pub(super) fn v11_rows_sql() -> String {
    format!(
        "INSERT INTO settings (key, value, created_at, updated_at) VALUES ('theme', '\"dark\"', '{AT}', '{AT}');
         INSERT INTO dashboards (id, name, sort_order, created_at, updated_at) VALUES ('{D1}', 'Home', 0, '{AT}', '{AT}');
         INSERT INTO widget_instances (id, dashboard_id, widget_type, grid_x, grid_y, grid_w, grid_h, config, config_version, created_at, updated_at)
           VALUES ('{W1}', '{D1}', 'notes', 0, 0, 4, 3, '{{}}', 1, '{AT}', '{AT}');
         INSERT INTO notes (id, widget_instance_id, title, body, created_at, updated_at)
           VALUES ('00000000-0000-4000-8000-000000000f01', '{W1}', 'Title', 'Body', '{AT}', '{AT}');
         INSERT INTO shortcuts (id, label, url, sort_order, created_at, updated_at)
           VALUES ('00000000-0000-4000-8000-000000000f02', 'Label', 'https://example.com', 0, '{AT}', '{AT}');
         INSERT INTO todo_lists (id, widget_instance_id, name, created_at, updated_at)
           VALUES ('00000000-0000-4000-8000-000000000f03', '{W1}', 'List', '{AT}', '{AT}');
         INSERT INTO todos (id, list_id, title, due_on, completed_at, sort_order, created_at, updated_at)
           VALUES ('00000000-0000-4000-8000-000000000f04', '00000000-0000-4000-8000-000000000f03', 'Task', '2026-06-30', NULL, 0, '{AT}', '{AT}');
         INSERT INTO reminders (id, title, start_local, time_zone, rrule, exdates, enabled, next_fire_at, next_fire_key, created_at, updated_at)
           VALUES ('{REMINDER}', 'Remind', '2026-06-30T09:00:00', 'Europe/Paris', NULL, '[]', 1, '2026-06-30T07:00:00.000Z', '2026-06-30T09:00:00', '{AT}', '{AT}');
         INSERT INTO reminder_deliveries (reminder_id, occurrence_key, due_at, outcome, skipped_count, seen_at, created_at, updated_at)
           VALUES ('{REMINDER}', '2026-06-30T09:00:00', '2026-06-30T07:00:00.000Z', 'on_time', 0, NULL, '{AT}', '{AT}');
         INSERT INTO time_sessions (id, kind, label, started_at, ends_at, ended_at, end_reason, created_at, updated_at)
           VALUES ('00000000-0000-4000-8000-000000000f05', 'countdown', '', '2026-06-30T07:00:00.000Z', '2026-06-30T07:25:00.000Z', '2026-06-30T07:25:00.000Z', 'completed', '{AT}', '{AT}');
         INSERT INTO habits (id, title, kind, days_mask, weekly_target, start_on, archived_at, created_at, updated_at)
           VALUES ('{HABIT}', 'Habit', 'days', 127, NULL, '2026-01-01', NULL, '{AT}', '{AT}');
         INSERT INTO habit_checks (habit_id, day_on, created_at, updated_at) VALUES ('{HABIT}', '2026-01-02', '{AT}', '{AT}');
         INSERT INTO net_targets (id, kind, scope, url, host, port, label, consented_at, created_at, updated_at)
           VALUES ('{TARGET}', 'feed', 'public', 'https://example.com/feed.xml', 'example.com', NULL, 'Feed', '{AT}', '{AT}', '{AT}');
         INSERT INTO feed_filters (target_id, authors, title_contains, updated_at) VALUES ('{TARGET}', '[]', '[]', '{AT}');
         INSERT INTO feed_items (target_id, item_id, title, url, published_at, excerpt, author, first_seen_at, last_seen_at)
           VALUES ('{TARGET}', '0123456789abcdef0123456789abcdef', 'Title', 'https://example.com/a', '{AT}', 'Excerpt', 'Author', '{AT}', '{AT}');
         INSERT INTO net_settings (id, feed_interval_minutes, updated_at) VALUES (1, 30, '{AT}');
         INSERT INTO app_launchers (id, label, path, file_size, file_write_time, icon_png, consent_mac, consented_at, created_at, updated_at)
           VALUES ('00000000-0000-4000-8000-000000000f06', 'App', 'C:\\Apps\\a.exe', 1, 0,
                   CAST(X'89504E470D0A1A0A' || zeroblob(60) AS BLOB),
                   'abababababababababababababababababababababababababababababababab', '{AT}', '{AT}', '{AT}');
         INSERT INTO goals (id, title, tag, unit, current_value, target_value, due_on, completed_at, archived_at, created_at, updated_at)
           VALUES ('00000000-0000-4000-8000-000000000f07', 'Farming 30', 'SkyBlock', 'niveaux', 5, 30, '2026-06-30', NULL, NULL, '{AT}', '{AT}');"
    )
}

/// A database at the supported version with one valid row per user table. The rows are written
/// with the `CHECK`s and the foreign keys active, then the fixture proves that it is valid.
pub(super) fn make_healthy_database(path: &Path) {
    make_database(path, supported_schema_version(), false);
    run(async {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .foreign_keys(true)
            .journal_mode(SqliteJournalMode::Delete);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        sqlx::raw_sql(sqlx::AssertSqlSafe(healthy_rows_sql()))
            .execute(&mut conn)
            .await
            .expect("healthy rows");
        let violations = sqlx::query("PRAGMA foreign_key_check")
            .fetch_all(&mut conn)
            .await
            .expect("foreign_key_check");
        assert!(violations.is_empty(), "the fixture breaks a foreign key");
        let rows = sqlx::query("PRAGMA quick_check")
            .fetch_all(&mut conn)
            .await
            .expect("quick_check");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].get::<String, _>(0), "ok");
        conn.close().await.expect("close");
    });
}

/// Runs `sql` on `path` with the `CHECK`s and the foreign keys off, in a single file (no WAL).
pub(super) fn forge(path: &Path, sql: &str) {
    run(async {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .foreign_keys(false)
            .journal_mode(SqliteJournalMode::Delete);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        sqlx::raw_sql("PRAGMA ignore_check_constraints = ON")
            .execute(&mut conn)
            .await
            .expect("pragma");
        sqlx::raw_sql(sqlx::AssertSqlSafe(sql.to_string()))
            .execute(&mut conn)
            .await
            .expect("forge");
        conn.close().await.expect("close");
    });
}

/// `(table, SQL)`: one forged row per table, each breaking a CHECK of the healthy fixture. Only
/// columns that are not keys are changed, so that the foreign key check still passes.
pub(super) fn forged_check_cases() -> Vec<(&'static str, String)> {
    let long = |n: usize, c: &str| format!("replace(hex(zeroblob({n})), '00', '{c}')");
    vec![
        ("settings", "UPDATE settings SET value = 'not json'".into()),
        ("dashboards", "UPDATE dashboards SET icon = 'BAD!'".into()),
        ("dashboards", "UPDATE dashboards SET theme = '[]'".into()),
        (
            "widget_instances",
            "UPDATE widget_instances SET config = '[]'".into(),
        ),
        (
            "notes",
            format!("UPDATE notes SET body = {}", long(100_001, "A")),
        ),
        (
            "shortcuts",
            "UPDATE shortcuts SET url = 'ftp://example.com'".into(),
        ),
        ("todo_lists", "UPDATE todo_lists SET name = '   '".into()),
        ("todos", "UPDATE todos SET important = 2".into()),
        (
            "todos",
            "UPDATE todos SET due_on = NULL, rrule = 'FREQ=DAILY;COUNT=3'".into(),
        ),
        ("reminders", "UPDATE reminders SET enabled = 0".into()),
        (
            "reminder_deliveries",
            "UPDATE reminder_deliveries SET outcome = 'x'".into(),
        ),
        (
            "time_sessions",
            "UPDATE time_sessions SET ended_at = '2026-06-30T07:26:00.000Z'".into(),
        ),
        // V13: the fixture's session is a completed countdown, its reminder an ordinary one.
        (
            "time_sessions",
            "UPDATE time_sessions SET paused_at = '2026-06-30T07:10:00.000Z'".into(),
        ),
        (
            "time_sessions",
            "UPDATE time_sessions SET paused_ms = -1".into(),
        ),
        (
            "time_sessions",
            "UPDATE time_sessions SET ringing = 2".into(),
        ),
        (
            "time_sessions",
            "UPDATE time_sessions SET ringing = 1, kind = 'pomodoro_work'".into(),
        ),
        (
            "time_sessions",
            "UPDATE time_sessions SET ringing = 1, end_reason = 'stopped'".into(),
        ),
        (
            "time_sessions",
            "UPDATE time_sessions SET paused_ms = 1, kind = 'pomodoro_work'".into(),
        ),
        (
            "time_sessions",
            "UPDATE time_sessions SET ended_at = NULL, end_reason = NULL, paused_at = 'x'".into(),
        ),
        (
            "time_sessions",
            "UPDATE time_sessions SET ended_at = NULL, end_reason = NULL, kind = 'pomodoro_work', paused_at = '2026-06-30T07:10:00.000Z'".into(),
        ),
        ("reminders", "UPDATE reminders SET alarm = 2".into()),
        // V16: the fixture's delivery is on time and unseen.
        (
            "reminder_deliveries",
            "UPDATE reminder_deliveries SET rang = 2".into(),
        ),
        (
            "reminder_deliveries",
            "UPDATE reminder_deliveries SET alert_open = 2".into(),
        ),
        (
            "time_sessions",
            "UPDATE time_sessions SET alert_open = 2".into(),
        ),
        ("habits", "UPDATE habits SET kind = 'weekly'".into()),
        (
            "habit_checks",
            "UPDATE habit_checks SET created_at = 'x'".into(),
        ),
        ("net_targets", "UPDATE net_targets SET scope = 'lan'".into()),
        (
            "feed_filters",
            "UPDATE feed_filters SET authors = 'x'".into(),
        ),
        (
            "feed_items",
            format!("UPDATE feed_items SET title = {}", long(301, "A")),
        ),
        (
            "net_settings",
            "UPDATE net_settings SET feed_interval_minutes = 7".into(),
        ),
        (
            "app_launchers",
            "UPDATE app_launchers SET label = ''".into(),
        ),
        ("goals", "UPDATE goals SET current_value = 31".into()),
        (
            "resource_categories",
            "UPDATE resource_categories SET name = '   '".into(),
        ),
        (
            "resource_articles",
            format!("UPDATE resource_articles SET title = {}", long(201, "A")),
        ),
        (
            "resource_article_tags",
            "UPDATE resource_article_tags SET tag = ''".into(),
        ),
        (
            "resource_images",
            "UPDATE resource_images SET path = 'images/../x.webp'".into(),
        ),
        (
            "resource_link_choices",
            "UPDATE resource_link_choices SET url = 'javascript:alert(1)'".into(),
        ),
        (
            "resource_pins",
            "UPDATE resource_pins SET view = 'other'".into(),
        ),
        (
            "trash_groups",
            "UPDATE trash_groups SET purge_after = deleted_at".into(),
        ),
    ]
}

/// A read-only connection to `path`.
async fn open_read_only(path: &Path) -> SqliteConnection {
    let options = SqliteConnectOptions::new().filename(path).read_only(true);
    SqliteConnection::connect_with(&options)
        .await
        .expect("open")
}

/// An in-memory database with every migration of this binary.
async fn trusted_connection() -> SqliteConnection {
    let options = SqliteConnectOptions::from_str("sqlite::memory:").expect("options");
    let mut conn = SqliteConnection::connect_with(&options)
        .await
        .expect("open");
    sqlx::raw_sql(SQLX_MIGRATIONS_DDL)
        .execute(&mut conn)
        .await
        .expect("ddl");
    for m in crate::db::migrations() {
        sqlx::raw_sql(m.sql).execute(&mut conn).await.expect("sql");
    }
    conn
}

fn user_tables() -> BTreeSet<String> {
    run(expected_schema(supported_schema_version()))
        .expect("schema")
        .into_iter()
        .filter(|(kind, name, _, _)| {
            kind == "table" && !name.starts_with("sqlite_") && name != "_sqlx_migrations"
        })
        .map(|(_, name, _, _)| name)
        .collect()
}

#[test]
fn every_user_table_has_a_forged_check_case() {
    let cased: BTreeSet<String> = forged_check_cases()
        .into_iter()
        .map(|(table, _)| table.to_owned())
        .collect();
    let tables = user_tables();
    assert_eq!(tables.len(), 25);
    assert_eq!(cased, tables);
}

#[test]
fn the_trusted_text_columns_are_deterministic_and_complete() {
    let supported = supported_schema_version();
    let first = run(trusted_text_columns(supported)).expect("first");
    let second = run(trusted_text_columns(supported)).expect("second");
    assert_eq!(first, second);
    let names: Vec<&str> = first.iter().map(|t| t.table.as_str()).collect();
    let mut sorted = names.clone();
    sorted.sort_unstable();
    assert_eq!(names, sorted, "sorted by table");
    let columns = |table: &str| -> Vec<String> {
        first
            .iter()
            .find(|t| t.table == table)
            .map(|t| t.columns.clone())
            .unwrap_or_default()
    };
    assert!(columns("goals").contains(&"title".to_owned()));
    assert!(columns("notes").contains(&"body".to_owned()));
    assert!(columns("_sqlx_migrations").contains(&"description".to_owned()));
    // `cid` order: `notes` is (id, widget_instance_id, title, body, created_at, updated_at).
    assert_eq!(
        columns("notes"),
        [
            "id",
            "widget_instance_id",
            "title",
            "body",
            "created_at",
            "updated_at"
        ]
    );
    assert!(!columns("app_launchers").contains(&"icon_png".to_owned()));
    assert!(!columns("goals").contains(&"current_value".to_owned()));
    let present: BTreeSet<String> = names.iter().map(|n| (*n).to_owned()).collect();
    let mut wanted = user_tables();
    wanted.insert("_sqlx_migrations".into());
    assert_eq!(present, wanted);
}

#[test]
fn text_columns_of_keeps_text_columns_of_any_case() {
    let tables = run(async {
        let options = SqliteConnectOptions::from_str("sqlite::memory:").expect("options");
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        sqlx::raw_sql(
            "CREATE TABLE t (a text, n INTEGER) STRICT; CREATE TABLE u (n INTEGER) STRICT;",
        )
        .execute(&mut conn)
        .await
        .expect("create");
        text_columns_of(&mut conn).await.expect("columns")
    });
    assert_eq!(
        tables,
        vec![TextColumns {
            table: "t".into(),
            columns: vec!["a".into()]
        }]
    );
}

#[test]
fn schema_guards_on_declared_types_and_column_names() {
    run(async {
        let mut conn = trusted_connection().await;
        let columns = sqlx::query(
            "SELECT m.name, p.name, upper(p.type), l.strict \
             FROM sqlite_schema AS m, pragma_table_xinfo(m.name) AS p, pragma_table_list AS l \
             WHERE m.type = 'table' AND m.name NOT LIKE 'sqlite\\_%' ESCAPE '\\' \
             AND l.name = m.name AND l.schema = 'main'",
        )
        .fetch_all(&mut conn)
        .await
        .expect("columns");
        assert!(!columns.is_empty());
        for row in &columns {
            let (table, column): (String, String) = (row.get(0), row.get(1));
            let (declared, strict): (String, i64) = (row.get(2), row.get(3));
            assert!(
                !["rowid", "oid", "_rowid_"].contains(&column.to_ascii_lowercase().as_str()),
                "{table}.{column} hides the rowid"
            );
            if table != "_sqlx_migrations" {
                assert_eq!(strict, 1, "{table} is not STRICT");
                assert!(
                    ["TEXT", "INTEGER", "BLOB"].contains(&declared.as_str()),
                    "{table}.{column} has the type {declared}"
                );
            }
        }
        conn.close().await.expect("close");
    });
}

/// `'A'` followed by `n` bytes `0x80`: continuation bytes, which `length()` does not count.
fn continuation_note_sql(n: usize) -> String {
    format!("UPDATE notes SET body = 'A' || unhex(replace(hex(zeroblob({n})), '00', '80'))")
}

/// Writes `sql` on a healthy database and runs the size check on it.
fn size_fault_after(sql: &str) -> (Option<TextFault>, String) {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("m.db");
    make_healthy_database(&path);
    forge(&path, sql);
    let fault = run(async {
        let tables = trusted_sized_columns(supported_schema_version())
            .await
            .expect("tables");
        let mut conn = open_read_only(&path).await;
        let fault = check_row_sizes(&mut conn, &tables).await.expect("sizes");
        conn.close().await.expect("close");
        fault
    });
    let version: String = run(async {
        let mut conn = open_read_only(&path).await;
        let v: String = sqlx::query_scalar("SELECT sqlite_version()")
            .fetch_one(&mut conn)
            .await
            .expect("version");
        conn.close().await.expect("close");
        v
    });
    (fault, version)
}

#[test]
fn a_row_of_more_than_a_mebibyte_of_text_is_reported() {
    let (fault, version) = size_fault_after(&continuation_note_sql(1_048_576));
    println!("sqlite_version() = {version}");
    assert_eq!(
        fault,
        Some(TextFault::RowTooLarge {
            table: "notes".into()
        })
    );
}

#[test]
fn a_legitimate_maximal_note_is_not_reported() {
    // 100 000 emoji: 400 000 bytes, the largest legitimate row (S6).
    let (fault, _) = size_fault_after(
        "UPDATE notes SET body = replace(hex(zeroblob(100000)), '00', char(128512))",
    );
    assert_eq!(fault, None);
}

/// The size of the note of the end to end test, shared with `validate_tests`.
pub(super) fn oversized_note_sql() -> String {
    continuation_note_sql(1_048_576)
}

// ---- Lot RC2: UTF-8 scan ----

/// Writes `sql` on a healthy database and runs the UTF-8 scan of every trusted text column.
fn text_fault_after(sql: &str) -> Option<TextFault> {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("m.db");
    make_healthy_database(&path);
    if !sql.is_empty() {
        forge(&path, sql);
    }
    scan_after(&path)
}

fn scan_after(path: &Path) -> Option<TextFault> {
    run(async {
        let tables = trusted_text_columns(supported_schema_version())
            .await
            .expect("tables");
        let mut conn = open_read_only(path).await;
        let fault = scan_text(&mut conn, &tables).await.expect("scan");
        conn.close().await.expect("close");
        fault
    })
}

#[test]
fn every_text_column_with_invalid_utf8_is_reported() {
    assert_eq!(text_fault_after(""), None, "the healthy fixture is clean");
    let tables = run(trusted_text_columns(supported_schema_version())).expect("tables");
    let mut count = 0;
    for t in &tables {
        for column in &t.columns {
            let sql = format!(
                "UPDATE \"{}\" SET \"{}\" = CAST(X'41C3' AS TEXT)",
                t.table, column
            );
            assert_eq!(
                text_fault_after(&sql),
                Some(TextFault::InvalidUtf8 {
                    table: t.table.clone(),
                    column: column.clone()
                }),
                "{}.{}",
                t.table,
                column
            );
            count += 1;
        }
    }
    assert!(count > 40, "{count} columns covered");
}

#[test]
fn invalid_utf8_sequences_are_reported_and_valid_ones_are_not() {
    for hex in ["C3", "EDA080", "C080", "F4908080", "80"] {
        let sql = format!("UPDATE goals SET title = CAST(X'{hex}' AS TEXT)");
        assert_eq!(
            text_fault_after(&sql),
            Some(TextFault::InvalidUtf8 {
                table: "goals".into(),
                column: "title".into()
            }),
            "{hex}"
        );
    }
    for value in [
        "'é'",
        "char(128512)",
        "'a' || char(0) || 'b'",
        "char(1114111)",
    ] {
        let sql = format!("UPDATE goals SET title = {value}");
        assert_eq!(text_fault_after(&sql), None, "{value}");
    }
}

const SHORTCUT_BAD: &str = "CAST(X'41C3' AS TEXT)";

/// `n` extra healthy shortcuts (the fixture already holds one), rowids following the first.
fn more_shortcuts_sql(n: usize) -> String {
    format!(
        "WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < {n}) \
         INSERT INTO shortcuts (id, label, url, sort_order, created_at, updated_at) \
         SELECT 'extra-' || i, 'L', 'https://example.com', i, '{AT}', '{AT}' FROM s;"
    )
}

#[test]
fn the_scan_pages_through_every_row_including_negative_rowids() {
    let shortcuts = Some(TextFault::InvalidUtf8 {
        table: "shortcuts".into(),
        column: "label".into(),
    });
    // 100 rows, the 70th is invalid.
    let hundred = more_shortcuts_sql(99);
    assert_eq!(
        text_fault_after(&format!(
            "{hundred} UPDATE shortcuts SET label = {SHORTCUT_BAD} \
             WHERE rowid = (SELECT rowid FROM shortcuts ORDER BY rowid LIMIT 1 OFFSET 69)"
        )),
        shortcuts
    );
    // Forged negative rowids, in front of everything else.
    for rowid in ["-5", "-9223372036854775808"] {
        let insert = format!(
            "INSERT INTO shortcuts (rowid, id, label, url, sort_order, created_at, updated_at) \
             VALUES ({rowid}, 'neg', {SHORTCUT_BAD}, 'https://example.com', 0, '{AT}', '{AT}')"
        );
        assert_eq!(
            text_fault_after(&format!("{hundred} {insert}")),
            shortcuts,
            "rowid {rowid}"
        );
    }
    // Exact page boundaries.
    for total in [32usize, 64] {
        assert_eq!(
            text_fault_after(&more_shortcuts_sql(total - 1)),
            None,
            "{total}"
        );
    }
    // An invalid row as the very last of a full last page.
    assert_eq!(
        text_fault_after(&format!(
            "{} UPDATE shortcuts SET label = {SHORTCUT_BAD} WHERE rowid = (SELECT max(rowid) FROM shortcuts)",
            more_shortcuts_sql(63)
        )),
        shortcuts
    );
}

#[test]
fn the_sized_columns_add_the_blob_columns_to_the_text_ones() {
    let supported = supported_schema_version();
    let sized = run(trusted_sized_columns(supported)).expect("sized");
    let text = run(trusted_text_columns(supported)).expect("text");
    let columns = |tables: &[TextColumns], table: &str| -> Vec<String> {
        tables
            .iter()
            .find(|t| t.table == table)
            .map(|t| t.columns.clone())
            .unwrap_or_default()
    };
    assert!(columns(&sized, "app_launchers").contains(&"icon_png".to_owned()));
    assert!(columns(&sized, "_sqlx_migrations").contains(&"checksum".to_owned()));
    assert!(!columns(&text, "_sqlx_migrations").contains(&"checksum".to_owned()));
    for t in &text {
        let all = columns(&sized, &t.table);
        assert!(t.columns.iter().all(|c| all.contains(c)), "{}", t.table);
    }
}

#[test]
fn an_oversized_blob_is_reported_by_the_size_check() {
    let (fault, _) = size_fault_after(
        "UPDATE _sqlx_migrations SET checksum = zeroblob(1048577) WHERE version = 1",
    );
    assert_eq!(
        fault,
        Some(TextFault::RowTooLarge {
            table: "_sqlx_migrations".into()
        })
    );
}
