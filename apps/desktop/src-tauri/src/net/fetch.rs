//! Manual redirect loop over an abstract transport (spec http-client §6.4), `Retry-After`
//! parsing and challenge detection (§8.6). Pure logic: the transport is injected.

use super::url_policy::check_public_url;
use super::{ChunkSource, NetError};

pub const MAX_REDIRECTS: usize = 3;
pub const LOCATION_MAX_LEN: usize = 2048;
const RETRY_AFTER_MIN_MS: u64 = 60_000;
const RETRY_AFTER_MAX_MS: u64 = 6 * 3_600_000;
const RETRY_AFTER_DEFAULT_MS: u64 = 15 * 60_000;

pub struct OutboundRequest<'a> {
    pub accept: &'static str,
    pub if_none_match: Option<&'a str>,
    pub if_modified_since: Option<&'a str>,
    pub timeout: std::time::Duration,
}

/// Headers the callers care about, plus the body (never read for a 3xx).
pub struct RawResponse<B> {
    pub status: u16,
    pub location: Option<String>,
    pub content_type: Option<String>,
    pub content_length: Option<u64>,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub retry_after: Option<String>,
    pub server: Option<String>,
    pub cf_mitigated: Option<String>,
    pub body: B,
}

pub trait HttpTransport {
    type Body: ChunkSource + Send;
    fn send(
        &self,
        url: &reqwest::Url,
        request: &OutboundRequest<'_>,
    ) -> impl std::future::Future<Output = Result<RawResponse<Self::Body>, NetError>> + Send;
}

pub struct Fetched<B> {
    pub final_url: reqwest::Url,
    pub response: RawResponse<B>,
}

fn is_redirect(status: u16) -> bool {
    matches!(status, 301 | 302 | 303 | 307 | 308)
}

/// §6.4: `check_public_url` on every hop, at most `MAX_REDIRECTS` redirects, never https -> http,
/// always `GET`, same headers on every hop. The body of a 3xx is dropped unread.
pub async fn fetch_public<T: HttpTransport>(
    transport: &T,
    url: reqwest::Url,
    request: &OutboundRequest<'_>,
) -> Result<Fetched<T::Body>, NetError> {
    let mut url = url;
    let mut hops = 0;
    loop {
        check_public_url(&url).map_err(NetError::ForbiddenUrl)?;
        let response = transport.send(&url, request).await?;
        if !is_redirect(response.status) {
            return Ok(Fetched {
                final_url: url,
                response,
            });
        }
        if hops == MAX_REDIRECTS {
            return Err(NetError::TooManyRedirects);
        }
        let location = response
            .location
            .as_deref()
            .filter(|value| value.len() <= LOCATION_MAX_LEN)
            .ok_or(NetError::InvalidRedirect)?;
        let mut next = url.join(location).map_err(|_| NetError::InvalidRedirect)?;
        next.set_fragment(None);
        if url.scheme() == "https" && next.scheme() == "http" {
            return Err(NetError::InsecureRedirect);
        }
        drop(response);
        url = next;
        hops += 1;
    }
}

/// Whole seconds -> `Some(ms)` bounded to [60 s, 6 h]; any other present value (HTTP date,
/// negative, garbage) -> `Some(15 min)`; absent -> `None`.
pub fn parse_retry_after(value: Option<&str>) -> Option<u64> {
    let value = value?.trim();
    let seconds = if !value.is_empty() && value.bytes().all(|b| b.is_ascii_digit()) {
        value.parse::<u64>().ok().or(Some(u64::MAX))
    } else {
        None
    };
    Some(match seconds {
        Some(seconds) => seconds
            .saturating_mul(1000)
            .clamp(RETRY_AFTER_MIN_MS, RETRY_AFTER_MAX_MS),
        None => RETRY_AFTER_DEFAULT_MS,
    })
}

