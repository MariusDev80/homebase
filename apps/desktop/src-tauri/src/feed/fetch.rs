//! Fetch chain oSome(filter) => super::filter::validate(&filter)?, a feed (spec http-client §8, §9.1): writable, target lock, interval and
//! back-off, per-host regulator, request, parsing, merge into the history. Generic over the
//! network (`FeedFetcher`) and over the sleep (`Sleeper`) so that tests use neither.

use super::filter::FeedFilter;
use super::history::{self, MergeOutcome, StoredItem};
use super::parse::parse_feed;
use super::FeedSnapshot;
use crate::data::DataCtx;
use crate::net::command_error::NetCommandError;
use crate::net::fetch::{is_challenge, parse_retry_after, Fetched, OutboundRequest};
use crate::net::host_gate::HostGate;
use crate::net::settings::{self, NetSettingsState};
use crate::net::targets::{store, NetTarget, TargetKind};
use crate::net::url_policy::UrlPolicyError;
use crate::net::{read_limited, ChunkSource, NetClient, NetError, PermittedBody, ResponseSource};
use reqwest::Url;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const FEED_MAX_BYTES: usize = 4 * 1024 * 1024;
pub const FEED_TOTAL_TIMEOUT: Duration = Duration::from_secs(15);
pub const FEED_DEADLINE: Duration = Duration::from_secs(30);
/// Smallest gap between two requests of one source when the user forces a refresh.
pub const FORCE_MIN_INTERVAL_MS: i64 = 120_000;
pub const CHALLENGE_BACKOFF_MS: u64 = 3_600_000;
const RETRY_AFTER_DEFAULT_MS: u64 = 15 * 60_000;
const BACKOFF_BASE_MS: i64 = 5 * 60_000;
const BACKOFF_MAX_MS: i64 = 2 * 3_600_000;
const VALIDATOR_MAX_LEN: usize = 256;

const ACCEPT: &str = "application/rss+xml, application/atom+xml, application/feed+json, \
                      application/xml;q=0.9, text/xml;q=0.9";
const ACCEPTED_TYPES: [&str; 7] = [
    "application/rss+xml",
    "application/atom+xml",
    "application/rdf+xml",
    "application/xml",
    "text/xml",
    "application/feed+json",
    "application/json",
];

// ---- Seams ----

/// The public network, as far as a feed is concerned (`NetClient` in production).
pub(crate) trait FeedFetcher: Sync {
    type Body: ChunkSource + Send;

    fn fetch(
        &self,
        url: Url,
        request: &OutboundRequest<'_>,
    ) -> impl std::future::Future<Output = Result<Fetched<Self::Body>, NetError>> + Send;
}

impl FeedFetcher for NetClient {
    type Body = PermittedBody<ResponseSource>;

    fn fetch(
        &self,
        url: Url,
        request: &OutboundRequest<'_>,
    ) -> impl std::future::Future<Output = Result<Fetched<Self::Body>, NetError>> + Send {
        self.fetch_public(url, request)
    }
}

pub(crate) trait Sleeper: Sync {
    fn sleep(&self, duration: Duration) -> impl std::future::Future<Output = ()> + Send;
}

pub(crate) struct TokioSleeper;

impl Sleeper for TokioSleeper {
    fn sleep(&self, duration: Duration) -> impl std::future::Future<Output = ()> + Send {
        tokio::time::sleep(duration)
    }
}

// ---- In-memory state (§8.3, §8.5) ----

/// Request pacing of a source, behind the per-source lock (one request in flight).
#[derive(Default)]
struct Gating {
    /// URL this state was built for: another URL means a new identity, a fresh state.
    url: String,
    etag: Option<String>,
    last_modified: Option<String>,
    last_attempt_ms: Option<i64>,
    failures: u32,
}

/// What the last success told us; readable without waiting for a request in flight.
#[derive(Default, Clone)]
struct Meta {
    url: String,
    succeeded: bool,
    fetched_at: Option<String>,
    final_host: Option<String>,
    title: Option<String>,
    site_url: Option<String>,
}

#[derive(Default)]
struct Slot {
    gating: tokio::sync::Mutex<Gating>,
    meta: Mutex<Meta>,
}

