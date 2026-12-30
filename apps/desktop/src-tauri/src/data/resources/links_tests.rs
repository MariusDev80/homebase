//! Remembered link choices (spec resources CA-R10-1 to CA-R10-3).

use super::*;
use crate::backup::test_support::run;
use crate::data::tests::support::{uid, Fixture, T0};

const LATER: &str = "2026-02-02T00:00:00.000Z";
const URL: &str = "https://a.example/";

fn input(id: u32, url: &str, choice: LinkChoice) -> ResourceLinkChoiceInputDto {
    ResourceLinkChoiceInputDto {
        id: uid(id),
        url: url.to_owned(),
        choice,
    }
}

fn set(
    f: &Fixture,
    id: u32,
    url: &str,
    choice: LinkChoice,
) -> Result<ResourceLinkChoiceDto, DataError> {
    run(set_link(&f.ctx, &input(id, url, choice)))
}

fn list(f: &Fixture) -> Vec<ResourceLinkChoiceDto> {
    run(list_links(&f.ctx)).expect("list")
}

/// A URL of exactly `len` bytes.
fn long_url(len: usize) -> String {
    format!("{URL}{}", "a".repeat(len - URL.len()))
}

// CA-R10-1.

#[test]
fn only_normalised_http_addresses_are_accepted() {
    for url in [
        URL,
        "http://a.example/",
        "https://xn--e1afmkfd.example/",
        "https://a.example:8443/",
        "https://a.example/page?x=1&y=%20",
        "https://a.example/page#part",
        "http://192.168.0.253/",
        "http://[::1]:8080/",
        &long_url(2_048),
    ] {
        assert_eq!(link_url(url), Ok(()), "{url}");
    }
    for url in [
        "",
        "javascript:alert(1)",
        "file:///C:/Windows/",
        "ftp://a.example/",
        "mailto:a@a.example",
        "https://user@a.example/",
        "https://user:pass@a.example/",
        "https://:pass@a.example/",
        "https://@a.example/",
        "https://",
        "https:///page",
        "https:a.example/",
        "HTTPS://a.example/",
        "https://A.example/",
        "https://é.example/",
        "https://%C3%A9.example/",
        "https://a.example",
        "https://a.example:443/",
        "https://a.example/a b",
        " https://a.example/",
        "https://a.example/\n",
        "https://a.example/é",
        "https://a.example/\0",
        "/relative",
        &long_url(2_049),
    ] {
        assert_eq!(link_url(url), Err(DataError::invalid("url")), "{url:?}");
    }
}

// CA-R10-2.

#[test]
fn set_creates_then_changes_the_choice_keeping_the_id_and_creation() {
    let f = Fixture::create();
    let first = set(&f, 1, URL, LinkChoice::Trusted).expect("create");
    assert_eq!((first.id.clone(), first.url.as_str()), (uid(1), URL));
    assert_eq!(first.choice, LinkChoice::Trusted);
    assert_eq!(
        (first.created_at.as_str(), first.updated_at.as_str()),
        (T0, T0)
    );
    f.at(LATER);
    let second = set(&f, 2, URL, LinkChoice::Blocked).expect("change");
    assert_eq!(second.id, uid(1));
    assert_eq!(second.choice, LinkChoice::Blocked);
    assert_eq!(
        (second.created_at.as_str(), second.updated_at.as_str()),
        (T0, LATER)
    );
    assert_eq!(list(&f), vec![second]);
}

#[test]
fn addresses_are_exact_and_listed_by_url() {
    let f = Fixture::create();
    let urls = [
        "https://b.example/",
        "https://a.example/page#b",
        "https://a.example/page",
        "http://a.example/page",
    ];
    for (n, url) in (1..).zip(urls) {
        set(&f, n, url, LinkChoice::Trusted).expect("set");
    }
    let listed: Vec<String> = list(&f).into_iter().map(|c| c.url).collect();
    assert_eq!(listed, [urls[3], urls[2], urls[1], urls[0]]);
}

#[test]
fn inputs_are_checked_and_a_used_id_is_a_conflict() {
    let f = Fixture::create();
    let mut bad = input(1, URL, LinkChoice::Trusted);
    bad.id = "nope".into();
    assert_eq!(run(set_link(&f.ctx, &bad)), Err(DataError::invalid("id")));
    assert_eq!(
        set(&f, 1, "javascript:alert(1)", LinkChoice::Trusted),
        Err(DataError::invalid("url"))
    );
    assert!(list(&f).is_empty());
    set(&f, 1, URL, LinkChoice::Trusted).expect("set");
    assert_eq!(
        set(&f, 1, "https://b.example/", LinkChoice::Trusted),
        Err(DataError::Conflict)
    );
    assert_eq!(list(&f).len(), 1);
}

#[test]
fn the_limit_refuses_a_new_address_but_not_a_known_one() {
    let f = Fixture::create();
    f.exec(&format!(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1999)
         INSERT INTO resource_link_choices (id, url, choice, created_at, updated_at)
         SELECT printf('00000000-0000-4000-8000-%012x', i),
                'https://h' || i || '.example/', 'trusted', '{T0}', '{T0}' FROM n"
    ));
    set(&f, 2_000, URL, LinkChoice::Trusted).expect("2000th");
    assert_eq!(
        set(&f, 2_001, "https://over.example/", LinkChoice::Trusted),
        Err(DataError::LimitReached)
    );
    let updated = set(&f, 2_002, URL, LinkChoice::Blocked).expect("known address");
    assert_eq!(updated.id, uid(2_000));
    assert_eq!(list(&f).len(), 2_000);
}

#[test]
fn two_simultaneous_sets_of_an_address_leave_one_row() {
    for _ in 0..10 {
        let f = Fixture::create();
        std::thread::scope(|scope| {
            let handles =
                [(1, LinkChoice::Trusted), (2, LinkChoice::Blocked)].map(|(n, choice)| {
                    let f = &f;
                    scope.spawn(move || set(f, n, URL, choice))
                });
            for handle in handles {
                handle.join().expect("thread").expect("set");
            }
        });
        assert_eq!(list(&f).len(), 1);
    }
}

// CA-R10-3.

#[test]
fn delete_tells_whether_a_choice_was_removed() {
    let f = Fixture::create();
    set(&f, 1, URL, LinkChoice::Trusted).expect("set");
    assert_eq!(run(delete_link(&f.ctx, &uid(1))), Ok(true));
    assert_eq!(run(delete_link(&f.ctx, &uid(1))), Ok(false));
    assert!(list(&f).is_empty());
}

#[test]
fn writes_are_refused_while_a_restoration_is_pending_but_not_the_read() {
    let f = Fixture::create();
    set(&f, 1, URL, LinkChoice::Trusted).expect("set");
    let mut offline = f.without_disk();
    offline.writes_allowed = false;
    for ctx in [f.read_only(), offline] {
        assert_eq!(
            run(set_link(&ctx, &input(1, URL, LinkChoice::Blocked))),
            Err(DataError::Unavailable)
        );
        assert_eq!(run(delete_link(&ctx, &uid(1))), Err(DataError::Unavailable));
    }
    let read = run(list_links(&f.read_only())).expect("read");
    assert_eq!(read.len(), 1);
    assert_eq!(read[0].choice, LinkChoice::Trusted);
}
