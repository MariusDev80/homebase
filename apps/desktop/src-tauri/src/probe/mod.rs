//! Probes (spec http-client §7, §8, §11, lot OH4): is this service or device answering? The
//! command `probe_run` only takes a target id: what is contacted always comes from the stored,
//! consented target. A probe that finds nothing is not an error (`reachable: false`).
//! Order of a call: target lock (one probe in flight per target), 30 s cache, per-host regulator
//! for public targets (with a new check after the wait), concurrency limit, the probe, then a
//! last check that the target did not change meanwhile.

pub(crate) mod http;
mod minecraft;
mod minecraft_status;
mod tcp;

#[cfg(test)]
mod probe_tests;

use crate::backup::BackupState;
use crate::data::DataCtx;
use crate::net::command_error::NetCommandError;
use crate::net::host_gate::{HostGate, CHALLENGE_BACKOFF_MS, RETRY_AFTER_DEFAULT_MS};
use crate::net::targets::{store, NetTarget, TargetKind};
use crate::net::url_policy::{
    check_minecraft_target, check_tcp_target, host_key, probe_url_scope, tcp_host_key, TargetScope,
    TcpHost,
};
use crate::net::{NetClient, NetError, PROBE_TOTAL_TIMEOUT};
use crate::time::clock::Clock;
use http::HttpReply;
use minecraft::{McProbe, MC_PONG_TIMEOUT};
pub use minecraft_status::McStatus;
use reqwest::Url;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::State;

/// A target is probed at most this often; in between, the last result is replayed (§8.1).
pub const PROBE_MIN_INTERVAL_MS: i64 = 30_000;
/// `throttled` answer when the target changed while the call was waiting or probing.
const SUPERSEDED_RETRY_MS: u64 = 1_000;

/// Why a target is not reachable (§11.3). `invalid_response`: Minecraft only.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProbeFailure {
    Refused,
    Timeout,
    Unreachable,
    Dns,
    Tls,
    ForbiddenAddress,
    Blocked,
    Network,
    InvalidResponse,
}

/// What the front gets for a target (§11.3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    pub target_id: String,
    pub checked_at: String,
    pub from_cache: bool,
    pub reachable: bool,
    pub latency_ms: Option<u64>,
    pub http_status: Option<u16>,
    pub failure: Option<ProbeFailure>,
    pub minecraft: Option<McStatus>,
}

// ---- Seams ----

/// The network, as far as a probe is concerned (`NetProber` in production).
pub(crate) trait Prober: Sync {
    /// `stored` is the consented URL, `url` what is about to be sent.
    fn http(
        &self,
        scope: TargetScope,
        stored: &str,
        url: &Url,
    ) -> impl std::future::Future<Output = Result<HttpReply, NetError>> + Send;

    /// Latency of the connection in ms.
    fn tcp(
        &self,
        host: &TcpHost,
        port: u16,
        scope: TargetScope,
    ) -> impl std::future::Future<Output = Result<u64, ProbeFailure>> + Send;

    /// Status of a Minecraft server; `total` bounds connection, handshake and status.
    fn minecraft(
        &self,
        host: &TcpHost,
        port: u16,
        scope: TargetScope,
        clock: &dyn Clock,
        total: Duration,
    ) -> impl std::future::Future<Output = Result<McProbe, ProbeFailure>> + Send;
}

pub(crate) struct NetProber<'a>(pub &'a NetClient);