impl Slot {
    fn meta(&self) -> Meta {
        self.meta.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn set_meta(&self, meta: Meta) {
        *self.meta.lock().unwrap_or_else(|e| e.into_inner()) = meta;
    }
}

/// One slot per target id (created only for existing feed targets).
#[derive(Default)]
pub struct FeedState {
    slots: Mutex<HashMap<String, Arc<Slot>>>,
}

impl FeedState {
    fn slot(&self, id: &str) -> Arc<Slot> {
        let mut slots = self.slots.lock().unwrap_or_else(|e| e.into_inner());
        Arc::clone(slots.entry(id.to_owned()).or_default())
    }

    fn peek(&self, id: &str) -> Option<Arc<Slot>> {
        let slots = self.slots.lock().unwrap_or_else(|e| e.into_inner());
        slots.get(id).cloned()
    }

    fn forget(&self, id: &str) {
        let mut slots = self.slots.lock().unwrap_or_else(|e| e.into_inner());
        slots.remove(id);
    }
}

pub(crate) struct Env<'a, F, S> {
    pub ctx: &'a DataCtx,
    pub fetcher: &'a F,
    pub sleeper: &'a S,
    pub gate: &'a HostGate,
    pub settings: &'a NetSettingsState,
    pub feeds: &'a FeedState,
    /// Live state of the restoration lock (the `DataCtx` copy is frozen at the command start).
    pub writable: &'a (dyn Fn() -> bool + Sync),
}

impl<F, S> Env<'_, F, S> {
    fn ensure_writable(&self) -> Result<(), NetCommandError> {
        self.ctx.ensure_writable()?;
        if (self.writable)() {
            Ok(())
        } else {
            Err(NetCommandError::Unavailable)
        }
    }
}

// ---- Pure rules ----

/// After `failures` consecutive failures: min(2^(n-1) x 5 min, 2 h); 0 without failure.
fn backoff_ms(failures: u32) -> i64 {
    if failures == 0 {
        return 0;
    }
    (BACKOFF_BASE_MS << (failures - 1).min(10)).min(BACKOFF_MAX_MS)
}

/// A validator is replayed as is if it is short visible ASCII (§8.3).
fn clean_validator(value: Option<String>) -> Option<String> {
    value.filter(|v| {
        !v.is_empty()
            && v.len() <= VALIDATOR_MAX_LEN
            && v.bytes().all(|b| (0x20..=0x7e).contains(&b))
    })
}

fn map_net_error(error: NetError) -> NetCommandError {
    match error {
        NetError::Unavailable => NetCommandError::ClientUnavailable,
        NetError::Forbidden | NetError::Network => NetCommandError::Network,
        NetError::Timeout => NetCommandError::Timeout,
        NetError::Status(status) => NetCommandError::UpstreamStatus {
            status,
            retry_after_ms: None,
        },
        NetError::TooLarge => NetCommandError::TooLarge,
        NetError::UnexpectedContentType | NetError::InvalidRedirect => {
            NetCommandError::InvalidResponse
        }
        NetError::ForbiddenUrl(UrlPolicyError::Scheme) => NetCommandError::InsecureRedirect,
        NetError::ForbiddenUrl(_) | NetError::ForbiddenAddress | NetError::LocalName => {
            NetCommandError::ForbiddenAddress
        }
        NetError::Dns => NetCommandError::Dns,
        NetError::TooManyRedirects => NetCommandError::TooManyRedirects,
        NetError::InsecureRedirect => NetCommandError::InsecureRedirect,
        NetError::Challenge => NetCommandError::Blocked {
            retry_after_ms: CHALLENGE_BACKOFF_MS,
        },
    }
}

// ---- One request ----

struct Failure {
    error: NetCommandError,
    /// Block the whole host for this long (429, 503, challenge).
    block_host_ms: Option<u64>,
}

impl Failure {
    fn plain(error: NetCommandError) -> Self {
        Self {
            error,
            block_host_ms: None,
        }
    }
}

enum Reply {
    NotModified,
    Fresh {
        final_url: Url,
        etag: Option<String>,
        last_modified: Option<String>,
        body: Vec<u8>,
    },
}