/// §8.6, pure: `cf-mitigated: challenge`, or 403/429/503 + `text/html` + `server: cloudflare`.
pub fn is_challenge(
    status: u16,
    content_type: Option<&str>,
    server: Option<&str>,
    cf_mitigated: Option<&str>,
) -> bool {
    if cf_mitigated.is_some_and(|value| value.trim().eq_ignore_ascii_case("challenge")) {
        return true;
    }
    let html = content_type.is_some_and(|value| {
        value
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .eq_ignore_ascii_case("text/html")
    });
    let cloudflare = server.is_some_and(|value| value.trim().eq_ignore_ascii_case("cloudflare"));
    matches!(status, 403 | 429 | 503) && html && cloudflare
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::url_policy::UrlPolicyError;
    use std::collections::HashMap;
    use std::sync::Mutex;
    use std::time::Duration;

    /// Body of a fake response: reading it is a test failure.
    struct ForbiddenBody;

    impl ChunkSource for ForbiddenBody {
        async fn next_chunk(&mut self) -> Result<Option<Vec<u8>>, NetError> {
            panic!("the body must not be read")
        }
    }

    type Seen = (String, Option<String>, Option<String>);

    struct FakeTransport {
        routes: HashMap<String, (u16, Option<String>)>,
        seen: Mutex<Vec<Seen>>,
    }

    impl FakeTransport {
        fn new(routes: &[(&str, u16, Option<&str>)]) -> Self {
            Self {
                routes: routes
                    .iter()
                    .map(|(url, status, location)| {
                        (url.to_string(), (*status, location.map(str::to_owned)))
                    })
                    .collect(),
                seen: Mutex::new(Vec::new()),
            }
        }

        fn requested(&self) -> Vec<String> {
            self.seen
                .lock()
                .unwrap()
                .iter()
                .map(|s| s.0.clone())
                .collect()
        }
    }

    impl HttpTransport for FakeTransport {
        type Body = ForbiddenBody;

        fn send(
            &self,
            url: &reqwest::Url,
            request: &OutboundRequest<'_>,
        ) -> impl std::future::Future<Output = Result<RawResponse<ForbiddenBody>, NetError>> + Send
        {
            self.seen.lock().unwrap().push((
                url.to_string(),
                request.if_none_match.map(str::to_owned),
                request.if_modified_since.map(str::to_owned),
            ));
            let (status, location) = self
                .routes
                .get(url.as_str())
                .cloned()
                .unwrap_or_else(|| panic!("unexpected request to {url}"));
            std::future::ready(Ok(RawResponse {
                status,
                location,
                content_type: None,
                content_length: None,
                etag: None,
                last_modified: None,
                retry_after: None,
                server: None,
                cf_mitigated: None,
                body: ForbiddenBody,
            }))
        }
    }

    fn request() -> OutboundRequest<'static> {
        OutboundRequest {
            accept: "*/*",
            if_none_match: Some("\"v1\""),
            if_modified_since: Some("Wed, 21 Oct 2026 07:28:00 GMT"),
            timeout: Duration::from_secs(15),
        }
    }

    fn run(transport: &FakeTransport, start: &str) -> Result<Fetched<ForbiddenBody>, NetError> {
        tauri::async_runtime::block_on(fetch_public(
            transport,
            reqwest::Url::parse(start).unwrap(),
            &request(),
        ))
    }

    fn err(transport: &FakeTransport, start: &str) -> NetError {
        match run(transport, start) {
            Ok(_) => panic!("expected an error"),
            Err(error) => error,
        }
    }

    const A: &str = "https://example.com/a";

    #[test]
    fn direct_200() {
        let transport = FakeTransport::new(&[(A, 200, None)]);
        let fetched = run(&transport, A).unwrap();
        assert_eq!(fetched.final_url.as_str(), A);
        assert_eq!(fetched.response.status, 200);
        assert_eq!(transport.requested(), vec![A]);
    }

    #[test]
    fn three_redirects_are_followed() {
        let transport = FakeTransport::new(&[
            (A, 301, Some("https://other.example.org/b")),
            ("https://other.example.org/b", 302, Some("/c")),
            (
                "https://other.example.org/c",
                307,
                Some("https://example.com/d#frag"),
            ),
            ("https://example.com/d", 200, None),
        ]);
        let fetched = run(&transport, A).unwrap();
        assert_eq!(fetched.final_url.as_str(), "https://example.com/d");
        assert_eq!(transport.requested().len(), 4);
    }

    #[test]
    fn a_fourth_redirect_is_refused_after_four_requests() {
        let transport = FakeTransport::new(&[
            (A, 301, Some("/b")),
            ("https://example.com/b", 301, Some("/c")),
            ("https://example.com/c", 301, Some("/d")),
            ("https://example.com/d", 301, Some("/e")),
            ("https://example.com/e", 200, None),
        ]);
        assert_eq!(err(&transport, A), NetError::TooManyRedirects);
        assert_eq!(transport.requested().len(), 4);
    }

    #[test]
    fn a_redirect_loop_is_cut() {
        let transport = FakeTransport::new(&[
            (A, 302, Some("https://example.com/b")),
            ("https://example.com/b", 302, Some("https://example.com/a")),
        ]);
        assert_eq!(err(&transport, A), NetError::TooManyRedirects);
        assert_eq!(transport.requested().len(), 4);
    }

    #[test]
    fn relative_location_is_resolved() {
        let transport = FakeTransport::new(&[
            ("https://example.com/dir/a", 302, Some("../b?x=1")),
            ("https://example.com/b?x=1", 200, None),
        ]);
        let fetched = run(&transport, "https://example.com/dir/a").unwrap();
        assert_eq!(fetched.final_url.as_str(), "https://example.com/b?x=1");
    }

    #[test]
    fn missing_or_oversized_location_is_invalid() {
        let transport = FakeTransport::new(&[(A, 302, None)]);
        assert_eq!(err(&transport, A), NetError::InvalidRedirect);
        let long = format!("https://example.com/{}", "a".repeat(LOCATION_MAX_LEN - 19));
        assert_eq!(long.len(), LOCATION_MAX_LEN + 1);
        let transport = FakeTransport::new(&[(A, 302, Some(&long))]);
        assert_eq!(err(&transport, A), NetError::InvalidRedirect);
        let transport = FakeTransport::new(&[(A, 302, Some("https://exa mple.com:99999/"))]);
        assert_eq!(err(&transport, A), NetError::InvalidRedirect);
    }

    #[test]
    fn https_to_http_is_refused() {
        let transport = FakeTransport::new(&[(A, 301, Some("http://example.com/"))]);
        assert_eq!(err(&transport, A), NetError::InsecureRedirect);
        assert_eq!(transport.requested().len(), 1);
    }

    #[test]
    fn redirects_to_non_public_addresses_never_reach_the_transport() {
        use UrlPolicyError::*;
        for (target, reason) in [
            ("https://127.0.0.1/", ForbiddenAddress),
            ("https://[::1]/", ForbiddenAddress),
            ("https://10.0.0.1/", ForbiddenAddress),
            ("https://169.254.169.254/", ForbiddenAddress),
            ("https://localhost/", LocalName),
            ("https://nas/", SingleLabel),
            ("https://u:p@example.org/", Credentials),
        ] {
            let transport = FakeTransport::new(&[(A, 302, Some(target))]);
            assert_eq!(
                err(&transport, A),
                NetError::ForbiddenUrl(reason),
                "{target}"
            );
            // Only the first hop was requested (an unexpected URL would panic).
            assert_eq!(transport.requested(), vec![A]);
        }
    }

    #[test]
    fn the_first_url_is_checked_too() {
        let transport = FakeTransport::new(&[]);
        assert_eq!(
            err(&transport, "https://192.168.0.253/"),
            NetError::ForbiddenUrl(UrlPolicyError::ForbiddenAddress)
        );
        assert!(transport.requested().is_empty());
    }

    #[test]
    fn a_303_is_followed_and_validators_are_sent_on_every_hop() {
        let transport =
            FakeTransport::new(&[(A, 303, Some("/b")), ("https://example.com/b", 200, None)]);
        run(&transport, A).unwrap();
        let seen = transport.seen.lock().unwrap();
        assert_eq!(seen.len(), 2);
        for (_, etag, modified) in seen.iter() {
            assert_eq!(etag.as_deref(), Some("\"v1\""));
            assert_eq!(modified.as_deref(), Some("Wed, 21 Oct 2026 07:28:00 GMT"));
        }
    }

    #[test]
    fn non_redirect_statuses_are_returned_as_is() {
        for status in [300, 304, 305, 404, 429, 503] {
            let transport = FakeTransport::new(&[(A, status, Some("/b"))]);
            let fetched = run(&transport, A).unwrap();
            assert_eq!(fetched.response.status, status);
            assert_eq!(transport.requested().len(), 1);
        }
    }

    #[test]
    fn retry_after_parsing() {
        assert_eq!(parse_retry_after(Some("120")), Some(120_000));
        assert_eq!(parse_retry_after(Some(" 120 ")), Some(120_000));
        assert_eq!(parse_retry_after(Some("5")), Some(60_000));
        assert_eq!(parse_retry_after(Some("0")), Some(60_000));
        assert_eq!(parse_retry_after(Some("99999999")), Some(21_600_000));
        assert_eq!(
            parse_retry_after(Some("99999999999999999999999999")),
            Some(21_600_000)
        );
        assert_eq!(
            parse_retry_after(Some("Wed, 21 Oct 2026 07:28:00 GMT")),
            Some(900_000)
        );
        assert_eq!(parse_retry_after(Some("-1")), Some(900_000));
        assert_eq!(parse_retry_after(Some("abc")), Some(900_000));
        assert_eq!(parse_retry_after(Some("")), Some(900_000));
        assert_eq!(parse_retry_after(None), None);
    }

    #[test]
    fn challenge_detection() {
        let html = Some("text/html; charset=UTF-8");
        assert!(is_challenge(200, None, None, Some("challenge")));
        assert!(is_challenge(200, None, None, Some("Challenge")));
        assert!(is_challenge(403, html, Some("cloudflare"), None));
        assert!(is_challenge(429, html, Some("Cloudflare"), None));
        assert!(is_challenge(503, html, Some("cloudflare"), None));
        assert!(!is_challenge(403, html, Some("nginx"), None));
        assert!(!is_challenge(
            200,
            Some("application/rss+xml"),
            Some("cloudflare"),
            None
        ));
        assert!(!is_challenge(200, html, Some("cloudflare"), None));
        assert!(!is_challenge(
            403,
            Some("application/json"),
            Some("cloudflare"),
            None
        ));
        assert!(!is_challenge(403, html, None, None));
        assert!(!is_challenge(200, None, None, Some("other")));
    }
}
