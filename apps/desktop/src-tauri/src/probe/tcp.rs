//! TCP probe (spec http-client §7.3): open a connection, measure it, close it. Nothing is written
//! or read. `connect_with_timeout` is the only function of the application that opens a raw TCP
//! connection; it only receives addresses that were already validated.

use super::ProbeFailure;
use crate::net::resolver::{resolve_public, ResolveError};
use crate::net::url_policy::{TargetScope, TcpHost};
use crate::net::{address, PROBE_CONNECT_TIMEOUT};
use std::future::Future;
use std::net::SocketAddr;
use std::time::Duration;
use tokio::time::Instant;

/// At most two addresses are tried (first, then the next one after a failure).
pub const MAX_ADDRESSES_TRIED: usize = 2;

/// Seam over the connection (a fake that never answers in the tests).
pub(crate) trait Connector: Sync {
    type Stream: Send;

    fn connect(
        &self,
        addr: SocketAddr,
    ) -> impl Future<Output = std::io::Result<Self::Stream>> + Send;
}

pub(crate) struct TokioConnector;

impl Connector for TokioConnector {
    type Stream = tokio::net::TcpStream;

    fn connect(
        &self,
        addr: SocketAddr,
    ) -> impl Future<Output = std::io::Result<Self::Stream>> + Send {
        tokio::net::TcpStream::connect(addr)
    }
}

/// Failure kind of an I/O error raised by a connection attempt.
pub(crate) fn failure_of(error: &std::io::Error) -> ProbeFailure {
    use std::io::ErrorKind;
    match error.kind() {
        ErrorKind::ConnectionRefused => ProbeFailure::Refused,
        ErrorKind::TimedOut => ProbeFailure::Timeout,
        ErrorKind::HostUnreachable | ErrorKind::NetworkUnreachable | ErrorKind::NetworkDown => {
            ProbeFailure::Unreachable
        }
        _ => ProbeFailure::Network,
    }
}

pub(crate) async fn connect_via<C: Connector>(
    connector: &C,
    addr: SocketAddr,
    timeout: Duration,
) -> Result<C::Stream, ProbeFailure> {
    match tokio::time::timeout(timeout, connector.connect(addr)).await {
        Ok(Ok(stream)) => Ok(stream),
        Ok(Err(error)) => Err(failure_of(&error)),
        Err(_) => Err(ProbeFailure::Timeout),
    }
}

/// Connection to an already validated address, bounded by `timeout`.
pub async fn connect_with_timeout(
    addr: SocketAddr,
    timeout: Duration,
) -> Result<tokio::net::TcpStream, ProbeFailure> {
    connect_via(&TokioConnector, addr, timeout).await
}

/// The addresses to try, all verified: LAN = the consented IP literal (still of class `Lan`),
/// public = literal checked as public or names resolved by the guarded resolver (§6.3).
pub(super) async fn addresses(
    host: &TcpHost,
    port: u16,
    scope: TargetScope,
) -> Result<Vec<SocketAddr>, ProbeFailure> {
    let resolved = match (scope, host) {
        (TargetScope::Lan, TcpHost::Ip(ip)) => {
            return if address::classify(*ip) == address::AddressClass::Lan {
                Ok(vec![SocketAddr::new(*ip, port)])
            } else {
                Err(ProbeFailure::ForbiddenAddress)
            };
        }
        (TargetScope::Lan, TcpHost::Name(_)) => return Err(ProbeFailure::ForbiddenAddress),
        (TargetScope::Public, TcpHost::Ip(ip)) => resolve_public(&ip.to_string(), port).await,
        (TargetScope::Public, TcpHost::Name(name)) => resolve_public(name, port).await,
    };
    resolved.map_err(|error| match error {
        ResolveError::NotFound => ProbeFailure::Dns,
        ResolveError::Forbidden { .. } | ResolveError::LocalName => ProbeFailure::ForbiddenAddress,
    })
}