/// Status, challenge and content type rules (§8.2, §8.6), then the bounded body read.
async fn request_feed<F: FeedFetcher>(
    fetcher: &F,
    url: Url,
    etag: Option<&str>,
    last_modified: Option<&str>,
) -> Result<Reply, Failure> {
    let request = OutboundRequest {
        accept: ACCEPT,
        if_none_match: etag,
        if_modified_since: last_modified,
        timeout: FEED_TOTAL_TIMEOUT,
    };
    let validator_sent = etag.is_some() || last_modified.is_some();
    let mut fetched = fetcher
        .fetch(url, &request)
        .await
        .map_err(|error| match error {
            NetError::Challenge => Failure {
                error: map_net_error(error),
                block_host_ms: Some(CHALLENGE_BACKOFF_MS),
            },
            other => Failure::plain(map_net_error(other)),
        })?;
    let response = &fetched.response;
    if is_challenge(
        response.status,
        response.content_type.as_deref(),
        response.server.as_deref(),
        response.cf_mitigated.as_deref(),
    ) {
        // The body of a challenge is never read (§8.6).
        return Err(Failure {
            error: map_net_error(NetError::Challenge),
            block_host_ms: Some(CHALLENGE_BACKOFF_MS),
        });
    }
    match response.status {
        304 if validator_sent => return Ok(Reply::NotModified),
        304 => return Err(Failure::plain(NetCommandError::InvalidResponse)),
        status @ (429 | 503) => {
            let wait = parse_retry_after(response.retry_after.as_deref())
                .unwrap_or(RETRY_AFTER_DEFAULT_MS);
            return Err(Failure {
                error: NetCommandError::UpstreamStatus {
                    status,
                    retry_after_ms: Some(wait),
                },
                block_host_ms: Some(wait),
            });
        }
        status if !(200..=299).contains(&status) => {
            return Err(Failure::plain(NetCommandError::UpstreamStatus {
                status,
                retry_after_ms: None,
            }));
        }
        _ => {}
    }
    let content_type = response
        .content_type
        .as_deref()
        .and_then(|value| value.split(';').next())
        .map(|value| value.trim().to_ascii_lowercase());
    match content_type.as_deref() {
        Some("text/html") => return Err(Failure::plain(NetCommandError::NotAFeed)),
        Some(kind) if ACCEPTED_TYPES.contains(&kind) => {}
        _ => return Err(Failure::plain(NetCommandError::InvalidResponse)),
    }
    if response
        .content_length
        .is_some_and(|length| length > FEED_MAX_BYTES as u64)
    {
        return Err(Failure::plain(NetCommandError::TooLarge));
    }
    let etag = clean_validator(response.etag.clone());
    let last_modified = clean_validator(response.last_modified.clone());
    let body = read_limited(&mut fetched.response.body, FEED_MAX_BYTES)
        .await
        .map_err(|error| Failure::plain(map_net_error(error)))?;
    Ok(Reply::Fresh {
        final_url: fetched.final_url,
        etag,
        last_modified,
        body,
    })
}

// ---- Commands' logic ----

/// The feed target, or `not_found` (absent or invalid) / `wrong_kind` (a probe).
async fn feed_target(ctx: &DataCtx, id: &str) -> Result<(NetTarget, String), NetCommandError> {
    let target = store::find(ctx, id)
        .await?
        .ok_or(NetCommandError::NotFound)?;
    if target.kind != TargetKind::Feed {
        return Err(NetCommandError::WrongKind);
    }
    let url = target.url.clone().ok_or(NetCommandError::NotFound)?;
    Ok((target, url))
}

async fn snapshot(
    ctx: &DataCtx,
    target_id: &str,
    meta: &Meta,
    from_cache: bool,
    not_modified: bool,
) -> Result<FeedSnapshot, NetCommandError> {
    let (filter, items): (Option<FeedFilter>, Vec<StoredItem>) =
        history::read(ctx, target_id).await?;
    Ok(FeedSnapshot {
        target_id: target_id.to_owned(),
        fetched_at: meta.fetched_at.clone(),
        from_cache,
        not_modified,
        final_host: meta.final_host.clone(),
        title: meta.title.clone(),
        site_url: meta.site_url.clone(),
        filter,
        items,
    })
}

