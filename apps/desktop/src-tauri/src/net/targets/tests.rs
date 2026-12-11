//! Tests of the target list: pure texts, validation, and the commands against a real temporary
//! database with a stub dialog (no dialog, no network).

use super::commands::{delete, list, rename, request, update};
use super::consent::{
    consent_text, host_display, update_consent_text, ConsentEnv, ConsentGate, ConsentPrompt,
    NameResolver, WindowState, DIALOG_TITLE,
};
use super::{validate_input, NetTarget, NetTargetInput, PendingTarget, TargetKind};
use crate::backup::test_support::run;
use crate::data::tests::support::{uid, Fixture};
use crate::data::DataCtx;
use crate::net::command_error::{ForbiddenUrlReason, NetCommandError};
use crate::net::resolver::ResolveError;
use crate::net::url_policy::TargetScope;
use serde_json::json;
use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};

// ---- Stand-ins ----

#[derive(Default)]
struct StubPrompt {
    allow: AtomicBool,
    calls: AtomicUsize,
    last: Mutex<Option<(String, String)>>,
    entered: Mutex<Option<Sender<()>>>,
    release: Mutex<Option<Receiver<()>>>,
    /// Runs while the dialog is open (something else changes the database or the state).
    hook: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
}

impl ConsentPrompt for StubPrompt {
    fn ask(&self, title: &str, body: &str) -> bool {
        self.calls.fetch_add(1, Ordering::SeqCst);
        *self.last.lock().unwrap() = Some((title.to_owned(), body.to_owned()));
        let hook = self.hook.lock().unwrap().clone();
        if let Some(hook) = hook {
            hook();
        }
        if let Some(tx) = self.entered.lock().unwrap().as_ref() {
            let _ = tx.send(());
        }
        if let Some(rx) = self.release.lock().unwrap().as_ref() {
            let _ = rx.recv();
        }
        self.allow.load(Ordering::SeqCst)
    }
}

/// .0 = visible, .1 = minimised.
struct Window(AtomicBool, AtomicBool);

impl WindowState for Window {
    fn is_visible(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }

    fn is_minimized(&self) -> bool {
        self.1.load(Ordering::SeqCst)
    }
}

#[derive(Default)]
struct FakeResolver {
    answers: Mutex<HashMap<String, Result<(), ResolveError>>>,
    calls: AtomicUsize,
    /// Hosts whose resolution never answers.
    hang: Mutex<Vec<String>>,
}

impl NameResolver for FakeResolver {
    fn check<'a>(
        &'a self,
        host: &'a str,
        _port: u16,
    ) -> Pin<Box<dyn Future<Output = Result<(), ResolveError>> + Send + 'a>> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        if self.hang.lock().unwrap().iter().any(|h| h == host) {
            return Box::pin(std::future::pending());
        }
        let answer = self
            .answers
            .lock()
            .unwrap()
            .get(host)
            .copied()
            .unwrap_or(Ok(()));
        Box::pin(async move { answer })
    }
}

struct Rig {
    fx: Arc<Fixture>,
    writable: Arc<AtomicBool>,
    writable_fn: Box<dyn Fn() -> bool + Send + Sync>,
    gate: ConsentGate,
    prompt: Arc<StubPrompt>,
    window: Window,
    resolver: FakeResolver,
}

impl Rig {
    fn new(allow: bool) -> Self {
        let prompt = Arc::new(StubPrompt::default());
        prompt.allow.store(allow, Ordering::SeqCst);
        let writable = Arc::new(AtomicBool::new(true));
        let seen = writable.clone();
        Self {
            fx: Arc::new(Fixture::create()),
            writable,
            writable_fn: Box::new(move || seen.load(Ordering::SeqCst)),
            gate: ConsentGate::default(),
            prompt,
            window: Window(AtomicBool::new(true), AtomicBool::new(false)),
            resolver: FakeResolver::default(),
        }
    }

    fn env<'a>(&'a self, ctx: &'a DataCtx) -> ConsentEnv<'a> {
        ConsentEnv {
            gate: &self.gate,
            prompt: self.prompt.clone(),
            window: &self.window,
            resolver: &self.resolver,
            clock: ctx.clock.as_ref(),
            writable: &self.writable_fn,
            resolve_timeout: std::time::Duration::from_millis(100),
        }
    }

    /// Runs this SQL while the dialog is open.
    fn during_dialog(&self, sql: &'static str) {
        let fx = self.fx.clone();
        *self.prompt.hook.lock().unwrap() = Some(Arc::new(move || fx.exec(sql)));
    }

    fn resolver_calls(&self) -> usize {
        self.resolver.calls.load(Ordering::SeqCst)
    }

    fn request(&self, id: &str, input: &NetTargetInput) -> Result<NetTarget, NetCommandError> {
        let ctx = &self.fx.ctx;
        run(request(ctx, &self.env(ctx), id, input))
    }

    fn update(&self, id: &str, input: &NetTargetInput) -> Result<NetTarget, NetCommandError> {
        let ctx = &self.fx.ctx;
        run(update(ctx, &self.env(ctx), id, input))
    }

    fn calls(&self) -> usize {
        self.prompt.calls.load(Ordering::SeqCst)
    }

    fn count(&self) -> i64 {
        self.fx.scalar("SELECT COUNT(*) FROM net_targets")
    }

    fn resolver_says(&self, host: &str, answer: Result<(), ResolveError>) {
        self.resolver
            .answers
            .lock()
            .unwrap()
            .insert(host.to_owned(), answer);
    }
}

fn input(value: serde_json::Value) -> NetTargetInput {
    serde_json::from_value(value).expect("input")
}

fn feed(url: &str) -> NetTargetInput {
    input(json!({ "kind": "feed", "url": url }))
}

fn http(url: &str) -> NetTargetInput {
    input(json!({ "kind": "http_probe", "url": url }))
}

fn tcp(host: &str, port: u16) -> NetTargetInput {
    input(json!({ "kind": "tcp_probe", "host": host, "port": port }))
}

fn pending(value: NetTargetInput) -> PendingTarget {
    validate_input(&value).expect("valid")
}

const T0: &str = "2026-01-01T00:00:00.000Z";
const FEED: &str = "https://hypixel.net/forums/skyblock-patch-notes.158/index.rss";

// ---- Pure texts (§5.5) ----

