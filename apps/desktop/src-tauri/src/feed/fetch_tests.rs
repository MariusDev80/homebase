//! Throughput and chain tests (spec http-client §8, §14 L16 to L24, L47, L48): the real history
//! on a temporary database, a scripted network, a fixed clock and a sleep that moves it.

use super::fetch::{fetch, items, set_filter, Env, FeedFetcher, FeedState, Sleeper};
use super::filter::FeedFilter;
use super::history_tests::{add_feed, URL};
use super::FeedSnapshot;
use crate::backup::test_support::run;
use crate::data::tests::support::{uid, Fixture, T0};
use crate::net::command_error::NetCommandError;
use crate::net::fetch::{Fetched, OutboundRequest, RawResponse};
use crate::net::host_gate::HostGate;
use crate::net::settings::{self, NetSettings, NetSettingsState};
use crate::net::{ChunkSource, NetError};
use crate::time::clock::FixedClock;
use jiff::{SignedDuration, Timestamp};
use reqwest::Url;
use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::Poll;
use std::time::Duration;

// ---- Stand-ins ----

#[derive(Clone)]
struct Canned {
    status: u16,
    content_type: Option<&'static str>,
    etag: Option<&'static str>,
    last_modified: Option<&'static str>,
    retry_after: Option<&'static str>,
    server: Option<&'static str>,
    cf_mitigated: Option<&'static str>,
    body: Vec<u8>,
}

impl Canned {
    fn status(status: u16) -> Self {
        Self {
            status,
            content_type: None,
            etag: None,
            last_modified: None,
            retry_after: None,
            server: None,
            cf_mitigated: None,
            body: Vec::new(),
        }
    }

    fn feed(body: Vec<u8>) -> Self {
        Self {
            content_type: Some("application/rss+xml; charset=utf-8"),
            body,
            ..Self::status(200)
        }
    }
}

struct Call {
    url: String,
    if_none_match: Option<String>,
    if_modified_since: Option<String>,
    at: Timestamp,
}

struct Body(Option<Vec<u8>>);

impl ChunkSource for Body {
    fn next_chunk(&mut self) -> impl Future<Output = Result<Option<Vec<u8>>, NetError>> + Send {
        std::future::ready(Ok(self.0.take()))
    }
}

struct Scripted {
    clock: Arc<FixedClock>,
    routes: Mutex<HashMap<String, VecDeque<Canned>>>,
    calls: Mutex<Vec<Call>>,
    hook: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
    /// The response is held back until this returns true (polled, never blocking a thread).
    wait_until: Mutex<Option<Arc<dyn Fn() -> bool + Send + Sync>>>,
    /// The next request is held for this many polls (others get a chance to run meanwhile).
    hold_polls: AtomicUsize,
    in_flight: Arc<AtomicUsize>,
    max_in_flight: Arc<AtomicUsize>,
    /// Set when a response was handed over: releases `BlockingSleeper`.
    responded: Arc<AtomicBool>,
}

impl Scripted {
    fn reply(&self, url: &str, canned: Canned) {
        self.routes
            .lock()
            .unwrap()
            .entry(url.to_owned())
            .or_default()
            .push_back(canned);
    }

    fn count(&self) -> usize {
        self.calls.lock().unwrap().len()
    }
}

impl FeedFetcher for Scripted {
    type Body = Body;

    fn fetch(
        &self,
        url: Url,
        request: &OutboundRequest<'_>,
    ) -> impl Future<Output = Result<Fetched<Body>, NetError>> + Send {
        self.calls.lock().unwrap().push(Call {
            url: url.to_string(),
            if_none_match: request.if_none_match.map(str::to_owned),
            if_modified_since: request.if_modified_since.map(str::to_owned),
            at: crate::time::clock::Clock::now(self.clock.as_ref()),
        });
        let hook = self.hook.lock().unwrap().clone();
        if let Some(hook) = hook {
            hook();
        }
        let canned = self
            .routes
            .lock()
            .unwrap()
            .get_mut(url.as_str())
            .and_then(VecDeque::pop_front)
            .unwrap_or_else(|| panic!("unexpected request to {url}"));
        let wait_until = self.wait_until.lock().unwrap().clone();
        let hold = self.hold_polls.swap(0, Ordering::SeqCst);
        let (in_flight, responded) = (self.in_flight.clone(), self.responded.clone());
        let now_in = in_flight.fetch_add(1, Ordering::SeqCst) + 1;
        self.max_in_flight.fetch_max(now_in, Ordering::SeqCst);
        let fetched = Fetched {
            final_url: url,
            response: RawResponse {
                status: canned.status,
                location: None,
                content_type: canned.content_type.map(str::to_owned),
                content_length: None,
                etag: canned.etag.map(str::to_owned),
                last_modified: canned.last_modified.map(str::to_owned),
                retry_after: canned.retry_after.map(str::to_owned),
                server: canned.server.map(str::to_owned),
                cf_mitigated: canned.cf_mitigated.map(str::to_owned),
                body: Body(Some(canned.body)),
            },
        };
        async move {
            let mut polls = 0usize;
            std::future::poll_fn(|cx| {
                polls += 1;
                let open = wait_until.as_ref().is_none_or(|condition| condition());
                if polls > hold && open {
                    Poll::Ready(())
                } else {
                    cx.waker().wake_by_ref();
                    Poll::Pending
                }
            })
            .await;
            in_flight.fetch_sub(1, Ordering::SeqCst);
            responded.store(true, Ordering::SeqCst);
            Ok(fetched)
        }
    }
}