/// Meta of the slot if it was built for this URL, else empty.
fn meta_for(slot: Option<&Arc<Slot>>, url: &str) -> Meta {
    slot.map(|slot| slot.meta())
        .filter(|meta| meta.url == url)
        .unwrap_or_default()
}

/// §8.5: the history if there is something to show (or a call already succeeded), else
/// `throttled`.
async fn cached_or_throttled(
    ctx: &DataCtx,
    target_id: &str,
    meta: &Meta,
    retry_after_ms: u64,
) -> Result<FeedSnapshot, NetCommandError> {
    let cached = snapshot(ctx, target_id, meta, true, false).await?;
    if cached.items.is_empty() && !meta.succeeded {
        return Err(NetCommandError::Throttled {
            retry_after_ms: retry_after_ms.max(1),
        });
    }
    Ok(cached)
}

/// `feed_items`: history only, never a request.
pub(crate) async fn items(
    ctx: &DataCtx,
    feeds: &FeedState,
    target_id: &str,
) -> Result<FeedSnapshot, NetCommandError> {
    let (_, url) = feed_target(ctx, target_id).await?;
    let meta = meta_for(feeds.peek(target_id).as_ref(), &url);
    snapshot(ctx, target_id, &meta, true, false).await
}

/// `feed_filter_set`: validated, duplicates removed, two empty lists = no filter.
pub(crate) async fn set_filter(
    ctx: &DataCtx,
    target_id: &str,
    filter: Option<FeedFilter>,
) -> Result<Option<FeedFilter>, NetCommandError> {
    ctx.ensure_writable()?;
    let filter = match filter {
        Some(filter) => super::filter::validate(&filter)?,
        None => None,
    };
    feed_target(ctx, target_id).await?;
    if !history::save_filter(ctx, target_id, filter.as_ref()).await? {
        return Err(NetCommandError::NotFound);
    }
    Ok(filter)
}

