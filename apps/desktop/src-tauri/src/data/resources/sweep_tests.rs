//! Sweep of the article images (CA-R3-5, CA-R3-6), with a fixed clock, on temporary folders.

use super::super::images::tests::{article, names, GIF, WEBP};
use super::*;
use crate::backup::daily::tick;
use crate::backup::list::list_backups;
use crate::backup::test_support::run;
use crate::backup::BackupState;
use crate::data::tests::support::{uid, Fixture, T0};
use crate::time::formats::parse_instant;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

const NOW: &str = "2026-10-21T12:00:00.000Z";
/// Exactly 30 and 29 days before `NOW`.
const DAYS_30: &str = "2026-09-21T12:00:00.000Z";
const DAYS_29: &str = "2026-09-22T12:00:00.000Z";

struct Setup {
    f: Fixture,
    root: DataRoot,
}

impl Setup {
    fn new() -> Self {
        let f = Fixture::create();
        f.at(NOW);
        let root = DataRoot::new(f.dir.path().to_path_buf());
        fs::create_dir_all(root.images()).expect("images");
        Self { f, root }
    }

    fn file(&self, name: &str) -> std::path::PathBuf {
        self.root.images().join(name)
    }

    fn put(&self, name: &str, bytes: &[u8]) {
        fs::write(self.file(name), bytes).expect("write");
    }

    /// A `.webp` row, its file included.
    fn image(&self, n: u32, article: Option<u32>, orphaned_at: Option<&str>) {
        self.put(&webp(n), WEBP);
        self.row(n, article, orphaned_at);
    }

    fn row(&self, n: u32, article: Option<u32>, orphaned_at: Option<&str>) {
        let quoted = |v: Option<String>| v.map_or("NULL".to_owned(), |v| format!("'{v}'"));
        self.f.exec(&format!(
            "INSERT INTO resource_images (id, article_id, path, width, height, byte_size,
               orphaned_at, created_at, updated_at)
             VALUES ('{}', {}, 'images/{}', 1, 1, 1, {}, '{T0}', '{T0}')",
            uid(n),
            quoted(article.map(uid)),
            webp(n),
            quoted(orphaned_at.map(str::to_owned)),
        ));
    }

    /// An article whose text cites the images.
    fn citing(&self, n: u32, images: &[u32]) {
        let body: String = images
            .iter()
            .map(|i| format!("![x](images/{}) ", webp(*i)))
            .collect();
        self.f.exec(&article(n, &body));
    }

    fn run(&self) -> Report {
        run(run_sweep(&self.root, self.f.clock.now(), true)).expect("sweep")
    }

    fn orphaned_at(&self, n: u32) -> String {
        self.f.text(&format!(
            "SELECT COALESCE(orphaned_at, '') FROM resource_images WHERE id = '{}'",
            uid(n)
        ))
    }

    fn rows(&self) -> i64 {
        self.f.scalar("SELECT count(*) FROM resource_images")
    }

    fn files(&self) -> Vec<String> {
        names(&self.root.images())
    }
}

fn webp(n: u32) -> String {
    format!("{}.webp", uid(n))
}

fn gif(n: u32) -> String {
    format!("{}.gif", uid(n))
}

fn set_modified(file: &Path, instant: &str) {
    let seconds = parse_instant(instant).expect("instant").as_second();
    let at = SystemTime::UNIX_EPOCH + Duration::from_secs(seconds as u64);
    File::options()
        .write(true)
        .open(file)
        .expect("open")
        .set_modified(at)
        .expect("mtime");
}

#[test]
fn marks_the_uncited_and_unmarks_the_cited_again() {
    let s = Setup::new();
    s.citing(1, &[10, 12, 14]);
    s.f.exec(&article(2, ""));
    s.image(10, Some(1), None); // cited
    s.image(11, Some(1), None); // not cited
    s.image(12, Some(1), Some(DAYS_30)); // cited again before the erasure
    s.image(13, None, None); // no article
    s.image(14, Some(2), None); // cited by another article only
    s.run();
    assert_eq!(s.orphaned_at(10), "");
    assert_eq!(s.orphaned_at(12), "");
    for n in [11, 13, 14] {
        assert_eq!(s.orphaned_at(n), NOW, "{n}");
    }
    assert_eq!(s.files().len(), 5);
}

