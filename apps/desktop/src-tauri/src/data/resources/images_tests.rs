//! Addition and reading of article images (CA-R3-2 to CA-R3-4), on temporary folders only.

use super::*;
use crate::backup::test_support::run;
use crate::data::tests::support::{uid, Fixture, T0};
use tauri::http::HeaderValue;

pub(crate) const WEBP: &[u8] = include_bytes!("fixtures/chrome-lossy.webp");
pub(crate) const GIF: &[u8] = include_bytes!("fixtures/gdiplus.gif");

const ARTICLE: u32 = 1;

struct Setup {
    f: Fixture,
    root: DataRoot,
}

impl Setup {
    fn new() -> Self {
        let f = Fixture::create();
        let root = DataRoot::new(f.dir.path().to_path_buf());
        f.exec(&article(ARTICLE, ""));
        Self { f, root }
    }

    fn add(&self, image: u32, bytes: &[u8]) -> Result<ResourceImageDto, DataError> {
        self.add_body(image, InvokeBody::Raw(bytes.to_vec()))
    }

    fn add_body(&self, image: u32, body: InvokeBody) -> Result<ResourceImageDto, DataError> {
        run(add_image(
            &self.f.ctx,
            &self.root,
            &body,
            &headers(&uid(image), &uid(ARTICLE)),
        ))
    }

    fn add_failing(&self, image: u32, ops: FileOps) -> Result<ResourceImageDto, DataError> {
        run(add_with(
            &self.f.ctx,
            &self.root,
            &InvokeBody::Raw(WEBP.to_vec()),
            &headers(&uid(image), &uid(ARTICLE)),
            ops,
        ))
    }

    fn read(&self, image: u32) -> Result<Vec<u8>, DataError> {
        run(read_image(&self.f.ctx, &self.root, &uid(image)))
    }

    fn files(&self) -> Vec<String> {
        names(&self.root.images())
    }

    fn rows(&self) -> i64 {
        self.f.scalar("SELECT count(*) FROM resource_images")
    }

    fn assert_nothing_left(&self) {
        assert_eq!(self.files(), Vec::<String>::new());
        assert_eq!(self.rows(), 0);
    }
}

pub(crate) fn names(dir: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .map(|e| {
            e.expect("entry")
                .file_name()
                .into_string()
                .expect("utf-8 name")
        })
        .collect();
    names.sort();
    names
}

pub(crate) fn article(n: u32, body: &str) -> String {
    format!(
        "INSERT INTO resource_articles (id, title, body, created_at, updated_at)
         VALUES ('{}', 'Title', '{body}', '{T0}', '{T0}')",
        uid(n)
    )
}

/// `count` rows of `article` (SQL literal), ids from 1000.
fn filler(count: i64, article: &str, byte_size: i64, orphaned: &str) -> String {
    format!(
        "WITH RECURSIVE n(i) AS (SELECT 1000 UNION ALL SELECT i + 1 FROM n WHERE i < 999 + {count})
         INSERT INTO resource_images
           (id, article_id, path, width, height, byte_size, orphaned_at, created_at, updated_at)
         SELECT printf('00000000-0000-4000-8000-%012x', i), {article},
                printf('images/00000000-0000-4000-8000-%012x.webp', i), 1, 1, {byte_size},
                {orphaned}, '{T0}', '{T0}' FROM n"
    )
}

fn headers(image: &str, article: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(
        IMAGE_ID_HEADER,
        HeaderValue::from_str(image).expect("header"),
    );
    headers.insert(
        ARTICLE_ID_HEADER,
        HeaderValue::from_str(article).expect("header"),
    );
    headers
}

