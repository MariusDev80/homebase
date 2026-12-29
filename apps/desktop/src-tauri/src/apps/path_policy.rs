//! Pure path policy of the app launcher (spec app-launchers §5.2). Nothing here touches the disk:
//! `check_picked` runs before Homebase opens anything, the other functions work on values the
//! caller has read.

use crate::data::validate::has_hidden_char;
use serde::Serialize;
use std::path::Path;

pub const MAX_PATH_UNITS: usize = 1024;
/// Shortest valid canonical path: `C:\a.exe`.
const MIN_PATH_UNITS: usize = 8;
const MAX_LABEL_UNITS: usize = 80;
const DEFAULT_LABEL: &str = "Application";

// Win32 file attributes, written here (no windows-sys outside the task dialog module).
const ATTRIBUTE_DIRECTORY: u32 = 0x10;
const ATTRIBUTE_DEVICE: u32 = 0x40;
const ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
const ATTRIBUTE_OFFLINE: u32 = 0x1000;
const ATTRIBUTE_RECALL_ON_OPEN: u32 = 0x4_0000;
const ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x40_0000;

/// Why a file cannot be used as a launcher (`unsupported_file.reason`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Unsupported {
    Extension,
    Network,
    Path,
    Link,
    NotAFile,
    Empty,
    Offline,
}

/// First checks on the path returned by the picker, BEFORE any disk access by Homebase: valid
/// text, no network path (Homebase never opens it), a `X:\` prefix, then the lexical checks.
pub fn check_picked(raw: &Path) -> Result<(), Unsupported> {
    let text = raw.to_str().ok_or(Unsupported::Path)?;
    if text.starts_with("\\\\") || text.starts_with("//") {
        return Err(Unsupported::Network);
    }
    if !has_drive_prefix(text) {
        return Err(Unsupported::Path);
    }
    check_lexical(text)
}

/// Turns the canonical path (`\\?\X:\…`, as `fs::canonicalize` returns it) into the stored form
/// `X:\…`. Network and device forms are refused.
pub fn strip_canonical(canonical: &Path) -> Result<String, Unsupported> {
    let text = canonical.to_str().ok_or(Unsupported::Path)?;
    let plain = if let Some(rest) = text.strip_prefix("\\\\?\\") {
        if rest
            .get(..4)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("UNC\\"))
        {
            return Err(Unsupported::Network);
        }
        rest
    } else if text.starts_with("\\\\.\\") {
        return Err(Unsupported::Path);
    } else if text.starts_with("\\\\") || text.starts_with("//") {
        return Err(Unsupported::Network);
    } else {
        text
    };
    if !has_drive_prefix(plain) {
        return Err(Unsupported::Path);
    }
    check_lexical(plain)?;
    Ok(plain.to_owned())
}

/// `X:\` with an ASCII letter.
fn has_drive_prefix(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'\\'
}

pub(crate) fn is_control(c: char) -> bool {
    matches!(c, '\u{0}'..='\u{1F}' | '\u{7F}'..='\u{9F}')
}

pub(crate) fn is_bidi(c: char) -> bool {
    matches!(
        c,
        '\u{61C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'
    )
}

/// Checks on a path that already starts with `X:\`: length, control and bidi characters, `/`,
/// alternate data streams, components ending in a dot or a space, then the `.exe` allowlist.
fn check_lexical(path: &str) -> Result<(), Unsupported> {
    let units = path.encode_utf16().count();
    if !(MIN_PATH_UNITS..=MAX_PATH_UNITS).contains(&units) {
        return Err(Unsupported::Path);
    }
    if path
        .chars()
        .any(|c| is_control(c) || is_bidi(c) || c == '/')
    {
        return Err(Unsupported::Path);
    }
    // The drive prefix is ASCII: byte 2 onwards is the rest of the path.
    if path[2..].contains(':') {
        return Err(Unsupported::Path);
    }
    if path
        .split('\\')
        .any(|part| part.ends_with('.') || part.ends_with(' '))
    {
        return Err(Unsupported::Path);
    }
    let name = path.rsplit('\\').next().unwrap_or("");
    match name.rsplit_once('.') {
        Some((_, ext)) if ext.eq_ignore_ascii_case("exe") => Ok(()),
        _ => Err(Unsupported::Extension),
    }
}

/// Attributes of the file (and its size), in this order: cloud placeholders, links (reparse
/// points, which include downloaded OneDrive files, A17), directories and devices, empty files.
pub fn check_attributes(attributes: u32, size: u64) -> Result<(), Unsupported> {
    if attributes & (ATTRIBUTE_OFFLINE | ATTRIBUTE_RECALL_ON_OPEN | ATTRIBUTE_RECALL_ON_DATA_ACCESS)
        != 0
    {
        return Err(Unsupported::Offline);
    }
    if attributes & ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(Unsupported::Link);
    }
    if attributes & (ATTRIBUTE_DIRECTORY | ATTRIBUTE_DEVICE) != 0 {
        return Err(Unsupported::NotAFile);
    }
    if size == 0 {
        return Err(Unsupported::Empty);
    }
    Ok(())
}

