//! Tauri commands of the backup subsystem (spec 4.11). None of them accepts a path.

use super::config_transfer::{
    apply_config_import, check_config_export, check_config_import_text, read_config_file,
    write_config_to, ConfigImportPlan, ImportOutcome,
};
use super::create::{blocking, create_backup};
use super::dashboard_delete::delete_dashboard;
use super::dialogs;
use super::error::BackupError;
use super::external::{export_archive_to, import_external, ArchiveSummary};
use super::list::{list_backups, BackupInfo, BackupOverview};
use super::names::{BackupKind, BackupName};
use super::restore_consent::{restore_with_consent, RestoreEnv, RestoreSource};
use super::sqlite::supported_schema_version;
use super::status::{acknowledge, read_status};
use super::trash_purge::purge_trash;
use super::BackupState;
use crate::data::trash::{postpone_before_acknowledge, EraseError};
use crate::data::DataCtx;
use crate::net::targets::consent::{ConsentGate, MainWindow, NativePrompt};
use std::fs;
use std::sync::Arc;

#[tauri::command]
pub async fn backup_list(
    state: tauri::State<'_, BackupState>,
) -> Result<BackupOverview, BackupError> {
    let root = state.root.clone();
    let last_auto_error = state
        .last_auto_error
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or(None);
    blocking(move || BackupOverview {
        backups: list_backups(&root),
        status: read_status(&root, last_auto_error),
        supported_schema_version: supported_schema_version(),
    })
    .await
}

#[tauri::command]
pub async fn backup_create(
    state: tauri::State<'_, BackupState>,
) -> Result<BackupInfo, BackupError> {
    let _guard = state.try_acquire()?;
    create_backup(&state.root, state.clock.as_ref(), BackupKind::Manual, &[]).await
}

#[tauri::command]
pub async fn backup_open_folder(state: tauri::State<'_, BackupState>) -> Result<(), BackupError> {
    let dir = state.root.backups();
    blocking(move || -> Result<(), BackupError> {
        fs::create_dir_all(&dir)?;
        tauri_plugin_opener::open_path(&dir, None::<&str>).map_err(|e| {
            eprintln!("backup: cannot open the backups folder: {e}");
            BackupError::Io {
                code: "open_folder".into(),
            }
        })
    })
    .await?
}

/// Validates the archive, asks for the native confirmation, stages the restoration, then restarts
/// the application: the exchange itself happens at the next startup (spec D6, 4.8, 4.11 and
/// restore-native-confirm). The answer may never reach the front.
#[tauri::command]
pub async fn backup_restore<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: tauri::State<'_, BackupState>,
    gate: tauri::State<'_, ConsentGate>,
    source: RestoreSource,
    time_zone: String,
) -> Result<(), BackupError> {
    let env = RestoreEnv {
        state: &state,
        gate: &gate,
        window: Arc::new(MainWindow(app.clone())),
        prompt: Arc::new(NativePrompt(app.clone())),
    };
    restore_with_consent(&env, source, &time_zone).await?;
    app.request_restart();
    Ok(())
}

/// Save dialog (no lock), then a copy to the chosen place. `false` when the dialog is cancelled.
#[tauri::command]
pub async fn backup_export<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: tauri::State<'_, BackupState>,
    id: String,
) -> Result<bool, BackupError> {
    if BackupName::parse(&id).is_none() {
        return Err(BackupError::InvalidId);
    }
    let source = state.root.backups().join(&id);
    let exists = {
        let source = source.clone();
        blocking(move || source.is_file()).await?
    };
    if !exists {
        return Err(BackupError::NotFound);
    }
    let suggested = id;
    let Some(dest) = blocking(move || dialogs::save_archive(&app, &suggested)).await? else {
        return Ok(false);
    };
    let root = state.root.clone();
    blocking(move || export_archive_to(&root, &source, &dest)).await??;
    Ok(true)
}

