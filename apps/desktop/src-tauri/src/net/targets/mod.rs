//! Outbound allowlist (spec http-client §5, §11, §12, lot OH2): the targets Marius consented to.
//! The front only ever sees identifiers; everything that is contacted is validated here and
//! consented in a native dialog opened from Rust.

pub mod commands;
pub mod consent;
pub mod store;

#[cfg(test)]
mod tests;

use super::address::{classify, AddressClass};
use super::command_error::NetCommandError;
use super::url_policy::{
    check_minecraft_target, check_public_url, check_tcp_target, host_key, parse_target_url,
    probe_url_scope, tcp_host_key, TargetScope, TcpHost, UrlPolicyError,
};
use crate::data::validate;
use serde::{Deserialize, Serialize};

/// At most this many targets in total (§5.4).
pub const MAX_TARGETS: i64 = 50;
pub const LABEL_MAX_UTF16: usize = 100;
const HOST_MAX_LEN: usize = 253;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TargetKind {
    Feed,
    HttpProbe,
    TcpProbe,
    MinecraftProbe,
}

impl TargetKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            TargetKind::Feed => "feed",
            TargetKind::HttpProbe => "http_probe",
            TargetKind::TcpProbe => "tcp_probe",
            TargetKind::MinecraftProbe => "minecraft_probe",
        }
    }

    pub fn from_db(value: &str) -> Option<Self> {
        match value {
            "feed" => Some(TargetKind::Feed),
            "http_probe" => Some(TargetKind::HttpProbe),
            "tcp_probe" => Some(TargetKind::TcpProbe),
            "minecraft_probe" => Some(TargetKind::MinecraftProbe),
            _ => None,
        }
    }

    /// A feed stays a feed; the probes can become one another (§5.8).
    pub const fn is_probe(self) -> bool {
        !matches!(self, TargetKind::Feed)
    }

    /// Targets described by a host and a port (no URL).
    pub const fn is_host_port(self) -> bool {
        matches!(self, TargetKind::TcpProbe | TargetKind::MinecraftProbe)
    }
}

pub fn scope_from_db(value: &str) -> Option<TargetScope> {
    match value {
        "public" => Some(TargetScope::Public),
        "lan" => Some(TargetScope::Lan),
        _ => None,
    }
}

/// Input of `net_target_request` and `net_target_update` (§11.2). Unknown keys are refused
/// (`scope` comes from Rust only). `minecraft_probe` is parsed but refused until lot OH5.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum NetTargetInput {
    Feed {
        url: String,
        #[serde(default)]
        label: Option<String>,
    },
    HttpProbe {
        url: String,
        #[serde(default)]
        label: Option<String>,
    },
    TcpProbe {
        host: String,
        port: u16,
        #[serde(default)]
        label: Option<String>,
    },
    #[allow(dead_code)] // parsed so that it is refused with `invalid_input` until lot OH5
    MinecraftProbe {
        host: String,
        port: u16,
        #[serde(default)]
        label: Option<String>,
    },
}

/// A stored, revalidated target (§11.3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetTarget {
    pub id: String,
    pub kind: TargetKind,
    pub scope: TargetScope,
    pub label: String,
    pub url: Option<String>,
    pub host: String,
    pub port: Option<u16>,
    pub consented_at: String,
    pub created_at: String,
    pub updated_at: String,
}

/// A validated input, ready for the consent dialog and the database.
#[derive(Debug, Clone)]
pub struct PendingTarget {
    pub kind: TargetKind,
    pub scope: TargetScope,
    /// Normalised URL (fragment removed) for `feed` and `http_probe`.
    pub url: Option<reqwest::Url>,
    /// ASCII host (punycode) or literal IP (IPv6 without brackets).
    pub host: String,
    /// Only for `tcp_probe` and `minecraft_probe`.
    pub port: Option<u16>,
    /// Trimmed and checked; `None` = default label.
    pub label: Option<String>,
}

impl PendingTarget {
    pub fn url_text(&self) -> Option<&str> {
        self.url.as_ref().map(reqwest::Url::as_str)
    }

    /// Same contacted thing (kind, URL, host, port): the label is not part of the identity.
    pub fn same_identity_as(&self, target: &NetTarget) -> bool {
        self.kind == target.kind
            && self.url_text() == target.url.as_deref()
            && self.host == target.host
            && self.port == target.port
    }

    /// Label stored when none was given: the displayed host (`IP:port` on the local network).
    pub fn effective_label(&self) -> String {
        if let Some(label) = &self.label {
            return label.clone();
        }
        let text = if self.scope == TargetScope::Lan {
            let port = self
                .port
                .or_else(|| self.url.as_ref().and_then(|u| u.port_or_known_default()))
                .unwrap_or(0);
            if self.host.contains(':') {
                format!("[{}]:{port}", self.host)
            } else {
                format!("{}:{port}", self.host)
            }
        } else {
            self.host.clone()
        };
        text.chars().take(LABEL_MAX_UTF16).collect()
    }
}

/// Same characters as `clean_text` removes (§9.4): control, bidirectional formatting, zero-width.
fn is_forbidden_label_char(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '\u{200B}'..='\u{200F}'
            | '\u{2028}' | '\u{2029}' | '\u{FEFF}' | '\u{061C}' | '\u{180E}'
            | '\u{2060}'..='\u{2064}')
}

