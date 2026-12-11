//! Minecraft probe (spec http-client §7.5, lot OH5): Server List Ping of Java Edition (1.7 and
//! later), which returns plain text only. What a server sends is untrusted: every length is
//! checked before anything is allocated, every read is bounded in time, and only the four fields
//! of `McStatus` come out. The connection is opened by `probe::tcp` (the only module that opens a
//! raw TCP connection) and only to an address that was already validated.

use super::minecraft_status::{parse_status, McStatus};
use super::{tcp, ProbeFailure};
use crate::net::url_policy::{tcp_host_key, TargetScope, TcpHost};
use crate::net::PROBE_CONNECT_TIMEOUT;
use crate::time::clock::Clock;
use std::future::Future;
use std::net::SocketAddr;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::time::Instant;

/// Delay of the pong, after the status: later, the latency of the connection is reported.
pub const MC_PONG_TIMEOUT: Duration = Duration::from_secs(2);
/// 1 + 3 + 32 767 x 3: id, string length and the longest string of the protocol (F19).
pub const MC_MAX_PACKET_BYTES: usize = 98_305;
/// Protocol version announced in the handshake: -1, "unknown" (F18).
pub const MC_PROTOCOL_VERSION: i32 = -1;

/// A packet length is a VarInt of at most 3 bytes; every other VarInt has at most 5.
const PACKET_LENGTH_MAX_BYTES: usize = 3;
const VARINT_MAX_BYTES: usize = 5;
const PONG_PACKET_LENGTH: i32 = 9;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McError {
    /// Not a valid answer of a Minecraft server (malformed, too large, closed, not UTF-8...).
    Invalid,
    /// Nothing complete within the delay (the bound is `query`'s deadline; tests use it in `ping`).
    #[cfg_attr(not(test), allow(dead_code))]
    Timeout,
    /// The request could not be written.
    Io,
}

impl From<McError> for ProbeFailure {
    fn from(error: McError) -> Self {
        match error {
            McError::Invalid => ProbeFailure::InvalidResponse,
            McError::Timeout => ProbeFailure::Timeout,
            McError::Io => ProbeFailure::Network,
        }
    }
}

// ---- VarInt ----

pub fn write_varint(out: &mut Vec<u8>, value: i32) {
    let mut rest = value as u32;
    loop {
        if rest & !0x7f == 0 {
            out.push(rest as u8);
            return;
        }
        out.push((rest & 0x7f) as u8 | 0x80);
        rest >>= 7;
    }
}

/// Byte-by-byte decoder shared by the stream and the buffer readers.
struct VarIntDecoder {
    acc: u32,
    read: usize,
    max_bytes: usize,
}

impl VarIntDecoder {
    fn new(max_bytes: usize) -> Self {
        Self {
            acc: 0,
            read: 0,
            max_bytes,
        }
    }

    /// `Some(value)` once the last byte (no continuation bit) was fed.
    fn feed(&mut self, byte: u8) -> Result<Option<i32>, McError> {
        if self.read >= self.max_bytes {
            return Err(McError::Invalid);
        }
        // The fifth byte only carries the 4 high bits of a 32-bit value.
        if self.read == 4 && byte & 0x7f > 0x0f {
            return Err(McError::Invalid);
        }
        self.acc |= u32::from(byte & 0x7f) << (7 * self.read);
        self.read += 1;
        if byte & 0x80 == 0 {
            Ok(Some(self.acc as i32))
        } else if self.read == self.max_bytes {
            // A continuation after the last allowed byte.
            Err(McError::Invalid)
        } else {
            Ok(None)
        }
    }
}

/// VarInt of at most `max_bytes` bytes read from a stream. Any read error is an invalid answer.
pub async fn read_varint<R: AsyncRead + Unpin>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<i32, McError> {
    let mut decoder = VarIntDecoder::new(max_bytes);
    loop {
        let byte = reader.read_u8().await.map_err(|_| McError::Invalid)?;
        if let Some(value) = decoder.feed(byte)? {
            return Ok(value);
        }
    }
}