#[test]
fn erases_at_30_days_and_not_before() {
    let s = Setup::new();
    s.image(10, None, Some(DAYS_29));
    s.image(11, None, Some(DAYS_30));
    s.row(12, None, Some(DAYS_30)); // file already gone: the row goes too
    let report = s.run();
    assert_eq!((report.erased, report.failed), (2, 0));
    assert_eq!(s.files(), [webp(10)]);
    assert_eq!(s.rows(), 1);
    assert_eq!(s.orphaned_at(10), DAYS_29);
    // A second turn changes nothing.
    assert_eq!(s.run(), Report::default());
    assert_eq!(s.files(), [webp(10)]);
}

#[test]
fn a_date_in_the_future_or_a_clock_gone_back_never_erases() {
    let s = Setup::new();
    s.image(10, None, Some("2027-05-01T00:00:00.000Z"));
    s.image(11, None, Some(DAYS_30));
    s.f.at("2026-01-02T00:00:00.000Z");
    assert_eq!(s.run().erased, 0);
    assert_eq!(s.files().len(), 2);
    assert_eq!(s.orphaned_at(10), "2027-05-01T00:00:00.000Z");
}

#[test]
fn a_file_that_cannot_be_erased_keeps_its_row_and_does_not_block_the_others() {
    let s = Setup::new();
    s.row(10, None, Some(DAYS_30));
    fs::create_dir(s.file(&webp(10))).expect("a folder in place of the file");
    fs::write(s.file(&webp(10)).join("inside"), b"x").expect("write");
    s.image(11, None, Some(DAYS_30));
    let report = s.run();
    assert_eq!(report.erased, 1);
    assert!(report.failed >= 1);
    assert_eq!(s.rows(), 1);
    assert!(s.file(&webp(10)).join("inside").exists());
}

#[cfg(windows)]
#[test]
fn a_locked_file_keeps_its_row_until_it_can_be_erased() {
    use std::os::windows::fs::OpenOptionsExt;
    let s = Setup::new();
    s.image(10, None, Some(DAYS_30));
    let lock = File::options()
        .read(true)
        .share_mode(1) // read only: deletion refused
        .open(s.file(&webp(10)))
        .expect("lock");
    assert_eq!(s.run().failed, 1);
    assert_eq!(s.rows(), 1);
    drop(lock);
    assert_eq!(s.run().erased, 1);
    assert_eq!((s.rows(), s.files().len()), (0, 0));
}

/// Stop between the rename and the commit (and a base restored without its images).
#[test]
fn adopts_a_file_without_a_row_then_erases_it_after_30_days() {
    let s = Setup::new();
    s.put(&webp(10), WEBP);
    s.put(&gif(11), GIF);
    assert_eq!(s.run().adopted, 2);
    assert_eq!(s.orphaned_at(10), NOW);
    assert_eq!(
        s.f.scalar("SELECT count(*) FROM resource_images WHERE article_id IS NULL"),
        2
    );
    assert_eq!(
        s.f.scalar(&format!(
            "SELECT byte_size FROM resource_images WHERE id = '{}'",
            uid(11)
        )),
        GIF.len() as i64
    );
    assert_eq!(s.run(), Report::default());
    s.f.at("2026-11-20T12:00:00.000Z");
    assert_eq!(s.run().erased, 2);
    assert_eq!((s.rows(), s.files().len()), (0, 0));
}

