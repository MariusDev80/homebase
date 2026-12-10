//! `net_target_*` commands (spec http-client §5.3, §5.6, §5.8, §11.1). Every write starts with
//! `ensure_writable`; the dialog opens only after the whole validation, never for a rename.

use super::consent::{
    consent_text, obtain_consent, update_consent_text, ConsentEnv, ConsentGate, MainWindow,
    NativePrompt, SystemResolver, RESOLVE_TIMEOUT,
};
use super::store::{self, InsertOutcome, Precheck, UpdateOutcome};
use super::{validate_input, validate_label, NetTarget, NetTargetInput};
use crate::backup::BackupState;
use crate::data::{validate, DataCtx};
use crate::net::command_error::NetCommandError;
use std::sync::Arc;
use tauri::{AppHandle, Runtime, State};

pub(crate) async fn list(ctx: &DataCtx) -> Result<Vec<NetTarget>, NetCommandError> {
    Ok(store::list(ctx).await?)
}

/// §5.3, in this order: id and validation (pure), writable, duplicate and limit, lock, pause
/// after a refusal, window, dialog, information-only resolution (only after a click), transaction
/// with the checks again.
pub(crate) async fn request(
    ctx: &DataCtx,
    env: &ConsentEnv<'_>,
    id: &str,
    input: &NetTargetInput,
) -> Result<NetTarget, NetCommandError> {
    validate::new_id(id)?;
    let pending = validate_input(input)?;
    ctx.ensure_writable()?;
    match store::precheck_new(ctx, id, &pending).await? {
        Precheck::Free => {}
        Precheck::Exists(existing) => return Err(NetCommandError::AlreadyExists { id: existing }),
        Precheck::LimitReached => return Err(NetCommandError::LimitReached),
    }
    let (title, body) = consent_text(&pending);
    obtain_consent(env, &pending, title, body).await?;
    match store::insert(ctx, id, &pending).await? {
        InsertOutcome::Inserted(target) => Ok(target),
        InsertOutcome::Exists(existing) => Err(NetCommandError::AlreadyExists { id: existing }),
        InsertOutcome::LimitReached => Err(NetCommandError::LimitReached),
    }
}

/// §5.8. The identifier is kept; a dialog opens only if what is contacted changes.
pub(crate) async fn update(
    ctx: &DataCtx,
    env: &ConsentEnv<'_>,
    id: &str,
    input: &NetTargetInput,
) -> Result<NetTarget, NetCommandError> {
    let pending = validate_input(input)?;
    ctx.ensure_writable()?;
    let current = store::find(ctx, id)
        .await?
        .ok_or(NetCommandError::NotFound)?;
    if current.kind.is_probe() != pending.kind.is_probe() {
        return Err(NetCommandError::WrongKind);
    }
    if pending.same_identity_as(&current) {
        return match &pending.label {
            Some(label) => store::set_label(ctx, id, label)
                .await?
                .ok_or(NetCommandError::NotFound),
            None => Ok(current),
        };
    }
    if let Some(other) = store::identity_owner(ctx, &pending, id).await? {
        return Err(NetCommandError::AlreadyExists { id: other });
    }
    let (title, body) = update_consent_text(&current, &pending);
    obtain_consent(env, &pending, title, body).await?;
    match store::update_identity(ctx, id, &pending).await? {
        UpdateOutcome::Updated(target) => Ok(target),
        UpdateOutcome::Exists(other) => Err(NetCommandError::AlreadyExists { id: other }),
        UpdateOutcome::NotFound => Err(NetCommandError::NotFound),
    }
}

/// Label only: no dialog.
pub(crate) async fn rename(
    ctx: &DataCtx,
    id: &str,
    label: &str,
) -> Result<NetTarget, NetCommandError> {
    ctx.ensure_writable()?;
    let label = validate_label(label)?;
    store::set_label(ctx, id, &label)
        .await?
        .ok_or(NetCommandError::NotFound)
}

/// Idempotent, no dialog (reducing the surface needs no consent).
pub(crate) async fn delete(ctx: &DataCtx, id: &str) -> Result<(), NetCommandError> {
    ctx.ensure_writable()?;
    Ok(store::delete(ctx, id).await?)
}

fn environment<'a, R: Runtime>(
    app: &AppHandle<R>,
    gate: &'a ConsentGate,
    window: &'a MainWindow<R>,
    ctx: &'a DataCtx,
    writable: &'a (dyn Fn() -> bool + Sync),
) -> ConsentEnv<'a> {
    ConsentEnv {
        gate,
        prompt: Arc::new(NativePrompt(app.clone())),
        window,
        resolver: &SystemResolver,
        clock: ctx.clock.as_ref(),
        writable,
        resolve_timeout: RESOLVE_TIMEOUT,
    }
}

#[tauri::command]
pub async fn net_target_list(
    backup: State<'_, BackupState>,
) -> Result<Vec<NetTarget>, NetCommandError> {
    list(&DataCtx::from_backup(&backup)).await
}

#[tauri::command]
pub async fn net_target_request<R: Runtime>(
    app: AppHandle<R>,
    backup: State<'_, BackupState>,
    gate: State<'_, ConsentGate>,
    id: String,
    input: NetTargetInput,
) -> Result<NetTarget, NetCommandError> {
    let ctx = DataCtx::from_backup(&backup);
    let window = MainWindow(app.clone());
    let writable = || !backup.is_restart_pending();
    let env = environment(&app, &gate, &window, &ctx, &writable);
    request(&ctx, &env, &id, &input).await
}

#[tauri::command]
pub async fn net_target_update<R: Runtime>(
    app: AppHandle<R>,
    backup: State<'_, BackupState>,
    gate: State<'_, ConsentGate>,
    id: String,
    input: NetTargetInput,
) -> Result<NetTarget, NetCommandError> {
    let ctx = DataCtx::from_backup(&backup);
    let window = MainWindow(app.clone());
    let writable = || !backup.is_restart_pending();
    let env = environment(&app, &gate, &window, &ctx, &writable);
    update(&ctx, &env, &id, &input).await
}

#[tauri::command]
pub async fn net_target_rename(
    backup: State<'_, BackupState>,
    id: String,
    label: String,
) -> Result<NetTarget, NetCommandError> {
    rename(&DataCtx::from_backup(&backup), &id, &label).await
}

#[tauri::command]
pub async fn net_target_delete(
    backup: State<'_, BackupState>,
    id: String,
) -> Result<(), NetCommandError> {
    delete(&DataCtx::from_backup(&backup), &id).await
}