/// VarInt of at most `max_bytes` bytes at the start of `buf`: (value, bytes used).
fn varint_at(buf: &[u8], max_bytes: usize) -> Result<(i32, usize), McError> {
    let mut decoder = VarIntDecoder::new(max_bytes);
    for (index, byte) in buf.iter().enumerate() {
        if let Some(value) = decoder.feed(*byte)? {
            return Ok((value, index + 1));
        }
    }
    Err(McError::Invalid)
}

// ---- Packets ----

fn push_packet(out: &mut Vec<u8>, body: &[u8]) {
    write_varint(out, body.len() as i32);
    out.extend_from_slice(body);
}

/// Handshake (next state 1 = status) followed by the Status Request, in one buffer. The host is
/// the consented one, as stored; nothing else about this computer is sent.
pub fn handshake_and_request(host: &str, port: u16) -> Vec<u8> {
    let mut body = vec![0x00];
    write_varint(&mut body, MC_PROTOCOL_VERSION);
    write_varint(&mut body, host.len() as i32);
    body.extend_from_slice(host.as_bytes());
    body.extend_from_slice(&port.to_be_bytes());
    write_varint(&mut body, 1);
    let mut out = Vec::with_capacity(body.len() + 4);
    push_packet(&mut out, &body);
    push_packet(&mut out, &[0x00]);
    out
}

/// Ping packet carrying `payload`.
pub fn ping_packet(payload: i64) -> Vec<u8> {
    let mut body = vec![0x01];
    body.extend_from_slice(&payload.to_be_bytes());
    let mut out = Vec::with_capacity(10);
    push_packet(&mut out, &body);
    out
}

/// Checks the announced length of a packet, before anything of that size is allocated.
fn checked_packet_length(announced: i32) -> Result<usize, McError> {
    usize::try_from(announced)
        .ok()
        .filter(|len| (1..=MC_MAX_PACKET_BYTES).contains(len))
        .ok_or(McError::Invalid)
}

/// The string of a Status Response packet (`buf` is the whole packet, length excluded).
fn status_string(buf: &[u8]) -> Result<&str, McError> {
    let (id, used) = varint_at(buf, VARINT_MAX_BYTES)?;
    if id != 0x00 {
        return Err(McError::Invalid);
    }
    let rest = &buf[used..];
    let (announced, used) = varint_at(rest, VARINT_MAX_BYTES)?;
    let text = &rest[used..];
    let len = usize::try_from(announced).map_err(|_| McError::Invalid)?;
    if len != text.len() {
        // Longer than what is left, or bytes left after the string.
        return Err(McError::Invalid);
    }
    std::str::from_utf8(text).map_err(|_| McError::Invalid)
}

async fn read_status<S: AsyncRead + Unpin>(stream: &mut S) -> Result<McStatus, McError> {
    let announced = read_varint(stream, PACKET_LENGTH_MAX_BYTES).await?;
    let length = checked_packet_length(announced)?;
    let mut packet = vec![0u8; length];
    stream
        .read_exact(&mut packet)
        .await
        .map_err(|_| McError::Invalid)?;
    parse_status(status_string(&packet)?).ok_or(McError::Invalid)
}

fn millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

/// Ping then pong: the latency in ms. Any difference from the expected pong is an error.
async fn pong<S: AsyncRead + AsyncWrite + Unpin>(
    stream: &mut S,
    clock: &dyn Clock,
) -> Result<u64, McError> {
    let payload = clock.now().as_millisecond();
    let started = Instant::now();
    stream
        .write_all(&ping_packet(payload))
        .await
        .map_err(|_| McError::Io)?;
    let length = read_varint(stream, PACKET_LENGTH_MAX_BYTES).await?;
    if length != PONG_PACKET_LENGTH {
        return Err(McError::Invalid);
    }
    let mut body = [0u8; 9];
    stream
        .read_exact(&mut body)
        .await
        .map_err(|_| McError::Invalid)?;
    if body[0] != 0x01 || body[1..] != payload.to_be_bytes() {
        return Err(McError::Invalid);
    }
    Ok(millis(started.elapsed()))
}

/// Handshake and status request, then the status response. The caller bounds it in time.
async fn exchange_status<S: AsyncRead + AsyncWrite + Unpin>(
    stream: &mut S,
    host: &str,
    port: u16,
) -> Result<McStatus, McError> {
    stream
        .write_all(&handshake_and_request(host, port))
        .await
        .map_err(|_| McError::Io)?;
    read_status(stream).await
}

