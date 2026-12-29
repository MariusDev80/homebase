//! Consent seal (spec app-launchers §5.7, A11): an HMAC-SHA256 over what the user consented to,
//! under the per-installation key. A row whose seal does not verify is « to confirm ».

use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};

type HmacSha256 = Hmac<Sha256>;

const DOMAIN: &[u8] = b"homebase/app-launcher/v1\0";

fn length_prefixed(out: &mut Vec<u8>, text: &str) {
    let len = u32::try_from(text.len()).unwrap_or(u32::MAX);
    out.extend_from_slice(&len.to_le_bytes());
    out.extend_from_slice(text.as_bytes());
}

/// Unambiguous encoding: domain tag, length-prefixed id and path, size, write time, then a flag
/// and the SHA-256 of the icon when there is one. Neither the label nor the instants are sealed.
fn message(id: &str, path: &str, size: u64, write_time: u64, icon_png: Option<&[u8]>) -> Vec<u8> {
    let mut out = Vec::with_capacity(DOMAIN.len() + 4 + id.len() + 4 + path.len() + 8 + 8 + 33);
    out.extend_from_slice(DOMAIN);
    length_prefixed(&mut out, id);
    length_prefixed(&mut out, path);
    out.extend_from_slice(&size.to_le_bytes());
    out.extend_from_slice(&write_time.to_le_bytes());
    match icon_png {
        None => out.push(0),
        Some(icon) => {
            out.push(1);
            out.extend_from_slice(&Sha256::digest(icon));
        }
    }
    out
}

fn mac_of(key: &[u8; 16], message: &[u8]) -> Option<HmacSha256> {
    let mut mac = HmacSha256::new_from_slice(key).ok()?;
    mac.update(message);
    Some(mac)
}

fn to_hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(char::from(DIGITS[usize::from(byte >> 4)]));
        out.push(char::from(DIGITS[usize::from(byte & 0x0F)]));
    }
    out
}

/// Lowercase hexadecimal only, like the column's `CHECK`.
fn from_hex(text: &str) -> Option<Vec<u8>> {
    let digit = |b: u8| match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        _ => None,
    };
    let bytes = text.as_bytes();
    if !bytes.len().is_multiple_of(2) {
        return None;
    }
    bytes
        .chunks(2)
        .map(|pair| Some(digit(pair[0])? << 4 | digit(pair[1])?))
        .collect()
}

/// 64 lowercase hexadecimal characters. (HMAC accepts any key length, so the empty string below
/// is unreachable; it can neither verify nor satisfy the column's `CHECK`.)
pub(crate) fn consent_mac(
    key: &[u8; 16],
    id: &str,
    path: &str,
    size: u64,
    write_time: u64,
    icon_png: Option<&[u8]>,
) -> String {
    mac_of(key, &message(id, path, size, write_time, icon_png))
        .map(|mac| to_hex(&mac.finalize().into_bytes()))
        .unwrap_or_default()
}

/// Constant-time comparison (`Mac::verify_slice`). Invalid hexadecimal is `false`.
pub(crate) fn verify_mac(
    key: &[u8; 16],
    id: &str,
    path: &str,
    size: u64,
    write_time: u64,
    icon_png: Option<&[u8]>,
    mac_hex: &str,
) -> bool {
    if mac_hex.len() != 64 {
        return false;
    }
    let Some(expected) = from_hex(mac_hex) else {
        return false;
    };
    mac_of(key, &message(id, path, size, write_time, icon_png))
        .is_some_and(|mac| mac.verify_slice(&expected).is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: [u8; 16] = [7; 16];
    const ID: &str = "00000000-0000-4000-8000-000000000001";
    const PATH: &str = r"C:\Program Files\X\x.exe";

    fn mac(icon: Option<&[u8]>) -> String {
        consent_mac(&KEY, ID, PATH, 1234, 567, icon)
    }

    fn verifies(
        mac: &str,
        id: &str,
        path: &str,
        size: u64,
        time: u64,
        icon: Option<&[u8]>,
    ) -> bool {
        verify_mac(&KEY, id, path, size, time, icon, mac)
    }

    #[test]
    fn the_mac_is_64_lowercase_hex_and_stable() {
        let a = mac(Some(b"icon"));
        assert_eq!(a.len(), 64);
        assert!(a
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
        assert_eq!(a, mac(Some(b"icon")));
        assert!(verifies(&a, ID, PATH, 1234, 567, Some(b"icon")));
    }

    #[test]
    fn every_sealed_field_matters() {
        let sealed = mac(Some(b"icon"));
        assert!(!verifies(
            &sealed,
            &ID.replace('1', "2"),
            PATH,
            1234,
            567,
            Some(b"icon")
        ));
        assert!(!verifies(
            &sealed,
            ID,
            r"C:\Program Files\X\y.exe",
            1234,
            567,
            Some(b"icon")
        ));
        assert!(!verifies(&sealed, ID, PATH, 1235, 567, Some(b"icon")));
        assert!(!verifies(&sealed, ID, PATH, 1234, 568, Some(b"icon")));
        assert!(!verifies(&sealed, ID, PATH, 1234, 567, Some(b"icoN")));
        assert!(!verifies(&sealed, ID, PATH, 1234, 567, None));
    }

    #[test]
    fn no_icon_and_an_empty_icon_differ() {
        let none = mac(None);
        let empty = mac(Some(b""));
        assert_ne!(none, empty);
        assert!(!verifies(&none, ID, PATH, 1234, 567, Some(b"")));
        assert!(!verifies(&empty, ID, PATH, 1234, 567, None));
    }

    #[test]
    fn another_key_does_not_verify() {
        let sealed = mac(None);
        assert!(!verify_mac(&[8; 16], ID, PATH, 1234, 567, None, &sealed));
    }

    #[test]
    fn fields_cannot_be_shifted_into_each_other() {
        let a = consent_mac(&KEY, "ab", "c", 1, 2, None);
        let b = consent_mac(&KEY, "a", "bc", 1, 2, None);
        assert_ne!(a, b);
    }

    #[test]
    fn invalid_hex_is_false() {
        let sealed = mac(None);
        assert!(!verifies("", ID, PATH, 1234, 567, None));
        assert!(!verifies(&sealed[..63], ID, PATH, 1234, 567, None));
        assert!(!verifies(&format!("{sealed}0"), ID, PATH, 1234, 567, None));
        assert!(!verifies(&sealed.to_uppercase(), ID, PATH, 1234, 567, None));
        assert!(!verifies(&"zz".repeat(32), ID, PATH, 1234, 567, None));
        assert!(!verifies(&"0".repeat(64), ID, PATH, 1234, 567, None));
    }

    #[test]
    fn hex_round_trips() {
        assert_eq!(to_hex(&[0x00, 0xAB, 0xFF]), "00abff");
        assert_eq!(from_hex("00abff"), Some(vec![0x00, 0xAB, 0xFF]));
        assert_eq!(from_hex("0g"), None);
        assert_eq!(from_hex("abc"), None);
    }
}
