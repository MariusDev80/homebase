//! Shared fixture of the data tests: a temporary database built with the real migrations, a
//! fixed clock, and raw SQL helpers (test code only: production code has none of this).

use crate::backup::sqlite::supported_schema_version;
use crate::backup::test_support::{make_database, run};
use crate::data::{DataCtx, BUSY_TIMEOUT};
use crate::time::clock::FixedClock;
use crate::time::formats::parse_instant;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode};
use sqlx::{Connection, SqliteConnection};
use std::path::Path;
use std::sync::Arc;
use tempfile::TempDir;

pub const T0: &str = "2026-01-01T00:00:00.000Z";

pub struct Fixture {
    pub dir: TempDir,
    pub ctx: DataCtx,
    pub clock: Arc<FixedClock>,
}

impl Fixture {
    pub fn create() -> Self {
        let dir = TempDir::new().expect("dir");
        let db = dir.path().join("homebase.db");
        make_database(&db, supported_schema_version(), false);
        let clock = Arc::new(FixedClock::new(parse_instant(T0).expect("instant")));
        let ctx = DataCtx {
            db,
            clock: clock.clone(),
            busy_timeout: BUSY_TIMEOUT,
            writes_allowed: true,
        };
        Self { dir, ctx, clock }
    }

    /// Moves the fixed clock.
    pub fn at(&self, instant: &str) {
        self.clock.set(parse_instant(instant).expect("instant"));
    }

    /// Same database, writes refused (a restoration is staged, T7).
    pub fn read_only(&self) -> DataCtx {
        DataCtx {
            db: self.ctx.db.clone(),
            clock: self.clock.clone(),
            busy_timeout: BUSY_TIMEOUT,
            writes_allowed: false,
        }
    }

    /// Same clock, a database file that does not exist: any disk access is `Unavailable`.
    pub fn without_disk(&self) -> DataCtx {
        DataCtx {
            db: self.dir.path().join("missing.db"),
            clock: self.clock.clone(),
            busy_timeout: BUSY_TIMEOUT,
            writes_allowed: true,
        }
    }

    async fn open(&self) -> SqliteConnection {
        let options = SqliteConnectOptions::new()
            .filename(&self.ctx.db)
            .foreign_keys(true);
        SqliteConnection::connect_with(&options)
            .await
            .expect("open")
    }

    /// Runs raw statements (separated by `;`) with the checks on.
    pub fn exec(&self, sql: &str) {
        run(async {
            let mut conn = self.open().await;
            sqlx::raw_sql(sqlx::AssertSqlSafe(sql.to_string()))
                .execute(&mut conn)
                .await
                .expect("exec");
            conn.close().await.expect("close");
        });
    }

    /// Runs one statement that the `CHECK`s would refuse (simulates a row written outside the app).
    pub fn exec_unchecked(&self, sql: &str) {
        run(async {
            let mut conn = self.open().await;
            sqlx::query("PRAGMA ignore_check_constraints = ON")
                .execute(&mut conn)
                .await
                .expect("pragma");
            sqlx::raw_sql(sqlx::AssertSqlSafe(sql.to_string()))
                .execute(&mut conn)
                .await
                .expect("exec");
            conn.close().await.expect("close");
        });
    }

    /// `true` if the statements are refused (a `CHECK`, a foreign key...): used to show that the
    /// schema is still a safety net behind the commands' own validation.
    /// The error message of the statements, `None` if they succeed.
    pub fn exec_error(&self, sql: &str) -> Option<String> {
        run(async {
            let mut conn = self.open().await;
            let result = sqlx::raw_sql(sqlx::AssertSqlSafe(sql.to_string()))
                .execute(&mut conn)
                .await;
            conn.close().await.expect("close");
            result.err().map(|e| e.to_string())
        })
    }

    pub fn exec_fails(&self, sql: &str) -> bool {
        run(async {
            let mut conn = self.open().await;
            let result = sqlx::raw_sql(sqlx::AssertSqlSafe(sql.to_string()))
                .execute(&mut conn)
                .await;
            conn.close().await.expect("close");
            result.is_err()
        })
    }

    /// A widget instance `uid(id)` of type `todo` on the shared dashboard `uid(900)` (created on
    /// the first call), to own a note or a todo list.
    pub fn instance(&self, id: u32) {
        self.exec(&format!(
            "INSERT OR IGNORE INTO dashboards
               (id, name, sort_order, icon, theme, theme_version, created_at, updated_at)
             VALUES ('{d}', 'Home', 0, 'th-large', '{{}}', 1, '{T0}', '{T0}');
             INSERT INTO widget_instances
               (id, dashboard_id, widget_type, grid_x, grid_y, grid_w, grid_h, config,
                config_version, created_at, updated_at)
             VALUES ('{i}', '{d}', 'todo', 0, 0, 4, 4, '{{}}', 1, '{T0}', '{T0}')",
            d = uid(900),
            i = uid(id)
        ));
    }

