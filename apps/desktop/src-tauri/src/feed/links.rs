//! Link rule (spec http-client §9.3). Pure: a link that reaches the front must be safe to open
//! with one click.

use crate::net::url_policy::{check_link_url, parse_target_url, URL_MAX_LEN};
use feed_rs::model::Link;
use reqwest::Url;

/// Resolve `raw` against the final URL of the feed, then accept only `http`/`https` URLs without
/// credentials, within 2048 characters, whose host is a public name or a public literal IP
/// (never `localhost`, a single-label name, or a private, loopback or link-local address).
pub fn resolve_link(base: &Url, raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() || raw.chars().count() > URL_MAX_LEN {
        return None;
    }
    let joined = base.join(raw).ok()?;
    let url = parse_target_url(joined.as_str()).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    check_link_url(&url).ok()?;
    Some(url.into())
}

fn is_alternate(link: &Link) -> bool {
    matches!(link.rel.as_deref(), None | Some("alternate"))
}

/// Entry URL: first link of `rel` absent or `alternate`, otherwise the first link (S8). The
/// chosen link is the only one tried: an unsafe link gives `None`.
pub fn entry_url(base: &Url, links: &[Link]) -> Option<String> {
    let link = links.iter().find(|l| is_alternate(l)).or(links.first())?;
    resolve_link(base, &link.href)
}

/// Site URL of the feed: first link of `rel` absent or `alternate`.
pub fn site_url(base: &Url, links: &[Link]) -> Option<String> {
    let link = links.iter().find(|l| is_alternate(l))?;
    resolve_link(base, &link.href)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> Url {
        Url::parse("https://example.com/feeds/main.xml").unwrap()
    }

    fn link(href: &str, rel: Option<&str>) -> Link {
        Link {
            href: href.to_owned(),
            rel: rel.map(str::to_owned),
            target: None,
            media_type: None,
            href_lang: None,
            title: None,
            length: None,
        }
    }

    #[test]
    fn relative_links_resolve_against_the_final_url() {
        assert_eq!(
            resolve_link(&base(), "/a/b?x=1#frag").as_deref(),
            Some("https://example.com/a/b?x=1")
        );
        assert_eq!(
            resolve_link(&base(), "post-1").as_deref(),
            Some("https://example.com/feeds/post-1")
        );
        assert_eq!(
            resolve_link(&base(), "//other.example.org/x").as_deref(),
            Some("https://other.example.org/x")
        );
    }

    #[test]
    fn http_and_https_are_accepted() {
        assert_eq!(
            resolve_link(&base(), "http://example.org/p").as_deref(),
            Some("http://example.org/p")
        );
    }

    #[test]
    fn dangerous_or_unusual_schemes_are_refused() {
        for raw in [
            "javascript:alert(1)",
            "JaVaScRiPt:alert(1)",
            "data:text/html,<b>x</b>",
            "file:///C:/Windows/win.ini",
            "mailto:a@example.com",
            "ftp://example.com/x",
            "",
            "   ",
        ] {
            assert_eq!(resolve_link(&base(), raw), None, "{raw}");
        }
    }

    #[test]
    fn credentials_and_long_urls_are_refused() {
        assert_eq!(resolve_link(&base(), "https://user:pw@example.org/"), None);
        assert_eq!(resolve_link(&base(), "https://user@example.org/"), None);
        let long = format!("https://example.org/{}", "a".repeat(2100));
        assert_eq!(resolve_link(&base(), &long), None);
    }

    #[test]
    fn local_targets_are_refused() {
        for raw in [
            "http://192.168.1.1/",
            "https://10.0.0.1/admin",
            "http://127.0.0.1:8080/",
            "http://[::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://169.254.169.254/",
            "http://localhost/",
            "http://app.localhost/",
            "http://router/",
            "http://2130706433/",
        ] {
            assert_eq!(resolve_link(&base(), raw), None, "{raw}");
        }
        assert_eq!(
            resolve_link(&base(), "http://93.184.216.34/").as_deref(),
            Some("http://93.184.216.34/")
        );
    }

    #[test]
    fn entry_url_prefers_alternate_then_first_link() {
        let links = [
            link("https://example.com/self", Some("self")),
            link("https://example.com/alt", Some("alternate")),
        ];
        assert_eq!(
            entry_url(&base(), &links).as_deref(),
            Some("https://example.com/alt")
        );
        let links = [
            link("https://example.com/self", Some("self")),
            link("https://example.com/other", Some("enclosure")),
        ];
        assert_eq!(
            entry_url(&base(), &links).as_deref(),
            Some("https://example.com/self")
        );
        let links = [link("https://example.com/plain", None)];
        assert_eq!(
            entry_url(&base(), &links).as_deref(),
            Some("https://example.com/plain")
        );
        assert_eq!(entry_url(&base(), &[]), None);
    }

    #[test]
    fn site_url_needs_an_alternate_link() {
        let links = [link("https://example.com/feed", Some("self"))];
        assert_eq!(site_url(&base(), &links), None);
        let links = [
            link("https://example.com/feed", Some("self")),
            link("/", None),
        ];
        assert_eq!(
            site_url(&base(), &links).as_deref(),
            Some("https://example.com/")
        );
    }
}
