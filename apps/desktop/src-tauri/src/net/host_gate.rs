//! Per-host regulator (spec http-client §8.5): minimal spacing between two requests to the same
//! host, `Retry-After` / challenge blocks applied to the whole host. In memory only.

use jiff::Timestamp;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

pub const HOST_MIN_SPACING: Duration = Duration::from_secs(60);
pub const HOST_MAX_WAIT: Duration = Duration::from_secs(150);

const SPACING_MS: i64 = HOST_MIN_SPACING.as_millis() as i64;
const MAX_WAIT_MS: i64 = HOST_MAX_WAIT.as_millis() as i64;
const MAX_BLOCK_MS: i64 = 6 * 3_600_000;
/// Block of a host after an anti-bot challenge (§8.1, §8.6) and default `Retry-After` (§8.1).
pub(crate) const CHALLENGE_BACKOFF_MS: u64 = 3_600_000;
pub(crate) const RETRY_AFTER_DEFAULT_MS: u64 = 15 * 60_000;

struct HostState {
    next_slot_ms: i64,
    blocked_until_ms: i64,
}

#[derive(Default)]
pub struct HostGate {
    hosts: Mutex<HashMap<String, HostState>>,
}

impl HostGate {
    pub fn new() -> Self {
        Self::default()
    }

    /// Reserves the host's next slot. `Ok(wait)` when the host is not blocked and the wait is at
    /// most `HOST_MAX_WAIT`; the reservation moves the next slot `HOST_MIN_SPACING` further.
    /// `Err(retry_after_ms)` otherwise: the remaining block, or how long to wait before a slot
    /// within `HOST_MAX_WAIT` exists. Nothing is reserved on `Err`.
    ///
    /// A clock that went backwards never produces a negative wait: a slot further than any
    /// accepted reservation could be is stale and is dropped.
    pub fn reserve(&self, host: &str, now: Timestamp) -> Result<Duration, u64> {
        let now_ms = now.as_millisecond();
        let mut hosts = self.hosts.lock().unwrap_or_else(|e| e.into_inner());
        let state = hosts.entry(host.to_owned()).or_insert(HostState {
            next_slot_ms: i64::MIN,
            blocked_until_ms: i64::MIN,
        });
        if state.blocked_until_ms > now_ms {
            // Bounded to the Retry-After ceiling so that a clock moved backwards cannot stretch it.
            return Err((state.blocked_until_ms - now_ms).min(MAX_BLOCK_MS) as u64);
        }
        let mut next = state.next_slot_ms;
        if next > now_ms.saturating_add(MAX_WAIT_MS + SPACING_MS) {
            next = now_ms; // clock moved backwards
        }
        let slot = next.max(now_ms);
        let wait = slot - now_ms;
        if wait > MAX_WAIT_MS {
            return Err(((wait - MAX_WAIT_MS) as u64).max(1));
        }
        state.next_slot_ms = slot + SPACING_MS;
        Ok(Duration::from_millis(wait as u64))
    }

    /// Read-only: remaining block time of the host in ms, `None` if it is not blocked. Reserves
    /// nothing (used after a wait, to see whether another call blocked the host meanwhile).
    pub fn blocked_for(&self, host: &str, now: Timestamp) -> Option<u64> {
        let now_ms = now.as_millisecond();
        let hosts = self.hosts.lock().unwrap_or_else(|e| e.into_inner());
        let state = hosts.get(host)?;
        (state.blocked_until_ms > now_ms)
            .then(|| (state.blocked_until_ms - now_ms).min(MAX_BLOCK_MS) as u64)
    }