    pub fn scalar(&self, sql: &str) -> i64 {
        run(async {
            let mut conn = self.open().await;
            let value = sqlx::query_scalar::<_, i64>(sqlx::AssertSqlSafe(sql.to_string()))
                .fetch_one(&mut conn)
                .await
                .expect("scalar");
            conn.close().await.expect("close");
            value
        })
    }

    pub fn text(&self, sql: &str) -> String {
        run(async {
            let mut conn = self.open().await;
            let value = sqlx::query_scalar::<_, String>(sqlx::AssertSqlSafe(sql.to_string()))
                .fetch_one(&mut conn)
                .await
                .expect("text");
            conn.close().await.expect("close");
            value
        })
    }
}

/// Deterministic lowercase UUID of a number.
pub fn uid(n: u32) -> String {
    format!("00000000-0000-4000-8000-{n:012x}")
}

/// Columns of a healthy `goals` row, in table order (SQL literals).
const GOAL_BASE: [(&str, &str); 11] = [
    ("id", "'00000000-0000-4000-8000-000000000001'"),
    ("title", "'Farming 30'"),
    ("tag", "'SkyBlock'"),
    ("unit", "'niveaux'"),
    ("current_value", "5"),
    ("target_value", "30"),
    ("due_on", "'2026-06-30'"),
    ("completed_at", "NULL"),
    ("archived_at", "NULL"),
    ("created_at", "'2026-01-01T00:00:00.000Z'"),
    ("updated_at", "'2026-01-01T00:00:00.000Z'"),
];

/// An `INSERT` of a `goals` row with the `CHECK`s switched off, `overrides` replacing columns
/// (`(column, SQL literal)`). With no override the row is healthy.
pub fn goal_insert_sql(overrides: &[(&str, &str)]) -> String {
    let mut columns = Vec::new();
    let mut values = Vec::new();
    for (name, literal) in GOAL_BASE {
        columns.push(name);
        let value = overrides
            .iter()
            .find(|(column, _)| *column == name)
            .map_or(literal, |(_, v)| *v);
        values.push(value);
    }
    format!(
        "PRAGMA ignore_check_constraints = ON; INSERT INTO goals ({}) VALUES ({})",
        columns.join(", "),
        values.join(", ")
    )
}

