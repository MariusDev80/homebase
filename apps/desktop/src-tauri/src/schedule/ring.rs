//! The current ring (specs timers-ringing and reliable-reminders 4.1): which items make it play
//! and until when each of them may. In memory only: after a restart nothing rings for the old
//! rows. It plays while at least one item is left.
//!
//! The one rule of this file: the state is checked or changed and the [`Ringer`] is called under
//! the same mutex. The tray and the scheduler's limit do not wait for the module gate, so without
//! it a stop could slip between "something must ring" and `start`, leaving a sound that no state
//! remembers, hence that nothing would ever stop. The mutex is short and never held across an
//! await.

use super::ringer::Ringer;
use crate::time::clock::Clock;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

/// Something that makes the ring play.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum RingItem {
    /// A timer or a pomodoro phase.
    Session(String),
    /// A reminder or a habit reminder.
    Delivery {
        reminder_id: String,
        occurrence_key: String,
    },
}

/// An item and how long it may ring.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RingEntry {
    pub item: RingItem,
    pub max: Duration,
}

/// Each item and its deadline, in [`Clock::monotonic`] time: a change of the system time neither
/// cuts the ring nor prolongs it. Empty when nothing rings.
type Current = HashMap<RingItem, Duration>;

pub struct Ring {
    ringer: Arc<dyn Ringer>,
    current: Mutex<Current>,
}

impl Ring {
    pub fn new(ringer: Arc<dyn Ringer>) -> Self {
        Self {
            ringer,
            current: Mutex::new(Current::new()),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Current> {
        // A panic elsewhere must never make the sound impossible to stop.
        self.current.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Drops the items whose time is over; the sound stops with the last one.
    fn expire_locked(&self, current: &mut Current, now: Duration) {
        if current.is_empty() {
            return;
        }
        current.retain(|_, deadline| now < *deadline);
        if current.is_empty() {
            self.ringer.stop();
        }
    }

    /// Adds newly due items, each with its own time. The playback is only started if nothing
    /// plays: a ring in progress is not interrupted. `false` if the list is empty or if the sound
    /// could not be started, in which case nothing is kept. Call it under the module gate, after
    /// the write.
    pub fn add(&self, entries: Vec<RingEntry>, clock: &dyn Clock) -> bool {
        if entries.is_empty() {
            return false;
        }
        let mut current = self.lock();
        let now = clock.monotonic();
        self.expire_locked(&mut current, now);
        if current.is_empty() && !self.ringer.start() {
            return false;
        }
        current.extend(
            entries
                .into_iter()
                .map(|entry| (entry.item, now + entry.max)),
        );
        true
    }

    /// The items of the ring in progress (empty if none).
    pub fn items(&self) -> Vec<RingItem> {
        self.lock().keys().cloned().collect()
    }

    /// The items still ringing and the time each one has left.
    #[cfg_attr(
        not(test),
        expect(dead_code, reason = "tests only until sound_state reads it (lot R2)")
    )]
    pub fn active(&self, clock: &dyn Clock) -> Vec<(RingItem, Duration)> {
        let now = clock.monotonic();
        self.lock()
            .iter()
            .filter(|(_, deadline)| now < **deadline)
            .map(|(item, deadline)| (item.clone(), *deadline - now))
            .collect()
    }

    /// Forgets the items that no longer wait for the user; the ring stops with the last one.
    pub fn forget(&self, handled: &[RingItem]) {
        let mut current = self.lock();
        if current.is_empty() {
            return;
        }
        for item in handled {
            current.remove(item);
        }
        if current.is_empty() {
            self.ringer.stop();
        }
    }

    pub fn expire(&self, clock: &dyn Clock) {
        let mut current = self.lock();
        self.expire_locked(&mut current, clock.monotonic());
    }

    /// Time until the first item of the ring is over.
    pub fn time_left(&self, clock: &dyn Clock) -> Option<Duration> {
        let first = self.lock().values().min().copied()?;
        Some(first.saturating_sub(clock.monotonic()))
    }

    /// Tray entry and shutdown: stops the sound and forgets everything, acknowledging nothing.
    pub fn silence(&self) {
        let mut current = self.lock();
        current.clear();
        // Even with no state: asking for silence must always give it.
        self.ringer.stop();
    }
}
