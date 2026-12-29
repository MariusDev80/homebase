//! History tests (spec http-client §9.7, L15 to L31): a real temporary database built with the
//! real migrations and a fixed clock; no network.

use super::filter::FeedFilter;
use super::history::{merge, read, save_filter, MergeOutcome, READ_MAX};
use super::FeedItem;
use crate::backup::test_support::run;
use crate::data::error::DataError;
use crate::data::tests::support::{uid, Fixture, T0};

pub(super) const URL: &str = "https://example.com/a.rss";
const NOW: &str = "2026-02-01T10:00:00.000Z";
const LATER: &str = "2026-02-02T10:00:00.000Z";

/// A consented feed target `uid(n)`.
pub(super) fn add_feed(fx: &Fixture, n: u32, url: &str, host: &str) {
    fx.exec(&format!(
        "INSERT INTO net_targets
           (id, kind, scope, url, host, port, label, consented_at, created_at, updated_at)
         VALUES ('{}', 'feed', 'public', '{url}', '{host}', NULL, 'Feed', '{T0}', '{T0}', '{T0}')",
        uid(n)
    ));
}

fn fixture() -> Fixture {
    let fx = Fixture::create();
    add_feed(&fx, 1, URL, "example.com");
    fx
}

fn item(n: u32, title: &str, author: Option<&str>, published_at: Option<&str>) -> FeedItem {
    FeedItem {
        id: format!("{n:032x}"),
        title: Some(title.to_owned()),
        url: Some(format!("https://example.com/threads/{n}")),
        published_at: published_at.map(str::to_owned),
        excerpt: None,
        author: author.map(str::to_owned),
    }
}

fn day(n: u32) -> String {
    format!("2026-01-{:02}T08:00:00.000Z", (n % 28) + 1)
}

fn minute(n: u32) -> String {
    format!("2025-06-01T{:02}:{:02}:00.000Z", n / 60, n % 60)
}

fn do_merge(fx: &Fixture, items: &[FeedItem]) -> MergeOutcome {
    run(merge(&fx.ctx, &uid(1), URL, items)).expect("merge")
}

fn titles(fx: &Fixture) -> Vec<String> {
    let (_, items) = run(read(&fx.ctx, &uid(1))).expect("read");
    items.into_iter().filter_map(|i| i.title).collect()
}

fn count(fx: &Fixture) -> i64 {
    fx.scalar("SELECT COUNT(*) FROM feed_items")
}

fn filter(authors: &[&str], titles: &[&str]) -> FeedFilter {
    FeedFilter {
        authors: authors.iter().map(|s| s.to_string()).collect(),
        title_contains: titles.iter().map(|s| s.to_string()).collect(),
    }
}

#[test]
fn first_fetch_inserts_with_first_seen_at_now() {
    let fx = fixture();
    fx.at(NOW);
    assert_eq!(
        do_merge(
            &fx,
            &[
                item(1, "One", None, Some(&day(1))),
                item(2, "Two", None, None)
            ]
        ),
        MergeOutcome::Merged
    );
    let (filter, items) = run(read(&fx.ctx, &uid(1))).unwrap();
    assert_eq!(filter, None);
    assert_eq!(items.len(), 2);
    assert!(items.iter().all(|i| i.first_seen_at == NOW));
}

#[test]
fn an_empty_feed_leaves_the_history_unchanged() {
    let fx = fixture();
    do_merge(&fx, &[item(1, "One", None, None)]);
    assert_eq!(do_merge(&fx, &[]), MergeOutcome::Merged);
    assert_eq!(count(&fx), 1);
}

#[test]
fn a_corrected_title_updates_the_article_and_keeps_first_seen_at() {
    let fx = fixture();
    fx.at(NOW);
    do_merge(&fx, &[item(1, "Old title", Some("A"), Some(&day(1)))]);
    fx.at(LATER);
    do_merge(&fx, &[item(1, "New title", Some("A"), Some(&day(1)))]);
    let (_, items) = run(read(&fx.ctx, &uid(1))).unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].title.as_deref(), Some("New title"));
    assert_eq!(items[0].first_seen_at, NOW);
    assert_eq!(fx.text("SELECT last_seen_at FROM feed_items"), LATER);
}

#[test]
fn an_article_gone_from_the_feed_stays() {
    let fx = fixture();
    do_merge(
        &fx,
        &[item(1, "One", None, None), item(2, "Two", None, None)],
    );
    do_merge(&fx, &[item(2, "Two", None, None)]);
    assert_eq!(count(&fx), 2);
}

#[test]
fn two_hundred_and_fifty_cumulated_articles_keep_two_hundred() {
    let fx = fixture();
    let first: Vec<_> = (0..100)
        .map(|n| item(n, "t", None, Some(&minute(n))))
        .collect();
    let second: Vec<_> = (100..200)
        .map(|n| item(n, "t", None, Some(&minute(n))))
        .collect();
    let third: Vec<_> = (200..250)
        .map(|n| item(n, "t", None, Some(&minute(n))))
        .collect();
    for batch in [&first, &second, &third] {
        do_merge(&fx, batch);
    }
    assert_eq!(count(&fx), 200);
    assert_eq!(
        fx.text("SELECT MIN(published_at) FROM feed_items"),
        minute(50)
    );
}

