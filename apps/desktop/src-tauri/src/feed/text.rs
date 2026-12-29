//! Text cleaning (spec http-client §9.4). Pure; reused by the Minecraft probe (OH5).
//! The front never uses `innerHTML`: everything leaving here is plain text.

const SUPPRESSED: &[&str] = &[
    "script", "style", "template", "noscript", "iframe", "object", "svg", "math",
];
const BLOCKS: &[&str] = &[
    "br", "p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6",
];
/// Longest entity body looked at after `&` (`#x10FFFF` is 8, plus slack for leading zeros).
const ENTITY_LOOKAHEAD: usize = 12;
const WORD_BREAK_WINDOW: usize = 20;

const ENTITIES: &[(&str, char)] = &[
    ("amp", '&'),
    ("lt", '<'),
    ("gt", '>'),
    ("quot", '"'),
    ("apos", '\''),
    ("nbsp", '\u{a0}'),
    ("eacute", 'é'),
    ("egrave", 'è'),
    ("ecirc", 'ê'),
    ("agrave", 'à'),
    ("acirc", 'â'),
    ("ccedil", 'ç'),
    ("ocirc", 'ô'),
    ("ucirc", 'û'),
    ("ugrave", 'ù'),
    ("icirc", 'î'),
    ("iuml", 'ï'),
    ("euml", 'ë'),
    ("rsquo", '\u{2019}'),
    ("lsquo", '\u{2018}'),
    ("ldquo", '\u{201c}'),
    ("rdquo", '\u{201d}'),
    ("laquo", '«'),
    ("raquo", '»'),
    ("hellip", '…'),
    ("mdash", '—'),
    ("ndash", '–'),
    ("euro", '€'),
    ("copy", '©'),
    ("reg", '®'),
    ("trade", '™'),
    ("deg", '°'),
    ("middot", '·'),
    ("bull", '•'),
];

fn decode_entity(body: &str) -> Option<char> {
    if let Some(num) = body.strip_prefix('#') {
        let (digits, radix) = match num.strip_prefix(['x', 'X']) {
            Some(hex) => (hex, 16),
            None => (num, 10),
        };
        if digits.is_empty() || !digits.chars().all(|c| c.is_digit(radix)) {
            return None;
        }
        let value = u32::from_str_radix(digits, radix).unwrap_or(u32::MAX);
        return Some(match char::from_u32(value) {
            Some(c) if value != 0 && matches!(c, '\t' | '\n' | '\r' | '\u{b}' | '\u{c}') => ' ',
            Some(c) if value != 0 => c,
            _ => '\u{FFFD}',
        });
    }
    ENTITIES.iter().find(|(n, _)| *n == body).map(|(_, c)| *c)
}

/// Index just after the end of the tag that starts at `start` (`<`). Quoted attribute values may
/// contain `>`; a tag never closed runs to the end of the text.
fn tag_end(bytes: &[u8], start: usize) -> usize {
    if bytes[start..].starts_with(b"<!--") {
        return find(bytes, start + 4, b"-->").map_or(bytes.len(), |i| i + 3);
    }
    let mut quote: Option<u8> = None;
    let mut i = start + 1;
    while i < bytes.len() {
        let b = bytes[i];
        match quote {
            Some(q) if b == q => quote = None,
            Some(_) => {}
            None if b == b'"' || b == b'\'' => quote = Some(b),
            None if b == b'>' => return i + 1,
            None => {}
        }
        i += 1;
    }
    bytes.len()
}

fn find(haystack: &[u8], from: usize, needle: &[u8]) -> Option<usize> {
    haystack
        .get(from..)?
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|i| i + from)
}

/// Index of the next `</name` (ASCII case-insensitive) at or after `from`.
fn find_close(bytes: &[u8], from: usize, name: &str) -> Option<usize> {
    let n = name.as_bytes();
    let mut i = from;
    while i + 2 + n.len() <= bytes.len() {
        if bytes[i] == b'<'
            && bytes[i + 1] == b'/'
            && bytes[i + 2..i + 2 + n.len()].eq_ignore_ascii_case(n)
        {
            return Some(i);
        }
        i += 1;
    }
    None
}

