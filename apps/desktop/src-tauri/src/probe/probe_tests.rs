//! `probe_run` chain tests (spec http-client §7, §8, §14 L32 to L34, L42, L47, L59, L60): the real
//! `net_targets` table on a temporary database, a scripted network, a fixed clock and a sleep that
//! moves it. No network at all.

use super::http::HttpReply;
use super::minecraft::{McProbe, MC_PONG_TIMEOUT};
use super::minecraft_status::parse_status;
use super::{run, Env, ProbeFailure, ProbeResult, ProbeState, Prober, Sleeper};
use crate::backup::test_support::run as block_on;
use crate::data::tests::support::{uid, Fixture, T0};
use crate::net::command_error::NetCommandError;
use crate::net::host_gate::HostGate;
use crate::net::url_policy::{TargetScope, TcpHost};
use crate::net::NetError;
use crate::time::clock::Clock;
use crate::time::clock::FixedClock;
use jiff::SignedDuration;
use reqwest::Url;
use std::collections::VecDeque;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::Poll;
use std::time::Duration;

const PUBLIC_URL: &str = "https://example.com/health";
const NAS_URL: &str = "http://192.168.0.253/";

// ---- Stand-ins ----

type Hook = Mutex<Option<Arc<dyn Fn() + Send + Sync>>>;

#[derive(Default)]
struct Scripted {
    http: Mutex<VecDeque<Result<HttpReply, NetError>>>,
    tcp: Mutex<VecDeque<Result<u64, ProbeFailure>>>,
    mc: Mutex<VecDeque<Result<McProbe, ProbeFailure>>>,
    /// `total` received by each Minecraft probe.
    mc_totals: Mutex<Vec<Duration>>,
    calls: Mutex<Vec<String>>,
    /// Runs when a probe starts (something changes during the probe).
    hook: Hook,
    /// The next probe is held for this many polls (others get a chance to run meanwhile).
    hold_polls: AtomicUsize,
}

fn reply(status: u16) -> HttpReply {
    HttpReply {
        status,
        latency_ms: 12,
        challenge: false,
        retry_after_ms: None,
    }
}

impl Scripted {
    fn push_http(&self, outcome: Result<HttpReply, NetError>) {
        self.http.lock().unwrap().push_back(outcome);
    }

    fn push_tcp(&self, outcome: Result<u64, ProbeFailure>) {
        self.tcp.lock().unwrap().push_back(outcome);
    }

    fn count(&self) -> usize {
        self.calls.lock().unwrap().len()
    }

    async fn enter(&self, call: String) {
        self.calls.lock().unwrap().push(call);
        let hook = self.hook.lock().unwrap().clone();
        if let Some(hook) = hook {
            hook();
        }
        let hold = self.hold_polls.swap(0, Ordering::SeqCst);
        let mut polls = 0usize;
        std::future::poll_fn(|cx| {
            polls += 1;
            if polls > hold {
                Poll::Ready(())
            } else {
                cx.waker().wake_by_ref();
                Poll::Pending
            }
        })
        .await;
    }
}

impl Prober for Scripted {
    async fn http(
        &self,
        scope: TargetScope,
        stored: &str,
        url: &Url,
    ) -> Result<HttpReply, NetError> {
        assert_eq!(url.as_str(), stored);
        self.enter(format!("http {} {url}", scope.as_str())).await;
        self.http
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or_else(|| Ok(reply(200)))
    }

    async fn tcp(
        &self,
        host: &TcpHost,
        port: u16,
        scope: TargetScope,
    ) -> Result<u64, ProbeFailure> {
        let host = match host {
            TcpHost::Ip(ip) => ip.to_string(),
            TcpHost::Name(name) => name.clone(),
        };
        self.enter(format!("tcp {} {host}:{port}", scope.as_str()))
            .await;
        self.tcp.lock().unwrap().pop_front().unwrap_or(Ok(7))
    }