/// A sleep that moves the fixed clock and remembers what it was asked.
struct ClockSleeper {
    clock: Arc<FixedClock>,
    slept: Mutex<Vec<Duration>>,
    /// Runs while "sleeping" (something changes during the wait).
    on_sleep: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
}

/// Sleeps until the scripted network has answered once; counts the sleepers.
struct BlockingSleeper {
    entered: Arc<AtomicUsize>,
    release: Arc<AtomicBool>,
}

impl Sleeper for BlockingSleeper {
    fn sleep(&self, _duration: Duration) -> impl Future<Output = ()> + Send {
        self.entered.fetch_add(1, Ordering::SeqCst);
        let release = self.release.clone();
        std::future::poll_fn(move |cx| {
            if release.load(Ordering::SeqCst) {
                Poll::Ready(())
            } else {
                cx.waker().wake_by_ref();
                Poll::Pending
            }
        })
    }
}

impl Sleeper for ClockSleeper {
    fn sleep(&self, duration: Duration) -> impl Future<Output = ()> + Send {
        self.slept.lock().unwrap().push(duration);
        let hook = self.on_sleep.lock().unwrap().clone();
        if let Some(hook) = hook {
            hook();
        }
        self.clock
            .advance(SignedDuration::try_from(duration).expect("duration"));
        std::future::ready(())
    }
}

struct Rig {
    fx: Arc<Fixture>,
    net: Arc<Scripted>,
    sleeper: ClockSleeper,
    gate: HostGate,
    settings: NetSettingsState,
    feeds: FeedState,
    writable: Arc<AtomicBool>,
    writable_fn: Box<dyn Fn() -> bool + Send + Sync>,
}

impl Rig {
    fn new() -> Self {
        let fx = Arc::new(Fixture::create());
        let writable = Arc::new(AtomicBool::new(true));
        add_feed(&fx, 1, URL, "example.com");
        Self {
            net: Arc::new(Scripted {
                clock: fx.clock.clone(),
                routes: Mutex::default(),
                calls: Mutex::default(),
                hook: Mutex::default(),
                wait_until: Mutex::default(),
                hold_polls: AtomicUsize::new(0),
                in_flight: Arc::default(),
                max_in_flight: Arc::default(),
                responded: Arc::default(),
            }),
            sleeper: ClockSleeper {
                clock: fx.clock.clone(),
                slept: Mutex::default(),
                on_sleep: Mutex::default(),
            },
            writable_fn: Box::new({
                let writable = writable.clone();
                move || writable.load(Ordering::SeqCst)
            }),
            writable,
            gate: HostGate::new(),
            settings: NetSettingsState::default(),
            feeds: FeedState::default(),
            fx,
        }
    }

    fn env<'a>(&'a self, ctx: &'a crate::data::DataCtx) -> Env<'a, Scripted, ClockSleeper> {
        self.env_with(ctx, &self.sleeper)
    }

    fn env_with<'a, S: Sleeper>(
        &'a self,
        ctx: &'a crate::data::DataCtx,
        sleeper: &'a S,
    ) -> Env<'a, Scripted, S> {
        Env {
            ctx,
            fetcher: &*self.net,
            sleeper,
            gate: &self.gate,
            settings: &self.settings,
            feeds: &self.feeds,
            writable: &self.writable_fn,
        }
    }

    fn fetch_id(&self, id: &str, force: bool) -> Result<FeedSnapshot, NetCommandError> {
        run(fetch(&self.env(&self.fx.ctx), id, force))
    }

    fn fetch(&self, force: bool) -> Result<FeedSnapshot, NetCommandError> {
        self.fetch_id(&uid(1), force)
    }

    fn advance(&self, seconds: i64) {
        self.fx.clock.advance(SignedDuration::from_secs(seconds));
    }

    fn minutes(&self, minutes: i64) {
        self.advance(minutes * 60);
    }

    fn set_interval(&self, minutes: i64) {
        run(settings::set(
            &self.fx.ctx,
            &self.settings,
            &NetSettings {
                feed_interval_minutes: minutes,
            },
        ))
        .unwrap();
    }

    fn item_count(&self) -> i64 {
        self.fx.scalar("SELECT COUNT(*) FROM feed_items")
    }
}

