//! Tests of the native restore confirmation (spec restore-native-confirm §7.1). The prompt and
//! the window are doubles: nothing here reaches the native dialog.

use super::create::create_backup;
use super::error::BackupError;
use super::external::import_external;
use super::list::list_backups;
use super::manifest::{Manifest, ManifestFile, MANIFEST_FORMAT, MANIFEST_VERSION};
use super::names::{BackupKind, BackupName};
use super::paths::DataRoot;
use super::restore::verify_pending;
use super::restore_consent::{
    kind_label, restore_consent_text, restore_with_consent, RestoreEnv, RestoreOrigin,
    RestoreSource, RESTORE_DIALOG_TITLE,
};
use super::test_support::{make_database, run};
use super::BackupState;
use crate::net::targets::consent::{ConsentGate, ConsentPrompt, WindowState};
use crate::net::targets::task_dialog::wide;
use crate::time::clock::{Clock, FixedClock};
use crate::time::formats::{parse_instant, parse_time_zone};
use jiff::SignedDuration;
use std::fs;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use tempfile::TempDir;

// ---------------------------------------------------------------------------------------------
// Doubles
// ---------------------------------------------------------------------------------------------

type Probe = Box<dyn Fn() + Send + Sync>;

struct FakePrompt {
    answer: AtomicBool,
    panics: AtomicBool,
    calls: Mutex<Vec<(String, String)>>,
    probe: Mutex<Option<Probe>>,
}

impl FakePrompt {
    fn new(answer: bool) -> Arc<Self> {
        Arc::new(Self {
            answer: AtomicBool::new(answer),
            panics: AtomicBool::new(false),
            calls: Mutex::new(Vec::new()),
            probe: Mutex::new(None),
        })
    }

    fn count(&self) -> usize {
        self.calls.lock().expect("calls").len()
    }
}

impl ConsentPrompt for FakePrompt {
    fn ask(&self, title: &str, body: &str) -> bool {
        self.calls
            .lock()
            .expect("calls")
            .push((title.to_owned(), body.to_owned()));
        if let Some(probe) = self.probe.lock().expect("probe").as_ref() {
            probe();
        }
        assert!(!self.panics.load(Ordering::SeqCst), "prompt double panics");
        self.answer.load(Ordering::SeqCst)
    }
}

struct FakeWindow {
    visible: AtomicBool,
    minimized: AtomicBool,
    focused: AtomicBool,
    minimized_calls: AtomicI64,
    /// From this call of `is_minimized` on (1-based) the window reports minimised; -1 = never.
    minimize_from_call: AtomicI64,
    /// When set, the 2nd call of `is_minimized` asserts that this file exists (validation done).
    expect_on_call_2: Mutex<Option<std::path::PathBuf>>,
}

impl FakeWindow {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            visible: AtomicBool::new(true),
            minimized: AtomicBool::new(false),
            focused: AtomicBool::new(true),
            minimized_calls: AtomicI64::new(0),
            minimize_from_call: AtomicI64::new(-1),
            expect_on_call_2: Mutex::new(None),
        })
    }
}

impl WindowState for FakeWindow {
    fn is_visible(&self) -> bool {
        self.visible.load(Ordering::SeqCst)
    }

    fn is_minimized(&self) -> bool {
        let call = self.minimized_calls.fetch_add(1, Ordering::SeqCst) + 1;
        if call == 2 {
            if let Some(path) = self.expect_on_call_2.lock().expect("lock").as_ref() {
                assert!(path.is_file(), "the validation must precede the check");
            }
        }
        let from = self.minimize_from_call.load(Ordering::SeqCst);
        self.minimized.load(Ordering::SeqCst) || (from >= 0 && call >= from)
    }

    fn is_focused(&self) -> bool {
        self.focused.load(Ordering::SeqCst)
    }
}

struct Fixture {
    _dir: TempDir,
    root: DataRoot,
    clock: Arc<FixedClock>,
    state: Arc<BackupState>,
    gate: ConsentGate,
    window: Arc<FakeWindow>,
    prompt: Arc<FakePrompt>,
    archive_id: String,
}

const ARCHIVE_AT: &str = "2026-12-28T15:15:00.000Z";

