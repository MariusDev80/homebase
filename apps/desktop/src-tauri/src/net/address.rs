//! Pure classification of IP addresses (spec http-client §6.1). Hand-written masks, no `is_global`.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AddressClass {
    Public,
    Lan,
    Forbidden,
}

/// `addr` is inside `base/prefix`.
const fn in_v4(addr: u32, base: [u8; 4], prefix: u32) -> bool {
    let base = u32::from_be_bytes(base);
    let mask = if prefix == 0 {
        0
    } else {
        u32::MAX << (32 - prefix)
    };
    addr & mask == base & mask
}

const FORBIDDEN_V4: [([u8; 4], u32); 11] = [
    ([0, 0, 0, 0], 8),       // "this network"
    ([127, 0, 0, 0], 8),     // loopback
    ([169, 254, 0, 0], 16),  // link-local, cloud metadata
    ([224, 0, 0, 0], 4),     // multicast
    ([240, 0, 0, 0], 4),     // reserved, broadcast
    ([192, 0, 0, 0], 24),    // IETF protocols
    ([192, 0, 2, 0], 24),    // documentation
    ([198, 51, 100, 0], 24), // documentation
    ([203, 0, 113, 0], 24),  // documentation
    ([192, 88, 99, 0], 24),  // 6to4 relay
    ([198, 18, 0, 0], 15),   // benchmarking
];

const LAN_V4: [([u8; 4], u32); 4] = [
    ([10, 0, 0, 0], 8),
    ([172, 16, 0, 0], 12),
    ([192, 168, 0, 0], 16),
    ([100, 64, 0, 0], 10), // CGNAT, Tailscale
];

pub fn classify_v4(ip: Ipv4Addr) -> AddressClass {
    let addr = u32::from(ip);
    if FORBIDDEN_V4
        .iter()
        .any(|(base, prefix)| in_v4(addr, *base, *prefix))
    {
        return AddressClass::Forbidden;
    }
    if LAN_V4
        .iter()
        .any(|(base, prefix)| in_v4(addr, *base, *prefix))
    {
        return AddressClass::Lan;
    }
    AddressClass::Public
}

/// `segments` starts with `base` on its first `bits` bits.
fn in_v6(segments: &[u16; 8], base: [u16; 8], bits: u32) -> bool {
    let value = u128::from_be_bytes(Ipv6Addr::from(*segments).octets());
    let base = u128::from_be_bytes(Ipv6Addr::from(base).octets());
    let mask = if bits == 0 {
        0
    } else {
        u128::MAX << (128 - bits)
    };
    value & mask == base & mask
}

fn v6(prefix: &[u16]) -> [u16; 8] {
    let mut out = [0u16; 8];
    out[..prefix.len()].copy_from_slice(prefix);
    out
}

/// Embedded IPv4 of the last 32 bits.
fn embedded_v4(ip: Ipv6Addr) -> Ipv4Addr {
    let o = ip.octets();
    Ipv4Addr::new(o[12], o[13], o[14], o[15])
}

pub fn classify_v6(ip: Ipv6Addr) -> AddressClass {
    use AddressClass::{Forbidden, Lan, Public};
    let s = ip.segments();
    if ip.is_unspecified() || ip.is_loopback() {
        return Forbidden;
    }
    // ::ffff:0:0/96 (IPv4-mapped): class of the embedded IPv4.
    if in_v6(&s, v6(&[0, 0, 0, 0, 0, 0xffff]), 96) {
        return classify_v4(embedded_v4(ip));
    }
    // ::/96 (IPv4-compatible, obsolete).
    if in_v6(&s, v6(&[]), 96) {
        return Forbidden;
    }
    // 64:ff9b::/96 (well-known NAT64): Public only toward a Public IPv4.
    if in_v6(&s, v6(&[0x64, 0xff9b]), 96) {
        return if classify_v4(embedded_v4(ip)) == Public {
            Public
        } else {
            Forbidden
        };
    }
    let forbidden_v6: [([u16; 8], u32); 8] = [
        (v6(&[0x64, 0xff9b, 1]), 48), // local NAT64
        (v6(&[0x100]), 64),           // discard-only
        (v6(&[0x2001]), 23),          // IETF protocols, Teredo
        (v6(&[0x2001, 0x0db8]), 32),  // documentation
        (v6(&[0x3fff]), 20),          // documentation
        (v6(&[0x2002]), 16),          // 6to4
        (v6(&[0x5f00]), 16),          // SRv6
        (v6(&[0xfe80]), 10),          // link-local
    ];
    if forbidden_v6
        .iter()
        .any(|(base, bits)| in_v6(&s, *base, *bits))
    {
        return Forbidden;
    }
    if in_v6(&s, v6(&[0xfc00]), 7) {
        return Lan; // ULA
    }
    if in_v6(&s, v6(&[0xfec0]), 10) || in_v6(&s, v6(&[0xff00]), 8) {
        return Forbidden; // site-local (obsolete), multicast
    }
    if in_v6(&s, v6(&[0x2000]), 3) {
        return Public;
    }
    Forbidden
}

