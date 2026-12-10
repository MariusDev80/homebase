//! Per-source filter (spec http-client §9.6). Pure; substring matching, never a regex.

use super::FeedItem;
use crate::net::command_error::NetCommandError;
use serde::{Deserialize, Serialize};

pub const MAX_ENTRIES: usize = 10;
pub const MAX_ENTRY_CHARS: usize = 100;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FeedFilter {
    /// Empty = every author. Compared after trimming, case-insensitively (`to_lowercase`).
    pub authors: Vec<String>,
    /// Empty = no title criterion. The title must CONTAIN one of the fragments.
    pub title_contains: Vec<String>,
}

fn normalize(s: &str) -> String {
    // `clean_text` has already made the stored author single-spaced; a filter entry typed by
    // the user gets the same treatment so that a no-break space matches a plain one.
    super::text::clean_text(s, usize::MAX)
        .unwrap_or_default()
        .to_lowercase()
}

/// (empty `authors` OR the author equals one of them) AND (empty `title_contains` OR the title
/// contains one of the fragments). An article without author is dropped as soon as an author
/// filter exists.
pub fn matches(filter: &FeedFilter, item: &FeedItem) -> bool {
    let author_ok = filter.authors.is_empty()
        || item.author.as_deref().is_some_and(|author| {
            let author = normalize(author);
            filter.authors.iter().any(|a| normalize(a) == author)
        });
    let title_ok = filter.title_contains.is_empty()
        || item.title.as_deref().is_some_and(|title| {
            let title = title.to_lowercase();
            filter
                .title_contains
                .iter()
                .any(|f| title.contains(&normalize(f)))
        });
    author_ok && title_ok
}

fn entry_valid(entry: &str) -> bool {
    let n = entry.chars().count();
    (1..=MAX_ENTRY_CHARS).contains(&n)
        && !entry.trim().is_empty()
        && !entry.chars().any(super::text::is_removed)
}

/// Bounds of §9.6: 0 to 10 entries per list, 1 to 100 characters each, no control or
/// bidirectional character. An entry is validated as typed (an inner line break is a control
/// character, hence refused). Two empty lists mean "no filter" (`None`).
pub fn validate(filter: &FeedFilter) -> Result<Option<FeedFilter>, NetCommandError> {
    let check = |list: &[String], field: &str| {
        if list.len() > MAX_ENTRIES || !list.iter().all(|e| entry_valid(e)) {
            return Err(NetCommandError::invalid(field));
        }
        Ok(())
    };
    check(&filter.authors, "authors")?;
    check(&filter.title_contains, "titleContains")?;
    if filter.authors.is_empty() && filter.title_contains.is_empty() {
        return Ok(None);
    }
    Ok(Some(FeedFilter {
        authors: dedupe(&filter.authors),
        title_contains: dedupe(&filter.title_contains),
    }))
}