impl Fixture {
    /// A live database and one real daily archive of it.
    fn new(answer: bool) -> Self {
        let dir = TempDir::new().expect("tmp");
        let root = DataRoot::new(dir.path().join("root"));
        fs::create_dir_all(root.path()).expect("root");
        make_database(&root.db(), 3, true);
        let clock = Arc::new(FixedClock::new(parse_instant(ARCHIVE_AT).expect("instant")));
        let info =
            run(create_backup(&root, clock.as_ref(), BackupKind::Daily, &[])).expect("archive");
        clock.advance(SignedDuration::from_secs(3600));
        let state = Arc::new(BackupState::new(root.clone(), clock.clone(), None));
        Self {
            _dir: dir,
            root,
            clock,
            state,
            gate: ConsentGate::default(),
            window: FakeWindow::new(),
            prompt: FakePrompt::new(answer),
            archive_id: info.id,
        }
    }

    fn internal(&self) -> RestoreSource {
        RestoreSource::Internal {
            id: self.archive_id.clone(),
        }
    }

    /// Copies the archive as `picked.zip` and returns its token.
    fn pick(&self) -> String {
        let archive = self.root.backups().join(&self.archive_id);
        run(import_external(&self.root, &archive))
            .expect("pick")
            .token
    }

    fn restore(&self, source: RestoreSource, zone: &str) -> Result<(), BackupError> {
        let env = RestoreEnv {
            state: &self.state,
            gate: &self.gate,
            window: self.window.clone(),
            prompt: self.prompt.clone(),
        };
        run(restore_with_consent(&env, source, zone))
    }

    fn pre_restore_count(&self) -> usize {
        list_backups(&self.root)
            .iter()
            .filter(|b| b.kind == BackupKind::PreRestore)
            .count()
    }

    fn backup_ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = list_backups(&self.root).into_iter().map(|b| b.id).collect();
        ids.sort();
        ids
    }

    fn assert_untouched(&self) {
        assert!(!self.root.restore_staging().exists(), "staging left");
        assert!(!self.root.restore_pending().exists(), "pending left");
        assert!(self.state.try_acquire().is_ok(), "lock still held");
    }
}

fn manifest(kind: BackupKind, created_at: &str, images: Option<u32>) -> Manifest {
    let mut files = vec![ManifestFile {
        path: "homebase.db".into(),
        size: 1,
        sha256: "0".repeat(64),
    }];
    for n in 0..images.unwrap_or(0) {
        files.push(ManifestFile {
            path: format!("images/{n}.png"),
            size: 1,
            sha256: "0".repeat(64),
        });
    }
    Manifest {
        format: MANIFEST_FORMAT.into(),
        format_version: MANIFEST_VERSION,
        created_at: created_at.into(),
        kind,
        app_version: "0.0.0".into(),
        schema_version: 3,
        includes_images: images.is_some(),
        files,
    }
}

fn paris() -> jiff::tz::TimeZone {
    parse_time_zone("Europe/Paris").expect("zone")
}

// ---------------------------------------------------------------------------------------------
// Texts
// ---------------------------------------------------------------------------------------------

#[test]
fn the_internal_text_is_exact() {
    let m = manifest(BackupKind::Daily, ARCHIVE_AT, None);
    let (title, body) = restore_consent_text(&m, RestoreOrigin::Internal, &paris(), "Europe/Paris");
    assert_eq!(title, "Homebase : restauration d'une sauvegarde");
    let expected = "Autoriser Homebase à remplacer vos données actuelles par cette sauvegarde ?\n\nType : Quotidienne\nDate : 28/12/2026 à 16:15 (Europe/Paris)\nSource : dossier des sauvegardes de Homebase\nCréée par : Homebase 0.0.0\nContenu : base seulement (les images actuelles sont conservées)\n\nTout ce qui a été modifié depuis cette sauvegarde sera perdu. Les programmes autorisés au lancement et les accès réseau redeviendront ceux de la sauvegarde, y compris ceux que vous avez retirés depuis. Une sauvegarde de sécurité est faite avant, puis Homebase redémarre.\n\nNe confirmez que si vous venez de demander cette restauration.";
    assert_eq!(body, expected);
}

#[test]
fn every_kind_has_its_label() {
    let labels: Vec<&str> = BackupKind::ALL.iter().map(|k| kind_label(*k)).collect();
    assert_eq!(
        labels,
        [
            "Manuelle",
            "Quotidienne",
            "Avant mise à jour",
            "Avant restauration",
            "Avant import",
            "Avant une suppression définitive"
        ]
    );
}

