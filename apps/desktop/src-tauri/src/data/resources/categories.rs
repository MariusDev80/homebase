//! Category tree of the resources: commands `resource_category_*`.

use super::{ResourceCategoryDto, ResourceCategoryInputDto, ResourceCategoryNewDto};
use crate::backup::BackupState;
use crate::data::error::DataError;
use tauri::State;

#[tauri::command]
pub async fn resource_category_list(
    backup: State<'_, BackupState>,
) -> Result<Vec<ResourceCategoryDto>, DataError> {
    // STUB(R1)
    let _ = backup;
    Err(DataError::Unavailable)
}

#[tauri::command]
pub async fn resource_category_create(
    backup: State<'_, BackupState>,
    input: ResourceCategoryNewDto,
) -> Result<ResourceCategoryDto, DataError> {
    // STUB(R1)
    let _ = (backup, input);
    Err(DataError::Unavailable)
}

#[tauri::command]
pub async fn resource_category_update(
    backup: State<'_, BackupState>,
    id: String,
    input: ResourceCategoryInputDto,
) -> Result<ResourceCategoryDto, DataError> {
    // STUB(R1)
    let _ = (backup, id, input);
    Err(DataError::Unavailable)
}

#[tauri::command]
pub async fn resource_category_delete(
    backup: State<'_, BackupState>,
    id: String,
) -> Result<bool, DataError> {
    // STUB(R1)
    let _ = (backup, id);
    Err(DataError::Unavailable)
}
