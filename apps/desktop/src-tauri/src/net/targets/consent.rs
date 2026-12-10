//! Native consent (spec http-client §5.3 to §5.5, lot OH2). The dialog is opened from Rust only,
//! in `spawn_blocking`, with a text built by pure functions: a script in the WebView can neither
//! click it nor change what it says. `tauri_plugin_dialog` appears only under `cfg(not(test))`
//! (a test binary that links the native dialog code dies, S11 of backup-restore); tests use a
//! stub `ConsentPrompt`.

use super::super::command_error::NetCommandError;
use super::super::resolver::{resolve_public, ResolveError};
use super::super::url_policy::TargetScope;
use super::{NetTarget, PendingTarget, TargetKind};
use crate::time::clock::Clock;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Mutex as AsyncMutex;

pub const DIALOG_TITLE: &str = "Homebase : accès réseau";
#[cfg_attr(test, allow(dead_code))]
pub const BUTTON_ALLOW: &str = "Autoriser";
#[cfg_attr(test, allow(dead_code))]
pub const BUTTON_CANCEL: &str = "Annuler";
/// After a refusal, any new request (add or modify) waits this long (§5.4).
pub const DECLINE_COOLDOWN_MS: i64 = 10_000;
/// `retryAfterMs` announced when a dialog is already open (the spec leaves the value free).
pub const DIALOG_OPEN_RETRY_MS: u64 = 1_000;
/// Longest wait for the information-only resolution that follows a click (`dns` beyond).
pub const RESOLVE_TIMEOUT: Duration = Duration::from_secs(5);

/// Blocking: called inside `spawn_blocking`. `true` = « Autoriser ».
pub trait ConsentPrompt: Send + Sync {
    fn ask(&self, title: &str, body: &str) -> bool;
}

/// State of the main window. A dialog never pops up from the tray, nor over a minimised window
/// (§5.3 step 4, M6).
pub trait WindowState: Send + Sync {
    fn is_visible(&self) -> bool;
    fn is_minimized(&self) -> bool;

    fn can_host_dialog(&self) -> bool {
        self.is_visible() && !self.is_minimized()
    }
}

type ResolveFuture<'a> = Pin<Box<dyn Future<Output = Result<(), ResolveError>> + Send + 'a>>;

/// Information-only resolution of a public name at add time (§5.3 step 3). Injected so that the
/// tests never reach the network.
pub trait NameResolver: Send + Sync {
    fn check<'a>(&'a self, host: &'a str, port: u16) -> ResolveFuture<'a>;
}

/// Production resolver: the guarded one (`resolve_public`).
pub struct SystemResolver;

impl NameResolver for SystemResolver {
    fn check<'a>(&'a self, host: &'a str, port: u16) -> ResolveFuture<'a> {
        Box::pin(async move { resolve_public(host, port).await.map(|_| ()) })
    }
}

/// One dialog at a time, and a pause after a refusal (§5.4). Managed state.
#[derive(Default)]
pub struct ConsentGate {
    open: AsyncMutex<()>,
    declined_at_ms: std::sync::Mutex<Option<i64>>,
}

impl ConsentGate {
    /// Remaining pause after a refusal. If the clock went back (`now < declined`), the pause
    /// restarts from `now` (M5).
    fn cooldown_left(&self, clock: &dyn Clock) -> Option<u64> {
        let now = clock.now().as_millisecond();
        let mut slot = self.declined_at_ms.lock().ok()?;
        let declined = (*slot)?;
        if now < declined {
            *slot = Some(now);
            return Some(DECLINE_COOLDOWN_MS as u64);
        }
        let elapsed = now - declined;
        (elapsed < DECLINE_COOLDOWN_MS).then(|| (DECLINE_COOLDOWN_MS - elapsed) as u64)
    }

    fn record_decline(&self, clock: &dyn Clock) {
        if let Ok(mut slot) = self.declined_at_ms.lock() {
            *slot = Some(clock.now().as_millisecond());
        }
    }
}

/// What a consent needs besides the database.
pub struct ConsentEnv<'a> {
    pub gate: &'a ConsentGate,
    pub prompt: Arc<dyn ConsentPrompt>,
    pub window: &'a dyn WindowState,
    pub resolver: &'a dyn NameResolver,
    pub clock: &'a dyn Clock,
    /// Live state of the restoration: read again once the user has answered (M1).
    pub writable: &'a (dyn Fn() -> bool + Sync),
    pub resolve_timeout: Duration,
}

