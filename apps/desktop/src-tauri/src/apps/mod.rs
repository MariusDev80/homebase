//! Launcher for local programs (spec app-launchers). The front never sends a path, an argument
//! or a directory: it asks to add a program and Rust opens the native picker and the native
//! consent dialog itself, then launches a consented program by its identifier. Every row is
//! sealed (HMAC under a per-installation key), a row whose seal does not verify is « to confirm ».

pub mod consent_text;
pub mod error;
pub mod icon;
pub mod inspect;
pub mod launch;
pub mod path_policy;
pub mod picker;
pub mod seal;
pub mod store;
pub mod throttle;
pub mod token;

use self::error::AppLauncherError;
use self::icon::{IconExtractor, PeIconExtractor, ICON_TIMEOUT, MAX_PNG_BYTES};
use self::inspect::{FileFacts, FileInspector, InspectError, StdInspector};
use self::launch::{
    Spawner, StdSpawner, ERROR_ELEVATION_REQUIRED, ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND,
};
use self::path_policy::{default_label, Unsupported};
use self::picker::{AppPicker, NativePicker};
use self::store::{AppRow, InsertOutcome, NewApp, Reconfirmed, MAX_APPS};
use self::throttle::Throttle;
use self::token::{InstallKey, Key};
use crate::backup::BackupState;
use crate::data::validate::{self, MAX_LABEL_CHARS};
use crate::data::DataCtx;
use crate::net::targets::consent::{
    ConsentGate, ConsentPrompt, MainWindow, NativePrompt, WindowState,
};
use crate::time::formats::parse_time_zone;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::Serialize;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Runtime, State};
use tokio::sync::Semaphore;

#[cfg(test)]
mod icon_tests;
#[cfg(test)]
mod store_tests;

/// What the front sees of a program (§6.1). The seal and the path to run never leave Rust in any
/// other form; the path is displayed, never sent back.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AppStatus {
    Ready,
    Changed,
    Missing,
    Unconfirmed,
    Invalid,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppLauncherDto {
    pub id: String,
    pub label: String,
    pub path: String,
    pub file_name: String,
    pub status: AppStatus,
    /// Standard base64 (with padding) of the stored PNG; `None` when there is no icon or when
    /// the status is `unconfirmed` (an icon of a forged archive never reaches the WebView, T7).
    pub icon_png: Option<String>,
    pub consented_at: String,
    pub created_at: String,
    pub updated_at: String,
}

/// Managed state: rate limit, the single extraction slot, the extraction deadline and the key.
pub struct AppLauncherState {
    throttle: Mutex<Throttle>,
    /// One extraction at a time; the permit moves into the blocking closure, so it is given back
    /// only when the thread really ends, even after the deadline (§5.6).
    icon_slot: Arc<Semaphore>,
    icon_timeout: Duration,
    key: OnceLock<Arc<InstallKey>>,
}

impl Default for AppLauncherState {
    fn default() -> Self {
        Self {
            throttle: Mutex::new(Throttle::default()),
            icon_slot: Arc::new(Semaphore::new(1)),
            icon_timeout: ICON_TIMEOUT,
            key: OnceLock::new(),
        }
    }
}

impl AppLauncherState {
    /// The key of the installation, bound to the data folder at first use.
    fn key_for(&self, root: &Path) -> Arc<InstallKey> {
        self.key
            .get_or_init(|| Arc::new(InstallKey::new(root)))
            .clone()
    }

    #[cfg(test)]
    fn for_tests(key: Arc<InstallKey>, icon_timeout: Duration) -> Self {
        let state = Self {
            icon_timeout,
            ..Self::default()
        };
        let _ = state.key.set(key);
        state
    }
}

/// Everything a command needs besides its arguments; the doubles of the tests plug in here.
pub(crate) struct Env<'a> {
    ctx: &'a DataCtx,
    gate: &'a ConsentGate,
    window: Arc<dyn WindowState>,
    prompt: Arc<dyn ConsentPrompt>,
    picker: Arc<dyn AppPicker>,
    inspector: Arc<dyn FileInspector>,
    extractor: Arc<dyn IconExtractor>,
    spawner: Arc<dyn Spawner>,
    key: Arc<InstallKey>,
    state: &'a AppLauncherState,
    /// Live state of the restoration, read again at transaction time: `DataCtx` only holds the
    /// value it had when it was built, and a dialog can stay open for a long time (§16.2).
    writable: &'a (dyn Fn() -> bool + Sync),
}

// ---- Status ----

enum Checked {
    Ready,
    Changed,
    Missing,
    Unconfirmed,
    Invalid(Unsupported),
}