#[test]
fn both_formats_of_one_identifier_adopt_one_and_leave_the_other() {
    let s = Setup::new();
    s.put(&webp(10), WEBP);
    s.put(&gif(10), GIF);
    s.put(&webp(11), WEBP);
    let report = s.run();
    assert_eq!((report.adopted, report.left, report.failed), (2, 1, 0));
    assert_eq!(s.rows(), 2);
    let second = s.run();
    assert_eq!((second.adopted, second.left), (0, 1));
    assert_eq!(s.files().len(), 3);
}

#[test]
fn leaves_foreign_and_unacceptable_files_intact() {
    let s = Setup::new();
    let upper = "00000000-0000-4000-8000-00000000000A.webp";
    let foreign = [
        "notes.txt".to_owned(),
        "photo.webp".to_owned(),
        upper.to_owned(),
        format!("{}.png", uid(10)),
        format!("{}.webp.bak", uid(10)),
        format!("{}.png.tmp", uid(10)),
        format!("{}.tmp", uid(10)),
        // Conforming names, unacceptable content (the second is a GIF named .webp).
        webp(20),
        webp(21),
    ];
    for name in &foreign {
        s.put(name, if name == &webp(21) { GIF } else { b"nope" });
        set_modified(&s.file(name), T0);
    }
    fs::create_dir(s.file(&gif(22))).expect("dir");
    let report = s.run();
    assert_eq!(report.left, foreign.len() + 1);
    assert_eq!((report.adopted, report.temporaries), (0, 0));
    assert_eq!(s.files().len(), foreign.len() + 1);
    assert_eq!(s.rows(), 0);
}

/// Stop or full disk while writing the temporary file.
#[test]
fn erases_only_temporary_files_older_than_24_hours() {
    let s = Setup::new();
    let cases = [
        (10, "2026-10-20T11:00:00.000Z"),
        (11, "2026-10-20T13:00:00.000Z"),
        (12, "2027-01-01T00:00:00.000Z"),
    ];
    for (n, modified) in cases {
        let name = format!("{}.tmp", webp(n));
        s.put(&name, &WEBP[..10]);
        set_modified(&s.file(&name), modified);
    }
    assert_eq!(s.run().temporaries, 1);
    assert_eq!(
        s.files(),
        [format!("{}.tmp", webp(11)), format!("{}.tmp", webp(12))]
    );
    assert_eq!(s.rows(), 0);
}

#[cfg(windows)]
#[test]
fn nothing_is_touched_through_an_images_junction() {
    let s = Setup::new();
    s.image(10, None, Some(DAYS_30));
    s.put(&webp(11), WEBP);
    let tmp = format!("{}.tmp", webp(12));
    s.put(&tmp, b"x");
    set_modified(&s.file(&tmp), T0);
    let elsewhere = s.root.path().join("elsewhere");
    fs::rename(s.root.images(), &elsewhere).expect("move");
    super::super::images::tests::junction(&s.root.images(), &elsewhere);
    assert_eq!(s.run(), Report::default());
    assert_eq!(names(&elsewhere).len(), 3);
    assert_eq!(s.rows(), 1);
}

#[cfg(windows)]
#[test]
fn a_junction_inside_the_folder_is_neither_followed_nor_erased() {
    let s = Setup::new();
    let victim = s.root.path().join("victim");
    fs::create_dir(&victim).expect("dir");
    fs::write(victim.join("keep"), b"x").expect("write");
    s.row(10, None, Some(DAYS_30));
    super::super::images::tests::junction(&s.file(&webp(10)), &victim);
    super::super::images::tests::junction(&s.file(&format!("{}.tmp", webp(11))), &victim);
    let report = s.run();
    assert_eq!((report.erased, report.temporaries), (0, 0));
    assert_eq!(s.files().len(), 2);
    assert!(victim.join("keep").exists());
}

