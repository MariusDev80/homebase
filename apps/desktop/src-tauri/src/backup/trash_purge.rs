//! `trash_purge`: erases named trash groups for good after a `pre-delete` backup (spec trash 5.1,
//! T-Q2). Refusals decided in advance never create an archive. The SQL is in `data/trash.rs`.

use super::create::{blocking, create_backup};
use super::error::BackupError;
use super::names::{is_uuid_shape, BackupKind};
use super::BackupState;
use crate::data::error::DataError;
use crate::data::trash::{check_erasable, erase_groups, EraseError, Selection};
use crate::data::DataCtx;
use std::collections::HashSet;

impl From<EraseError> for BackupError {
    fn from(e: EraseError) -> Self {
        let database = |code: &str| BackupError::Database {
            code: code.to_owned(),
        };
        match e {
            EraseError::NoVisibleDashboard => database("no_visible_dashboard"),
            EraseError::Data(DataError::Busy) => BackupError::Busy,
            EraseError::Data(DataError::Storage) => BackupError::DiskFull,
            EraseError::Data(DataError::Unavailable) => BackupError::NoDatabase,
            EraseError::Data(_) => database("other"),
        }
    }
}

/// A bound on the input of the command, far above what the list can show: not a limit of the
/// trash, which has none.
const MAX_PURGE_IDS: usize = 100_000;

/// 1 to `MAX_PURGE_IDS` distinct well-formed ids.
fn check_ids(ids: &[String]) -> Result<(), BackupError> {
    let mut seen = HashSet::new();
    let valid = (1..=MAX_PURGE_IDS).contains(&ids.len())
        && ids.iter().all(|id| is_uuid_shape(id) && seen.insert(id));
    if valid {
        Ok(())
    } else {
        Err(BackupError::InvalidId)
    }
}

/// Takes the backup lock, saves a `pre-delete` backup (database only; failure cancels the
/// erasure), then erases. Unknown ids among known ones are ignored. Returns the number of groups
/// erased.
pub async fn purge_trash(state: &BackupState, group_ids: &[String]) -> Result<u32, BackupError> {
    check_ids(group_ids)?;
    let _guard = state.try_acquire()?;
    let db = state.root.db();
    if !blocking(move || db.is_file()).await? {
        return Err(BackupError::NoDatabase);
    }
    let ctx = DataCtx::from_backup(state);
    if check_erasable(&ctx, group_ids).await? == 0 {
        return Err(BackupError::NotFound);
    }
    create_backup(
        &state.root,
        state.clock.as_ref(),
        BackupKind::PreDelete,
        &[],
    )
    .await?;
    let erased = erase_groups(&ctx, Selection::Ids(group_ids)).await?;
    Ok(u32::try_from(erased).unwrap_or(u32::MAX))
}
