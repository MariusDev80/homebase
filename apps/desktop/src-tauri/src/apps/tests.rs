//! Tests of the app launcher commands (CA-AL-5, CA-AL-8, CA-AL-16 and the state checks of
//! §16): a real temporary database built with the real migrations, and stand-ins for the picker,
//! the dialog, the window, the inspector, the icon extractor and the spawner. No native dialog,
//! no process is created.

use super::icon::IconExtractor;
use super::inspect::{FileFacts, FileInspector, InspectError};
use super::launch::Spawner;
use super::path_policy::Unsupported;
use super::picker::AppPicker;
use super::store::{self, InsertOutcome, NewApp};
use super::token::{InstallKey, KeyIo};
use super::*;
use crate::backup::test_support::run;
use crate::data::tests::support::{uid, Fixture};
use crate::net::targets::consent::DECLINE_COOLDOWN_MS;
use jiff::SignedDuration;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};

const ZONE: &str = "Europe/Paris";
const SIZE: u64 = 1234;
const TIME: u64 = 133_000_000_000_000_000;

fn png_of(len: usize, filler: u8) -> Vec<u8> {
    let mut bytes = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    bytes.resize(len, filler);
    bytes
}

fn path_of(n: u32) -> String {
    format!(r"C:\Apps\app{n}.exe")
}

fn facts_of(path: &str) -> FileFacts {
    FileFacts {
        path: path.to_owned(),
        size: SIZE,
        write_time: TIME,
        from_internet: false,
    }
}

// ---- Stand-ins ----

#[derive(Default)]
struct StubPrompt {
    allow: AtomicBool,
    calls: AtomicUsize,
    last: Mutex<Option<(String, String)>>,
    hook: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
}

impl ConsentPrompt for StubPrompt {
    fn ask(&self, title: &str, body: &str) -> bool {
        self.calls.fetch_add(1, Ordering::SeqCst);
        *self.last.lock().unwrap() = Some((title.to_owned(), body.to_owned()));
        let hook = self.hook.lock().unwrap().clone();
        if let Some(hook) = hook {
            hook();
        }
        self.allow.load(Ordering::SeqCst)
    }
}

/// visible, minimised, focused.
struct Window(AtomicBool, AtomicBool, AtomicBool);

impl WindowState for Window {
    fn is_visible(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }

    fn is_minimized(&self) -> bool {
        self.1.load(Ordering::SeqCst)
    }

    fn is_focused(&self) -> bool {
        self.2.load(Ordering::SeqCst)
    }
}

#[derive(Default)]
struct FakePicker {
    next: Mutex<Option<PathBuf>>,
    calls: AtomicUsize,
}

impl AppPicker for FakePicker {
    fn pick(&self) -> Option<PathBuf> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.next.lock().unwrap().clone()
    }
}

#[derive(Default)]
struct FakeInspector {
    answers: Mutex<HashMap<PathBuf, Result<FileFacts, InspectError>>>,
}

impl FakeInspector {
    fn set(&self, path: &str, answer: Result<FileFacts, InspectError>) {
        self.answers
            .lock()
            .unwrap()
            .insert(PathBuf::from(path), answer);
    }
}

impl FileInspector for FakeInspector {
    fn inspect(&self, picked: &Path) -> Result<FileFacts, InspectError> {
        self.answers
            .lock()
            .unwrap()
            .get(picked)
            .cloned()
            .unwrap_or(Err(InspectError::Missing))
    }
}

#[derive(Clone)]
enum Mode {
    Png(Vec<u8>),
    Nothing,
    Panic,
    /// Waits for the test to release it, then gives the PNG.
    Block(Vec<u8>),
}

struct FakeExtractor {
    mode: Mutex<Mode>,
    calls: AtomicUsize,
    release: Mutex<Option<Receiver<()>>>,
    /// Signalled when the extraction thread has really started.
    entered: Mutex<Option<Sender<()>>>,
    paths: Mutex<Vec<PathBuf>>,
}

impl FakeExtractor {
    fn new(mode: Mode) -> Self {
        Self {
            mode: Mutex::new(mode),
            calls: AtomicUsize::new(0),
            release: Mutex::new(None),
            entered: Mutex::new(None),
            paths: Mutex::new(Vec::new()),
        }
    }

    fn set(&self, mode: Mode) {
        *self.mode.lock().unwrap() = mode;
    }

    fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }
}

impl IconExtractor for FakeExtractor {
    fn extract(&self, exe: &Path) -> Option<Vec<u8>> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.paths.lock().unwrap().push(exe.to_path_buf());
        if let Some(entered) = self.entered.lock().unwrap().as_ref() {
            let _ = entered.send(());
        }
        let mode = self.mode.lock().unwrap().clone();
        match mode {
            Mode::Png(png) => Some(png),
            Mode::Nothing => None,
            Mode::Panic => panic!("the extractor panics on purpose"),
            Mode::Block(png) => {
                let release = self.release.lock().unwrap().take();
                if let Some(release) = release {
                    let _ = release.recv();
                }
                Some(png)
            }
        }
    }
}

#[derive(Default)]
struct FakeSpawner {
    calls: Mutex<Vec<(PathBuf, PathBuf)>>,
    /// Raw OS error of the failure.
    fail_with: Mutex<Option<i32>>,
}

impl Spawner for FakeSpawner {
    fn spawn(&self, exe: &Path, cwd: &Path) -> io::Result<()> {
        self.calls
            .lock()
            .unwrap()
            .push((exe.to_path_buf(), cwd.to_path_buf()));
        match *self.fail_with.lock().unwrap() {
            Some(code) => Err(io::Error::from_raw_os_error(code)),
            None => Ok(()),
        }
    }
}