    async fn minecraft(
        &self,
        host: &TcpHost,
        port: u16,
        scope: TargetScope,
        _clock: &dyn Clock,
        total: Duration,
    ) -> Result<McProbe, ProbeFailure> {
        let host = match host {
            TcpHost::Ip(ip) => ip.to_string(),
            TcpHost::Name(name) => name.clone(),
        };
        self.mc_totals.lock().unwrap().push(total);
        self.enter(format!("minecraft {} {host}:{port}", scope.as_str()))
            .await;
        self.mc.lock().unwrap().pop_front().unwrap_or_else(|| {
            Ok(McProbe {
                latency_ms: 31,
                status: parse_status(include_str!("fixtures/vanilla_status.json")).unwrap(),
            })
        })
    }
}

/// A sleep that moves the fixed clock and remembers what it was asked.
struct ClockSleeper {
    clock: Arc<FixedClock>,
    slept: Mutex<Vec<Duration>>,
    /// Runs while "sleeping" (something changes during the wait).
    on_sleep: Hook,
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
    net: Scripted,
    sleeper: ClockSleeper,
    gate: Arc<HostGate>,
    permits: Arc<tokio::sync::Semaphore>,
    probes: ProbeState,
}

fn insert(
    fx: &Fixture,
    n: u32,
    kind: &str,
    scope: &str,
    url: Option<&str>,
    host: &str,
    port: Option<u16>,
) {
    let url = url.map_or("NULL".to_owned(), |u| format!("'{u}'"));
    let port = port.map_or("NULL".to_owned(), |p| p.to_string());
    fx.exec(&format!(
        "INSERT INTO net_targets
           (id, kind, scope, url, host, port, label, consented_at, created_at, updated_at)
         VALUES ('{}', '{kind}', '{scope}', {url}, '{host}', {port}, 'Target', '{T0}', '{T0}', '{T0}')",
        uid(n)
    ));
}

impl Rig {
    fn new() -> Self {
        let fx = Arc::new(Fixture::create());
        Self {
            sleeper: ClockSleeper {
                clock: fx.clock.clone(),
                slept: Mutex::default(),
                on_sleep: Mutex::default(),
            },
            net: Scripted::default(),
            gate: Arc::new(HostGate::new()),
            permits: Arc::new(tokio::sync::Semaphore::new(4)),
            probes: ProbeState::default(),
            fx,
        }
    }

    /// Target 1: public HTTP. 2: NAS over HTTP. 3: NAS TCP. 4: public TCP.
    fn with_targets() -> Self {
        let rig = Self::new();
        insert(
            &rig.fx,
            1,
            "http_probe",
            "public",
            Some(PUBLIC_URL),
            "example.com",
            None,
        );
        insert(
            &rig.fx,
            2,
            "http_probe",
            "lan",
            Some(NAS_URL),
            "192.168.0.253",
            None,
        );
        insert(
            &rig.fx,
            3,
            "tcp_probe",
            "lan",
            None,
            "192.168.0.253",
            Some(445),
        );
        insert(
            &rig.fx,
            4,
            "tcp_probe",
            "public",
            None,
            "example.com",
            Some(443),
        );
        rig
    }

    fn env<'a>(&'a self, ctx: &'a crate::data::DataCtx) -> Env<'a, Scripted, ClockSleeper> {
        Env {
            ctx,
            prober: &self.net,
            sleeper: &self.sleeper,
            gate: &self.gate,
            permits: &self.permits,
            probes: &self.probes,
            total_timeout: Duration::from_secs(5),
        }
    }

    fn probe(&self, n: u32) -> Result<ProbeResult, NetCommandError> {
        block_on(run(&self.env(&self.fx.ctx), &uid(n)))
    }

    fn advance(&self, seconds: i64) {
        self.fx.clock.advance(SignedDuration::from_secs(seconds));
    }

    fn slept(&self) -> Vec<Duration> {
        self.sleeper.slept.lock().unwrap().clone()
    }
}

// ---- Kinds and errors ----