impl Prober for NetProber<'_> {
    async fn http(
        &self,
        scope: TargetScope,
        stored: &str,
        url: &Url,
    ) -> Result<HttpReply, NetError> {
        self.0.probe_http(scope, stored, url).await
    }

    async fn tcp(
        &self,
        host: &TcpHost,
        port: u16,
        scope: TargetScope,
    ) -> Result<u64, ProbeFailure> {
        tcp::probe(host, port, scope, tcp::connect_with_timeout).await
    }

    async fn minecraft(
        &self,
        host: &TcpHost,
        port: u16,
        scope: TargetScope,
        clock: &dyn Clock,
        total: Duration,
    ) -> Result<McProbe, ProbeFailure> {
        minecraft::probe(host, port, scope, clock, total).await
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

// ---- In-memory state ----

/// Cache and pacing of a target, behind the per-target lock (one probe in flight).
#[derive(Default)]
struct Cache {
    /// Identity this state was built for: another identity means a fresh state.
    identity: String,
    last: Option<(i64, ProbeResult)>,
}

#[derive(Default)]
struct Slot {
    cache: tokio::sync::Mutex<Cache>,
}

/// One slot per target id (created only for existing probe targets).
#[derive(Default)]
pub struct ProbeState {
    slots: Mutex<HashMap<String, Arc<Slot>>>,
}

impl ProbeState {
    fn slot(&self, id: &str) -> Arc<Slot> {
        let mut slots = self.slots.lock().unwrap_or_else(|e| e.into_inner());
        Arc::clone(slots.entry(id.to_owned()).or_default())
    }

    fn forget(&self, id: &str) {
        let mut slots = self.slots.lock().unwrap_or_else(|e| e.into_inner());
        slots.remove(id);
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.slots.lock().unwrap_or_else(|e| e.into_inner()).len()
    }
}

pub(crate) struct Env<'a, P, S> {
    pub ctx: &'a DataCtx,
    pub prober: &'a P,
    pub sleeper: &'a S,
    pub gate: &'a HostGate,
    pub permits: &'a Arc<tokio::sync::Semaphore>,
    pub probes: &'a ProbeState,
    /// Bound of one probe (`PROBE_TOTAL_TIMEOUT` in production).
    pub total_timeout: Duration,
}

// ---- The target, as a probe sees it ----

enum Aim {
    Http { url: Url, stored: String },
    Tcp { host: TcpHost, port: u16 },
    Minecraft { host: TcpHost, port: u16 },
}

struct Spec {
    scope: TargetScope,
    aim: Aim,
    /// What is contacted: kind, scope and address. A change drops the cache.
    identity: String,
}

impl Spec {
    /// Key of the per-host regulator (public targets only).
    fn host_key(&self) -> String {
        match &self.aim {
            Aim::Http { url, .. } => host_key(url),
            Aim::Tcp { host, .. } | Aim::Minecraft { host, .. } => tcp_host_key(host),
        }
    }
}

/// The probe target, or `not_found` (absent or invalid) / `wrong_kind` (a feed). The address is
/// revalidated here, with the policy of its scope.
async fn probe_target(ctx: &DataCtx, id: &str) -> Result<Spec, NetCommandError> {
    let target: NetTarget = store::find(ctx, id)
        .await?
        .ok_or(NetCommandError::NotFound)?;
    let scope = target.scope;
    let (aim, address) = match target.kind {
        TargetKind::Feed => return Err(NetCommandError::WrongKind),
        TargetKind::MinecraftProbe => {
            let port = target.port.ok_or(NetCommandError::NotFound)?;
            let (host, checked_scope) = check_minecraft_target(&target.host, port)
                .map_err(|_| NetCommandError::NotFound)?;
            if checked_scope != scope {
                return Err(NetCommandError::NotFound);
            }
            let address = format!("{}:{port}", tcp_host_key(&host));
            (Aim::Minecraft { host, port }, address)
        }
        TargetKind::HttpProbe => {
            let stored = target.url.ok_or(NetCommandError::NotFound)?;
            let url = Url::parse(&stored).map_err(|_| NetCommandError::NotFound)?;
            if probe_url_scope(&url) != Ok(scope) {
                return Err(NetCommandError::NotFound);
            }
            (
                Aim::Http {
                    url,
                    stored: stored.clone(),
                },
                stored,
            )
        }
        TargetKind::TcpProbe => {
            let port = target.port.ok_or(NetCommandError::NotFound)?;
            let (host, checked_scope) =
                check_tcp_target(&target.host, port).map_err(|_| NetCommandError::NotFound)?;
            if checked_scope != scope {
                return Err(NetCommandError::NotFound);
            }
            let address = format!("{}:{port}", tcp_host_key(&host));
            (Aim::Tcp { host, port }, address)
        }
    };
    Ok(Spec {
        scope,
        identity: format!("{}|{}|{address}", target.kind.as_str(), scope.as_str()),
        aim,
    })
}