#[test]
fn feed_text_is_exact() {
    let (title, body) = consent_text(&pending(feed("https://hypixel.net/a/index.rss#top")));
    assert_eq!(title, "Homebase : accès réseau");
    assert_eq!(
        body,
        "Autoriser Homebase à lire régulièrement ce flux ?\n\nSite : hypixel.net\nAdresse : https://hypixel.net/a/index.rss\n\nHomebase le consultera au plus souvent toutes les 15 minutes (fréquence réglable dans Réglages, Accès réseau). Vous pourrez retirer cet accès dans Réglages."
    );
}

#[test]
fn public_probe_texts_are_exact() {
    let (_, http_body) = consent_text(&pending(http("https://example.com/status?a=1")));
    assert_eq!(
        http_body,
        "Autoriser Homebase à vérifier régulièrement que ce service répond ?\n\nSite : example.com\nAdresse : https://example.com/status?a=1\n\nSeuls le code et le temps de réponse sont relevés."
    );
    let (_, tcp_body) = consent_text(&pending(tcp("Example.com", 25565)));
    assert_eq!(
        tcp_body,
        "Autoriser Homebase à vérifier régulièrement que ce service répond ?\n\nHôte : example.com\nPort : 25565\n\nHomebase ouvre seulement une connexion, sans rien envoyer."
    );
}

#[test]
fn lan_texts_are_exact() {
    const TAIL: &str = "\n\nHomebase vérifie seulement que l'appareil répond ; aucune donnée n'est lue ni envoyée. N'autorisez que vos propres appareils.";
    let head = "Autoriser Homebase à sonder un appareil de votre réseau local ?\n\n";
    let (_, body) = consent_text(&pending(http("http://192.168.0.253/")));
    assert_eq!(
        body,
        format!(
            "{head}Adresse : 192.168.0.253\nPort : 80\nProtocole : HTTP (non chiffré)\nChemin : /{TAIL}"
        )
    );
    let (_, body) = consent_text(&pending(http("https://192.168.1.10:8443/a?b=1")));
    assert_eq!(
        body,
        format!(
            "{head}Adresse : 192.168.1.10\nPort : 8443\nProtocole : HTTPS\nChemin : /a?b=1{TAIL}"
        )
    );
    let (_, body) = consent_text(&pending(tcp("192.168.0.253", 22)));
    assert_eq!(
        body,
        format!("{head}Adresse : 192.168.0.253\nPort : 22\nProtocole : TCP{TAIL}")
    );
    let (_, body) = consent_text(&pending(http("http://[fd00::10]:5000/")));
    assert!(body.contains("Adresse : fd00::10\nPort : 5000\n"));
}

#[test]
fn internationalised_host_is_shown_in_ascii_then_unicode() {
    assert_eq!(
        host_display("xn--bcher-kva.example"),
        "xn--bcher-kva.example (bücher.example)"
    );
    assert_eq!(host_display("example.com"), "example.com");
    assert_eq!(host_display("xn--%%%.com"), "xn--%%%.com");
    let (_, body) = consent_text(&pending(feed("https://bücher.example/rss.xml")));
    assert!(body.contains("Site : xn--bcher-kva.example (bücher.example)\n"));
    assert!(body.contains("Adresse : https://xn--bcher-kva.example/rss.xml\n"));
}

#[test]
fn the_whole_url_is_shown() {
    let long = format!("https://example.com/{}", "a".repeat(1_500));
    let (_, body) = consent_text(&pending(feed(&long)));
    assert!(body.contains(&format!("\nAdresse : {long}\n")));
}

fn lan_nas() -> NetTarget {
    NetTarget {
        id: uid(1),
        kind: TargetKind::HttpProbe,
        scope: TargetScope::Lan,
        label: "NAS".into(),
        url: Some("http://192.168.0.253/".into()),
        host: "192.168.0.253".into(),
        port: None,
        consented_at: T0.into(),
        created_at: T0.into(),
        updated_at: T0.into(),
    }
}

#[test]
fn update_text_shows_before_and_after() {
    let current = lan_nas();
    let next = pending(tcp("192.168.0.254", 8080));
    let (title, body) = update_consent_text(&current, &next);
    assert_eq!(title, DIALOG_TITLE);
    let (_, next_body) = consent_text(&next);
    assert_eq!(
        body,
        format!(
            "Modifier l'accès « NAS » ?\n\nAvant : http://192.168.0.253/\n\nAprès :\n{next_body}"
        )
    );
    let tcp_current = NetTarget {
        kind: TargetKind::TcpProbe,
        url: None,
        port: Some(22),
        ..current
    };
    let (_, body) = update_consent_text(&tcp_current, &next);
    assert!(body.contains("Avant : 192.168.0.253:22 (TCP)\n"));
}

#[test]
fn minecraft_text_is_the_one_of_the_spec() {
    let mut target = pending(tcp("mc.hypixel.net", 25565));
    target.kind = TargetKind::MinecraftProbe;
    let (_, body) = consent_text(&target);
    assert!(body.starts_with("Autoriser Homebase à interroger régulièrement ce serveur Minecraft ?\n\nServeur : mc.hypixel.net\nPort : 25565\n\n"));
}

#[test]
fn default_label_is_the_host_or_ip_and_port() {
    assert_eq!(pending(feed(FEED)).effective_label(), "hypixel.net");
    assert_eq!(
        pending(http("http://192.168.0.253/")).effective_label(),
        "192.168.0.253:80"
    );
    assert_eq!(
        pending(tcp("192.168.0.253", 22)).effective_label(),
        "192.168.0.253:22"
    );
    assert_eq!(
        pending(http("http://[fd00::10]:5000/")).effective_label(),
        "[fd00::10]:5000"
    );
}

// ---- Input ----

#[test]
fn input_refuses_unknown_keys_and_kinds() {
    let scope = json!({ "kind": "feed", "url": FEED, "scope": "lan" });
    assert!(serde_json::from_value::<NetTargetInput>(scope).is_err());
    let unknown = json!({ "kind": "udp_probe", "host": "example.com", "port": 1 });
    assert!(serde_json::from_value::<NetTargetInput>(unknown).is_err());
    let float = json!({ "kind": "tcp_probe", "host": "example.com", "port": 80.5 });
    assert!(serde_json::from_value::<NetTargetInput>(float).is_err());
    let big = json!({ "kind": "tcp_probe", "host": "example.com", "port": 70000 });
    assert!(serde_json::from_value::<NetTargetInput>(big).is_err());
}