#[test]
fn a_feed_is_a_wrong_kind_and_an_unknown_target_is_not_found() {
    let rig = Rig::with_targets();
    insert(
        &rig.fx,
        5,
        "feed",
        "public",
        Some("https://example.com/a.rss"),
        "example.com",
        None,
    );
    assert_eq!(rig.probe(5), Err(NetCommandError::WrongKind));
    assert_eq!(rig.probe(99), Err(NetCommandError::NotFound));
    assert_eq!(
        rig.probes.len(),
        0,
        "no state for a non-probe or an unknown target"
    );
    assert_eq!(rig.net.count(), 0);
}

#[test]
fn a_minecraft_target_is_probed_and_gives_its_status() {
    let rig = Rig::with_targets();
    insert_minecraft(&rig, 6, "public", "play.example.com");
    let result = rig.probe(6).unwrap();
    assert!(result.reachable);
    assert_eq!((result.latency_ms, result.http_status), (Some(31), None));
    assert_eq!(result.failure, None);
    let status = result.minecraft.expect("status");
    assert_eq!(status.motd_lines, ["A Minecraft Server"]);
    assert_eq!(status.version_name.as_deref(), Some("1.21.4"));
    assert_eq!(
        rig.net.calls.lock().unwrap()[0],
        "minecraft public play.example.com:25565"
    );
}

#[test]
fn a_minecraft_failure_is_a_result_and_carries_no_status() {
    for failure in [
        ProbeFailure::InvalidResponse,
        ProbeFailure::Timeout,
        ProbeFailure::Refused,
    ] {
        let rig = Rig::with_targets();
        insert_minecraft(&rig, 7, "lan", "192.168.0.253");
        rig.net.mc.lock().unwrap().push_back(Err(failure));
        let result = rig.probe(7).unwrap();
        assert!(!result.reachable);
        assert_eq!(result.failure, Some(failure));
        assert_eq!((result.latency_ms, result.minecraft), (None, None));
    }
    let rig = Rig::with_targets();
    insert_minecraft(&rig, 7, "lan", "192.168.0.253");
    rig.net
        .mc
        .lock()
        .unwrap()
        .push_back(Err(ProbeFailure::InvalidResponse));
    let json = serde_json::to_string(&rig.probe(7).unwrap()).unwrap();
    assert!(
        json.contains("\"failure\":\"invalid_response\"") && json.contains("\"minecraft\":null")
    );
}

#[test]
fn a_lan_minecraft_target_only_reaches_its_literal_address_without_the_regulator() {
    let rig = Rig::with_targets();
    insert_minecraft(&rig, 7, "lan", "192.168.0.253");
    for _ in 0..3 {
        assert!(rig.probe(7).unwrap().reachable);
        rig.advance(31);
    }
    assert!(rig.slept().is_empty());
    let calls = rig.net.calls.lock().unwrap();
    assert_eq!(calls.len(), 3);
    assert!(calls
        .iter()
        .all(|c| c == "minecraft lan 192.168.0.253:25565"));
}

#[test]
fn a_public_minecraft_host_goes_through_the_regulator_and_the_cache() {
    // L60: one status request per minute at most to a host, 30 s of cache for a target.
    let rig = Rig::with_targets();
    insert_minecraft(&rig, 6, "public", "play.example.com");
    insert(
        &rig.fx,
        8,
        "minecraft_probe",
        "public",
        None,
        "play.example.com",
        Some(25566),
    );
    rig.probe(6).unwrap();
    rig.advance(29);
    assert!(rig.probe(6).unwrap().from_cache);
    assert_eq!(rig.net.count(), 1);
    let other = rig.probe(8).unwrap();
    assert!(!other.from_cache);
    assert_eq!(rig.slept(), [Duration::from_secs(31)]);
    // The regulator refuses a free slot: the last result is replayed.
    rig.advance(31);
    let now = rig.fx.ctx.clock.now();
    for _ in 0..3 {
        rig.gate.reserve("play.example.com", now).unwrap();
    }
    assert!(rig.probe(6).unwrap().from_cache);
}