#[test]
fn does_nothing_without_a_database_or_before_schema_12() {
    let s = Setup::new();
    s.put(&webp(10), WEBP);
    for up_to in [None, Some(11)] {
        fs::remove_file(s.root.db()).ok();
        if let Some(up_to) = up_to {
            crate::backup::test_support::make_database(&s.root.db(), up_to, false);
        }
        sweep(&s.root, s.f.clock.as_ref(), true);
        assert_eq!(s.files(), [webp(10)]);
        assert_eq!(s.root.db().exists(), up_to.is_some());
    }
}

// Through `tick` (CA-R3-5 lock, CA-R3-6 order).

fn state(s: &Setup) -> BackupState {
    BackupState::new(
        DataRoot::new(s.root.path().to_path_buf()),
        Arc::new(crate::time::clock::FixedClock::new(
            parse_instant(NOW).expect("instant"),
        )),
        None,
    )
}

#[test]
fn a_taken_lock_or_a_pending_restoration_stops_the_sweep() {
    let s = Setup::new();
    s.image(10, None, Some(DAYS_30));
    let state = state(&s);
    {
        let _manual = state.try_acquire().expect("manual operation");
        tick(&state);
    }
    assert_eq!(s.files(), [webp(10)]);
    state.mark_restart_pending();
    tick(&state);
    assert_eq!(s.files(), [webp(10)]);
    assert_eq!(s.rows(), 1);
}

#[test]
fn tick_backs_up_before_sweeping_and_sweeps_when_no_backup_is_due() {
    let s = Setup::new();
    s.image(10, None, Some(DAYS_30));
    let state = state(&s);
    tick(&state);
    let archives = list_backups(&state.root);
    assert_eq!(archives.len(), 1);
    assert_eq!(
        archives[0].image_count,
        Some(1),
        "archived before the erasure"
    );
    assert_eq!((s.rows(), s.files().len()), (0, 0));

    s.image(11, None, Some(DAYS_30));
    tick(&state);
    assert_eq!(list_backups(&state.root).len(), 1, "not due");
    assert_eq!((s.rows(), s.files().len()), (0, 0));
}