impl Checked {
    fn status(&self) -> AppStatus {
        match self {
            Checked::Ready => AppStatus::Ready,
            Checked::Changed => AppStatus::Changed,
            Checked::Missing => AppStatus::Missing,
            Checked::Unconfirmed => AppStatus::Unconfirmed,
            Checked::Invalid(_) => AppStatus::Invalid,
        }
    }
}

/// §5.3 `list`: seal first (the disk is not even read for a row to confirm), then the file.
fn check_row(
    row: &AppRow,
    key: Option<&Key>,
    inspect: impl FnOnce() -> Result<FileFacts, InspectError>,
) -> Checked {
    let sealed = key.is_some_and(|key| {
        seal::verify_mac(
            key,
            &row.id,
            &row.path,
            row.file_size,
            row.file_write_time,
            row.icon_png.as_deref(),
            &row.consent_mac,
        )
    });
    if !sealed {
        return Checked::Unconfirmed;
    }
    match inspect() {
        Err(InspectError::Missing) => Checked::Missing,
        Err(InspectError::Unsupported(reason)) => Checked::Invalid(reason),
        Ok(facts) => {
            if facts.path != row.path
                || facts.size != row.file_size
                || facts.write_time != row.file_write_time
            {
                Checked::Changed
            } else {
                Checked::Ready
            }
        }
    }
}

fn file_name(path: &str) -> &str {
    path.rsplit('\\').next().unwrap_or(path)
}

fn to_dto(row: AppRow, status: AppStatus) -> AppLauncherDto {
    let icon_png = match status {
        AppStatus::Unconfirmed => None,
        _ => row.icon_png.as_deref().map(|png| STANDARD.encode(png)),
    };
    AppLauncherDto {
        file_name: file_name(&row.path).to_owned(),
        id: row.id,
        label: row.label,
        path: row.path,
        status,
        icon_png,
        consented_at: row.consented_at,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

// ---- Helpers ----

/// Runs a blocking closure off the async threads; `None` if it panicked.
async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    tauri::async_runtime::spawn_blocking(work).await.ok()
}

async fn inspect_file(env: &Env<'_>, path: PathBuf) -> Result<FileFacts, AppLauncherError> {
    let inspector = env.inspector.clone();
    blocking(move || inspector.inspect(&path))
        .await
        .ok_or(AppLauncherError::Missing)?
        .map_err(AppLauncherError::from)
}

async fn install_key(env: &Env<'_>) -> Result<Key, AppLauncherError> {
    let key = env.key.clone();
    blocking(move || key.get())
        .await
        .ok_or(AppLauncherError::Storage)?
        .map_err(AppLauncherError::from)
}

/// Status of rows, computed off the async threads (key file and disk).
async fn check_rows(
    env: &Env<'_>,
    rows: Vec<AppRow>,
) -> Result<Vec<(AppRow, Checked)>, AppLauncherError> {
    let key = env.key.clone();
    let inspector = env.inspector.clone();
    blocking(move || {
        // A key that cannot be read leaves every row « to confirm » and rewrites nothing (§5.5).
        let key = key.get().ok();
        rows.into_iter()
            .map(|row| {
                let checked = check_row(&row, key.as_ref(), || {
                    inspector.inspect(Path::new(&row.path))
                });
                (row, checked)
            })
            .collect()
    })
    .await
    .ok_or(AppLauncherError::Storage)
}

async fn single_dto(env: &Env<'_>, row: AppRow) -> Result<AppLauncherDto, AppLauncherError> {
    let mut checked = check_rows(env, vec![row]).await?;
    let (row, checked) = checked.pop().ok_or(AppLauncherError::Storage)?;
    Ok(to_dto(row, checked.status()))
}

async fn ask(env: &Env<'_>, title: String, body: String) -> bool {
    let prompt = env.prompt.clone();
    blocking(move || prompt.ask(&title, &body))
        .await
        .unwrap_or(false)
}

/// The file must still be what the dialog showed (§5.3).
async fn ensure_unchanged(env: &Env<'_>, shown: &FileFacts) -> Result<(), AppLauncherError> {
    let now = inspect_file(env, PathBuf::from(&shown.path)).await?;
    if &now == shown {
        Ok(())
    } else {
        Err(AppLauncherError::Changed)
    }
}

/// The restoration may have been armed while the dialog was open (§16.2).
fn ensure_still_writable(env: &Env<'_>) -> Result<(), AppLauncherError> {
    if (env.writable)() {
        Ok(())
    } else {
        Err(AppLauncherError::Unavailable)
    }
}

const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

/// Same bounds as the `CHECK` of the column: anything else would make the insertion fail.
fn is_storable_png(png: &[u8]) -> bool {
    (57..=MAX_PNG_BYTES).contains(&png.len()) && png.starts_with(&PNG_SIGNATURE)
}

/// §5.6: the icon of the program, or nothing. Never an error. One extraction at a time, off the
/// async threads, with a deadline; the permit lives in the closure until the thread ends.
pub(crate) async fn icon_for(
    state: &AppLauncherState,
    extractor: Arc<dyn IconExtractor>,
    path: PathBuf,
) -> Option<Vec<u8>> {
    let permit = state.icon_slot.clone().try_acquire_owned().ok()?;
    let task = tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        extractor.extract(&path)
    });
    match tokio::time::timeout(state.icon_timeout, task).await {
        Ok(Ok(png)) => png.filter(|png| is_storable_png(png)),
        _ => None,
    }
}