#[test]
fn minecraft_probe_is_accepted_with_its_scope_and_bad_ports_are_refused() {
    let rig = Rig::new(true);
    let mc = |host: &str, port: u16| {
        input(json!({ "kind": "minecraft_probe", "host": host, "port": port }))
    };
    let public = rig.request(&uid(1), &mc("MC.Hypixel.net", 25565)).unwrap();
    assert_eq!(public.kind, TargetKind::MinecraftProbe);
    assert_eq!(public.scope, TargetScope::Public);
    assert_eq!(
        (public.host.as_str(), public.port),
        ("mc.hypixel.net", Some(25565))
    );
    assert_eq!(public.url, None);
    let lan = rig.request(&uid(2), &mc("192.168.0.253", 25565)).unwrap();
    assert_eq!(lan.scope, TargetScope::Lan);
    assert_eq!(rig.calls(), 2);
    // Ports of printers and the like are refused without a dialog (L59), the TCP probe is not.
    assert_eq!(
        rig.request(&uid(3), &mc("192.168.0.253", 9100)),
        Err(forbidden(ForbiddenUrlReason::Port))
    );
    assert_eq!(
        rig.request(&uid(3), &mc("127.0.0.1", 25565)),
        Err(NetCommandError::ForbiddenAddress)
    );
    assert_eq!(rig.calls(), 2);
    assert!(rig.request(&uid(4), &tcp("192.168.0.253", 9100)).is_ok());
}

#[test]
fn malformed_id_is_refused_without_dialog() {
    let rig = Rig::new(true);
    for id in ["", "not-a-uuid", "ABCDEF00-0000-4000-8000-000000000001"] {
        assert_eq!(
            rig.request(id, &feed(FEED)),
            Err(NetCommandError::invalid("id"))
        );
    }
    assert_eq!(rig.calls(), 0);
}

fn forbidden(reason: ForbiddenUrlReason) -> NetCommandError {
    NetCommandError::ForbiddenUrl { reason }
}

#[test]
fn every_policy_refusal_gives_its_error_without_dialog() {
    use ForbiddenUrlReason::*;
    let rig = Rig::new(true);
    let too_long = format!("https://example.com/{}", "a".repeat(2_040));
    let labelled = |label: String| input(json!({ "kind": "feed", "url": FEED, "label": label }));
    let cases: Vec<(NetTargetInput, NetCommandError)> = vec![
        (feed("http://example.com/feed"), forbidden(Scheme)),
        (feed("https://u:p@example.com/"), forbidden(Credentials)),
        (feed("https://example.com:25/"), forbidden(Port)),
        (feed("https://localhost/"), forbidden(LocalName)),
        (feed("https://a.localhost/"), forbidden(LocalName)),
        (feed("https://nas/"), forbidden(SingleLabel)),
        (feed("pas une url"), forbidden(Invalid)),
        (feed(&too_long), forbidden(TooLong)),
        (
            feed("https://127.0.0.1/"),
            NetCommandError::ForbiddenAddress,
        ),
        (
            feed("https://2130706433/"),
            NetCommandError::ForbiddenAddress,
        ),
        (feed("https://[::1]/"), NetCommandError::ForbiddenAddress),
        (
            feed("https://169.254.169.254/"),
            NetCommandError::ForbiddenAddress,
        ),
        (feed("https://192.168.1.10/feed"), forbidden(LanNotAllowed)),
        (http("http://example.com/"), forbidden(Scheme)),
        (http("http://192.168.0.253:9100/"), forbidden(Port)),
        (http("http://8.8.8.8/"), forbidden(Scheme)),
        (
            http("https://127.0.0.1/"),
            NetCommandError::ForbiddenAddress,
        ),
        (tcp("127.0.0.1", 80), NetCommandError::ForbiddenAddress),
        (tcp("localhost", 80), forbidden(LocalName)),
        (tcp("nas", 80), forbidden(SingleLabel)),
        (tcp("", 80), NetCommandError::invalid("host")),
        (tcp("example.com", 0), NetCommandError::invalid("port")),
        (labelled("x".repeat(101)), NetCommandError::invalid("label")),
        (
            labelled("a\u{202E}b".into()),
            NetCommandError::invalid("label"),
        ),
        (labelled("   ".into()), NetCommandError::invalid("label")),
    ];
    for (n, (case, expected)) in cases.into_iter().enumerate() {
        assert_eq!(rig.request(&uid(1), &case), Err(expected), "case {n}");
    }
    assert_eq!(rig.calls(), 0);
    assert_eq!(rig.count(), 0);
}

#[test]
fn resolution_runs_only_after_the_click_and_a_failure_inserts_nothing() {
    let rig = Rig::new(true);
    rig.resolver_says(
        "nas.example",
        Err(ResolveError::Forbidden { all_lan: true }),
    );
    rig.resolver_says(
        "localtest.example",
        Err(ResolveError::Forbidden { all_lan: false }),
    );
    rig.resolver_says("missing.example", Err(ResolveError::NotFound));
    rig.resolver
        .hang
        .lock()
        .unwrap()
        .push("slow.example".into());
    assert_eq!(
        rig.request(&uid(1), &http("https://nas.example/")),
        Err(NetCommandError::PrivateName)
    );
    assert_eq!(
        rig.request(&uid(1), &feed("https://localtest.example/")),
        Err(NetCommandError::ForbiddenAddress)
    );
    assert_eq!(
        rig.request(&uid(1), &tcp("missing.example", 80)),
        Err(NetCommandError::Dns)
    );
    // The timeout gives `dns`.
    assert_eq!(
        rig.request(&uid(1), &tcp("slow.example", 80)),
        Err(NetCommandError::Dns)
    );
    // One dialog and one resolution per request; nothing was inserted.
    assert_eq!(rig.calls(), 4);
    assert_eq!(rig.resolver_calls(), 4);
    assert_eq!(rig.count(), 0);
    // No refusal was recorded: the next request opens the dialog at once.
    assert!(rig.request(&uid(1), &feed(FEED)).is_ok());
}