pub fn classify(ip: IpAddr) -> AddressClass {
    match ip {
        IpAddr::V4(ip) => classify_v4(ip),
        IpAddr::V6(ip) => classify_v6(ip),
    }
}

#[cfg(test)]
mod tests {
    use super::AddressClass::{Forbidden, Lan, Public};
    use super::*;

    fn class(text: &str) -> AddressClass {
        classify(text.parse().unwrap_or_else(|_| panic!("bad vector {text}")))
    }

    #[test]
    fn ipv4_range_boundaries() {
        let vectors = [
            ("0.0.0.0", Forbidden),
            ("0.255.255.255", Forbidden),
            ("1.0.0.0", Public),
            ("8.8.8.8", Public),
            ("9.255.255.255", Public),
            ("10.0.0.0", Lan),
            ("10.255.255.255", Lan),
            ("11.0.0.0", Public),
            ("100.63.255.255", Public),
            ("100.64.0.0", Lan),
            ("100.127.255.255", Lan),
            ("100.128.0.0", Public),
            ("126.255.255.255", Public),
            ("127.0.0.1", Forbidden),
            ("127.255.255.255", Forbidden),
            ("128.0.0.0", Public),
            ("169.253.255.255", Public),
            ("169.254.0.0", Forbidden),
            ("169.254.169.254", Forbidden),
            ("169.255.0.0", Public),
            ("172.15.255.255", Public),
            ("172.16.0.0", Lan),
            ("172.31.255.255", Lan),
            ("172.32.0.0", Public),
            ("191.255.255.255", Public),
            ("192.0.0.0", Forbidden),
            ("192.0.0.255", Forbidden),
            ("192.0.1.0", Public),
            ("192.0.2.1", Forbidden),
            ("192.0.3.0", Public),
            ("192.88.98.255", Public),
            ("192.88.99.1", Forbidden),
            ("192.88.100.0", Public),
            ("192.167.255.255", Public),
            ("192.168.0.0", Lan),
            ("192.168.0.253", Lan),
            ("192.168.255.255", Lan),
            ("192.169.0.0", Public),
            ("198.17.255.255", Public),
            ("198.18.0.0", Forbidden),
            ("198.19.255.255", Forbidden),
            ("198.20.0.0", Public),
            ("198.51.99.255", Public),
            ("198.51.100.7", Forbidden),
            ("198.51.101.0", Public),
            ("203.0.112.255", Public),
            ("203.0.113.9", Forbidden),
            ("203.0.114.0", Public),
            ("223.255.255.255", Public),
            ("224.0.0.1", Forbidden),
            ("239.255.255.255", Forbidden),
            ("240.0.0.0", Forbidden),
            ("255.255.255.255", Forbidden),
        ];
        for (text, expected) in vectors {
            assert_eq!(class(text), expected, "{text}");
        }
    }

    #[test]
    fn ipv6_vectors() {
        let vectors = [
            ("::", Forbidden),
            ("::1", Forbidden),
            ("::2", Forbidden),
            ("::ffff:127.0.0.1", Forbidden),
            ("::ffff:0.0.0.0", Forbidden),
            ("::ffff:169.254.169.254", Forbidden),
            ("::ffff:192.168.1.1", Lan),
            ("::ffff:10.0.0.1", Lan),
            ("::ffff:8.8.8.8", Public),
            ("::127.0.0.1", Forbidden),
            ("::8.8.8.8", Forbidden),
            ("64:ff9b::8.8.8.8", Public),
            ("64:ff9b::10.0.0.1", Forbidden),
            ("64:ff9b::127.0.0.1", Forbidden),
            ("64:ff9b::a9fe:a9fe", Forbidden),
            ("64:ff9b:1::1", Forbidden),
            ("100::1", Forbidden),
            ("100:0:0:1::1", Forbidden),
            ("2001::1", Forbidden),
            ("2001:1ff::1", Forbidden),
            ("2001:200::1", Public),
            ("2001:db8::1", Forbidden),
            ("2002:c0a8:101::1", Forbidden),
            ("3fff::1", Forbidden),
            ("3fff:fff::1", Forbidden),
            ("3fff:1000::1", Public),
            ("5f00::1", Forbidden),
            ("fbff::1", Forbidden),
            ("fc00::1", Lan),
            ("fd12::1", Lan),
            ("fdff::1", Lan),
            ("fe00::1", Forbidden),
            ("fe80::1", Forbidden),
            ("febf::1", Forbidden),
            ("fec0::1", Forbidden),
            ("ff02::1", Forbidden),
            ("2606:4700::1111", Public),
            ("2a00:1450::1", Public),
            ("2000::1", Public),
            ("3ffe::1", Public),
            ("4000::1", Forbidden),
            ("8000::1", Forbidden),
        ];
        for (text, expected) in vectors {
            assert_eq!(class(text), expected, "{text}");
        }
    }

    #[test]
    fn exotic_ipv4_spellings_normalize_before_classification() {
        // std refuses non-canonical forms; the `url` crate normalizes them (see url_policy tests).
        assert!("2130706433".parse::<IpAddr>().is_err());
        assert!("0x7f.1".parse::<IpAddr>().is_err());
    }
}