/// Single pass, no recursion: strips tags (and the content of dangerous elements), decodes the
/// entities of the closed table, turns block tags and ASCII line breaks into spaces. Output is
/// text, never markup: a decoded `&lt;` is not re-read as a tag.
pub(crate) fn html_to_text(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len().min(4096));
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'<' => {
                let end = tag_end(bytes, i);
                let closing = bytes.get(i + 1) == Some(&b'/');
                let name_start = i + 1 + usize::from(closing);
                let name_len = bytes[name_start.min(end)..end]
                    .iter()
                    .take_while(|b| b.is_ascii_alphanumeric())
                    .count();
                let name =
                    input[name_start.min(end)..name_start.min(end) + name_len].to_ascii_lowercase();
                let self_closing = end >= 2 && bytes[end - 1] == b'>' && bytes[end - 2] == b'/';
                i = end;
                if !closing && !self_closing && SUPPRESSED.contains(&name.as_str()) {
                    i = find_close(bytes, i, &name).map_or(bytes.len(), |c| tag_end(bytes, c));
                    out.push(' ');
                } else if BLOCKS.contains(&name.as_str()) {
                    out.push(' ');
                }
            }
            b'&' => {
                let rest = &input[i + 1..];
                let decoded = rest
                    .char_indices()
                    .take(ENTITY_LOOKAHEAD + 1)
                    .find(|(_, c)| *c == ';')
                    .and_then(|(semi, _)| decode_entity(&rest[..semi]).map(|c| (c, semi)));
                match decoded {
                    Some((c, semi)) => {
                        out.push(c);
                        i += semi + 2;
                    }
                    None => {
                        out.push('&');
                        i += 1;
                    }
                }
            }
            b'\t' | b'\n' | b'\r' | 0x0b | 0x0c => {
                out.push(' ');
                i += 1;
            }
            _ => {
                // Copy a run of plain text up to the next special byte (UTF-8 safe: the
                // specials are ASCII).
                let run = bytes[i..]
                    .iter()
                    .position(|b| matches!(b, b'<' | b'&' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c))
                    .unwrap_or(bytes.len() - i);
                out.push_str(&input[i..i + run]);
                i += run;
            }
        }
    }
    out
}

pub(crate) fn is_removed(c: char) -> bool {
    c.is_control()
        || matches!(
            c,
            '\u{202a}'..='\u{202e}'
                | '\u{2066}'..='\u{2069}'
                | '\u{200b}'..='\u{200f}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{feff}'
                | '\u{061c}'
                | '\u{00ad}'
                | '\u{2060}'..='\u{2064}'
                | '\u{fff9}'..='\u{fffb}'
                | '\u{e0000}'..='\u{e007f}'
        )
}