#[test]
fn no_dns_request_is_made_before_a_click() {
    let rig = Rig::new(false);
    let named = feed(FEED);
    // Policy refusal, malformed id.
    let _ = rig.request(&uid(1), &feed("http://example.com/"));
    let _ = rig.request("junk", &named);
    // Hidden then minimised window.
    rig.window.0.store(false, Ordering::SeqCst);
    assert_eq!(
        rig.request(&uid(1), &named),
        Err(NetCommandError::WindowHidden)
    );
    rig.window.0.store(true, Ordering::SeqCst);
    rig.window.1.store(true, Ordering::SeqCst);
    assert_eq!(
        rig.request(&uid(1), &named),
        Err(NetCommandError::WindowHidden)
    );
    rig.window.1.store(false, Ordering::SeqCst);
    // Refused in the dialog, then the pause.
    assert_eq!(rig.request(&uid(1), &named), Err(NetCommandError::Declined));
    assert!(matches!(
        rig.request(&uid(1), &named),
        Err(NetCommandError::DialogBusy { .. })
    ));
    // Writes refused, duplicate, limit.
    rig.writable.store(true, Ordering::SeqCst);
    assert_eq!(rig.calls(), 1);
    assert_eq!(rig.resolver_calls(), 0);
}

#[test]
fn a_busy_dialog_makes_no_dns_request_either() {
    let rig = Rig::new(true);
    let (entered_tx, entered_rx) = channel();
    let (release_tx, release_rx) = channel();
    *rig.prompt.entered.lock().unwrap() = Some(entered_tx);
    *rig.prompt.release.lock().unwrap() = Some(release_rx);
    std::thread::scope(|scope| {
        let first = scope.spawn(|| rig.request(&uid(1), &http("http://192.168.0.253/")));
        entered_rx.recv().unwrap();
        assert!(matches!(
            rig.request(&uid(2), &feed(FEED)),
            Err(NetCommandError::DialogBusy { .. })
        ));
        release_tx.send(()).unwrap();
        first.join().unwrap().unwrap();
    });
    assert_eq!(rig.resolver_calls(), 0);
}

#[test]
fn duplicates_and_the_limit_make_no_dns_request() {
    let rig = Rig::new(true);
    rig.request(&uid(1), &feed(FEED)).unwrap();
    let before = rig.resolver_calls();
    assert!(rig.request(&uid(2), &feed(FEED)).is_err());
    assert_eq!(rig.resolver_calls(), before);
}

#[test]
fn restoration_armed_during_the_dialog_gives_unavailable() {
    let rig = Rig::new(true);
    let writable = rig.writable.clone();
    *rig.prompt.hook.lock().unwrap() =
        Some(Arc::new(move || writable.store(false, Ordering::SeqCst)));
    assert_eq!(
        rig.request(&uid(1), &feed(FEED)),
        Err(NetCommandError::Unavailable)
    );
    assert_eq!(rig.count(), 0);
    assert_eq!(rig.resolver_calls(), 0);
}

const OTHER_FEED_ROW: &str = "INSERT INTO net_targets (id, kind, scope, url, host, port, label, consented_at, created_at, updated_at)
  VALUES ('00000000-0000-4000-8000-0000000000aa', 'feed', 'public', 'https://hypixel.net/forums/skyblock-patch-notes.158/index.rss', 'hypixel.net', NULL, 'L', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')";

#[test]
fn a_duplicate_inserted_during_the_dialog_is_caught_by_the_transaction() {
    let rig = Rig::new(true);
    rig.during_dialog(OTHER_FEED_ROW);
    assert_eq!(
        rig.request(&uid(1), &feed(FEED)),
        Err(NetCommandError::AlreadyExists {
            id: "00000000-0000-4000-8000-0000000000aa".into()
        })
    );
    assert_eq!(rig.count(), 1);
}

#[test]
fn the_fiftieth_target_inserted_during_the_dialog_gives_limit_reached() {
    let rig = Rig::new(true);
    rig.during_dialog(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 50)
         INSERT INTO net_targets (id, kind, scope, url, host, port, label, consented_at, created_at, updated_at)
         SELECT '10000000-0000-4000-8000-' || printf('%012d', i), 'tcp_probe', 'public', NULL, 'example.com', 1000 + i, 'L',
                '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z' FROM n",
    );
    assert_eq!(
        rig.request(&uid(1), &feed(FEED)),
        Err(NetCommandError::LimitReached)
    );
    assert_eq!(rig.count(), 50);
}

