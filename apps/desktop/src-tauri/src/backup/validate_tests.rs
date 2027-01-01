//! Tests of `validate` (spec 4.7, checks 8 and 9, and the zip slip allow-list).

use super::archive::Limits;
use super::create::create_backup;
use super::error::{ArchiveProblem, BackupError};
use super::manifest::{Manifest, ManifestFile, MANIFEST_FORMAT, MANIFEST_VERSION};
use super::names::BackupKind;
use super::paths::DataRoot;
use super::rows_tests::{
    forge, forged_check_cases, make_healthy_database, oversized_note_sql, v11_rows_sql, ARTICLE,
    CATEGORY, IMAGE,
};
use super::sqlite::supported_schema_version;
use super::test_support::{make_database, make_database_with_migrator, run};
use super::validate::*;
use crate::time::clock::FixedClock;
use crate::time::formats::parse_instant;
use sha2::{Digest, Sha256, Sha384};
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode};
use sqlx::{Connection, SqliteConnection};
use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use tempfile::TempDir;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

const UUID: &str = "3f0c2a5e-8f0b-4c55-9a43-0d2a1d6c9b11";
const PNG: &[u8] = &[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4];

fn image_name() -> String {
    format!("{UUID}.png")
}

/// Bytes of a database at `version`, after running `sql` on it (single file, no WAL).
fn db_bytes(version: i64, sql: &str) -> Vec<u8> {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("m.db");
    make_database(&path, version, true);
    run(async {
        let options = SqliteConnectOptions::new()
            .filename(&path)
            .foreign_keys(false)
            .journal_mode(SqliteJournalMode::Delete);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        sqlx::raw_sql(sqlx::AssertSqlSafe(sql.to_string()))
            .execute(&mut conn)
            .await
            .expect("mutate");
        conn.close().await.expect("close");
    });
    fs::read(&path).expect("read")
}

fn sha(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn manifest_for(db: &[u8], images: &[(String, Vec<u8>)], schema_version: i64) -> Manifest {
    let mut files = vec![ManifestFile {
        path: "homebase.db".into(),
        size: db.len() as u64,
        sha256: sha(db),
    }];
    for (name, data) in images {
        files.push(ManifestFile {
            path: format!("images/{name}"),
            size: data.len() as u64,
            sha256: sha(data),
        });
    }
    Manifest {
        format: MANIFEST_FORMAT.into(),
        format_version: MANIFEST_VERSION,
        created_at: "2026-10-21T08:15:00.123Z".into(),
        kind: BackupKind::Manual,
        app_version: "0.0.0".into(),
        schema_version,
        includes_images: !images.is_empty(),
        files,
    }
}

/// Writes a zip with exactly these entries (names as given); images are Stored.
fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
    let mut zip = ZipWriter::new(File::create(path).expect("create"));
    for (name, data) in entries {
        let method = if name.starts_with("images/") {
            CompressionMethod::Stored
        } else {
            CompressionMethod::Deflated
        };
        zip.start_file(
            *name,
            SimpleFileOptions::default().compression_method(method),
        )
        .expect("start");
        zip.write_all(data).expect("write");
    }
    zip.finish().expect("finish");
}

/// A consistent archive: database, images, manifest (changed by `tweak`).
fn archive(
    dir: &Path,
    db: &[u8],
    images: &[(String, Vec<u8>)],
    schema_version: i64,
    tweak: impl FnOnce(&mut Manifest),
) -> PathBuf {
    let mut manifest = manifest_for(db, images, schema_version);
    tweak(&mut manifest);
    let json = serde_json::to_vec(&manifest).expect("json");
    let image_names: Vec<String> = images.iter().map(|(n, _)| format!("images/{n}")).collect();
    let mut entries: Vec<(&str, &[u8])> = vec![("homebase.db", db)];
    for (name, (_, data)) in image_names.iter().zip(images) {
        entries.push((name, data));
    }
    entries.push(("manifest.json", &json));
    let path = dir.join("a.zip");
    write_zip(&path, &entries);
    path
}

fn good_archive(dir: &Path) -> PathBuf {
    archive(
        dir,
        &db_bytes(3, ""),
        &[(image_name(), PNG.to_vec())],
        3,
        |_| {},
    )
}

fn listing(dir: &Path) -> BTreeSet<String> {
    fn walk(base: &Path, dir: &Path, out: &mut BTreeSet<String>) {
        for entry in fs::read_dir(dir).expect("dir") {
            let path = entry.expect("entry").path();
            if path.is_dir() {
                walk(base, &path, out);
            }
            out.insert(
                path.strip_prefix(base)
                    .expect("prefix")
                    .to_string_lossy()
                    .replace('\\', "/"),
            );
        }
    }
    let mut out = BTreeSet::new();
    walk(dir, dir, &mut out);
    out
}

/// Extracts into `<archive dir>/dest` and checks that a failure leaves the directory untouched.
fn try_extract(archive: &Path) -> Result<Manifest, BackupError> {
    let dir = archive.parent().expect("parent");
    let before = listing(dir);
    let dest = dir.join("dest");
    let result = run(extract_validated(archive, &dest));
    if result.is_err() {
        assert!(!dest.exists(), "dest must be removed on failure");
        assert_eq!(listing(dir), before, "nothing written outside dest");
    }
    result
}

fn refused(archive: &Path) -> ArchiveProblem {
    match try_extract(archive).expect_err("must be refused") {
        BackupError::InvalidArchive { problem } => problem,
        other => panic!("unexpected error {other:?}"),
    }
}

fn expect_problem(archive: &Path, wanted: ArchiveProblem) {
    assert_eq!(refused(archive), wanted);
}

fn db_archive(dir: &TempDir, version: i64, sql: &str) -> PathBuf {
    archive(dir.path(), &db_bytes(version, sql), &[], version, |_| {})
}

fn find_all(haystack: &[u8], needle: &[u8]) -> Vec<usize> {
    haystack
        .windows(needle.len())
        .enumerate()
        .filter(|(_, w)| *w == needle)
        .map(|(i, _)| i)
        .collect()
}

#[test]
fn archive_from_create_backup_is_accepted_in_a_path_with_spaces_and_accents() {
    let dir = TempDir::new().expect("tmp");
    let root = DataRoot::new(dir.path().join("données de Marius"));
    fs::create_dir_all(root.images()).expect("images");
    make_database(&root.db(), 3, true);
    fs::write(root.images().join(image_name()), PNG).expect("image");
    let clock = FixedClock::new(parse_instant("2026-10-21T08:15:00.123Z").expect("instant"));
    let info = run(create_backup(&root, &clock, BackupKind::Manual, &[])).expect("create");
    let archive = root.backups().join(&info.id);

    let dest = dir.path().join("restauré é ü");
    let manifest = run(extract_validated(&archive, &dest)).expect("accepted");
    assert_eq!(manifest.schema_version, 3);
    let files: Vec<String> = listing(&dest).into_iter().collect();
    // S2: no -wal / -shm / -journal companion is created by the inspection.
    assert_eq!(
        files,
        vec![
            "homebase.db".to_owned(),
            "images".to_owned(),
            format!("images/{}", image_name()),
            "manifest.json".to_owned(),
        ]
    );
    assert_eq!(
        fs::read(dest.join("images").join(image_name())).expect("img"),
        PNG
    );
    let written: Manifest =
        serde_json::from_slice(&fs::read(dest.join("manifest.json")).expect("m")).expect("json");
    assert_eq!(written, manifest);
}

#[test]
fn existing_dest_is_refused_and_left_alone() {
    let dir = TempDir::new().expect("tmp");
    let archive = good_archive(dir.path());
    let dest = dir.path().join("dest");
    fs::create_dir(&dest).expect("dest");
    fs::write(dest.join("keep.txt"), b"x").expect("keep");
    let err = run(extract_validated(&archive, &dest)).expect_err("refused");
    assert_eq!(
        err,
        BackupError::Io {
            code: "AlreadyExists".into()
        }
    );
    assert!(dest.join("keep.txt").exists());
}

#[test]
fn zip_structure_errors() {
    let dir = TempDir::new().expect("tmp");
    let good = good_archive(dir.path());
    let bytes = fs::read(&good).expect("read");

    // No EOCD.
    let no_eocd = dir.path().join("b.zip");
    fs::write(&no_eocd, &bytes[..bytes.len() - 30]).expect("write");
    let work = TempDir::new().expect("tmp");
    let copy = work.path().join("a.zip");
    fs::copy(&no_eocd, &copy).expect("copy");
    expect_problem(&copy, ArchiveProblem::NotZip);

    let patch = |f: &dyn Fn(&mut Vec<u8>)| {
        let mut b = bytes.clone();
        f(&mut b);
        let w = TempDir::new().expect("tmp");
        let p = w.path().join("a.zip");
        fs::write(&p, b).expect("write");
        (w, p)
    };
    let eocd = |b: &Vec<u8>| *find_all(b, b"PK\x05\x06").last().expect("eocd");

    // Forged entry count above the limit.
    let (_w, p) = patch(&|b| {
        let e = eocd(b);
        b[e + 10..e + 12].copy_from_slice(&20_001u16.to_le_bytes());
    });
    expect_problem(&p, ArchiveProblem::TooManyEntries);
    // zip64 markers.
    let (_w, p) = patch(&|b| {
        let e = eocd(b);
        b[e + 10..e + 12].copy_from_slice(&0xFFFFu16.to_le_bytes());
    });
    expect_problem(&p, ArchiveProblem::Zip64);
    // Reduced limits.
    let limits = Limits {
        max_db_bytes: 10,
        ..Limits::default()
    };
    let dest = dir.path().join("dest");
    let err = run(extract_validated_with(&good, &dest, &limits)).expect_err("limit");
    assert_eq!(
        err,
        BackupError::InvalidArchive {
            problem: ArchiveProblem::EntryTooLarge
        }
    );
    assert!(!dest.exists());
}

#[test]
fn zip_slip_and_reserved_names_are_refused() {
    let bad_names = [
        "../x",
        "../homebase.db",
        "/x",
        "/homebase.db",
        "C:/x",
        "C:\\x",
        "images/../homebase.db",
        "images\\x.webp",
        "images\\..\\..\\x",
        "\\\\server\\share\\x",
        "homebase.db:ads",
        "manifest.json:ads",
        "images/sub/x.webp",
        &format!("IMAGES/{UUID}.png"),
        &format!("images/{UUID}.svg"),
        &format!("images/{UUID}.png:ads"),
        "images/x.svg",
        "CON",
        "NUL",
        "images/CON",
        &format!("images/{UUID}.png."),
        &format!("images/{UUID}.png "),
        "Homebase.db",
    ];
    for name in bad_names {
        let dir = TempDir::new().expect("tmp");
        let path = dir.path().join("a.zip");
        write_zip(
            &path,
            &[
                ("homebase.db", b"x"),
                (name, b"x"),
                ("manifest.json", b"{}"),
            ],
        );
        assert_eq!(refused(&path), ArchiveProblem::UnexpectedEntry, "{name}");
    }
    // Directory entry.
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("a.zip");
    let mut zip = ZipWriter::new(File::create(&path).expect("create"));
    let options = SimpleFileOptions::default();
    zip.start_file("homebase.db", options).expect("start");
    zip.write_all(b"x").expect("write");
    zip.add_directory("images/", options).expect("dir");
    zip.start_file("manifest.json", options).expect("start");
    zip.write_all(b"{}").expect("write");
    zip.finish().expect("finish");
    assert_eq!(refused(&path), ArchiveProblem::UnexpectedEntry);
}

#[test]
fn duplicate_entry_is_refused() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("a.zip");
    write_zip(
        &path,
        &[
            ("homebase.db", b"aaa"),
            ("homebase.dX", b"bbb"),
            ("manifest.json", b"{}"),
        ],
    );
    let mut bytes = fs::read(&path).expect("read");
    for i in find_all(&bytes, b"homebase.dX") {
        bytes[i + 10] = b'b';
    }
    fs::write(&path, bytes).expect("write");
    expect_problem(&path, ArchiveProblem::TooManyEntries);
}