#[test]
fn kind_labels_match_fr_json() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../web/src/app/core/i18n/fr.json");
    let json: serde_json::Value =
        serde_json::from_str(&fs::read_to_string(path).expect("fr.json")).expect("json");
    for kind in BackupKind::ALL {
        assert_eq!(
            json["backup"]["kind"][kind.as_str()].as_str(),
            Some(kind_label(kind)),
            "{kind:?}"
        );
    }
}

#[test]
fn the_content_line_covers_every_case() {
    let line = |images| {
        let m = manifest(BackupKind::Manual, ARCHIVE_AT, images);
        let (_, body) = restore_consent_text(&m, RestoreOrigin::Internal, &paris(), "Europe/Paris");
        body.lines()
            .find_map(|l| l.strip_prefix("Contenu : "))
            .expect("line")
            .to_owned()
    };
    assert_eq!(
        line(None),
        "base seulement (les images actuelles sont conservées)"
    );
    assert_eq!(
        line(Some(0)),
        "base, sans image (les images actuelles seront retirées)"
    );
    assert_eq!(
        line(Some(1)),
        "base et 1 image (elle remplace les images actuelles)"
    );
    assert_eq!(
        line(Some(12)),
        "base et 12 images (elles remplacent les images actuelles)"
    );
}

#[test]
fn the_date_line_shows_the_zone() {
    let date = |at: &str, name: &str| {
        let m = manifest(BackupKind::Manual, at, None);
        let zone = parse_time_zone(name).expect("zone");
        let (_, body) = restore_consent_text(&m, RestoreOrigin::Internal, &zone, name);
        body.lines()
            .find_map(|l| l.strip_prefix("Date : "))
            .expect("line")
            .to_owned()
    };
    assert_eq!(
        date("2026-12-29T15:15:00.000Z", "Europe/Paris"),
        "29/12/2026 à 16:15 (Europe/Paris)"
    );
    assert_eq!(
        date("2026-07-01T10:00:00.000Z", "Europe/Paris"),
        "01/07/2026 à 12:00 (Europe/Paris)"
    );
    assert_eq!(
        date("2026-12-29T15:15:00.000Z", "UTC"),
        "29/12/2026 à 15:15 (UTC)"
    );
    assert_eq!(
        date("2026-12-29T15:15:00.000Z", "America/New_York"),
        "29/12/2026 à 10:15 (America/New_York)"
    );
}

#[test]
fn the_external_text_names_no_path() {
    let m = manifest(BackupKind::Manual, ARCHIVE_AT, Some(2));
    let (title, body) = restore_consent_text(&m, RestoreOrigin::External, &paris(), "Europe/Paris");
    assert!(body.contains("Source : fichier choisi sur ce PC"));
    assert!(!body.contains('\\') && !body.contains(":\\"));
    assert!(wide(&body).is_some() && wide(&title).is_some());
}