/// Open dialog without the lock; only afterwards the lock is taken, the file is copied to a
/// private place and fully validated. `None` when the dialog is cancelled.
#[tauri::command]
pub async fn backup_pick_external<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: tauri::State<'_, BackupState>,
) -> Result<Option<ArchiveSummary>, BackupError> {
    let Some(picked) = blocking(move || dialogs::pick_archive(&app)).await? else {
        return Ok(None);
    };
    let _guard = state.try_acquire()?;
    import_external(&state.root, &picked).await.map(Some)
}

/// Removes `last-restore`, `db-missing` and `pre-migration-failed`.
#[tauri::command]
pub async fn backup_acknowledge(state: tauri::State<'_, BackupState>) -> Result<(), BackupError> {
    acknowledge_markers(&state).await
}

/// After an applied restoration, the trash is postponed again first (spec trash 5.3): a failure
/// keeps the markers. No backup lock: one idempotent statement, like any data write.
pub(crate) async fn acknowledge_markers(state: &BackupState) -> Result<(), BackupError> {
    let ctx = DataCtx::from_backup(state);
    postpone_before_acknowledge(&ctx, &state.root, state.swap_info.as_ref())
        .await
        .map_err(|e| {
            if state.is_restart_pending() {
                BackupError::RestartPending
            } else {
                EraseError::Data(e).into()
            }
        })?;
    let root = state.root.clone();
    blocking(move || acknowledge(&root)).await??;
    Ok(())
}

/// Validates the document built by the front, then asks where to save it (no lock). `false` when
/// the dialog is cancelled.
#[tauri::command]
pub async fn config_export_save<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: tauri::State<'_, BackupState>,
    contents: String,
) -> Result<bool, BackupError> {
    let root = state.root.clone();
    let suggested = format!(
        "homebase-config-{}.json",
        BackupName::new(state.clock.now(), BackupKind::Manual).stamp()
    );
    blocking(move || -> Result<bool, BackupError> {
        check_config_export(&contents)?;
        let Some(dest) = dialogs::save_config(&app, &suggested) else {
            return Ok(false);
        };
        write_config_to(&root, &dest, &contents)?;
        Ok(true)
    })
    .await?
}

/// Open dialog (no lock), bounded read, envelope check. The content is returned only when the
/// file is a Homebase configuration. `None` when the dialog is cancelled.
#[tauri::command]
pub async fn config_import_pick<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<Option<String>, BackupError> {
    blocking(move || -> Result<Option<String>, BackupError> {
        let Some(path) = dialogs::pick_config(&app) else {
            return Ok(None);
        };
        let text = read_config_file(&path)?;
        check_config_import_text(&text)?;
        Ok(Some(text))
    })
    .await?
}

/// Replaces the configuration (after the front's preview). Takes the backup lock; the `pre-import`
/// backup precedes any write.
#[tauri::command]
pub async fn config_import_apply(
    state: tauri::State<'_, BackupState>,
    plan: ConfigImportPlan,
) -> Result<ImportOutcome, BackupError> {
    let _guard = state.try_acquire()?;
    apply_config_import(&state.root, state.clock.as_ref(), &plan).await
}

/// Deletes a dashboard after a `pre-delete` backup (spec dashboards-sidebar 4.8). Takes the backup
/// lock; refuses an absent id (`not_found`), a malformed one (`invalid_id`) and the last dashboard
/// (`last_dashboard`) before any archive is created.
#[tauri::command]
pub async fn dashboard_delete(
    state: tauri::State<'_, BackupState>,
    id: String,
) -> Result<(), BackupError> {
    delete_dashboard(&state, &id).await
}

/// Erases the named trash groups for good, after a `pre-delete` backup.
#[tauri::command]
pub async fn trash_purge(
    state: tauri::State<'_, BackupState>,
    group_ids: Vec<String>,
) -> Result<u32, BackupError> {
    purge_trash(&state, &group_ids).await
}