/// Fails if the target was deleted (`not_found`, and its state goes) or changed (`throttled`: the
/// result of the old identity is neither cached nor returned).
async fn still_the_same<P, S>(
    env: &Env<'_, P, S>,
    id: &str,
    identity: &str,
) -> Result<(), NetCommandError> {
    match probe_target(env.ctx, id).await {
        Ok(spec) if spec.identity == identity => Ok(()),
        Ok(_) => Err(NetCommandError::Throttled {
            retry_after_ms: SUPERSEDED_RETRY_MS,
        }),
        Err(error) => {
            if error == NetCommandError::NotFound {
                env.probes.forget(id);
            }
            Err(error)
        }
    }
}

// ---- One probe ----

struct Executed {
    latency_ms: Option<u64>,
    http_status: Option<u16>,
    failure: Option<ProbeFailure>,
    /// Block the whole host for this long (public targets: challenge, 429, 503).
    block_host_ms: Option<u64>,
    minecraft: Option<McStatus>,
}

impl Executed {
    fn failed(failure: ProbeFailure) -> Self {
        Self {
            latency_ms: None,
            http_status: None,
            failure: Some(failure),
            block_host_ms: None,
            minecraft: None,
        }
    }
}

fn http_failure(error: NetError) -> Result<ProbeFailure, NetCommandError> {
    Ok(match error {
        NetError::Unavailable => return Err(NetCommandError::ClientUnavailable),
        NetError::Timeout => ProbeFailure::Timeout,
        NetError::Refused => ProbeFailure::Refused,
        NetError::Unreachable => ProbeFailure::Unreachable,
        NetError::Tls => ProbeFailure::Tls,
        NetError::Dns => ProbeFailure::Dns,
        NetError::ForbiddenAddress | NetError::LocalName | NetError::ForbiddenUrl(_) => {
            ProbeFailure::ForbiddenAddress
        }
        _ => ProbeFailure::Network,
    })
}

async fn execute<P: Prober>(
    prober: &P,
    spec: &Spec,
    clock: &dyn Clock,
    total: Duration,
) -> Result<Executed, NetCommandError> {
    let public = spec.scope == TargetScope::Public;
    match &spec.aim {
        Aim::Http { url, stored } => match prober.http(spec.scope, stored, url).await {
            Ok(reply) if public && reply.challenge => Ok(Executed {
                block_host_ms: Some(CHALLENGE_BACKOFF_MS),
                ..Executed::failed(ProbeFailure::Blocked)
            }),
            Ok(reply) => Ok(Executed {
                latency_ms: Some(reply.latency_ms),
                http_status: Some(reply.status),
                failure: None,
                minecraft: None,
                block_host_ms: (public && matches!(reply.status, 429 | 503))
                    .then(|| reply.retry_after_ms.unwrap_or(RETRY_AFTER_DEFAULT_MS)),
            }),
            Err(error) => Ok(Executed::failed(http_failure(error)?)),
        },
        Aim::Tcp { host, port } => Ok(match prober.tcp(host, *port, spec.scope).await {
            Ok(latency) => Executed {
                latency_ms: Some(latency),
                http_status: None,
                failure: None,
                minecraft: None,
                block_host_ms: None,
            },
            Err(failure) => Executed::failed(failure),
        }),
        Aim::Minecraft { host, port } => {
            let outcome = prober
                .minecraft(host, *port, spec.scope, clock, total)
                .await;
            Ok(match outcome {
                Ok(probed) => Executed {
                    latency_ms: Some(probed.latency_ms),
                    http_status: None,
                    failure: None,
                    minecraft: Some(probed.status),
                    block_host_ms: None,
                },
                Err(failure) => Executed::failed(failure),
            })
        }
    }
}

/// The last result, replayed, or `throttled` if there is none.
fn cached_or_throttled(cache: &Cache, retry_after_ms: u64) -> Result<ProbeResult, NetCommandError> {
    match &cache.last {
        Some((_, result)) => Ok(ProbeResult {
            from_cache: true,
            ..result.clone()
        }),
        None => Err(NetCommandError::Throttled {
            retry_after_ms: retry_after_ms.max(1),
        }),
    }
}