#[test]
fn update_rechecks_after_the_dialog() {
    let rig = Rig::new(true);
    rig.request(&uid(1), &http("http://192.168.0.253/"))
        .unwrap();
    // The identity is taken during the dialog.
    rig.during_dialog(
        "INSERT INTO net_targets (id, kind, scope, url, host, port, label, consented_at, created_at, updated_at)
         VALUES ('00000000-0000-4000-8000-0000000000bb', 'http_probe', 'lan', 'http://192.168.0.254/', '192.168.0.254', NULL, 'L',
                 '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
    );
    assert_eq!(
        rig.update(&uid(1), &http("http://192.168.0.254/")),
        Err(NetCommandError::AlreadyExists {
            id: "00000000-0000-4000-8000-0000000000bb".into()
        })
    );
    // The target is deleted during the dialog.
    rig.during_dialog("DELETE FROM net_targets WHERE id = '00000000-0000-4000-8000-000000000001'");
    assert_eq!(
        rig.update(&uid(1), &http("http://192.168.0.200/")),
        Err(NetCommandError::NotFound)
    );
    assert_eq!(rig.count(), 1);
}

#[test]
fn the_pause_restarts_from_now_when_the_clock_went_back() {
    let rig = Rig::new(false);
    rig.fx.at("2026-01-01T00:00:05.000Z");
    assert_eq!(
        rig.request(&uid(1), &feed(FEED)),
        Err(NetCommandError::Declined)
    );
    rig.fx.at("2026-01-01T00:00:00.000Z");
    let busy = |ms| Err(NetCommandError::DialogBusy { retry_after_ms: ms });
    assert_eq!(rig.request(&uid(1), &feed(FEED)), busy(10_000));
    rig.fx.at("2026-01-01T00:00:09.000Z");
    assert_eq!(rig.request(&uid(1), &feed(FEED)), busy(1_000));
    rig.prompt.allow.store(true, Ordering::SeqCst);
    rig.fx.at("2026-01-01T00:00:10.000Z");
    assert!(rig.request(&uid(1), &feed(FEED)).is_ok());
}

#[test]
fn a_minimised_window_gives_window_hidden_without_dialog() {
    let rig = Rig::new(true);
    rig.window.1.store(true, Ordering::SeqCst);
    assert_eq!(
        rig.request(&uid(1), &feed(FEED)),
        Err(NetCommandError::WindowHidden)
    );
    assert_eq!(rig.calls(), 0);
}

#[test]
fn only_the_explicit_allow_label_is_a_consent() {
    use super::consent::is_authorized;
    assert!(is_authorized(Some("Autoriser")));
    for other in [None, Some("Annuler"), Some("autoriser"), Some("")] {
        assert!(!is_authorized(other), "{other:?}");
    }
}

#[test]
fn invisible_formatting_characters_are_refused_in_labels() {
    let rig = Rig::new(true);
    rig.request(&uid(1), &feed(FEED)).unwrap();
    for c in ['\u{061C}', '\u{180E}', '\u{2060}', '\u{2062}', '\u{2064}'] {
        assert_eq!(
            run(rename(&rig.fx.ctx, &uid(1), &format!("a{c}b"))),
            Err(NetCommandError::invalid("label")),
            "{c:?}"
        );
    }
}

#[test]
fn the_database_refuses_nul_tricks() {
    let rig = Rig::new(true);
    rig.request(&uid(1), &feed(FEED)).unwrap();
    let big = |n: u32| format!("replace(hex(zeroblob({n})), '0', 'a')");
    let target = |id: &str, url: &str, host: &str, created: &str| {
        format!(
            "INSERT INTO net_targets (id, kind, scope, url, host, port, label, consented_at, created_at, updated_at)
             VALUES ({id}, 'http_probe', 'public', {url}, {host}, NULL, 'L', '{T0}', {created}, '{T0}')"
        )
    };
    let good_id = "'00000000-0000-4000-8000-0000000000c1'";
    let good_url = "'https://a.example/'";
    let good_host = "'a.example'";
    let good_at = format!("'{T0}'");
    // Control: the statement is accepted when nothing is wrong.
    assert!(!rig
        .fx
        .exec_fails(&target(good_id, good_url, good_host, &good_at)));
    rig.fx.exec("DELETE FROM net_targets WHERE id LIKE '%c1'");
    let refused = [
        target(
            "'00000000-0000-4000-8000-0000000000c1' || char(0) || 'x'",
            good_url,
            good_host,
            &good_at,
        ),
        target(
            good_id,
            &format!("'https://a.example/' || char(0) || {}", big(1_100)),
            good_host,
            &good_at,
        ),
        target(
            good_id,
            good_url,
            &format!("'a.example' || char(0) || {}", big(200)),
            &good_at,
        ),
        target(
            good_id,
            good_url,
            good_host,
            &format!("'{T0}' || char(0) || 'x'"),
        ),
    ];
    for (n, sql) in refused.iter().enumerate() {
        assert!(rig.fx.exec_fails(sql), "case {n}");
    }
    let item = |column: &str, value: &str| {
        format!(
            "INSERT INTO feed_items (target_id, item_id, {column}, first_seen_at, last_seen_at)
             VALUES ('{t}', '{i}', {value}, '{T0}', '{T0}')",
            t = uid(1),
            i = "0".repeat(32)
        )
    };
    assert!(!rig.fx.exec_fails(&item("title", "'ok'")));
    rig.fx.exec("DELETE FROM feed_items");
    for (column, bound) in [
        ("title", 1_200),
        ("url", 8_192),
        ("excerpt", 2_000),
        ("author", 400),
    ] {
        let value = format!("'x' || char(0) || {}", big(bound / 2 + 10));
        assert!(rig.fx.exec_fails(&item(column, &value)), "{column}");
    }
    let nul_item = format!(
        "INSERT INTO feed_items (target_id, item_id, first_seen_at, last_seen_at)
         VALUES ('{}', '{}' || char(0) || 'x', '{T0}', '{T0}')",
        uid(1),
        "0".repeat(32)
    );
    assert!(rig.fx.exec_fails(&nul_item));
    assert!(rig.fx.exec_fails(&format!(
        "INSERT INTO net_settings (id, feed_interval_minutes, updated_at) VALUES (1, 30, '{T0}' || char(0) || 'x')"
    )));
    assert_eq!(rig.fx.scalar("SELECT COUNT(*) FROM feed_items"), 0);
}

#[test]
fn literal_ips_are_not_resolved() {
    let rig = Rig::new(true);
    rig.request(&uid(1), &http("http://192.168.0.253/"))
        .unwrap();
    rig.request(&uid(2), &tcp("8.8.8.8", 53)).unwrap();
    assert_eq!(rig.resolver.calls.load(Ordering::SeqCst), 0);
}

// ---- request ----

#[test]
fn accepted_request_inserts_the_row_with_the_fixed_clock() {
    let rig = Rig::new(true);
    let target = rig
        .request(&uid(1), &feed(&format!("{FEED}#frag")))
        .unwrap();
    assert_eq!(rig.calls(), 1);
    assert_eq!(rig.count(), 1);
    assert_eq!(target.id, uid(1));
    assert_eq!(target.url.as_deref(), Some(FEED));
    assert_eq!(target.host, "hypixel.net");
    assert_eq!(target.label, "hypixel.net");
    assert_eq!(target.consented_at, T0);
    assert_eq!(target.created_at, T0);
    assert_eq!(target.updated_at, T0);
    let wire = serde_json::to_value(&target).unwrap();
    assert_eq!(
        wire,
        json!({
            "id": uid(1), "kind": "feed", "scope": "public", "label": "hypixel.net",
            "url": FEED, "host": "hypixel.net", "port": null,
            "consentedAt": T0, "createdAt": T0, "updatedAt": T0,
        })
    );
    let (title, body) = rig.prompt.last.lock().unwrap().clone().unwrap();
    assert_eq!(title, DIALOG_TITLE);
    assert!(body.contains(&format!("Adresse : {FEED}\n")));
}

#[test]
fn lan_and_tcp_targets_are_stored_with_their_scope() {
    let rig = Rig::new(true);
    let labelled = json!({ "kind": "http_probe", "url": "http://192.168.0.253/", "label": "  OpenMediaVault " });
    let nas = rig.request(&uid(1), &input(labelled)).unwrap();
    assert_eq!(
        serde_json::to_value(&nas).unwrap(),
        json!({
            "id": uid(1), "kind": "http_probe", "scope": "lan", "label": "OpenMediaVault",
            "url": "http://192.168.0.253/", "host": "192.168.0.253", "port": null,
            "consentedAt": T0, "createdAt": T0, "updatedAt": T0,
        })
    );
    let port = rig
        .request(&uid(2), &tcp("MC.Example.com.", 25565))
        .unwrap();
    assert_eq!(port.scope, TargetScope::Public);
    assert_eq!(port.host, "mc.example.com");
    assert_eq!(port.port, Some(25565));
    assert_eq!(port.url, None);
    let v6 = rig.request(&uid(3), &tcp("[fd00::1]", 22)).unwrap();
    assert_eq!(v6.host, "fd00::1");
    assert_eq!(v6.scope, TargetScope::Lan);
}

#[test]
fn declined_request_inserts_nothing() {
    let rig = Rig::new(false);
    assert_eq!(
        rig.request(&uid(1), &feed(FEED)),
        Err(NetCommandError::Declined)
    );
    assert_eq!(rig.calls(), 1);
    assert_eq!(rig.count(), 0);
}

#[test]
fn a_refusal_blocks_new_requests_for_ten_seconds() {
    let rig = Rig::new(false);
    assert_eq!(
        rig.request(&uid(1), &feed(FEED)),
        Err(NetCommandError::Declined)
    );
    rig.prompt.allow.store(true, Ordering::SeqCst);
    assert_eq!(
        rig.request(&uid(1), &feed(FEED)),
        Err(NetCommandError::DialogBusy {
            retry_after_ms: 10_000
        })
    );
    rig.fx.at("2026-01-01T00:00:04.000Z");
    assert_eq!(
        rig.request(&uid(1), &feed(FEED)),
        Err(NetCommandError::DialogBusy {
            retry_after_ms: 6_000
        })
    );
    assert_eq!(rig.calls(), 1);
    rig.fx.at("2026-01-01T00:00:10.000Z");
    let target = rig.request(&uid(1), &feed(FEED)).unwrap();
    assert_eq!(rig.calls(), 2);
    assert_eq!(target.consented_at, "2026-01-01T00:00:10.000Z");
}

#[test]
fn a_refusal_also_blocks_a_modification_and_the_other_way_round() {
    let rig = Rig::new(true);
    rig.request(&uid(1), &http("http://192.168.0.253/"))
        .unwrap();
    rig.prompt.allow.store(false, Ordering::SeqCst);
    assert_eq!(
        rig.update(&uid(1), &http("http://192.168.0.254/")),
        Err(NetCommandError::Declined)
    );
    assert_eq!(
        rig.request(&uid(2), &feed(FEED)),
        Err(NetCommandError::DialogBusy {
            retry_after_ms: 10_000
        })
    );
    assert_eq!(
        rig.update(&uid(1), &http("http://192.168.0.255/")),
        Err(NetCommandError::DialogBusy {
            retry_after_ms: 10_000
        })
    );
}

#[test]
fn a_second_simultaneous_request_gets_dialog_busy() {
    let rig = Rig::new(true);
    let (entered_tx, entered_rx) = channel();
    let (release_tx, release_rx) = channel();
    *rig.prompt.entered.lock().unwrap() = Some(entered_tx);
    *rig.prompt.release.lock().unwrap() = Some(release_rx);
    std::thread::scope(|scope| {
        let first = scope.spawn(|| rig.request(&uid(1), &feed(FEED)));
        entered_rx.recv().expect("first dialog opened");
        let second = rig.request(&uid(2), &http("http://192.168.0.253/"));
        assert_eq!(
            second,
            Err(NetCommandError::DialogBusy {
                retry_after_ms: 1_000
            })
        );
        release_tx.send(()).unwrap();
        assert!(first.join().unwrap().is_ok());
    });
    assert_eq!(rig.calls(), 1);
    assert_eq!(rig.count(), 1);
}

#[test]
fn duplicates_are_refused_without_dialog() {
    let rig = Rig::new(true);
    rig.request(&uid(1), &feed(FEED)).unwrap();
    assert_eq!(rig.calls(), 1);
    // Same identity (the fragment and the label do not count), other id.
    let same = input(json!({ "kind": "feed", "url": format!("{FEED}#x"), "label": "Autre" }));
    assert_eq!(
        rig.request(&uid(2), &same),
        Err(NetCommandError::AlreadyExists { id: uid(1) })
    );
    // Same id, other identity.
    assert_eq!(
        rig.request(&uid(1), &http("http://192.168.0.253/")),
        Err(NetCommandError::AlreadyExists { id: uid(1) })
    );
    // A feed and a probe of the same URL are two different identities.
    assert!(rig.request(&uid(3), &http(FEED)).is_ok());
    assert_eq!(rig.calls(), 2);
    assert_eq!(rig.count(), 2);
}

#[test]
fn the_fifty_first_target_is_refused_without_dialog() {
    let rig = Rig::new(true);
    for n in 1..=50_u32 {
        rig.fx.exec(&format!(
            "INSERT INTO net_targets (id, kind, scope, url, host, port, label, consented_at, created_at, updated_at)
             VALUES ('{id}', 'tcp_probe', 'public', NULL, 'example.com', {port}, 'T{n}', '{T0}', '{T0}', '{T0}')",
            id = uid(n),
            port = 1000 + n
        ));
    }
    assert_eq!(
        rig.request(&uid(99), &feed(FEED)),
        Err(NetCommandError::LimitReached)
    );
    assert_eq!(rig.calls(), 0);
    assert_eq!(rig.count(), 50);
}

#[test]
fn hidden_window_gives_window_hidden_without_dialog() {
    let rig = Rig::new(true);
    rig.window.0.store(false, Ordering::SeqCst);
    assert_eq!(
        rig.request(&uid(1), &feed(FEED)),
        Err(NetCommandError::WindowHidden)
    );
    assert_eq!(rig.calls(), 0);
    assert_eq!(rig.count(), 0);
    // The lock was released: once visible again, the request goes through.
    rig.window.0.store(true, Ordering::SeqCst);
    assert!(rig.request(&uid(1), &feed(FEED)).is_ok());
}

#[test]
fn writes_refused_means_unavailable_everywhere_without_dialog_or_write() {
    let rig = Rig::new(true);
    rig.request(&uid(1), &http("http://192.168.0.253/"))
        .unwrap();
    let calls = rig.calls();
    let ctx = rig.fx.read_only();
    let env = rig.env(&ctx);
    assert_eq!(
        run(request(&ctx, &env, &uid(2), &feed(FEED))),
        Err(NetCommandError::Unavailable)
    );
    assert_eq!(
        run(update(&ctx, &env, &uid(1), &http("http://192.168.0.254/"))),
        Err(NetCommandError::Unavailable)
    );
    assert_eq!(
        run(rename(&ctx, &uid(1), "Autre")),
        Err(NetCommandError::Unavailable)
    );
    assert_eq!(
        run(delete(&ctx, &uid(1))),
        Err(NetCommandError::Unavailable)
    );
    assert_eq!(rig.calls(), calls);
    assert_eq!(rig.count(), 1);
    // Reading stays allowed.
    assert_eq!(run(list(&ctx)).unwrap().len(), 1);
}

// ---- update ----

#[test]
fn same_identity_with_a_new_label_opens_no_dialog() {
    let rig = Rig::new(true);
    rig.request(&uid(1), &http("http://192.168.0.253/"))
        .unwrap();
    rig.fx.at("2026-01-02T00:00:00.000Z");
    let relabelled =
        json!({ "kind": "http_probe", "url": "http://192.168.0.253:80/", "label": "NAS" });
    let renamed = rig.update(&uid(1), &input(relabelled)).unwrap();
    assert_eq!(rig.calls(), 1);
    assert_eq!(renamed.label, "NAS");
    assert_eq!(renamed.consented_at, T0);
    assert_eq!(renamed.updated_at, "2026-01-02T00:00:00.000Z");
    // No label given: nothing changes.
    let same = rig.update(&uid(1), &http("http://192.168.0.253/")).unwrap();
    assert_eq!(same, renamed);
    assert_eq!(rig.calls(), 1);
}

#[test]
fn a_new_address_asks_again_and_keeps_the_id() {
    let rig = Rig::new(true);
    let before = rig
        .request(&uid(1), &http("http://192.168.0.253/"))
        .unwrap();
    rig.fx.at("2026-02-03T04:05:06.007Z");
    let after = rig
        .update(&uid(1), &http("http://192.168.0.254:8080/"))
        .unwrap();
    assert_eq!(rig.calls(), 2);
    assert_eq!(after.id, before.id);
    assert_eq!(after.url.as_deref(), Some("http://192.168.0.254:8080/"));
    assert_eq!(after.host, "192.168.0.254");
    assert_eq!(after.label, before.label);
    assert_eq!(after.created_at, T0);
    assert_eq!(after.consented_at, "2026-02-03T04:05:06.007Z");
    assert_eq!(after.updated_at, "2026-02-03T04:05:06.007Z");
    let (_, body) = rig.prompt.last.lock().unwrap().clone().unwrap();
    assert!(body.starts_with(
        "Modifier l'accès « 192.168.0.253:80 » ?\n\nAvant : http://192.168.0.253/\n\nAprès :\n"
    ));
    assert_eq!(rig.count(), 1);
}

#[test]
fn a_refused_modification_changes_nothing() {
    let rig = Rig::new(true);
    let before = rig
        .request(&uid(1), &http("http://192.168.0.253/"))
        .unwrap();
    rig.prompt.allow.store(false, Ordering::SeqCst);
    rig.fx.at("2026-02-03T00:00:00.000Z");
    assert_eq!(
        rig.update(&uid(1), &http("http://192.168.0.254/")),
        Err(NetCommandError::Declined)
    );
    assert_eq!(run(list(&rig.fx.ctx)).unwrap(), vec![before]);
}

#[test]
fn changing_family_is_refused_but_probes_can_change_into_one_another() {
    let rig = Rig::new(true);
    rig.request(&uid(1), &feed(FEED)).unwrap();
    rig.request(&uid(2), &http("http://192.168.0.253/"))
        .unwrap();
    let calls = rig.calls();
    assert_eq!(
        rig.update(&uid(1), &tcp("example.com", 80)),
        Err(NetCommandError::WrongKind)
    );
    assert_eq!(
        rig.update(&uid(1), &http("https://example.com/")),
        Err(NetCommandError::WrongKind)
    );
    assert_eq!(
        rig.update(&uid(2), &feed("https://example.com/rss")),
        Err(NetCommandError::WrongKind)
    );
    assert_eq!(rig.calls(), calls);
    let changed = rig.update(&uid(2), &tcp("192.168.0.253", 22)).unwrap();
    assert_eq!(changed.kind, TargetKind::TcpProbe);
    assert_eq!(changed.url, None);
    assert_eq!(changed.port, Some(22));
    assert_eq!(rig.calls(), calls + 1);
}

#[test]
fn updating_to_another_targets_identity_is_a_duplicate() {
    let rig = Rig::new(true);
    rig.request(&uid(1), &feed(FEED)).unwrap();
    rig.request(&uid(2), &feed("https://example.com/rss"))
        .unwrap();
    let calls = rig.calls();
    assert_eq!(
        rig.update(&uid(2), &feed(FEED)),
        Err(NetCommandError::AlreadyExists { id: uid(1) })
    );
    assert_eq!(rig.calls(), calls);
}

#[test]
fn updating_an_absent_target_is_not_found() {
    let rig = Rig::new(true);
    assert_eq!(
        rig.update(&uid(7), &feed(FEED)),
        Err(NetCommandError::NotFound)
    );
    assert_eq!(
        rig.update("junk", &feed(FEED)),
        Err(NetCommandError::NotFound)
    );
    assert_eq!(rig.calls(), 0);
}

#[test]
fn update_validates_before_any_dialog() {
    let rig = Rig::new(true);
    rig.request(&uid(1), &feed(FEED)).unwrap();
    let calls = rig.calls();
    assert_eq!(
        rig.update(&uid(1), &feed("http://example.com/")),
        Err(forbidden(ForbiddenUrlReason::Scheme))
    );
    rig.window.0.store(false, Ordering::SeqCst);
    assert_eq!(
        rig.update(&uid(1), &feed("https://example.com/rss")),
        Err(NetCommandError::WindowHidden)
    );
    assert_eq!(rig.calls(), calls);
}

// ---- Stored rows ----

#[test]
fn inconsistent_rows_are_ignored_on_read() {
    let rig = Rig::new(true);
    rig.request(&uid(1), &feed(FEED)).unwrap();
    let insert = |id: u32, kind: &str, scope: &str, url: &str, host: &str, port: &str, at: &str| {
        rig.fx.exec_unchecked(&format!(
            "INSERT INTO net_targets (id, kind, scope, url, host, port, label, consented_at, created_at, updated_at)
             VALUES ('{}', '{kind}', '{scope}', {url}, '{host}', {port}, 'L', {at}, '{T0}', '{T0}')",
            uid(id)
        ));
    };
    let consented = format!("'{T0}'");
    // Local scope with a public host.
    insert(
        2,
        "http_probe",
        "lan",
        "'https://8.8.8.8/'",
        "8.8.8.8",
        "NULL",
        &consented,
    );
    // Never consented.
    insert(
        3,
        "tcp_probe",
        "public",
        "NULL",
        "example.com",
        "80",
        "NULL",
    );
    // A feed marked local (CHECK bypassed).
    insert(
        4,
        "feed",
        "lan",
        "'https://example.com/rss'",
        "example.com",
        "NULL",
        &consented,
    );
    // Host that disagrees with the URL.
    insert(
        5,
        "http_probe",
        "public",
        "'https://example.com/'",
        "other.example",
        "NULL",
        &consented,
    );
    // A scheme the policy refuses.
    insert(
        6,
        "feed",
        "public",
        "'http://example.com/rss'",
        "example.com",
        "NULL",
        &consented,
    );
    let listed = run(list(&rig.fx.ctx)).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, uid(1));
    for n in 2..=6 {
        assert_eq!(
            rig.update(&uid(n), &feed("https://example.org/rss")),
            Err(NetCommandError::NotFound),
            "update {n}"
        );
        assert_eq!(
            run(rename(&rig.fx.ctx, &uid(n), "Nouveau")),
            Err(NetCommandError::NotFound),
            "rename {n}"
        );
    }
    // The invalid rows can still be removed.
    run(delete(&rig.fx.ctx, &uid(2))).unwrap();
    assert_eq!(rig.count(), 5);
}