#[test]
fn a_minecraft_result_serializes_to_the_frozen_contract_without_image_or_player() {
    let rig = Rig::with_targets();
    insert_minecraft(&rig, 7, "lan", "192.168.0.253");
    let json = serde_json::to_string(&rig.probe(7).unwrap()).unwrap();
    assert_eq!(
        json,
        format!(
            "{{\"targetId\":\"{}\",\"checkedAt\":\"{T0}\",\"fromCache\":false,\"reachable\":true,\
             \"latencyMs\":31,\"httpStatus\":null,\"failure\":null,\"minecraft\":{{\
             \"motdLines\":[\"A Minecraft Server\"],\"versionName\":\"1.21.4\",\
             \"playersOnline\":2,\"playersMax\":20}}}}",
            uid(7)
        )
    );
    for forbidden in ["favicon", "data:image", "base64", "Notch_Sample", "sample"] {
        assert!(!json.contains(forbidden), "{forbidden}");
    }
}

fn insert_minecraft(rig: &Rig, n: u32, scope: &str, host: &str) {
    insert(
        &rig.fx,
        n,
        "minecraft_probe",
        scope,
        None,
        host,
        Some(25565),
    );
}

// ---- Results ----

#[test]
fn http_answers_of_any_status_are_reachable() {
    for status in [200, 401, 400, 503, 302] {
        let rig = Rig::with_targets();
        rig.net.push_http(Ok(reply(status)));
        let result = rig.probe(2).unwrap();
        assert!(result.reachable, "status {status}");
        assert_eq!(result.http_status, Some(status));
        assert_eq!(result.latency_ms, Some(12));
        assert_eq!(result.failure, None);
        assert!(!result.from_cache);
        assert_eq!(result.checked_at, T0);
        assert_eq!(result.minecraft, None);
    }
}

#[test]
fn a_tcp_probe_reports_the_connection_latency_and_no_status() {
    let rig = Rig::with_targets();
    rig.net.push_tcp(Ok(4));
    let result = rig.probe(3).unwrap();
    assert!(result.reachable);
    assert_eq!((result.latency_ms, result.http_status), (Some(4), None));
    assert_eq!(
        rig.net.calls.lock().unwrap()[0],
        "tcp lan 192.168.0.253:445"
    );
}

#[test]
fn an_unreachable_target_is_a_result_not_an_error() {
    // L32: the NAS is off.
    for failure in [
        ProbeFailure::Timeout,
        ProbeFailure::Unreachable,
        ProbeFailure::Refused,
    ] {
        let rig = Rig::with_targets();
        rig.net.push_tcp(Err(failure));
        let result = rig.probe(3).unwrap();
        assert!(!result.reachable);
        assert_eq!(result.failure, Some(failure));
        assert_eq!((result.latency_ms, result.http_status), (None, None));
    }
    // L33: HTTPS to a device with a self-signed certificate.
    let rig = Rig::with_targets();
    rig.net.push_http(Err(NetError::Tls));
    let result = rig.probe(2).unwrap();
    assert_eq!(
        (result.reachable, result.failure),
        (false, Some(ProbeFailure::Tls))
    );
    for (error, failure) in [
        (NetError::Refused, ProbeFailure::Refused),
        (NetError::Unreachable, ProbeFailure::Unreachable),
        (NetError::Timeout, ProbeFailure::Timeout),
        (NetError::Dns, ProbeFailure::Dns),
        (NetError::ForbiddenAddress, ProbeFailure::ForbiddenAddress),
        (NetError::Network, ProbeFailure::Network),
    ] {
        let rig = Rig::with_targets();
        rig.net.push_http(Err(error));
        assert_eq!(rig.probe(2).unwrap().failure, Some(failure));
    }
}

#[test]
fn a_missing_http_client_is_client_unavailable() {
    let rig = Rig::with_targets();
    rig.net.push_http(Err(NetError::Unavailable));
    assert_eq!(rig.probe(2), Err(NetCommandError::ClientUnavailable));
}