/// What a successful probe gives.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McProbe {
    pub latency_ms: u64,
    pub status: McStatus,
}

/// Probe: `resolve` gives the validated addresses; `connect` opens one (`connect_with_timeout` in
/// production). One deadline, taken before the resolution, bounds resolution, connection,
/// handshake and status (`total`); the pong comes after it, with its own delay.
pub async fn query<R, F, Fut, S>(
    resolve: R,
    host: &str,
    port: u16,
    clock: &dyn Clock,
    total: Duration,
    connect: F,
) -> Result<McProbe, ProbeFailure>
where
    R: Future<Output = Result<Vec<SocketAddr>, ProbeFailure>>,
    F: Fn(SocketAddr, Duration) -> Fut,
    Fut: Future<Output = Result<S, ProbeFailure>>,
    S: AsyncRead + AsyncWrite + Unpin,
{
    let deadline = Instant::now() + total;
    let reached = tokio::time::timeout_at(deadline, async {
        let addrs = resolve.await?;
        let (mut stream, connect_ms) =
            tcp::connect_any(&addrs, PROBE_CONNECT_TIMEOUT, connect).await?;
        let status = exchange_status(&mut stream, host, port).await?;
        Ok::<_, ProbeFailure>((stream, connect_ms, status))
    })
    .await
    .unwrap_or(Err(ProbeFailure::Timeout))?;
    let (mut stream, connect_ms, status) = reached;
    let pong_ms = tokio::time::timeout(MC_PONG_TIMEOUT, pong(&mut stream, clock))
        .await
        .ok()
        .and_then(Result::ok);
    Ok(McProbe {
        latency_ms: pong_ms.unwrap_or(connect_ms),
        status,
    })
}