/// §5.3 steps 4 to 5 then the information-only resolution, shared by the addition and the
/// modification of an address. No DNS request is made before a click on « Autoriser »: lock,
/// pause after a refusal and visible window are checked first, and the dialog text does not
/// depend on the resolution.
pub async fn obtain_consent(
    env: &ConsentEnv<'_>,
    pending: &PendingTarget,
    title: String,
    body: String,
) -> Result<(), NetCommandError> {
    {
        let _open = env
            .gate
            .open
            .try_lock()
            .map_err(|_| NetCommandError::DialogBusy {
                retry_after_ms: DIALOG_OPEN_RETRY_MS,
            })?;
        if let Some(left) = env.gate.cooldown_left(env.clock) {
            return Err(NetCommandError::DialogBusy {
                retry_after_ms: left,
            });
        }
        if !env.window.can_host_dialog() {
            return Err(NetCommandError::WindowHidden);
        }
        let prompt = env.prompt.clone();
        let allowed = tauri::async_runtime::spawn_blocking(move || prompt.ask(&title, &body))
            .await
            .unwrap_or(false);
        if !allowed {
            env.gate.record_decline(env.clock);
            return Err(NetCommandError::Declined);
        }
    }
    if !(env.writable)() {
        return Err(NetCommandError::Unavailable);
    }
    inform_by_resolution(env, pending).await
}

/// A public target designated by a name must resolve to public addresses only; a local target
/// is a literal IP, there is nothing to resolve. (The check that counts is the one of every
/// connection.) Bounded in time.
async fn inform_by_resolution(
    env: &ConsentEnv<'_>,
    pending: &PendingTarget,
) -> Result<(), NetCommandError> {
    if pending.scope == TargetScope::Lan || pending.host.parse::<std::net::IpAddr>().is_ok() {
        return Ok(());
    }
    let port = pending
        .port
        .or_else(|| pending.url.as_ref().and_then(|u| u.port_or_known_default()))
        .unwrap_or(443);
    match tokio::time::timeout(env.resolve_timeout, env.resolver.check(&pending.host, port)).await {
        Ok(result) => Ok(result?),
        Err(_) => Err(NetCommandError::Dns),
    }
}

/// Which button was pressed -> consent? Only the explicit label « Autoriser » counts: Escape,
/// the close box, the other button, an error or a panic all mean refusal. `None` = anything
/// that is not a custom-labelled button.
pub fn is_authorized(pressed_label: Option<&str>) -> bool {
    pressed_label == Some(BUTTON_ALLOW)
}

// ---- Pure texts (§5.5) ----

/// Unicode form of an ASCII (punycode) host, `None` when it does not differ or on any error.
fn unicode_host(host: &str) -> Option<String> {
    let (unicode, result) = idna::domain_to_unicode(host);
    (result.is_ok() && unicode != host).then_some(unicode)
}

/// ASCII host first (against homographs), then the Unicode form in parentheses if it differs.
pub fn host_display(host: &str) -> String {
    match unicode_host(host) {
        Some(unicode) => format!("{host} ({unicode})"),
        None => host.to_owned(),
    }
}

fn host_port_text(host: &str, port: u16) -> String {
    if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    }
}

fn protocol_of(pending: &PendingTarget) -> &'static str {
    match &pending.url {
        None => "TCP",
        Some(url) if url.scheme() == "http" => "HTTP (non chiffré)",
        Some(_) => "HTTPS",
    }
}

fn path_and_query(url: &reqwest::Url) -> String {
    match url.query() {
        Some(query) => format!("{}?{query}", url.path()),
        None => url.path().to_owned(),
    }
}

fn consent_body(target: &PendingTarget) -> String {
    let host = host_display(&target.host);
    let url = target.url_text().unwrap_or("");
    let port = target.port.unwrap_or(0);
    if target.scope == TargetScope::Lan && target.kind != TargetKind::MinecraftProbe {
        let url_port = target.url.as_ref().and_then(|u| u.port_or_known_default());
        let mut text = format!(
            "Autoriser Homebase à sonder un appareil de votre réseau local ?\n\nAdresse : {}\nPort : {}\nProtocole : {}",
            target.host,
            target.port.or(url_port).unwrap_or(0),
            protocol_of(target)
        );
        if let Some(u) = &target.url {
            text.push_str(&format!("\nChemin : {}", path_and_query(u)));
        }
        text.push_str(
            "\n\nHomebase vérifie seulement que l'appareil répond ; aucune donnée n'est lue ni envoyée. N'autorisez que vos propres appareils.",
        );
        return text;
    }
    match target.kind {
        TargetKind::Feed => format!(
            "Autoriser Homebase à lire régulièrement ce flux ?\n\nSite : {host}\nAdresse : {url}\n\nHomebase le consultera au plus souvent toutes les 15 minutes (fréquence réglable dans Réglages, Accès réseau). Vous pourrez retirer cet accès dans Réglages."
        ),
        TargetKind::HttpProbe => format!(
            "Autoriser Homebase à vérifier régulièrement que ce service répond ?\n\nSite : {host}\nAdresse : {url}\n\nSeuls le code et le temps de réponse sont relevés."
        ),
        TargetKind::TcpProbe => format!(
            "Autoriser Homebase à vérifier régulièrement que ce service répond ?\n\nHôte : {host}\nPort : {port}\n\nHomebase ouvre seulement une connexion, sans rien envoyer."
        ),
        TargetKind::MinecraftProbe => {
            let server = if target.scope == TargetScope::Lan {
                format!("Adresse (réseau local) : {}", target.host)
            } else {
                format!("Serveur : {host}")
            };
            format!(
                "Autoriser Homebase à interroger régulièrement ce serveur Minecraft ?\n\n{server}\nPort : {port}\n\nHomebase demande seulement l'état public du serveur (description, joueurs connectés, version), comme la liste des serveurs du jeu."
            )
        }
    }
}

