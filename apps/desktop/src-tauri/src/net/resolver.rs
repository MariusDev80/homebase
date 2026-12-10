//! Guarded DNS resolver (spec http-client §6.3): every resolved address is classified and one
//! non public address refuses the whole resolution. reqwest connects to the very addresses that
//! were checked here (no second resolution, so no rebinding window).

use super::address::{classify, AddressClass};
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use std::net::{IpAddr, SocketAddr};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResolveError {
    /// No address (or the system resolver failed).
    NotFound,
    /// At least one address is not public. `all_lan`: every address is of class `Lan`.
    Forbidden {
        all_lan: bool,
    },
    LocalName,
}

impl std::fmt::Display for ResolveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Kind only: never the name nor the addresses.
        match self {
            ResolveError::NotFound => f.write_str("name not resolved"),
            ResolveError::Forbidden { .. } => f.write_str("resolved address is not public"),
            ResolveError::LocalName => f.write_str("local name refused"),
        }
    }
}

impl std::error::Error for ResolveError {}

/// Pure. Empty -> NotFound; ONE non public address -> Forbidden (no partial filtering).
pub fn check_resolved(addrs: &[SocketAddr]) -> Result<(), ResolveError> {
    if addrs.is_empty() {
        return Err(ResolveError::NotFound);
    }
    let classes: Vec<AddressClass> = addrs.iter().map(|addr| classify(addr.ip())).collect();
    if classes.iter().all(|class| *class == AddressClass::Public) {
        return Ok(());
    }
    Err(ResolveError::Forbidden {
        all_lan: classes.iter().all(|class| *class == AddressClass::Lan),
    })
}

fn is_local_name(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    host == "localhost" || host.ends_with(".localhost")
}

/// Resolves a name (or checks a literal IP, with no DNS request) and returns the verified
/// addresses unchanged. Used by the guarded resolver, public TCP/Minecraft probes and §5.3.
pub async fn resolve_public(host: &str, port: u16) -> Result<Vec<SocketAddr>, ResolveError> {
    let bare = host
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(host);
    if let Ok(ip) = bare.parse::<IpAddr>() {
        let addrs = vec![SocketAddr::new(ip, port)];
        check_resolved(&addrs)?;
        return Ok(addrs);
    }
    if is_local_name(host) {
        return Err(ResolveError::LocalName);
    }
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host, port))
        .await
        .map_err(|_| ResolveError::NotFound)?
        .collect();
    check_resolved(&addrs)?;
    Ok(addrs)
}

/// Public resolution only (public client).
pub struct GuardedResolver;

impl Resolve for GuardedResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_owned();
        Box::pin(async move {
            let addrs = resolve_public(&host, 0).await?;
            Ok(Box::new(addrs.into_iter()) as Addrs)
        })
    }
}

/// LAN client: refuses every name (the target is a literal IP, there is nothing to resolve).
#[allow(dead_code)] // first user: the LAN client of the probes (lot OH4)
pub struct DenyAllResolver;

impl Resolve for DenyAllResolver {
    fn resolve(&self, _name: Name) -> Resolving {
        Box::pin(async { Err(ResolveError::Forbidden { all_lan: false }.into()) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    fn sock(text: &str) -> SocketAddr {
        SocketAddr::new(text.parse().unwrap(), 443)
    }

    fn run<F: std::future::Future>(future: F) -> F::Output {
        tauri::async_runtime::block_on(future)
    }

    #[test]
    fn check_resolved_rules() {
        assert_eq!(check_resolved(&[]), Err(ResolveError::NotFound));
        assert_eq!(
            check_resolved(&[sock("8.8.8.8"), sock("2606:4700::1111")]),
            Ok(())
        );
        assert_eq!(
            check_resolved(&[sock("8.8.8.8"), sock("10.0.0.1")]),
            Err(ResolveError::Forbidden { all_lan: false })
        );
        assert_eq!(
            check_resolved(&[sock("10.0.0.1"), sock("8.8.8.8")]),
            Err(ResolveError::Forbidden { all_lan: false })
        );
        assert_eq!(
            check_resolved(&[sock("::ffff:192.168.1.1")]),
            Err(ResolveError::Forbidden { all_lan: true })
        );
        assert_eq!(
            check_resolved(&[sock("192.168.1.1"), sock("fd00::1")]),
            Err(ResolveError::Forbidden { all_lan: true })
        );
        assert_eq!(
            check_resolved(&[sock("127.0.0.1")]),
            Err(ResolveError::Forbidden { all_lan: false })
        );
        assert_eq!(
            check_resolved(&[sock("192.168.1.1"), sock("127.0.0.1")]),
            Err(ResolveError::Forbidden { all_lan: false })
        );
    }

    #[test]
    fn guarded_resolver_refuses_localhost_names() {
        for name in ["localhost", "LOCALHOST.", "a.localhost"] {
            let result = run(GuardedResolver.resolve(Name::from_str(name).unwrap()));
            let Err(error) = result else {
                panic!("must be refused")
            };
            assert_eq!(
                error.downcast_ref::<ResolveError>(),
                Some(&ResolveError::LocalName),
                "{name}"
            );
        }
    }

    #[test]
    fn resolve_public_checks_literal_ips_without_dns() {
        assert_eq!(
            run(resolve_public("127.0.0.1", 80)),
            Err(ResolveError::Forbidden { all_lan: false })
        );
        assert_eq!(
            run(resolve_public("[::1]", 80)),
            Err(ResolveError::Forbidden { all_lan: false })
        );
        assert_eq!(
            run(resolve_public("192.168.0.253", 80)),
            Err(ResolveError::Forbidden { all_lan: true })
        );
        assert_eq!(
            run(resolve_public("8.8.8.8", 443)),
            Ok(vec!["8.8.8.8:443".parse().unwrap()])
        );
        assert_eq!(
            run(resolve_public("localhost", 80)),
            Err(ResolveError::LocalName)
        );
    }

    #[test]
    fn deny_all_resolver_refuses_every_name() {
        let result = run(DenyAllResolver.resolve(Name::from_str("example.com").unwrap()));
        let Err(error) = result else {
            panic!("must be refused")
        };
        assert!(error.downcast_ref::<ResolveError>().is_some());
    }
}