#[test]
fn list_is_in_creation_order() {
    let rig = Rig::new(true);
    rig.request(&uid(2), &feed(FEED)).unwrap();
    rig.fx.at("2026-01-01T00:00:01.000Z");
    rig.request(&uid(1), &http("http://192.168.0.253/"))
        .unwrap();
    rig.request(&uid(3), &tcp("192.168.0.253", 22)).unwrap();
    let ids: Vec<String> = run(list(&rig.fx.ctx))
        .unwrap()
        .into_iter()
        .map(|t| t.id)
        .collect();
    assert_eq!(ids, [uid(2), uid(1), uid(3)]);
}

// ---- rename and delete ----

#[test]
fn rename_trims_bounds_and_cleans_the_label() {
    let rig = Rig::new(true);
    rig.request(&uid(1), &feed(FEED)).unwrap();
    rig.fx.at("2026-01-05T00:00:00.000Z");
    let ctx = &rig.fx.ctx;
    let renamed = run(rename(ctx, &uid(1), "  SkyBlock Alpha \u{3000}")).unwrap();
    assert_eq!(renamed.label, "SkyBlock Alpha");
    assert_eq!(renamed.updated_at, "2026-01-05T00:00:00.000Z");
    assert_eq!(renamed.consented_at, T0);
    for bad in ["", "   ", "a\nb", "a\u{0}b", "a\u{200B}b", "a\u{2066}b"] {
        assert_eq!(
            run(rename(ctx, &uid(1), bad)),
            Err(NetCommandError::invalid("label")),
            "{bad:?}"
        );
    }
    assert_eq!(
        run(rename(ctx, &uid(1), &"x".repeat(101))),
        Err(NetCommandError::invalid("label"))
    );
    // 100 UTF-16 units: 50 characters outside the BMP.
    assert!(run(rename(ctx, &uid(1), &"😀".repeat(50))).is_ok());
    assert_eq!(
        run(rename(ctx, &uid(1), &"😀".repeat(51))),
        Err(NetCommandError::invalid("label"))
    );
    assert_eq!(
        run(rename(ctx, &uid(9), "Absente")),
        Err(NetCommandError::NotFound)
    );
    assert_eq!(rig.calls(), 1);
}