#[test]
fn adds_a_webp_and_a_gif_then_reads_them_back() {
    let s = Setup::new();
    for (n, bytes, ext) in [(2, WEBP, "webp"), (3, GIF, "gif")] {
        let dto = s.add(n, bytes).expect("added");
        assert_eq!(dto.id, uid(n));
        assert_eq!(dto.path, format!("images/{}.{ext}", uid(n)));
        assert_eq!(dto.byte_size, bytes.len() as i64);
        assert!(dto.width > 0 && dto.height > 0);
        assert_eq!(s.read(n).expect("read"), bytes);
    }
    assert_eq!(
        s.files(),
        [format!("{}.webp", uid(2)), format!("{}.gif", uid(3))]
    );
    assert_eq!(
        s.f.scalar(
            "SELECT count(*) FROM resource_images
             WHERE orphaned_at IS NULL AND article_id IS NOT NULL"
        ),
        2
    );
}

// CA-R3-2.

#[test]
fn refuses_a_json_body_or_an_unaccepted_format() {
    let s = Setup::new();
    let png = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0];
    let too_big = vec![0; MAX_IMAGE_BYTES + 1];
    let bodies = [
        InvokeBody::Json(serde_json::json!({ "bytes": [1, 2] })),
        InvokeBody::Raw(Vec::new()),
        InvokeBody::Raw(png.to_vec()),
        InvokeBody::Raw(too_big),
        InvokeBody::Raw(WEBP[..WEBP.len() - 1].to_vec()),
    ];
    for body in bodies {
        assert_eq!(s.add_body(2, body), Err(DataError::invalid("image")));
    }
    s.assert_nothing_left();
    assert!(!s.root.images().exists());
}

#[test]
fn refuses_missing_duplicate_or_malformed_headers() {
    let s = Setup::new();
    let good = uid(2);
    let upper = "00000000-0000-4000-8000-00000000000A";
    let mut cases = vec![
        HeaderMap::new(),
        headers("..\\..\\evil", &uid(ARTICLE)),
        headers(upper, &uid(ARTICLE)),
        headers(&good, "not-a-uuid"),
    ];
    for name in [IMAGE_ID_HEADER, ARTICLE_ID_HEADER] {
        let mut missing = headers(&good, &uid(ARTICLE));
        missing.remove(name);
        cases.push(missing);
        let mut twice = headers(&good, &uid(ARTICLE));
        twice.append(name, HeaderValue::from_str(&good).expect("header"));
        cases.push(twice);
    }
    let body = InvokeBody::Raw(WEBP.to_vec());
    for headers in cases {
        assert_eq!(
            run(add_image(&s.f.ctx, &s.root, &body, &headers)),
            Err(DataError::invalid("id")),
            "{headers:?}"
        );
    }
    s.assert_nothing_left();
}

#[test]
fn refuses_an_unknown_article() {
    let s = Setup::new();
    let body = InvokeBody::Raw(WEBP.to_vec());
    assert_eq!(
        run(add_image(
            &s.f.ctx,
            &s.root,
            &body,
            &headers(&uid(2), &uid(99))
        )),
        Err(DataError::NotFound)
    );
    s.assert_nothing_left();
}

#[test]
fn refuses_each_of_the_three_limits() {
    let own = format!("'{}'", uid(ARTICLE));
    let old = format!("'{T0}'");
    let cases = [
        filler(MAX_IMAGES, "NULL", 1, &old),
        filler(MAX_IMAGES_PER_ARTICLE, &own, 1, "NULL"),
        // 100 rows of 5 MiB: exactly 500 MiB.
        filler(100, "NULL", 5_242_880, &old),
    ];
    for sql in cases {
        let s = Setup::new();
        s.f.exec(&sql);
        let before = s.rows();
        assert_eq!(s.add(2, WEBP), Err(DataError::LimitReached), "{sql}");
        assert_eq!(s.files(), Vec::<String>::new());
        assert_eq!(s.rows(), before);
    }
}

#[test]
fn images_waiting_for_deletion_do_not_count_for_their_article() {
    let s = Setup::new();
    let own = format!("'{}'", uid(ARTICLE));
    s.f.exec(&filler(MAX_IMAGES_PER_ARTICLE, &own, 1, &format!("'{T0}'")));
    s.add(2, WEBP).expect("added");
}