#[test]
fn central_directory_name_decides_not_the_local_header() {
    let dir = TempDir::new().expect("tmp");
    let good = good_archive(dir.path());
    let mut bytes = fs::read(&good).expect("read");
    // Local header of the image says "../" + part of the name; the central name is untouched.
    let local = find_all(&bytes, b"PK\x03\x04")[1];
    bytes[local + 30..local + 33].copy_from_slice(b"../");
    let work = TempDir::new().expect("tmp");
    let path = work.path().join("a.zip");
    fs::write(&path, bytes).expect("write");
    // The local header disagrees with the central directory: refused, nothing extracted.    expect_problem(&path, ArchiveProblem::CorruptEntry);
}

#[test]
fn encrypted_and_unknown_method_are_refused() {
    let dir = TempDir::new().expect("tmp");
    let good = good_archive(dir.path());
    let bytes = fs::read(&good).expect("read");
    let central = find_all(&bytes, b"PK\x01\x02");
    let local = find_all(&bytes, b"PK\x03\x04");
    let mut enc = bytes.clone();
    enc[central[1] + 8] |= 1;
    enc[local[1] + 6] |= 1;
    let w = TempDir::new().expect("tmp");
    fs::write(w.path().join("a.zip"), enc).expect("write");
    expect_problem(&w.path().join("a.zip"), ArchiveProblem::EncryptedEntry);
    let mut method = bytes;
    method[central[1] + 10..central[1] + 12].copy_from_slice(&12u16.to_le_bytes());
    method[local[1] + 8..local[1] + 10].copy_from_slice(&12u16.to_le_bytes());
    let w = TempDir::new().expect("tmp");
    fs::write(w.path().join("a.zip"), method).expect("write");
    expect_problem(
        &w.path().join("a.zip"),
        ArchiveProblem::UnsupportedCompression,
    );
}

#[test]
fn declared_size_different_from_the_data_is_refused() {
    // Deflated database whose declared (and listed) size is wrong in both directions.
    for delta in [-5i64, 5] {
        let dir = TempDir::new().expect("tmp");
        let db = db_bytes(3, "");
        let declared = (db.len() as i64 + delta) as u32;
        let good = archive(dir.path(), &db, &[], 3, |m| {
            m.files[0].size = u64::from(declared);
        });
        let mut bytes = fs::read(&good).expect("read");
        let central = find_all(&bytes, b"PK\x01\x02")[0];
        let local = find_all(&bytes, b"PK\x03\x04")[0];
        bytes[central + 24..central + 28].copy_from_slice(&declared.to_le_bytes());
        bytes[local + 22..local + 26].copy_from_slice(&declared.to_le_bytes());
        fs::write(&good, bytes).expect("write");
        let wanted = if delta < 0 {
            ArchiveProblem::CorruptEntry
        } else {
            ArchiveProblem::SizeMismatch
        };
        assert_eq!(refused(&good), wanted, "{delta}");
    }
}

#[test]
fn manifest_errors() {
    let db = db_bytes(3, "");
    let image = [(image_name(), PNG.to_vec())];
    let case = |tweak: &dyn Fn(&mut Manifest), with_image: bool| {
        let dir = TempDir::new().expect("tmp");
        let images: &[(String, Vec<u8>)] = if with_image { &image } else { &[] };
        let path = archive(dir.path(), &db, images, 3, |m| tweak(m));
        (dir, refused(&path))
    };
    assert_eq!(
        case(&|m| m.format_version = 2, false).1,
        ArchiveProblem::UnsupportedFormat
    );
    assert_eq!(
        case(&|m| m.files[0].sha256 = "0".repeat(64), false).1,
        ArchiveProblem::ChecksumMismatch
    );
    assert_eq!(
        case(&|m| m.files[1].sha256 = "0".repeat(64), true).1,
        ArchiveProblem::ChecksumMismatch
    );
    assert_eq!(
        case(&|m| m.files[0].size += 1, false).1,
        ArchiveProblem::ManifestMismatch
    );
    assert_eq!(
        case(
            &|m| m.files.push(ManifestFile {
                path: format!("images/{UUID}.png"),
                size: 1,
                sha256: "0".repeat(64)
            }),
            false
        )
        .1,
        ArchiveProblem::ManifestMismatch
    );
    assert_eq!(
        case(
            &|m| {
                m.files.pop();
            },
            true
        )
        .1,
        ArchiveProblem::ManifestMismatch
    );

    // Raw manifests: absent, invalid, unknown field.
    let raw = |entries: &[(&str, &[u8])]| {
        let dir = TempDir::new().expect("tmp");
        let path = dir.path().join("a.zip");
        write_zip(&path, entries);
        (refused(&path), dir)
    };
    assert_eq!(
        raw(&[("homebase.db", &db)]).0,
        ArchiveProblem::MissingManifest
    );
    assert_eq!(
        raw(&[("manifest.json", b"{}")]).0,
        ArchiveProblem::MissingDatabase
    );
    assert_eq!(
        raw(&[("homebase.db", &db), ("manifest.json", b"not json")]).0,
        ArchiveProblem::InvalidManifest
    );
    let mut value = serde_json::to_value(manifest_for(&db, &[], 3)).expect("value");
    value["extra"] = serde_json::json!(1);
    let json = serde_json::to_vec(&value).expect("json");
    assert_eq!(
        raw(&[("homebase.db", &db), ("manifest.json", &json)]).0,
        ArchiveProblem::InvalidManifest
    );
}

#[test]
fn image_content_must_match_its_extension() {
    let db = db_bytes(3, "");
    // A .png holding text.
    let dir = TempDir::new().expect("tmp");
    let text = [(image_name(), b"hello, not a png at all".to_vec())];
    let path = archive(dir.path(), &db, &text, 3, |_| {});
    expect_problem(&path, ArchiveProblem::ImageTypeMismatch);
    // A .jpg holding a PNG, and a .png holding a JPEG.
    for (name, data) in [
        (format!("{UUID}.jpg"), PNG.to_vec()),
        (
            format!("{UUID}.png"),
            vec![0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0, 0, 0, 0, 0],
        ),
        (format!("{UUID}.webp"), PNG.to_vec()),
        (format!("{UUID}.gif"), b"GIF8".to_vec()),
    ] {
        let dir = TempDir::new().expect("tmp");
        let path = archive(dir.path(), &db, &[(name.clone(), data)], 3, |_| {});
        assert_eq!(refused(&path), ArchiveProblem::ImageTypeMismatch, "{name}");
    }
    // Matching signatures are accepted.
    let dir = TempDir::new().expect("tmp");
    let ok = [
        (format!("{UUID}.jpeg"), vec![0xFF, 0xD8, 0xFF, 0xE0, 1]),
        (
            "4a1d3b6f-9a1c-4d66-8b54-1e3b2e7d0c22.gif".to_owned(),
            b"GIF89a....".to_vec(),
        ),
    ];
    let path = archive(dir.path(), &db, &ok, 3, |_| {});
    try_extract(&path).expect("accepted");
}

#[test]
fn not_a_sqlite_database() {
    let dir = TempDir::new().expect("tmp");
    let path = archive(dir.path(), &[b'x'; 5000], &[], 3, |_| {});
    expect_problem(&path, ArchiveProblem::NotSqlite);
}

#[test]
fn inspection_order_and_migration_table() {
    let cases: [(&str, &str, ArchiveProblem); 11] = [
        ("empty file", "", ArchiveProblem::NotHomebase),
        (
            "no migrations table",
            "DROP TABLE _sqlx_migrations",
            ArchiveProblem::NotHomebase,
        ),
        (
            "view",
            "DROP TABLE _sqlx_migrations; CREATE VIEW _sqlx_migrations AS SELECT 1 AS version",
            ArchiveProblem::UnexpectedSchema,
        ),
        (
            "virtual table",
            "DROP TABLE _sqlx_migrations; CREATE VIRTUAL TABLE _sqlx_migrations USING fts5(a)",
            ArchiveProblem::UnexpectedSchema,
        ),
        (
            "extra column",
            "ALTER TABLE _sqlx_migrations ADD COLUMN extra TEXT",
            ArchiveProblem::UnexpectedSchema,
        ),
        (
            "generated column",
            "ALTER TABLE _sqlx_migrations ADD COLUMN g INTEGER GENERATED ALWAYS AS (1) VIRTUAL",
            ArchiveProblem::UnexpectedSchema,
        ),
        (
            "dirty",
            "UPDATE _sqlx_migrations SET success = 0 WHERE version = 3",
            ArchiveProblem::DirtyMigration,
        ),
        (
            "gap",
            "DELETE FROM _sqlx_migrations WHERE version = 2",
            ArchiveProblem::UnknownMigration,
        ),
        (
            "empty history",
            "DELETE FROM _sqlx_migrations",
            ArchiveProblem::UnknownMigration,
        ),
        (
            "checksum",
            "UPDATE _sqlx_migrations SET checksum = X'00' WHERE version = 2",
            ArchiveProblem::UnknownMigration,
        ),
        (
            "foreign key",
            "INSERT INTO widget_instances (id, dashboard_id, widget_type, grid_x, grid_y, grid_w, grid_h, config, config_version, created_at, updated_at) VALUES ('3f0c2a5e-8f0b-4c55-9a43-0d2a1d6c9b99', '3f0c2a5e-8f0b-4c55-9a43-0d2a1d6c9b00', 'notes', 0, 0, 1, 1, '{}', 1, '2026-10-21T08:15:00.123Z', '2026-10-21T08:15:00.123Z')",
            ArchiveProblem::ForeignKeyViolation,
        ),
    ];
    for (label, sql, wanted) in cases {
        let dir = TempDir::new().expect("tmp");
        let db = if label == "empty file" {
            Vec::new()
        } else {
            db_bytes(3, sql)
        };
        let path = archive(dir.path(), &db, &[], 3, |_| {});
        assert_eq!(refused(&path), wanted, "{label}");
    }
}

#[test]
fn contiguous_history_beyond_the_supported_version_is_schema_too_new() {
    let dir = TempDir::new().expect("tmp");
    let path = db_archive(
        &dir,
        3,
        "WITH RECURSIVE n(i) AS (SELECT 4 UNION ALL SELECT i + 1 FROM n WHERE i < 99) INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time) SELECT i, 'x', 1, X'00', 0 FROM n",
    );
    assert_eq!(
        try_extract(&path).expect_err("refused"),
        BackupError::SchemaTooNew {
            archive: 99,
            supported: 16
        }
    );
    // A schema that also differs from ours stays "too new" (R4).
    let dir = TempDir::new().expect("tmp");
    let path = db_archive(
        &dir,
        16,
        "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time) VALUES (17, 'x', 1, X'00', 0); CREATE TABLE future (a)",
    );
    assert!(matches!(
        try_extract(&path).expect_err("refused"),
        BackupError::SchemaTooNew { archive: 17, .. }
    ));
}

#[test]
fn non_contiguous_history_is_an_unknown_migration() {
    let dir = TempDir::new().expect("tmp");
    let path = db_archive(
        &dir,
        3,
        "UPDATE _sqlx_migrations SET version = 99 WHERE version = 3",
    );
    expect_problem(&path, ArchiveProblem::UnknownMigration);
}

const MIGRATION_COLUMNS: &str = "version BIGINT PRIMARY KEY, description TEXT NOT NULL, installed_on TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, success BOOLEAN NOT NULL, checksum BLOB NOT NULL, execution_time BIGINT NOT NULL";

/// Rebuilds `_sqlx_migrations` from `columns`, keeping its rows.
fn rebuild_migrations(columns: &str) -> String {
    format!("ALTER TABLE _sqlx_migrations RENAME TO old_m; CREATE TABLE _sqlx_migrations ({columns}); INSERT INTO _sqlx_migrations SELECT * FROM old_m; DROP TABLE old_m;")
}

