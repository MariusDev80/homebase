//! Sweep of the orphaned article images (docs/specs/resources.md §2.9).

#![allow(dead_code)] // called from lot R3

use crate::backup::paths::DataRoot;
use crate::time::clock::Clock;

/// Called by `backup::daily::tick`, which already holds the `BusyGuard`. Never returns an error:
/// it logs.
pub(crate) fn sweep(root: &DataRoot, clock: &dyn Clock) {
    // STUB(R3)
    let _ = (root, clock);
}