/// Trimmed entries, duplicates removed (same key as the comparison: `normalize`, so a no-break
/// space does not make a distinct entry). The first spelling is kept.
fn dedupe(list: &[String]) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    list.iter()
        .map(|e| e.trim().to_owned())
        .filter(|e| seen.insert(normalize(e)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duplicates_are_removed_after_normalisation() {
        let filter = FeedFilter {
            authors: vec![
                "Hypixel Team".into(),
                " hypixel team ".into(),
                "Hypixel\u{a0}Team".into(),
                "Other".into(),
            ],
            title_contains: vec!["Patch".into(), "PATCH".into()],
        };
        let valid = validate(&filter).unwrap().unwrap();
        assert_eq!(valid.authors, ["Hypixel Team", "Other"]);
        assert_eq!(valid.title_contains, ["Patch"]);
    }

    fn item(author: Option<&str>, title: Option<&str>) -> FeedItem {
        FeedItem {
            id: "x".into(),
            title: title.map(str::to_owned),
            url: None,
            published_at: None,
            excerpt: None,
            author: author.map(str::to_owned),
        }
    }

    fn filter(authors: &[&str], titles: &[&str]) -> FeedFilter {
        FeedFilter {
            authors: authors.iter().map(|s| (*s).to_owned()).collect(),
            title_contains: titles.iter().map(|s| (*s).to_owned()).collect(),
        }
    }

    #[test]
    fn empty_filter_keeps_everything() {
        let f = FeedFilter::default();
        assert!(matches(&f, &item(None, None)));
        assert!(matches(&f, &item(Some("a"), Some("b"))));
    }

    #[test]
    fn authors_ignore_case_and_no_break_spaces() {
        let f = filter(&["Hypixel Team"], &[]);
        assert!(matches(&f, &item(Some("Hypixel Team"), None)));
        assert!(matches(&f, &item(Some("hypixel team"), None)));
        assert!(matches(&f, &item(Some("Hypixel\u{a0}Team"), None)));
        assert!(matches(&f, &item(Some("Hypixel Team\u{a0}"), None)));
        assert!(matches(
            &filter(&["  HYPIXEL team "], &[]),
            &item(Some("Hypixel Team"), None)
        ));
        assert!(!matches(&f, &item(Some("Hypixel Teams"), None)));
        assert!(!matches(&f, &item(Some("Someone"), None)));
    }

    #[test]
    fn article_without_author_is_dropped_by_an_author_filter() {
        assert!(!matches(
            &filter(&["Hypixel Team"], &[]),
            &item(None, Some("t"))
        ));
    }

    #[test]
    fn title_fragments_are_case_insensitive_substrings() {
        let f = filter(&[], &["patch", "Alpha"]);
        assert!(matches(&f, &item(None, Some("SkyBlock PATCH notes"))));
        assert!(matches(&f, &item(None, Some("the alphabet"))));
        assert!(!matches(&f, &item(None, Some("other"))));
        assert!(!matches(&f, &item(None, None)));
        // Not a regular expression.
        assert!(!matches(
            &filter(&[], &["p.tch"]),
            &item(None, Some("patch"))
        ));
    }

    #[test]
    fn both_criteria_must_hold() {
        let f = filter(&["Hypixel Team"], &["patch"]);
        assert!(matches(&f, &item(Some("Hypixel Team"), Some("Patch 1"))));
        assert!(!matches(&f, &item(Some("Hypixel Team"), Some("News"))));
        assert!(!matches(&f, &item(Some("Other"), Some("Patch 1"))));
    }

    fn invalid(f: &FeedFilter, field: &str) {
        assert_eq!(validate(f), Err(NetCommandError::invalid(field)));
    }

    #[test]
    fn validation_bounds() {
        let eleven: Vec<&str> = vec!["a"; 11];
        invalid(&filter(&eleven, &[]), "authors");
        invalid(&filter(&[], &eleven), "titleContains");
        let long = "x".repeat(101);
        invalid(&filter(&[&long], &[]), "authors");
        invalid(&filter(&[], &[&long]), "titleContains");
        invalid(&filter(&[""], &[]), "authors");
        invalid(&filter(&["   "], &[]), "authors");
        invalid(&filter(&["a\u{7}b"], &[]), "authors");
        invalid(&filter(&["a\nb"], &[]), "authors");
        invalid(&filter(&["\u{202E}abc"], &[]), "authors");
        invalid(&filter(&[], &["a\u{200B}"]), "titleContains");
        let ten: Vec<&str> = vec!["a"; 10];
        let hundred = "x".repeat(100);
        assert!(validate(&filter(&ten, &[&hundred])).unwrap().is_some());
    }

    #[test]
    fn two_empty_lists_mean_no_filter() {
        assert_eq!(validate(&FeedFilter::default()), Ok(None));
    }

    #[test]
    fn valid_entries_are_trimmed() {
        let f = validate(&filter(&[" Hypixel Team "], &[" patch"]))
            .unwrap()
            .unwrap();
        assert_eq!(f.authors, ["Hypixel Team"]);
        assert_eq!(f.title_contains, ["patch"]);
    }
}