const WRITABLE: &str = "PRAGMA writable_schema = ON; ";

#[test]
fn schema_differences_are_refused() {
    let blob = |table: &str| {
        format!("{WRITABLE}UPDATE sqlite_schema SET sql = CAST(sql AS BLOB) WHERE name = '{table}'; PRAGMA writable_schema = OFF")
    };
    let renamed = |table: &str| {
        format!("CREATE TRIGGER evil AFTER INSERT ON {table} BEGIN SELECT 1; END; {WRITABLE}UPDATE sqlite_schema SET name = 'sqlite_evil', sql = replace(sql, 'TRIGGER evil', 'TRIGGER sqlite_evil') WHERE type = 'trigger'; PRAGMA writable_schema = OFF")
    };
    let cases: Vec<(&str, String)> = vec![
        (
            "trigger",
            "CREATE TRIGGER evil AFTER INSERT ON settings BEGIN SELECT 1; END".into(),
        ),
        ("view", "CREATE VIEW v AS SELECT 1 AS a".into()),
        ("index", "CREATE INDEX extra_idx ON settings (value)".into()),
        ("table", "CREATE TABLE extra (a)".into()),
        ("trigger sqlite_evil on settings", renamed("settings")),
        (
            "trigger sqlite_evil on _sqlx_migrations",
            renamed("_sqlx_migrations"),
        ),
        (
            "sqlite_stat1 with another SQL",
            format!("ANALYZE; {WRITABLE}UPDATE sqlite_schema SET sql = 'CREATE TABLE sqlite_stat1(tbl,idx,stat,x)' WHERE name = 'sqlite_stat1'; PRAGMA writable_schema = OFF"),
        ),
        ("sql of settings as a BLOB", blob("settings")),
        ("sql of _sqlx_migrations as a BLOB", blob("_sqlx_migrations")),
        (
            "CHECK on _sqlx_migrations",
            rebuild_migrations(&MIGRATION_COLUMNS.replace("PRIMARY KEY", "PRIMARY KEY CHECK (version <= 3)")),
        ),
        (
            "DEFAULT on _sqlx_migrations",
            rebuild_migrations(&MIGRATION_COLUMNS.replace("execution_time BIGINT NOT NULL", "execution_time BIGINT NOT NULL DEFAULT (random())")),
        ),
        (
            "ON CONFLICT and COLLATE on _sqlx_migrations",
            rebuild_migrations(&MIGRATION_COLUMNS.replace("PRIMARY KEY", "PRIMARY KEY ON CONFLICT REPLACE").replace("description TEXT NOT NULL", "description TEXT NOT NULL COLLATE NOCASE")),
        ),
        (
            "PRIMARY KEY DESC on _sqlx_migrations",
            rebuild_migrations(&MIGRATION_COLUMNS.replace("version BIGINT PRIMARY KEY", "version BIGINT").replace("execution_time BIGINT NOT NULL", "execution_time BIGINT NOT NULL, PRIMARY KEY (version DESC)")),
        ),
        (
            "REFERENCES on _sqlx_migrations",
            rebuild_migrations(&MIGRATION_COLUMNS.replace("description TEXT NOT NULL", "description TEXT NOT NULL REFERENCES dashboards (id) ON DELETE CASCADE")),
        ),
    ];
    for (label, sql) in &cases {
        let dir = TempDir::new().expect("tmp");
        let path = db_archive(&dir, 3, sql);
        assert_eq!(refused(&path), ArchiveProblem::UnexpectedSchema, "{label}");
    }
}

#[test]
fn trigger_renamed_without_changing_its_sql_is_a_malformed_schema() {
    let dir = TempDir::new().expect("tmp");
    let path = db_archive(
        &dir,
        3,
        &format!("CREATE TRIGGER evil AFTER INSERT ON settings BEGIN SELECT 1; END; {WRITABLE}UPDATE sqlite_schema SET name = 'sqlite_evil' WHERE type = 'trigger'; PRAGMA writable_schema = OFF"),
    );
    expect_problem(&path, ArchiveProblem::IntegrityFailed);
}

/// `(page size, root page of settings)` of a database image.
fn settings_page(db: &[u8]) -> (usize, usize) {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("p.db");
    fs::write(&path, db).expect("write");
    let root: i64 = run(async {
        let options = SqliteConnectOptions::new().filename(&path).read_only(true);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        let row: (i64,) =
            sqlx::query_as("SELECT rootpage FROM sqlite_schema WHERE name = 'settings'")
                .fetch_one(&mut conn)
                .await
                .expect("rootpage");
        conn.close().await.expect("close");
        row.0
    });
    let raw = u16::from_be_bytes([db[16], db[17]]);
    let page_size = if raw == 1 { 65_536 } else { usize::from(raw) };
    assert!(root > 1, "settings must not be on page 1");
    (page_size, root as usize)
}

#[test]
fn real_page_corruption_fails_the_integrity_check() {
    // (a) A key byte of the table leaf only: the index no longer matches the row.
    let mut db = db_bytes(3, "");
    let (page_size, root) = settings_page(&db);
    let leaf = (root - 1) * page_size..root * page_size;
    let at = find_all(&db[leaf.clone()], b"theme");
    assert_eq!(at.len(), 1, "key present once in the table leaf");
    db[leaf.start + at[0]] ^= 0x01;
    let dir = TempDir::new().expect("tmp");
    let path = archive(dir.path(), &db, &[], 3, |_| {});
    expect_problem(&path, ArchiveProblem::IntegrityFailed);

    // (b) Impossible cell count in the leaf header.
    let mut db = db_bytes(3, "");
    let start = (root - 1) * page_size;
    db[start + 3..start + 5].copy_from_slice(&9u16.to_be_bytes());
    let dir = TempDir::new().expect("tmp");
    let path = archive(dir.path(), &db, &[], 3, |_| {});
    expect_problem(&path, ArchiveProblem::IntegrityFailed);
}

#[test]
fn exact_sqlite_stat1_is_tolerated() {
    let dir = TempDir::new().expect("tmp");
    let path = db_archive(&dir, 3, "ANALYZE");
    try_extract(&path).expect("accepted");
}

#[test]
fn v1_only_database_is_accepted_with_version_1() {
    let dir = TempDir::new().expect("tmp");
    let path = db_archive(&dir, 1, "");
    let manifest = try_extract(&path).expect("accepted");
    assert_eq!(manifest.schema_version, 1);
    let ok = run(inspect_restored_database(
        &dir.path().join("dest").join("homebase.db"),
        &manifest,
    ))
    .expect("inspect");
    assert_eq!(ok, 1);
}

#[test]
fn manifest_schema_version_must_match_the_database() {
    let dir = TempDir::new().expect("tmp");
    let path = archive(dir.path(), &db_bytes(3, ""), &[], 3, |m| {
        m.schema_version = 2
    });
    expect_problem(&path, ArchiveProblem::ManifestMismatch);
}

#[test]
fn expected_schema_of_version_3_matches_a_real_database() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 3, false);
    let actual = run(async {
        let options = SqliteConnectOptions::new().filename(&path).read_only(true);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        let rows =
            sqlx::query("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name")
                .fetch_all(&mut conn)
                .await
                .expect("rows");
        conn.close().await.expect("close");
        rows
    });
    use sqlx::Row;
    let actual: Vec<SchemaRow> = actual
        .iter()
        .map(|r| (r.get(0), r.get(1), r.get(2), r.get(3)))
        .collect();
    let expected = run(expected_schema(3)).expect("expected");
    assert_eq!(actual, expected);
    let names: Vec<&str> = expected.iter().map(|r| r.1.as_str()).collect();
    for wanted in [
        "dashboards",
        "todos",
        "notes",
        "shortcuts",
        "widget_instances",
    ] {
        assert!(names.contains(&wanted), "{wanted}");
    }
    assert!(names.iter().any(|n| n.starts_with("sqlite_autoindex_")));
    assert!(run(expected_schema(1)).expect("v1").len() < expected.len());
}

/// `sqlite_schema` of the database at `path`, read-only.
fn schema_of(path: &Path) -> Vec<SchemaRow> {
    use sqlx::Row;
    run(async {
        let options = SqliteConnectOptions::new().filename(path).read_only(true);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        let rows =
            sqlx::query("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name")
                .fetch_all(&mut conn)
                .await
                .expect("rows");
        conn.close().await.expect("close");
        rows.iter()
            .map(|r| (r.get(0), r.get(1), r.get(2), r.get(3)))
            .collect()
    })
}

/// One text column of the first `dashboards` row.
fn dashboard_value(path: &Path, column: &str) -> String {
    use sqlx::Row;
    run(async {
        let options = SqliteConnectOptions::new().filename(path).read_only(true);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        let sql = format!("SELECT {column} FROM dashboards ORDER BY id LIMIT 1");
        let row = sqlx::query(sqlx::AssertSqlSafe(sql.to_string()))
            .fetch_one(&mut conn)
            .await
            .expect("row");
        conn.close().await.expect("close");
        row.get(0)
    })
}

#[test]
fn expected_schema_of_version_4_matches_a_real_database() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 4, false);
    let expected = run(expected_schema(4)).expect("expected");
    assert_eq!(schema_of(&path), expected);
    let dashboards = expected
        .iter()
        .find(|r| r.1 == "dashboards")
        .and_then(|r| r.3.clone())
        .expect("dashboards sql");
    // Frozen text: SQLite rewrites the CREATE TABLE on ADD COLUMN (column appended before the
    // closing parenthesis). A change in the bundled SQLite would turn this red.
    let frozen = "CREATE TABLE dashboards (
  id          TEXT    NOT NULL PRIMARY KEY
              CHECK (length(id) = 36 AND id NOT GLOB '*[^0-9a-f-]*'),
  name        TEXT    NOT NULL
              CHECK (length(trim(name)) >= 1 AND length(name) <= 100),
  sort_order  INTEGER NOT NULL CHECK (sort_order >= 0),
  created_at  TEXT    NOT NULL
              CHECK (created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
  updated_at  TEXT    NOT NULL
              CHECK (updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
, icon TEXT NOT NULL DEFAULT 'th-large'
  CHECK (length(icon) BETWEEN 1 AND 32
         AND icon GLOB '[a-z]*'
         AND icon NOT GLOB '*[^a-z0-9-]*')) STRICT";
    assert_eq!(dashboards, frozen);

    assert_ne!(expected, run(expected_schema(3)).expect("v3"));
}

/// One integer column of the first `dashboards` row.
fn dashboard_int(path: &Path, column: &str) -> i64 {
    use sqlx::Row;
    run(async {
        let options = SqliteConnectOptions::new().filename(path).read_only(true);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        let sql = format!("SELECT {column} FROM dashboards ORDER BY id LIMIT 1");
        let row = sqlx::query(sqlx::AssertSqlSafe(sql.to_string()))
            .fetch_one(&mut conn)
            .await
            .expect("row");
        conn.close().await.expect("close");
        row.get(0)
    })
}

/// Applies the remaining migrations with the real sqlx migrator (the path of a real database).
fn migrate_for_real(path: &Path) {
    run(async {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .journal_mode(SqliteJournalMode::Wal);
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await
            .expect("open");
        super::test_support::migrate_with_real_migrator(&pool).await;
        pool.close().await;
    });
}