/// File name without its `.exe` extension, trimmed, cut to 80 UTF-16 units on a character
/// boundary, with the characters that `has_hidden_char` refuses removed; « Application » when
/// nothing is left.
pub fn default_label(path: &str) -> String {
    let name = path.rsplit(['\\', '/']).next().unwrap_or("");
    let stem = match name.rsplit_once('.') {
        Some((stem, ext)) if ext.eq_ignore_ascii_case("exe") => stem,
        _ => name,
    };
    let mut label = String::new();
    let mut units = 0;
    for c in stem
        .trim()
        .chars()
        .filter(|c| !has_hidden_char(c.encode_utf8(&mut [0; 4])))
    {
        units += c.len_utf16();
        if units > MAX_LABEL_UNITS {
            break;
        }
        label.push(c);
    }
    let label = label.trim();
    if label.is_empty() {
        DEFAULT_LABEL.to_owned()
    } else {
        label.to_owned()
    }
}

/// `true` when the `Zone.Identifier` stream carries `ZoneId=<n>` with `n >= 3` (Internet or
/// restricted zone). Any other shape is `false`.
pub fn is_from_internet(zone_identifier: &str) -> bool {
    zone_identifier.lines().any(|line| {
        let Some((key, value)) = line.split_once('=') else {
            return false;
        };
        key.trim().eq_ignore_ascii_case("zoneid")
            && value.trim().parse::<u32>().is_ok_and(|zone| zone >= 3)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picked(text: &str) -> Result<(), Unsupported> {
        check_picked(Path::new(text))
    }

    fn canonical(text: &str) -> Result<String, Unsupported> {
        strip_canonical(Path::new(text))
    }

    #[test]
    fn plain_local_exe_paths_are_accepted() {
        for ok in [r"C:\Program Files\X\x.exe", r"d:\a\X.EXE", r"C:\a.exe"] {
            assert_eq!(picked(ok), Ok(()), "{ok}");
            assert_eq!(canonical(ok), Ok(ok.to_owned()), "{ok}");
        }
    }

    #[test]
    fn network_forms_are_refused_as_network() {
        for bad in [r"\\srv\s\x.exe", "//srv/s/x.exe"] {
            assert_eq!(picked(bad), Err(Unsupported::Network), "{bad}");
        }
        assert_eq!(canonical(r"\\?\UNC\srv\s\x.exe"), Err(Unsupported::Network));
        assert_eq!(canonical(r"\\?\unc\srv\s\x.exe"), Err(Unsupported::Network));
        assert_eq!(canonical(r"\\srv\s\x.exe"), Err(Unsupported::Network));
        // Byte 4 falls inside a multibyte character: no panic.
        assert_eq!(
            canonical("\\\\?\\abc\u{20AC}\\x.exe"),
            Err(Unsupported::Path)
        );
    }

    #[test]
    fn device_and_relative_forms_are_refused_as_path() {
        assert_eq!(
            canonical(r"\\?\Volume{12345678-1234-1234-1234-123456789abc}\x.exe"),
            Err(Unsupported::Path)
        );
        assert_eq!(canonical(r"\\.\pipe\x"), Err(Unsupported::Path));
        for bad in ["x.exe", r"C:x.exe", r"\a\x.exe", ""] {
            assert_eq!(picked(bad), Err(Unsupported::Path), "{bad:?}");
            assert_eq!(canonical(bad), Err(Unsupported::Path), "{bad:?}");
        }
    }

    #[test]
    fn lexical_traps_are_refused_as_path() {
        let long = format!(r"C:\{}.exe", "a".repeat(1018));
        assert_eq!(long.encode_utf16().count(), 1025);
        let at_limit = format!(r"C:\{}.exe", "a".repeat(1017));
        assert_eq!(at_limit.encode_utf16().count(), 1024);
        assert_eq!(picked(&at_limit), Ok(()));
        for bad in [
            r"C:\a\x.exe:flux",
            r"C:\a.\x.exe",
            r"C:\a \x.exe",
            r"C:\a\x.exe ",
            "C:\\a\\\u{202E}gnp.exe",
            "C:\\a\\x\u{7}.exe",
            "C:\\a\\x\u{85}.exe",
            "C:\\a\\x\u{200F}.exe",
            "C:\\a\\x\u{2066}.exe",
            "C:\\a\\x\u{61C}.exe",
            "C:\\a/x.exe",
            r"C:\..\x.exe",
            long.as_str(),
        ] {
            assert_eq!(picked(bad), Err(Unsupported::Path), "{bad:?}");
            assert_eq!(canonical(bad), Err(Unsupported::Path), "{bad:?}");
        }
    }

    #[test]
    fn only_exe_is_allowed() {
        for ext in [
            "bat",
            "cmd",
            "ps1",
            "vbs",
            "vbe",
            "js",
            "jse",
            "wsf",
            "hta",
            "msi",
            "msc",
            "scr",
            "com",
            "pif",
            "cpl",
            "lnk",
            "url",
            "jar",
            "appref-ms",
            "exe.txt",
        ] {
            let path = format!(r"C:\a\x.{ext}");
            assert_eq!(picked(&path), Err(Unsupported::Extension), "{path}");
            assert_eq!(canonical(&path), Err(Unsupported::Extension), "{path}");
        }
        assert_eq!(picked(r"C:\a\exe"), Err(Unsupported::Extension));
        assert_eq!(picked(r"C:\a\x.ExE"), Ok(()));
    }

    #[test]
    fn strip_canonical_removes_the_verbatim_prefix() {
        assert_eq!(canonical(r"\\?\C:\a\x.exe"), Ok(r"C:\a\x.exe".to_owned()));
        assert_eq!(canonical(r"\\?\C:\a\x.bat"), Err(Unsupported::Extension));
        assert_eq!(canonical(r"\\?\C:\a\x.exe:s"), Err(Unsupported::Path));
    }

    #[test]
    fn attributes_give_their_reason_in_order() {
        const DIR: u32 = 0x10;
        const DEVICE: u32 = 0x40;
        const REPARSE: u32 = 0x400;
        const OFFLINE: u32 = 0x1000;
        const RECALL_OPEN: u32 = 0x40000;
        const RECALL_DATA: u32 = 0x400000;
        assert_eq!(check_attributes(0x20, 10), Ok(()));
        assert_eq!(check_attributes(0, 1), Ok(()));
        assert_eq!(check_attributes(OFFLINE, 10), Err(Unsupported::Offline));
        assert_eq!(check_attributes(RECALL_OPEN, 10), Err(Unsupported::Offline));
        assert_eq!(check_attributes(RECALL_DATA, 10), Err(Unsupported::Offline));
        assert_eq!(check_attributes(REPARSE, 10), Err(Unsupported::Link));
        assert_eq!(
            check_attributes(REPARSE | OFFLINE, 10),
            Err(Unsupported::Offline)
        );
        assert_eq!(
            check_attributes(REPARSE | RECALL_DATA, 10),
            Err(Unsupported::Offline)
        );
        assert_eq!(check_attributes(DIR, 10), Err(Unsupported::NotAFile));
        assert_eq!(check_attributes(DEVICE, 10), Err(Unsupported::NotAFile));
        assert_eq!(check_attributes(REPARSE | DIR, 10), Err(Unsupported::Link));
        assert_eq!(check_attributes(0x20, 0), Err(Unsupported::Empty));
    }

    #[test]
    fn zone_identifier_is_read_leniently() {
        assert!(is_from_internet("[ZoneTransfer]\r\nZoneId=3\r\n"));
        assert!(is_from_internet(" zoneid = 4 "));
        assert!(is_from_internet("ZoneId=3"));
        assert!(!is_from_internet("[ZoneTransfer]\nZoneId=2"));
        assert!(!is_from_internet(""));
        assert!(!is_from_internet("anything at all"));
        assert!(!is_from_internet("ZoneId=abc"));
        assert!(!is_from_internet("ZoneId=-3"));
    }

    #[test]
    fn default_label_is_the_file_stem() {
        assert_eq!(default_label(r"C:\Program Files\X\Notepad.exe"), "Notepad");
        assert_eq!(default_label(r"C:\a\app.v2.EXE"), "app.v2");
        assert_eq!(default_label(r"C:\a\ .exe"), "Application");
        assert_eq!(default_label(r"C:\a\.exe"), "Application");
        assert_eq!(default_label(""), "Application");
        assert_eq!(default_label("C:\\a\\a\u{200B}b\u{202E}.exe"), "ab");
        assert_eq!(default_label("C:\\a\\\u{200B}.exe"), "Application");
    }

    #[test]
    fn default_label_is_cut_at_80_units_on_a_character_boundary() {
        let long = format!(r"C:\a\{}.exe", "x".repeat(200));
        assert_eq!(default_label(&long).encode_utf16().count(), 80);
        // Astral characters take two UTF-16 units: 41 of them would be 82 units.
        let astral = format!(r"C:\a\{}.exe", "\u{1F600}".repeat(41));
        let label = default_label(&astral);
        assert_eq!(label.chars().count(), 40);
        assert_eq!(label.encode_utf16().count(), 80);
        // A cut that would leave a trailing space does not keep it.
        let spaced = format!(r"C:\a\{} {}.exe", "y".repeat(79), "z".repeat(10));
        assert_eq!(default_label(&spaced), "y".repeat(79));
    }
}