/// Tries at most `MAX_ADDRESSES_TRIED` addresses; gives the connection that succeeded and its
/// latency, or the failure of the last attempt.
pub(super) async fn connect_any<F, Fut, S>(
    addrs: &[SocketAddr],
    timeout: Duration,
    connect: F,
) -> Result<(S, u64), ProbeFailure>
where
    F: Fn(SocketAddr, Duration) -> Fut,
    Fut: Future<Output = Result<S, ProbeFailure>>,
{
    let mut last = ProbeFailure::Network;
    for addr in addrs.iter().take(MAX_ADDRESSES_TRIED) {
        let started = Instant::now();
        match connect(*addr, timeout).await {
            Ok(stream) => {
                let latency = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
                return Ok((stream, latency));
            }
            Err(failure) => last = failure,
        }
    }
    Err(last)
}

/// Same, for a probe that only opens the connection: the stream is dropped (closed) without a
/// byte written or read.
pub(crate) async fn try_addresses<F, Fut, S>(
    addrs: &[SocketAddr],
    timeout: Duration,
    connect: F,
) -> Result<u64, ProbeFailure>
where
    F: Fn(SocketAddr, Duration) -> Fut,
    Fut: Future<Output = Result<S, ProbeFailure>>,
{
    connect_any(addrs, timeout, connect)
        .await
        .map(|(_stream, latency)| latency)
}