#[test]
fn expected_schema_of_version_5_matches_a_real_database() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 5, false);
    let expected = run(expected_schema(5)).expect("expected");
    assert_eq!(schema_of(&path), expected);
    let dashboards = expected
        .iter()
        .find(|r| r.1 == "dashboards")
        .and_then(|r| r.3.clone())
        .expect("dashboards sql");
    // Frozen text (see the V4 test): the two ADD COLUMN of V5 are appended before the closing
    // parenthesis, each after the previous column.
    let frozen = "CREATE TABLE dashboards (
  id          TEXT    NOT NULL PRIMARY KEY
              CHECK (length(id) = 36 AND id NOT GLOB '*[^0-9a-f-]*'),
  name        TEXT    NOT NULL
              CHECK (length(trim(name)) >= 1 AND length(name) <= 100),
  sort_order  INTEGER NOT NULL CHECK (sort_order >= 0),
  created_at  TEXT    NOT NULL
              CHECK (created_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'),
  updated_at  TEXT    NOT NULL
              CHECK (updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
, icon TEXT NOT NULL DEFAULT 'th-large'
  CHECK (length(icon) BETWEEN 1 AND 32
         AND icon GLOB '[a-z]*'
         AND icon NOT GLOB '*[^a-z0-9-]*'), theme TEXT NOT NULL DEFAULT '{}'
  CHECK (json_valid(theme) AND json_type(theme) = 'object' AND length(theme) <= 4096), theme_version INTEGER NOT NULL DEFAULT 1
  CHECK (theme_version >= 1)) STRICT";
    assert_eq!(dashboards, frozen);

    assert_ne!(expected, run(expected_schema(4)).expect("v4"));
}

#[test]
fn v3_database_migrated_to_the_supported_version_has_its_schema_and_defaults() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 3, true);
    assert_eq!(
        schema_of(&path),
        run(expected_schema(3)).expect("expected v3")
    );
    migrate_for_real(&path);
    assert_eq!(dashboard_value(&path, "icon"), "th-large");
    assert_eq!(dashboard_value(&path, "theme"), "{}");
    assert_eq!(dashboard_int(&path, "theme_version"), 1);
    assert_eq!(
        dashboard_value(&path, "updated_at"),
        "2026-10-21T08:15:00.123Z"
    );
    // ALTER TABLE ADD COLUMN rewrites the CREATE TABLE text, so compare to a fresh database at the
    // supported version, not to the v3 text.
    let fresh = dir.path().join("fresh.db");
    make_database(&fresh, supported_schema_version(), false);
    assert_eq!(schema_of(&path), schema_of(&fresh));
    assert_eq!(
        schema_of(&path),
        run(expected_schema(supported_schema_version())).expect("expected supported")
    );
}

#[test]
fn v4_database_migrated_to_the_supported_version_keeps_the_icon_and_gets_the_default_theme() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 4, true);
    run(async {
        let options = SqliteConnectOptions::new().filename(&path);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        sqlx::query("UPDATE dashboards SET icon = 'briefcase'")
            .execute(&mut conn)
            .await
            .expect("icon");
        conn.close().await.expect("close");
    });
    migrate_for_real(&path);
    assert_eq!(dashboard_value(&path, "icon"), "briefcase");
    assert_eq!(dashboard_value(&path, "theme"), "{}");
    assert_eq!(dashboard_int(&path, "theme_version"), 1);
    assert_eq!(
        dashboard_value(&path, "updated_at"),
        "2026-10-21T08:15:00.123Z"
    );
    assert_eq!(
        schema_of(&path),
        run(expected_schema(supported_schema_version())).expect("supported")
    );
}

const TODO_ID: &str = "a0000000-0000-4000-8000-000000000003";
const TODO_AT: &str = "2026-10-21T08:15:00.123Z";

/// Frozen tail of `CREATE TABLE todos` before and after V6 (spec todo-details 4.1, S2).
const TODOS_TAIL_V5: &str = "  updated_at  TEXT    NOT NULL
              CHECK (updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
) STRICT";
const TODOS_TAIL_V6: &str = "  updated_at  TEXT    NOT NULL
              CHECK (updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z')
, description TEXT NOT NULL DEFAULT ''
  CHECK (length(description) <= 10000 AND length(CAST(description AS BLOB)) <= 40000), rrule TEXT NULL
  CHECK (rrule IS NULL OR (length(rrule) BETWEEN 10 AND 256 AND rrule GLOB 'FREQ=*'
         AND due_on IS NOT NULL)), important INTEGER NOT NULL DEFAULT 0
  CHECK (important IN (0, 1))) STRICT";

/// Inserts an instance, a list and one todo (due date, completed) on the first dashboard,
/// using only the columns that exist since V3.
async fn seed_todo(conn: &mut SqliteConnection) {
    for sql in [
        "INSERT INTO widget_instances (id, dashboard_id, widget_type, grid_x, grid_y, grid_w, grid_h, config, config_version, created_at, updated_at) SELECT 'a0000000-0000-4000-8000-000000000001', id, 'todo', 0, 0, 3, 3, '{}', 1, '2026-10-21T08:15:00.123Z', '2026-10-21T08:15:00.123Z' FROM dashboards LIMIT 1",
        "INSERT INTO todo_lists (id, widget_instance_id, name, created_at, updated_at) VALUES ('a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000001', 'L', '2026-10-21T08:15:00.123Z', '2026-10-21T08:15:00.123Z')",
        "INSERT INTO todos (id, list_id, title, due_on, completed_at, sort_order, created_at, updated_at) VALUES ('a0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000002', 'x', '2026-11-02', '2026-10-30T10:00:00.000Z', 0, '2026-10-21T08:15:00.123Z', '2026-10-21T08:15:00.123Z')",
    ] {
        sqlx::query(sqlx::AssertSqlSafe(sql.to_string())).execute(&mut *conn).await.expect("seed");
    }
}

/// Sets the V6 columns of the seeded todo (database already at V6).
async fn set_v6_columns(conn: &mut SqliteConnection) {
    sqlx::query("UPDATE todos SET description = 'Détails' || char(10) || 'de la tâche', rrule = 'FREQ=WEEKLY', important = 1 WHERE id = ?1")
        .bind(TODO_ID)
        .execute(&mut *conn)
        .await
        .expect("v6 columns");
}

/// One column of the seeded todo as text (NULL -> None), read-only.
fn todo_value(path: &Path, column: &str) -> Option<String> {
    use sqlx::Row;
    run(async {
        let options = SqliteConnectOptions::new().filename(path).read_only(true);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        let sql = format!("SELECT CAST({column} AS TEXT) FROM todos WHERE id = ?1");
        let row = sqlx::query(sqlx::AssertSqlSafe(sql.to_string()))
            .bind(TODO_ID)
            .fetch_one(&mut conn)
            .await
            .expect("row");
        conn.close().await.expect("close");
        row.get(0)
    })
}

fn todos_sql(rows: &[SchemaRow]) -> String {
    rows.iter()
        .find(|r| r.1 == "todos")
        .and_then(|r| r.3.clone())
        .expect("todos sql")
}

#[test]
fn expected_schema_of_version_6_matches_a_real_database() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 6, false);
    let expected = run(expected_schema(6)).expect("expected");
    assert_eq!(schema_of(&path), expected);
    let v5 = run(expected_schema(5)).expect("v5");
    // Frozen text: the three ADD COLUMN of V6 are appended before the closing parenthesis, each
    // after the previous column; the text before the tail is the one of V3.
    let before = todos_sql(&v5);
    assert!(before.ends_with(TODOS_TAIL_V5));
    let frozen = format!(
        "{}{}",
        &before[..before.len() - TODOS_TAIL_V5.len()],
        TODOS_TAIL_V6
    );
    assert_eq!(todos_sql(&expected), frozen);
    assert_ne!(expected, v5);
}

#[test]
fn v5_database_migrated_for_real_keeps_todos_and_gets_defaults() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 5, true);
    run(async {
        let options = SqliteConnectOptions::new().filename(&path);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        seed_todo(&mut conn).await;
        conn.close().await.expect("close");
    });
    migrate_for_real(&path);
    assert_eq!(todo_value(&path, "description").as_deref(), Some(""));
    assert_eq!(todo_value(&path, "rrule"), None);
    assert_eq!(todo_value(&path, "important").as_deref(), Some("0"));
    assert_eq!(todo_value(&path, "due_on").as_deref(), Some("2026-11-02"));
    assert_eq!(
        todo_value(&path, "completed_at").as_deref(),
        Some("2026-10-30T10:00:00.000Z")
    );
    assert_eq!(todo_value(&path, "updated_at").as_deref(), Some(TODO_AT));
    assert_eq!(
        schema_of(&path),
        run(expected_schema(supported_schema_version())).expect("latest")
    );
}

#[test]
fn v3_database_with_a_todo_migrated_for_real_gets_the_v6_defaults() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 3, true);
    run(async {
        let options = SqliteConnectOptions::new().filename(&path);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        seed_todo(&mut conn).await;
        conn.close().await.expect("close");
    });
    migrate_for_real(&path);
    assert_eq!(todo_value(&path, "description").as_deref(), Some(""));
    assert_eq!(todo_value(&path, "rrule"), None);
    assert_eq!(todo_value(&path, "important").as_deref(), Some("0"));
    assert_eq!(todo_value(&path, "due_on").as_deref(), Some("2026-11-02"));
    assert_eq!(
        todo_value(&path, "completed_at").as_deref(),
        Some("2026-10-30T10:00:00.000Z")
    );
    assert_eq!(todo_value(&path, "updated_at").as_deref(), Some(TODO_AT));
    assert_eq!(
        schema_of(&path),
        run(expected_schema(supported_schema_version())).expect("supported")
    );
}

#[test]
fn archive_of_version_5_is_still_accepted() {
    let dir = TempDir::new().expect("tmp");
    let path = db_archive(&dir, 5, "");
    let dest = dir.path().join("dest");
    let manifest = run(extract_validated(&path, &dest)).expect("accepted");
    assert_eq!(manifest.schema_version, 5);
    assert!(supported_schema_version() > 5);
}

#[test]
fn archive_of_version_3_is_still_accepted() {
    let dir = TempDir::new().expect("tmp");
    let path = db_archive(&dir, 3, "");
    let dest = dir.path().join("dest");
    let manifest = run(extract_validated(&path, &dest)).expect("accepted");
    assert_eq!(manifest.schema_version, 3);
    assert!(supported_schema_version() > 3);
}

#[test]
fn archive_of_version_4_is_still_accepted() {
    let dir = TempDir::new().expect("tmp");
    let path = db_archive(&dir, 4, "");
    let dest = dir.path().join("dest");
    let manifest = run(extract_validated(&path, &dest)).expect("accepted");
    assert_eq!(manifest.schema_version, 4);
    assert!(supported_schema_version() > 4);
}

#[test]
fn archive_at_the_supported_version_made_by_the_real_migrator_is_accepted() {
    let dir = TempDir::new().expect("tmp");
    let root = DataRoot::new(dir.path().join("data"));
    fs::create_dir_all(root.images()).expect("images");
    make_database_with_migrator(&root.db(), true);
    run(async {
        let options = SqliteConnectOptions::new().filename(root.db());
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        sqlx::query("UPDATE dashboards SET icon = 'briefcase', theme = '{\"cardBody\":\"rose\",\"cardHeader\":\"default\"}'")
            .execute(&mut conn)
            .await
            .expect("icon");
        seed_todo(&mut conn).await;
        set_v6_columns(&mut conn).await;
        conn.close().await.expect("close");
    });
    let clock = FixedClock::new(parse_instant("2026-10-21T08:15:00.123Z").expect("instant"));
    let info = run(create_backup(&root, &clock, BackupKind::Manual, &[])).expect("create");
    let archive = root.backups().join(&info.id);

    let dest = dir.path().join("restored");
    let manifest = run(extract_validated(&archive, &dest)).expect("accepted");
    assert_eq!(manifest.schema_version, supported_schema_version());
    let restored = dest.join("homebase.db");
    assert_eq!(
        todo_value(&restored, "description").as_deref(),
        Some("Détails\nde la tâche")
    );
    assert_eq!(
        todo_value(&restored, "rrule").as_deref(),
        Some("FREQ=WEEKLY")
    );
    assert_eq!(todo_value(&restored, "important").as_deref(), Some("1"));
    assert_eq!(
        dashboard_value(&dest.join("homebase.db"), "icon"),
        "briefcase"
    );
    assert_eq!(
        dashboard_value(&dest.join("homebase.db"), "theme"),
        "{\"cardBody\":\"rose\",\"cardHeader\":\"default\"}"
    );
    assert_eq!(dashboard_int(&dest.join("homebase.db"), "theme_version"), 1);
}

