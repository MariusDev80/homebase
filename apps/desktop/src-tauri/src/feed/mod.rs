//! Feed reading (spec http-client §9): pure parsing, cleaning and filtering of RSS, Atom and
//! JSON Feed documents. This lot (OH3a) has no command, no database and no network access; the
//! commands, history and rate limiting arrive with OH3b.

mod author;
mod filter;
mod links;
mod parse;
mod prescan;
pub(crate) mod text;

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