fn rss(items: &[(&str, &str, &str)]) -> Vec<u8> {
    let mut xml = String::from(
        r#"<?xml version="1.0"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel><title>Example feed</title><link>https://example.com/</link>"#,
    );
    for (guid, title, author) in items {
        xml.push_str(&format!(
            "<item><guid isPermaLink=\"false\">{guid}</guid><title>{title}</title>\
             <link>https://example.com/t/{guid}</link><dc:creator>{author}</dc:creator></item>"
        ));
    }
    xml.push_str("</channel></rss>");
    xml.into_bytes()
}

fn one_item() -> Vec<u8> {
    rss(&[("g1", "First", "Hypixel Team")])
}

// ---- Interval, force, validators ----

#[test]
fn second_call_inside_the_interval_comes_from_the_history_without_request() {
    let rig = Rig::new();
    rig.net.reply(URL, Canned::feed(one_item()));
    let first = rig.fetch(false).unwrap();
    assert!(!first.from_cache && !first.not_modified);
    assert_eq!(first.items.len(), 1);
    assert_eq!(first.title.as_deref(), Some("Example feed"));
    assert_eq!(first.final_host.as_deref(), Some("example.com"));
    assert_eq!(first.site_url.as_deref(), Some("https://example.com/"));
    assert_eq!(first.fetched_at.as_deref(), Some(T0));
    rig.minutes(29);
    let second = rig.fetch(false).unwrap();
    assert!(second.from_cache);
    assert_eq!(second.items.len(), 1);
    assert_eq!(second.fetched_at.as_deref(), Some(T0));
    assert_eq!(rig.net.count(), 1);
}

#[test]
fn a_new_setting_takes_effect_on_the_next_call() {
    let rig = Rig::new();
    rig.net.reply(URL, Canned::feed(one_item()));
    rig.net.reply(URL, Canned::feed(one_item()));
    rig.fetch(false).unwrap();
    rig.minutes(16);
    assert!(rig.fetch(false).unwrap().from_cache);
    rig.set_interval(15);
    assert!(!rig.fetch(false).unwrap().from_cache);
    assert_eq!(rig.net.count(), 2);
}

#[test]
fn force_needs_two_minutes() {
    let rig = Rig::new();
    rig.net.reply(URL, Canned::feed(one_item()));
    rig.net.reply(URL, Canned::feed(one_item()));
    rig.fetch(false).unwrap();
    rig.advance(90);
    assert!(rig.fetch(true).unwrap().from_cache);
    rig.advance(31);
    assert!(!rig.fetch(true).unwrap().from_cache);
    assert_eq!(rig.net.count(), 2);
}

#[test]
fn a_304_sends_the_validators_and_leaves_the_history_alone() {
    let rig = Rig::new();
    rig.net.reply(
        URL,
        Canned {
            etag: Some("\"v1\""),
            last_modified: Some("Wed, 21 Oct 2026 07:28:00 GMT"),
            ..Canned::feed(one_item())
        },
    );
    rig.net.reply(URL, Canned::status(304));
    rig.fetch(false).unwrap();
    rig.minutes(31);
    let snap = rig.fetch(false).unwrap();
    assert!(snap.not_modified && !snap.from_cache);
    assert_eq!(snap.items.len(), 1);
    assert_eq!(snap.fetched_at.as_deref(), Some("2026-01-01T00:31:00.000Z"));
    let calls = rig.net.calls.lock().unwrap();
    assert_eq!(calls[0].if_none_match, None);
    assert_eq!(calls[1].if_none_match.as_deref(), Some("\"v1\""));
    assert_eq!(
        calls[1].if_modified_since.as_deref(),
        Some("Wed, 21 Oct 2026 07:28:00 GMT")
    );
    drop(calls);
    assert_eq!(rig.item_count(), 1);
}

#[test]
fn a_304_without_a_validator_sent_is_an_invalid_response() {
    let rig = Rig::new();
    rig.net.reply(URL, Canned::status(304));
    assert_eq!(rig.fetch(false), Err(NetCommandError::InvalidResponse));
}

#[test]
fn an_oversized_validator_is_not_replayed() {
    let rig = Rig::new();
    let long: &'static str = Box::leak("x".repeat(300).into_boxed_str());
    rig.net.reply(
        URL,
        Canned {
            etag: Some(long),
            ..Canned::feed(one_item())
        },
    );
    rig.net.reply(URL, Canned::feed(one_item()));
    rig.fetch(false).unwrap();
    rig.minutes(31);
    rig.fetch(false).unwrap();
    assert_eq!(rig.net.calls.lock().unwrap()[1].if_none_match, None);
}