#[test]
fn a_pending_restoration_refuses_before_any_disk_access() {
    let s = Setup::new();
    let body = InvokeBody::Raw(WEBP.to_vec());
    assert_eq!(
        run(add_image(
            &s.f.read_only(),
            &s.root,
            &body,
            &headers(&uid(2), &uid(ARTICLE))
        )),
        Err(DataError::Unavailable)
    );
    assert!(!s.root.images().exists());
}

// CA-R3-3.

#[test]
fn an_existing_final_file_of_either_format_is_a_conflict_and_stays_intact() {
    for existing in ["webp", "gif"] {
        let s = Setup::new();
        fs::create_dir_all(s.root.images()).expect("dir");
        let name = format!("{}.{existing}", uid(2));
        fs::write(s.root.images().join(&name), b"precious").expect("write");
        assert_eq!(s.add(2, WEBP), Err(DataError::Conflict), "{existing}");
        assert_eq!(s.files(), std::slice::from_ref(&name));
        assert_eq!(
            fs::read(s.root.images().join(name)).expect("read"),
            b"precious"
        );
        assert_eq!(s.rows(), 0);
    }
}

#[test]
fn an_identifier_already_used_is_a_conflict_that_keeps_the_first_image() {
    let s = Setup::new();
    s.add(2, WEBP).expect("first");
    assert_eq!(s.add(2, GIF), Err(DataError::Conflict));
    assert_eq!(s.files(), [format!("{}.webp", uid(2))]);
    assert_eq!(s.read(2).expect("read"), WEBP);
    assert_eq!(s.rows(), 1);
}

#[test]
fn a_temporary_file_of_another_addition_is_left_alone() {
    let s = Setup::new();
    fs::create_dir_all(s.root.images()).expect("dir");
    let tmp = s.root.images().join(format!("{}.webp.tmp", uid(2)));
    fs::write(&tmp, b"other").expect("write");
    assert_eq!(s.add(2, WEBP), Err(DataError::Conflict));
    assert_eq!(fs::read(&tmp).expect("read"), b"other");
    assert_eq!(s.rows(), 0);
}

// Every step of the addition, failing.

#[test]
fn a_full_disk_while_writing_leaves_nothing() {
    let s = Setup::new();
    let ops = FileOps {
        write: |file, bytes| {
            file.write_all(&bytes[..10])?;
            Err(io::ErrorKind::StorageFull.into())
        },
        ..FILE_OPS
    };
    assert_eq!(s.add_failing(2, ops), Err(DataError::Storage));
    s.assert_nothing_left();
}

#[test]
fn a_failed_rename_leaves_nothing() {
    let s = Setup::new();
    let ops = FileOps {
        publish: |_, _| Err(io::ErrorKind::PermissionDenied.into()),
        ..FILE_OPS
    };
    assert_eq!(s.add_failing(2, ops), Err(DataError::Storage));
    s.assert_nothing_left();
}