/// A key file that cannot be read (antivirus, sharing violation).
struct DeniedIo;

impl KeyIo for DeniedIo {
    fn read(&self, _: &Path) -> io::Result<Vec<u8>> {
        Err(io::Error::from(io::ErrorKind::PermissionDenied))
    }

    fn create_new(&self, _: &Path, _: &[u8]) -> io::Result<()> {
        Err(io::Error::from(io::ErrorKind::PermissionDenied))
    }

    fn overwrite(&self, _: &Path, _: &[u8]) -> io::Result<()> {
        Err(io::Error::from(io::ErrorKind::PermissionDenied))
    }
}

struct Rig {
    fx: Fixture,
    writable: Arc<AtomicBool>,
    writable_fn: Box<dyn Fn() -> bool + Send + Sync>,
    gate: ConsentGate,
    prompt: Arc<StubPrompt>,
    window: Arc<Window>,
    picker: Arc<FakePicker>,
    inspector: Arc<FakeInspector>,
    extractor: Arc<FakeExtractor>,
    spawner: Arc<FakeSpawner>,
    key: Arc<InstallKey>,
    state: AppLauncherState,
}

impl Rig {
    fn new(allow: bool) -> Self {
        let fx = Fixture::create();
        let key = Arc::new(InstallKey::new(fx.dir.path()));
        Self::with_key(fx, key, allow)
    }

    fn with_key(fx: Fixture, key: Arc<InstallKey>, allow: bool) -> Self {
        let prompt = Arc::new(StubPrompt::default());
        prompt.allow.store(allow, Ordering::SeqCst);
        let writable = Arc::new(AtomicBool::new(true));
        let seen = writable.clone();
        let state = AppLauncherState::for_tests(key.clone(), Duration::from_millis(50));
        Self {
            fx,
            writable,
            writable_fn: Box::new(move || seen.load(Ordering::SeqCst)),
            gate: ConsentGate::default(),
            prompt,
            window: Arc::new(Window(
                AtomicBool::new(true),
                AtomicBool::new(false),
                AtomicBool::new(true),
            )),
            picker: Arc::new(FakePicker::default()),
            inspector: Arc::new(FakeInspector::default()),
            extractor: Arc::new(FakeExtractor::new(Mode::Png(png_of(100, 7)))),
            spawner: Arc::new(FakeSpawner::default()),
            key,
            state,
        }
    }

    fn env_with<'a>(&'a self, ctx: &'a DataCtx) -> Env<'a> {
        Env {
            ctx,
            gate: &self.gate,
            window: self.window.clone(),
            prompt: self.prompt.clone(),
            picker: self.picker.clone(),
            inspector: self.inspector.clone(),
            extractor: self.extractor.clone(),
            spawner: self.spawner.clone(),
            key: self.key.clone(),
            state: &self.state,
            writable: &self.writable_fn,
        }
    }

    fn env(&self) -> Env<'_> {
        self.env_with(&self.fx.ctx)
    }

    /// Picks `path` next, and makes the inspector know it.
    fn will_pick(&self, path: &str) {
        self.inspector.set(path, Ok(facts_of(path)));
        *self.picker.next.lock().unwrap() = Some(PathBuf::from(path));
    }

    fn during_dialog(&self, hook: impl Fn() + Send + Sync + 'static) {
        *self.prompt.hook.lock().unwrap() = Some(Arc::new(hook));
    }

    fn request(&self, id: &str) -> Result<AppLauncherDto, AppLauncherError> {
        run(request(&self.env(), id, ZONE))
    }

    fn reconfirm(&self, id: &str) -> Result<AppLauncherDto, AppLauncherError> {
        run(reconfirm(&self.env(), id, ZONE))
    }

    fn launch(&self, id: &str) -> Result<(), AppLauncherError> {
        run(launch(&self.env(), id))
    }

    fn list(&self) -> Vec<AppLauncherDto> {
        run(list(&self.env())).expect("list")
    }

    fn prompts(&self) -> usize {
        self.prompt.calls.load(Ordering::SeqCst)
    }

    fn pickers(&self) -> usize {
        self.picker.calls.load(Ordering::SeqCst)
    }

    fn rows(&self) -> i64 {
        run(store::count(&self.fx.ctx)).expect("count")
    }

    fn row(&self, id: &str) -> store::AppRow {
        run(store::find(&self.fx.ctx, id))
            .expect("find")
            .expect("row")
    }

    fn spawned(&self) -> usize {
        self.spawner.calls.lock().unwrap().len()
    }

    /// A sealed row, as if the user had consented to `appN.exe` with this icon.
    fn seed(&self, n: u32, icon: Option<&[u8]>) -> String {
        self.seed_sealed_with(n, icon, &self.key.get().expect("key"))
    }

    fn seed_sealed_with(&self, n: u32, icon: Option<&[u8]>, key: &[u8; 16]) -> String {
        let (id, path) = (uid(n), path_of(n));
        self.inspector.set(&path, Ok(facts_of(&path)));
        let mac = seal::consent_mac(key, &id, &path, SIZE, TIME, icon);
        let outcome = run(store::insert(
            &self.fx.ctx,
            &NewApp {
                id: &id,
                label: "App",
                path: &path,
                file_size: SIZE,
                file_write_time: TIME,
                icon_png: icon,
                consent_mac: &mac,
            },
        ))
        .expect("insert");
        assert!(matches!(outcome, InsertOutcome::Inserted(_)));
        id
    }
}

