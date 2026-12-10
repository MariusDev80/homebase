//! Outbound HTTPS (ADR-001 §3.8). Fixed Open-Meteo endpoints (phase 1) plus the phase 3 core
//! (spec http-client, lot OH1): address classification, URL policy, guarded DNS resolver, manual
//! redirects and a per-host regulator. The public client resolves names only through
//! `GuardedResolver`.
//! reqwest is built without compression features: no Accept-Encoding is sent (bodies are small),
//! so the size limit applies to the bytes actually received.

// The consumers of these modules (target list, feeds, probes) arrive in the lots OH2 to OH5.
#[allow(dead_code)]
pub mod address;
pub mod command_error;
#[allow(dead_code)]
pub mod fetch;
#[allow(dead_code)]
pub mod host_gate;
#[allow(dead_code)]
pub mod resolver;
pub mod targets;
pub mod url_policy;

use fetch::{Fetched, HttpTransport, OutboundRequest, RawResponse};
use host_gate::HostGate;
use resolver::{GuardedResolver, ResolveError};
use std::sync::Arc;
use std::time::Duration;
use url_policy::UrlPolicyError;

pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
pub const TOTAL_TIMEOUT: Duration = Duration::from_secs(10);
pub const MAX_CONCURRENT_REQUESTS: usize = 4;
pub const USER_AGENT: &str = concat!("Homebase/", env!("CARGO_PKG_VERSION"));

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Endpoint {
    OpenMeteoForecast,
    OpenMeteoGeocoding,
}