#[test]
fn expected_schema_of_version_7_matches_a_real_database() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 7, false);
    let expected = run(expected_schema(7)).expect("expected");
    assert_eq!(schema_of(&path), expected);
    let v6 = run(expected_schema(6)).expect("v6");
    assert_ne!(expected, v6);
    for table in ["reminders", "reminder_deliveries", "time_sessions"] {
        assert!(
            expected.iter().any(|r| r.1 == table),
            "{table} missing from the V7 schema"
        );
        assert!(
            !v6.iter().any(|r| r.1 == table),
            "{table} present in the V6 schema"
        );
    }
}

#[test]
fn v6_database_migrated_to_v7_keeps_its_rows_and_gets_the_new_tables() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 6, true);
    run(async {
        let options = SqliteConnectOptions::new().filename(&path);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        seed_todo(&mut conn).await;
        conn.close().await.expect("close");
    });
    migrate_for_real(&path);
    assert_eq!(todo_value(&path, "due_on").as_deref(), Some("2026-11-02"));
    assert_eq!(todo_value(&path, "updated_at").as_deref(), Some(TODO_AT));
    assert_eq!(
        schema_of(&path),
        run(expected_schema(supported_schema_version())).expect("latest")
    );
}

#[test]
fn expected_schema_of_version_8_matches_a_real_database() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 8, false);
    let expected = run(expected_schema(8)).expect("expected");
    assert_eq!(schema_of(&path), expected);
    let v7 = run(expected_schema(7)).expect("v7");
    assert_ne!(expected, v7);
    for table in ["habits", "habit_checks"] {
        assert!(
            expected.iter().any(|r| r.1 == table),
            "{table} missing from the V8 schema"
        );
        assert!(
            !v7.iter().any(|r| r.1 == table),
            "{table} present in the V7 schema"
        );
    }
    let reminders_sql = |rows: &[SchemaRow]| {
        rows.iter()
            .find(|r| r.1 == "reminders")
            .and_then(|r| r.3.clone())
            .expect("reminders sql")
    };
    assert!(reminders_sql(&expected).contains("habit_id"));
    assert!(!reminders_sql(&v7).contains("habit_id"));
}

#[test]
fn expected_schema_of_version_9_matches_a_real_database() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 9, false);
    let expected = run(expected_schema(9)).expect("expected");
    assert_eq!(schema_of(&path), expected);
    let v8 = run(expected_schema(8)).expect("v8");
    assert_ne!(expected, v8);
    for table in ["net_targets", "feed_filters", "feed_items", "net_settings"] {
        assert!(
            expected.iter().any(|r| r.1 == table),
            "{table} missing from the V9 schema"
        );
        assert!(
            !v8.iter().any(|r| r.1 == table),
            "{table} present in the V8 schema"
        );
    }
}

#[test]
fn expected_schema_of_version_10_matches_a_real_database() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 10, false);
    let expected = run(expected_schema(10)).expect("expected");
    assert_eq!(schema_of(&path), expected);
    let v9 = run(expected_schema(9)).expect("v9");
    assert_ne!(expected, v9);
    for name in ["app_launchers", "app_launchers_path_idx"] {
        assert!(
            expected.iter().any(|r| r.1 == name),
            "{name} missing from the V10 schema"
        );
        assert!(
            !v9.iter().any(|r| r.1 == name),
            "{name} present in the V9 schema"
        );
    }
}

const REMINDER_ID: &str = "3f0c2a5e-8f0b-4c55-9a43-0d2a1d6c9b22";

#[test]
fn v7_database_with_a_reminder_migrated_to_v8_keeps_it() {
    use sqlx::Row;
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 7, true);
    run(async {
        let options = SqliteConnectOptions::new().filename(&path);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        sqlx::query(concat!(
            "INSERT INTO reminders (id, title, start_local, time_zone, rrule, exdates, enabled, ",
            "next_fire_at, next_fire_key, created_at, updated_at) VALUES (?1, 'Appeler', ",
            "'2026-11-16T09:00:00', 'Europe/Paris', 'FREQ=DAILY', '[]', 1, ",
            "'2026-11-17T08:00:00.000Z', '2026-11-17T09:00:00', ?2, ?2)"
        ))
        .bind(REMINDER_ID)
        .bind(TODO_AT)
        .execute(&mut conn)
        .await
        .expect("reminder");
        conn.close().await.expect("close");
    });
    migrate_for_real(&path);
    let (title, habit_id, next_at, next_key): (String, Option<String>, String, String) =
        run(async {
            let options = SqliteConnectOptions::new().filename(&path).read_only(true);
            let mut conn = SqliteConnection::connect_with(&options)
                .await
                .expect("open");
            let row = sqlx::query(
                "SELECT title, habit_id, next_fire_at, next_fire_key FROM reminders WHERE id = ?1",
            )
            .bind(REMINDER_ID)
            .fetch_one(&mut conn)
            .await
            .expect("row");
            let out = (row.get(0), row.get(1), row.get(2), row.get(3));
            conn.close().await.expect("close");
            out
        });
    assert_eq!(title, "Appeler");
    assert_eq!(habit_id, None);
    assert_eq!(next_at, "2026-11-17T08:00:00.000Z");
    assert_eq!(next_key, "2026-11-17T09:00:00");
    assert_eq!(
        schema_of(&path),
        run(expected_schema(supported_schema_version())).expect("latest")
    );
}

const VALID_PNG: &str = "CAST(X'89504E470D0A1A0A' || zeroblob(60) AS BLOB)";

/// A row of `app_launchers` written with the `CHECK`s switched off (a forged archive), with one
/// column replaced by `value` (an SQL literal).
fn forged_app_row(column: &str, value: &str) -> String {
    let mut values = [
        ("id", "'00000000-0000-4000-8000-000000000001'"),
        ("label", "'App'"),
        ("path", "'C:\\Apps\\a.exe'"),
        ("file_size", "1"),
        ("file_write_time", "0"),
        ("icon_png", VALID_PNG),
        (
            "consent_mac",
            "'abababababababababababababababababababababababababababababababab'",
        ),
        ("consented_at", "'2026-01-01T00:00:00.000Z'"),
        ("created_at", "'2026-01-01T00:00:00.000Z'"),
        ("updated_at", "'2026-01-01T00:00:00.000Z'"),
    ];
    for entry in &mut values {
        if entry.0 == column {
            entry.1 = value;
        }
    }
    let names: Vec<&str> = values.iter().map(|v| v.0).collect();
    let literals: Vec<&str> = values.iter().map(|v| v.1).collect();
    format!(
        "PRAGMA ignore_check_constraints = ON; INSERT INTO app_launchers ({}) VALUES ({})",
        names.join(", "),
        literals.join(", ")
    )
}

/// Spec app-launchers §16.7 (S12 refuted): `integrity_check` does not report a CHECK violation
/// on the read-only validation connection, so the CHECKs are re-run by `quick_check` on a private
/// writable copy (spec backup-restore-checks): one forged row per CHECK of V10, each refused.
#[test]
fn a_forged_app_launcher_row_breaking_a_check_is_refused() {
    let long_label = format!("'{}'", "x".repeat(81));
    let long_path = format!("'C:\\{}.exe'", "a".repeat(1100));
    let cases: Vec<(&str, &str, String)> = vec![
        ("id", "short", "'abc'".into()),
        (
            "id",
            "uppercase",
            "'00000000-0000-4000-8000-00000000000A'".into(),
        ),
        (
            "id",
            "NUL",
            "'00000000-0000-4000-8000-0000000000' || char(0) || '1'".into(),
        ),
        ("label", "empty", "'  '".into()),
        ("label", "81 characters", long_label),
        ("label", "NUL", "'a' || char(0) || 'b'".into()),
        ("path", "relative", "'a.exe'".into()),
        ("path", "unc", "'\\\\srv\\s\\x.exe'".into()),
        ("path", "not exe", "'C:\\Apps\\a.bat'".into()),
        ("path", "stream", "'C:\\Apps\\a.exe:x.exe'".into()),
        ("path", "slash", "'C:\\Apps/a.exe'".into()),
        ("path", "too long", long_path),
        ("file_size", "zero", "0".into()),
        ("file_size", "negative", "-5".into()),
        ("file_write_time", "negative", "-1".into()),
        (
            "icon_png",
            "no signature",
            "CAST(zeroblob(80) AS BLOB)".into(),
        ),
        (
            "icon_png",
            "56 bytes",
            "CAST(X'89504E470D0A1A0A' || zeroblob(48) AS BLOB)".into(),
        ),
        (
            "icon_png",
            "16385 bytes",
            "CAST(X'89504E470D0A1A0A' || zeroblob(16377) AS BLOB)".into(),
        ),
        (
            "consent_mac",
            "63 characters",
            format!("'{}'", "a".repeat(63)),
        ),
        ("consent_mac", "uppercase", format!("'{}'", "A".repeat(64))),
        ("consented_at", "bad shape", "'2026-01-01'".into()),
        ("created_at", "bad shape", "'yesterday'".into()),
        (
            "updated_at",
            "NUL",
            "'2026-01-01T00:00:00.000Z' || char(0)".into(),
        ),
    ];
    for (column, what, value) in &cases {
        let dir = TempDir::new().expect("tmp");
        let path = db_archive(
            &dir,
            supported_schema_version(),
            &forged_app_row(column, value),
        );
        assert_eq!(
            refused(&path),
            ArchiveProblem::IntegrityFailed,
            "{column}: {what}"
        );
    }
}

/// A valid row, and a valid PNG row sealed under another key (the seal is the launcher's
/// business, which lists the row as « to confirm »), are accepted.
#[test]
fn valid_app_launcher_rows_are_accepted_by_the_validation() {
    for sql in [
        forged_app_row("id", "'00000000-0000-4000-8000-000000000001'"),
        forged_app_row("icon_png", "NULL"),
        forged_app_row(
            "icon_png",
            "CAST(X'89504E470D0A1A0A' || zeroblob(16376) AS BLOB)",
        ),
    ] {
        let dir = TempDir::new().expect("tmp");
        let path = db_archive(&dir, supported_schema_version(), &sql);
        try_extract(&path).expect("accepted");
    }
    // An archive that predates the table is not checked.
    let dir = TempDir::new().expect("tmp");
    let path = db_archive(&dir, 9, "");
    try_extract(&path).expect("accepted");
}

#[test]
fn expected_schema_of_version_11_matches_a_real_database() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 11, false);
    let expected = run(expected_schema(11)).expect("expected");
    assert_eq!(schema_of(&path), expected);
    let v10 = run(expected_schema(10)).expect("v10");
    assert_ne!(expected, v10);
    assert!(
        expected.iter().any(|r| r.1 == "goals"),
        "goals missing from the V11 schema"
    );
    assert!(
        !v10.iter().any(|r| r.1 == "goals"),
        "goals present in the V10 schema"
    );
}

/// Spec goals-widget §4.4 (CA-G1-4): a row of `goals` outside the CHECKs is refused with
/// `IntegrityFailed`, whichever CHECK it breaks (the same forged rows as `goal_list`'s tests).
#[test]
fn a_forged_goal_row_breaking_a_check_is_refused() {
    let cases = crate::data::tests::support::forged_goal_cases();
    assert!(cases.len() >= 30);
    for (what, sql) in &cases {
        let dir = TempDir::new().expect("tmp");
        let path = db_archive(&dir, supported_schema_version(), sql);
        assert_eq!(refused(&path), ArchiveProblem::IntegrityFailed, "{what}");
    }
}