// ---- request: refusals before anything opens ----

#[test]
fn a_malformed_id_or_zone_is_refused_before_the_picker() {
    let rig = Rig::new(true);
    rig.will_pick(&path_of(1));
    assert_eq!(
        rig.request("not-an-id"),
        Err(AppLauncherError::invalid("id"))
    );
    assert_eq!(
        run(request(&rig.env(), &uid(1), "Not/AZone")),
        Err(AppLauncherError::invalid("timeZone"))
    );
    assert_eq!(
        run(request(&rig.env(), &uid(1), "")),
        Err(AppLauncherError::invalid("timeZone"))
    );
    assert_eq!(
        run(reconfirm(&rig.env(), &uid(1), "Not/AZone")),
        Err(AppLauncherError::invalid("timeZone"))
    );
    assert_eq!(rig.pickers(), 0);
    assert_eq!(rig.prompts(), 0);
}

#[test]
fn a_staged_restoration_refuses_before_anything_opens() {
    let rig = Rig::new(true);
    rig.will_pick(&path_of(1));
    let read_only = rig.fx.read_only();
    assert_eq!(
        run(request(&rig.env_with(&read_only), &uid(1), ZONE)),
        Err(AppLauncherError::Unavailable)
    );
    assert_eq!(rig.pickers(), 0);
}

#[test]
fn the_limit_is_checked_before_the_picker() {
    let rig = Rig::new(true);
    for n in 1..=30 {
        rig.seed(n, None);
    }
    rig.will_pick(&path_of(99));
    assert_eq!(rig.request(&uid(99)), Err(AppLauncherError::LimitReached));
    assert_eq!(rig.pickers(), 0);
    assert_eq!(rig.prompts(), 0);
}

#[test]
fn a_hidden_or_minimised_window_opens_no_picker() {
    let rig = Rig::new(true);
    rig.will_pick(&path_of(1));
    rig.window.0.store(false, Ordering::SeqCst);
    assert_eq!(rig.request(&uid(1)), Err(AppLauncherError::WindowHidden));
    rig.window.0.store(true, Ordering::SeqCst);
    rig.window.1.store(true, Ordering::SeqCst);
    assert_eq!(rig.request(&uid(1)), Err(AppLauncherError::WindowHidden));
    assert_eq!(rig.pickers(), 0);
}

#[test]
fn a_cancelled_picker_starts_the_pause_of_a_refusal() {
    let rig = Rig::new(true);
    assert_eq!(rig.request(&uid(1)), Err(AppLauncherError::Cancelled));
    assert_eq!(rig.pickers(), 1);
    assert_eq!(
        rig.request(&uid(1)),
        Err(AppLauncherError::DialogBusy {
            retry_after_ms: DECLINE_COOLDOWN_MS as u64
        })
    );
    assert_eq!(rig.pickers(), 1, "no second picker during the pause");
    rig.fx.clock.advance(SignedDuration::from_secs(11));
    assert_eq!(rig.request(&uid(1)), Err(AppLauncherError::Cancelled));
    assert_eq!(rig.pickers(), 2);
    assert_eq!(rig.extractor.calls(), 0);
}

#[test]
fn a_refused_file_opens_no_consent_dialog_and_no_pause() {
    let rig = Rig::new(true);
    let path = path_of(1);
    *rig.picker.next.lock().unwrap() = Some(PathBuf::from(&path));
    rig.inspector
        .set(&path, Err(InspectError::Unsupported(Unsupported::Network)));
    assert_eq!(
        rig.request(&uid(1)),
        Err(AppLauncherError::UnsupportedFile {
            reason: Unsupported::Network
        })
    );
    rig.inspector.set(&path, Err(InspectError::Missing));
    assert_eq!(rig.request(&uid(1)), Err(AppLauncherError::Missing));
    assert_eq!(rig.pickers(), 2, "no pause after a refused file");
    assert_eq!(rig.prompts(), 0);
    assert_eq!(rig.extractor.calls(), 0);
    assert_eq!(rig.rows(), 0);
}

#[test]
fn a_program_already_in_the_list_opens_no_dialog() {
    let rig = Rig::new(true);
    let existing = rig.seed(1, None);
    *rig.picker.next.lock().unwrap() = Some(PathBuf::from(path_of(1)));
    assert_eq!(
        rig.request(&uid(2)),
        Err(AppLauncherError::AlreadyExists { id: existing })
    );
    assert_eq!(rig.prompts(), 0);
    assert_eq!(rig.extractor.calls(), 0);
    assert_eq!(rig.rows(), 1);
}

#[test]
fn a_refusal_writes_nothing_reads_no_icon_and_starts_the_pause() {
    let rig = Rig::new(false);
    rig.will_pick(&path_of(1));
    assert_eq!(rig.request(&uid(1)), Err(AppLauncherError::Declined));
    assert_eq!(rig.prompts(), 1);
    assert_eq!(rig.rows(), 0);
    assert_eq!(rig.extractor.calls(), 0);
    assert!(matches!(
        rig.request(&uid(1)),
        Err(AppLauncherError::DialogBusy { .. })
    ));
}