// ---- Commands (core) ----

async fn list(env: &Env<'_>) -> Result<Vec<AppLauncherDto>, AppLauncherError> {
    let rows = store::list(env.ctx).await?;
    Ok(check_rows(env, rows)
        .await?
        .into_iter()
        .map(|(row, checked)| to_dto(row, checked.status()))
        .collect())
}

/// §5.3, in this order: validation, writable, limit, lock and window, picker, inspection,
/// duplicate, key, dialog, inspection again, icon, transaction.
async fn request(
    env: &Env<'_>,
    id: &str,
    time_zone: &str,
) -> Result<AppLauncherDto, AppLauncherError> {
    validate::new_id(id)?;
    let zone = parse_time_zone(time_zone).map_err(|_| AppLauncherError::invalid("timeZone"))?;
    env.ctx.ensure_writable()?;
    if store::count(env.ctx).await? >= MAX_APPS {
        return Err(AppLauncherError::LimitReached);
    }
    let session = env.gate.begin(env.ctx.clock.as_ref(), &*env.window)?;
    let picker = env.picker.clone();
    let Some(picked) = blocking(move || picker.pick()).await.flatten() else {
        session.record_refusal();
        return Err(AppLauncherError::Cancelled);
    };
    let facts = inspect_file(env, picked).await?;
    if let Some(existing) = store::id_of_path(env.ctx, &facts.path).await? {
        return Err(AppLauncherError::AlreadyExists { id: existing });
    }
    let key = install_key(env).await?;
    let (title, body) = consent_text::add_text(&facts, &zone);
    if !ask(env, title, body).await {
        session.record_refusal();
        return Err(AppLauncherError::Declined);
    }
    ensure_unchanged(env, &facts).await?;
    let icon = icon_for(env.state, env.extractor.clone(), PathBuf::from(&facts.path)).await;
    drop(session);
    ensure_still_writable(env)?;
    let mac = seal::consent_mac(
        &key,
        id,
        &facts.path,
        facts.size,
        facts.write_time,
        icon.as_deref(),
    );
    let label = default_label(&facts.path);
    let outcome = store::insert(
        env.ctx,
        &NewApp {
            id,
            label: &label,
            path: &facts.path,
            file_size: facts.size,
            file_write_time: facts.write_time,
            icon_png: icon.as_deref(),
            consent_mac: &mac,
        },
    )
    .await?;
    match outcome {
        InsertOutcome::Inserted(row) => Ok(to_dto(row, AppStatus::Ready)),
        InsertOutcome::Exists(existing) => Err(AppLauncherError::AlreadyExists { id: existing }),
        InsertOutcome::LimitReached => Err(AppLauncherError::LimitReached),
    }
}

