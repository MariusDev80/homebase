//! Author rule (spec http-client §9.3). Pure: no e-mail address ever leaves this function.

use super::text::{clean_text, html_to_text};
use feed_rs::model::Person;

pub const AUTHOR_MAX_CHARS: usize = 100;

/// Pick in order: first `creator` (`dc:creator`), first `author`, then any person; the first
/// candidate whose cleaned text is not empty wins.
pub fn pick_author(people: &[Person]) -> Option<String> {
    let by_role = |role: &str| people.iter().find(|p| p.role.as_deref() == Some(role));
    [by_role("creator"), by_role("author"), people.first()]
        .into_iter()
        .flatten()
        .find_map(candidate_text)
}

fn candidate_text(person: &Person) -> Option<String> {
    let name = person.name.as_deref().map(str::trim).unwrap_or("");
    let email = person.email.as_deref().map(str::trim).unwrap_or("");
    let raw = match (name.is_empty(), email.is_empty()) {
        (true, true) => return None,
        (true, false) => email.to_owned(),
        // feed-rs splits `<address> (<name>)` into an e-mail and a parenthesised name:
        // put the original shape back so that one rule handles every source.
        (false, false) if name.starts_with('(') && name.ends_with(')') => {
            format!("{email} {name}")
        }
        (false, _) => name.to_owned(),
    };
    normalize(&raw)
}

/// `<address> (<name>)` keeps the name; every remaining token that looks like an address
/// (`x@y`, with its brackets) is removed; nothing left means no author.
fn normalize(raw: &str) -> Option<String> {
    let text = raw.trim();
    let candidate = parenthesised_name(text).unwrap_or(text);
    let without_addresses = candidate
        .split_whitespace()
        .filter(|token| !looks_like_address(token))
        .collect::<Vec<_>>()
        .join(" ");
    clean_text(&html_to_text(&without_addresses), AUTHOR_MAX_CHARS)
}

fn parenthesised_name(text: &str) -> Option<&str> {
    let (address, rest) = text.split_once(char::is_whitespace)?;
    if !looks_like_address(address) {
        return None;
    }
    rest.trim().strip_prefix('(')?.strip_suffix(')')
}

fn looks_like_address(token: &str) -> bool {
    let bare = token.trim_matches(|c: char| "()<>[],;:\"'".contains(c));
    bare.split_once('@')
        .is_some_and(|(local, domain)| !local.is_empty() && !domain.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn person(name: Option<&str>, email: Option<&str>, role: Option<&str>) -> Person {
        Person {
            name: name.map(str::to_owned),
            uri: None,
            email: email.map(str::to_owned),
            role: role.map(str::to_owned),
        }
    }

    #[test]
    fn creator_alone_gives_the_name() {
        let p = [person(Some("Hypixel Team"), None, Some("creator"))];
        assert_eq!(pick_author(&p).as_deref(), Some("Hypixel Team"));
    }

    #[test]
    fn author_with_address_and_parenthesised_name_keeps_the_name() {
        let raw = [person(
            Some("invalid@example.com (Hypixel Team)"),
            None,
            Some("author"),
        )];
        assert_eq!(pick_author(&raw).as_deref(), Some("Hypixel Team"));
        // Shape produced by feed-rs: address and parenthesised name already split.
        let split = [person(
            Some("(Hypixel Team)"),
            Some("invalid@example.com"),
            Some("author"),
        )];
        assert_eq!(pick_author(&split).as_deref(), Some("Hypixel Team"));
    }

    #[test]
    fn creator_wins_over_author_whatever_the_order() {
        let p = [
            person(Some("invalid@example.com (Other)"), None, Some("author")),
            person(Some("Hypixel Team"), None, Some("creator")),
        ];
        assert_eq!(pick_author(&p).as_deref(), Some("Hypixel Team"));
    }

    #[test]
    fn bare_address_is_empty() {
        let p = [person(Some("jdoe@example.com"), None, Some("author"))];
        assert_eq!(pick_author(&p), None);
        let split = [person(None, Some("jdoe@example.com"), Some("author"))];
        assert_eq!(pick_author(&split), None);
    }

    #[test]
    fn empty_candidate_falls_through_to_the_next_one() {
        let p = [
            person(Some("jdoe@example.com"), None, Some("creator")),
            person(Some("Jane"), None, Some("author")),
        ];
        assert_eq!(pick_author(&p).as_deref(), Some("Jane"));
    }

    #[test]
    fn atom_name_and_unknown_role() {
        let atom = [person(
            Some("Jane Doe"),
            Some("jane@example.com"),
            Some("author"),
        )];
        assert_eq!(pick_author(&atom).as_deref(), Some("Jane Doe"));
        let json = [person(Some("Json Author"), None, None)];
        assert_eq!(pick_author(&json).as_deref(), Some("Json Author"));
    }

    #[test]
    fn addresses_are_removed_from_the_final_name() {
        let atom = [person(
            Some("Jane (jane@example.com)"),
            None,
            Some("author"),
        )];
        assert_eq!(pick_author(&atom).as_deref(), Some("Jane"));
        let plain = [person(Some("Jane jane@example.com"), None, Some("author"))];
        assert_eq!(pick_author(&plain).as_deref(), Some("Jane"));
        let angle = [person(Some("Jane <jane@example.com>"), None, None)];
        assert_eq!(pick_author(&angle).as_deref(), Some("Jane"));
        let only = [person(Some("(jane@example.com)"), None, None)];
        assert_eq!(pick_author(&only), None);
    }

    #[test]
    fn none_when_nothing_usable() {
        assert_eq!(pick_author(&[]), None);
        assert_eq!(pick_author(&[person(None, None, Some("author"))]), None);
        assert_eq!(pick_author(&[person(Some("  "), None, None)]), None);
    }

    #[test]
    fn long_names_are_truncated_with_an_ellipsis() {
        let p = [person(Some(&"é".repeat(150)), None, Some("creator"))];
        let author = pick_author(&p).unwrap();
        assert_eq!(author.chars().count(), 100);
        assert!(author.ends_with('…'));
    }
}
