//! feed-rs to articles (spec http-client §9.1 to §9.3). Pure: bytes in, bounded plain-text
//! articles out. `now` is a parameter so that the date window is testable.

use super::author::pick_author;
use super::links::{entry_url, site_url};
use super::prescan::prescan;
use super::text::{clean_text, html_to_text};
use super::{FeedItem, InvalidFeed, ParsedFeed};
use crate::time::formats::format_instant;
use feed_rs::model::Entry;
use jiff::{SignedDuration, Timestamp};
use reqwest::Url;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::panic::{catch_unwind, AssertUnwindSafe};

pub const MAX_ENTRIES: usize = 100;
pub const FEED_TITLE_MAX: usize = 200;
pub const TITLE_MAX: usize = 300;
pub const EXCERPT_MAX: usize = 500;
pub(super) const MIN_PUBLISHED: &str = "1990-01-01T00:00:00Z";
pub(super) const MAX_FUTURE: SignedDuration = SignedDuration::from_hours(48);

enum Format {
    Xml,
    Json,
}

/// First non-blank byte after an optional BOM: `<` is XML, `{` is JSON, anything else is not a feed.
fn detect(body: &[u8]) -> Option<Format> {
    let body = body.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(body);
    match body.iter().find(|b| !b.is_ascii_whitespace())? {
        b'<' => Some(Format::Xml),
        b'{' => Some(Format::Json),
        _ => None,
    }
}

/// Stable identifier: SHA-256 of the raw id, hexadecimal, first 32 characters.
pub fn hash_id(raw: &str) -> String {
    let digest = Sha256::digest(raw.as_bytes());
    let mut hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    hex.truncate(32);
    hex
}

fn text_field(text: &str, max: usize) -> Option<String> {
    clean_text(&html_to_text(text), max)
}

fn published_at(entry: &Entry, now: Timestamp) -> Option<String> {
    let date = entry.published.or(entry.updated)?;
    let ts = Timestamp::from_millisecond(date.timestamp_millis()).ok()?;
    let min: Timestamp = MIN_PUBLISHED.parse().ok()?;
    let max = now.checked_add(MAX_FUTURE).unwrap_or(Timestamp::MAX);
    if ts < min || ts > max {
        return None;
    }
    Some(format_instant(ts))
}

/// Raw summary text, else raw content body.
fn raw_body(entry: &Entry) -> Option<&str> {
    entry
        .summary
        .as_ref()
        .map(|t| t.content.as_str())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| entry.content.as_ref()?.body.as_deref())
}

fn excerpt(entry: &Entry) -> Option<String> {
    let from_summary = entry
        .summary
        .as_ref()
        .and_then(|t| text_field(&t.content, EXCERPT_MAX));
    from_summary.or_else(|| {
        let body = entry.content.as_ref()?.body.as_deref()?;
        text_field(body, EXCERPT_MAX)
    })
}

/// Deterministic identifier. The parser is built with an id generator that returns an empty
/// string, so an empty `entry.id` means "the feed gave none":
/// 1. real id: hash of it (prefix-free, unchanged);
/// 2. else first non-empty link: hash of `link\0<href>` (no title: a corrected title must update
///    the article);
/// 3. else hash of `content\0<title>\0<date>\0<summary or content>`;
/// 4. everything empty: no identifier, the entry is ignored.
fn stable_id(entry: &Entry) -> Option<String> {
    if !entry.id.is_empty() {
        return Some(hash_id(&entry.id));
    }
    if let Some(href) = entry
        .links
        .iter()
        .map(|l| l.href.trim())
        .find(|h| !h.is_empty())
    {
        return Some(hash_id(&format!("link\0{href}")));
    }
    let title = entry.title.as_ref().map_or("", |t| t.content.as_str());
    let date = entry
        .published
        .or(entry.updated)
        .map(|d| d.to_rfc3339())
        .unwrap_or_default();
    let body = raw_body(entry).unwrap_or("");
    if title.trim().is_empty() && date.is_empty() && body.trim().is_empty() {
        return None;
    }
    Some(hash_id(&format!("content\0{title}\0{date}\0{body}")))
}

