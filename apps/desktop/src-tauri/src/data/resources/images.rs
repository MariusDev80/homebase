//! Article images: commands `resource_image_*`.

use super::ResourceImageDto;
use crate::backup::BackupState;
use crate::data::error::DataError;
use tauri::State;

#[tauri::command]
pub async fn resource_image_add(
    backup: State<'_, BackupState>,
    request: tauri::ipc::Request<'_>,
) -> Result<ResourceImageDto, DataError> {
    // STUB(R3)
    let _ = (backup, request);
    Err(DataError::Unavailable)
}

#[tauri::command]
pub async fn resource_image_read(
    backup: State<'_, BackupState>,
    id: String,
) -> Result<tauri::ipc::Response, DataError> {
    // STUB(R3)
    let _ = (backup, id);
    Err(DataError::Unavailable)
}