#[test]
fn the_result_serializes_to_the_frozen_contract() {
    let rig = Rig::with_targets();
    let json = serde_json::to_string(&rig.probe(2).unwrap()).unwrap();
    assert_eq!(
        json,
        format!(
            "{{\"targetId\":\"{}\",\"checkedAt\":\"{T0}\",\"fromCache\":false,\"reachable\":true,\
             \"latencyMs\":12,\"httpStatus\":200,\"failure\":null,\"minecraft\":null}}",
            uid(2)
        )
    );
    let failed = ProbeResult {
        failure: Some(ProbeFailure::ForbiddenAddress),
        reachable: false,
        latency_ms: None,
        http_status: None,
        ..rig.probe(2).unwrap()
    };
    assert!(serde_json::to_string(&failed)
        .unwrap()
        .contains("\"failure\":\"forbidden_address\""));
}

// ---- Cache ----

#[test]
fn a_second_call_within_30_seconds_comes_from_the_cache() {
    let rig = Rig::with_targets();
    let first = rig.probe(2).unwrap();
    assert!(!first.from_cache);
    rig.advance(29);
    let second = rig.probe(2).unwrap();
    assert!(second.from_cache);
    assert_eq!(second.checked_at, first.checked_at);
    assert_eq!(second.latency_ms, first.latency_ms);
    assert_eq!(rig.net.count(), 1);
    rig.advance(2);
    assert!(!rig.probe(2).unwrap().from_cache);
    assert_eq!(rig.net.count(), 2);
}

#[test]
fn a_failure_is_cached_too() {
    let rig = Rig::with_targets();
    rig.net.push_tcp(Err(ProbeFailure::Refused));
    rig.probe(3).unwrap();
    rig.advance(5);
    let again = rig.probe(3).unwrap();
    assert!(again.from_cache && !again.reachable);
    assert_eq!(rig.net.count(), 1);
}

#[test]
fn a_clock_moved_backwards_counts_the_interval_as_elapsed() {
    let rig = Rig::with_targets();
    rig.probe(2).unwrap();
    rig.advance(-600);
    assert!(!rig.probe(2).unwrap().from_cache);
}

#[test]
fn a_changed_identity_clears_the_cache() {
    // L42: 445 -> 8445 on the NAS, same identifier.
    let rig = Rig::with_targets();
    rig.probe(3).unwrap();
    assert!(rig.probe(3).unwrap().from_cache);
    rig.fx.exec(&format!(
        "UPDATE net_targets SET port = 8445 WHERE id = '{}'",
        uid(3)
    ));
    let after = rig.probe(3).unwrap();
    assert!(!after.from_cache);
    assert_eq!(
        rig.net.calls.lock().unwrap()[1],
        "tcp lan 192.168.0.253:8445"
    );
    // Same for a new URL (the NAS changed its address, L34).
    rig.probe(2).unwrap();
    rig.fx.exec(&format!(
        "UPDATE net_targets SET url = 'http://192.168.0.254/', host = '192.168.0.254' WHERE id = '{}'",
        uid(2)
    ));
    assert!(!rig.probe(2).unwrap().from_cache);
    assert_eq!(
        rig.net.calls.lock().unwrap().last().unwrap(),
        "http lan http://192.168.0.254/"
    );
}

#[test]
fn a_deleted_target_is_not_found_and_its_state_goes() {
    let rig = Rig::with_targets();
    rig.probe(3).unwrap();
    assert_eq!(rig.probes.len(), 1);
    rig.fx
        .exec(&format!("DELETE FROM net_targets WHERE id = '{}'", uid(3)));
    assert_eq!(rig.probe(3), Err(NetCommandError::NotFound));
    assert_eq!(rig.probes.len(), 0);
    // The same identifier added again with the same identity starts from nothing.
    insert(
        &rig.fx,
        3,
        "tcp_probe",
        "lan",
        None,
        "192.168.0.253",
        Some(445),
    );
    assert!(!rig.probe(3).unwrap().from_cache);
}