/// A reader holding a shared lock, in rollback-journal mode, lets the addition insert and
/// rename but makes its commit fail.
#[test]
fn a_failed_commit_erases_the_final_file() {
    let s = Setup::new();
    s.f.exec("PRAGMA journal_mode = DELETE");
    let ctx = DataCtx {
        db: s.f.ctx.db.clone(),
        clock: s.f.clock.clone(),
        busy_timeout: std::time::Duration::from_millis(100),
        writes_allowed: true,
    };
    // Set by the rename, so that the test proves the failure comes after it.
    static RENAMED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    let ops = FileOps {
        publish: |from, to| {
            rename_with_retry(from, to)?;
            RENAMED.store(true, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        },
        ..FILE_OPS
    };
    let result = run(async {
        let mut reader = crate::data::connect(&s.f.ctx).await.expect("reader");
        let mut tx = reader.begin().await.expect("begin");
        sqlx::query("SELECT count(*) FROM resource_images")
            .execute(&mut *tx)
            .await
            .expect("shared lock");
        let result = add_with(
            &ctx,
            &s.root,
            &InvokeBody::Raw(WEBP.to_vec()),
            &headers(&uid(2), &uid(ARTICLE)),
            ops,
        )
        .await;
        tx.rollback().await.expect("rollback");
        reader.close().await.expect("close");
        result
    });
    assert_eq!(result, Err(DataError::Busy));
    assert!(RENAMED.load(std::sync::atomic::Ordering::SeqCst));
    s.assert_nothing_left();
}

// CA-R3-4.

#[test]
fn reading_an_absent_row_or_file_is_not_found() {
    let s = Setup::new();
    assert_eq!(s.read(2), Err(DataError::NotFound));
    s.add(2, WEBP).expect("added");
    fs::remove_file(s.root.images().join(format!("{}.webp", uid(2)))).expect("remove");
    assert_eq!(s.read(2), Err(DataError::NotFound));
    fs::remove_dir(s.root.images()).expect("remove");
    assert_eq!(s.read(2), Err(DataError::NotFound));
    assert_eq!(
        run(read_image(&s.f.ctx, &s.root, "..")),
        Err(DataError::invalid("id"))
    );
}

#[test]
fn a_forged_path_is_corrupt_data() {
    let s = Setup::new();
    s.add(2, WEBP).expect("added");
    // A real file outside the images folder, which a forged path points at.
    fs::write(s.root.path().join("secret.webp"), WEBP).expect("write");
    for path in ["secret.webp", "images/../secret.webp", "C:\\secret.webp"] {
        s.f.exec_unchecked(&format!("UPDATE resource_images SET path = '{path}'"));
        assert_eq!(s.read(2), Err(DataError::CorruptData), "{path}");
    }
}

#[test]
fn a_wrong_signature_or_an_oversized_file_is_corrupt_data() {
    let s = Setup::new();
    s.add(2, WEBP).expect("added");
    let file = s.root.images().join(format!("{}.webp", uid(2)));
    fs::write(&file, GIF).expect("write");
    assert_eq!(s.read(2), Err(DataError::CorruptData));
    let mut big = WEBP.to_vec();
    big.resize(MAX_IMAGE_BYTES + 1, 0);
    fs::write(&file, big).expect("write");
    assert_eq!(s.read(2), Err(DataError::CorruptData));
}

#[test]
fn a_directory_in_place_of_the_file_is_refused() {
    let s = Setup::new();
    s.add(2, WEBP).expect("added");
    let file = s.root.images().join(format!("{}.webp", uid(2)));
    fs::remove_file(&file).expect("remove");
    fs::create_dir(&file).expect("mkdir");
    assert_eq!(s.read(2), Err(DataError::Storage));
}

/// Needs the right to create symbolic links (developer mode on Windows); skipped otherwise.
#[cfg(windows)]
#[test]
fn a_symbolic_link_is_not_read() {
    let s = Setup::new();
    s.add(2, WEBP).expect("added");
    let file = s.root.images().join(format!("{}.webp", uid(2)));
    let victim = s.root.path().join("victim.webp");
    fs::write(&victim, WEBP).expect("write");
    fs::remove_file(&file).expect("remove");
    if std::os::windows::fs::symlink_file(&victim, &file).is_err() {
        eprintln!("symlink not available, test skipped");
        return;
    }
    assert_eq!(s.read(2), Err(DataError::Storage));
}

/// A junction needs no special right.
#[cfg(windows)]
pub(crate) fn junction(link: &Path, target: &Path) {
    let status = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .stdout(std::process::Stdio::null())
        .status()
        .expect("mklink");
    assert!(status.success(), "junction not created");
}

#[cfg(windows)]
#[test]
fn an_images_junction_is_neither_written_nor_read_through() {
    let s = Setup::new();
    s.add(2, WEBP).expect("added");
    let elsewhere = s.root.path().join("elsewhere");
    fs::rename(s.root.images(), &elsewhere).expect("move");
    junction(&s.root.images(), &elsewhere);
    assert_eq!(s.read(2), Err(DataError::Storage));
    assert_eq!(s.add(3, WEBP), Err(DataError::Storage));
    assert_eq!(names(&elsewhere), [format!("{}.webp", uid(2))]);
    assert_eq!(s.rows(), 1);
}
