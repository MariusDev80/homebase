//! Native confirmation before any restoration (spec restore-native-confirm). The dialog is opened
//! from Rust only, with a text built from the validated manifest: a script in the WebView can
//! neither click it nor change what it says. The only value that comes from the front is the
//! IANA time zone, checked against the embedded tzdb.

use super::error::BackupError;
use super::manifest::Manifest;
use super::names::{BackupKind, BackupName};
use super::paths::DataRoot;
use super::restore::{
    check_external_token, commit_restore, discard_staging, prepare_restore, remove_picked,
};
use super::BackupState;
use crate::net::targets::consent::{ConsentGate, ConsentPrompt, WindowState};
use crate::time::formats::{parse_instant, parse_time_zone};
use jiff::tz::TimeZone;
use serde::Deserialize;
use std::future::Future;
use std::path::PathBuf;
use std::sync::Arc;

pub const RESTORE_DIALOG_TITLE: &str = "Homebase : restauration d'une sauvegarde";

const QUESTION: &str =
    "Autoriser Homebase à remplacer vos données actuelles par cette sauvegarde ?";
const CONSEQUENCES: &str = "Tout ce qui a été modifié depuis cette sauvegarde sera perdu. Les programmes autorisés au lancement et les accès réseau redeviendront ceux de la sauvegarde, y compris ceux que vous avez retirés depuis. Une sauvegarde de sécurité est faite avant, puis Homebase redémarre.";
const WARNING: &str = "Ne confirmez que si vous venez de demander cette restauration.";
const UNKNOWN_DATE: &str = "date inconnue";

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum RestoreSource {
    Internal {
        id: String,
    },
    /// The archive prepared by `backup_pick_external`; `token` is the one returned in its summary.
    External {
        token: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RestoreOrigin {
    Internal,
    External,
}

/// French label of a kind, identical to `backup.kind.*` of fr.json.
pub fn kind_label(kind: BackupKind) -> &'static str {
    match kind {
        BackupKind::Manual => "Manuelle",
        BackupKind::Daily => "Quotidienne",
        BackupKind::PreMigration => "Avant mise à jour",
        BackupKind::PreRestore => "Avant restauration",
        BackupKind::PreImport => "Avant import",
        BackupKind::PreDelete => "Avant une suppression définitive",
    }
}

fn content_line(manifest: &Manifest) -> String {
    if !manifest.includes_images {
        return "base seulement (les images actuelles sont conservées)".to_owned();
    }
    match manifest.image_count() {
        0 => "base, sans image (les images actuelles seront retirées)".to_owned(),
        1 => "base et 1 image (elle remplace les images actuelles)".to_owned(),
        n => format!("base et {n} images (elles remplacent les images actuelles)"),
    }
}

fn date_line(manifest: &Manifest, zone: &TimeZone, zone_name: &str) -> String {
    let Ok(at) = parse_instant(&manifest.created_at) else {
        return UNKNOWN_DATE.to_owned();
    };
    let local = zone.to_datetime(at);
    let name = zone.iana_name().unwrap_or(zone_name);
    format!(
        "{:02}/{:02}/{:04} à {:02}:{:02} ({name})",
        local.day(),
        local.month(),
        local.year(),
        local.hour(),
        local.minute()
    )
}

/// (title, body) of the confirmation. Pure: only the validated manifest, the origin chosen by the
/// Rust code and the validated zone. `zone_name` is the received string, used when the zone has
/// no IANA name of its own.
pub fn restore_consent_text(
    manifest: &Manifest,
    origin: RestoreOrigin,
    zone: &TimeZone,
    zone_name: &str,
) -> (String, String) {
    let source = match origin {
        RestoreOrigin::Internal => "dossier des sauvegardes de Homebase",
        RestoreOrigin::External => "fichier choisi sur ce PC",
    };
    let body = format!(
        "{QUESTION}\n\nType : {}\nDate : {}\nSource : {source}\nCréée par : Homebase {}\nContenu : {}\n\n{CONSEQUENCES}\n\n{WARNING}",
        kind_label(manifest.kind),
        date_line(manifest, zone, zone_name),
        manifest.app_version,
        content_line(manifest),
    );
    (RESTORE_DIALOG_TITLE.to_owned(), body)
}

pub(crate) struct RestoreEnv<'a> {
    pub state: &'a BackupState,
    pub gate: &'a ConsentGate,
    pub window: Arc<dyn WindowState>,
    pub prompt: Arc<dyn ConsentPrompt>,
}

/// Runs `future` as a detached task: it completes even if the caller goes away.
async fn detached<T, F>(future: F) -> Result<T, BackupError>
where
    T: Send + 'static,
    F: Future<Output = Result<T, BackupError>> + Send + 'static,
{
    tauri::async_runtime::spawn(future)
        .await
        .map_err(|_| BackupError::Io {
            code: "join".into(),
        })?
}

async fn resolve_source(
    root: &DataRoot,
    source: RestoreSource,
) -> Result<(RestoreOrigin, PathBuf, Vec<String>), BackupError> {
    match source {
        RestoreSource::Internal { id } => {
            if BackupName::parse(&id).is_none() {
                return Err(BackupError::InvalidId);
            }
            let archive = root.backups().join(&id);
            let exists = {
                let archive = archive.clone();
                super::create::blocking(move || archive.is_file()).await?
            };
            if !exists {
                return Err(BackupError::NotFound);
            }
            Ok((RestoreOrigin::Internal, archive, vec![id]))
        }
        RestoreSource::External { token } => {
            let picked = check_external_token(root, &token).await?;
            Ok((RestoreOrigin::External, picked, Vec::new()))
        }
    }
}

/// Spec D2, steps 1 to 12. `Ok` = staged and `restart_pending` set; the caller restarts.
pub(crate) async fn restore_with_consent(
    env: &RestoreEnv<'_>,
    source: RestoreSource,
    time_zone: &str,
) -> Result<(), BackupError> {
    // 1. No lock is taken for an invalid zone.
    let zone = parse_time_zone(time_zone).map_err(|_| BackupError::InvalidTimeZone)?;
    // 2.
    let guard = env.state.try_acquire()?;
    let root = env.state.root.clone();
    // 3.
    let (origin, archive, protect) = resolve_source(&root, source).await?;
    // 4. Dialog lock first, so that a flood of requests never triggers a validation.
    let session = env
        .gate
        .begin(env.state.clock.as_ref(), env.window.as_ref())?;
    if !env.window.is_focused() {
        return Err(BackupError::WindowHidden);
    }
    // 5. Nothing irreversible before the answer.
    let manifest = detached(prepare_restore(root.clone(), archive)).await?;
    // 6. The validation may have taken a while.
    if !env.window.can_host_dialog() {
        discard_staging(&root).await;
        return Err(BackupError::WindowHidden);
    }
    // 7.
    let (title, body) = restore_consent_text(&manifest, origin, &zone, time_zone);
    let prompt = env.prompt.clone();
    let allowed = tauri::async_runtime::spawn_blocking(move || prompt.ask(&title, &body))
        .await
        .unwrap_or(false);
    // 8.
    if !allowed {
        session.record_refusal();
        discard_staging(&root).await;
        return Err(BackupError::Declined);
    }
    // 9.
    drop(session);
    // 10.
    detached(commit_restore(
        root.clone(),
        env.state.clock.clone(),
        protect,
    ))
    .await?;
    // 11.
    if origin == RestoreOrigin::External {
        remove_picked(&root).await;
    }
    // 12. From here on every other backup operation is refused, then the lock is released.
    env.state.mark_restart_pending();
    drop(guard);
    Ok(())
}