#[test]
fn articles_rejected_by_the_filter_are_never_inserted() {
    let fx = fixture();
    run(save_filter(
        &fx.ctx,
        &uid(1),
        Some(&filter(&["Hypixel Team"], &[])),
    ))
    .unwrap();
    do_merge(
        &fx,
        &[
            item(1, "Official", Some("hypixel team"), None),
            item(2, "Player thread", Some("Someone"), None),
            item(3, "No author", None, None),
        ],
    );
    assert_eq!(count(&fx), 1);
    assert_eq!(titles(&fx), ["Official"]);
}

#[test]
fn a_tighter_filter_hides_at_read_without_deleting() {
    let fx = fixture();
    do_merge(
        &fx,
        &[
            item(1, "Patch notes", Some("Hypixel Team"), None),
            item(2, "Other", Some("Someone"), None),
        ],
    );
    assert_eq!(titles(&fx).len(), 2);
    run(save_filter(
        &fx.ctx,
        &uid(1),
        Some(&filter(&["Hypixel Team"], &[])),
    ))
    .unwrap();
    assert_eq!(titles(&fx), ["Patch notes"]);
    assert_eq!(count(&fx), 2);
    run(save_filter(&fx.ctx, &uid(1), None)).unwrap();
    assert_eq!(titles(&fx).len(), 2);
}

#[test]
fn read_sorts_by_publication_then_first_seen_and_returns_fifty() {
    let fx = fixture();
    fx.at(NOW);
    let items: Vec<_> = (0..60)
        .map(|n| item(n, &format!("T{n}"), None, Some(&minute(n))))
        .collect();
    do_merge(&fx, &items);
    // No publication date: sorted by first_seen_at, far more recent than the others.
    fx.at("2026-03-01T00:00:00.000Z");
    do_merge(&fx, &[item(900, "Undated", None, None)]);
    let (_, read_items) = run(read(&fx.ctx, &uid(1))).unwrap();
    assert_eq!(read_items.len(), READ_MAX);
    assert_eq!(read_items[0].title.as_deref(), Some("Undated"));
    assert_eq!(read_items[1].title.as_deref(), Some("T59"));
    assert_eq!(read_items[49].title.as_deref(), Some("T11"));
}

#[test]
fn invalid_rows_are_ignored_at_read() {
    let fx = fixture();
    do_merge(&fx, &[item(1, "Valid", None, None)]);
    let bad_id = "z".repeat(32);
    // (item_id, title, url, published_at): each one breaks a bound that the commands enforce.
    let rows = [
        (bad_id, "'bad id'", "NULL", "NULL"),
        (
            format!("{:032x}", 10),
            "'bad url'",
            "'javascript:alert(1)'",
            "NULL",
        ),
        (
            format!("{:032x}", 11),
            "'private'",
            "'https://192.168.1.1/x'",
            "NULL",
        ),
        (
            format!("{:032x}", 12),
            "'a' || char(10) || 'b'",
            "NULL",
            "NULL",
        ),
        (format!("{:032x}", 13), "'bad date'", "NULL", "'yesterday'"),
    ];
    for (id, title, url, published) in rows {
        fx.exec_unchecked(&format!(
            "INSERT INTO feed_items (target_id, item_id, title, url, published_at, excerpt,
               author, first_seen_at, last_seen_at)
             VALUES ('{}', '{id}', {title}, {url}, {published}, NULL, NULL, '{T0}', '{T0}')",
            uid(1)
        ));
    }
    assert_eq!(count(&fx), 6);
    assert_eq!(titles(&fx), ["Valid"]);
}

#[test]
fn a_deleted_target_gets_nothing_inserted() {
    let fx = fixture();
    fx.exec(&format!("DELETE FROM net_targets WHERE id = '{}'", uid(1)));
    assert_eq!(
        do_merge(&fx, &[item(1, "One", None, None)]),
        MergeOutcome::TargetChanged
    );
    assert_eq!(count(&fx), 0);
}

#[test]
fn a_target_with_a_new_url_gets_nothing_inserted() {
    let fx = fixture();
    fx.exec(&format!(
        "UPDATE net_targets SET url = 'https://example.com/new.rss' WHERE id = '{}'",
        uid(1)
    ));
    assert_eq!(
        do_merge(&fx, &[item(1, "One", None, None)]),
        MergeOutcome::TargetChanged
    );
    assert_eq!(count(&fx), 0);
}

#[test]
fn deleting_the_target_removes_its_filter_and_history() {
    let fx = fixture();
    run(save_filter(&fx.ctx, &uid(1), Some(&filter(&["A"], &[])))).unwrap();
    do_merge(&fx, &[item(1, "One", Some("A"), None)]);
    fx.exec(&format!("DELETE FROM net_targets WHERE id = '{}'", uid(1)));
    assert_eq!(count(&fx), 0);
    assert_eq!(fx.scalar("SELECT COUNT(*) FROM feed_filters"), 0);
}