/// A row of the wrong storage type (forged by removing `STRICT` from the schema text, then
/// restoring it): the schema is the expected one, the row is refused by step 1 (`integrity_check` checks the
/// `STRICT` types even on a read-only connection).
#[test]
fn a_forged_goal_row_of_the_wrong_type_is_refused() {
    let work = TempDir::new().expect("tmp");
    let db = work.path().join("m.db");
    make_database(&db, supported_schema_version(), true);
    crate::data::tests::support::forge_wrong_type_goal(&db);
    assert_eq!(
        schema_of(&db),
        run(expected_schema(supported_schema_version())).expect("expected")
    );
    let bytes = fs::read(&db).expect("read");
    let dir = TempDir::new().expect("tmp");
    let path = archive(dir.path(), &bytes, &[], supported_schema_version(), |_| {});
    assert_eq!(refused(&path), ArchiveProblem::IntegrityFailed);
}

#[test]
fn healthy_goal_rows_are_accepted_by_the_validation() {
    use crate::data::tests::support::goal_insert_sql;
    for sql in [
        // The all-zero id is a well formed one.
        goal_insert_sql(&[("id", "'00000000-0000-0000-0000-000000000000'")]),
        goal_insert_sql(&[
            ("tag", "NULL"),
            ("unit", "NULL"),
            ("due_on", "NULL"),
            ("current_value", "32"),
            ("completed_at", "'2026-01-02T00:00:00.000Z'"),
            ("archived_at", "'2026-01-03T00:00:00.000Z'"),
        ]),
    ] {
        let dir = TempDir::new().expect("tmp");
        let path = db_archive(&dir, supported_schema_version(), &sql);
        try_extract(&path).expect("accepted");
    }
    // An archive that predates the table is not checked.
    let dir = TempDir::new().expect("tmp");
    let path = db_archive(&dir, 10, "");
    try_extract(&path).expect("accepted");
}

// ---- Spec backup-restore-checks (lot RC1) ----

/// Archive of a database written by `make_healthy_database` then `forge` (`sql` empty: as is).
fn healthy_archive(dir: &TempDir, sql: &str) -> PathBuf {
    let work = TempDir::new().expect("tmp");
    let db = work.path().join("m.db");
    make_healthy_database(&db);
    if !sql.is_empty() {
        forge(&db, sql);
    }
    let bytes = fs::read(&db).expect("read");
    archive(dir.path(), &bytes, &[], supported_schema_version(), |_| {})
}

/// The CHECKs are re-run on every table, including those added by `ALTER TABLE` (spec CA-RC1-2).
#[test]
fn a_row_breaking_a_check_is_refused_in_every_table() {
    let cases = forged_check_cases();
    for needed in [
        "UPDATE dashboards SET icon = 'BAD!'",
        "UPDATE dashboards SET theme = '[]'",
        "UPDATE todos SET important = 2",
        "UPDATE net_targets SET scope = 'lan'",
        "UPDATE feed_filters SET authors = 'x'",
        "UPDATE reminder_deliveries SET outcome = 'x'",
    ] {
        assert!(cases.iter().any(|(_, sql)| sql == needed), "{needed}");
    }
    for (table, sql) in &cases {
        let dir = TempDir::new().expect("tmp");
        let path = healthy_archive(&dir, sql);
        assert_eq!(
            refused(&path),
            ArchiveProblem::IntegrityFailed,
            "{table}: {sql}"
        );
    }
}

#[test]
fn healthy_archives_of_every_version_are_accepted() {
    for version in 1..=supported_schema_version() {
        let dir = TempDir::new().expect("tmp");
        let path = db_archive(&dir, version, "");
        try_extract(&path).unwrap_or_else(|e| panic!("v{version}: {e:?}"));
    }
    let dir = TempDir::new().expect("tmp");
    let path = healthy_archive(&dir, "");
    try_extract(&path).expect("healthy database");
}

#[test]
fn a_check_of_an_older_schema_is_enforced() {
    let dir = TempDir::new().expect("tmp");
    let path = db_archive(
        &dir,
        6,
        "PRAGMA ignore_check_constraints = ON; UPDATE dashboards SET icon = 'BAD!'",
    );
    assert_eq!(refused(&path), ArchiveProblem::IntegrityFailed);
    // v9 has no `goals` table: the generic check still applies.
    let dir = TempDir::new().expect("tmp");
    let path = db_archive(
        &dir,
        9,
        "PRAGMA ignore_check_constraints = ON; \
         INSERT INTO net_targets (id, kind, scope, url, host, port, label, consented_at, created_at, updated_at) \
         VALUES ('00000000-0000-4000-8000-0000000000e1', 'feed', 'lan', 'https://example.com/f', 'example.com', NULL, 'Feed', \
         '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
    );
    assert_eq!(refused(&path), ArchiveProblem::IntegrityFailed);
}

/// The staged database is the one of the archive, byte for byte, and nothing is left next to it
/// (a leftover would make `restore-pending` refused at startup).
#[test]
fn the_staged_database_is_never_written() {
    for wal in [false, true] {
        let work = TempDir::new().expect("tmp");
        let db = work.path().join("m.db");
        make_healthy_database(&db);
        if wal {
            forge(&db, "PRAGMA journal_mode = WAL");
        }
        let bytes = fs::read(&db).expect("read");
        if wal {
            assert_eq!((bytes[18], bytes[19]), (2, 2), "the header says WAL");
        }
        let dir = TempDir::new().expect("tmp");
        let path = archive(
            dir.path(),
            &bytes,
            &[(image_name(), PNG.to_vec())],
            supported_schema_version(),
            |_| {},
        );
        let manifest = try_extract(&path).expect("accepted");
        let dest = dir.path().join("dest");
        let staged = fs::read(dest.join("homebase.db")).expect("staged");
        let listed = manifest
            .files
            .iter()
            .find(|f| f.path == "homebase.db")
            .expect("db entry");
        assert_eq!(sha(&staged), listed.sha256);
        assert_eq!(staged, bytes);
        let expected: BTreeSet<String> = [
            "manifest.json".to_owned(),
            "homebase.db".to_owned(),
            "images".to_owned(),
            format!("images/{}", image_name()),
        ]
        .into();
        assert_eq!(listing(&dest), expected, "wal = {wal}");
    }
}

/// S5: a UTF-16 database whose schema is the expected one passes steps 1 to 4.
#[test]
fn a_utf16_database_is_refused() {
    use sha2::Sha384;
    let work = TempDir::new().expect("tmp");
    let db = work.path().join("m.db");
    run(async {
        let options = SqliteConnectOptions::new()
            .filename(&db)
            .create_if_missing(true)
            .journal_mode(SqliteJournalMode::Delete);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        sqlx::raw_sql("PRAGMA encoding = 'UTF-16le'")
            .execute(&mut conn)
            .await
            .expect("encoding");
        sqlx::raw_sql(SQLX_MIGRATIONS_DDL)
            .execute(&mut conn)
            .await
            .expect("ddl");
        for m in crate::db::migrations() {
            sqlx::raw_sql(m.sql).execute(&mut conn).await.expect("sql");
            sqlx::query(
                "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time) VALUES (?1, ?2, 1, ?3, 0)",
            )
            .bind(m.version)
            .bind(m.description)
            .bind(Sha384::digest(m.sql.as_bytes()).to_vec())
            .execute(&mut conn)
            .await
            .expect("record");
        }
        let encoding: String = sqlx::query_scalar("PRAGMA encoding")
            .fetch_one(&mut conn)
            .await
            .expect("read encoding");
        assert_eq!(encoding, "UTF-16le");
        conn.close().await.expect("close");
    });
    let bytes = fs::read(&db).expect("read");
    let dir = TempDir::new().expect("tmp");
    let path = archive(dir.path(), &bytes, &[], supported_schema_version(), |_| {});
    assert_eq!(refused(&path), ArchiveProblem::UnexpectedSchema);
}

#[test]
fn an_oversized_text_row_is_refused() {
    let dir = TempDir::new().expect("tmp");
    let path = healthy_archive(&dir, &oversized_note_sql());
    assert_eq!(refused(&path), ArchiveProblem::IntegrityFailed);
}

// ---- Spec backup-restore-checks (lot RC2) ----

#[test]
fn invalid_utf8_in_a_text_column_is_refused() {
    for sql in [
        // Both values pass the CHECKs: only the scan of step 5c can see them.
        "UPDATE goals SET title = CAST(X'41C3' AS TEXT)",
        "UPDATE notes SET body = CAST(X'41C3' AS TEXT)",
    ] {
        let dir = TempDir::new().expect("tmp");
        let path = healthy_archive(&dir, sql);
        assert_eq!(refused(&path), ArchiveProblem::IntegrityFailed, "{sql}");
    }
}

/// A realistic volume of rows, all valid: accepted, and the time is printed (CA-RC2-5).
#[test]
fn a_database_of_realistic_size_is_accepted_in_a_few_seconds() {
    let at = "2026-01-01T00:00:00.000Z";
    let list = "00000000-0000-4000-8000-000000000f03";
    let reminder = "00000000-0000-4000-8000-0000000000b1";
    let target = "00000000-0000-4000-8000-0000000000e1";
    let dashboard = "00000000-0000-4000-8000-0000000000d1";
    let series = |n: usize| {
        format!("WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < {n}) ")
    };
    let sql = format!(
        "{t} INSERT INTO todos (id, list_id, title, due_on, completed_at, sort_order, created_at, updated_at)
           SELECT printf('00000000-0000-4000-8000-%012x', i + 100000), '{list}', 'Task ' || i, '2026-06-30', NULL, i, '{at}', '{at}' FROM s;
         {r} INSERT INTO reminders (id, title, start_local, time_zone, rrule, exdates, enabled, next_fire_at, next_fire_key, created_at, updated_at)
           SELECT printf('00000000-0000-4000-8000-%012x', i + 200000), 'Remind ' || i, strftime('%Y-%m-%dT%H:%M:%S', '2027-01-01', '+' || i || ' minutes'), 'Europe/Paris', NULL, '[]', 1,
                  strftime('%Y-%m-%dT%H:%M:%fZ', '2027-01-01', '+' || i || ' minutes'), strftime('%Y-%m-%dT%H:%M:%S', '2027-01-01', '+' || i || ' minutes'), '{at}', '{at}' FROM s;
         {d} INSERT INTO reminder_deliveries (reminder_id, occurrence_key, due_at, outcome, skipped_count, seen_at, created_at, updated_at)
           SELECT '{reminder}', strftime('%Y-%m-%dT%H:%M:%S', '2026-07-01', '+' || i || ' minutes'),
                  strftime('%Y-%m-%dT%H:%M:%fZ', '2026-07-01', '+' || i || ' minutes'), 'on_time', 0, NULL, '{at}', '{at}' FROM s;
         {f} INSERT INTO feed_items (target_id, item_id, title, url, published_at, excerpt, author, first_seen_at, last_seen_at)
           SELECT '{target}', printf('%032x', i), 'Title ' || i, 'https://example.com/' || i, '{at}', 'Excerpt', 'Author', '{at}', '{at}' FROM s;
         {w} INSERT INTO widget_instances (id, dashboard_id, widget_type, grid_x, grid_y, grid_w, grid_h, config, config_version, created_at, updated_at)
           SELECT printf('00000000-0000-4000-8000-%012x', i + 300000), '{dashboard}', 'notes', 0, i * 4, 4, 3, '{{}}', 1, '{at}', '{at}' FROM s;
         {n} INSERT INTO notes (id, widget_instance_id, title, body, created_at, updated_at)
           SELECT printf('00000000-0000-4000-8000-%012x', i + 400000), printf('00000000-0000-4000-8000-%012x', i + 300000), 'Note ' || i, replace(hex(zeroblob(50000)), '00', 'A'), '{at}', '{at}' FROM s;
         {g} INSERT INTO goals (id, title, tag, unit, current_value, target_value, due_on, completed_at, archived_at, created_at, updated_at)
           SELECT printf('00000000-0000-4000-8000-%012x', i + 4096), 'Goal ' || i, 'Tag', 'u', 1, 30, '2026-06-30', NULL, NULL, '{at}', '{at}' FROM s;",
        t = series(5000),
        r = series(5000),
        d = series(10_000),
        f = series(500),
        w = series(20),
        n = series(20),
        g = series(200),
    );
    // One `WITH` per statement: each series has its own count, hence the separate statements.
    let dir = TempDir::new().expect("tmp");
    let path = healthy_archive(&dir, &sql);
    let started = std::time::Instant::now();
    try_extract(&path).expect("accepted");
    let elapsed = started.elapsed();
    println!("load test: validation took {elapsed:?}");
    assert!(elapsed.as_secs() < 10, "too slow: {elapsed:?}");
}