#[test]
fn a_failing_sweep_changes_neither_the_backup_nor_its_error() {
    let s = Setup::new();
    s.image(10, None, None);
    s.f.exec(
        "CREATE TRIGGER refuse BEFORE UPDATE ON resource_images
         BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    assert!(run(run_sweep(&s.root, s.f.clock.now(), true)).is_err());
    let state = state(&s);
    tick(&state);
    assert_eq!(list_backups(&state.root).len(), 1);
    assert_eq!(*state.last_auto_error.lock().expect("lock"), None);
    assert_eq!(s.files(), [webp(10)]);
}

/// The front displays an image by its identifier: any form that shows it is a citation.
#[test]
fn a_citation_by_identifier_keeps_the_image_whatever_its_extension_or_escapes() {
    let s = Setup::new();
    s.f.exec(&article(
        1,
        &format!("![x](images/{}) ![y](images/{}\\.webp)", gif(10), uid(11)),
    ));
    s.image(10, Some(1), None);
    s.image(11, Some(1), Some(DAYS_30)); // unmarked, and checked again before the erasure
    assert_eq!(s.run(), Report::default());
    assert_eq!((s.orphaned_at(10), s.orphaned_at(11)), Default::default());
    s.f.at("2026-12-21T12:00:00.000Z");
    assert_eq!(s.run(), Report::default());
    assert_eq!(s.files(), [webp(10), webp(11)]);
}

/// The article cites the second image while the first one is being erased.
#[test]
fn the_citation_is_checked_again_under_the_write_lock() {
    let s = Setup::new();
    s.f.exec(&article(1, ""));
    s.image(10, Some(1), Some(DAYS_30));
    s.image(11, Some(1), Some(DAYS_30));
    s.f.exec(&format!(
        "CREATE TRIGGER cite AFTER DELETE ON resource_images WHEN OLD.id = '{}'
         BEGIN UPDATE resource_articles SET body = 'images/{}'; END",
        uid(10),
        webp(11)
    ));
    let report = s.run();
    assert_eq!((report.erased, report.failed), (1, 0));
    assert_eq!(s.files(), [webp(11)]);
    assert_eq!(s.rows(), 1);
}

#[test]
fn without_the_right_to_erase_it_still_marks_and_adopts() {
    let s = Setup::new();
    s.image(10, None, Some(DAYS_30));
    s.image(11, None, None);
    s.put(&webp(12), WEBP);
    let tmp = format!("{}.tmp", webp(13));
    s.put(&tmp, b"x");
    set_modified(&s.file(&tmp), T0);
    let report = run(run_sweep(&s.root, s.f.clock.now(), false)).expect("sweep");
    assert_eq!(
        (report.adopted, report.erased, report.temporaries),
        (1, 0, 0)
    );
    assert_eq!(s.orphaned_at(11), NOW);
    assert_eq!((s.rows(), s.files().len()), (3, 4));
}

#[test]
fn a_clock_behind_the_last_write_only_recovers_images() {
    let s = Setup::new();
    s.citing(1, &[10]);
    s.image(10, Some(1), Some(DAYS_30)); // cited again
    s.image(11, Some(1), None);
    s.image(12, None, Some("2019-01-01T00:00:00.000Z"));
    s.put(&webp(13), WEBP);
    let tmp = format!("{}.tmp", webp(14));
    s.put(&tmp, b"x");
    set_modified(&s.file(&tmp), "2019-01-01T00:00:00.000Z");
    s.f.at("2020-01-01T00:02:00.000Z");
    assert_eq!(s.run(), Report::default());
    assert_eq!(s.orphaned_at(10), "");
    assert_eq!(s.orphaned_at(11), "", "not marked with a date of 2020");
    assert_eq!((s.rows(), s.files().len()), (3, 5));
    assert_eq!(
        s.f.scalar(&format!(
            "SELECT updated_at = '{T0}' FROM resource_images WHERE id = '{}'",
            uid(10)
        )),
        1,
        "never lowered"
    );

    // The clock is right again: the usual marking, and 30 full days.
    s.f.at(NOW);
    s.run();
    assert_eq!(s.orphaned_at(11), NOW);
    s.f.at("2026-11-19T12:00:00.000Z"); // 29 days later
    s.run();
    assert!(s.file(&webp(11)).exists());
    s.f.at("2026-11-20T12:00:00.000Z");
    s.run();
    assert!(!s.file(&webp(11)).exists());
}

#[test]
fn nothing_is_erased_until_an_automatic_backup_succeeds_again() {
    let s = Setup::new();
    s.image(10, None, Some(DAYS_30));
    let clock = Arc::new(crate::time::clock::FixedClock::new(
        parse_instant(NOW).expect("instant"),
    ));
    let state = BackupState::new(
        DataRoot::new(s.root.path().to_path_buf()),
        clock.clone(),
        None,
    );
    let kept = |s: &Setup| {
        assert_eq!(s.files(), [webp(10)]);
        assert_eq!(s.rows(), 1);
    };

    // The backup of this turn fails: a file takes the place of the folder.
    fs::write(s.root.backups(), b"x").expect("write");
    tick(&state);
    assert!(state.last_auto_error.lock().expect("lock").is_some());
    kept(&s);

    // Not due any more (manual backup), so not retried: the failure still counts.
    fs::remove_file(s.root.backups()).expect("remove");
    run(crate::backup::create::create_backup(
        &state.root,
        clock.as_ref(),
        crate::backup::names::BackupKind::Manual,
        &[],
    ))
    .expect("manual backup");
    tick(&state);
    assert_eq!(*state.last_auto_error.lock().expect("lock"), None);
    kept(&s);

    // The next automatic backup succeeds.
    clock.set(parse_instant("2026-10-22T13:00:00.000Z").expect("instant"));
    tick(&state);
    assert_eq!(*state.last_auto_error.lock().expect("lock"), None);
    assert_eq!((s.rows(), s.files().len()), (0, 0));
}