impl Endpoint {
    pub const fn base_url(self) -> &'static str {
        match self {
            Endpoint::OpenMeteoForecast => "https://api.open-meteo.com/v1/forecast",
            Endpoint::OpenMeteoGeocoding => "https://geocoding-api.open-meteo.com/v1/search",
        }
    }

    pub const fn host(self) -> &'static str {
        match self {
            Endpoint::OpenMeteoForecast => "api.open-meteo.com",
            Endpoint::OpenMeteoGeocoding => "geocoding-api.open-meteo.com",
        }
    }

    pub const fn max_body_bytes(self) -> usize {
        match self {
            Endpoint::OpenMeteoForecast => 64 * 1024,
            Endpoint::OpenMeteoGeocoding => 256 * 1024,
        }
    }

    /// Constant base plus already validated pairs (`append_pair`, form encoding).
    pub fn url(self, query: &[(&str, String)]) -> reqwest::Url {
        let mut url = reqwest::Url::parse(self.base_url()).expect("constant base URL is valid");
        {
            let mut pairs = url.query_pairs_mut();
            for (key, value) in query {
                pairs.append_pair(key, value);
            }
        }
        url
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NetError {
    Unavailable,
    Forbidden,
    Timeout,
    Network,
    Status(u16),
    TooLarge,
    UnexpectedContentType,
    ForbiddenUrl(UrlPolicyError),
    ForbiddenAddress,
    LocalName,
    Dns,
    TooManyRedirects,
    InsecureRedirect,
    InvalidRedirect,
    #[allow(dead_code)] // built by the feed fetch (lot OH3)
    Challenge,
}

/// Pure: https scheme, host == endpoint host, no credentials, no explicit port, base path.
pub fn check_url(endpoint: Endpoint, url: &reqwest::Url) -> Result<(), NetError> {
    let base = reqwest::Url::parse(endpoint.base_url()).map_err(|_| NetError::Forbidden)?;
    let ok = url.scheme() == "https"
        && url.host_str() == Some(endpoint.host())
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.path() == base.path();
    if ok {
        Ok(())
    } else {
        Err(NetError::Forbidden)
    }
}

/// Pure, in this order: status, content type, announced length.
pub fn check_response(
    status: u16,
    content_type: Option<&str>,
    content_length: Option<u64>,
    max: usize,
) -> Result<(), NetError> {
    if !(200..=299).contains(&status) {
        return Err(NetError::Status(status));
    }
    let is_json = content_type.is_some_and(|value| {
        value
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .eq_ignore_ascii_case("application/json")
    });
    if !is_json {
        return Err(NetError::UnexpectedContentType);
    }
    if content_length.is_some_and(|n| n > max as u64) {
        return Err(NetError::TooLarge);
    }
    Ok(())
}

/// Source of body chunks (a `Response` in production, a queue in tests).
pub(crate) trait ChunkSource {
    fn next_chunk(
        &mut self,
    ) -> impl std::future::Future<Output = Result<Option<Vec<u8>>, NetError>> + Send;
}

/// Reads at most `max` bytes. No pre-allocation from Content-Length; the size is checked
/// before extending.
pub(crate) async fn read_limited<S: ChunkSource>(
    source: &mut S,
    max: usize,
) -> Result<Vec<u8>, NetError> {
    let mut body = Vec::new();
    while let Some(chunk) = source.next_chunk().await? {
        if body.len().saturating_add(chunk.len()) > max {
            return Err(NetError::TooLarge);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// The resolver error travels as a source of the reqwest error (S3): look for it first so that a
/// refused address is never reported as a plain network failure.
fn classify(error: &reqwest::Error) -> NetError {
    // Diagnostic only: the kind, never the URL, the name, the address or the body.
    let mut source: Option<&(dyn std::error::Error + 'static)> = Some(error);
    let mut resolver_error = None;
    while let Some(current) = source {
        if let Some(found) = current.downcast_ref::<ResolveError>() {
            resolver_error = Some(*found);
            break;
        }
        source = current.source();
    }
    let (net_error, kind) = match resolver_error {
        Some(ResolveError::LocalName) => (NetError::LocalName, "local_name"),
        Some(ResolveError::Forbidden { .. }) => (NetError::ForbiddenAddress, "forbidden_address"),
        Some(ResolveError::NotFound) => (NetError::Dns, "dns"),
        None if error.is_timeout() => (NetError::Timeout, "timeout"),
        None => (NetError::Network, "network"),
    };
    eprintln!("homebase: outbound request failed: {kind}");
    net_error
}

pub struct ResponseSource(reqwest::Response);

impl ChunkSource for ResponseSource {
    async fn next_chunk(&mut self) -> Result<Option<Vec<u8>>, NetError> {
        self.0
            .chunk()
            .await
            .map(|chunk| chunk.map(|bytes| bytes.to_vec()))
            .map_err(|error| classify(&error))
    }
}

fn header_text(response: &reqwest::Response, name: reqwest::header::HeaderName) -> Option<String> {
    response
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned)
}

/// `Location` may carry UTF-8 beyond ASCII (the spec only refuses non UTF-8).
fn location_text(value: &reqwest::header::HeaderValue) -> Option<String> {
    std::str::from_utf8(value.as_bytes())
        .ok()
        .map(str::to_owned)
}

/// Production transport: one `GET` per hop, headers extracted, body left unread.
pub struct ReqwestTransport<'a> {
    client: &'a reqwest::Client,
}

impl HttpTransport for ReqwestTransport<'_> {
    type Body = ResponseSource;

    async fn send(
        &self,
        url: &reqwest::Url,
        request: &OutboundRequest<'_>,
    ) -> Result<RawResponse<ResponseSource>, NetError> {
        use reqwest::header::{
            HeaderName, ACCEPT, CONTENT_TYPE, ETAG, IF_MODIFIED_SINCE, IF_NONE_MATCH,
            LAST_MODIFIED, LOCATION, RETRY_AFTER, SERVER,
        };
        let mut builder = self
            .client
            .get(url.clone())
            .header(ACCEPT, request.accept)
            .timeout(request.timeout);
        if let Some(value) = request.if_none_match {
            builder = builder.header(IF_NONE_MATCH, value);
        }
        if let Some(value) = request.if_modified_since {
            builder = builder.header(IF_MODIFIED_SINCE, value);
        }
        let response = builder.send().await.map_err(|error| classify(&error))?;
        Ok(RawResponse {
            status: response.status().as_u16(),
            location: response.headers().get(LOCATION).and_then(location_text),
            content_type: header_text(&response, CONTENT_TYPE),
            content_length: response.content_length(),
            etag: header_text(&response, ETAG),
            last_modified: header_text(&response, LAST_MODIFIED),
            retry_after: header_text(&response, RETRY_AFTER),
            server: header_text(&response, SERVER),
            cf_mitigated: header_text(&response, HeaderName::from_static("cf-mitigated")),
            body: ResponseSource(response),
        })
    }
}

/// A body that keeps its concurrency permit alive until it is dropped.
pub struct PermittedBody<B> {
    source: B,
    _permit: tokio::sync::OwnedSemaphorePermit,
}

impl<B: ChunkSource + Send> ChunkSource for PermittedBody<B> {
    fn next_chunk(
        &mut self,
    ) -> impl std::future::Future<Output = Result<Option<Vec<u8>>, NetError>> + Send {
        self.source.next_chunk()
    }
}

/// Acquires a permit, runs the redirect loop and hands the permit over to the returned body.
async fn fetch_permitted<T: HttpTransport>(
    permits: &Arc<tokio::sync::Semaphore>,
    transport: &T,
    url: reqwest::Url,
    request: &OutboundRequest<'_>,
) -> Result<Fetched<PermittedBody<T::Body>>, NetError> {
    let permit = Arc::clone(permits)
        .acquire_owned()
        .await
        .map_err(|_| NetError::Unavailable)?;
    let fetched = fetch::fetch_public(transport, url, request).await?;
    let response = fetched.response;
    Ok(Fetched {
        final_url: fetched.final_url,
        response: RawResponse {
            status: response.status,
            location: response.location,
            content_type: response.content_type,
            content_length: response.content_length,
            etag: response.etag,
            last_modified: response.last_modified,
            retry_after: response.retry_after,
            server: response.server,
            cf_mitigated: response.cf_mitigated,
            body: PermittedBody {
                source: response.body,
                _permit: permit,
            },
        },
    })
}

pub struct NetClient {
    client: Option<reqwest::Client>,
    permits: Arc<tokio::sync::Semaphore>,
    #[allow(dead_code)] // read through `host_gate()` from the lot OH3
    gate: HostGate,
}

impl NetClient {
    /// Builds the single client; on failure logs without any URL and keeps `None`.
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(TOTAL_TIMEOUT)
            .user_agent(USER_AGENT)
            .dns_resolver(GuardedResolver)
            .no_proxy()
            .referer(false)
            .tls_version_min(reqwest::tls::Version::TLS_1_2)
            .tls_backend_native()
            .build();
        let client = match client {
            Ok(client) => Some(client),
            Err(_) => {
                eprintln!("homebase: failed to build the outbound HTTP client");
                None
            }
        };
        Self {
            client,
            permits: Arc::new(tokio::sync::Semaphore::new(MAX_CONCURRENT_REQUESTS)),
            gate: HostGate::new(),
        }
    }

    /// Per-host regulator shared by feeds and public probes (spec §8.5).
    #[allow(dead_code)]
    pub fn host_gate(&self) -> &HostGate {
        &self.gate
    }

    /// Public `GET` with manual redirects (spec §6.4). The concurrency permit is carried by the
    /// returned body and released when the body is dropped, so `MAX_CONCURRENT_REQUESTS` also
    /// bounds the body reads done by the caller (bounded by `read_limited`).
    #[allow(dead_code)] // first caller: feed fetch (lot OH3)
    pub async fn fetch_public(
        &self,
        url: reqwest::Url,
        request: &OutboundRequest<'_>,
    ) -> Result<Fetched<PermittedBody<ResponseSource>>, NetError> {
        let client = self.client.as_ref().ok_or(NetError::Unavailable)?;
        fetch_permitted(&self.permits, &ReqwestTransport { client }, url, request).await
    }

    #[cfg(test)]
    pub fn is_available(&self) -> bool {
        self.client.is_some()
    }

    pub async fn get_json(
        &self,
        endpoint: Endpoint,
        url: reqwest::Url,
    ) -> Result<Vec<u8>, NetError> {
        let client = self.client.as_ref().ok_or(NetError::Unavailable)?;
        check_url(endpoint, &url)?;
        let _permit = self
            .permits
            .acquire()
            .await
            .map_err(|_| NetError::Unavailable)?;
        let response = client
            .get(url)
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .await
            .map_err(|error| classify(&error))?;
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        check_response(
            response.status().as_u16(),
            content_type.as_deref(),
            response.content_length(),
            endpoint.max_body_bytes(),
        )?;
        read_limited(&mut ResponseSource(response), endpoint.max_body_bytes()).await
    }
}

impl Default for NetClient {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    const JSON: Option<&str> = Some("application/json");

    type Chunks = Vec<Result<Vec<u8>, NetError>>;

    struct Queue(VecDeque<Result<Vec<u8>, NetError>>);

    impl ChunkSource for Queue {
        fn next_chunk(
            &mut self,
        ) -> impl std::future::Future<Output = Result<Option<Vec<u8>>, NetError>> + Send {
            std::future::ready(self.0.pop_front().transpose())
        }
    }

    fn read(chunks: Chunks, max: usize) -> Result<Vec<u8>, NetError> {
        let mut source = Queue(chunks.into());
        tauri::async_runtime::block_on(read_limited(&mut source, max))
    }

    const ENDPOINTS: [Endpoint; 2] = [Endpoint::OpenMeteoForecast, Endpoint::OpenMeteoGeocoding];

    #[test]
    fn base_urls_are_https_on_the_declared_host() {
        for endpoint in ENDPOINTS {
            let url = reqwest::Url::parse(endpoint.base_url()).unwrap();
            assert_eq!(url.scheme(), "https");
            assert_eq!(url.host_str(), Some(endpoint.host()));
            assert_eq!(url.port(), None);
        }
    }

    #[test]
    fn url_encodes_pairs_and_passes_check_url() {
        let url =
            Endpoint::OpenMeteoGeocoding.url(&[("name", "Saint-Étienne, France".to_string())]);
        assert_eq!(check_url(Endpoint::OpenMeteoGeocoding, &url), Ok(()));
        let pairs: Vec<_> = url.query_pairs().collect();
        assert_eq!(pairs.len(), 1);
        assert_eq!(pairs[0].1, "Saint-Étienne, France");
    }

    #[test]
    fn url_keeps_special_characters_in_a_single_pair() {
        let value = "a&count=1000#x=y";
        let url = Endpoint::OpenMeteoGeocoding.url(&[("name", value.to_string())]);
        assert_eq!(check_url(Endpoint::OpenMeteoGeocoding, &url), Ok(()));
        let pairs: Vec<_> = url.query_pairs().collect();
        assert_eq!(pairs.len(), 1);
        assert_eq!(pairs[0].0, "name");
        assert_eq!(pairs[0].1, value);
        assert_eq!(url.fragment(), None);
    }

    #[test]
    fn check_url_refuses_foreign_urls() {
        let forecast = Endpoint::OpenMeteoForecast;
        for raw in [
            "http://api.open-meteo.com/v1/forecast",
            "https://evil.example/v1/forecast",
            "https://user@api.open-meteo.com/v1/forecast",
            "https://api.open-meteo.com:8443/v1/forecast",
            "https://api.open-meteo.com/v1/other",
        ] {
            let url = reqwest::Url::parse(raw).unwrap();
            assert_eq!(check_url(forecast, &url), Err(NetError::Forbidden), "{raw}");
        }
        let geocoding = Endpoint::OpenMeteoGeocoding.url(&[]);
        assert_eq!(check_url(forecast, &geocoding), Err(NetError::Forbidden));
    }

    #[test]
    fn check_response_rules() {
        let max = 100;
        assert_eq!(check_response(200, JSON, None, max), Ok(()));
        assert_eq!(
            check_response(200, Some("Application/JSON; charset=utf-8"), None, max),
            Ok(())
        );
        for content_type in [Some("application/jsonx"), Some("text/html"), None] {
            assert_eq!(
                check_response(200, content_type, None, max),
                Err(NetError::UnexpectedContentType)
            );
        }
        assert_eq!(
            check_response(302, JSON, None, max),
            Err(NetError::Status(302))
        );
        assert_eq!(
            check_response(429, JSON, None, max),
            Err(NetError::Status(429))
        );
        assert_eq!(check_response(200, JSON, Some(100), max), Ok(()));
        assert_eq!(
            check_response(200, JSON, Some(101), max),
            Err(NetError::TooLarge)
        );
    }

    #[test]
    fn read_limited_accepts_exactly_max_bytes() {
        let body = read(vec![Ok(vec![1; 40]), Ok(vec![2; 60])], 100).unwrap();
        assert_eq!(body.len(), 100);
    }

    #[test]
    fn read_limited_refuses_one_byte_over() {
        assert_eq!(
            read(vec![Ok(vec![1; 40]), Ok(vec![2; 40]), Ok(vec![3; 21])], 100),
            Err(NetError::TooLarge)
        );
    }

    #[test]
    fn read_limited_refuses_a_single_oversized_chunk() {
        assert_eq!(read(vec![Ok(vec![1; 101])], 100), Err(NetError::TooLarge));
    }

    #[test]
    fn read_limited_propagates_errors_and_handles_empty() {
        assert_eq!(
            read(vec![Ok(vec![1; 5]), Err(NetError::Network)], 100),
            Err(NetError::Network)
        );
        assert_eq!(read(vec![], 100), Ok(Vec::new()));
    }

    fn pipeline(announced: Option<u64>, chunks: Chunks, max: usize) -> Result<Vec<u8>, NetError> {
        check_response(200, JSON, announced, max)?;
        read(chunks, max)
    }

    #[test]
    fn lying_content_length_is_handled() {
        let max = 2000;
        // Announces 10, sends max + 1.
        assert_eq!(
            pipeline(Some(10), vec![Ok(vec![0; max + 1])], max),
            Err(NetError::TooLarge)
        );
        // Announces max + 1: refused before any read (the queue alone would succeed).
        assert_eq!(
            pipeline(Some(max as u64 + 1), vec![Ok(vec![0; 10])], max),
            Err(NetError::TooLarge)
        );
        // Announces 1000, sends 10.
        assert_eq!(
            pipeline(Some(1000), vec![Ok(vec![0; 10])], max).map(|body| body.len()),
            Ok(10)
        );
    }

    #[test]
    fn client_builds_without_network() {
        assert!(NetClient::new().is_available());
    }

    /// CA-OH1-2: source assertion on the production part of this file.
    #[test]
    fn public_client_uses_the_guarded_resolver_no_redirect_and_no_proxy() {
        let source = include_str!("mod.rs");
        let production = source.split("mod tests {").next().unwrap();
        // Only the builder chain of `NetClient::new`, up to its `.build()`.
        let start = production.find("pub fn new() -> Self").unwrap();
        let chain = &production[start..];
        let chain = &chain[..chain.find(".build()").unwrap()];
        for needle in [
            ".dns_resolver(GuardedResolver)",
            "reqwest::redirect::Policy::none()",
            ".no_proxy()",
            ".https_only(true)",
        ] {
            assert!(chain.contains(needle), "missing {needle}");
        }
    }

    /// CA-OH1-3: no reqwest client is built outside `net`.
    #[test]
    fn no_reqwest_client_outside_net() {
        fn walk(dir: &std::path::Path, found: &mut Vec<String>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    if path.file_name().is_some_and(|name| name == "net") {
                        continue;
                    }
                    walk(&path, found);
                } else if path.extension().is_some_and(|ext| ext == "rs") {
                    let text = std::fs::read_to_string(&path).unwrap();
                    if ["reqwest::Client", "Client::builder", "ClientBuilder"]
                        .iter()
                        .any(|needle| text.contains(needle))
                    {
                        found.push(path.display().to_string());
                    }
                }
            }
        }
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut found = Vec::new();
        walk(&root, &mut found);
        assert!(found.is_empty(), "{found:?}");
    }

    #[test]
    fn host_gate_is_owned_by_the_client() {
        let client = NetClient::new();
        let now = jiff::Timestamp::UNIX_EPOCH;
        assert_eq!(
            client.host_gate().reserve("example.com", now),
            Ok(Duration::ZERO)
        );
    }

    // ---- CA-OH1-4 / CA-OH1-5: loopback listener, no connection must arrive ----

    fn listener() -> (std::net::TcpListener, u16) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        (listener, port)
    }

    /// Waits 500 ms and reports whether a connection was accepted.
    fn connection_arrived(listener: &std::net::TcpListener) -> bool {
        let deadline = std::time::Instant::now() + Duration::from_millis(500);
        while std::time::Instant::now() < deadline {
            match listener.accept() {
                Ok(_) => return true,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(error) => panic!("listener error: {error}"),
            }
        }
        false
    }

    fn request() -> OutboundRequest<'static> {
        OutboundRequest {
            accept: "*/*",
            if_none_match: None,
            if_modified_since: None,
            timeout: Duration::from_secs(5),
        }
    }

    #[test]
    fn fetch_public_refuses_a_literal_loopback_before_any_connection() {
        let (listener, port) = listener();
        let client = NetClient::new();
        let url = reqwest::Url::parse(&format!("https://127.0.0.1:{port}/")).unwrap();
        let result = tauri::async_runtime::block_on(client.fetch_public(url, &request()));
        assert!(matches!(
            result,
            Err(NetError::ForbiddenUrl(UrlPolicyError::ForbiddenAddress))
        ));
        assert!(!connection_arrived(&listener));
    }

    #[test]
    fn resolver_errors_are_classified_not_reported_as_network() {
        let (listener, port) = listener();
        let net = NetClient::new();
        let client = net.client.as_ref().unwrap();
        // The client is called directly, without the URL policy: only the resolver guards it.
        let url = format!("https://localhost:{port}/");
        let error = tauri::async_runtime::block_on(async { client.get(url).send().await })
            .expect_err("localhost must be refused");
        assert_eq!(classify(&error), NetError::LocalName);
        assert!(!connection_arrived(&listener));
    }

    #[test]
    fn resolver_forbidden_address_is_classified_through_the_error_chain() {
        // A name resolving to a loopback address cannot be built without network: exercise the
        // chain walk with the deny-all resolver of the LAN client instead.
        let client = reqwest::Client::builder()
            .dns_resolver(resolver::DenyAllResolver)
            .no_proxy()
            .build()
            .unwrap();
        let error = tauri::async_runtime::block_on(async {
            client.get("http://some-name.test/").send().await
        })
        .expect_err("every name must be refused");
        assert_eq!(classify(&error), NetError::ForbiddenAddress);
    }

    struct EmptyBody;

    impl ChunkSource for EmptyBody {
        async fn next_chunk(&mut self) -> Result<Option<Vec<u8>>, NetError> {
            Ok(None)
        }
    }

    struct OkTransport;

    impl HttpTransport for OkTransport {
        type Body = EmptyBody;

        fn send(
            &self,
            _url: &reqwest::Url,
            _request: &OutboundRequest<'_>,
        ) -> impl std::future::Future<Output = Result<RawResponse<EmptyBody>, NetError>> + Send
        {
            std::future::ready(Ok(RawResponse {
                status: 200,
                location: None,
                content_type: None,
                content_length: None,
                etag: None,
                last_modified: None,
                retry_after: None,
                server: None,
                cf_mitigated: None,
                body: EmptyBody,
            }))
        }
    }

    /// The permit lives as long as the body: a fifth request waits until a body is dropped.
    #[test]
    fn the_permit_is_held_until_the_body_is_dropped() {
        let permits = Arc::new(tokio::sync::Semaphore::new(MAX_CONCURRENT_REQUESTS));
        let url = || reqwest::Url::parse("https://example.com/").unwrap();
        tauri::async_runtime::block_on(async {
            let mut bodies = Vec::new();
            for _ in 0..MAX_CONCURRENT_REQUESTS {
                let Ok(fetched) = fetch_permitted(&permits, &OkTransport, url(), &request()).await
                else {
                    panic!("permit available")
                };
                bodies.push(fetched);
            }
            assert_eq!(permits.available_permits(), 0);
            let fifth = tokio::time::timeout(
                Duration::from_millis(150),
                fetch_permitted(&permits, &OkTransport, url(), &request()),
            )
            .await;
            assert!(fifth.is_err(), "the fifth request must wait");
            drop(bodies.pop());
            let fifth = tokio::time::timeout(
                Duration::from_secs(2),
                fetch_permitted(&permits, &OkTransport, url(), &request()),
            )
            .await;
            assert!(
                matches!(fifth, Ok(Ok(_))),
                "it passes once a body is dropped"
            );
        });
    }

    #[test]
    fn location_keeps_utf8_beyond_ascii_and_refuses_invalid_utf8() {
        let accented = reqwest::header::HeaderValue::from_bytes("/café".as_bytes()).unwrap();
        assert_eq!(location_text(&accented).as_deref(), Some("/café"));
        let invalid = reqwest::header::HeaderValue::from_bytes(&[b'/', 0xff, 0xfe]).unwrap();
        assert_eq!(location_text(&invalid), None);
    }

    /// S1 (informative): does the connector skip the resolver for a literal IP? Never fails;
    /// run with `--nocapture` to read the result.
    #[test]
    fn s1_literal_ip_bypasses_the_resolver_informative() {
        let (listener, port) = listener();
        let net = NetClient::new();
        let client = net.client.as_ref().unwrap().clone();
        let url = format!("https://127.0.0.1:{port}/");
        let request = tauri::async_runtime::spawn(async move { client.get(url).send().await });
        let arrived = {
            let deadline = std::time::Instant::now() + Duration::from_secs(2);
            let mut accepted = None;
            while std::time::Instant::now() < deadline {
                match listener.accept() {
                    Ok((stream, _)) => {
                        accepted = Some(stream);
                        break;
                    }
                    Err(_) => std::thread::sleep(Duration::from_millis(20)),
                }
            }
            accepted
        };
        // Dropping the accepted stream makes the TLS handshake fail fast.
        let connected = arrived.is_some();
        drop(arrived);
        let _ = tauri::async_runtime::block_on(request);
        eprintln!(
            "S1 result: direct request to a literal loopback IP {} the listener",
            if connected {
                "REACHED"
            } else {
                "did NOT reach"
            }
        );
    }
}