#[test]
fn a_file_that_changes_during_the_dialog_is_refused_as_changed() {
    let rig = Rig::new(true);
    let path = path_of(1);
    rig.will_pick(&path);
    let inspector = rig.inspector.clone();
    let other = FileFacts {
        size: SIZE + 1,
        ..facts_of(&path)
    };
    rig.during_dialog(move || inspector.set(&path_of(1), Ok(other.clone())));
    assert_eq!(rig.request(&uid(1)), Err(AppLauncherError::Changed));
    assert_eq!(rig.rows(), 0);
    assert_eq!(rig.extractor.calls(), 0);
}

// ---- request: consent accepted ----

#[test]
fn an_accepted_consent_stores_a_sealed_row_with_the_icon() {
    let rig = Rig::new(true);
    // The picker returns a path that is not the canonical one.
    let canonical = path_of(1);
    rig.inspector.set(&canonical, Ok(facts_of(&canonical)));
    rig.inspector
        .set(r"c:\apps\APP1.exe", Ok(facts_of(&canonical)));
    *rig.picker.next.lock().unwrap() = Some(PathBuf::from(r"c:\apps\APP1.exe"));
    let png = png_of(100, 7);
    let dto = rig.request(&uid(1)).expect("added");
    assert_eq!(dto.id, uid(1));
    assert_eq!(dto.path, canonical);
    assert_eq!(dto.file_name, "app1.exe");
    assert_eq!(dto.label, "app1");
    assert_eq!(dto.status, AppStatus::Ready);
    assert_eq!(
        dto.icon_png.as_deref(),
        Some(STANDARD.encode(&png).as_str())
    );
    let row = rig.row(&uid(1));
    assert_eq!(row.path, canonical);
    assert_eq!(row.icon_png.as_deref(), Some(png.as_slice()));
    let key = rig.key.get().expect("key");
    assert!(seal::verify_mac(
        &key,
        &row.id,
        &row.path,
        row.file_size,
        row.file_write_time,
        row.icon_png.as_deref(),
        &row.consent_mac
    ));
    assert_eq!(
        rig.extractor.paths.lock().unwrap()[0],
        PathBuf::from(&canonical)
    );
    let (_, body) = rig.prompt.last.lock().unwrap().clone().expect("dialog");
    assert!(body.contains(&canonical));
    assert!(body.contains("sans argument"));
    assert_eq!(rig.list()[0].status, AppStatus::Ready);
}

#[test]
fn an_extractor_that_finds_nothing_leaves_a_null_icon() {
    let rig = Rig::new(true);
    rig.extractor.set(Mode::Nothing);
    rig.will_pick(&path_of(1));
    let dto = rig.request(&uid(1)).expect("added");
    assert_eq!(dto.icon_png, None);
    let row = rig.row(&uid(1));
    assert_eq!(row.icon_png, None);
    let key = rig.key.get().expect("key");
    assert!(seal::verify_mac(
        &key,
        &row.id,
        &row.path,
        row.file_size,
        row.file_write_time,
        None,
        &row.consent_mac
    ));
}

#[test]
fn an_extractor_that_panics_leaves_a_null_icon_and_the_command_succeeds() {
    let rig = Rig::new(true);
    rig.extractor.set(Mode::Panic);
    rig.will_pick(&path_of(1));
    let dto = rig.request(&uid(1)).expect("added");
    assert_eq!(dto.icon_png, None);
    assert_eq!(rig.row(&uid(1)).icon_png, None);
    assert_eq!(rig.extractor.calls(), 1);
}

#[test]
fn an_icon_that_is_not_a_storable_png_is_dropped() {
    let rig = Rig::new(true);
    rig.extractor
        .set(Mode::Png(b"<svg onload=alert(1)>".to_vec()));
    rig.will_pick(&path_of(1));
    assert_eq!(rig.request(&uid(1)).expect("added").icon_png, None);
    rig.extractor.set(Mode::Png(png_of(16_385, 1)));
    rig.will_pick(&path_of(2));
    assert_eq!(rig.request(&uid(2)).expect("added").icon_png, None);
    rig.extractor.set(Mode::Png(png_of(16_384, 1)));
    rig.will_pick(&path_of(3));
    assert!(rig.request(&uid(3)).expect("added").icon_png.is_some());
}