/// Valid UTF-8 over the cap, in a column without a CHECK: only step 4c can refuse it (removing
/// the call from `inspect` makes this archive accepted).
#[test]
fn an_oversized_valid_text_row_is_refused_by_the_size_cap() {
    let dir = TempDir::new().expect("tmp");
    let path = healthy_archive(
        &dir,
        "UPDATE _sqlx_migrations SET description = replace(hex(zeroblob(1100000)), '00', 'A') WHERE version = 1",
    );
    assert_eq!(refused(&path), ArchiveProblem::IntegrityFailed);
}

/// sqlx 0.9 (tauri-plugin-sql 2.7) creates `_sqlx_migrations` for new installs, sqlx 0.8 created it
/// for existing databases and archives: both must be byte-identical for the restore validation.
async fn migrations_table_of(path: &Path) -> (String, Vec<(i64, Vec<u8>)>, String) {
    let options = SqliteConnectOptions::new().filename(path);
    let mut conn = SqliteConnection::connect_with(&options)
        .await
        .expect("open");
    let sql: String =
        sqlx::query_scalar("SELECT sql FROM sqlite_schema WHERE name = '_sqlx_migrations'")
            .fetch_one(&mut conn)
            .await
            .expect("ddl");
    let rows: Vec<(i64, Vec<u8>)> = sqlx::query_as(
        "SELECT version, CAST(checksum AS BLOB) FROM _sqlx_migrations ORDER BY version",
    )
    .fetch_all(&mut conn)
    .await
    .expect("rows");
    let sqlite: String = sqlx::query_scalar("SELECT sqlite_version()")
        .fetch_one(&mut conn)
        .await
        .expect("version");
    conn.close().await.expect("close");
    (sql, rows, sqlite)
}

#[test]
fn real_migrator_table_and_checksums_equal_the_frozen_sqlx_08_format() {
    let dir = TempDir::new().expect("tmp");
    let real = dir.path().join("real.db");
    let frozen = dir.path().join("frozen.db");
    make_database_with_migrator(&real, false);
    make_database(&frozen, supported_schema_version(), false);
    let (real_sql, real_rows, sqlite) = run(migrations_table_of(&real));
    let (frozen_sql, frozen_rows, _) = run(migrations_table_of(&frozen));
    // SQLX_MIGRATIONS_DDL is the text sqlx 0.8.6 executed; the stored DDL of the 0.9 path is identical.
    assert_eq!(real_sql, frozen_sql);
    assert!(real_sql.starts_with("CREATE TABLE _sqlx_migrations"));
    // Same versions, same SHA-384 checksums of the SQL.
    assert_eq!(real_rows, frozen_rows);
    for (version, checksum) in &real_rows {
        let m = crate::db::migrations()
            .into_iter()
            .find(|m| m.version == *version)
            .expect("known migration");
        assert_eq!(
            checksum.as_slice(),
            Sha384::digest(m.sql.as_bytes()).as_slice()
        );
    }
    // octet_length needs SQLite >= 3.43.
    let numbers: Vec<u32> = sqlite
        .split('.')
        .map(|p| p.parse().expect("number"))
        .collect();
    assert!(
        (numbers[0], numbers[1]) >= (3, 43),
        "SQLite {sqlite} is too old"
    );
    println!("sqlite_version() = {sqlite}");
}

// ---- V12, resources (spec resources, lot R0) ----

#[test]
fn expected_schema_of_version_12_matches_a_real_database() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 12, false);
    let expected = run(expected_schema(12)).expect("expected");
    assert_eq!(schema_of(&path), expected);
    let v11 = run(expected_schema(11)).expect("v11");
    assert_ne!(expected, v11);
    for name in [
        "resource_categories",
        "resource_categories_parent_id_name_key_idx",
        "resource_categories_parent_id_idx",
        "resource_articles",
        "resource_articles_category_id_idx",
        "resource_article_tags",
        "resource_article_tags_tag_key_idx",
        "resource_images",
        "resource_images_article_id_idx",
        "resource_link_choices",
        "resource_link_choices_url_idx",
    ] {
        assert!(
            expected.iter().any(|r| r.1 == name),
            "{name} missing from the V12 schema"
        );
        assert!(
            !v11.iter().any(|r| r.1 == name),
            "{name} present in the V11 schema"
        );
    }
}

/// Every row of every table of `path` that exists at version 11, as SQL literals.
fn rows_of_version_11(path: &Path) -> Vec<(String, Vec<String>)> {
    use sqlx::Row;
    let tables: Vec<String> = run(expected_schema(11))
        .expect("v11")
        .into_iter()
        .filter(|(kind, name, _, _)| {
            kind == "table" && !name.starts_with("sqlite_") && name != "_sqlx_migrations"
        })
        .map(|(_, name, _, _)| name)
        .collect();
    let reference = TempDir::new().expect("tmp");
    let v11 = reference.path().join("v11.db");
    make_database(&v11, 11, false);
    run(async {
        let options = SqliteConnectOptions::new().filename(path);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        let options = SqliteConnectOptions::new().filename(&v11);
        let mut reference = SqliteConnection::connect_with(&options)
            .await
            .expect("open v11");
        let mut out = Vec::new();
        for table in tables {
            let columns: Vec<String> =
                sqlx::query_scalar("SELECT name FROM pragma_table_info(?1) ORDER BY cid")
                    .bind(&table)
                    .fetch_all(&mut reference)
                    .await
                    .expect("columns");
            let literals: Vec<String> = columns.iter().map(|c| format!("quote({c})")).collect();
            let sql = format!(
                "SELECT {} FROM {table} ORDER BY 1",
                literals.join(" || ',' || ")
            );
            let rows: Vec<String> = sqlx::query(sqlx::AssertSqlSafe(sql))
                .fetch_all(&mut conn)
                .await
                .expect("rows")
                .iter()
                .map(|row| row.get(0))
                .collect();
            out.push((table, rows));
        }
        reference.close().await.expect("close");
        conn.close().await.expect("close");
        out
    })
}

/// Runs `sql` with the `CHECK`s and the foreign keys on.
fn try_statement(path: &Path, sql: &str) -> Result<(), sqlx::Error> {
    run(async {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .foreign_keys(true);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        let result = sqlx::raw_sql(sqlx::AssertSqlSafe(sql.to_string()))
            .execute(&mut conn)
            .await
            .map(|_| ());
        conn.close().await.expect("close");
        result
    })
}

#[test]
fn v11_database_migrated_to_v12_keeps_its_rows() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 11, false);
    try_statement(&path, &v11_rows_sql()).expect("v11 rows");
    let before = rows_of_version_11(&path);
    assert!(before.iter().all(|(_, rows)| !rows.is_empty()));
    migrate_for_real(&path);
    assert_eq!(rows_of_version_11(&path), before);
    assert_eq!(
        schema_of(&path),
        run(expected_schema(supported_schema_version())).expect("latest")
    );
    run(async {
        let options = SqliteConnectOptions::new().filename(&path);
        let mut conn = SqliteConnection::connect_with(&options)
            .await
            .expect("open");
        let integrity: String = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_one(&mut conn)
            .await
            .expect("integrity");
        assert_eq!(integrity, "ok");
        let violations = sqlx::query("PRAGMA foreign_key_check")
            .fetch_all(&mut conn)
            .await
            .expect("foreign keys");
        assert!(violations.is_empty());
        conn.close().await.expect("close");
    });
}

/// `n` times the letter `a`, as an SQL expression.
fn repeated_a(n: usize) -> String {
    format!("replace(hex(zeroblob({n})), '00', 'a')")
}

/// `(what, statement)`: statements on the healthy fixture that each break a `CHECK` of V12.
fn forged_resource_cases() -> Vec<(&'static str, String)> {
    let category = |set: &str| format!("UPDATE resource_categories SET {set}");
    let image = |set: &str| format!("UPDATE resource_images SET {set}");
    let link = |url: &str| format!("UPDATE resource_link_choices SET url = {url}");
    vec![
        ("category parent is itself", category("parent_id = id")),
        (
            "category name of 61 characters",
            category(&format!("name = {}", repeated_a(61))),
        ),
        ("category name key empty", category("name_key = ''")),
        ("category instant", category("updated_at = '2026-01-01'")),
        (
            "article body of 100001 characters",
            format!(
                "UPDATE resource_articles SET body = {}",
                repeated_a(100_001)
            ),
        ),
        (
            "article body with NUL",
            "UPDATE resource_articles SET body = 'a' || char(0)".into(),
        ),
        (
            "tag key of 97 characters",
            format!(
                "UPDATE resource_article_tags SET tag_key = {}",
                repeated_a(97)
            ),
        ),
        ("image path traversal", image("path = 'images/../x.webp'")),
        (
            "image path of another id",
            image("path = 'images/00000000-0000-4000-8000-000000000001.webp'"),
        ),
        (
            "image path extension",
            image("path = 'images/' || id || '.png'"),
        ),
        ("image width 0", image("width = 0")),
        ("image height 4097", image("height = 4097")),
        ("image size above 5 MiB", image("byte_size = 5242881")),
        ("image orphaned instant", image("orphaned_at = 'x'")),
        ("link javascript", link("'javascript:alert(1)'")),
        ("link ftp", link("'ftp://a.example/'")),
        ("link without host", link("'https://'")),
        ("link upper case scheme", link("'HTTPS://a.example/'")),
        ("link with a space", link("'https://a.example/a b'")),
        ("link not ASCII", link("'https://a.example/é'")),
        ("link with NUL", link("'https://a.example/' || char(0)")),
        (
            "link of 2049 bytes",
            link(&format!("'https://a.example/' || {}", repeated_a(2_031))),
        ),
        (
            "link unknown choice",
            "UPDATE resource_link_choices SET choice = 'maybe'".into(),
        ),
    ]
}

#[test]
fn every_forged_resource_row_is_refused_by_the_schema_and_by_the_validation() {
    for (what, sql) in &forged_resource_cases() {
        let work = TempDir::new().expect("tmp");
        let db = work.path().join("m.db");
        make_healthy_database(&db);
        let error = try_statement(&db, sql).expect_err(what);
        assert!(
            error.to_string().contains("CHECK constraint"),
            "{what}: {error}"
        );

        let dir = TempDir::new().expect("tmp");
        let path = healthy_archive(&dir, sql);
        assert_eq!(refused(&path), ArchiveProblem::IntegrityFailed, "{what}");
    }
}

#[test]
fn a_link_of_2048_bytes_is_accepted() {
    let url = format!("'https://a.example/' || {}", repeated_a(2_030));
    let sql = format!("UPDATE resource_link_choices SET url = {url}");
    let work = TempDir::new().expect("tmp");
    let db = work.path().join("m.db");
    make_healthy_database(&db);
    try_statement(&db, &sql).expect("accepted by the schema");
    let dir = TempDir::new().expect("tmp");
    try_extract(&healthy_archive(&dir, &sql)).expect("accepted");
}