/// §5.3: a new consent for a program whose file changed, or whose seal does not verify.
async fn reconfirm(
    env: &Env<'_>,
    id: &str,
    time_zone: &str,
) -> Result<AppLauncherDto, AppLauncherError> {
    validate::new_id(id)?;
    let zone = parse_time_zone(time_zone).map_err(|_| AppLauncherError::invalid("timeZone"))?;
    env.ctx.ensure_writable()?;
    let row = store::find(env.ctx, id)
        .await?
        .ok_or(AppLauncherError::NotFound)?;
    let facts = inspect_file(env, PathBuf::from(&row.path)).await?;
    if facts.path != row.path {
        return Err(AppLauncherError::Missing);
    }
    let key = install_key(env).await?;
    let checked = check_row(&row, Some(&key), || Ok(facts.clone()));
    let (title, body) = match checked {
        Checked::Ready => return Ok(to_dto(row, AppStatus::Ready)),
        Checked::Unconfirmed => consent_text::unconfirmed_text(&facts, &zone),
        Checked::Changed => {
            consent_text::changed_text(row.file_size, row.file_write_time, &facts, &zone)
        }
        Checked::Missing | Checked::Invalid(_) => return Err(AppLauncherError::Missing),
    };
    let session = env.gate.begin(env.ctx.clock.as_ref(), &*env.window)?;
    if !ask(env, title, body).await {
        session.record_refusal();
        return Err(AppLauncherError::Declined);
    }
    ensure_unchanged(env, &facts).await?;
    let icon = icon_for(env.state, env.extractor.clone(), PathBuf::from(&facts.path)).await;
    drop(session);
    ensure_still_writable(env)?;
    let mac = seal::consent_mac(
        &key,
        id,
        &facts.path,
        facts.size,
        facts.write_time,
        icon.as_deref(),
    );
    let updated = store::reconfirm(
        env.ctx,
        id,
        &Reconfirmed {
            file_size: facts.size,
            file_write_time: facts.write_time,
            icon_png: icon.as_deref(),
            consent_mac: &mac,
        },
    )
    .await?
    .ok_or(AppLauncherError::NotFound)?;
    Ok(to_dto(updated, AppStatus::Ready))
}

/// The seal does not cover the label: the row stays as ready as it was.
async fn rename(env: &Env<'_>, id: &str, label: &str) -> Result<AppLauncherDto, AppLauncherError> {
    env.ctx.ensure_writable()?;
    let label = validate::trimmed_text(label, MAX_LABEL_CHARS, "label")?;
    // Same lists as the path policy: no control nor bidirectional formatting character.
    if label
        .chars()
        .any(|c| path_policy::is_control(c) || path_policy::is_bidi(c))
    {
        return Err(AppLauncherError::invalid("label"));
    }
    let row = store::set_label(env.ctx, id, label)
        .await?
        .ok_or(AppLauncherError::NotFound)?;
    single_dto(env, row).await
}

/// Idempotent, no dialog (reducing the list needs no consent).
async fn delete(env: &Env<'_>, id: &str) -> Result<(), AppLauncherError> {
    env.ctx.ensure_writable()?;
    Ok(store::delete(env.ctx, id).await?)
}

fn spawn_error(error: &io::Error) -> AppLauncherError {
    // The kind only, never the path.
    eprintln!("apps: launch failed ({:?})", error.kind());
    match error.raw_os_error() {
        Some(ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND) => AppLauncherError::Missing,
        Some(ERROR_ELEVATION_REQUIRED) => AppLauncherError::ElevationRequired,
        _ if error.kind() == io::ErrorKind::NotFound => AppLauncherError::Missing,
        _ => AppLauncherError::LaunchFailed,
    }
}

/// §5.3: window, row, rate limit, status, then the spawn. No write to the database, so it is
/// allowed while a restoration is armed.
async fn launch(env: &Env<'_>, id: &str) -> Result<(), AppLauncherError> {
    validate::new_id(id)?;
    let window = env.window.clone();
    let hosts = blocking(move || window.can_host_dialog() && window.is_focused()).await;
    if hosts != Some(true) {
        return Err(AppLauncherError::WindowHidden);
    }
    let row = store::find(env.ctx, id)
        .await?
        .ok_or(AppLauncherError::NotFound)?;
    let permitted = env
        .state
        .throttle
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .check(id, Instant::now());
    if let Err(retry_after_ms) = permitted {
        return Err(AppLauncherError::Throttled { retry_after_ms });
    }
    let mut checked = check_rows(env, vec![row]).await?;
    let (row, checked) = checked.pop().ok_or(AppLauncherError::Storage)?;
    match checked {
        Checked::Ready => {}
        Checked::Unconfirmed => return Err(AppLauncherError::Unconfirmed),
        Checked::Missing => return Err(AppLauncherError::Missing),
        Checked::Invalid(reason) => return Err(AppLauncherError::UnsupportedFile { reason }),
        Checked::Changed => return Err(AppLauncherError::Changed),
    }
    let spawner = env.spawner.clone();
    let path = PathBuf::from(&row.path);
    let started = blocking(move || {
        let folder = path
            .parent()
            .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
        spawner.spawn(&path, folder)
    })
    .await;
    match started {
        Some(Ok(())) => Ok(()),
        Some(Err(error)) => Err(spawn_error(&error)),
        None => Err(AppLauncherError::LaunchFailed),
    }
}

// ---- Tauri commands ----