/// Waits for the blocked thread to end (its permit goes back to the slot).
fn wait_for_the_slot(rig: &Rig) {
    for _ in 0..500 {
        if rig.state.icon_slot.available_permits() == 1 {
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    panic!("the extraction slot was never given back");
}

#[test]
fn a_blocked_extractor_times_out_and_keeps_the_single_slot_until_it_ends() {
    let rig = Rig::new(true);
    let (release, wait): (Sender<()>, Receiver<()>) = channel();
    *rig.extractor.release.lock().unwrap() = Some(wait);
    let (entered, started_rx): (Sender<()>, Receiver<()>) = channel();
    *rig.extractor.entered.lock().unwrap() = Some(entered);
    rig.extractor.set(Mode::Block(png_of(100, 7)));
    rig.will_pick(&path_of(1));
    let started = std::time::Instant::now();
    let dto = rig.request(&uid(1)).expect("added");
    assert_eq!(dto.icon_png, None, "the deadline gives the placeholder");
    assert!(started.elapsed() < Duration::from_secs(5));
    started_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("the extraction thread started");
    assert_eq!(rig.extractor.calls(), 1);

    // The first thread still runs: the second addition does not call the extractor.
    rig.will_pick(&path_of(2));
    let dto = rig.request(&uid(2)).expect("added");
    assert_eq!(dto.icon_png, None);
    assert_eq!(rig.extractor.calls(), 1, "no second extraction in parallel");

    // Releasing the thread frees the slot: a third addition calls the extractor again.
    drop(release);
    wait_for_the_slot(&rig);
    rig.extractor.set(Mode::Png(png_of(100, 9)));
    rig.will_pick(&path_of(3));
    let dto = rig.request(&uid(3)).expect("added");
    assert!(dto.icon_png.is_some());
    assert_eq!(rig.extractor.calls(), 2);
}

#[test]
fn a_restoration_armed_during_the_dialog_writes_nothing() {
    let rig = Rig::new(true);
    rig.will_pick(&path_of(1));
    let writable = rig.writable.clone();
    rig.during_dialog(move || writable.store(false, Ordering::SeqCst));
    // The context was built before the dialog and still says « writable » (§16.2).
    assert!(rig.fx.ctx.ensure_writable().is_ok());
    assert_eq!(rig.request(&uid(1)), Err(AppLauncherError::Unavailable));
    assert_eq!(rig.rows(), 0);
}

#[test]
fn an_unreadable_key_file_is_a_storage_error_before_any_dialog() {
    let rig = Rig::with_key(
        Fixture::create(),
        Arc::new(InstallKey::with_io(Path::new("."), Box::new(DeniedIo))),
        true,
    );
    rig.will_pick(&path_of(1));
    assert_eq!(rig.request(&uid(1)), Err(AppLauncherError::Storage));
    assert_eq!(rig.prompts(), 0);
    assert_eq!(rig.rows(), 0);
}

// ---- reconfirm ----

#[test]
fn a_ready_row_is_returned_without_dialog_nor_extraction() {
    let rig = Rig::new(true);
    let id = rig.seed(1, None);
    let dto = rig.reconfirm(&id).expect("ready");
    assert_eq!(dto.status, AppStatus::Ready);
    assert_eq!(rig.prompts(), 0);
    assert_eq!(rig.extractor.calls(), 0);
    assert_eq!(rig.reconfirm(&uid(9)), Err(AppLauncherError::NotFound));
}

#[test]
fn a_changed_row_is_reconfirmed_with_a_new_icon_and_a_new_seal() {
    let rig = Rig::new(true);
    let old = png_of(100, 1);
    let id = rig.seed(1, Some(&old));
    let path = path_of(1);
    let next = FileFacts {
        size: SIZE + 10,
        write_time: TIME + 10,
        ..facts_of(&path)
    };
    rig.inspector.set(&path, Ok(next.clone()));
    assert_eq!(rig.list()[0].status, AppStatus::Changed);
    let new = png_of(120, 2);
    rig.extractor.set(Mode::Png(new.clone()));
    let dto = rig.reconfirm(&id).expect("reconfirmed");
    assert_eq!(dto.status, AppStatus::Ready);
    assert_eq!(
        dto.icon_png.as_deref(),
        Some(STANDARD.encode(&new).as_str())
    );
    let row = rig.row(&id);
    assert_eq!(row.file_size, next.size);
    assert_eq!(row.file_write_time, next.write_time);
    assert_eq!(row.icon_png.as_deref(), Some(new.as_slice()));
    assert_eq!(rig.list()[0].status, AppStatus::Ready);
    let (_, body) = rig.prompt.last.lock().unwrap().clone().expect("dialog");
    assert!(body.contains("a changé"));
}

#[test]
fn a_reconfirmation_whose_extraction_fails_clears_the_old_icon() {
    let rig = Rig::new(true);
    let id = rig.seed(1, Some(&png_of(100, 1)));
    let path = path_of(1);
    rig.inspector.set(
        &path,
        Ok(FileFacts {
            size: SIZE + 1,
            ..facts_of(&path)
        }),
    );
    rig.extractor.set(Mode::Nothing);
    let dto = rig.reconfirm(&id).expect("reconfirmed");
    assert_eq!(dto.icon_png, None);
    assert_eq!(rig.row(&id).icon_png, None);
    assert_eq!(rig.list()[0].status, AppStatus::Ready);
}

#[test]
fn a_row_sealed_by_another_installation_is_reconfirmed_and_resealed() {
    let rig = Rig::new(true);
    let id = rig.seed_sealed_with(1, Some(&png_of(100, 1)), &[9; 16]);
    let before = rig.list();
    assert_eq!(before[0].status, AppStatus::Unconfirmed);
    assert_eq!(
        before[0].icon_png, None,
        "a forged icon never reaches the front"
    );
    let dto = rig.reconfirm(&id).expect("reconfirmed");
    assert_eq!(dto.status, AppStatus::Ready);
    let (_, body) = rig.prompt.last.lock().unwrap().clone().expect("dialog");
    assert!(body.contains("sauvegarde restaurée"));
    assert_eq!(rig.list()[0].status, AppStatus::Ready);
    assert!(rig.list()[0].icon_png.is_some());
}

#[test]
fn a_refused_reconfirmation_changes_nothing_and_starts_the_pause() {
    let rig = Rig::new(false);
    let id = rig.seed_sealed_with(1, None, &[9; 16]);
    let before = rig.row(&id);
    assert_eq!(rig.reconfirm(&id), Err(AppLauncherError::Declined));
    assert_eq!(rig.row(&id), before);
    assert_eq!(rig.extractor.calls(), 0);
    assert!(matches!(
        rig.reconfirm(&id),
        Err(AppLauncherError::DialogBusy { .. })
    ));
}

#[test]
fn reconfirmation_refuses_a_missing_file_or_another_canonical_path() {
    let rig = Rig::new(true);
    let id = rig.seed_sealed_with(1, None, &[9; 16]);
    let path = path_of(1);
    rig.inspector.set(&path, Err(InspectError::Missing));
    assert_eq!(rig.reconfirm(&id), Err(AppLauncherError::Missing));
    rig.inspector
        .set(&path, Err(InspectError::Unsupported(Unsupported::Link)));
    assert_eq!(
        rig.reconfirm(&id),
        Err(AppLauncherError::UnsupportedFile {
            reason: Unsupported::Link
        })
    );
    rig.inspector
        .set(&path, Ok(facts_of(r"C:\Elsewhere\app1.exe")));
    assert_eq!(rig.reconfirm(&id), Err(AppLauncherError::Missing));
    assert_eq!(rig.prompts(), 0);
}

#[test]
fn a_row_deleted_during_the_reconfirmation_dialog_is_not_found() {
    let rig = Rig::new(true);
    let id = rig.seed_sealed_with(1, None, &[9; 16]);
    let (db, clock, doomed) = (rig.fx.ctx.db.clone(), rig.fx.clock.clone(), id.clone());
    rig.during_dialog(move || {
        let ctx = DataCtx {
            db: db.clone(),
            clock: clock.clone(),
            busy_timeout: crate::data::BUSY_TIMEOUT,
            writes_allowed: true,
        };
        run(store::delete(&ctx, &doomed)).expect("delete");
    });
    assert_eq!(rig.reconfirm(&id), Err(AppLauncherError::NotFound));
}

#[test]
fn a_restoration_armed_during_the_reconfirmation_dialog_writes_nothing() {
    let rig = Rig::new(true);
    let id = rig.seed_sealed_with(1, None, &[9; 16]);
    let before = rig.row(&id);
    let writable = rig.writable.clone();
    rig.during_dialog(move || writable.store(false, Ordering::SeqCst));
    assert_eq!(rig.reconfirm(&id), Err(AppLauncherError::Unavailable));
    assert_eq!(rig.row(&id), before);
}

// ---- list ----

#[test]
fn list_gives_each_status_and_hides_the_icon_of_a_row_to_confirm() {
    let rig = Rig::new(true);
    let icon = png_of(100, 3);
    let ready = rig.seed(1, Some(&icon));
    let changed = rig.seed(2, Some(&icon));
    let missing = rig.seed(3, Some(&icon));
    let invalid = rig.seed(4, Some(&icon));
    let foreign = rig.seed_sealed_with(5, Some(&icon), &[9; 16]);
    rig.inspector.set(
        &path_of(2),
        Ok(FileFacts {
            write_time: TIME + 1,
            ..facts_of(&path_of(2))
        }),
    );
    rig.inspector.set(&path_of(3), Err(InspectError::Missing));
    rig.inspector.set(
        &path_of(4),
        Err(InspectError::Unsupported(Unsupported::Link)),
    );
    let by_id: HashMap<String, AppLauncherDto> =
        rig.list().into_iter().map(|d| (d.id.clone(), d)).collect();
    let encoded = STANDARD.encode(&icon);
    for (id, status, has_icon) in [
        (&ready, AppStatus::Ready, true),
        (&changed, AppStatus::Changed, true),
        (&missing, AppStatus::Missing, true),
        (&invalid, AppStatus::Invalid, true),
        (&foreign, AppStatus::Unconfirmed, false),
    ] {
        let dto = &by_id[id];
        assert_eq!(dto.status, status, "{id}");
        assert_eq!(
            dto.icon_png.as_deref(),
            has_icon.then_some(encoded.as_str())
        );
    }
}

#[test]
fn a_row_edited_in_the_database_after_sealing_is_to_confirm() {
    let edits = [
        "icon_png = CAST(X'89504E470D0A1A0A' || zeroblob(60) AS BLOB)",
        "path = 'C:\\Apps\\other.exe'",
        "file_size = file_size + 1",
        "file_write_time = file_write_time + 1",
    ];
    for edit in edits {
        let rig = Rig::new(true);
        let id = rig.seed(1, Some(&png_of(100, 3)));
        assert_eq!(rig.list()[0].status, AppStatus::Ready, "{edit}");
        rig.fx.exec(&format!(
            "UPDATE app_launchers SET {edit} WHERE id = '{id}'"
        ));
        let dto = &rig.list()[0];
        assert_eq!(dto.status, AppStatus::Unconfirmed, "{edit}");
        assert_eq!(dto.icon_png, None, "{edit}");
        assert_eq!(
            rig.launch(&id),
            Err(AppLauncherError::Unconfirmed),
            "{edit}"
        );
        assert_eq!(rig.spawned(), 0, "{edit}");
    }
}

#[test]
fn an_unreadable_key_leaves_every_row_to_confirm() {
    let rig = Rig::with_key(
        Fixture::create(),
        Arc::new(InstallKey::with_io(Path::new("."), Box::new(DeniedIo))),
        true,
    );
    rig.seed_sealed_with(1, Some(&png_of(100, 3)), &[1; 16]);
    let listed = rig.list();
    assert_eq!(listed[0].status, AppStatus::Unconfirmed);
    assert_eq!(listed[0].icon_png, None);
}

// ---- launch ----

#[test]
fn a_ready_program_is_started_with_its_path_and_its_folder() {
    let rig = Rig::new(true);
    let id = rig.seed(1, None);
    assert_eq!(rig.launch(&id), Ok(()));
    let calls = rig.spawner.calls.lock().unwrap().clone();
    assert_eq!(
        calls,
        vec![(PathBuf::from(path_of(1)), PathBuf::from(r"C:\Apps"))]
    );
}

#[test]
fn launch_refuses_what_is_not_ready() {
    let rig = Rig::new(true);
    let missing = rig.seed(1, None);
    rig.inspector.set(&path_of(1), Err(InspectError::Missing));
    assert_eq!(rig.launch(&missing), Err(AppLauncherError::Missing));

    let invalid = rig.seed(2, None);
    rig.inspector.set(
        &path_of(2),
        Err(InspectError::Unsupported(Unsupported::Link)),
    );
    assert_eq!(
        rig.launch(&invalid),
        Err(AppLauncherError::UnsupportedFile {
            reason: Unsupported::Link
        })
    );

    let foreign = rig.seed_sealed_with(3, None, &[9; 16]);
    assert_eq!(rig.launch(&foreign), Err(AppLauncherError::Unconfirmed));

    assert_eq!(rig.spawned(), 0);

    // Size, write time, canonical path (a new rig each time: five attempts per ten seconds).
    for changed in [
        FileFacts {
            size: SIZE + 1,
            ..facts_of(&path_of(1))
        },
        FileFacts {
            write_time: TIME + 1,
            ..facts_of(&path_of(1))
        },
        facts_of(r"C:\Elsewhere\app1.exe"),
    ] {
        let rig = Rig::new(true);
        let id = rig.seed(1, None);
        rig.inspector.set(&path_of(1), Ok(changed.clone()));
        assert_eq!(
            rig.launch(&id),
            Err(AppLauncherError::Changed),
            "{changed:?}"
        );
        assert_eq!(rig.spawned(), 0);
    }
}

#[test]
fn launch_needs_a_visible_unminimised_active_window() {
    let rig = Rig::new(true);
    let id = rig.seed(1, None);
    rig.window.2.store(false, Ordering::SeqCst);
    assert_eq!(rig.launch(&id), Err(AppLauncherError::WindowHidden));
    rig.window.2.store(true, Ordering::SeqCst);
    rig.window.0.store(false, Ordering::SeqCst);
    assert_eq!(rig.launch(&id), Err(AppLauncherError::WindowHidden));
    rig.window.0.store(true, Ordering::SeqCst);
    rig.window.1.store(true, Ordering::SeqCst);
    assert_eq!(rig.launch(&id), Err(AppLauncherError::WindowHidden));
    assert_eq!(rig.spawned(), 0);
    rig.window.1.store(false, Ordering::SeqCst);
    assert_eq!(rig.launch(&id), Ok(()), "the refusals were not counted");
}

#[test]
fn launch_maps_the_errors_of_the_system() {
    for (code, expected) in [
        (2, AppLauncherError::Missing),
        (3, AppLauncherError::Missing),
        (740, AppLauncherError::ElevationRequired),
        (5, AppLauncherError::LaunchFailed),
        (193, AppLauncherError::LaunchFailed),
    ] {
        let rig = Rig::new(true);
        let id = rig.seed(1, None);
        *rig.spawner.fail_with.lock().unwrap() = Some(code);
        assert_eq!(rig.launch(&id), Err(expected), "OS error {code}");
        assert_eq!(rig.spawned(), 1);
    }
}

#[test]
fn launch_is_rate_limited_per_program_and_not_counted_for_unknown_ids() {
    let rig = Rig::new(true);
    let id = rig.seed(1, None);
    assert_eq!(
        rig.launch("not-an-id"),
        Err(AppLauncherError::invalid("id"))
    );
    for n in 100..1100 {
        assert_eq!(rig.launch(&uid(n)), Err(AppLauncherError::NotFound));
    }
    assert_eq!(rig.launch(&id), Ok(()), "unknown ids left no trace");
    match rig.launch(&id) {
        Err(AppLauncherError::Throttled { retry_after_ms }) => {
            assert!((1..=1000).contains(&retry_after_ms));
        }
        other => panic!("expected throttled, got {other:?}"),
    }
    assert_eq!(rig.spawned(), 1);
}

#[test]
fn launch_is_allowed_while_a_restoration_is_armed_and_writes_nothing() {
    let rig = Rig::new(true);
    let id = rig.seed(1, None);
    let before = rig.row(&id);
    rig.writable.store(false, Ordering::SeqCst);
    let read_only = rig.fx.read_only();
    assert_eq!(run(launch(&rig.env_with(&read_only), &id)), Ok(()));
    assert_eq!(rig.row(&id), before);
}

// ---- rename and delete ----

#[test]
fn renaming_a_ready_row_keeps_it_ready() {
    let rig = Rig::new(true);
    let id = rig.seed(1, Some(&png_of(100, 3)));
    let dto = run(rename(&rig.env(), &id, "  Mon outil  ")).expect("renamed");
    assert_eq!(dto.label, "Mon outil");
    assert_eq!(dto.status, AppStatus::Ready);
    assert!(dto.icon_png.is_some());
    assert_eq!(rig.row(&id).label, "Mon outil");
    assert_eq!(rig.list()[0].status, AppStatus::Ready);
    assert_eq!(rig.prompts(), 0);
}

#[test]
fn rename_validates_the_label_and_finds_the_row() {
    let rig = Rig::new(true);
    let id = rig.seed(1, None);
    for label in ["", "   ", &"x".repeat(81)] {
        assert_eq!(
            run(rename(&rig.env(), &id, label)),
            Err(AppLauncherError::invalid("label"))
        );
    }
    assert_eq!(
        run(rename(&rig.env(), &uid(9), "ok")),
        Err(AppLauncherError::NotFound)
    );
    let read_only = rig.fx.read_only();
    assert_eq!(
        run(rename(&rig.env_with(&read_only), &id, "ok")),
        Err(AppLauncherError::Unavailable)
    );
}

#[test]
fn delete_is_idempotent_and_needs_no_dialog() {
    let rig = Rig::new(true);
    let id = rig.seed(1, None);
    assert_eq!(run(delete(&rig.env(), &id)), Ok(()));
    assert_eq!(run(delete(&rig.env(), &id)), Ok(()));
    assert_eq!(rig.rows(), 0);
    assert_eq!(rig.prompts(), 0);
    let read_only = rig.fx.read_only();
    assert_eq!(
        run(delete(&rig.env_with(&read_only), &id)),
        Err(AppLauncherError::Unavailable)
    );
}

// ---- Serialisation ----

#[test]
fn the_dto_has_exactly_the_documented_keys_and_no_seal() {
    let rig = Rig::new(true);
    rig.seed(1, None);
    rig.seed(2, Some(&png_of(100, 3)));
    let listed = rig.list();
    let first = serde_json::to_value(&listed[0]).expect("json");
    assert_eq!(first["iconPng"], serde_json::Value::Null);
    assert_eq!(first["status"], "ready");
    assert_eq!(first["fileName"], "app1.exe");
    let mut keys: Vec<&str> = first
        .as_object()
        .expect("object")
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "consentedAt",
            "createdAt",
            "fileName",
            "iconPng",
            "id",
            "label",
            "path",
            "status",
            "updatedAt"
        ]
    );
    let second = serde_json::to_value(&listed[1]).expect("json");
    let icon = second["iconPng"].as_str().expect("icon");
    assert!(icon.starts_with("iVBORw0KGgo"), "{icon}");
    assert!(!serde_json::to_string(&listed)
        .expect("json")
        .contains("consentMac"));
    for (status, name) in [
        (AppStatus::Changed, "changed"),
        (AppStatus::Missing, "missing"),
        (AppStatus::Unconfirmed, "unconfirmed"),
        (AppStatus::Invalid, "invalid"),
    ] {
        assert_eq!(serde_json::to_value(status).expect("json"), name);
    }
}

