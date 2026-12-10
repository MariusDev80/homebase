//! HTTP probe (spec http-client §7.4): one `GET`, the status and the time to the headers, the
//! body never read, no redirect followed (a 3xx is an answer, so the service is reachable).
//! Generic over the transport: the LAN client for a LAN target, the public one otherwise.

use crate::net::fetch::{is_challenge, parse_retry_after, HttpTransport, OutboundRequest};
use crate::net::url_policy::{check_lan_url, check_public_url, TargetScope};
use crate::net::{NetError, PROBE_TOTAL_TIMEOUT};
use std::time::Instant;

/// What the headers told us. The body was dropped without being read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct HttpReply {
    pub status: u16,
    pub latency_ms: u64,
    /// Anti-bot challenge (§8.6).
    pub challenge: bool,
    /// `Retry-After` of the answer, bounded (§8.1); `None` if absent.
    pub retry_after_ms: Option<u64>,
}

/// `url` is what is about to be sent, `stored` the consented URL: they must be identical, and the
/// URL must pass the policy of the scope (`check_lan_url` or `check_public_url`) before the send.
pub(crate) async fn probe<T: HttpTransport>(
    transport: &T,
    scope: TargetScope,
    stored: &str,
    url: &reqwest::Url,
) -> Result<HttpReply, NetError> {
    if url.as_str() != stored {
        return Err(NetError::ForbiddenAddress);
    }
    match scope {
        TargetScope::Lan => check_lan_url(url),
        TargetScope::Public => check_public_url(url),
    }
    .map_err(NetError::ForbiddenUrl)?;
    let request = OutboundRequest {
        accept: "*/*",
        if_none_match: None,
        if_modified_since: None,
        timeout: PROBE_TOTAL_TIMEOUT,
    };
    let started = Instant::now();
    // Single `send`: the redirect loop of the feeds is deliberately not used.
    let response = transport.send(url, &request).await?;
    let latency_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    let reply = HttpReply {
        status: response.status,
        latency_ms,
        challenge: is_challenge(
            response.status,
            response.content_type.as_deref(),
            response.server.as_deref(),
            response.cf_mitigated.as_deref(),
        ),
        retry_after_ms: parse_retry_after(response.retry_after.as_deref()),
    };
    drop(response);
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::fetch::RawResponse;
    use crate::net::url_policy::UrlPolicyError;
    use crate::net::ChunkSource;
    use std::sync::Mutex;

    /// Reading the body of a probe is a failure.
    struct ForbiddenBody;

    impl ChunkSource for ForbiddenBody {
        async fn next_chunk(&mut self) -> Result<Option<Vec<u8>>, NetError> {
            panic!("the body of a probe must not be read")
        }
    }

    struct Fake {
        status: u16,
        error: Option<NetError>,
        server: Option<&'static str>,
        content_type: Option<&'static str>,
        cf_mitigated: Option<&'static str>,
        retry_after: Option<&'static str>,
        sent: Mutex<Vec<(String, String)>>,
    }

    impl Fake {
        fn status(status: u16) -> Self {
            Self {
                status,
                error: None,
                server: None,
                content_type: None,
                cf_mitigated: None,
                retry_after: None,
                sent: Mutex::default(),
            }
        }

        fn failing(error: NetError) -> Self {
            Self {
                error: Some(error),
                ..Self::status(0)
            }
        }
    }

    impl HttpTransport for Fake {
        type Body = ForbiddenBody;

        fn send(
            &self,
            url: &reqwest::Url,
            request: &OutboundRequest<'_>,
        ) -> impl std::future::Future<Output = Result<RawResponse<ForbiddenBody>, NetError>> + Send
        {
            self.sent
                .lock()
                .unwrap()
                .push((url.to_string(), request.accept.to_owned()));
            let result = match &self.error {
                Some(error) => Err(error.clone()),
                None => Ok(RawResponse {
                    status: self.status,
                    // A redirect target that must never be followed.
                    location: (300..400)
                        .contains(&self.status)
                        .then(|| "https://example.com/elsewhere".to_owned()),
                    content_type: self.content_type.map(str::to_owned),
                    content_length: Some(10_000_000),
                    etag: None,
                    last_modified: None,
                    retry_after: self.retry_after.map(str::to_owned),
                    server: self.server.map(str::to_owned),
                    cf_mitigated: self.cf_mitigated.map(str::to_owned),
                    body: ForbiddenBody,
                }),
            };
            std::future::ready(result)
        }
    }

    fn run(
        fake: &Fake,
        scope: TargetScope,
        stored: &str,
        url: &str,
    ) -> Result<HttpReply, NetError> {
        let url = reqwest::Url::parse(url).unwrap();
        tauri::async_runtime::block_on(probe(fake, scope, stored, &url))
    }

    const PUBLIC: &str = "https://example.com/health";
    const NAS: &str = "http://192.168.0.253/";

    #[test]
    fn every_answer_is_reachable_with_its_status_and_the_redirect_is_not_followed() {
        for status in [200, 401, 400, 503, 302] {
            let fake = Fake::status(status);
            let reply = run(&fake, TargetScope::Public, PUBLIC, PUBLIC).unwrap();
            assert_eq!(reply.status, status);
            assert!(!reply.challenge);
            // One request only: a 302 is not followed, and the body was not read.
            let sent = fake.sent.lock().unwrap();
            assert_eq!(sent.len(), 1, "status {status}");
            assert_eq!(sent[0], (PUBLIC.to_owned(), "*/*".to_owned()));
        }
    }

    #[test]
    fn a_lan_http_target_is_probed_in_clear() {
        let fake = Fake::status(200);
        let reply = run(&fake, TargetScope::Lan, NAS, NAS).unwrap();
        assert_eq!(reply.status, 200);
        assert_eq!(fake.sent.lock().unwrap()[0].0, NAS);
        // https on the LAN is accepted as well (the certificate stays verified by the client).
        let secure = "https://192.168.0.253:5001/";
        assert!(run(&Fake::status(200), TargetScope::Lan, secure, secure).is_ok());
    }

    #[test]
    fn a_public_target_cannot_use_http() {
        let fake = Fake::status(200);
        let url = "http://example.com/";
        assert_eq!(
            run(&fake, TargetScope::Public, url, url).err(),
            Some(NetError::ForbiddenUrl(UrlPolicyError::Scheme))
        );
        assert!(fake.sent.lock().unwrap().is_empty());
    }

    #[test]
    fn a_url_that_differs_from_the_stored_one_is_refused_before_any_send() {
        let fake = Fake::status(200);
        assert_eq!(
            run(&fake, TargetScope::Lan, NAS, "http://192.168.0.254/").err(),
            Some(NetError::ForbiddenAddress)
        );
        assert_eq!(
            run(&fake, TargetScope::Lan, NAS, "http://192.168.0.253/admin").err(),
            Some(NetError::ForbiddenAddress)
        );
        assert!(fake.sent.lock().unwrap().is_empty());
    }

    #[test]
    fn the_lan_policy_still_applies() {
        let fake = Fake::status(200);
        for url in [
            "http://127.0.0.1/",
            "http://169.254.1.1/",
            "http://example.com/",
            "http://8.8.8.8/",
            "http://192.168.0.253:9100/",
        ] {
            assert!(
                run(&fake, TargetScope::Lan, url, url).is_err(),
                "{url} must be refused"
            );
        }
        assert!(fake.sent.lock().unwrap().is_empty());
    }

    #[test]
    fn transport_errors_are_passed_on() {
        for error in [NetError::Tls, NetError::Refused, NetError::Timeout] {
            let fake = Fake::failing(error.clone());
            assert_eq!(
                run(&fake, TargetScope::Public, PUBLIC, PUBLIC).err(),
                Some(error)
            );
        }
    }

    #[test]
    fn a_challenge_is_flagged_and_retry_after_bounded() {
        let mut fake = Fake::status(403);
        fake.server = Some("cloudflare");
        fake.content_type = Some("text/html; charset=utf-8");
        assert!(
            run(&fake, TargetScope::Public, PUBLIC, PUBLIC)
                .unwrap()
                .challenge
        );

        let mut fake = Fake::status(200);
        fake.cf_mitigated = Some("challenge");
        assert!(
            run(&fake, TargetScope::Public, PUBLIC, PUBLIC)
                .unwrap()
                .challenge
        );

        let mut fake = Fake::status(429);
        fake.retry_after = Some("120");
        let reply = run(&fake, TargetScope::Public, PUBLIC, PUBLIC).unwrap();
        assert!(!reply.challenge);
        assert_eq!(reply.retry_after_ms, Some(120_000));
    }
}