/// 1 to 100 UTF-16 units after `hb_trim`, no control or bidirectional character.
pub fn validate_label(raw: &str) -> Result<String, NetCommandError> {
    let label = validate::trimmed_text(raw, LABEL_MAX_UTF16, "label")?;
    if label.chars().any(is_forbidden_label_char) {
        return Err(NetCommandError::invalid("label"));
    }
    Ok(label.to_owned())
}

fn bare_host(url: &reqwest::Url) -> String {
    host_key(url).trim_matches(['[', ']']).to_owned()
}

/// A feed is public only. A literal local address gets its own reason (L2): the user typed the
/// address of a device, which a feed cannot be.
fn check_feed_url(url: &reqwest::Url) -> Result<(), NetCommandError> {
    match check_public_url(url) {
        Err(UrlPolicyError::ForbiddenAddress) if is_literal_lan(url) => {
            Err(UrlPolicyError::LanNotAllowed.into())
        }
        other => other.map_err(Into::into),
    }
}

fn is_literal_lan(url: &reqwest::Url) -> bool {
    bare_host(url)
        .parse::<std::net::IpAddr>()
        .is_ok_and(|ip| classify(ip) == AddressClass::Lan)
}

fn url_target(
    kind: TargetKind,
    raw: &str,
    label: &Option<String>,
) -> Result<PendingTarget, NetCommandError> {
    let url = parse_target_url(raw)?;
    let scope = if kind == TargetKind::Feed {
        check_feed_url(&url)?;
        TargetScope::Public
    } else {
        probe_url_scope(&url)?
    };
    Ok(PendingTarget {
        kind,
        scope,
        host: bare_host(&url),
        url: Some(url),
        port: None,
        label: label.as_deref().map(validate_label).transpose()?,
    })
}

fn host_port_target(
    kind: TargetKind,
    host: &str,
    port: u16,
    label: &Option<String>,
) -> Result<PendingTarget, NetCommandError> {
    if host.trim().is_empty() || host.len() > HOST_MAX_LEN + 2 {
        return Err(NetCommandError::invalid("host"));
    }
    if port == 0 {
        return Err(NetCommandError::invalid("port"));
    }
    let (parsed, scope): (TcpHost, TargetScope) = if kind == TargetKind::MinecraftProbe {
        check_minecraft_target(host, port)?
    } else {
        check_tcp_target(host, port)?
    };
    Ok(PendingTarget {
        kind,
        scope,
        url: None,
        host: tcp_host_key(&parsed),
        port: Some(port),
        label: label.as_deref().map(validate_label).transpose()?,
    })
}

/// Validation and scope deduction (§5.3 step 1). No network, no disk.
pub fn validate_input(input: &NetTargetInput) -> Result<PendingTarget, NetCommandError> {
    match input {
        NetTargetInput::Feed { url, label } => url_target(TargetKind::Feed, url, label),
        NetTargetInput::HttpProbe { url, label } => url_target(TargetKind::HttpProbe, url, label),
        NetTargetInput::TcpProbe { host, port, label } => {
            host_port_target(TargetKind::TcpProbe, host, *port, label)
        }
        // Refused until lot OH5 (§11.2).
        NetTargetInput::MinecraftProbe { .. } => Err(NetCommandError::invalid("input")),
    }
}

/// Defence in depth on read (§12): a row that does not pass the current policy, or whose scope,
/// host and URL disagree, is not a target. Returns the validated row.
pub struct StoredRow {
    pub id: String,
    pub kind: String,
    pub scope: String,
    pub url: Option<String>,
    pub host: String,
    pub port: Option<i64>,
    pub label: String,
    pub consented_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

pub fn revalidate(row: StoredRow) -> Option<NetTarget> {
    // Shape of the identifier, of the label and of the instants (M2).
    validate::new_id(&row.id).ok()?;
    if validate_label(&row.label).ok()? != row.label {
        return None;
    }
    let consented = row.consented_at.as_deref()?;
    for instant in [consented, &row.created_at, &row.updated_at] {
        crate::time::formats::parse_instant(instant).ok()?;
    }
    let kind = TargetKind::from_db(&row.kind)?;
    let scope = scope_from_db(&row.scope)?;
    let consented_at = row.consented_at?;
    let port = match row.port {
        Some(p) => Some(u16::try_from(p).ok().filter(|p| *p != 0)?),
        None => None,
    };
    let checked = if kind.is_host_port() {
        if row.url.is_some() {
            return None;
        }
        let (host, scope) = if kind == TargetKind::MinecraftProbe {
            check_minecraft_target(&row.host, port?)
        } else {
            check_tcp_target(&row.host, port?)
        }
        .ok()?;
        (tcp_host_key(&host), scope)
    } else {
        if port.is_some() {
            return None;
        }
        let url = parse_target_url(row.url.as_deref()?).ok()?;
        if url.as_str() != row.url.as_deref()? {
            return None;
        }
        let scope = if kind == TargetKind::Feed {
            check_public_url(&url).ok()?;
            TargetScope::Public
        } else {
            probe_url_scope(&url).ok()?
        };
        (bare_host(&url), scope)
    };
    if checked.0 != row.host || checked.1 != scope {
        return None;
    }
    Some(NetTarget {
        id: row.id,
        kind,
        scope,
        label: row.label,
        url: row.url,
        host: row.host,
        port,
        consented_at,
        created_at: row.created_at,
        updated_at: row.updated_at,
    })
}
