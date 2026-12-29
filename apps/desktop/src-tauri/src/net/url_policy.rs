//! Pure URL and host policy (spec http-client §6.2). No network, no clock.

use super::address::{classify, AddressClass};
use std::net::IpAddr;

pub const URL_MAX_LEN: usize = 2048;
const HOST_MAX_LEN: usize = 253;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TargetScope {
    Public,
    Lan,
}

impl TargetScope {
    pub const fn as_str(self) -> &'static str {
        match self {
            TargetScope::Public => "public",
            TargetScope::Lan => "lan",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UrlPolicyError {
    Invalid,
    Scheme,
    Credentials,
    TooLong,
    Port,
    LocalName,
    SingleLabel,
    ForbiddenAddress,
    LanNotAllowed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TcpHost {
    Ip(IpAddr),
    Name(String),
}

/// WHATWG "bad ports" (Fetch standard) plus raw-printing ports 9100 to 9102.
const BAD_PORTS: &[u16] = &[
    1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102,
    103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465,
    512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993,
    995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668,
    6669, 6679, 6697, 9100, 9101, 9102, 10080,
];

pub fn is_bad_port(port: u16) -> bool {
    BAD_PORTS.contains(&port)
}

/// Host of a URL or target, already normalized by the `url` crate (ASCII, lowercase).
enum HostKind {
    Ip(IpAddr),
    Domain(String),
}

fn kind_of(host: &str) -> HostKind {
    let bare = host
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(host);
    match bare.parse::<IpAddr>() {
        Ok(ip) => HostKind::Ip(ip),
        Err(_) => HostKind::Domain(host.to_ascii_lowercase()),
    }
}

fn url_host(url: &reqwest::Url) -> Option<HostKind> {
    url.host_str().map(kind_of)
}

/// Rules of a domain name (point 5 of §6.2). Returns the name without its trailing dot.
fn check_domain(name: &str) -> Result<String, UrlPolicyError> {
    // Several trailing dots must not hide a local name; the `url` crate keeps them.
    let trimmed = name.trim_end_matches('.');
    if trimmed == "localhost" || trimmed.ends_with(".localhost") {
        return Err(UrlPolicyError::LocalName);
    }
    let name = name.strip_suffix('.').unwrap_or(name);
    if name.is_empty() || name.len() > HOST_MAX_LEN || name.split('.').any(str::is_empty) {
        return Err(UrlPolicyError::Invalid);
    }
    if !name.contains('.') {
        return Err(UrlPolicyError::SingleLabel);
    }
    Ok(name.to_owned())
}

/// URL normalized by the `url` crate (WHATWG), trimmed, fragment removed.
pub fn parse_target_url(raw: &str) -> Result<reqwest::Url, UrlPolicyError> {
    let raw = raw.trim();
    if raw.chars().count() > URL_MAX_LEN {
        return Err(UrlPolicyError::TooLong);
    }
    let mut url = reqwest::Url::parse(raw).map_err(|_| UrlPolicyError::Invalid)?;
    url.set_fragment(None);
    Ok(url)
}

fn check_common(url: &reqwest::Url, schemes: &[&str]) -> Result<(), UrlPolicyError> {
    if url.as_str().chars().count() > URL_MAX_LEN {
        return Err(UrlPolicyError::TooLong);
    }
    if !schemes.contains(&url.scheme()) {
        return Err(UrlPolicyError::Scheme);
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(UrlPolicyError::Credentials);
    }
    Ok(())
}

/// Public target (feed, public HTTP probe, every redirect hop).
pub fn check_public_url(url: &reqwest::Url) -> Result<(), UrlPolicyError> {
    check_common(url, &["https"])?;
    check_public_host(url)
}

/// Link shown to the user and opened by a click (feed articles): `http` or `https`, with the same
/// address, name, port, credentials and length rules as `check_public_url`.
pub fn check_link_url(url: &reqwest::Url) -> Result<(), UrlPolicyError> {
    check_common(url, &["http", "https"])?;
    check_public_host(url)
}

fn check_public_host(url: &reqwest::Url) -> Result<(), UrlPolicyError> {
    if url
        .port()
        .is_some_and(|port| port == 0 || is_bad_port(port))
    {
        return Err(UrlPolicyError::Port);
    }
    match url_host(url) {
        Some(HostKind::Ip(ip)) => {
            if classify(ip) == AddressClass::Public {
                Ok(())
            } else {
                Err(UrlPolicyError::ForbiddenAddress)
            }
        }
        Some(HostKind::Domain(name)) => check_domain(&name).map(|_| ()),
        None => Err(UrlPolicyError::Invalid),
    }
}

/// LAN HTTP probe: literal IP of class Lan, http or https.
pub fn check_lan_url(url: &reqwest::Url) -> Result<(), UrlPolicyError> {
    check_common(url, &["http", "https"])?;
    match url_host(url) {
        Some(HostKind::Ip(ip)) => {
            if classify(ip) != AddressClass::Lan {
                return Err(UrlPolicyError::ForbiddenAddress);
            }
        }
        Some(HostKind::Domain(_)) => return Err(UrlPolicyError::LanNotAllowed),
        None => return Err(UrlPolicyError::Invalid),
    }
    if url
        .port()
        .is_some_and(|port| port == 0 || is_bad_port(port))
    {
        return Err(UrlPolicyError::Port);
    }
    Ok(())
}

/// Scope of a probe URL: Lan for a literal Lan address that passes `check_lan_url`,
/// otherwise Public when `check_public_url` passes.
pub fn probe_url_scope(url: &reqwest::Url) -> Result<TargetScope, UrlPolicyError> {
    if let Some(HostKind::Ip(ip)) = url_host(url) {
        if classify(ip) == AddressClass::Lan {
            return check_lan_url(url).map(|_| TargetScope::Lan);
        }
    }
    check_public_url(url).map(|_| TargetScope::Public)
}

/// Normalizes a host given as text (name or literal IP, brackets allowed for IPv6).
/// Exotic IPv4 spellings (`2130706433`, `0x7f.1`) are normalized by the `url` crate so that they
/// are classified as the address they really are.
fn parse_tcp_host(host: &str) -> Result<HostKind, UrlPolicyError> {
    let host = host.trim();
    if host.is_empty() || host.len() > HOST_MAX_LEN + 2 {
        return Err(UrlPolicyError::Invalid);
    }
    if let HostKind::Ip(ip) = kind_of(host) {
        return Ok(HostKind::Ip(ip));
    }
    if !host
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
    {
        return Err(UrlPolicyError::Invalid);
    }
    let url =
        reqwest::Url::parse(&format!("https://{host}/")).map_err(|_| UrlPolicyError::Invalid)?;
    url_host(&url).ok_or(UrlPolicyError::Invalid)
}

/// TCP probe: host (ASCII name or literal IP) + port 1..=65535.
pub fn check_tcp_target(host: &str, port: u16) -> Result<(TcpHost, TargetScope), UrlPolicyError> {
    if port == 0 {
        return Err(UrlPolicyError::Port);
    }
    match parse_tcp_host(host)? {
        HostKind::Ip(ip) => match classify(ip) {
            AddressClass::Lan => Ok((TcpHost::Ip(ip), TargetScope::Lan)),
            AddressClass::Public => Ok((TcpHost::Ip(ip), TargetScope::Public)),
            AddressClass::Forbidden => Err(UrlPolicyError::ForbiddenAddress),
        },
        HostKind::Domain(name) => {
            let name = check_domain(&name)?;
            Ok((TcpHost::Name(name), TargetScope::Public))
        }
    }
}

/// Minecraft probe (it sends bytes): `check_tcp_target`, then no bad port.
pub fn check_minecraft_target(
    host: &str,
    port: u16,
) -> Result<(TcpHost, TargetScope), UrlPolicyError> {
    let checked = check_tcp_target(host, port)?;
    if is_bad_port(port) {
        return Err(UrlPolicyError::Port);
    }
    Ok(checked)
}

fn normalize_key(host: &str) -> String {
    host.to_ascii_lowercase().trim_end_matches('.').to_owned()
}

/// Key of the per-host regulator (§8.5): lowercase ASCII host without trailing dot.
pub fn host_key(url: &reqwest::Url) -> String {
    normalize_key(url.host_str().unwrap_or("").trim_matches(['[', ']']))
}

/// Same key for a host + port target.
pub fn tcp_host_key(host: &TcpHost) -> String {
    match host {
        TcpHost::Ip(ip) => ip.to_string(),
        TcpHost::Name(name) => normalize_key(name),
    }
}

#[cfg(test)]
mod tests {
    use super::UrlPolicyError::*;
    use super::*;

    fn url(raw: &str) -> reqwest::Url {
        reqwest::Url::parse(raw).unwrap_or_else(|_| panic!("bad vector {raw}"))
    }

    fn public(raw: &str) -> Result<(), UrlPolicyError> {
        check_public_url(&url(raw))
    }

    fn lan(raw: &str) -> Result<(), UrlPolicyError> {
        check_lan_url(&url(raw))
    }

    #[test]
    fn public_urls_are_accepted() {
        for raw in [
            "https://example.com/feed.xml?x=1#frag",
            "https://example.com:8443/",
            "https://exämple.com/",
            "https://hypixel.net/forums/skyblock-patch-notes.158/index.rss",
            "https://hypixel.net/skyblock-alpha/index.rss",
            "https://8.8.8.8/",
            "https://[2606:4700::1111]/",
        ] {
            assert_eq!(public(raw), Ok(()), "{raw}");
        }
    }

    #[test]
    fn parse_target_url_removes_the_fragment_and_punycodes() {
        let parsed = parse_target_url("  https://example.com/feed.xml?x=1#frag ").unwrap();
        assert_eq!(parsed.as_str(), "https://example.com/feed.xml?x=1");
        let idn = parse_target_url("https://exämple.com/").unwrap();
        assert_eq!(idn.host_str(), Some("xn--exmple-cua.com"));
        assert_eq!(parse_target_url("pas une url"), Err(Invalid));
        assert_eq!(parse_target_url(""), Err(Invalid));
        let long = format!("https://example.com/{}", "a".repeat(URL_MAX_LEN));
        assert_eq!(parse_target_url(&long), Err(TooLong));
    }

    #[test]
    fn public_urls_are_refused_with_the_right_reason() {
        let vectors = [
            ("http://example.com/", Scheme),
            ("ftp://example.com/", Scheme),
            ("https://u:p@example.com/", Credentials),
            ("https://u@example.com/", Credentials),
            ("https://example.com:25/", Port),
            ("https://example.com:9100/", Port),
            ("https://example.com:9102/", Port),
            ("https://localhost/", LocalName),
            ("https://LOCALHOST./", LocalName),
            ("https://a.localhost/", LocalName),
            ("https://a.localhost./", LocalName),
            ("https://localhost../", LocalName),
            ("https://a.localhost../", LocalName),
            ("https://nas../", Invalid),
            ("https://.nas/", Invalid),
            ("https://example..com/", Invalid),
            ("https://example.com:0/", Port),
            ("https://nas/", SingleLabel),
            ("https://127.0.0.1/", ForbiddenAddress),
            ("https://2130706433/", ForbiddenAddress),
            ("https://0x7f.1/", ForbiddenAddress),
            ("https://127.1/", ForbiddenAddress),
            ("https://0177.0.0.1/", ForbiddenAddress),
            ("https://[::1]/", ForbiddenAddress),
            ("https://[::ffff:7f00:1]/", ForbiddenAddress),
            ("https://[::ffff:127.0.0.1]/", ForbiddenAddress),
            ("https://0.0.0.0/", ForbiddenAddress),
            ("https://169.254.169.254/", ForbiddenAddress),
            ("https://192.168.1.1/", ForbiddenAddress),
            ("https://[fd00::1]/", ForbiddenAddress),
            ("https://[fe80::1]/", ForbiddenAddress),
        ];
        for (raw, expected) in vectors {
            assert_eq!(public(raw), Err(expected), "{raw}");
        }
    }

    #[test]
    fn public_url_length_limit() {
        let ok = format!("https://example.com/{}", "a".repeat(URL_MAX_LEN - 20));
        assert_eq!(ok.len(), URL_MAX_LEN);
        assert_eq!(public(&ok), Ok(()));
        let too_long = format!("{ok}a");
        assert_eq!(too_long.len(), URL_MAX_LEN + 1);
        assert_eq!(public(&too_long), Err(TooLong));
    }

    #[test]
    fn default_and_explicit_443_port_are_accepted() {
        assert_eq!(public("https://example.com:443/"), Ok(()));
        assert_eq!(public("https://example.com:8443/"), Ok(()));
    }

    #[test]
    fn lan_urls() {
        for raw in [
            "http://192.168.0.253/",
            "http://192.168.1.10:5000/",
            "https://[fd00::10]:5001/",
            "http://10.0.0.1/",
            "http://100.64.0.1/",
        ] {
            assert_eq!(lan(raw), Ok(()), "{raw}");
        }
        let refused = [
            ("http://192.168.0.253:9100/", Port),
            ("http://8.8.8.8/", ForbiddenAddress),
            ("http://127.0.0.1/", ForbiddenAddress),
            ("http://169.254.1.1/", ForbiddenAddress),
            ("http://nas.local/", LanNotAllowed),
            ("http://192.168.0.253.nip.io/", LanNotAllowed),
            ("ftp://192.168.0.253/", Scheme),
            ("http://u:p@192.168.0.253/", Credentials),
        ];
        for (raw, expected) in refused {
            assert_eq!(lan(raw), Err(expected), "{raw}");
        }
    }

    #[test]
    fn probe_scope() {
        assert_eq!(
            probe_url_scope(&url("http://192.168.0.253/")),
            Ok(TargetScope::Lan)
        );
        assert_eq!(
            probe_url_scope(&url("https://example.com/")),
            Ok(TargetScope::Public)
        );
        assert_eq!(probe_url_scope(&url("http://example.com/")), Err(Scheme));
        assert_eq!(
            probe_url_scope(&url("http://192.168.0.253:9100/")),
            Err(Port)
        );
        assert_eq!(
            probe_url_scope(&url("https://127.0.0.1/")),
            Err(ForbiddenAddress)
        );
    }

    #[test]
    fn tcp_targets() {
        assert_eq!(
            check_tcp_target("192.168.1.10", 22).map(|(_, s)| s),
            Ok(TargetScope::Lan)
        );
        // Nothing is sent on a TCP probe: 9100 stays allowed.
        assert_eq!(
            check_tcp_target("192.168.0.253", 9100).map(|(_, s)| s),
            Ok(TargetScope::Lan)
        );
        assert_eq!(
            check_tcp_target("example.com", 25565),
            Ok((TcpHost::Name("example.com".into()), TargetScope::Public))
        );
        assert_eq!(
            check_tcp_target("8.8.8.8", 53).map(|(_, s)| s),
            Ok(TargetScope::Public)
        );
        assert_eq!(
            check_tcp_target("[fd00::10]", 22).map(|(_, s)| s),
            Ok(TargetScope::Lan)
        );
        assert_eq!(check_tcp_target("127.0.0.1", 80), Err(ForbiddenAddress));
        assert_eq!(check_tcp_target("localhost", 80), Err(LocalName));
        assert_eq!(check_tcp_target("example.com", 0), Err(Port));
        assert_eq!(check_tcp_target("nas", 80), Err(SingleLabel));
        assert_eq!(check_tcp_target("nas..", 80), Err(Invalid));
        assert_eq!(check_tcp_target("localhost..", 80), Err(LocalName));
        assert_eq!(check_tcp_target(".nas", 80), Err(Invalid));
        assert_eq!(check_tcp_target("2130706433", 80), Err(ForbiddenAddress));
        assert_eq!(check_tcp_target("0x7f.1", 80), Err(ForbiddenAddress));
        assert_eq!(check_tcp_target("example.com:80", 80), Err(Invalid));
        assert_eq!(check_tcp_target("exa mple.com", 80), Err(Invalid));
        assert_eq!(check_tcp_target("", 80), Err(Invalid));
    }

    #[test]
    fn minecraft_targets() {
        assert_eq!(
            check_minecraft_target("mc.hypixel.net", 25565).map(|(_, s)| s),
            Ok(TargetScope::Public)
        );
        assert_eq!(
            check_minecraft_target("192.168.0.253", 25565).map(|(_, s)| s),
            Ok(TargetScope::Lan)
        );
        assert_eq!(check_minecraft_target("192.168.0.253", 9100), Err(Port));
        assert_eq!(
            check_minecraft_target("127.0.0.1", 25565),
            Err(ForbiddenAddress)
        );
    }

    #[test]
    fn bad_ports() {
        for port in [1, 22, 25, 6697, 10080, 9100, 9101, 9102] {
            assert!(is_bad_port(port), "{port}");
        }
        for port in [80, 443, 8080, 8443, 25565, 9099, 9103, 65535] {
            assert!(!is_bad_port(port), "{port}");
        }
    }

    #[test]
    fn host_keys() {
        assert_eq!(host_key(&url("https://HyPixel.NET./x")), "hypixel.net");
        assert_eq!(
            tcp_host_key(&TcpHost::Name("MC.Hypixel.net.".into())),
            "mc.hypixel.net"
        );
        assert_eq!(
            tcp_host_key(&TcpHost::Ip("192.168.0.253".parse().unwrap())),
            "192.168.0.253"
        );
        // Brackets of an IPv6 literal go: HTTP and TCP probes of one address share a key.
        assert_eq!(
            host_key(&url("https://[2606:4700::1111]:8443/")),
            "2606:4700::1111"
        );
        assert_eq!(
            host_key(&url("https://[2606:4700::1111]/")),
            tcp_host_key(&TcpHost::Ip("2606:4700::1111".parse().unwrap()))
        );
    }

    fn link(raw: &str) -> Result<(), UrlPolicyError> {
        check_link_url(&url(raw))
    }

    #[test]
    fn link_urls_accept_http_and_https_on_public_hosts() {
        assert_eq!(link("https://example.com/a"), Ok(()));
        assert_eq!(link("http://example.com/a"), Ok(()));
        assert_eq!(link("http://93.184.216.34:8080/"), Ok(()));
    }

    #[test]
    fn link_urls_keep_the_host_name_port_and_credential_rules() {
        assert_eq!(link("ftp://example.com/"), Err(Scheme));
        assert_eq!(link("http://user:pw@example.com/"), Err(Credentials));
        assert_eq!(link("http://192.168.1.1/"), Err(ForbiddenAddress));
        assert_eq!(link("https://[::1]/"), Err(ForbiddenAddress));
        assert_eq!(link("http://localhost/"), Err(LocalName));
        assert_eq!(link("http://router/"), Err(SingleLabel));
        assert_eq!(link("http://example.com:9100/"), Err(Port));
        // No suffix refusal beyond the spec (.local stays a name).
        assert_eq!(link("http://nas.local/"), Ok(()));
    }

    #[test]
    fn link_url_length_limit_applies_to_http_too() {
        let long = format!("http://example.com/{}", "a".repeat(2100));
        assert_eq!(link(&long), Err(TooLong));
    }
}
