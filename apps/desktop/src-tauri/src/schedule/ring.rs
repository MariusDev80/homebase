//! The current ring (spec timers-ringing, T-D2 and T-D8): which items started it and until when
//! it may play. In memory only: after a restart nothing rings for the old rows.
//!
//! The one rule of this file: the state is checked or changed and the [`Ringer`] is called under
//! the same mutex. The tray and the scheduler's limit do not wait for the module gate, so without
//! it a stop could slip between "something must ring" and `start`, leaving a sound that no state
//! remembers, hence that nothing would ever stop. The mutex is short and never held across an
//! await.

use super::ringer::Ringer;
use super::RING_MAX;
use crate::time::clock::Clock;
use std::collections::HashSet;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

/// Something that started the ring.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum RingItem {
    Session(String),
    Delivery {
        reminder_id: String,
        occurrence_key: String,
    },
}

struct Current {
    items: HashSet<RingItem>,
    /// In [`Clock::monotonic`] time: a change of the system time neither cuts the ring nor
    /// prolongs it.
    deadline: Duration,
}

pub struct Ring {
    ringer: Arc<dyn Ringer>,
    current: Mutex<Option<Current>>,
}

impl Ring {
    pub fn new(ringer: Arc<dyn Ringer>) -> Self {
        Self {
            ringer,
            current: Mutex::new(None),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Option<Current>> {
        // A panic elsewhere must never make the sound impossible to stop.
        self.current.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn stop_locked(&self, current: &mut Option<Current>) {
        if current.take().is_some() {
            self.ringer.stop();
        }
    }

    /// Stops the ring if it has played for `RING_MAX`.
    fn expire_locked(&self, current: &mut Option<Current>, now: Duration) {
        if current.as_ref().is_some_and(|ring| now >= ring.deadline) {
            self.stop_locked(current);
        }
    }

    /// Adds newly due items, which get the full `RING_MAX`. The playback is only started if
    /// nothing plays: a ring in progress is not interrupted. Call it under the module gate, after
    /// the write.
    pub fn add(&self, items: Vec<RingItem>, clock: &dyn Clock) {
        if items.is_empty() {
            return;
        }
        let mut current = self.lock();
        let now = clock.monotonic();
        self.expire_locked(&mut current, now);
        let deadline = now + RING_MAX;
        match current.as_mut() {
            Some(ring) => {
                ring.items.extend(items);
                ring.deadline = deadline;
            }
            None => {
                *current = Some(Current {
                    items: items.into_iter().collect(),
                    deadline,
                });
                self.ringer.start();
            }
        }
    }

    /// The items of the ring in progress (empty if none).
    pub fn items(&self) -> Vec<RingItem> {
        self.lock()
            .as_ref()
            .map(|ring| ring.items.iter().cloned().collect())
            .unwrap_or_default()
    }

    /// Forgets the items that no longer wait for the user; the ring stops with the last one.
    pub fn forget(&self, handled: &[RingItem]) {
        let mut current = self.lock();
        let Some(ring) = current.as_mut() else {
            return;
        };
        for item in handled {
            ring.items.remove(item);
        }
        if ring.items.is_empty() {
            self.stop_locked(&mut current);
        }
    }

    pub fn expire(&self, clock: &dyn Clock) {
        let mut current = self.lock();
        self.expire_locked(&mut current, clock.monotonic());
    }

    /// How long the ring in progress may still play.
    pub fn time_left(&self, clock: &dyn Clock) -> Option<Duration> {
        let current = self.lock();
        Some(current.as_ref()?.deadline.saturating_sub(clock.monotonic()))
    }

    /// Tray entry and shutdown: stops the sound and forgets everything, acknowledging nothing.
    pub fn silence(&self) {
        let mut current = self.lock();
        *current = None;
        // Even with no state: asking for silence must always give it.
        self.ringer.stop();
    }
}
