use jiff::tz::TimeZone;
use jiff::Timestamp;
use std::time::Duration;

/// The only source of "now" in Rust code (ADR-003).
pub trait Clock: Send + Sync {
    fn now(&self) -> Timestamp;

    /// Time since an arbitrary fixed origin, never affected by a change of the system time. For
    /// delays only: never stored, never compared between two processes.
    fn monotonic(&self) -> Duration;
}

/// The zone of the computer, for display only (the city shown by the warning of « Quitter »).
/// Nothing is ever computed or scheduled from it (ADR-003).
#[allow(clippy::disallowed_methods)]
pub fn display_system_zone() -> TimeZone {
    TimeZone::system()
}

pub struct SystemClock;

impl Clock for SystemClock {
    #[allow(clippy::disallowed_methods)]
    fn now(&self) -> Timestamp {
        Timestamp::now()
    }

    fn monotonic(&self) -> Duration {
        static ORIGIN: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
        ORIGIN.get_or_init(std::time::Instant::now).elapsed()
    }
}

#[cfg(test)]
pub struct FixedClock {
    at: std::sync::Mutex<Timestamp>,
    elapsed: std::sync::Mutex<Duration>,
}

#[cfg(test)]
impl FixedClock {
    pub fn new(at: Timestamp) -> Self {
        Self {
            at: std::sync::Mutex::new(at),
            elapsed: std::sync::Mutex::new(Duration::ZERO),
        }
    }

    /// Lets the time pass until `at` (no time passes if it is in the past).
    pub fn set(&self, at: Timestamp) {
        let mut guard = self.at.lock().expect("clock lock");
        let passed = Duration::try_from(at.duration_since(*guard)).unwrap_or(Duration::ZERO);
        *self.elapsed.lock().expect("clock lock") += passed;
        *guard = at;
    }

    pub fn advance(&self, by: jiff::SignedDuration) {
        let at = self.now().checked_add(by).expect("clock overflow");
        self.set(at);
    }

    /// Changes the system time while no time passes.
    pub fn adjust(&self, by: jiff::SignedDuration) {
        let mut guard = self.at.lock().expect("clock lock");
        *guard = guard.checked_add(by).expect("clock overflow");
    }
}

#[cfg(test)]
impl Clock for FixedClock {
    fn now(&self) -> Timestamp {
        *self.at.lock().expect("clock lock")
    }

    fn monotonic(&self) -> Duration {
        *self.elapsed.lock().expect("clock lock")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixed_clock_set_and_advance() {
        let c = FixedClock::new(Timestamp::UNIX_EPOCH);
        assert_eq!(c.now(), Timestamp::UNIX_EPOCH);
        c.advance(jiff::SignedDuration::from_secs(90));
        assert_eq!(c.now().as_second(), 90);
        c.set(Timestamp::UNIX_EPOCH);
        assert_eq!(c.now(), Timestamp::UNIX_EPOCH);
    }

    #[test]
    fn an_adjusted_fixed_clock_does_not_let_time_pass() {
        let c = FixedClock::new(Timestamp::UNIX_EPOCH);
        c.advance(jiff::SignedDuration::from_secs(5));
        c.adjust(jiff::SignedDuration::from_secs(100));
        c.adjust(jiff::SignedDuration::from_secs(-50));
        assert_eq!(c.now().as_second(), 55);
        assert_eq!(c.monotonic(), Duration::from_secs(5));
    }

    #[test]
    fn system_monotonic_time_never_goes_back() {
        let first = SystemClock.monotonic();
        std::thread::sleep(Duration::from_millis(5));
        assert!(SystemClock.monotonic() >= first + Duration::from_millis(5));
    }

    #[test]
    fn system_clock_is_after_2020() {
        let t = SystemClock.now();
        assert!(t.as_second() > 1_577_836_800);
    }
}
