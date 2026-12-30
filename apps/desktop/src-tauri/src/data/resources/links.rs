//! Remembered choices on external links: commands `resource_link_*`.

use super::{ResourceLinkChoiceDto, ResourceLinkChoiceInputDto};
use crate::backup::BackupState;
use crate::data::error::DataError;
use tauri::State;

#[tauri::command]
pub async fn resource_link_list(
    backup: State<'_, BackupState>,
) -> Result<Vec<ResourceLinkChoiceDto>, DataError> {
    // STUB(R10)
    let _ = backup;
    Err(DataError::Unavailable)
}

#[tauri::command]
pub async fn resource_link_set(
    backup: State<'_, BackupState>,
    input: ResourceLinkChoiceInputDto,
) -> Result<ResourceLinkChoiceDto, DataError> {
    // STUB(R10)
    let _ = (backup, input);
    Err(DataError::Unavailable)
}

#[tauri::command]
pub async fn resource_link_delete(
    backup: State<'_, BackupState>,
    id: String,
) -> Result<bool, DataError> {
    // STUB(R10)
    let _ = (backup, id);
    Err(DataError::Unavailable)
}