/// One forged row per `CHECK` of V11 (spec goals-widget CA-G1-2, CA-G1-3): the description and
/// the SQL that inserts it. Shared by the tests of `goal_list` and of the generic restore check (spec backup-restore-checks).
pub fn forged_goal_cases() -> Vec<(String, String)> {
    let long = |n: usize| format!("'{}'", "x".repeat(n));
    let reached = [
        ("current_value", "30"),
        ("completed_at", "'2026-01-02T00:00:00.000Z'"),
    ];
    let with = |extra: &[(&str, &str)]| -> String {
        let mut all: Vec<(&str, &str)> = extra.to_vec();
        all.extend_from_slice(&reached);
        goal_insert_sql(&all)
    };
    let one = |column: &str, value: &str| goal_insert_sql(&[(column, value)]);
    let mut cases: Vec<(String, String)> = Vec::new();
    let mut push = |what: &str, sql: String| cases.push((what.to_owned(), sql));
    push(
        "id uppercase",
        one("id", "'00000000-0000-4000-8000-00000000000A'"),
    );
    push("id too short", one("id", "'abc'"));
    push(
        "id NUL",
        one(
            "id",
            "'00000000-0000-4000-8000-0000000000' || char(0) || '1'",
        ),
    );
    push(
        "id of 36 zeros",
        one("id", "'000000000000000000000000000000000000'"),
    );
    push(
        "id with a moved dash",
        one("id", "'0000000-00000-0000-0000-000000000000'"),
    );
    push("title blank", one("title", "'  '"));
    push("title of 201 characters", one("title", &long(201)));
    push("title NUL", one("title", "'a' || char(0) || 'b'"));
    push("tag blank", one("tag", "'  '"));
    push("tag of 33 characters", one("tag", &long(33)));
    push("tag NUL", one("tag", "'a' || char(0) || 'b'"));
    push("unit blank", one("unit", "'  '"));
    push("unit of 25 characters", one("unit", &long(25)));
    push("unit NUL", one("unit", "'a' || char(0) || 'b'"));
    // Invalid UTF-8 counts one character per bad byte run: the byte CHECKs are reachable.
    let bytes = |n: usize| format!("CAST(X'F0{}' AS TEXT)", "80".repeat(n));
    push("title over 800 bytes", one("title", &bytes(800)));
    push("tag over 128 bytes", one("tag", &bytes(128)));
    push("unit over 96 bytes", one("unit", &bytes(96)));
    push("current_value negative", one("current_value", "-1"));
    push(
        "current_value above the bound",
        with(&[("current_value", "1000000000001"), ("target_value", "30")]),
    );
    push(
        "target_value zero",
        with(&[("target_value", "0"), ("current_value", "0")]),
    );
    push(
        "target_value above the bound",
        goal_insert_sql(&[("target_value", "1000000000001")]),
    );
    push("due_on impossible date", one("due_on", "'2026-02-30'"));
    push("due_on bad shape", one("due_on", "'30/06/2026'"));
    push("due_on before 1900", one("due_on", "'1899-12-31'"));
    push("due_on after 2199", one("due_on", "'2200-01-01'"));
    push(
        "completed_at bad shape",
        with(&[("completed_at", "'2026-01-02'")]),
    );
    push(
        "completed_at impossible date",
        with(&[("completed_at", "'2026-02-30T00:00:00.000Z'")]),
    );
    push("archived_at bad shape", one("archived_at", "'2026-01-02'"));
    push(
        "archived_at impossible date",
        one("archived_at", "'2026-02-30T00:00:00.000Z'"),
    );
    push("created_at bad shape", one("created_at", "'yesterday'"));
    push(
        "created_at before 1900",
        one("created_at", "'1899-12-31T00:00:00.000Z'"),
    );
    push(
        "created_at NUL",
        one("created_at", "'2026-01-01T00:00:00.000Z' || char(0)"),
    );
    push(
        "updated_at after 2200",
        one("updated_at", "'2200-01-01T00:00:01.000Z'"),
    );
    push("updated_at bad shape", one("updated_at", "'2026-01-01'"));
    push(
        "completed_at set while the target is not reached",
        one("completed_at", "'2026-01-02T00:00:00.000Z'"),
    );
    push(
        "completed_at missing while the target is reached",
        goal_insert_sql(&[("current_value", "30")]),
    );
    cases
}

/// Adds a `goals` row whose `current_value` is the text `'abc'` (kept as text by the affinity),
/// which no `CHECK` and no `STRICT` table lets in: `STRICT` is removed from the schema text, the
/// connection reopened, the row inserted, then the original schema text restored (spec
/// goals-widget §4.5). The database file ends up with the exact schema of version 11.
pub fn forge_wrong_type_goal(db: &Path) {
    async fn open(db: &Path) -> SqliteConnection {
        let options = SqliteConnectOptions::new()
            .filename(db)
            .foreign_keys(false)
            .journal_mode(SqliteJournalMode::Delete);
        SqliteConnection::connect_with(&options)
            .await
            .expect("open")
    }
    async fn set_schema(db: &Path, sql: &str) {
        let mut conn = open(db).await;
        sqlx::raw_sql("PRAGMA writable_schema = ON")
            .execute(&mut conn)
            .await
            .expect("writable");
        sqlx::query("UPDATE sqlite_schema SET sql = ?1 WHERE type = 'table' AND name = 'goals'")
            .bind(sql)
            .execute(&mut conn)
            .await
            .expect("schema");
        sqlx::raw_sql("PRAGMA writable_schema = OFF")
            .execute(&mut conn)
            .await
            .expect("off");
        conn.close().await.expect("close");
    }
    run(async {
        let mut conn = open(db).await;
        let original: String = sqlx::query_scalar(
            "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'goals'",
        )
        .fetch_one(&mut conn)
        .await
        .expect("sql");
        conn.close().await.expect("close");
        let relaxed = original.replace(") STRICT", ")");
        assert_ne!(relaxed, original, "the table is STRICT");
        set_schema(db, &relaxed).await;
        let mut conn = open(db).await;
        sqlx::raw_sql(sqlx::AssertSqlSafe(goal_insert_sql(&[(
            "current_value",
            "'abc'",
        )])))
        .execute(&mut conn)
        .await
        .expect("insert");
        conn.close().await.expect("close");
        set_schema(db, &original).await;
    });
}