#[test]
fn writes_are_refused_when_a_restoration_is_staged_but_reads_stay_allowed() {
    let fx = fixture();
    do_merge(&fx, &[item(1, "One", None, None)]);
    let ro = fx.read_only();
    assert_eq!(
        run(merge(&ro, &uid(1), URL, &[item(2, "Two", None, None)])),
        Err(DataError::Unavailable)
    );
    assert_eq!(
        run(save_filter(&ro, &uid(1), Some(&filter(&["A"], &[])))),
        Err(DataError::Unavailable)
    );
    assert_eq!(run(read(&ro, &uid(1))).unwrap().1.len(), 1);
    assert_eq!(count(&fx), 1);
}

#[test]
fn save_filter_needs_an_existing_feed_target() {
    let fx = fixture();
    assert_eq!(
        run(save_filter(&fx.ctx, &uid(77), Some(&filter(&["A"], &[])))),
        Ok(false)
    );
    assert_eq!(fx.scalar("SELECT COUNT(*) FROM feed_filters"), 0);
}

#[test]
fn published_dates_outside_the_window_are_ignored_at_read() {
    let fx = fixture();
    do_merge(
        &fx,
        &[item(1, "Valid", None, Some("2025-12-31T00:00:00.000Z"))],
    );
    do_merge(
        &fx,
        &[
            item(2, "Epoch", None, Some("1970-01-01T00:00:00.000Z")),
            item(3, "Far future", None, Some("2099-01-01T00:00:00.000Z")),
            item(4, "Just inside", None, Some("2026-01-02T23:00:00.000Z")),
        ],
    );
    assert_eq!(count(&fx), 4);
    assert_eq!(titles(&fx), ["Just inside", "Valid"]);
}

#[test]
fn pruning_and_reading_break_ties_the_same_way() {
    let fx = fixture();
    let all: Vec<_> = (0..205)
        .map(|n| item(n, "t", None, Some(&minute(0))))
        .collect();
    for batch in all.chunks(100) {
        do_merge(&fx, batch);
    }
    assert_eq!(count(&fx), 200);
    let has = |n: u32| {
        fx.scalar(&format!(
            "SELECT COUNT(*) FROM feed_items WHERE item_id = '{n:032x}'"
        ))
    };
    // Same date, same first_seen_at: the smallest identifiers are the ones that are read first,
    // so they are the ones kept.
    assert_eq!((has(0), has(199), has(204)), (1, 1, 0));
    let (_, read_items) = run(read(&fx.ctx, &uid(1))).unwrap();
    assert_eq!(read_items[0].id, format!("{:032x}", 0));
}

#[test]
fn the_snapshot_and_its_items_have_the_exact_wire_keys() {
    use super::history::StoredItem;
    use super::FeedSnapshot;
    use serde_json::json;
    let snapshot = FeedSnapshot {
        target_id: "t".into(),
        fetched_at: Some(NOW.into()),
        from_cache: false,
        not_modified: true,
        final_host: Some("example.com".into()),
        title: Some("Feed".into()),
        site_url: Some("https://example.com/".into()),
        filter: Some(filter(&["A"], &["b"])),
        items: vec![
            StoredItem {
                id: "0".repeat(32),
                title: Some("T".into()),
                url: Some("https://example.com/x".into()),
                published_at: Some(NOW.into()),
                first_seen_at: NOW.into(),
                excerpt: Some("E".into()),
                author: Some("A".into()),
            },
            StoredItem {
                id: "1".repeat(32),
                title: None,
                url: None,
                published_at: None,
                first_seen_at: NOW.into(),
                excerpt: None,
                author: None,
            },
        ],
    };
    assert_eq!(
        serde_json::to_value(&snapshot).unwrap(),
        json!({
            "targetId": "t", "fetchedAt": NOW, "fromCache": false, "notModified": true,
            "finalHost": "example.com", "title": "Feed", "siteUrl": "https://example.com/",
            "filter": { "authors": ["A"], "titleContains": ["b"] },
            "items": [
                { "id": "0".repeat(32), "title": "T", "url": "https://example.com/x",
                  "publishedAt": NOW, "firstSeenAt": NOW, "excerpt": "E", "author": "A" },
                { "id": "1".repeat(32), "title": null, "url": null, "publishedAt": null,
                  "firstSeenAt": NOW, "excerpt": null, "author": null }
            ]
        })
    );
    let empty = FeedSnapshot {
        fetched_at: None,
        final_host: None,
        title: None,
        site_url: None,
        filter: None,
        items: vec![],
        ..snapshot
    };
    let value = serde_json::to_value(&empty).unwrap();
    assert_eq!(value["filter"], json!(null));
    assert_eq!(value["fetchedAt"], json!(null));
    assert_eq!(value["items"], json!([]));
}