/// Applied to every text field: removes control and bidirectional characters, collapses
/// whitespace, trims, and truncates to `max_chars` code points (ellipsis included), preferably
/// at a word boundary. Empty result: `None`.
pub(crate) fn clean_text(input: &str, max_chars: usize) -> Option<String> {
    let mut out = String::with_capacity(input.len().min(max_chars.saturating_mul(4)));
    let mut count = 0usize;
    let mut pending_space = false;
    for c in input.chars().filter(|c| !is_removed(*c)) {
        if c.is_whitespace() {
            pending_space = count > 0;
            continue;
        }
        if pending_space {
            out.push(' ');
            count += 1;
            pending_space = false;
        }
        out.push(c);
        count += 1;
        // Enough to know the text is too long; the rest would be discarded anyway.
        if count > max_chars.saturating_add(1) && count > max_chars.max(1).saturating_mul(4) {
            break;
        }
    }
    if out.is_empty() || max_chars == 0 {
        return None;
    }
    if count <= max_chars {
        return Some(out);
    }
    let keep = max_chars - 1;
    let prefix: Vec<char> = out.chars().take(keep).collect();
    let cut = prefix
        .iter()
        .rposition(|c| *c == ' ')
        .filter(|pos| *pos > 0 && keep - pos <= WORD_BREAK_WINDOW)
        .unwrap_or(keep);
    let mut truncated: String = prefix[..cut].iter().collect();
    truncated.truncate(truncated.trim_end().len());
    truncated.push('…');
    Some(truncated)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(input: &str) -> String {
        clean_text(&html_to_text(input), 1000).unwrap_or_default()
    }

    #[test]
    fn blocks_become_spaces() {
        assert_eq!(text("<p>a</p><p>b</p>"), "a b");
        assert_eq!(text("a<br/>b<BR>c"), "a b c");
    }

    #[test]
    fn entities_are_decoded() {
        assert_eq!(text("a&nbsp;b&eacute;"), "a bé");
        assert_eq!(text("&amp;&lt;&gt;&quot;&apos;"), "&<>\"'");
        assert_eq!(text("&#65;&#x42;&#X43;"), "ABC");
    }

    #[test]
    fn invalid_numeric_references_become_replacement_character() {
        assert_eq!(text("&#0;x"), "\u{FFFD}x");
        assert_eq!(text("&#xD800;x"), "\u{FFFD}x");
        assert_eq!(text("&#x110000;x"), "\u{FFFD}x");
        assert_eq!(text("&#99999999999;x"), "\u{FFFD}x");
    }

    #[test]
    fn unknown_or_malformed_entities_are_kept() {
        assert_eq!(text("&unknown;"), "&unknown;");
        assert_eq!(text("Tom & Jerry &"), "Tom & Jerry &");
        assert_eq!(text("&#;&#x;"), "&#;&#x;");
    }

    #[test]
    fn dangerous_elements_are_dropped_with_their_content() {
        assert_eq!(text("<script>x</script>y"), "y");
        assert_eq!(text("a<STYLE>p{}</STYLE>b"), "a b");
        assert_eq!(
            text("<svg><path d='x'/></svg>z<iframe src=a>t</iframe>"),
            "z"
        );
        assert_eq!(text("a<script>never closed"), "a");
    }

    #[test]
    fn unclosed_tag_is_removed_to_the_end() {
        assert_eq!(text("a<b"), "a");
        assert_eq!(text("a <img src=\"x"), "a");
    }

    #[test]
    fn escaped_markup_is_text_not_a_tag() {
        assert_eq!(text("&lt;b&gt;"), "<b>");
    }

    #[test]
    fn quoted_attribute_may_contain_a_closing_bracket() {
        assert_eq!(text("<a title=\"x>y\">link</a>"), "link");
        assert_eq!(text("a<!-- x > y -->b"), "ab");
    }

    #[test]
    fn invisible_formatting_characters_are_removed() {
        let input = "a\u{61C}b\u{AD}c\u{2060}d\u{2064}e\u{FFF9}f\u{FFFB}g\u{E0041}h\u{E007F}i";
        assert_eq!(clean_text(input, 100).as_deref(), Some("abcdefghi"));
    }

    #[test]
    fn numeric_references_to_ascii_whitespace_are_spaces() {
        assert_eq!(text("a&#10;b&#9;c&#13;d&#12;e&#11;f"), "a b c d e f");
        assert_eq!(text("a&#x0A;b"), "a b");
    }

    #[test]
    fn bidi_and_controls_are_removed() {
        assert_eq!(clean_text("\u{202E}abc", 100).as_deref(), Some("abc"));
        assert_eq!(
            clean_text("a\u{200B}b\u{FEFF}c\u{2066}d\u{2069}\u{0007}e\u{2028}", 100).as_deref(),
            Some("abcde")
        );
    }

    #[test]
    fn whitespace_is_collapsed_and_trimmed() {
        assert_eq!(
            clean_text("  a \u{a0}\u{3000} b  ", 100).as_deref(),
            Some("a b")
        );
        assert_eq!(clean_text(" \u{200B} ", 100), None);
        assert_eq!(clean_text("", 100), None);
    }

    #[test]
    fn truncation_counts_code_points_and_keeps_the_total_within_the_limit() {
        let long = "é".repeat(50);
        let cut = clean_text(&long, 10).unwrap();
        assert_eq!(cut.chars().count(), 10);
        assert!(cut.ends_with('…'));
        assert_eq!(
            clean_text("exactly ten", 11).as_deref(),
            Some("exactly ten")
        );
    }

    #[test]
    fn truncation_prefers_a_word_boundary_in_the_last_twenty_characters() {
        let input = "alpha beta gamma delta epsilon";
        // Limit 20: keeps 19 characters "alpha beta gamma de", cut at the last space.
        assert_eq!(clean_text(input, 20).as_deref(), Some("alpha beta gamma…"));
        // No space within the window: hard cut.
        let word = "x".repeat(40);
        assert_eq!(
            clean_text(&word, 10).unwrap(),
            format!("{}…", "x".repeat(9))
        );
    }

    #[test]
    fn emoji_are_not_split() {
        let cut = clean_text(&"😀".repeat(30), 5).unwrap();
        assert_eq!(cut, format!("{}…", "😀".repeat(4)));
    }
}