#[test]
fn a_target_deleted_during_the_probe_is_not_found_and_nothing_is_cached() {
    let rig = Rig::with_targets();
    let fx = rig.fx.clone();
    *rig.net.hook.lock().unwrap() = Some(Arc::new(move || {
        in_a_thread(
            &fx,
            format!("DELETE FROM net_targets WHERE id = '{}'", uid(3)),
        );
    }));
    assert_eq!(rig.probe(3), Err(NetCommandError::NotFound));
    assert_eq!(rig.probes.len(), 0);
}

#[test]
fn a_target_readdressed_during_the_probe_gets_no_result_of_the_old_address() {
    let rig = Rig::with_targets();
    let fx = rig.fx.clone();
    *rig.net.hook.lock().unwrap() = Some(Arc::new(move || {
        in_a_thread(
            &fx,
            format!("UPDATE net_targets SET port = 8445 WHERE id = '{}'", uid(3)),
        );
    }));
    assert!(matches!(
        rig.probe(3),
        Err(NetCommandError::Throttled { .. })
    ));
    *rig.net.hook.lock().unwrap() = None;
    // Nothing from the old identity was cached: the next call probes the new one.
    let next = rig.probe(3).unwrap();
    assert!(!next.from_cache);
    assert_eq!(
        rig.net.calls.lock().unwrap().last().unwrap(),
        "tcp lan 192.168.0.253:8445"
    );
}

/// Polls two futures until both are done (no spawn, no `join!` macro).
fn join2<A: Future, B: Future>(a: A, b: B) -> (A::Output, B::Output) {
    let mut a = Box::pin(a);
    let mut b = Box::pin(b);
    let (mut ra, mut rb) = (None, None);
    block_on(std::future::poll_fn(|cx| {
        if ra.is_none() {
            if let Poll::Ready(value) = Pin::new(&mut a).poll(cx) {
                ra = Some(value);
            }
        }
        if rb.is_none() {
            if let Poll::Ready(value) = Pin::new(&mut b).poll(cx) {
                rb = Some(value);
            }
        }
        if ra.is_some() && rb.is_some() {
            Poll::Ready(())
        } else {
            Poll::Pending
        }
    }));
    (ra.unwrap(), rb.unwrap())
}

#[test]
fn two_simultaneous_calls_on_one_target_probe_once() {
    let rig = Rig::with_targets();
    rig.net.hold_polls.store(20, Ordering::SeqCst);
    let ctx = &rig.fx.ctx;
    let env = rig.env(ctx);
    let id = uid(3);
    let (first, second) = join2(run(&env, &id), run(&env, &id));
    let (first, second) = (first.unwrap(), second.unwrap());
    assert_eq!(rig.net.count(), 1, "one probe in flight per target");
    assert_ne!(first.from_cache, second.from_cache);
}

// ---- Per-host regulator ----

#[test]
fn lan_targets_never_go_through_the_host_regulator() {
    let rig = Rig::with_targets();
    for _ in 0..5 {
        rig.probe(2).unwrap();
        rig.probe(3).unwrap();
        rig.advance(31);
    }
    assert!(rig.slept().is_empty());
    assert_eq!(rig.net.count(), 10);
}

#[test]
fn public_targets_of_one_host_are_spaced_by_the_regulator() {
    // L60: two targets on the same host: the second one waits for its slot.
    let rig = Rig::with_targets();
    rig.probe(1).unwrap();
    assert!(rig.slept().is_empty());
    let second = rig.probe(4).unwrap();
    assert!(!second.from_cache);
    assert_eq!(rig.slept(), [Duration::from_secs(60)]);
    assert_eq!(rig.net.count(), 2);
}

#[test]
fn a_probe_waiting_for_its_slot_is_throttled_when_none_is_free() {
    let rig = Rig::with_targets();
    let now = rig.fx.ctx.clock.now();
    for _ in 0..3 {
        rig.gate.reserve("example.com", now).unwrap();
    }
    match rig.probe(1) {
        Err(NetCommandError::Throttled { retry_after_ms }) => assert!(retry_after_ms > 0),
        other => panic!("expected throttled, got {other:?}"),
    }
    assert_eq!(rig.net.count(), 0);
}