/// `feed_fetch`, §8.5 order: writable, target lock, interval and back-off, host regulator,
/// request (then history merge).
pub(crate) async fn fetch<F: FeedFetcher, S: Sleeper>(
    env: &Env<'_, F, S>,
    target_id: &str,
    force: bool,
) -> Result<FeedSnapshot, NetCommandError> {
    let ctx = env.ctx;
    env.ensure_writable()?;
    if let Err(error) = feed_target(ctx, target_id).await {
        if error == NetCommandError::NotFound {
            env.feeds.forget(target_id);
        }
        return Err(error);
    }
    let slot = env.feeds.slot(target_id);
    let mut gating = slot.gating.lock().await;
    // Authoritative read: the target may have changed while this call waited for the lock.
    let (target, url) = match feed_target(ctx, target_id).await {
        Ok(found) => found,
        Err(error) => {
            if error == NetCommandError::NotFound {
                drop(gating);
                env.feeds.forget(target_id);
            }
            return Err(error);
        }
    };
    if gating.url != url {
        *gating = Gating {
            url: url.clone(),
            ..Gating::default()
        };
        slot.set_meta(Meta {
            url: url.clone(),
            ..Meta::default()
        });
    }

    let now = ctx.clock.now();
    let now_ms = now.as_millisecond();
    let minutes = settings::interval_minutes(ctx, env.settings).await?;
    // Failures in progress: the back-off sets the wait instead of the interval (§8.1); `force`
    // is at least 2 minutes and never cancels the back-off. No failure: the interval.
    let backoff = backoff_ms(gating.failures);
    let spacing_ms = match (force, gating.failures) {
        (true, _) => FORCE_MIN_INTERVAL_MS.max(backoff),
        (false, 0) => i64::from(minutes) * 60_000,
        (false, _) => backoff,
    };
    if let Some(last) = gating.last_attempt_ms {
        let elapsed = now_ms - last;
        // A clock moved backwards (elapsed < 0) counts the interval as elapsed (§8.4).
        if (0..spacing_ms).contains(&elapsed) {
            let remaining = (spacing_ms - elapsed) as u64;
            return cached_or_throttled(ctx, target_id, &slot.meta(), remaining).await;
        }
    }
    match env.gate.reserve(&target.host, now) {
        Err(retry_after_ms) => {
            return cached_or_throttled(ctx, target_id, &slot.meta(), retry_after_ms).await;
        }
        Ok(wait) if !wait.is_zero() => {
            env.sleeper.sleep(wait).await;
            // Nothing was checked while waiting: restoration, target, host block (I1).
            env.ensure_writable()?;
            match feed_target(ctx, target_id).await {
                Err(NetCommandError::NotFound) => {
                    env.feeds.forget(target_id);
                    return Err(NetCommandError::NotFound);
                }
                Err(error) => return Err(error),
                Ok((_, current)) if current != url => {
                    return items(ctx, env.feeds, target_id).await;
                }
                Ok(_) => {}
            }
            if let Some(ms) = env.gate.blocked_for(&target.host, ctx.clock.now()) {
                return cached_or_throttled(ctx, target_id, &slot.meta(), ms).await;
            }
        }
        Ok(_) => {}
    }

    let parsed_url = Url::parse(&url).map_err(|_| NetCommandError::NotFound)?;
    let attempt_at = ctx.clock.now();
    gating.last_attempt_ms = Some(attempt_at.as_millisecond());
    let outcome = tokio::time::timeout(
        FEED_DEADLINE,
        request_feed(
            env.fetcher,
            parsed_url,
            gating.etag.as_deref(),
            gating.last_modified.as_deref(),
        ),
    )
    .await
    .unwrap_or_else(|_| Err(Failure::plain(NetCommandError::Timeout)));
    let reply = match outcome {
        Ok(reply) => reply,
        Err(failure) => {
            gating.failures = gating.failures.saturating_add(1);
            if let Some(ms) = failure.block_host_ms {
                let until = attempt_at
                    .checked_add(jiff::SignedDuration::from_millis(ms as i64))
                    .unwrap_or(attempt_at);
                env.gate.block(&target.host, until);
            }
            return Err(failure.error);
        }
    };

    let mut meta = slot.meta();
    meta.url = url.clone();
    meta.succeeded = true;
    meta.fetched_at = Some(ctx.now());
    match reply {
        Reply::NotModified => {
            // Re-addressed meanwhile: the validators belong to the old URL (M7).
            match feed_target(ctx, target_id).await {
                Ok((_, current)) if current == url => {}
                Ok(_) => return items(ctx, env.feeds, target_id).await,
                Err(error) => {
                    if error == NetCommandError::NotFound {
                        env.feeds.forget(target_id);
                    }
                    return Err(error);
                }
            }
            gating.failures = 0;
            slot.set_meta(meta.clone());
            snapshot(ctx, target_id, &meta, false, true).await
        }
        Reply::Fresh {
            final_url,
            etag,
            last_modified,
            body,
        } => {
            let parse_url = final_url.clone();
            let parsed = tauri::async_runtime::spawn_blocking(move || {
                parse_feed(&body, &parse_url, attempt_at)
            })
            .await;
            let Ok(Ok(parsed)) = parsed else {
                gating.failures = gating.failures.saturating_add(1);
                return Err(NetCommandError::InvalidResponse);
            };
            env.ensure_writable()?;
            match history::merge(ctx, target_id, &url, &parsed.items).await? {
                MergeOutcome::TargetChanged => {
                    // Deleted or re-addressed during the request: nothing was written (L19,
                    // L44). Deleted: not_found; re-addressed: the history of the new URL.
                    return match items(ctx, env.feeds, target_id).await {
                        Err(NetCommandError::NotFound) => {
                            env.feeds.forget(target_id);
                            Err(NetCommandError::NotFound)
                        }
                        other => other,
                    };
                }
                MergeOutcome::Merged => {}
            }
            gating.failures = 0;
            gating.etag = etag;
            gating.last_modified = last_modified;
            meta.final_host = final_url.host_str().map(str::to_owned);
            meta.title = parsed.title;
            meta.site_url = parsed.site_url;
            slot.set_meta(meta.clone());
            snapshot(ctx, target_id, &meta, false, false).await
        }
    }
}