#[test]
fn delete_is_idempotent_and_cascades_to_the_feed_data() {
    let rig = Rig::new(true);
    rig.request(&uid(1), &feed(FEED)).unwrap();
    rig.request(&uid(2), &feed("https://example.com/rss"))
        .unwrap();
    for n in [1, 2] {
        rig.fx.exec(&format!(
            "INSERT INTO feed_filters (target_id, authors, title_contains, updated_at)
               VALUES ('{id}', '[\"a\"]', '[]', '{T0}');
             INSERT INTO feed_items (target_id, item_id, first_seen_at, last_seen_at)
               VALUES ('{id}', '{item}', '{T0}', '{T0}')",
            id = uid(n),
            item = "0".repeat(32)
        ));
    }
    let ctx = &rig.fx.ctx;
    run(delete(ctx, &uid(1))).unwrap();
    assert_eq!(rig.count(), 1);
    assert_eq!(rig.fx.scalar("SELECT COUNT(*) FROM feed_filters"), 1);
    assert_eq!(rig.fx.scalar("SELECT COUNT(*) FROM feed_items"), 1);
    assert_eq!(rig.fx.text("SELECT target_id FROM feed_items"), uid(2));
    run(delete(ctx, &uid(1))).unwrap();
    run(delete(ctx, "never-existed")).unwrap();
    assert_eq!(rig.count(), 1);
    assert_eq!(rig.calls(), 2);
}

#[test]
fn the_database_refuses_what_the_commands_would_never_write() {
    let rig = Rig::new(true);
    let insert = |values: &str| {
        format!(
            "INSERT INTO net_targets (id, kind, scope, url, host, port, label, consented_at, created_at, updated_at)
             VALUES ('{}', {values})",
            uid(1)
        )
    };
    // A local feed, a TCP probe with a URL, an HTTP probe with a port, a bad instant.
    for values in [
        format!("'feed', 'lan', 'https://10.0.0.1/', '10.0.0.1', NULL, 'L', '{T0}', '{T0}', '{T0}'"),
        format!("'tcp_probe', 'public', 'https://a.example/', 'a.example', 80, 'L', '{T0}', '{T0}', '{T0}'"),
        format!("'http_probe', 'public', 'https://a.example/', 'a.example', 80, 'L', '{T0}', '{T0}', '{T0}'"),
        format!("'feed', 'public', 'https://a.example/', 'a.example', NULL, 'L', '2026-01-01', '{T0}', '{T0}'"),
    ] {
        assert!(rig.fx.exec_fails(&insert(&values)), "{values}");
    }
    assert_eq!(rig.count(), 0);
}