fn to_item(entry: &Entry, base: &Url, now: Timestamp) -> Option<FeedItem> {
    Some(FeedItem {
        id: stable_id(entry)?,
        title: entry
            .title
            .as_ref()
            .and_then(|t| text_field(&t.content, TITLE_MAX)),
        url: entry_url(base, &entry.links),
        published_at: published_at(entry, now),
        excerpt: excerpt(entry),
        author: pick_author(&entry.authors),
    })
}

/// Third-party code (feed-rs, quick-xml) can still panic on hostile input: a panic is an
/// invalid response, never a crash. Relies on `panic = "unwind"` (checked by a test).
fn guarded<T>(f: impl FnOnce() -> Result<T, InvalidFeed>) -> Result<T, InvalidFeed> {
    catch_unwind(AssertUnwindSafe(f)).unwrap_or(Err(InvalidFeed))
}

fn feed_rs_parse(body: &[u8]) -> Result<feed_rs::model::Feed, InvalidFeed> {
    feed_rs::parser::Builder::new()
        .id_generator(|_, _, _| String::new())
        .build()
        .parse(body)
        .map_err(|_| InvalidFeed)
}

/// Whole chain of §9.1 minus network and filter. `final_url` is the URL after redirects.
pub fn parse_feed(body: &[u8], final_url: &Url, now: Timestamp) -> Result<ParsedFeed, InvalidFeed> {
    match detect(body).ok_or(InvalidFeed)? {
        Format::Xml => guarded(|| prescan(body))?,
        // serde_json limits recursion (128) and the size is already bounded.
        Format::Json => {}
    }
    let feed = guarded(|| feed_rs_parse(body))?;
    let mut seen = HashSet::new();
    let items = feed
        .entries
        .iter()
        .take(MAX_ENTRIES)
        .filter_map(|e| to_item(e, final_url, now))
        .filter(|item| seen.insert(item.id.clone()))
        .collect();
    Ok(ParsedFeed {
        title: feed
            .title
            .as_ref()
            .and_then(|t| text_field(&t.content, FEED_TITLE_MAX)),
        site_url: site_url(final_url, &feed.links),
        items,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::feed::filter::{matches, FeedFilter};

    const RSS2: &[u8] = include_bytes!("fixtures/rss2_basic.xml");
    const ATOM: &[u8] = include_bytes!("fixtures/atom_basic.xml");
    const RDF: &[u8] = include_bytes!("fixtures/rss1_rdf.xml");
    const JSON: &[u8] = include_bytes!("fixtures/jsonfeed_basic.json");
    const LATIN1: &[u8] = include_bytes!("fixtures/latin1.xml");
    const INJECTION: &[u8] = include_bytes!("fixtures/html_injection.xml");
    const LINKS: &[u8] = include_bytes!("fixtures/links_mixed.xml");
    const DATES: &[u8] = include_bytes!("fixtures/dates_bogus.xml");
    const DUPLICATES: &[u8] = include_bytes!("fixtures/duplicate_ids.xml");
    const EMPTY: &[u8] = include_bytes!("fixtures/empty_channel.xml");
    const NETSCAPE: &[u8] = include_bytes!("fixtures/doctype_netscape.xml");
    const SUBSET: &[u8] = include_bytes!("fixtures/doctype_internal_subset.xml");
    const AUTHORS: &[u8] = include_bytes!("fixtures/authors_mixed.xml");
    const XENFORO: &[u8] = include_bytes!("fixtures/xenforo_skyblock_alpha.xml");

    fn now() -> Timestamp {
        "2026-03-05T00:00:00Z".parse().unwrap()
    }

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    fn parse(body: &[u8]) -> ParsedFeed {
        parse_feed(body, &url("https://example.com/feed.xml"), now()).unwrap()
    }

    fn item(
        raw_id: &str,
        title: &str,
        url: &str,
        published: Option<&str>,
        excerpt: Option<&str>,
        author: Option<&str>,
    ) -> FeedItem {
        FeedItem {
            id: hash_id(raw_id),
            title: Some(title.into()),
            url: Some(url.into()),
            published_at: published.map(Into::into),
            excerpt: excerpt.map(Into::into),
            author: author.map(Into::into),
        }
    }

    #[test]
    fn hashed_ids_are_stable_and_32_hex_characters() {
        let id = hash_id("post-1");
        assert_eq!(id.len(), 32);
        assert!(id.chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(id, hash_id("post-1"));
        assert_ne!(id, hash_id("post-2"));
        assert_eq!(parse(RSS2).items[0].id, id);
        assert_eq!(parse(RSS2).items[0].id, parse(RSS2).items[0].id);
    }

    #[test]
    fn rss2_basic() {
        let feed = parse(RSS2);
        assert_eq!(feed.title.as_deref(), Some("Example Blog"));
        assert_eq!(feed.site_url.as_deref(), Some("https://example.com/"));
        assert_eq!(
            feed.items,
            vec![
                item(
                    "post-1",
                    "First post",
                    "https://example.com/posts/1",
                    Some("2026-03-02T10:00:00.000Z"),
                    Some("Hello world again"),
                    Some("Jane Doe")
                ),
                item(
                    "post-2",
                    "Second post",
                    "https://example.com/posts/2",
                    Some("2026-03-03T11:30:00.000Z"),
                    Some("Second summary"),
                    None
                ),
            ]
        );
    }

    #[test]
    fn atom_basic() {
        let feed = parse_feed(ATOM, &url("https://example.org/atom.xml"), now()).unwrap();
        assert_eq!(feed.title.as_deref(), Some("Atom Example"));
        assert_eq!(feed.site_url.as_deref(), Some("https://example.org/"));
        assert_eq!(
            feed.items,
            vec![
                item(
                    "urn:entry:1",
                    "Atom entry",
                    "https://example.org/entries/1",
                    Some("2026-03-04T08:00:00.000Z"),
                    Some("Short summary"),
                    Some("Atom Author")
                ),
                item(
                    "urn:entry:2",
                    "Updated only",
                    "https://example.org/entries/2",
                    Some("2026-03-05T10:00:00.000Z"),
                    Some("Body text"),
                    None
                ),
            ]
        );
    }

    #[test]
    fn rss1_rdf() {
        let feed = parse(RDF);
        assert_eq!(feed.title.as_deref(), Some("RDF Example"));
        assert_eq!(feed.items.len(), 1);
        let first = &feed.items[0];
        assert_eq!(first.title.as_deref(), Some("RDF item"));
        assert_eq!(first.url.as_deref(), Some("https://example.net/a"));
        assert_eq!(
            first.published_at.as_deref(),
            Some("2026-02-01T10:00:00.000Z")
        );
        assert_eq!(first.excerpt.as_deref(), Some("RDF description"));
        assert_eq!(first.author.as_deref(), Some("Rdf Author"));
    }

    #[test]
    fn json_feed_basic() {
        let feed = parse_feed(JSON, &url("https://json.example.com/feed.json"), now()).unwrap();
        assert_eq!(feed.title.as_deref(), Some("JSON Example"));
        assert_eq!(feed.items.len(), 2);
        assert_eq!(
            feed.items[0],
            item(
                "1",
                "JSON item",
                "https://json.example.com/1",
                Some("2026-01-15T09:00:00.000Z"),
                Some("JSON summary"),
                Some("Item Author")
            )
        );
        let second = &feed.items[1];
        assert_eq!(second.title, None);
        assert_eq!(second.excerpt.as_deref(), Some("Only content"));
        assert_eq!(second.author.as_deref(), Some("Feed Author"));
    }

    #[test]
    fn latin1_is_decoded() {
        let feed = parse(LATIN1);
        assert_eq!(feed.title.as_deref(), Some("Café à Paris"));
        assert_eq!(feed.items[0].title.as_deref(), Some("Été à la mer"));
        assert_eq!(feed.items[0].excerpt.as_deref(), Some("Crème brûlée"));
    }

    #[test]
    fn invalid_octets_are_refused() {
        // A document declared UTF-8 with an invalid byte.
        let bad = b"<?xml version=\"1.0\" encoding=\"UTF-8\"?><rss version=\"2.0\"><channel><title>a\xff\xfeb</title></channel></rss>";
        assert_eq!(
            parse_feed(bad, &url("https://example.com/f"), now()),
            Err(InvalidFeed)
        );
    }

    #[test]
    fn html_injection_yields_plain_text_only() {
        let feed = parse(INJECTION);
        assert_eq!(feed.site_url, None);
        let mut all = vec![feed.title.clone().unwrap_or_default()];
        for it in &feed.items {
            all.extend([
                it.title.clone().unwrap_or_default(),
                it.excerpt.clone().unwrap_or_default(),
                it.author.clone().unwrap_or_default(),
                it.url.clone().unwrap_or_default(),
            ]);
            assert_eq!(it.url, None);
        }
        for text in &all {
            assert!(!text.contains('<'), "{text}");
            assert!(!text.contains("script"), "{text}");
            assert!(!text.contains("onerror"), "{text}");
            assert!(!text.contains("steal"), "{text}");
        }
        assert_eq!(feed.items[0].title.as_deref(), Some("Title ok"));
        assert_eq!(feed.items[0].excerpt.as_deref(), Some("Text link end"));
        assert_eq!(feed.items[0].author.as_deref(), Some("Mallory"));
        assert_eq!(feed.items[1].excerpt.as_deref(), Some("Unclosed"));
    }

    #[test]
    fn links_are_resolved_against_the_final_url_and_unsafe_ones_dropped() {
        let feed = parse_feed(LINKS, &url("https://feeds.example.com/dir/f.xml"), now()).unwrap();
        assert_eq!(
            feed.site_url.as_deref(),
            Some("https://feeds.example.com/home")
        );
        let urls: Vec<Option<&str>> = feed.items.iter().map(|i| i.url.as_deref()).collect();
        assert_eq!(
            urls,
            vec![
                Some("https://feeds.example.com/posts/a"),
                None,
                None,
                None,
                Some("https://other.example.org/p?q=1"),
                None,
            ]
        );
    }

    #[test]
    fn bogus_dates_are_null() {
        let feed = parse(DATES);
        let dates: Vec<Option<&str>> = feed
            .items
            .iter()
            .map(|i| i.published_at.as_deref())
            .collect();
        assert_eq!(
            dates,
            vec![
                None,
                None,
                Some("2026-03-02T10:00:00.000Z"),
                None,
                Some("2026-03-04T10:00:00.000Z"),
                None,
            ]
        );
    }

    #[test]
    fn duplicate_ids_keep_the_first_and_ids_are_always_hashed() {
        let feed = parse(DUPLICATES);
        let titles: Vec<_> = feed
            .items
            .iter()
            .map(|i| i.title.as_deref().unwrap())
            .collect();
        assert_eq!(titles, ["first", "no guid", "third"]);
        assert_eq!(feed.items[0].id, hash_id("same"));
        assert_ne!(feed.items[1].id, "https://dup.example.com/3");
        assert_eq!(feed.items[1].id.len(), 32);
        // The id generated by feed-rs from link and title is stable between calls.
        assert_eq!(parse(DUPLICATES).items[1].id, feed.items[1].id);
    }

    #[test]
    fn empty_channel_is_a_success_without_items() {
        let feed = parse(EMPTY);
        assert_eq!(feed.title.as_deref(), Some("Empty"));
        assert!(feed.items.is_empty());
    }

    #[test]
    fn netscape_doctype_is_accepted() {
        let feed = parse(NETSCAPE);
        assert_eq!(feed.items.len(), 1);
        assert_eq!(feed.items[0].title.as_deref(), Some("Old item"));
    }

    #[test]
    fn internal_subset_is_refused() {
        assert_eq!(
            parse_feed(SUBSET, &url("https://example.com/f"), now()),
            Err(InvalidFeed)
        );
    }

    #[test]
    fn not_a_feed_is_refused() {
        let u = url("https://example.com/f");
        for body in [
            &b""[..],
            b"   ",
            b"plain text",
            b"<html><body>hi</body></html>",
            b"{\"not\": \"a feed\"}",
            b"<rss",
        ] {
            assert_eq!(parse_feed(body, &u, now()), Err(InvalidFeed));
        }
    }

    #[test]
    fn bom_and_leading_whitespace_are_tolerated() {
        let mut body = b"\xEF\xBB\xBF".to_vec();
        body.extend_from_slice(EMPTY);
        assert_eq!(parse(&body).title.as_deref(), Some("Empty"));
        // Blank space before a document without declaration is fine.
        let bare = b"  \n<rss version=\"2.0\"><channel><title>Bare</title></channel></rss>";
        assert_eq!(parse(bare).title.as_deref(), Some("Bare"));
        // So is a line break before the declaration (common with PHP-generated feeds).
        let mut php = b"\n".to_vec();
        php.extend_from_slice(EMPTY);
        assert_eq!(parse(&php).title.as_deref(), Some("Empty"));
    }

    fn rss_with(items: &str) -> String {
        format!(
            "<rss version=\"2.0\"><channel><title>t</title><link>https://example.com/</link>{items}</channel></rss>"
        )
    }

    #[test]
    fn at_most_100_entries_are_read() {
        let items: String = (0..300)
            .map(|i| format!("<item><title>t{i}</title><guid>g{i}</guid></item>"))
            .collect();
        let feed = parse(rss_with(&items).as_bytes());
        assert_eq!(feed.items.len(), 100);
        assert_eq!(feed.items[99].title.as_deref(), Some("t99"));
    }

    #[test]
    fn long_fields_are_truncated_with_an_ellipsis_in_code_points() {
        let title = "é".repeat(1000);
        let excerpt = "mot ".repeat(400);
        let author = "É".repeat(250);
        let items = format!(
            "<item><title>{title}</title><guid>g</guid><description>{excerpt}</description><author>{author}</author></item>"
        );
        let feed_title = "T".repeat(500);
        let doc =
            rss_with(&items).replace("<title>t</title>", &format!("<title>{feed_title}</title>"));
        let feed = parse(doc.as_bytes());
        let it = &feed.items[0];
        let t = it.title.as_deref().unwrap();
        assert_eq!(t.chars().count(), 300);
        assert!(t.ends_with('…'));
        let e = it.excerpt.as_deref().unwrap();
        assert!(e.chars().count() <= 500 && e.ends_with("mot…"), "{e}");
        let a = it.author.as_deref().unwrap();
        assert_eq!(a.chars().count(), 100);
        assert!(a.ends_with('…'));
        let ft = feed.title.as_deref().unwrap();
        assert_eq!(ft.chars().count(), 200);
        assert!(ft.ends_with('…'));
    }

    #[test]
    fn bidi_and_controls_are_removed_from_every_field() {
        let items = "<item><title>a&#x202E;b&#x200B;c&#x7;d</title><guid>g</guid>\
            <description>x&#x2066;y&#xFEFF;z</description><author>q&#x202E;r</author></item>";
        let feed = parse(rss_with(items).as_bytes());
        let it = &feed.items[0];
        assert_eq!(it.title.as_deref(), Some("abcd"));
        assert_eq!(it.excerpt.as_deref(), Some("xyz"));
        assert_eq!(it.author.as_deref(), Some("qr"));
    }

    #[test]
    fn authors_mixed() {
        let feed = parse(AUTHORS);
        let authors: Vec<Option<&str>> = feed.items.iter().map(|i| i.author.as_deref()).collect();
        assert_eq!(
            authors,
            vec![
                Some("Hypixel Team"),
                Some("Hypixel Team"),
                Some("Hypixel Team"),
                None,
                None,
                Some("hypixel team"),
            ]
        );
    }

    #[test]
    fn xenforo_real_response() {
        let final_url = url("https://hypixel.net/skyblock-alpha/index.rss");
        let now: Timestamp = "2026-12-10T16:00:00Z".parse().unwrap();
        let feed = parse_feed(XENFORO, &final_url, now).unwrap();
        assert_eq!(feed.items.len(), 20);
        assert_eq!(feed.title.as_deref(), Some("SkyBlock Alpha Network"));
        assert_eq!(feed.site_url.as_deref(), Some("https://hypixel.net/"));
        assert!(feed.items.iter().all(|i| i.author.is_some()));
        assert!(feed.items.iter().all(|i| i
            .url
            .as_deref()
            .is_some_and(|u| u.starts_with("https://hypixel.net/threads/"))));
        assert!(feed.items.iter().all(|i| i.published_at.is_some()));
        assert_eq!(feed.items[0].author.as_deref(), Some("FerrumFem"));
        assert_eq!(
            feed.items[0].title.as_deref(),
            Some("Fishing Crystal and T6 Enchantments")
        );
        let ids: HashSet<_> = feed.items.iter().map(|i| &i.id).collect();
        assert_eq!(ids.len(), 20);

        let filter = FeedFilter {
            authors: vec!["Hypixel Team".into()],
            title_contains: vec![],
        };
        let kept: Vec<_> = feed.items.iter().filter(|i| matches(&filter, i)).collect();
        assert_eq!(kept.len(), 3);
        assert!(kept
            .iter()
            .all(|i| i.author.as_deref() == Some("Hypixel Team")));
        // No text field carries markup.
        for it in &feed.items {
            for t in [&it.title, &it.excerpt].into_iter().flatten() {
                assert!(!t.contains('<'), "{t}");
            }
        }
    }
}

#[cfg(test)]
mod hardening_tests {
    use super::*;

    fn now() -> Timestamp {
        "2026-03-05T00:00:00Z".parse().unwrap()
    }

    fn parse(body: &[u8]) -> Result<ParsedFeed, InvalidFeed> {
        parse_feed(
            body,
            &Url::parse("https://example.com/feed.xml").unwrap(),
            now(),
        )
    }

    fn rss(items: &str) -> String {
        format!(
            "<rss version=\"2.0\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><channel><title>t</title>{items}</channel></rss>"
        )
    }

    // ---- B1: panics of third-party code ----

    #[test]
    fn long_xml_declaration_is_refused_without_panic() {
        let doc = format!(
            "<?xml version=\"1.0\"{}encoding=\"ISO-8859-1\"?><rss version=\"2.0\"><channel><title>t</title></channel></rss>",
            " ".repeat(80)
        );
        assert_eq!(parse(doc.as_bytes()), Err(InvalidFeed));
    }

    #[test]
    fn blank_space_before_the_declaration_is_refused_without_panic() {
        let doc = format!(
            "{}<?xml version=\"1.0\" encoding=\"ISO-8859-1\"?><rss version=\"2.0\"><channel><title>t</title></channel></rss>",
            " ".repeat(70)
        );
        assert_eq!(parse(doc.as_bytes()), Err(InvalidFeed));
    }

    #[test]
    fn second_declaration_is_refused_without_panic() {
        let doc = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><rss version=\"2.0\"><channel><title>t</title><?xml version=\"1.0\" encoding=\"windows-1252\"?></channel></rss>";
        assert_eq!(parse(doc.as_bytes()), Err(InvalidFeed));
    }

    #[test]
    fn declarations_around_the_prefix_size_never_panic_in_feed_rs() {
        for spaces in 0..60 {
            let doc = format!(
                "<?xml version=\"1.0\"{}encoding=\"ISO-8859-1\"?><rss version=\"2.0\"><channel><title>t</title></channel></rss>",
                " ".repeat(spaces)
            );
            if prescan(doc.as_bytes()).is_ok() {
                // Whatever the pre-scan accepts must be safe for feed-rs itself.
                let outcome = catch_unwind(|| feed_rs::parser::parse(doc.as_bytes()).is_ok());
                assert_eq!(outcome.ok(), Some(true), "{spaces} spaces");
            }
        }
    }

    #[test]
    fn multibyte_characters_around_an_address_never_crash() {
        let authors = [
            "john@example.com\u{2014}John",
            "a@example.com\u{2026}xxxxx",
            "\u{e9}\u{e9}\u{e9}.a@example.com",
        ];
        for author in authors {
            for tag in ["author", "dc:creator", "managingEditor"] {
                let doc = rss(&format!(
                    "<item><title>x</title><guid>g</guid><{tag}>{author}</{tag}></item>"
                ));
                // Either a clean result without any address, or a refusal: never a panic.
                if let Ok(feed) = parse(doc.as_bytes()) {
                    for item in feed.items {
                        assert!(!item.author.unwrap_or_default().contains('@'));
                    }
                }
            }
        }
        let json = format!(
            "{{\"version\":\"https://jsonfeed.org/version/1.1\",\"title\":\"t\",\"items\":[{{\"id\":\"1\",\"content_text\":\"c\",\"authors\":[{{\"name\":\"{}\"}}]}}]}}",
            authors[0]
        );
        let _ = parse(json.as_bytes());
    }

    #[test]
    fn feed_rs_person_parsing_panic_is_caught() {
        // feed-rs 3.0.0 slices the author text in the middle of a multi-byte character here.
        let doc = rss("<item><title>x</title><guid>g</guid><author>john@example.com\u{2014}John</author></item>");
        assert_eq!(parse(doc.as_bytes()), Err(InvalidFeed));
    }

    #[test]
    fn a_panic_in_third_party_code_is_an_invalid_response() {
        let result: Result<(), InvalidFeed> = guarded(|| panic!("boom"));
        assert_eq!(result, Err(InvalidFeed));
    }

    #[test]
    fn profiles_never_abort_on_panic() {
        let manifest = include_str!("../../Cargo.toml");
        for line in manifest.lines() {
            let compact: String = line.split_whitespace().collect();
            assert!(
                !compact.starts_with("panic=") || !compact.contains("abort"),
                "panic = \"abort\" would defeat catch_unwind: {line}"
            );
        }
    }

    // ---- I1: deterministic identifiers ----

    fn ids(doc: &str) -> Vec<String> {
        parse(doc.as_bytes())
            .unwrap()
            .items
            .into_iter()
            .map(|i| i.id)
            .collect()
    }

    #[test]
    fn real_ids_are_hashed_unchanged() {
        let doc =
            rss("<item><title>x</title><guid>abc</guid><link>https://example.com/1</link></item>");
        assert_eq!(ids(&doc), vec![hash_id("abc")]);
    }

    #[test]
    fn rss_without_guid_or_link_has_stable_distinct_ids() {
        let doc = rss(
            "<item><title>A</title><description>one</description></item>\
             <item><title>B</title><description>two</description></item>",
        );
        let first = ids(&doc);
        assert_eq!(first.len(), 2);
        assert_ne!(first[0], first[1]);
        assert_eq!(first, ids(&doc));
    }

    #[test]
    fn atom_without_id_has_stable_ids() {
        let doc = "<feed xmlns=\"http://www.w3.org/2005/Atom\"><title>t</title>\
            <entry><title>E</title><updated>2026-03-01T00:00:00Z</updated><summary>s</summary></entry></feed>";
        let first = ids(doc);
        assert_eq!(first.len(), 1);
        assert_eq!(first, ids(doc));
    }

    #[test]
    fn json_without_id_is_stable_or_refused() {
        let doc = "{\"version\":\"https://jsonfeed.org/version/1.1\",\"title\":\"t\",\"items\":[{\"title\":\"x\",\"content_text\":\"c\"}]}";
        if let Ok(first) = parse(doc.as_bytes()) {
            assert_eq!(Ok(first), parse(doc.as_bytes()));
        }
    }

    #[test]
    fn same_link_with_another_title_keeps_the_id() {
        let a = rss("<item><title>Old title</title><link>https://example.com/p/1</link></item>");
        let b =
            rss("<item><title>Corrected title</title><link>https://example.com/p/1</link></item>");
        assert_eq!(ids(&a), ids(&b));
        assert_eq!(ids(&a), vec![hash_id("link\0https://example.com/p/1")]);
    }

    #[test]
    fn link_ids_cannot_collide_with_a_real_guid() {
        let doc = rss("<item><title>x</title><link>https://example.com/p/1</link></item>");
        assert_ne!(ids(&doc), vec![hash_id("https://example.com/p/1")]);
    }

    #[test]
    fn empty_entries_are_ignored() {
        let doc = rss("<item></item><item><title>kept</title></item>");
        let feed = parse(doc.as_bytes()).unwrap();
        assert_eq!(feed.items.len(), 1);
        assert_eq!(feed.items[0].title.as_deref(), Some("kept"));
    }

    // ---- I2: limits proven through parse_feed on documents feed-rs alone accepts ----

    #[test]
    fn feed_rs_alone_accepts_the_hostile_but_valid_bodies() {
        let attrs: String = (0..10_000).map(|i| format!(" a{i}=\"x\"")).collect();
        let wide = format!("<rss version=\"2.0\"{attrs}><channel><title>t</title></channel></rss>");
        assert!(feed_rs::parser::parse(wide.as_bytes()).is_ok());
        let deep = deep_body();
        assert!(feed_rs::parser::parse(deep.as_bytes()).is_ok());
        assert_eq!(parse(wide.as_bytes()), Err(InvalidFeed));
        assert_eq!(parse(deep.as_bytes()), Err(InvalidFeed));
    }

    fn deep_body() -> String {
        rss(&format!(
            "<item><title>t</title><x>{}{}</x></item>",
            "<a>".repeat(10_000),
            "</a>".repeat(10_000)
        ))
    }

    // ---- M6: double escaping is text ----

    #[test]
    fn double_escaped_markup_ends_as_literal_text() {
        // Expected: `<script>` is shown as text; the protection is the interpolation in the
        // front (no innerHTML), not this layer.
        let doc = rss(
            "<item><title>x</title><guid>g</guid><description>&amp;lt;script&amp;gt;x&amp;lt;/script&amp;gt;</description></item>",
        );
        let feed = parse(doc.as_bytes()).unwrap();
        assert_eq!(feed.items[0].excerpt.as_deref(), Some("<script>x</script>"));
    }
}

#[cfg(test)]
mod leading_blank_tests {
    use super::*;

    fn parse(body: &[u8]) -> Result<ParsedFeed, InvalidFeed> {
        let url = Url::parse("https://example.com/feed.xml").unwrap();
        parse_feed(body, &url, "2026-03-05T00:00:00Z".parse().unwrap())
    }

    const LATIN1_DECL: &[u8] = b"<?xml version=\"1.0\" encoding=\"ISO-8859-1\"?>";
    const UTF8_DECL: &[u8] = b"<?xml version=\"1.0\" encoding=\"UTF-8\"?>";
    const LATIN1_RSS: &[u8] =
        b"<rss version=\"2.0\"><channel><title>Caf\xE9 \xE0 Paris</title></channel></rss>";
    const UTF8_RSS: &[u8] = b"<rss version=\"2.0\"><channel><title>Plain</title></channel></rss>";

    fn doc(before: &[u8], decl: &[u8], rss: &[u8]) -> Vec<u8> {
        [before, decl, rss].concat()
    }

    #[test]
    fn line_break_before_a_latin1_declaration_is_decoded() {
        let feed = parse(&doc(b"\n", LATIN1_DECL, LATIN1_RSS)).unwrap();
        assert_eq!(feed.title.as_deref(), Some("Café à Paris"));
    }

    #[test]
    fn crlf_and_spaces_before_a_short_utf8_declaration_are_tolerated() {
        let feed = parse(&doc(b"\r\n  ", UTF8_DECL, UTF8_RSS)).unwrap();
        assert_eq!(feed.title.as_deref(), Some("Plain"));
    }

    #[test]
    fn blank_pushing_the_declaration_past_64_bytes_is_refused() {
        let blank = vec![b' '; 30];
        assert_eq!(
            parse(&doc(&blank, LATIN1_DECL, LATIN1_RSS)),
            Err(InvalidFeed)
        );
    }

    #[test]
    fn any_leading_blank_length_is_either_refused_or_safe_for_feed_rs() {
        for blank in 0..80 {
            let body = doc(&vec![b' '; blank], LATIN1_DECL, LATIN1_RSS);
            if prescan(&body).is_ok() {
                let title = catch_unwind(|| {
                    feed_rs::parser::parse(&body[..]).map(|f| f.title.map(|t| t.content))
                });
                assert_eq!(
                    title.ok().and_then(Result::ok).flatten().as_deref(),
                    Some("Café à Paris"),
                    "{blank} blanks"
                );
            }
            assert!(parse(&body).is_ok() == prescan(&body).is_ok());
        }
    }

    #[test]
    fn comment_or_text_before_the_declaration_is_refused() {
        assert_eq!(
            parse(&doc(b"<!-- c -->", UTF8_DECL, UTF8_RSS)),
            Err(InvalidFeed)
        );
        assert_eq!(parse(&doc(b"x", UTF8_DECL, UTF8_RSS)), Err(InvalidFeed));
        assert_eq!(
            parse(&doc(b" \n x ", UTF8_DECL, UTF8_RSS)),
            Err(InvalidFeed)
        );
        assert_eq!(
            parse(&doc(b"\xC2\xA0", UTF8_DECL, UTF8_RSS)),
            Err(InvalidFeed)
        );
    }
}