/// `probe_run`.
pub(crate) async fn run<P: Prober, S: Sleeper>(
    env: &Env<'_, P, S>,
    target_id: &str,
) -> Result<ProbeResult, NetCommandError> {
    let ctx = env.ctx;
    if let Err(error) = probe_target(ctx, target_id).await {
        if error == NetCommandError::NotFound {
            env.probes.forget(target_id);
        }
        return Err(error);
    }
    let slot = env.probes.slot(target_id);
    let mut cache = slot.cache.lock().await;
    // Authoritative read: the target may have changed while this call waited for the lock.
    let spec = match probe_target(ctx, target_id).await {
        Ok(spec) => spec,
        Err(error) => {
            if error == NetCommandError::NotFound {
                drop(cache);
                env.probes.forget(target_id);
            }
            return Err(error);
        }
    };
    if cache.identity != spec.identity {
        *cache = Cache {
            identity: spec.identity.clone(),
            last: None,
        };
    }

    let now = ctx.clock.now();
    if let Some((at_ms, result)) = &cache.last {
        let elapsed = now.as_millisecond() - at_ms;
        // A clock moved backwards (elapsed < 0) counts the interval as elapsed (§8.4).
        if (0..PROBE_MIN_INTERVAL_MS).contains(&elapsed) {
            return Ok(ProbeResult {
                from_cache: true,
                ..result.clone()
            });
        }
    }

    let host_key = spec.host_key();
    if spec.scope == TargetScope::Public {
        match env.gate.reserve(&host_key, now) {
            Err(retry_after_ms) => return cached_or_throttled(&cache, retry_after_ms),
            Ok(wait) if !wait.is_zero() => {
                env.sleeper.sleep(wait).await;
                // Nothing was checked while waiting: the target, the host block.
                still_the_same(env, target_id, &spec.identity).await?;
                if let Some(ms) = env.gate.blocked_for(&host_key, ctx.clock.now()) {
                    return cached_or_throttled(&cache, ms);
                }
            }
            Ok(_) => {}
        }
    }

    let permit = Arc::clone(env.permits)
        .acquire_owned()
        .await
        .map_err(|_| NetCommandError::ClientUnavailable)?;
    // The pong of a Minecraft probe comes after the bounded steps (it has its own delay).
    let bound = match spec.aim {
        Aim::Minecraft { .. } => env.total_timeout + MC_PONG_TIMEOUT,
        _ => env.total_timeout,
    };
    let clock: &dyn Clock = &*ctx.clock;
    let executed =
        tokio::time::timeout(bound, execute(env.prober, &spec, clock, env.total_timeout))
            .await
            .unwrap_or_else(|_| Ok(Executed::failed(ProbeFailure::Timeout)))?;
    drop(permit);

    let finished = ctx.clock.now();
    if let Some(ms) = executed.block_host_ms {
        let until = finished
            .checked_add(jiff::SignedDuration::from_millis(ms as i64))
            .unwrap_or(finished);
        env.gate.block(&host_key, until);
    }
    // Deleted or re-addressed during the probe: nothing is cached (§5.6, §5.8).
    still_the_same(env, target_id, &spec.identity).await?;
    let result = ProbeResult {
        target_id: target_id.to_owned(),
        checked_at: ctx.now(),
        from_cache: false,
        reachable: executed.failure.is_none(),
        latency_ms: executed.latency_ms,
        http_status: executed.http_status,
        failure: executed.failure,
        minecraft: executed.minecraft,
    };
    cache.last = Some((finished.as_millisecond(), result.clone()));
    Ok(result)
}

#[tauri::command]
pub async fn probe_run(
    backup: State<'_, BackupState>,
    net: State<'_, NetClient>,
    probes: State<'_, ProbeState>,
    target_id: String,
) -> Result<ProbeResult, NetCommandError> {
    let ctx = DataCtx::from_backup(&backup);
    let prober = NetProber(&net);
    let env = Env {
        ctx: &ctx,
        prober: &prober,
        sleeper: &TokioSleeper,
        gate: net.host_gate(),
        permits: net.probe_permits(),
        probes: &probes,
        total_timeout: PROBE_TOTAL_TIMEOUT,
    };
    run(&env, &target_id).await
}
