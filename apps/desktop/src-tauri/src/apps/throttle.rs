//! Launch rate limit (spec app-launchers A10), on injected monotonic instants: the same program
//! at most once per second, and at most five launches in any sliding window of ten seconds (all
//! programs). Only permitted attempts are recorded, so a script hammering the limit cannot
//! extend its own wait. Every call purges what is older than the window.

use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

pub const SAME_APP_INTERVAL: Duration = Duration::from_secs(1);
pub const WINDOW: Duration = Duration::from_secs(10);
pub const MAX_IN_WINDOW: usize = 5;

#[derive(Default)]
pub(crate) struct Throttle {
    last_by_app: HashMap<String, Instant>,
    window: VecDeque<Instant>,
}

/// Whole milliseconds, rounded up, never 0.
fn ceil_ms(duration: Duration) -> u64 {
    let ms = duration.as_nanos().div_ceil(1_000_000);
    u64::try_from(ms).unwrap_or(u64::MAX).max(1)
}

impl Throttle {
    /// `Ok(())` and the attempt is recorded, or `Err(retry_after_ms)` and nothing is recorded.
    pub(crate) fn check(&mut self, id: &str, now: Instant) -> Result<(), u64> {
        self.purge(now);
        let mut wait = Duration::ZERO;
        if let Some(last) = self.last_by_app.get(id) {
            let elapsed = now.saturating_duration_since(*last);
            if elapsed < SAME_APP_INTERVAL {
                wait = wait.max(SAME_APP_INTERVAL - elapsed);
            }
        }
        if self.window.len() >= MAX_IN_WINDOW {
            if let Some(oldest) = self.window.front() {
                let elapsed = now.saturating_duration_since(*oldest);
                wait = wait.max(WINDOW.saturating_sub(elapsed));
            }
        }
        if !wait.is_zero() {
            return Err(ceil_ms(wait));
        }
        self.last_by_app.insert(id.to_owned(), now);
        self.window.push_back(now);
        Ok(())
    }

    /// Drops the instants that left the window.
    pub(crate) fn purge(&mut self, now: Instant) {
        self.last_by_app
            .retain(|_, at| now.saturating_duration_since(*at) < WINDOW);
        while self
            .window
            .front()
            .is_some_and(|at| now.saturating_duration_since(*at) >= WINDOW)
        {
            self.window.pop_front();
        }
    }

    /// (per-program entries, window entries).
    #[cfg(test)]
    fn sizes(&self) -> (usize, usize) {
        (self.last_by_app.len(), self.window.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(base: Instant, ms: u64) -> Instant {
        base + Duration::from_millis(ms)
    }

    #[test]
    fn the_same_program_waits_one_second() {
        let t0 = Instant::now();
        let mut throttle = Throttle::default();
        assert_eq!(throttle.check("a", t0), Ok(()));
        assert_eq!(throttle.check("a", at(t0, 999)), Err(1));
        assert_eq!(throttle.check("a", at(t0, 500)), Err(500));
        assert_eq!(throttle.check("a", at(t0, 1000)), Ok(()));
    }

    #[test]
    fn a_throttled_attempt_is_not_recorded() {
        let t0 = Instant::now();
        let mut throttle = Throttle::default();
        assert_eq!(throttle.check("a", t0), Ok(()));
        assert_eq!(throttle.check("a", at(t0, 999)), Err(1));
        // Counted from the permitted launch, not from the refused attempt.
        assert_eq!(throttle.check("a", at(t0, 1000)), Ok(()));
        assert_eq!(throttle.sizes(), (1, 2));
    }

    #[test]
    fn other_programs_are_not_held_by_the_one_second_rule() {
        let t0 = Instant::now();
        let mut throttle = Throttle::default();
        assert_eq!(throttle.check("a", t0), Ok(()));
        assert_eq!(throttle.check("b", at(t0, 1)), Ok(()));
    }

    #[test]
    fn the_sixth_launch_in_ten_seconds_waits_for_the_oldest_to_leave() {
        let t0 = Instant::now();
        let mut throttle = Throttle::default();
        for (n, id) in ["a", "b", "c", "d", "e"].iter().enumerate() {
            assert_eq!(throttle.check(id, at(t0, n as u64 * 100)), Ok(()), "{id}");
        }
        assert_eq!(throttle.check("f", at(t0, 500)), Err(9_500));
        assert_eq!(throttle.check("f", at(t0, 9_999)), Err(1));
        assert_eq!(throttle.check("f", at(t0, 10_000)), Ok(()));
        // The window now holds b, c, d, e, f: full again until b leaves.
        assert_eq!(throttle.check("g", at(t0, 10_001)), Err(99));
        assert_eq!(throttle.check("g", at(t0, 10_100)), Ok(()));
    }

    #[test]
    fn the_longer_of_the_two_waits_is_reported() {
        let t0 = Instant::now();
        let mut throttle = Throttle::default();
        for (n, id) in ["a", "b", "c", "d", "e"].iter().enumerate() {
            assert_eq!(throttle.check(id, at(t0, n as u64)), Ok(()));
        }
        assert_eq!(throttle.check("e", at(t0, 500)), Err(9_500));
    }

    #[test]
    fn the_table_is_empty_after_ten_quiet_seconds() {
        let t0 = Instant::now();
        let mut throttle = Throttle::default();
        for id in ["a", "b", "c"] {
            assert_eq!(throttle.check(id, t0), Ok(()));
        }
        assert_eq!(throttle.sizes(), (3, 3));
        throttle.purge(at(t0, 10_000));
        assert_eq!(throttle.sizes(), (0, 0));
        // A call does the purge too.
        assert_eq!(throttle.check("z", t0), Ok(()));
        assert_eq!(throttle.check("y", at(t0, 12_000)), Ok(()));
        assert_eq!(throttle.sizes(), (1, 1));
    }

    #[test]
    fn the_tables_stay_small() {
        let t0 = Instant::now();
        let mut throttle = Throttle::default();
        for n in 0..1_000_u64 {
            let _ = throttle.check(&format!("id{n}"), at(t0, n * 20));
            let (apps, window) = throttle.sizes();
            assert!(apps <= 5 && window <= MAX_IN_WINDOW);
        }
    }
}