#[test]
fn a_stale_result_is_replayed_instead_of_throttling() {
    let rig = Rig::with_targets();
    rig.probe(1).unwrap();
    // The cache has expired and the next slots of the host are taken by others.
    rig.advance(31);
    let now = rig.fx.ctx.clock.now();
    for _ in 0..3 {
        rig.gate.reserve("example.com", now).unwrap();
    }
    let replayed = rig.probe(1).unwrap();
    assert!(replayed.from_cache);
    assert_eq!(rig.net.count(), 1);
}

#[test]
fn after_the_wait_a_deleted_target_is_not_found_and_not_probed() {
    let rig = Rig::with_targets();
    rig.probe(1).unwrap();
    let fx = rig.fx.clone();
    *rig.sleeper.on_sleep.lock().unwrap() = Some(Arc::new(move || {
        in_a_thread(
            &fx,
            format!("DELETE FROM net_targets WHERE id = '{}'", uid(4)),
        );
    }));
    assert_eq!(rig.probe(4), Err(NetCommandError::NotFound));
    assert_eq!(rig.net.count(), 1);
}

#[test]
fn after_the_wait_a_readdressed_target_is_not_probed_on_the_old_address() {
    let rig = Rig::with_targets();
    rig.probe(1).unwrap();
    let fx = rig.fx.clone();
    *rig.sleeper.on_sleep.lock().unwrap() = Some(Arc::new(move || {
        in_a_thread(
            &fx,
            format!("UPDATE net_targets SET port = 8443 WHERE id = '{}'", uid(4)),
        );
    }));
    assert!(matches!(
        rig.probe(4),
        Err(NetCommandError::Throttled { .. })
    ));
    assert_eq!(rig.net.count(), 1, "no request to the old address");
}

#[test]
fn after_the_wait_a_blocked_host_is_not_probed() {
    let rig = Rig::with_targets();
    rig.probe(1).unwrap();
    let gate = rig.gate.clone();
    let until = rig
        .fx
        .ctx
        .clock
        .now()
        .checked_add(SignedDuration::from_secs(3_600))
        .unwrap();
    // Another call blocks the host while this one sleeps.
    *rig.sleeper.on_sleep.lock().unwrap() = Some(Arc::new(move || {
        gate.block("example.com", until);
    }));
    match rig.probe(4) {
        Err(NetCommandError::Throttled { retry_after_ms }) => assert!(retry_after_ms > 0),
        other => panic!("expected throttled, got {other:?}"),
    }
    assert_eq!(rig.net.count(), 1);
}

#[test]
fn a_challenge_is_blocked_and_blocks_the_host() {
    let rig = Rig::with_targets();
    rig.net.push_http(Ok(HttpReply {
        challenge: true,
        ..reply(403)
    }));
    let result = rig.probe(1).unwrap();
    assert!(!result.reachable);
    assert_eq!(result.failure, Some(ProbeFailure::Blocked));
    assert_eq!((result.latency_ms, result.http_status), (None, None));
    let now = rig.fx.ctx.clock.now();
    assert_eq!(rig.gate.blocked_for("example.com", now), Some(3_600_000));
}

#[test]
fn a_429_or_503_still_answers_and_blocks_a_public_host_for_retry_after() {
    let rig = Rig::with_targets();
    rig.net.push_http(Ok(HttpReply {
        retry_after_ms: Some(120_000),
        ..reply(429)
    }));
    let result = rig.probe(1).unwrap();
    assert!(result.reachable);
    assert_eq!(result.http_status, Some(429));
    let now = rig.fx.ctx.clock.now();
    assert_eq!(rig.gate.blocked_for("example.com", now), Some(120_000));
    // Without Retry-After: 15 minutes.
    let rig = Rig::with_targets();
    rig.net.push_http(Ok(reply(503)));
    rig.probe(1).unwrap();
    let now = rig.fx.ctx.clock.now();
    assert_eq!(rig.gate.blocked_for("example.com", now), Some(900_000));
    // A LAN device is never "blocked": there is no regulator for it.
    let rig = Rig::with_targets();
    rig.net.push_http(Ok(HttpReply {
        challenge: true,
        ..reply(503)
    }));
    let lan = rig.probe(2).unwrap();
    assert!(lan.reachable);
    assert_eq!(lan.http_status, Some(503));
    assert_eq!(
        rig.gate
            .blocked_for("192.168.0.253", rig.fx.ctx.clock.now()),
        None
    );
}