#[test]
fn restore_source_rejects_unknown_fields() {
    assert!(matches!(
        serde_json::from_str::<RestoreSource>(r#"{"kind":"internal","id":"x"}"#),
        Ok(RestoreSource::Internal { .. })
    ));
    assert!(matches!(
        serde_json::from_str::<RestoreSource>(r#"{"kind":"external","token":"abc"}"#),
        Ok(RestoreSource::External { .. })
    ));
    for bad in [
        r#"{"kind":"internal","id":"x","path":"C:\x.zip"}"#,
        r#"{"kind":"external","path":"C:\x.zip"}"#,
        r#"{"kind":"external"}"#,
    ] {
        assert!(serde_json::from_str::<RestoreSource>(bad).is_err(), "{bad}");
    }
}

// ---------------------------------------------------------------------------------------------
// Flow
// ---------------------------------------------------------------------------------------------

#[test]
fn an_invalid_zone_is_refused_before_anything() {
    let f = Fixture::new(true);
    for zone in ["", "Mars/Olympus", "+02:00"] {
        assert_eq!(
            f.restore(f.internal(), zone),
            Err(BackupError::InvalidTimeZone),
            "{zone:?}"
        );
    }
    assert_eq!(f.prompt.count(), 0);
    f.assert_untouched();
}

#[test]
fn a_bad_source_never_reaches_the_prompt() {
    let f = Fixture::new(true);
    assert_eq!(
        f.restore(RestoreSource::Internal { id: "nope".into() }, "UTC"),
        Err(BackupError::InvalidId)
    );
    assert_eq!(
        f.restore(
            RestoreSource::Internal {
                id: BackupName::new(f.clock.now(), BackupKind::Manual).file_name()
            },
            "UTC"
        ),
        Err(BackupError::NotFound)
    );
    assert_eq!(
        f.restore(RestoreSource::External { token: "t".into() }, "UTC"),
        Err(BackupError::NotFound)
    );
    f.pick();
    assert_eq!(
        f.restore(
            RestoreSource::External {
                token: "bad".into()
            },
            "UTC"
        ),
        Err(BackupError::Io {
            code: "token_mismatch".into()
        })
    );
    assert_eq!(f.prompt.count(), 0);
    assert!(!f.root.restore_staging().exists());
}

#[test]
fn a_held_backup_lock_or_pending_restart_refuses() {
    let f = Fixture::new(true);
    {
        let _held = f.state.try_acquire().expect("lock");
        assert_eq!(f.restore(f.internal(), "UTC"), Err(BackupError::Busy));
    }
    f.state.mark_restart_pending();
    assert_eq!(
        f.restore(f.internal(), "UTC"),
        Err(BackupError::RestartPending)
    );
    assert_eq!(f.prompt.count(), 0);
    assert!(!f.root.restore_staging().exists());
}

#[test]
fn a_window_that_is_not_active_is_refused_without_a_pause() {
    for set in [
        |w: &FakeWindow| w.focused.store(false, Ordering::SeqCst),
        |w: &FakeWindow| w.minimized.store(true, Ordering::SeqCst),
        |w: &FakeWindow| w.visible.store(false, Ordering::SeqCst),
    ] {
        let f = Fixture::new(false);
        set(&f.window);
        assert_eq!(
            f.restore(f.internal(), "UTC"),
            Err(BackupError::WindowHidden)
        );
        assert_eq!(f.prompt.count(), 0);
        assert!(!f.root.restore_staging().exists());
        // No pause was recorded: with an active window the prompt is reached.
        f.window.visible.store(true, Ordering::SeqCst);
        f.window.minimized.store(false, Ordering::SeqCst);
        f.window.focused.store(true, Ordering::SeqCst);
        assert_eq!(f.restore(f.internal(), "UTC"), Err(BackupError::Declined));
        assert_eq!(f.prompt.count(), 1);
    }
}

#[test]
fn a_dialog_already_open_refuses_before_any_validation() {
    let f = Fixture::new(true);
    let held = f
        .gate
        .begin(f.clock.as_ref(), f.window.as_ref())
        .expect("session");
    assert_eq!(
        f.restore(f.internal(), "UTC"),
        Err(BackupError::DialogBusy {
            retry_after_ms: 1_000
        })
    );
    assert!(!f.root.restore_staging().exists());
    assert_eq!(f.prompt.count(), 0);
    drop(held);
}

#[test]
fn an_invalid_archive_shows_no_dialog() {
    let f = Fixture::new(true);
    let path = f.root.backups().join(&f.archive_id);
    let mut bytes = fs::read(&path).expect("read");
    for byte in bytes.iter_mut().skip(40).take(64) {
        *byte ^= 0xFF;
    }
    fs::write(&path, bytes).expect("write");
    let err = f.restore(f.internal(), "UTC").expect_err("invalid");
    assert!(matches!(err, BackupError::InvalidArchive { .. }), "{err:?}");
    assert_eq!(f.prompt.count(), 0);
    assert!(!f.root.restore_staging().exists());
    assert_eq!(f.pre_restore_count(), 0);
}

#[test]
fn the_dialog_comes_after_the_validation_and_before_anything_irreversible() {
    let f = Fixture::new(false);
    let (root, state) = (f.root.clone(), f.state.clone());
    *f.prompt.probe.lock().expect("probe") = Some(Box::new(move || {
        assert!(root.restore_staging().join("homebase.db").is_file());
        let pre_restore = list_backups(&root)
            .iter()
            .filter(|b| b.kind == BackupKind::PreRestore)
            .count();
        assert_eq!(pre_restore, 0);
        assert!(!root.restore_pending().exists());
        assert_eq!(state.try_acquire().err(), Some(BackupError::Busy));
    }));
    assert_eq!(f.restore(f.internal(), "UTC"), Err(BackupError::Declined));
    assert_eq!(f.prompt.count(), 1);
}

#[test]
fn a_refusal_changes_nothing() {
    for external in [false, true] {
        let f = Fixture::new(false);
        let before = f.backup_ids();
        let source = if external {
            RestoreSource::External { token: f.pick() }
        } else {
            f.internal()
        };
        assert_eq!(
            f.restore(source, "Europe/Paris"),
            Err(BackupError::Declined)
        );
        {
            let calls = f.prompt.calls.lock().expect("calls");
            assert_eq!(calls.len(), 1);
            assert_eq!(calls[0].0, RESTORE_DIALOG_TITLE);
            assert!(calls[0].1.contains("Type : Quotidienne"));
            assert!(calls[0].1.contains("(Europe/Paris)"));
        }
        f.assert_untouched();
        assert_eq!(f.backup_ids(), before);
        assert!(f.root.backups().join(&f.archive_id).is_file());
        assert_eq!(f.root.incoming_picked().is_file(), external);
    }
}

#[test]
fn a_refusal_starts_the_shared_pause() {
    let f = Fixture::new(false);
    assert_eq!(f.restore(f.internal(), "UTC"), Err(BackupError::Declined));
    match f.restore(f.internal(), "UTC") {
        Err(BackupError::DialogBusy { retry_after_ms }) => {
            assert!(
                retry_after_ms > 0 && retry_after_ms <= 10_000,
                "{retry_after_ms}"
            );
        }
        other => panic!("expected dialog_busy, got {other:?}"),
    }
    assert_eq!(f.prompt.count(), 1);
    f.clock.advance(SignedDuration::from_secs(10));
    assert_eq!(f.restore(f.internal(), "UTC"), Err(BackupError::Declined));
    assert_eq!(f.prompt.count(), 2);
}

#[test]
fn a_panic_in_the_prompt_is_a_refusal() {
    let f = Fixture::new(true);
    f.prompt.panics.store(true, Ordering::SeqCst);
    assert_eq!(f.restore(f.internal(), "UTC"), Err(BackupError::Declined));
    f.assert_untouched();
    assert_eq!(f.pre_restore_count(), 0);
    assert!(matches!(
        f.restore(f.internal(), "UTC"),
        Err(BackupError::DialogBusy { .. })
    ));
}

#[test]
fn a_window_minimised_during_the_validation_is_refused() {
    let f = Fixture::new(true);
    // 1st call: `ConsentGate::begin`; 2nd: the check made after the validation.
    f.window.minimize_from_call.store(2, Ordering::SeqCst);
    *f.window.expect_on_call_2.lock().expect("lock") =
        Some(f.root.restore_staging().join("homebase.db"));
    assert_eq!(
        f.restore(f.internal(), "UTC"),
        Err(BackupError::WindowHidden)
    );
    assert_eq!(f.prompt.count(), 0);
    assert!(!f.root.restore_staging().exists());
    assert_eq!(f.pre_restore_count(), 0);
    // No pause.
    f.window.minimize_from_call.store(-1, Ordering::SeqCst);
    assert_eq!(f.restore(f.internal(), "UTC").err(), None);
}

#[test]
fn an_accepted_internal_restore_is_staged() {
    let f = Fixture::new(true);
    assert_eq!(f.restore(f.internal(), "Europe/Paris"), Ok(()));
    assert_eq!(f.prompt.count(), 1);
    assert!(verify_pending(&f.root).is_ok());
    assert!(!f.root.restore_staging().exists());
    assert_eq!(f.pre_restore_count(), 1);
    assert!(f.root.backups().join(&f.archive_id).is_file());
    assert_eq!(
        f.state.try_acquire().err(),
        Some(BackupError::RestartPending)
    );
}

#[test]
fn an_accepted_external_restore_is_staged_and_picked_zip_removed() {
    let f = Fixture::new(true);
    let token = f.pick();
    assert_eq!(f.restore(RestoreSource::External { token }, "UTC"), Ok(()));
    assert!(verify_pending(&f.root).is_ok());
    assert_eq!(f.pre_restore_count(), 1);
    assert!(!f.root.incoming_picked().exists());
    assert_eq!(
        f.state.try_acquire().err(),
        Some(BackupError::RestartPending)
    );
}

#[test]
fn a_zone_without_iana_name_falls_back_to_the_received_string() {
    let m = manifest(BackupKind::Manual, "2026-12-29T15:15:00.000Z", None);
    let fixed = jiff::tz::TimeZone::fixed(jiff::tz::offset(2));
    assert_eq!(fixed.iana_name(), None);
    let (_, body) = restore_consent_text(&m, RestoreOrigin::Internal, &fixed, "Etc/GMT-2");
    assert!(body.contains("(Etc/GMT-2)"));
    assert!(!body.contains("()"));
}