    /// Blocks the host until `until`; never shortens an existing block.
    pub fn block(&self, host: &str, until: Timestamp) {
        let mut hosts = self.hosts.lock().unwrap_or_else(|e| e.into_inner());
        let state = hosts.entry(host.to_owned()).or_insert(HostState {
            next_slot_ms: i64::MIN,
            blocked_until_ms: i64::MIN,
        });
        state.blocked_until_ms = state.blocked_until_ms.max(until.as_millisecond());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::time::clock::{Clock, FixedClock};
    use jiff::SignedDuration;

    fn clock() -> FixedClock {
        FixedClock::new(Timestamp::from_second(1_800_000_000).unwrap())
    }

    fn secs(n: u64) -> Duration {
        Duration::from_secs(n)
    }

    #[test]
    fn three_immediate_reservations_are_spaced_then_the_fourth_is_refused() {
        let gate = HostGate::new();
        let clock = clock();
        assert_eq!(gate.reserve("hypixel.net", clock.now()), Ok(secs(0)));
        assert_eq!(gate.reserve("hypixel.net", clock.now()), Ok(secs(60)));
        assert_eq!(gate.reserve("hypixel.net", clock.now()), Ok(secs(120)));
        // Fourth: 180 s > 150 s; retry once a slot within 150 s exists (30 s later).
        assert_eq!(gate.reserve("hypixel.net", clock.now()), Err(30_000));
        // The refusal reserved nothing.
        clock.advance(SignedDuration::from_secs(30));
        assert_eq!(gate.reserve("hypixel.net", clock.now()), Ok(secs(150)));
    }

    #[test]
    fn spacing_is_measured_from_the_previous_slot() {
        let gate = HostGate::new();
        let clock = clock();
        assert_eq!(gate.reserve("a.example", clock.now()), Ok(secs(0)));
        clock.advance(SignedDuration::from_secs(45));
        assert_eq!(gate.reserve("a.example", clock.now()), Ok(secs(15)));
        clock.advance(SignedDuration::from_secs(600));
        assert_eq!(gate.reserve("a.example", clock.now()), Ok(secs(0)));
    }

    #[test]
    fn hosts_are_independent() {
        let gate = HostGate::new();
        let clock = clock();
        assert_eq!(gate.reserve("a.example", clock.now()), Ok(secs(0)));
        assert_eq!(gate.reserve("b.example", clock.now()), Ok(secs(0)));
        assert_eq!(gate.reserve("a.example", clock.now()), Ok(secs(60)));
        assert_eq!(gate.reserve("b.example", clock.now()), Ok(secs(60)));
    }

    #[test]
    fn a_blocked_host_returns_the_remaining_time() {
        let gate = HostGate::new();
        let clock = clock();
        let now = clock.now();
        gate.block("a.example", now + SignedDuration::from_secs(120));
        assert_eq!(gate.reserve("a.example", now), Err(120_000));
        // Other hosts are not affected.
        assert_eq!(gate.reserve("b.example", now), Ok(secs(0)));
        clock.advance(SignedDuration::from_secs(90));
        assert_eq!(gate.reserve("a.example", clock.now()), Err(30_000));
        clock.advance(SignedDuration::from_secs(30));
        assert_eq!(gate.reserve("a.example", clock.now()), Ok(secs(0)));
    }

    #[test]
    fn blocked_for_is_read_only_and_reports_the_remaining_time() {
        let gate = HostGate::new();
        let clock = clock();
        let now = clock.now();
        assert_eq!(gate.blocked_for("a.example", now), None);
        gate.block("a.example", now + SignedDuration::from_secs(120));
        assert_eq!(gate.blocked_for("a.example", now), Some(120_000));
        assert_eq!(gate.blocked_for("b.example", now), None);
        clock.advance(SignedDuration::from_secs(120));
        assert_eq!(gate.blocked_for("a.example", clock.now()), None);
        // Nothing was reserved by the reads.
        assert_eq!(gate.reserve("b.example", now), Ok(secs(0)));
    }

    #[test]
    fn a_shorter_block_never_shortens_an_existing_one() {
        let gate = HostGate::new();
        let now = clock().now();
        gate.block("a.example", now + SignedDuration::from_secs(3600));
        gate.block("a.example", now + SignedDuration::from_secs(60));
        assert_eq!(gate.reserve("a.example", now), Err(3_600_000));
        gate.block("a.example", now + SignedDuration::from_secs(7200));
        assert_eq!(gate.reserve("a.example", now), Err(7_200_000));
    }

    #[test]
    fn a_clock_moved_backwards_never_waits_longer_than_the_maximum() {
        let gate = HostGate::new();
        let clock = clock();
        assert_eq!(gate.reserve("a.example", clock.now()), Ok(secs(0)));
        assert_eq!(gate.reserve("a.example", clock.now()), Ok(secs(60)));
        clock.advance(SignedDuration::from_secs(-3600));
        // The stale slot is dropped: no wait, no huge or negative duration.
        assert_eq!(gate.reserve("a.example", clock.now()), Ok(secs(0)));
    }

    #[test]
    fn a_clock_moved_backwards_cannot_stretch_a_block_beyond_six_hours() {
        let gate = HostGate::new();
        let clock = clock();
        let now = clock.now();
        gate.block("a.example", now + SignedDuration::from_secs(3600));
        clock.advance(SignedDuration::from_secs(-86_400));
        assert_eq!(gate.reserve("a.example", clock.now()), Err(21_600_000));
    }
}