// ---- Back-off ----

#[test]
fn three_failures_back_off_for_twenty_minutes_even_with_a_fifteen_minute_setting() {
    let rig = Rig::new();
    rig.set_interval(15);
    for _ in 0..3 {
        rig.net.reply(URL, Canned::status(500));
    }
    rig.net.reply(URL, Canned::feed(one_item()));
    let failing = NetCommandError::UpstreamStatus {
        status: 500,
        retry_after_ms: None,
    };
    assert_eq!(rig.fetch(false), Err(failing.clone()));
    rig.minutes(16);
    assert_eq!(rig.fetch(false), Err(failing.clone()));
    rig.minutes(16);
    assert_eq!(rig.fetch(false), Err(failing));
    // 16 minutes after the third failure: still inside the 20 minute back-off.
    rig.minutes(16);
    assert_eq!(
        rig.fetch(false),
        Err(NetCommandError::Throttled {
            retry_after_ms: 4 * 60_000
        })
    );
    assert_eq!(rig.net.count(), 3);
    // `force` does not cancel it either.
    assert_eq!(
        rig.fetch(true),
        Err(NetCommandError::Throttled {
            retry_after_ms: 4 * 60_000
        })
    );
    rig.minutes(5);
    assert_eq!(rig.fetch(false).unwrap().items.len(), 1);
    assert_eq!(rig.net.count(), 4);
}

#[test]
fn a_clock_moved_backwards_counts_the_interval_as_elapsed() {
    let rig = Rig::new();
    rig.net.reply(URL, Canned::feed(one_item()));
    rig.net.reply(URL, Canned::feed(one_item()));
    rig.fetch(false).unwrap();
    rig.minutes(-120);
    assert!(!rig.fetch(false).unwrap().from_cache);
    assert_eq!(rig.net.count(), 2);
}

// ---- Host regulator ----

fn add_other_feeds(rig: &Rig) {
    add_feed(&rig.fx, 2, "https://example.com/b.rss", "example.com");
    add_feed(&rig.fx, 3, "https://example.com/c.rss", "example.com");
}

#[test]
fn a_429_with_retry_after_makes_the_sibling_source_answer_from_its_history() {
    let rig = Rig::new();
    add_other_feeds(&rig);
    let b = "https://example.com/b.rss";
    rig.net.reply(URL, Canned::feed(one_item()));
    rig.net.reply(b, Canned::feed(rss(&[("b1", "B one", "X")])));
    rig.fetch_id(&uid(1), false).unwrap();
    rig.fetch_id(&uid(2), false).unwrap();
    rig.minutes(31);
    rig.net.reply(
        URL,
        Canned {
            retry_after: Some("120"),
            ..Canned::status(429)
        },
    );
    assert_eq!(
        rig.fetch_id(&uid(1), false),
        Err(NetCommandError::UpstreamStatus {
            status: 429,
            retry_after_ms: Some(120_000)
        })
    );
    let calls = rig.net.count();
    let from_history = rig.fetch_id(&uid(2), false).unwrap();
    assert!(from_history.from_cache);
    assert_eq!(from_history.items.len(), 1);
    assert_eq!(rig.net.count(), calls);
    // Two minutes later the host is free again.
    rig.advance(121);
    rig.net.reply(b, Canned::feed(rss(&[("b1", "B one", "X")])));
    assert!(!rig.fetch_id(&uid(2), false).unwrap().from_cache);
    assert_eq!(rig.net.count(), calls + 1);
}

#[test]
fn a_429_without_retry_after_blocks_the_host_for_fifteen_minutes() {
    let rig = Rig::new();
    add_other_feeds(&rig);
    rig.net.reply(URL, Canned::status(429));
    assert_eq!(
        rig.fetch_id(&uid(1), false),
        Err(NetCommandError::UpstreamStatus {
            status: 429,
            retry_after_ms: Some(900_000)
        })
    );
    rig.minutes(10);
    assert_eq!(
        rig.fetch_id(&uid(2), false),
        Err(NetCommandError::Throttled {
            retry_after_ms: 300_000
        })
    );
}