/// Probe of `host:port` (the consented target): the address comes from `probe::tcp`, LAN = the IP
/// literal, public = guarded resolution.
pub async fn probe(
    host: &TcpHost,
    port: u16,
    scope: TargetScope,
    clock: &dyn Clock,
    total: Duration,
) -> Result<McProbe, ProbeFailure> {
    query(
        tcp::addresses(host, port, scope),
        &tcp_host_key(host),
        port,
        clock,
        total,
        tcp::connect_with_timeout,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::time::clock::FixedClock;
    use jiff::Timestamp;
    use tokio::io::{duplex, DuplexStream};

    const HYPIXEL: &str = include_str!("fixtures/hypixel_status.json");
    const TOTAL: Duration = Duration::from_secs(5);

    fn clock() -> FixedClock {
        FixedClock::new(Timestamp::from_millisecond(1_700_000_000_123).unwrap())
    }

    /// Runs on a current-thread runtime whose clock is paused: sleeps cost no real time.
    fn paused<F: Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .start_paused(true)
            .build()
            .unwrap()
            .block_on(future)
    }

    fn string_packet(id: u8, text: &[u8]) -> Vec<u8> {
        let mut body = vec![id];
        write_varint(&mut body, text.len() as i32);
        body.extend_from_slice(text);
        let mut out = Vec::new();
        push_packet(&mut out, &body);
        out
    }

    fn pong_for(payload: i64) -> Vec<u8> {
        let mut out = vec![9, 1];
        out.extend_from_slice(&payload.to_be_bytes());
        out
    }

    /// A fake server: reads what the probe sends (handshake, request), writes `script`, then does
    /// `after` with the stream. Returns what it read.
    fn serve<F, Fut>(
        mut server: DuplexStream,
        script: Vec<u8>,
        after: F,
    ) -> tokio::task::JoinHandle<Vec<u8>>
    where
        F: FnOnce(DuplexStream) -> Fut + Send + 'static,
        Fut: Future<Output = ()> + Send,
    {
        tokio::spawn(async move {
            // One write of the probe holds the handshake and the request.
            let mut buf = [0u8; 256];
            let n = server.read(&mut buf).await.unwrap();
            let seen = buf[..n].to_vec();
            server.write_all(&script).await.unwrap();
            after(server).await;
            seen
        })
    }

    fn known(addrs: &[SocketAddr]) -> std::future::Ready<Result<Vec<SocketAddr>, ProbeFailure>> {
        std::future::ready(Ok(addrs.to_vec()))
    }

    /// Status within `status_budget`, then the pong within its own delay.
    async fn ping<S: AsyncRead + AsyncWrite + Unpin>(
        stream: &mut S,
        host: &str,
        port: u16,
        clock: &dyn Clock,
        status_budget: Duration,
    ) -> Result<(McStatus, Option<u64>), McError> {
        let status = tokio::time::timeout(status_budget, exchange_status(stream, host, port))
            .await
            .map_err(|_| McError::Timeout)??;
        let latency = tokio::time::timeout(MC_PONG_TIMEOUT, pong(stream, clock))
            .await
            .ok()
            .and_then(Result::ok);
        Ok((status, latency))
    }

    async fn run_ping(client: &mut DuplexStream) -> Result<(McStatus, Option<u64>), McError> {
        ping(client, "mc.hypixel.net", 25565, &clock(), TOTAL).await
    }

    #[test]
    fn varint_encoding_vectors() {
        for (value, bytes) in [
            (0, vec![0x00]),
            (1, vec![0x01]),
            (127, vec![0x7f]),
            (128, vec![0x80, 0x01]),
            (25565, vec![0xdd, 0xc7, 0x01]),
            (-1, vec![0xff, 0xff, 0xff, 0xff, 0x0f]),
            (2_147_483_647, vec![0xff, 0xff, 0xff, 0xff, 0x07]),
        ] {
            let mut out = Vec::new();
            write_varint(&mut out, value);
            assert_eq!(out, bytes, "{value}");
            assert_eq!(varint_at(&bytes, 5), Ok((value, bytes.len())), "{value}");
            let mut reader = bytes.as_slice();
            let read = paused(read_varint(&mut reader, 5));
            assert_eq!(read, Ok(value));
        }
    }

    #[test]
    fn varints_longer_than_allowed_are_refused() {
        // Six bytes, never ending.
        assert_eq!(varint_at(&[0x80; 6], 5), Err(McError::Invalid));
        assert_eq!(
            varint_at(&[0x80, 0x80, 0x80, 0x80, 0x80, 0x01], 5),
            Err(McError::Invalid)
        );
        // A fifth byte that overflows 32 bits.
        assert_eq!(
            varint_at(&[0xff, 0xff, 0xff, 0xff, 0x1f], 5),
            Err(McError::Invalid)
        );
        // A packet length of four bytes is refused after the third.
        let mut four: &[u8] = &[0x80, 0x80, 0x80, 0x01];
        assert_eq!(paused(read_varint(&mut four, 3)), Err(McError::Invalid));
        let mut three: &[u8] = &[0xff, 0xff, 0x05];
        assert_eq!(paused(read_varint(&mut three, 3)), Ok(98_303));
        // Truncated.
        let mut cut: &[u8] = &[0x80];
        assert_eq!(paused(read_varint(&mut cut, 5)), Err(McError::Invalid));
        assert_eq!(varint_at(&[], 5), Err(McError::Invalid));
    }

    #[test]
    fn the_handshake_is_exact() {
        let mut expected = vec![0x18, 0x00, 0xff, 0xff, 0xff, 0xff, 0x0f, 0x0e];
        expected.extend_from_slice(b"mc.hypixel.net");
        expected.extend_from_slice(&[0x63, 0xdd, 0x01, 0x01, 0x00]);
        assert_eq!(handshake_and_request("mc.hypixel.net", 25565), expected);

        let mut expected = vec![0x17, 0x00, 0xff, 0xff, 0xff, 0xff, 0x0f, 0x0d];
        expected.extend_from_slice(b"192.168.0.253");
        expected.extend_from_slice(&[0x63, 0xdd, 0x01, 0x01, 0x00]);
        assert_eq!(handshake_and_request("192.168.0.253", 25565), expected);
    }

    #[test]
    fn the_ping_packet_is_exact() {
        assert_eq!(
            ping_packet(0x0102_0304_0506_0708),
            [0x09, 0x01, 1, 2, 3, 4, 5, 6, 7, 8]
        );
    }

    #[test]
    fn the_real_hypixel_answer_gives_the_status_and_the_pong_latency() {
        paused(async {
            let (mut client, server) = duplex(64 * 1024);
            let payload = clock().now().as_millisecond();
            let mut script = string_packet(0, HYPIXEL.as_bytes());
            script.extend(pong_for(payload));
            let handle = serve(server, script, |server| async move {
                tokio::time::sleep(Duration::from_secs(10)).await;
                drop(server);
            });
            let (status, latency) = run_ping(&mut client).await.unwrap();
            assert_eq!(status.motd_lines[0], "Hypixel Network [1.8/26.4]");
            assert_eq!(
                status.version_name.as_deref(),
                Some("Requires MC 1.8 / 1.21")
            );
            assert_eq!(
                (status.players_online, status.players_max),
                (Some(29_377), Some(200_000))
            );
            assert_eq!(latency, Some(0));
            // What the probe sent: the handshake and the status request, then the ping.
            let seen = handle.await.unwrap();
            assert_eq!(
                &seen[..27],
                &handshake_and_request("mc.hypixel.net", 25565)[..]
            );
        });
    }

    #[test]
    fn a_pong_that_differs_is_absent_or_late_gives_no_latency_but_the_status() {
        let status_only = || string_packet(0, br#"{"description":"hi"}"#);
        let payload = clock().now().as_millisecond();
        // Different payload, wrong id, wrong length.
        let mut wrong_payload = status_only();
        wrong_payload.extend(pong_for(payload + 1));
        let mut wrong_id = status_only();
        wrong_id.extend([9, 2]);
        wrong_id.extend(payload.to_be_bytes());
        let mut wrong_length = status_only();
        wrong_length.extend([10, 1]);
        wrong_length.extend(payload.to_be_bytes());
        for script in [wrong_payload, wrong_id, wrong_length, status_only()] {
            paused(async {
                let (mut client, server) = duplex(64 * 1024);
                // The server closes right after the script: no pong (or a wrong one).
                serve(server, script, |server| async move { drop(server) });
                let (status, latency) = run_ping(&mut client).await.unwrap();
                assert_eq!(status.motd_lines, ["hi"]);
                assert_eq!(latency, None);
            });
        }
        // Late: the pong comes after 3 simulated seconds, the delay is 2.
        paused(async {
            let (mut client, server) = duplex(64 * 1024);
            let mut script = status_only();
            script.extend(pong_for(payload));
            let (first, second) = script.split_at(status_only().len());
            let second = second.to_vec();
            serve(server, first.to_vec(), move |mut server| async move {
                tokio::time::sleep(Duration::from_secs(3)).await;
                let _ = server.write_all(&second).await;
            });
            let started = Instant::now();
            let (_, latency) = run_ping(&mut client).await.unwrap();
            assert_eq!(latency, None);
            assert_eq!(started.elapsed(), MC_PONG_TIMEOUT);
        });
        // On time after 1 simulated second: the latency is the one of the pong.
        paused(async {
            let (mut client, server) = duplex(64 * 1024);
            let mut script = status_only();
            script.extend(pong_for(payload));
            let first_len = status_only().len();
            let rest = script.split_off(first_len);
            serve(server, script, move |mut server| async move {
                tokio::time::sleep(Duration::from_secs(1)).await;
                let _ = server.write_all(&rest).await;
            });
            let (_, latency) = run_ping(&mut client).await.unwrap();
            assert_eq!(latency, Some(1_000));
        });
    }

    async fn status_result(script: Vec<u8>) -> Result<(McStatus, Option<u64>), McError> {
        let (mut client, server) = duplex(256 * 1024);
        serve(server, script, |server| async move { drop(server) });
        run_ping(&mut client).await
    }

    #[test]
    fn bad_packets_are_invalid_responses() {
        let json = br#"{"description":"x"}"#;
        let mut longer = vec![11, 0];
        write_varint(&mut longer, 500);
        longer.extend_from_slice(b"abcdefgh");
        let mut extra = string_packet(0, json);
        extra[0] += 3;
        extra.extend_from_slice(b"xyz");
        let cases: Vec<(&str, Vec<u8>)> = vec![
            ("zero length", vec![0x00]),
            ("id 1 instead of 0", string_packet(1, json)),
            ("invalid utf-8", string_packet(0, &[b'{', 0xff, 0xfe, b'}'])),
            ("not json", string_packet(0, b"HTTP/1.1 400 Bad Request")),
            ("array root", string_packet(0, b"[]")),
            ("closed before the packet", vec![]),
            ("string longer than the packet", longer),
            ("bytes after the string", extra),
            // VarInt -1 is five bytes.
            (
                "negative string length",
                vec![6, 0, 0xff, 0xff, 0xff, 0xff, 0x0f],
            ),
            ("four-byte length", vec![0x80, 0x80, 0x80, 0x01, 0x00]),
            ("truncated", vec![40, 0, 1, 2, 3, 4]),
            ("plain text banner", b"SSH-2.0-OpenSSH_9.6\r\n".to_vec()),
        ];
        for (name, script) in cases {
            let result = paused(status_result(script));
            assert_eq!(result, Err(McError::Invalid), "{name}");
        }
    }

    #[test]
    fn packet_length_is_checked_before_any_allocation() {
        assert_eq!(checked_packet_length(98_305), Ok(98_305));
        assert_eq!(checked_packet_length(1), Ok(1));
        for bad in [0, -1, 98_306, i32::MAX, i32::MIN] {
            assert_eq!(checked_packet_length(bad), Err(McError::Invalid), "{bad}");
        }
        // 98 306 as a 3-byte VarInt, and nothing else sent: the probe answers at once instead of
        // waiting for 98 306 bytes that never come (a read of that size would hit the delay).
        let mut announced = Vec::new();
        write_varint(&mut announced, 98_306);
        assert_eq!(announced.len(), 3);
        paused(async {
            let (mut client, server) = duplex(1024);
            serve(server, announced, |server| async move {
                // Keep the connection open and silent.
                tokio::time::sleep(Duration::from_secs(60)).await;
                drop(server);
            });
            let started = Instant::now();
            assert_eq!(run_ping(&mut client).await, Err(McError::Invalid));
            assert_eq!(started.elapsed(), Duration::ZERO);
        });
    }

    #[test]
    fn a_mute_server_is_a_timeout_after_five_seconds() {
        paused(async {
            let (mut client, server) = duplex(1024);
            serve(server, vec![], |server| async move {
                tokio::time::sleep(Duration::from_secs(600)).await;
                drop(server);
            });
            let started = Instant::now();
            assert_eq!(run_ping(&mut client).await, Err(McError::Timeout));
            assert_eq!(started.elapsed(), TOTAL);
        });
        // One byte every second does not get past the delay either (L52).
        paused(async {
            let (mut client, mut server) = duplex(1024);
            tokio::spawn(async move {
                let mut buf = [0u8; 64];
                let _ = server.read(&mut buf).await;
                for byte in std::iter::once(32_u8).chain([0_u8; 29]) {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    if server.write_all(&[byte]).await.is_err() {
                        break;
                    }
                }
            });
            let started = Instant::now();
            assert_eq!(run_ping(&mut client).await, Err(McError::Timeout));
            assert_eq!(started.elapsed(), TOTAL);
        });
    }

    #[test]
    fn the_connection_goes_through_the_given_connector_and_reports_its_latency() {
        // Without pong: the latency is the one of the connection.
        paused(async {
            let addrs = ["192.168.0.253:25565".parse().unwrap()];
            let script = string_packet(
                0,
                br#"{"description":"nas","players":{"online":1,"max":2}}"#,
            );
            let seen = std::sync::Mutex::new(Vec::new());
            let result = query(
                known(&addrs),
                "192.168.0.253",
                25565,
                &clock(),
                TOTAL,
                |addr, timeout| {
                    seen.lock().unwrap().push((addr, timeout));
                    let script = script.clone();
                    async move {
                        tokio::time::sleep(Duration::from_millis(40)).await;
                        let (client, server) = duplex(64 * 1024);
                        serve(server, script, |server| async move { drop(server) });
                        Ok::<_, ProbeFailure>(client)
                    }
                },
            )
            .await
            .unwrap();
            assert_eq!(result.latency_ms, 40);
            assert_eq!(result.status.motd_lines, ["nas"]);
            assert_eq!(*seen.lock().unwrap(), [(addrs[0], PROBE_CONNECT_TIMEOUT)]);
        });
        // A refused connection is the failure of the TCP probe.
        paused(async {
            let addrs = ["192.168.0.253:25565".parse().unwrap()];
            let result = query(
                known(&addrs),
                "192.168.0.253",
                25565,
                &clock(),
                TOTAL,
                |_, _| async { Err::<DuplexStream, _>(ProbeFailure::Refused) },
            )
            .await;
            assert_eq!(result.err(), Some(ProbeFailure::Refused));
        });
        // A server that stays silent: timeout.
        paused(async {
            let addrs = ["192.168.0.253:25565".parse().unwrap()];
            let started = Instant::now();
            let result = query(
                known(&addrs),
                "192.168.0.253",
                25565,
                &clock(),
                TOTAL,
                |_, _| async {
                    let (client, server) = duplex(1024);
                    std::mem::forget(server);
                    Ok::<_, ProbeFailure>(client)
                },
            )
            .await;
            assert_eq!(result.err(), Some(ProbeFailure::Timeout));
            assert_eq!(started.elapsed(), TOTAL);
        });
    }

    #[test]
    fn a_slow_resolution_uses_the_budget_of_the_status() {
        let addr: SocketAddr = "8.8.8.8:25565".parse().unwrap();
        let slow = |seconds: u64| async move {
            tokio::time::sleep(Duration::from_secs(seconds)).await;
            Ok::<_, ProbeFailure>(vec![addr])
        };
        // 3 s of resolution, then a server that stays silent: the 5 s count from the start.
        paused(async {
            let started = Instant::now();
            let result = query(slow(3), "h", 25565, &clock(), TOTAL, |_, _| async {
                let (client, server) = duplex(1024);
                std::mem::forget(server);
                Ok::<_, ProbeFailure>(client)
            })
            .await;
            assert_eq!(result.err(), Some(ProbeFailure::Timeout));
            assert_eq!(started.elapsed(), TOTAL);
        });
        // A resolution that alone exceeds the budget.
        paused(async {
            let started = Instant::now();
            let result = query(slow(30), "h", 25565, &clock(), TOTAL, |_, _| async {
                Err::<DuplexStream, _>(ProbeFailure::Refused)
            })
            .await;
            assert_eq!(result.err(), Some(ProbeFailure::Timeout));
            assert_eq!(started.elapsed(), TOTAL);
        });
        // 2.5 s of resolution, status at 4 s: the pong still gets its 2 s after the deadline
        // logic (here the status is on time, so the answer is kept: L55).
        paused(async {
            let script = string_packet(0, br#"{"description":"ok"}"#);
            let result = query(
                async {
                    tokio::time::sleep(Duration::from_millis(2_500)).await;
                    Ok::<_, ProbeFailure>(vec![addr])
                },
                "h",
                25565,
                &clock(),
                TOTAL,
                |_, _| {
                    let script = script.clone();
                    async move {
                        let (client, server) = duplex(64 * 1024);
                        serve(server, script, |server| async move {
                            tokio::time::sleep(Duration::from_millis(1_500)).await;
                            drop(server);
                        });
                        Ok::<_, ProbeFailure>(client)
                    }
                },
            )
            .await
            .unwrap();
            assert_eq!(result.status.motd_lines, ["ok"]);
        });
    }

    /// Real sockets on the loopback interface (no outbound traffic): a listener that answers.
    #[test]
    fn a_local_listener_is_probed_over_a_real_connection() {
        tauri::async_runtime::block_on(async {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let json = br#"{"version":{"name":"Test"},"description":"local"}"#;
            let expected_len = handshake_and_request("127.0.0.1", addr.port()).len();
            let script = string_packet(0, json);
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buf = vec![0u8; expected_len];
                socket.read_exact(&mut buf).await.unwrap();
                socket.write_all(&script).await.unwrap();
                buf
            });
            let result = query(
                known(&[addr]),
                "127.0.0.1",
                addr.port(),
                &clock(),
                TOTAL,
                tcp::connect_with_timeout,
            )
            .await
            .unwrap();
            assert_eq!(result.status.motd_lines, ["local"]);
            assert_eq!(result.status.version_name.as_deref(), Some("Test"));
            let seen = server.await.unwrap();
            assert_eq!(seen, handshake_and_request("127.0.0.1", addr.port()));
        });
    }
}