#[test]
fn restoration_does_not_stop_the_probes() {
    // L47: probe_run stays allowed once a restoration is armed (it writes nothing).
    let rig = Rig::with_targets();
    let read_only = rig.fx.read_only();
    let result = block_on(run(&rig.env(&read_only), &uid(3))).unwrap();
    assert!(result.reachable);
}

/// `exec` blocks on a runtime: not from inside the one that drives the test.
fn in_a_thread(fx: &Arc<Fixture>, sql: String) {
    let fx = fx.clone();
    std::thread::spawn(move || fx.exec(&sql)).join().unwrap();
}

/// A prober that never answers: the global bound gives a `timeout` result, not a rejection.
struct Stuck;

impl Prober for Stuck {
    async fn http(&self, _: TargetScope, _: &str, _: &Url) -> Result<HttpReply, NetError> {
        std::future::pending().await
    }

    async fn tcp(&self, _: &TcpHost, _: u16, _: TargetScope) -> Result<u64, ProbeFailure> {
        std::future::pending().await
    }

    async fn minecraft(
        &self,
        _: &TcpHost,
        _: u16,
        _: TargetScope,
        _: &dyn Clock,
        _: Duration,
    ) -> Result<McProbe, ProbeFailure> {
        std::future::pending().await
    }
}

#[test]
fn a_probe_that_never_ends_is_a_timeout_result() {
    let rig = Rig::with_targets();
    let env = Env {
        ctx: &rig.fx.ctx,
        prober: &Stuck,
        sleeper: &rig.sleeper,
        gate: &rig.gate,
        permits: &rig.permits,
        probes: &rig.probes,
        total_timeout: Duration::from_millis(50),
    };
    for n in [2, 3] {
        let result = block_on(run(&env, &uid(n))).expect("a result, not a rejection");
        assert!(!result.reachable);
        assert_eq!(result.failure, Some(ProbeFailure::Timeout));
        assert_eq!((result.latency_ms, result.http_status), (None, None));
    }
    // The permit came back.
    assert_eq!(rig.permits.available_permits(), 4);
}

#[test]
fn run_gives_its_total_timeout_to_the_minecraft_probe() {
    let rig = Rig::with_targets();
    insert_minecraft(&rig, 7, "lan", "192.168.0.253");
    rig.probe(7).unwrap();
    assert_eq!(*rig.net.mc_totals.lock().unwrap(), [Duration::from_secs(5)]);
}

#[test]
fn a_minecraft_probe_that_never_ends_times_out_after_the_total_plus_the_pong_delay() {
    let rig = Rig::with_targets();
    insert_minecraft(&rig, 7, "lan", "192.168.0.253");
    let env = Env {
        ctx: &rig.fx.ctx,
        prober: &Stuck,
        sleeper: &rig.sleeper,
        gate: &rig.gate,
        permits: &rig.permits,
        probes: &rig.probes,
        total_timeout: Duration::from_secs(5),
    };
    // The tokio clock is paused: the 7 seconds cost nothing.
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .start_paused(true)
        .build()
        .unwrap();
    let (result, elapsed) = runtime.block_on(async {
        let started = tokio::time::Instant::now();
        let result = run(&env, &uid(7)).await;
        (
            result.expect("a result, not a rejection"),
            started.elapsed(),
        )
    });
    assert_eq!(result.failure, Some(ProbeFailure::Timeout));
    assert!(!result.reachable && result.minecraft.is_none());
    assert_eq!(elapsed, Duration::from_secs(5) + MC_PONG_TIMEOUT);
    assert_eq!(rig.permits.available_permits(), 4);
}