#[test]
fn three_sources_of_one_host_are_requested_at_zero_sixty_and_one_hundred_twenty_seconds() {
    let rig = Rig::new();
    add_other_feeds(&rig);
    for url in [
        URL,
        "https://example.com/b.rss",
        "https://example.com/c.rss",
    ] {
        rig.net.reply(url, Canned::feed(one_item()));
    }
    for n in 1..=3 {
        rig.fetch_id(&uid(n), false).unwrap();
    }
    let start = crate::time::clock::Clock::now(rig.fx.clock.as_ref()).as_second() - 120;
    let at: Vec<i64> = rig
        .net
        .calls
        .lock()
        .unwrap()
        .iter()
        .map(|c| c.at.as_second() - start)
        .collect();
    assert_eq!(at, [0, 60, 120]);
    let urls: Vec<String> = rig
        .net
        .calls
        .lock()
        .unwrap()
        .iter()
        .map(|c| c.url.clone())
        .collect();
    assert_eq!(urls[0], URL);
    assert_eq!(urls[2], "https://example.com/c.rss");
    assert_eq!(rig.sleeper.slept.lock().unwrap().len(), 2);
}

#[test]
fn a_challenge_gives_blocked_and_blocks_the_host_for_an_hour() {
    let rig = Rig::new();
    add_other_feeds(&rig);
    rig.net.reply(
        URL,
        Canned {
            content_type: Some("text/html; charset=UTF-8"),
            server: Some("cloudflare"),
            ..Canned::status(403)
        },
    );
    assert_eq!(
        rig.fetch(false),
        Err(NetCommandError::Blocked {
            retry_after_ms: 3_600_000
        })
    );
    rig.minutes(31);
    assert_eq!(
        rig.fetch_id(&uid(2), false),
        Err(NetCommandError::Throttled {
            retry_after_ms: 29 * 60_000
        })
    );
    assert_eq!(rig.net.count(), 1);
    // The header form, on a 200.
    rig.minutes(30);
    rig.net.reply(
        URL,
        Canned {
            cf_mitigated: Some("challenge"),
            ..Canned::feed(one_item())
        },
    );
    assert!(matches!(
        rig.fetch(false),
        Err(NetCommandError::Blocked { .. })
    ));
    assert_eq!(rig.item_count(), 0);
}

// ---- Concurrency, content, kinds ----

async fn both<A: Future, B: Future>(a: A, b: B) -> (A::Output, B::Output) {
    let mut a = Box::pin(a);
    let mut b = Box::pin(b);
    let (mut ra, mut rb) = (None, None);
    std::future::poll_fn(|cx| {
        if ra.is_none() {
            if let Poll::Ready(value) = Pin::as_mut(&mut a).poll(cx) {
                ra = Some(value);
            }
        }
        if rb.is_none() {
            if let Poll::Ready(value) = Pin::as_mut(&mut b).poll(cx) {
                rb = Some(value);
            }
        }
        if ra.is_some() && rb.is_some() {
            Poll::Ready(())
        } else {
            Poll::Pending
        }
    })
    .await;
    (ra.unwrap(), rb.unwrap())
}

#[test]
fn html_without_challenge_is_not_a_feed() {
    let rig = Rig::new();
    rig.net.reply(
        URL,
        Canned {
            content_type: Some("text/html"),
            body: b"<html></html>".to_vec(),
            ..Canned::status(200)
        },
    );
    assert_eq!(rig.fetch(false), Err(NetCommandError::NotAFeed));
}

#[test]
fn content_type_size_and_syntax_are_checked() {
    let rig = Rig::new();
    rig.net.reply(
        URL,
        Canned {
            content_type: Some("image/png"),
            ..Canned::status(200)
        },
    );
    assert_eq!(rig.fetch(false), Err(NetCommandError::InvalidResponse));
    rig.minutes(31);
    rig.net
        .reply(URL, Canned::feed(vec![b'<'; 4 * 1024 * 1024 + 1]));
    assert_eq!(rig.fetch(false), Err(NetCommandError::TooLarge));
    rig.minutes(31);
    rig.net
        .reply(URL, Canned::feed(b"not a feed at all".to_vec()));
    assert_eq!(rig.fetch(false), Err(NetCommandError::InvalidResponse));
    assert_eq!(rig.item_count(), 0);
}

fn probe_row(rig: &Rig) {
    rig.fx.exec(&format!(
        "INSERT INTO net_targets
           (id, kind, scope, url, host, port, label, consented_at, created_at, updated_at)
         VALUES ('{}', 'tcp_probe', 'lan', NULL, '192.168.0.253', 22, 'NAS', '{T0}', '{T0}', '{T0}')",
        uid(9)
    ));
}

