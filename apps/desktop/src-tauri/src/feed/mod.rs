//! Feeds (spec http-client §8, §9, §11): pure parsing, cleaning and filtering (lot OH3a), then
//! the commands `feed_fetch`, `feed_items` and `feed_filter_set`, the in-memory request state
//! and the history (lot OH3b). The commands only take a target id: the URL always comes from the
//! stored, consented target.

mod author;
mod fetch;
mod filter;
mod history;
mod links;
mod parse;
mod prescan;
pub(crate) mod text;

#[cfg(test)]
mod fetch_tests;
#[cfg(test)]
mod history_tests;

pub use fetch::FeedState;
pub use filter::FeedFilter;

use crate::backup::BackupState;
use crate::data::DataCtx;
use crate::net::command_error::NetCommandError;
use crate::net::settings::NetSettingsState;
use crate::net::NetClient;
use fetch::{Env, TokioSleeper};
use history::StoredItem;
use serde::Serialize;
use tauri::State;

/// What the front gets for a source (§11.3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedSnapshot {
    pub target_id: String,
    pub fetched_at: Option<String>,
    pub from_cache: bool,
    pub not_modified: bool,
    pub final_host: Option<String>,
    pub title: Option<String>,
    pub site_url: Option<String>,
    pub filter: Option<FeedFilter>,
    pub items: Vec<StoredItem>,
}

#[tauri::command]
pub async fn feed_fetch(
    backup: State<'_, BackupState>,
    net: State<'_, NetClient>,
    feeds: State<'_, FeedState>,
    settings: State<'_, NetSettingsState>,
    target_id: String,
    force: bool,
) -> Result<FeedSnapshot, NetCommandError> {
    let ctx = DataCtx::from_backup(&backup);
    let writable = || !backup.is_restart_pending();
    let env = Env {
        ctx: &ctx,
        fetcher: &*net,
        sleeper: &TokioSleeper,
        gate: net.host_gate(),
        settings: &settings,
        feeds: &feeds,
        writable: &writable,
    };
    fetch::fetch(&env, &target_id, force).await
}

#[tauri::command]
pub async fn feed_items(
    backup: State<'_, BackupState>,
    feeds: State<'_, FeedState>,
    target_id: String,
) -> Result<FeedSnapshot, NetCommandError> {
    fetch::items(&DataCtx::from_backup(&backup), &feeds, &target_id).await
}

#[tauri::command]
pub async fn feed_filter_set(
    backup: State<'_, BackupState>,
    target_id: String,
    filter: Option<FeedFilter>,
) -> Result<Option<FeedFilter>, NetCommandError> {
    fetch::set_filter(&DataCtx::from_backup(&backup), &target_id, filter).await
}

/// One article, every text field already cleaned and bounded (§9.3).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeedItem {
    /// SHA-256 of the raw identifier, hexadecimal, truncated to 32 characters.
    pub id: String,
    pub title: Option<String>,
    pub url: Option<String>,
    /// Stored instant form (`format_instant`, UTC).
    pub published_at: Option<String>,
    pub excerpt: Option<String>,
    pub author: Option<String>,
}

/// The feed itself and its (at most 100) articles, in document order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedFeed {
    pub title: Option<String>,
    pub site_url: Option<String>,
    pub items: Vec<FeedItem>,
}

/// Every parsing failure maps to the `invalid_response` command error.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvalidFeed;