/// The indexes and foreign keys of V12, which no `CHECK` covers.
#[test]
fn v12_enforces_uniqueness_and_foreign_keys() {
    let work = TempDir::new().expect("tmp");
    let db = work.path().join("m.db");
    make_healthy_database(&db);
    let at = "2026-01-01T00:00:00.000Z";
    let other = "00000000-0000-4000-8000-000000000001";
    let category = |parent: &str, key: &str| {
        format!(
            "INSERT INTO resource_categories (id, parent_id, name, name_key, created_at, updated_at) \
             VALUES ('{other}', {parent}, 'Cat', '{key}', '{at}', '{at}')"
        )
    };
    let link = format!(
        "INSERT INTO resource_link_choices (id, url, choice, created_at, updated_at) \
         VALUES ('{other}', 'https://example.com/', 'blocked', '{at}', '{at}')"
    );
    for (what, sql, wanted) in [
        (
            "two roots of the same name",
            category("NULL", "cat"),
            "UNIQUE",
        ),
        ("duplicate address", link, "UNIQUE"),
        (
            "parent category in use",
            format!(
                "{}; DELETE FROM resource_categories WHERE id = '{CATEGORY}'",
                category(&format!("'{CATEGORY}'"), "child")
            ),
            "FOREIGN KEY",
        ),
    ] {
        let error = try_statement(&db, &sql).expect_err(what);
        assert!(error.to_string().contains(wanted), "{what}: {error}");
    }
    // Deleting the article removes its tags and keeps its image, detached.
    let delete = format!("DELETE FROM resource_articles WHERE id = '{ARTICLE}'");
    try_statement(&db, &delete).expect("delete");
    let probe = format!(
        "CREATE TEMP TABLE probe (ok INTEGER CHECK (ok = 1)); \
         INSERT INTO probe SELECT \
           (SELECT COUNT(*) FROM resource_article_tags) = 0 \
           AND (SELECT COUNT(*) FROM resource_images WHERE id = '{IMAGE}' AND article_id IS NULL) = 1"
    );
    try_statement(&db, &probe).expect("tags gone, image detached");
}

// ---- V13, timer ringing (spec timers-ringing, lot T1) ----

#[test]
fn expected_schema_of_version_13_matches_a_real_database() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 13, false);
    let expected = run(expected_schema(13)).expect("expected");
    assert_eq!(schema_of(&path), expected);
    assert_ne!(expected, run(expected_schema(12)).expect("v12"));
}

/// Valid V13 states: a paused timer, a paused stopwatch with past pauses, a ringing timer.
#[test]
fn valid_v13_rows_are_accepted() {
    for sql in [
        "UPDATE time_sessions SET ringing = 1",
        "UPDATE time_sessions SET ended_at = NULL, end_reason = NULL, paused_at = '2026-06-30T07:10:00.000Z', paused_ms = 60000",
        "UPDATE time_sessions SET kind = 'stopwatch', ends_at = NULL, ended_at = NULL, end_reason = NULL, paused_at = '2026-06-30T07:10:00.000Z'",
        "UPDATE reminders SET alarm = 1",
    ] {
        let work = TempDir::new().expect("tmp");
        let db = work.path().join("m.db");
        make_healthy_database(&db);
        try_statement(&db, sql).expect(sql);
        let dir = TempDir::new().expect("tmp");
        try_extract(&healthy_archive(&dir, sql)).expect(sql);
    }
}

/// CA-T5: a version 12 archive is accepted and, once migrated, its completed timer does not ring
/// and its reminder stays an ordinary one.
#[test]
fn a_v12_archive_is_accepted_and_migrated_without_anything_ringing() {
    let work = TempDir::new().expect("tmp");
    let db = work.path().join("m.db");
    make_database(&db, 12, false);
    try_statement(&db, &v11_rows_sql()).expect("rows");
    let bytes = fs::read(&db).expect("read");
    let dir = TempDir::new().expect("tmp");
    let path = archive(dir.path(), &bytes, &[], 12, |_| {});
    try_extract(&path).expect("accepted");
    let staged = dir.path().join("dest").join("homebase.db");
    migrate_for_real(&staged);
    assert_eq!(
        schema_of(&staged),
        run(expected_schema(supported_schema_version())).expect("latest")
    );
    let probe = "CREATE TEMP TABLE probe (ok INTEGER CHECK (ok = 1)); \
        INSERT INTO probe SELECT \
          (SELECT COUNT(*) FROM time_sessions WHERE end_reason = 'completed' \
             AND ringing = 0 AND paused_at IS NULL AND paused_ms = 0) = 1 \
          AND (SELECT COUNT(*) FROM reminders WHERE alarm = 0) = 1";
    try_statement(&staged, probe).expect("defaults");
}

// ---- V14, resource pins (spec resource-pins) ----

#[test]
fn expected_schema_of_version_14_matches_a_real_database() {
    let dir = TempDir::new().expect("tmp");
    let path = dir.path().join("homebase.db");
    make_database(&path, 14, false);
    let expected = run(expected_schema(14)).expect("expected");
    assert_eq!(schema_of(&path), expected);
    let v13 = run(expected_schema(13)).expect("v13");
    for name in [
        "resource_pins",
        "resource_pins_view_idx",
        "resource_pins_category_id_idx",
    ] {
        assert!(expected.iter().any(|r| r.1 == name), "{name} missing");
        assert!(!v13.iter().any(|r| r.1 == name), "{name} present in V13");
    }
}

/// The fixture pins its article in its category; `all` and `none` pins are valid too.
#[test]
fn valid_v14_pins_are_accepted() {
    let sql = format!(
        "INSERT INTO resource_pins (article_id, view, category_id, created_at) VALUES \
           ('{ARTICLE}', 'all', NULL, '2026-01-02T00:00:00.000Z'), \
           ('{ARTICLE}', 'none', NULL, '2026-01-02T00:00:00.000Z')"
    );
    let work = TempDir::new().expect("tmp");
    let db = work.path().join("m.db");
    make_healthy_database(&db);
    try_statement(&db, &sql).expect("accepted by the schema");
    let dir = TempDir::new().expect("tmp");
    try_extract(&healthy_archive(&dir, &sql)).expect("accepted");
}

#[test]
fn every_forged_pin_is_refused_by_the_schema_and_by_the_validation() {
    for set in [
        "view = 'other'",
        "view = 'all'",
        "category_id = NULL",
        "view = '00000000-0000-4000-8000-000000000001'",
        "created_at = '2026-01-01'",
        "created_at = '2026-02-30T00:00:00.000Z'",
    ] {
        let sql = format!("UPDATE resource_pins SET {set}");
        let work = TempDir::new().expect("tmp");
        let db = work.path().join("m.db");
        make_healthy_database(&db);
        let error = try_statement(&db, &sql).expect_err(set);
        assert!(
            error.to_string().contains("CHECK constraint"),
            "{set}: {error}"
        );
        let dir = TempDir::new().expect("tmp");
        let path = healthy_archive(&dir, &sql);
        assert_eq!(refused(&path), ArchiveProblem::IntegrityFailed, "{set}");
    }
}

/// CA-P5: a version 13 archive is accepted and migrated, with no pin.
#[test]
fn a_v13_archive_is_accepted_and_migrated_without_any_pin() {
    let work = TempDir::new().expect("tmp");
    let db = work.path().join("m.db");
    make_database(&db, 13, false);
    try_statement(&db, &v11_rows_sql()).expect("rows");
    let bytes = fs::read(&db).expect("read");
    let dir = TempDir::new().expect("tmp");
    let path = archive(dir.path(), &bytes, &[], 13, |_| {});
    try_extract(&path).expect("accepted");
    let staged = dir.path().join("dest").join("homebase.db");
    migrate_for_real(&staged);
    assert_eq!(
        schema_of(&staged),
        run(expected_schema(supported_schema_version())).expect("latest")
    );
    let probe = "CREATE TEMP TABLE probe (ok INTEGER CHECK (ok = 1)); \
        INSERT INTO probe SELECT (SELECT COUNT(*) FROM resource_pins) = 0";
    try_statement(&staged, probe).expect("empty");
}

// ---- V15, the trash (spec trash 3.2) ----

/// The `live_*` views are the filter of the trash: an archive that changes one is refused.
#[test]
fn an_altered_live_view_is_refused() {
    let unfiltered = "DROP VIEW live_todos; CREATE VIEW live_todos AS SELECT id, list_id, title, due_on, completed_at, sort_order, created_at, updated_at, description, rrule, important FROM todos";
    for (label, sql) in [
        ("without its filter", unfiltered),
        ("dropped", "DROP VIEW live_todos"),
    ] {
        let dir = TempDir::new().expect("tmp");
        let path = db_archive(&dir, supported_schema_version(), sql);
        assert_eq!(refused(&path), ArchiveProblem::UnexpectedSchema, "{label}");
    }
}

// ---- V16, the sound bar (spec reliable-reminders 3.1) ----

/// CA-39: a line and a sound on the fixture's on time delivery and completed countdown.
const V16_OPEN: &str = "UPDATE reminder_deliveries SET rang = 1, alert_open = 1; \
     UPDATE time_sessions SET alert_open = 1";

/// CA-7 and CA-39.
#[test]
fn every_forged_v16_mark_is_refused_by_the_schema_and_by_the_validation() {
    for sql in [
        "UPDATE reminder_deliveries SET rang = 2",
        "UPDATE reminder_deliveries SET rang = 1, outcome = 'late'",
        "UPDATE reminder_deliveries SET rang = 1, outcome = 'missed'",
        "UPDATE reminder_deliveries SET alert_open = 2",
        "UPDATE reminder_deliveries SET alert_open = 1, seen_at = '2026-06-30T08:00:00.000Z'",
        "UPDATE time_sessions SET alert_open = 2",
        "UPDATE time_sessions SET alert_open = 1, end_reason = 'stopped'",
        "UPDATE time_sessions SET alert_open = 1, ended_at = NULL, end_reason = NULL",
        "UPDATE time_sessions SET alert_open = 1, kind = 'stopwatch'",
    ] {
        let work = TempDir::new().expect("tmp");
        let db = work.path().join("m.db");
        make_healthy_database(&db);
        let error = try_statement(&db, sql).expect_err(sql);
        assert!(
            error.to_string().contains("CHECK constraint"),
            "{sql}: {error}"
        );
        let dir = TempDir::new().expect("tmp");
        let path = healthy_archive(&dir, sql);
        assert_eq!(refused(&path), ArchiveProblem::IntegrityFailed, "{sql}");
    }
}

/// CA-39: the open lines of a V16 archive come back.
#[test]
fn a_v16_archive_keeps_its_open_lines() {
    let dir = TempDir::new().expect("tmp");
    try_extract(&healthy_archive(&dir, V16_OPEN)).expect("accepted");
    let staged = dir.path().join("dest").join("homebase.db");
    migrate_for_real(&staged);
    let probe = "CREATE TEMP TABLE probe (ok INTEGER CHECK (ok = 1)); \
        INSERT INTO probe SELECT \
          (SELECT COUNT(*) FROM reminder_deliveries WHERE rang = 1 AND alert_open = 1) = 1 \
          AND (SELECT COUNT(*) FROM time_sessions WHERE alert_open = 1) = 1";
    try_statement(&staged, probe).expect("lines");
}

/// CA-39: a version 15 archive is accepted and migrated, with no line.
#[test]
fn a_v15_archive_is_accepted_and_migrated_without_any_line() {
    let work = TempDir::new().expect("tmp");
    let db = work.path().join("m.db");
    make_database(&db, 15, false);
    try_statement(&db, &v11_rows_sql()).expect("rows");
    let bytes = fs::read(&db).expect("read");
    let dir = TempDir::new().expect("tmp");
    let path = archive(dir.path(), &bytes, &[], 15, |_| {});
    try_extract(&path).expect("accepted");
    let staged = dir.path().join("dest").join("homebase.db");
    migrate_for_real(&staged);
    assert_eq!(
        schema_of(&staged),
        run(expected_schema(supported_schema_version())).expect("latest")
    );
    let probe = "CREATE TEMP TABLE probe (ok INTEGER CHECK (ok = 1)); \
        INSERT INTO probe SELECT \
          (SELECT COUNT(*) FROM reminder_deliveries \
             WHERE seen_at IS NULL AND rang = 0 AND alert_open = 0) = 1 \
          AND (SELECT COUNT(*) FROM time_sessions \
             WHERE end_reason = 'completed' AND alert_open = 0) = 1";
    try_statement(&staged, probe).expect("defaults");
}
