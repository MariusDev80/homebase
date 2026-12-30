//! Resources page (docs/specs/resources.md): module declarations, bounds and DTOs. No command
//! and no SQL here.
//!
//! The largest image size and sides live in `image_format`, the only place that checks them.

use serde::{Deserialize, Serialize};

pub mod articles;
pub mod categories;
#[allow(dead_code)] // used from lot R3
pub(crate) mod image_format;
pub mod images;
pub mod links;
pub(crate) mod sweep;

#[cfg(test)]
#[path = "mod_tests.rs"]
mod tests;

#[allow(dead_code)] // used from lot R1
pub const MAX_CATEGORIES: i64 = 200;
/// A root category is at depth 1.
#[allow(dead_code)] // used from lot R1
pub const MAX_CATEGORY_DEPTH: usize = 4;
/// Code points.
#[allow(dead_code)] // used from lot R1
pub const MAX_CATEGORY_NAME_CHARS: usize = 60;
#[allow(dead_code)] // used from lot R2
pub const MAX_ARTICLES: i64 = 1_000;
/// Code points.
#[allow(dead_code)] // used from lot R2
pub const MAX_ARTICLE_TITLE_CHARS: usize = 200;
/// 32 MiB, sum of the article bodies.
#[allow(dead_code)] // used from lot R2
pub const MAX_CORPUS_BYTES: i64 = 33_554_432;
#[allow(dead_code)] // used from lot R2
pub const MAX_TAGS_PER_ARTICLE: usize = 10;
/// Code points.
#[allow(dead_code)] // used from lot R2
pub const MAX_TAG_CHARS: usize = 32;
/// Images waiting for deletion included.
#[allow(dead_code)] // used from lot R3
pub const MAX_IMAGES: i64 = 2_000;
/// Only the images with no `orphaned_at`.
#[allow(dead_code)] // used from lot R3
pub const MAX_IMAGES_PER_ARTICLE: i64 = 100;
/// 500 MiB.
#[allow(dead_code)] // used from lot R3
pub const MAX_IMAGES_TOTAL_BYTES: i64 = 524_288_000;
#[allow(dead_code)] // used from lot R2
pub const SEARCH_PAGE_ROWS: i64 = 50;
#[allow(dead_code)] // used from lot R2
pub const SEARCH_PAGE_BYTES: usize = 1_048_576;
#[allow(dead_code)] // used from lot R3
pub const ORPHAN_RETENTION_DAYS: i64 = 30;
#[allow(dead_code)] // used from lot R10
pub const MAX_LINK_CHOICES: i64 = 2_000;
#[allow(dead_code)] // used from lot R10
pub const MAX_LINK_URL_BYTES: usize = 2_048;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // used from lot R1
pub struct ResourceCategoryDto {
    pub id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)] // used from lot R1
pub struct ResourceCategoryNewDto {
    pub id: String,
    pub parent_id: Option<String>,
    pub name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)] // used from lot R1
pub struct ResourceCategoryInputDto {
    pub parent_id: Option<String>,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // used from lot R2
pub struct ResourceArticleSummaryDto {
    pub id: String,
    pub title: String,
    pub category_id: Option<String>,
    pub tags: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // used from lot R3
pub struct ResourceImageDto {
    pub id: String,
    pub path: String,
    pub width: i64,
    pub height: i64,
    pub byte_size: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // used from lot R2
pub struct ResourceArticleDto {
    pub id: String,
    pub title: String,
    pub body: String,
    pub category_id: Option<String>,
    pub tags: Vec<String>,
    pub images: Vec<ResourceImageDto>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)] // used from lot R2
pub struct ResourceArticleNewDto {
    pub id: String,
    pub title: String,
    pub category_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)] // used from lot R2
pub struct ResourceArticleInputDto {
    pub title: String,
    pub body: String,
    pub category_id: Option<String>,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // used from lot R2
pub struct ResourceSearchDocDto {
    pub id: String,
    pub title: String,
    pub body: String,
    pub category_id: Option<String>,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // used from lot R2
pub struct ResourceSearchPageDto {
    pub documents: Vec<ResourceSearchDocDto>,
    pub next: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[allow(dead_code)] // used from lot R10
pub enum LinkChoice {
    Trusted,
    Blocked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // used from lot R10
pub struct ResourceLinkChoiceDto {
    pub id: String,
    pub url: String,
    pub choice: LinkChoice,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code)] // used from lot R10
pub struct ResourceLinkChoiceInputDto {
    pub id: String,
    pub url: String,
    pub choice: LinkChoice,
}