#[test]
fn a_probe_or_an_unknown_target_is_refused_without_request() {
    let rig = Rig::new();
    probe_row(&rig);
    assert_eq!(
        rig.fetch_id(&uid(9), false),
        Err(NetCommandError::WrongKind)
    );
    assert_eq!(
        run(items(&rig.fx.ctx, &rig.feeds, &uid(9))),
        Err(NetCommandError::WrongKind)
    );
    assert_eq!(
        run(set_filter(&rig.fx.ctx, &uid(9), None)),
        Err(NetCommandError::WrongKind)
    );
    assert_eq!(
        rig.fetch_id(&uid(42), false),
        Err(NetCommandError::NotFound)
    );
    assert_eq!(
        rig.fetch_id("not-a-uuid", false),
        Err(NetCommandError::NotFound)
    );
    assert_eq!(rig.net.count(), 0);
}

#[test]
fn feed_items_never_requests_and_reports_the_last_success() {
    let rig = Rig::new();
    let before = run(items(&rig.fx.ctx, &rig.feeds, &uid(1))).unwrap();
    assert!(before.from_cache && before.items.is_empty());
    assert_eq!(before.fetched_at, None);
    assert_eq!(before.title, None);
    rig.net.reply(URL, Canned::feed(one_item()));
    rig.fetch(false).unwrap();
    let after = run(items(&rig.fx.ctx, &rig.feeds, &uid(1))).unwrap();
    assert!(after.from_cache);
    assert_eq!(after.items.len(), 1);
    assert_eq!(after.title.as_deref(), Some("Example feed"));
    assert_eq!(after.final_host.as_deref(), Some("example.com"));
    assert_eq!(rig.net.count(), 1);
}

#[test]
fn the_filter_applies_before_storing_and_is_returned() {
    let rig = Rig::new();
    let filter = FeedFilter {
        authors: vec!["Hypixel Team".into(), "hypixel team".into()],
        title_contains: vec![],
    };
    let saved = run(set_filter(&rig.fx.ctx, &uid(1), Some(filter))).unwrap();
    assert_eq!(saved.as_ref().map(|f| f.authors.len()), Some(1));
    rig.net.reply(
        URL,
        Canned::feed(rss(&[
            ("g1", "Official", "Hypixel Team"),
            ("g2", "Thread", "Joe"),
        ])),
    );
    let snap = rig.fetch(false).unwrap();
    assert_eq!(snap.items.len(), 1);
    assert_eq!(snap.filter, saved);
    assert_eq!(rig.item_count(), 1);
    // Two empty lists mean no filter.
    let empty = FeedFilter::default();
    assert_eq!(run(set_filter(&rig.fx.ctx, &uid(1), Some(empty))), Ok(None));
    assert_eq!(rig.fx.scalar("SELECT COUNT(*) FROM feed_filters"), 0);
    assert_eq!(
        run(set_filter(
            &rig.fx.ctx,
            &uid(1),
            Some(FeedFilter {
                authors: vec!["x".repeat(101)],
                title_contains: vec![]
            })
        )),
        Err(NetCommandError::invalid("authors"))
    );
}

// ---- Target changes during the request, restoration ----

#[test]
fn a_target_deleted_during_the_request_stores_nothing() {
    let rig = Rig::new();
    rig.net.reply(URL, Canned::feed(one_item()));
    let fx = rig.fx.clone();
    *rig.net.hook.lock().unwrap() = Some(Arc::new(move || {
        let fx = fx.clone();
        let sql = format!("DELETE FROM net_targets WHERE id = '{}'", uid(1));
        std::thread::spawn(move || fx.exec(&sql)).join().unwrap();
    }));
    assert_eq!(rig.fetch(false), Err(NetCommandError::NotFound));
    assert_eq!(rig.item_count(), 0);
    assert_eq!(rig.fetch(false), Err(NetCommandError::NotFound));
    assert_eq!(rig.net.count(), 1);
}

#[test]
fn a_staged_restoration_refuses_fetch_and_filter_but_not_feed_items() {
    let rig = Rig::new();
    rig.net.reply(URL, Canned::feed(one_item()));
    rig.fetch(false).unwrap();
    let ro = rig.fx.read_only();
    let calls = rig.net.count();
    assert_eq!(
        run(fetch(&rig.env(&ro), &uid(1), true)),
        Err(NetCommandError::Unavailable)
    );
    assert_eq!(
        run(set_filter(&ro, &uid(1), None)),
        Err(NetCommandError::Unavailable)
    );
    assert_eq!(rig.net.count(), calls);
    let snap = run(items(&ro, &rig.feeds, &uid(1))).unwrap();
    assert_eq!(snap.items.len(), 1);
}

// ---- Review corrections ----