/// (title, body) of the dialog of an addition (§5.5).
pub fn consent_text(target: &PendingTarget) -> (String, String) {
    (DIALOG_TITLE.to_owned(), consent_body(target))
}

/// Current identity on one line: the URL, or `host:port` and the protocol.
fn identity_line(current: &NetTarget) -> String {
    match (&current.url, current.port) {
        (Some(url), _) => url.clone(),
        (None, Some(port)) => {
            let protocol = if current.kind == TargetKind::MinecraftProbe {
                "Minecraft"
            } else {
                "TCP"
            };
            format!("{} ({protocol})", host_port_text(&current.host, port))
        }
        (None, None) => current.host.clone(),
    }
}

/// (title, body) of the dialog of a modification of the address (§5.5).
pub fn update_consent_text(current: &NetTarget, next: &PendingTarget) -> (String, String) {
    (
        DIALOG_TITLE.to_owned(),
        format!(
            "Modifier l'accès « {} » ?\n\nAvant : {}\n\nAprès :\n{}",
            current.label,
            identity_line(current),
            consent_body(next)
        ),
    )
}

// ---- Native implementations ----

#[cfg(not(test))]
mod native {
    use super::{is_authorized, ConsentPrompt, WindowState, BUTTON_ALLOW, BUTTON_CANCEL};
    use tauri::{AppHandle, Manager, Runtime};
    use tauri_plugin_dialog::{
        DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
    };

    pub struct NativePrompt<R: Runtime>(pub AppHandle<R>);

    impl<R: Runtime> ConsentPrompt for NativePrompt<R> {
        /// Verified in the cargo sources of the lockfile (tauri-plugin-dialog 2.8.4, rfd 0.17.2):
        /// rfd `win_cid/message_dialog.rs:155`: `nDefaultButton: 0`, so the default button
        /// (Enter) is the FIRST custom button, which `OkCancelCustom(ok, cancel)` makes the
        /// `ok` label (lines 109-114: ID_CUSTOM_OK first). That is « Autoriser » here.
        /// Reversing the labels is not possible safely: Escape and the close box return
        /// IDCANCEL (`:137`, TDF_ALLOW_DIALOG_CANCELLATION; `:181` -> Cancel), which the plugin
        /// (`desktop.rs:237-239`) turns into `Custom(<second label>)`, indistinguishable
        /// from a click on the second button. Open point reported to the coordinator.
        /// Escape / close: `Custom("Annuler")` through that same mapping: refusal.
        /// Only `MessageDialogResult::Custom("Autoriser")` is a consent (`is_authorized`).
        fn ask(&self, title: &str, body: &str) -> bool {
            let builder = self
                .0
                .dialog()
                .message(body)
                .title(title)
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    BUTTON_ALLOW.to_owned(),
                    BUTTON_CANCEL.to_owned(),
                ));
            let Some(window) = self.0.get_webview_window("main") else {
                return false;
            };
            match builder.parent(&window).blocking_show_with_result() {
                MessageDialogResult::Custom(label) => is_authorized(Some(&label)),
                _ => false,
            }
        }
    }

    pub struct MainWindow<R: Runtime>(pub AppHandle<R>);

    impl<R: Runtime> WindowState for MainWindow<R> {
        fn is_visible(&self) -> bool {
            self.0
                .get_webview_window("main")
                .is_some_and(|w| w.is_visible().unwrap_or(false))
        }

        fn is_minimized(&self) -> bool {
            self.0
                .get_webview_window("main")
                .is_none_or(|w| w.is_minimized().unwrap_or(true))
        }
    }
}

#[cfg(not(test))]
pub use native::*;

/// Test stand-ins with the same names: nothing in a test binary reaches the native dialog.
#[cfg(test)]
pub use stub::*;

#[cfg(test)]
mod stub {
    use super::{ConsentPrompt, WindowState};
    use tauri::{AppHandle, Runtime};

    pub struct NativePrompt<R: Runtime>(pub AppHandle<R>);

    impl<R: Runtime> ConsentPrompt for NativePrompt<R> {
        fn ask(&self, _title: &str, _body: &str) -> bool {
            false
        }
    }

    pub struct MainWindow<R: Runtime>(pub AppHandle<R>);

    impl<R: Runtime> WindowState for MainWindow<R> {
        fn is_visible(&self) -> bool {
            false
        }

        fn is_minimized(&self) -> bool {
            true
        }
    }
}
