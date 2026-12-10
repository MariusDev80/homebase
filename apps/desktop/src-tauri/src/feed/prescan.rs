//! XML pre-scan (spec http-client §9.2, F8): a streaming pass with `quick_xml::Reader`, without
//! building a tree, that bounds depth, element count and attributes and refuses entity
//! declarations before `feed-rs` ever sees the document.

use super::InvalidFeed;
use quick_xml::encoding::DecodingReader;
use quick_xml::events::Event;
use quick_xml::Reader;

pub const MAX_DEPTH: usize = 64;
pub const MAX_ELEMENTS: usize = 100_000;
pub const MAX_ATTRIBUTES: usize = 64;
/// Size of the prefix buffer of `quick_xml::encoding::DecodingReader`.
const DECL_PREFIX_BYTES: u64 = 64;

pub fn prescan(xml: &[u8]) -> Result<(), InvalidFeed> {
    // Same decoding as feed-rs: the declared encoding (ISO-8859-1, windows-1252…) is applied, and
    // octets invalid in it are a syntax error.
    let mut reader = Reader::from_reader(DecodingReader::new(xml));
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut elements = 0usize;
    // Still true while only blank text (ASCII whitespace) precedes the current event.
    let mut pristine = true;
    loop {
        buf.clear();
        let event = reader.read_event_into(&mut buf).map_err(|_| InvalidFeed)?;
        let before = pristine;
        pristine = before
            && matches!(&event, Event::Text(t) if t.as_ref().bytes().all(|b| matches!(b, b' ' | b'\t' | b'\r' | b'\n')));
        match event {
            Event::Start(ref e) | Event::Empty(ref e) => {
                elements += 1;
                let is_start = matches!(event, Event::Start(_));
                // An empty element still sits one level below its parent.
                if elements > MAX_ELEMENTS || depth + 1 > MAX_DEPTH {
                    return Err(InvalidFeed);
                }
                let mut attributes = e.attributes();
                attributes.with_checks(false);
                let mut count = 0usize;
                for attribute in attributes {
                    attribute.map_err(|_| InvalidFeed)?;
                    count += 1;
                    if count > MAX_ATTRIBUTES {
                        return Err(InvalidFeed);
                    }
                }
                if is_start {
                    depth += 1;
                }
            }
            Event::Decl(ref d) => {
                // `DecodingReader::set_encoding` panics once its 64-byte prefix buffer is drained,
                // and feed-rs calls it on every declaration: only a declaration preceded by blank
                // text alone, and ending within the prefix, is allowed.
                if !before || reader.buffer_position() > DECL_PREFIX_BYTES {
                    return Err(InvalidFeed);
                }
                if let Some(encoding) = d.encoder() {
                    reader.get_mut().set_encoding(encoding);
                }
            }
            Event::End(_) => depth = depth.saturating_sub(1),
            // An internal subset (`[`) can declare entities: refused. A plain external
            // DOCTYPE (RSS 0.91 Netscape) is accepted.
            Event::DocType(ref d) if d.as_ref().contains('[') => return Err(InvalidFeed),
            Event::Eof => return Ok(()),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    fn nested(levels: usize) -> Vec<u8> {
        let mut s = "<a>".repeat(levels);
        s.push_str(&"</a>".repeat(levels));
        s.into_bytes()
    }

    #[test]
    fn depth_64_is_accepted_and_65_refused() {
        assert_eq!(prescan(&nested(64)), Ok(()));
        assert_eq!(prescan(&nested(65)), Err(InvalidFeed));
    }

    #[test]
    fn very_deep_documents_are_refused_early() {
        assert_eq!(prescan(&nested(10_000)), Err(InvalidFeed));
    }

    #[test]
    fn element_count_is_bounded() {
        let ok = format!("<r>{}</r>", "<i/>".repeat(99_999));
        assert_eq!(prescan(ok.as_bytes()), Ok(()));
        let too_many = format!("<r>{}</r>", "<i/>".repeat(100_000));
        assert_eq!(prescan(too_many.as_bytes()), Err(InvalidFeed));
    }

    #[test]
    fn attribute_count_is_bounded() {
        let attrs = |n: usize| (0..n).map(|i| format!(" a{i}=\"x\"")).collect::<String>();
        assert_eq!(prescan(format!("<r{}/>", attrs(64)).as_bytes()), Ok(()));
        assert_eq!(
            prescan(format!("<r{}/>", attrs(65)).as_bytes()),
            Err(InvalidFeed)
        );
        assert_eq!(
            prescan(format!("<r{}/>", attrs(10_000)).as_bytes()),
            Err(InvalidFeed)
        );
    }

    #[test]
    fn internal_dtd_is_refused_quickly() {
        let lol = r#"<?xml version="1.0"?>
<!DOCTYPE lolz [
<!ENTITY lol "lol">
<!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
<!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">
]>
<rss version="2.0"><channel><title>&lol3;</title></channel></rss>"#;
        let start = Instant::now();
        assert_eq!(prescan(lol.as_bytes()), Err(InvalidFeed));
        assert!(start.elapsed().as_millis() < 100);
    }

    #[test]
    fn external_netscape_doctype_is_accepted() {
        let doc = r#"<?xml version="1.0"?>
<!DOCTYPE rss PUBLIC "-//Netscape Communications//DTD RSS 0.91//EN" "http://my.netscape.com/publish/formats/rss-0.91.dtd">
<rss version="0.91"><channel><title>t</title></channel></rss>"#;
        assert_eq!(prescan(doc.as_bytes()), Ok(()));
    }

    #[test]
    fn syntax_errors_are_refused() {
        assert_eq!(prescan(b"<a><b></a>"), Err(InvalidFeed));
        assert_eq!(prescan(b"<a attr=></a>"), Err(InvalidFeed));
    }
}