#[test]
fn two_concurrent_calls_make_one_request_and_the_second_waits_for_the_first() {
    let rig = Rig::new();
    rig.net.reply(URL, Canned::feed(one_item()));
    // The first request stays in flight for 200 polls: the second call is polled meanwhile.
    rig.net.hold_polls.store(200, Ordering::SeqCst);
    let env = rig.env(&rig.fx.ctx);
    let (a, b) = run(both(
        fetch(&env, &uid(1), false),
        fetch(&env, &uid(1), false),
    ));
    let (a, b) = (a.unwrap(), b.unwrap());
    assert_eq!(rig.net.count(), 1);
    assert_eq!(rig.net.max_in_flight.load(Ordering::SeqCst), 1);
    assert_ne!(a.from_cache, b.from_cache);
    assert_eq!(a.items.len(), 1);
    assert_eq!(b.items.len(), 1);
}

/// Three sources of one host reserve 0, 60 and 120 s. The first answer is a block; the two
/// others, woken up afterwards, must not hit the blocked host (I1).
fn three_sources_blocked_by_the_first(first_reply: Canned) {
    let rig = Rig::new();
    add_other_feeds(&rig);
    let urls = [
        URL,
        "https://example.com/b.rss",
        "https://example.com/c.rss",
    ];
    for url in urls {
        rig.net.reply(url, first_reply.clone());
    }
    let sleeper = BlockingSleeper {
        entered: Arc::default(),
        release: rig.net.responded.clone(),
    };
    // Whoever requests first answers only once the two others are asleep.
    let entered = sleeper.entered.clone();
    *rig.net.wait_until.lock().unwrap() =
        Some(Arc::new(move || entered.load(Ordering::SeqCst) >= 2));
    let env = rig.env_with(&rig.fx.ctx, &sleeper);
    let (id1, id2, id3) = (uid(1), uid(2), uid(3));
    let results = run(async {
        let (a, (b, c)) = both(
            fetch(&env, &id1, false),
            both(fetch(&env, &id2, false), fetch(&env, &id3, false)),
        )
        .await;
        [a, b, c]
    });
    assert_eq!(rig.net.count(), 1, "{results:?}");
    assert_eq!(sleeper.entered.load(Ordering::SeqCst), 2);
    let blocked = results
        .iter()
        .filter(|r| {
            matches!(
                r,
                Err(NetCommandError::UpstreamStatus { .. } | NetCommandError::Blocked { .. })
            )
        })
        .count();
    let throttled = results
        .iter()
        .filter(|r| matches!(r, Err(NetCommandError::Throttled { .. })))
        .count();
    assert_eq!((blocked, throttled), (1, 2), "{results:?}");
}

#[test]
fn a_429_on_the_first_source_stops_the_two_sleeping_ones() {
    three_sources_blocked_by_the_first(Canned {
        retry_after: Some("120"),
        ..Canned::status(429)
    });
}

#[test]
fn a_challenge_on_the_first_source_stops_the_two_sleeping_ones() {
    three_sources_blocked_by_the_first(Canned {
        content_type: Some("text/html"),
        server: Some("cloudflare"),
        ..Canned::status(403)
    });
}

/// Source 1 is fetched (no wait); source 2 then sleeps 60 s on the host spacing and `change`
/// runs during that sleep. Returns the rig and the result of the second call.
fn change_during_the_wait(
    change: impl Fn(&Arc<Fixture>, &Arc<AtomicBool>) + Send + Sync + 'static,
) -> (Rig, Result<FeedSnapshot, NetCommandError>) {
    let rig = Rig::new();
    add_feed(&rig.fx, 2, "https://example.com/b.rss", "example.com");
    rig.net.reply(URL, Canned::feed(one_item()));
    rig.fetch_id(&uid(1), false).unwrap();
    let (fx, writable) = (rig.fx.clone(), rig.writable.clone());
    *rig.sleeper.on_sleep.lock().unwrap() = Some(Arc::new(move || change(&fx, &writable)));
    let result = rig.fetch_id(&uid(2), false);
    (rig, result)
}

fn in_a_thread(fx: &Arc<Fixture>, sql: String) {
    let fx = fx.clone();
    // `exec` blocks on a runtime: not from inside the one that drives this test.
    std::thread::spawn(move || fx.exec(&sql)).join().unwrap();
}

#[test]
fn a_target_deleted_during_the_host_wait_sends_no_request() {
    let (rig, result) = change_during_the_wait(|fx, _| {
        in_a_thread(
            fx,
            format!("DELETE FROM net_targets WHERE id = '{}'", uid(2)),
        )
    });
    assert_eq!(result, Err(NetCommandError::NotFound));
    assert_eq!(rig.net.count(), 1);
}

#[test]
fn a_target_re_addressed_during_the_host_wait_answers_from_the_history_without_request() {
    let (rig, result) = change_during_the_wait(|fx, _| {
        in_a_thread(
            fx,
            format!(
                "UPDATE net_targets SET url = 'https://example.com/new.rss' WHERE id = '{}'",
                uid(2)
            ),
        )
    });
    let snapshot = result.unwrap();
    assert!(snapshot.from_cache && snapshot.items.is_empty());
    assert_eq!(rig.net.count(), 1);
}