fn environment<'a, R: Runtime>(
    app: &AppHandle<R>,
    ctx: &'a DataCtx,
    backup: &'a BackupState,
    gate: &'a ConsentGate,
    window: Arc<MainWindow<R>>,
    state: &'a AppLauncherState,
    writable: &'a (dyn Fn() -> bool + Sync),
) -> Env<'a> {
    Env {
        ctx,
        gate,
        window,
        prompt: Arc::new(NativePrompt(app.clone())),
        picker: Arc::new(NativePicker(app.clone())),
        inspector: Arc::new(StdInspector),
        extractor: Arc::new(PeIconExtractor),
        spawner: Arc::new(StdSpawner),
        key: state.key_for(backup.root.path()),
        state,
        writable,
    }
}

#[tauri::command]
pub async fn app_launcher_list<R: Runtime>(
    app: AppHandle<R>,
    backup: State<'_, BackupState>,
    gate: State<'_, ConsentGate>,
    launcher: State<'_, AppLauncherState>,
) -> Result<Vec<AppLauncherDto>, AppLauncherError> {
    let ctx = DataCtx::from_backup(&backup);
    let window = Arc::new(MainWindow(app.clone()));
    let writable = || !backup.is_restart_pending();
    list(&environment(
        &app, &ctx, &backup, &gate, window, &launcher, &writable,
    ))
    .await
}

#[tauri::command]
pub async fn app_launcher_request<R: Runtime>(
    app: AppHandle<R>,
    backup: State<'_, BackupState>,
    gate: State<'_, ConsentGate>,
    launcher: State<'_, AppLauncherState>,
    id: String,
    time_zone: String,
) -> Result<AppLauncherDto, AppLauncherError> {
    let ctx = DataCtx::from_backup(&backup);
    let window = Arc::new(MainWindow(app.clone()));
    let writable = || !backup.is_restart_pending();
    request(
        &environment(&app, &ctx, &backup, &gate, window, &launcher, &writable),
        &id,
        &time_zone,
    )
    .await
}

#[tauri::command]
pub async fn app_launcher_reconfirm<R: Runtime>(
    app: AppHandle<R>,
    backup: State<'_, BackupState>,
    gate: State<'_, ConsentGate>,
    launcher: State<'_, AppLauncherState>,
    id: String,
    time_zone: String,
) -> Result<AppLauncherDto, AppLauncherError> {
    let ctx = DataCtx::from_backup(&backup);
    let window = Arc::new(MainWindow(app.clone()));
    let writable = || !backup.is_restart_pending();
    reconfirm(
        &environment(&app, &ctx, &backup, &gate, window, &launcher, &writable),
        &id,
        &time_zone,
    )
    .await
}

#[tauri::command]
pub async fn app_launcher_rename<R: Runtime>(
    app: AppHandle<R>,
    backup: State<'_, BackupState>,
    gate: State<'_, ConsentGate>,
    launcher: State<'_, AppLauncherState>,
    id: String,
    label: String,
) -> Result<AppLauncherDto, AppLauncherError> {
    let ctx = DataCtx::from_backup(&backup);
    let window = Arc::new(MainWindow(app.clone()));
    let writable = || !backup.is_restart_pending();
    rename(
        &environment(&app, &ctx, &backup, &gate, window, &launcher, &writable),
        &id,
        &label,
    )
    .await
}

#[tauri::command]
pub async fn app_launcher_delete<R: Runtime>(
    app: AppHandle<R>,
    backup: State<'_, BackupState>,
    gate: State<'_, ConsentGate>,
    launcher: State<'_, AppLauncherState>,
    id: String,
) -> Result<(), AppLauncherError> {
    let ctx = DataCtx::from_backup(&backup);
    let window = Arc::new(MainWindow(app.clone()));
    let writable = || !backup.is_restart_pending();
    delete(
        &environment(&app, &ctx, &backup, &gate, window, &launcher, &writable),
        &id,
    )
    .await
}

#[tauri::command]
pub async fn app_launcher_launch<R: Runtime>(
    app: AppHandle<R>,
    backup: State<'_, BackupState>,
    gate: State<'_, ConsentGate>,
    launcher: State<'_, AppLauncherState>,
    id: String,
) -> Result<(), AppLauncherError> {
    let ctx = DataCtx::from_backup(&backup);
    let window = Arc::new(MainWindow(app.clone()));
    let writable = || !backup.is_restart_pending();
    launch(
        &environment(&app, &ctx, &backup, &gate, window, &launcher, &writable),
        &id,
    )
    .await
}

#[cfg(test)]
mod tests;