/// Probe of `host:port`; `connect` opens the connection (`connect_with_timeout` in production).
pub(crate) async fn probe<F, Fut, S>(
    host: &TcpHost,
    port: u16,
    scope: TargetScope,
    connect: F,
) -> Result<u64, ProbeFailure>
where
    F: Fn(SocketAddr, Duration) -> Fut,
    Fut: Future<Output = Result<S, ProbeFailure>>,
{
    let addrs = addresses(host, port, scope).await?;
    try_addresses(&addrs, PROBE_CONNECT_TIMEOUT, connect).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{IpAddr, Ipv4Addr};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    fn run<F: Future>(future: F) -> F::Output {
        tauri::async_runtime::block_on(future)
    }

    fn local(port: u16) -> SocketAddr {
        SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port)
    }

    const SHORT: Duration = Duration::from_millis(300);
    /// Windows retries a refused loopback connection for about two seconds before reporting it.
    const LONG: Duration = Duration::from_secs(10);

    #[test]
    fn a_local_listener_is_reachable_and_nothing_is_sent() {
        run(async {
            let listener = tokio::net::TcpListener::bind(local(0)).await.unwrap();
            let addr = listener.local_addr().unwrap();
            let latency = try_addresses(&[addr], SHORT, connect_with_timeout)
                .await
                .expect("reachable");
            assert!(latency < 3_000);
            let (mut accepted, _) = listener.accept().await.unwrap();
            // The probe closed its end without writing: the first read is an end of stream.
            let mut buffer = [0u8; 8];
            let read = tokio::io::AsyncReadExt::read(&mut accepted, &mut buffer)
                .await
                .unwrap();
            assert_eq!(read, 0);
        });
    }

    #[test]
    fn a_closed_local_port_is_refused() {
        run(async {
            let listener = tokio::net::TcpListener::bind(local(0)).await.unwrap();
            let addr = listener.local_addr().unwrap();
            drop(listener);
            let result = connect_with_timeout(addr, LONG).await;
            assert_eq!(result.err(), Some(ProbeFailure::Refused));
        });
    }

    /// A connector whose connection never completes: the delay is simulated, no remote address.
    struct Pending;

    impl Connector for Pending {
        type Stream = ();

        fn connect(&self, _addr: SocketAddr) -> impl Future<Output = std::io::Result<()>> + Send {
            std::future::pending()
        }
    }

    struct Failing(std::io::ErrorKind);

    impl Connector for Failing {
        type Stream = ();

        fn connect(&self, _addr: SocketAddr) -> impl Future<Output = std::io::Result<()>> + Send {
            std::future::ready(Err(std::io::Error::from(self.0)))
        }
    }

    #[test]
    fn a_connection_that_never_completes_is_a_timeout() {
        let result = run(connect_via(&Pending, local(9), Duration::from_millis(30)));
        assert_eq!(result.err(), Some(ProbeFailure::Timeout));
    }

    #[test]
    fn io_errors_are_classified() {
        use std::io::ErrorKind::*;
        for (kind, expected) in [
            (ConnectionRefused, ProbeFailure::Refused),
            (TimedOut, ProbeFailure::Timeout),
            (HostUnreachable, ProbeFailure::Unreachable),
            (NetworkUnreachable, ProbeFailure::Unreachable),
            (NetworkDown, ProbeFailure::Unreachable),
            (ConnectionReset, ProbeFailure::Network),
            (PermissionDenied, ProbeFailure::Network),
        ] {
            let result = run(connect_via(&Failing(kind), local(9), SHORT));
            assert_eq!(result.err(), Some(expected), "{kind:?}");
        }
    }

    #[test]
    fn the_second_address_is_tried_after_a_failure_and_no_third() {
        let calls = Arc::new(AtomicUsize::new(0));
        let addrs = [local(1), local(2), local(3)];
        let counter = calls.clone();
        let result = run(try_addresses(&addrs, SHORT, move |addr, _| {
            counter.fetch_add(1, Ordering::SeqCst);
            async move {
                if addr.port() == 2 {
                    Ok(())
                } else {
                    Err(ProbeFailure::Refused)
                }
            }
        }));
        assert!(result.is_ok());
        assert_eq!(calls.load(Ordering::SeqCst), 2);

        let calls = Arc::new(AtomicUsize::new(0));
        let counter = calls.clone();
        let result = run(try_addresses(&addrs, SHORT, move |addr, _| {
            counter.fetch_add(1, Ordering::SeqCst);
            async move {
                if addr.port() == 3 {
                    Ok(())
                } else {
                    Err(ProbeFailure::Timeout)
                }
            }
        }));
        assert_eq!(result, Err(ProbeFailure::Timeout));
        assert_eq!(calls.load(Ordering::SeqCst), MAX_ADDRESSES_TRIED);
    }

    fn lan(text: &str) -> TcpHost {
        TcpHost::Ip(text.parse().unwrap())
    }

    #[test]
    fn a_lan_target_connects_to_its_literal_address_only() {
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let record = seen.clone();
        let result = run(probe(
            &lan("192.168.0.253"),
            445,
            TargetScope::Lan,
            move |addr, timeout| {
                record.lock().unwrap().push((addr, timeout));
                async { Ok(()) }
            },
        ));
        assert!(result.is_ok());
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].0, "192.168.0.253:445".parse().unwrap());
        assert_eq!(seen[0].1, PROBE_CONNECT_TIMEOUT);
    }

    #[test]
    fn addresses_that_do_not_match_the_scope_are_refused_without_connecting() {
        let never = |_: SocketAddr, _: Duration| -> std::future::Ready<Result<(), ProbeFailure>> {
            panic!("no connection must be opened")
        };
        // Public scope on a LAN address, LAN scope on a public or a local address, LAN on a name.
        for (host, scope) in [
            (lan("192.168.0.253"), TargetScope::Public),
            (lan("127.0.0.1"), TargetScope::Public),
            (lan("127.0.0.1"), TargetScope::Lan),
            (lan("8.8.8.8"), TargetScope::Lan),
            (TcpHost::Name("example.com".into()), TargetScope::Lan),
            (TcpHost::Name("localhost".into()), TargetScope::Public),
        ] {
            let result = run(probe(&host, 80, scope, never));
            assert_eq!(result, Err(ProbeFailure::ForbiddenAddress), "{host:?}");
        }
    }

    #[test]
    fn a_public_literal_is_checked_then_connected_without_any_dns() {
        let result = run(probe(
            &lan("8.8.8.8"),
            53,
            TargetScope::Public,
            |addr, _| {
                assert_eq!(addr, "8.8.8.8:53".parse().unwrap());
                async { Err::<(), _>(ProbeFailure::Refused) }
            },
        ));
        assert_eq!(result, Err(ProbeFailure::Refused));
    }
}
