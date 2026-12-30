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
use jiff::{SignedDuration, Timestamp};
use std::collections::HashSet;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

/// How far back the clock may go (small time adjustments) before the ring is cut.
const CLOCK_STEP_BACK_TOLERANCE: SignedDuration = SignedDuration::from_secs(2);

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
    deadline: Timestamp,
    /// Latest instant read while ringing: an earlier one means the clock was set back.
    seen: Timestamp,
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

    /// Stops the ring if it has played for `RING_MAX`, or if the clock was set back (it could
    /// otherwise last longer). The clock is read under the mutex, so that readings are ordered.
    fn expire_locked(&self, current: &mut Option<Current>, now: Timestamp) {
        let Some(ring) = current.as_mut() else {
            return;
        };
        let set_back = ring.seen.duration_since(now) > CLOCK_STEP_BACK_TOLERANCE;
        if set_back || now >= ring.deadline {
            self.stop_locked(current);
        } else {
            ring.seen = ring.seen.max(now);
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
        let now = clock.now();
        self.expire_locked(&mut current, now);
        let deadline = now.checked_add(RING_MAX).unwrap_or(now);
        match current.as_mut() {
            Some(ring) => {
                ring.items.extend(items);
                ring.deadline = deadline;
                ring.seen = now;
            }
            None => {
                *current = Some(Current {
                    items: items.into_iter().collect(),
                    deadline,
                    seen: now,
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
        // No read without a ring: the scheduler reads the clock once per pass.
        if current.is_some() {
            let now = clock.now();
            self.expire_locked(&mut current, now);
        }
    }

    /// How long the ring in progress may still play.
    pub fn time_left(&self, clock: &dyn Clock) -> Option<Duration> {
        let current = self.lock();
        let left = current.as_ref()?.deadline.duration_since(clock.now());
        Some(Duration::try_from(left).unwrap_or(Duration::ZERO))
    }

    /// Tray entry and shutdown: stops the sound and forgets everything, acknowledging nothing.
    pub fn silence(&self) {
        let mut current = self.lock();
        *current = None;
        // Even with no state: asking for silence must always give it.
        self.ringer.stop();
    }
}
