//! Articles and tags: commands `resource_article_*` and `resource_search_page`.

use super::{
    ResourceArticleDto, ResourceArticleInputDto, ResourceArticleNewDto, ResourceArticleSummaryDto,
    ResourceSearchPageDto,
};
use crate::backup::BackupState;
use crate::data::error::DataError;
use tauri::State;

#[tauri::command]
pub async fn resource_article_list(
    backup: State<'_, BackupState>,
) -> Result<Vec<ResourceArticleSummaryDto>, DataError> {
    // STUB(R2)
    let _ = backup;
    Err(DataError::Unavailable)
}

#[tauri::command]
pub async fn resource_article_get(
    backup: State<'_, BackupState>,
    id: String,
) -> Result<ResourceArticleDto, DataError> {
    // STUB(R2)
    let _ = (backup, id);
    Err(DataError::Unavailable)
}

#[tauri::command]
pub async fn resource_article_create(
    backup: State<'_, BackupState>,
    input: ResourceArticleNewDto,
) -> Result<ResourceArticleSummaryDto, DataError> {
    // STUB(R2)
    let _ = (backup, input);
    Err(DataError::Unavailable)
}

#[tauri::command]
pub async fn resource_article_update(
    backup: State<'_, BackupState>,
    id: String,
    input: ResourceArticleInputDto,
) -> Result<ResourceArticleSummaryDto, DataError> {
    // STUB(R2)
    let _ = (backup, id, input);
    Err(DataError::Unavailable)
}

#[tauri::command]
pub async fn resource_article_delete(
    backup: State<'_, BackupState>,
    id: String,
) -> Result<bool, DataError> {
    // STUB(R2)
    let _ = (backup, id);
    Err(DataError::Unavailable)
}

#[tauri::command]
pub async fn resource_search_page(
    backup: State<'_, BackupState>,
    after: Option<String>,
) -> Result<ResourceSearchPageDto, DataError> {
    // STUB(R2)
    let _ = (backup, after);
    Err(DataError::Unavailable)
}