#[test]
fn rename_refuses_control_and_bidirectional_characters() {
    let rig = Rig::new(true);
    let id = rig.seed(1, None);
    for label in [
        "a\u{0}b",
        "a\u{7}b",
        "a\u{1F}b",
        "a\u{7F}b",
        "a\u{9F}b",
        "evil\u{202E}exe.txt",
        "a\u{200F}b",
        "a\u{2066}b",
        "a\u{61C}b",
        "a\u{200B}b",
        "a\u{200C}b",
        "a\u{200D}b",
        "a\u{FEFF}b",
        "a\u{2028}b",
        "a\u{2029}b",
        "a\u{2060}b",
        "a\u{180E}b",
    ] {
        assert_eq!(
            run(rename(&rig.env(), &id, label)),
            Err(AppLauncherError::invalid("label")),
            "{label:?}"
        );
    }
    assert_eq!(rig.row(&id).label, "App");
    assert!(run(rename(&rig.env(), &id, "Éditeur 日本")).is_ok());
}

/// CA-AL-6 residual path: a row of a forged archive, whose icon is not a PNG (written with the
/// CHECKs off) and whose seal comes from another key, is « to confirm », its icon never leaves
/// Rust, it cannot be launched, and a reconfirmation replaces the icon.
fn forged_row_rig(extractor: Mode) -> (Rig, String) {
    let rig = Rig::new(true);
    let (id, path) = (uid(1), path_of(1));
    rig.inspector.set(&path, Ok(facts_of(&path)));
    let icon = b"<svg onload=alert(1)> this is not a png, whatever its length is..".to_vec();
    let mac = seal::consent_mac(&[9; 16], &id, &path, SIZE, TIME, Some(&icon));
    let hex: String = icon.iter().map(|b| format!("{b:02x}")).collect();
    rig.fx.exec_unchecked(&format!(
        "INSERT INTO app_launchers (id, label, path, file_size, file_write_time, icon_png, \
           consent_mac, consented_at, created_at, updated_at) \
         VALUES ('{id}', 'App', 'C:\\Apps\\app1.exe', {SIZE}, {TIME}, X'{hex}', '{mac}', \
           '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')"
    ));
    rig.extractor.set(extractor);
    (rig, id)
}

#[test]
fn a_forged_row_with_a_non_png_icon_is_to_confirm_and_never_launched() {
    let (rig, id) = forged_row_rig(Mode::Png(png_of(100, 4)));
    let listed = rig.list();
    assert_eq!(listed[0].status, AppStatus::Unconfirmed);
    assert_eq!(listed[0].icon_png, None);
    assert_eq!(rig.launch(&id), Err(AppLauncherError::Unconfirmed));
    assert_eq!(rig.spawned(), 0);
    let dto = rig.reconfirm(&id).expect("reconfirmed");
    assert_eq!(dto.status, AppStatus::Ready);
    assert_eq!(rig.row(&id).icon_png, Some(png_of(100, 4)));
    assert_eq!(rig.list()[0].status, AppStatus::Ready);
}

#[test]
fn reconfirming_a_forged_row_without_an_icon_clears_the_forged_one() {
    let (rig, id) = forged_row_rig(Mode::Nothing);
    rig.reconfirm(&id).expect("reconfirmed");
    assert_eq!(rig.row(&id).icon_png, None);
    assert_eq!(rig.list()[0].status, AppStatus::Ready);
}