#[test]
fn a_restoration_armed_during_the_host_wait_sends_no_request() {
    let (rig, result) =
        change_during_the_wait(|_, writable| writable.store(false, Ordering::SeqCst));
    assert_eq!(result, Err(NetCommandError::Unavailable));
    assert_eq!(rig.net.count(), 1);
}

#[test]
fn a_restoration_armed_during_the_request_writes_nothing() {
    let rig = Rig::new();
    rig.net.reply(URL, Canned::feed(one_item()));
    let writable = rig.writable.clone();
    *rig.net.hook.lock().unwrap() = Some(Arc::new(move || writable.store(false, Ordering::SeqCst)));
    assert_eq!(rig.fetch(false), Err(NetCommandError::Unavailable));
    assert_eq!(rig.item_count(), 0);
}

#[test]
fn a_target_re_addressed_during_the_request_returns_its_history_and_stores_nothing() {
    let rig = Rig::new();
    rig.net.reply(URL, Canned::feed(one_item()));
    let fx = rig.fx.clone();
    *rig.net.hook.lock().unwrap() = Some(Arc::new(move || {
        in_a_thread(
            &fx,
            format!(
                "UPDATE net_targets SET url = 'https://example.com/new.rss' WHERE id = '{}'",
                uid(1)
            ),
        )
    }));
    let snapshot = rig.fetch(false).unwrap();
    assert!(snapshot.from_cache && snapshot.items.is_empty());
    assert_eq!(rig.item_count(), 0);
}

#[test]
fn a_304_after_a_re_addressing_follows_the_same_rule() {
    let rig = Rig::new();
    rig.net.reply(
        URL,
        Canned {
            etag: Some("\"v1\""),
            ..Canned::feed(one_item())
        },
    );
    rig.net.reply(URL, Canned::status(304));
    rig.fetch(false).unwrap();
    rig.minutes(31);
    let fx = rig.fx.clone();
    *rig.net.hook.lock().unwrap() = Some(Arc::new(move || {
        in_a_thread(
            &fx,
            format!(
                "UPDATE net_targets SET url = 'https://example.com/new.rss' WHERE id = '{}'",
                uid(1)
            ),
        )
    }));
    let snapshot = rig.fetch(false).unwrap();
    assert!(snapshot.from_cache && !snapshot.not_modified);
}

#[test]
fn a_new_url_starts_a_fresh_state_without_validators_or_back_off() {
    let rig = Rig::new();
    rig.net.reply(
        URL,
        Canned {
            etag: Some("\"v1\""),
            last_modified: Some("Wed, 21 Oct 2026 07:28:00 GMT"),
            ..Canned::feed(one_item())
        },
    );
    rig.net.reply(URL, Canned::status(500));
    rig.net.reply(URL, Canned::status(500));
    rig.fetch(false).unwrap();
    rig.minutes(31);
    assert!(rig.fetch(false).is_err());
    rig.minutes(6);
    assert!(rig.fetch(false).is_err());
    // Two failures: the next attempt would wait 10 minutes. Re-address the target now.
    rig.fx.exec(&format!(
        "UPDATE net_targets SET url = 'https://example.com/new.rss' WHERE id = '{}'",
        uid(1)
    ));
    let before = run(items(&rig.fx.ctx, &rig.feeds, &uid(1))).unwrap();
    assert_eq!(
        (before.title, before.final_host, before.fetched_at),
        (None, None, None)
    );
    rig.net
        .reply("https://example.com/new.rss", Canned::feed(one_item()));
    let snapshot = rig.fetch(false).unwrap();
    assert!(!snapshot.from_cache);
    let calls = rig.net.calls.lock().unwrap();
    let last = calls.last().unwrap();
    assert_eq!(last.url, "https://example.com/new.rss");
    assert_eq!(
        (&last.if_none_match, &last.if_modified_since),
        (&None, &None)
    );
}

#[test]
fn one_failure_allows_a_new_attempt_after_the_first_back_off_step_whatever_the_setting() {
    let rig = Rig::new();
    // Default setting: 30 minutes.
    rig.net.reply(URL, Canned::status(500));
    rig.net.reply(URL, Canned::feed(one_item()));
    assert!(rig.fetch(false).is_err());
    rig.minutes(4);
    assert_eq!(
        rig.fetch(false),
        Err(NetCommandError::Throttled {
            retry_after_ms: 60_000
        })
    );
    rig.minutes(1);
    assert_eq!(rig.fetch(false).unwrap().items.len(), 1);
    assert_eq!(rig.net.count(), 2);
}
