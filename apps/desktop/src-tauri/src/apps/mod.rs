//! Launcher for local programs (spec app-launchers). Lot AL1: the pure modules and the storage;
//! the commands, the picker, the launch itself and the managed state come with lot AL2.

// Nothing calls these modules until AL2 registers the commands: the lint would flag every item.
// AL2 removes this attribute.
#![cfg_attr(
    not(test),
    expect(dead_code, reason = "used once AL2 registers the commands")
)]

pub mod consent_text;
pub mod error;
pub mod icon;
pub mod inspect;
pub mod path_policy;
pub mod seal;
pub mod store;
pub mod throttle;
pub mod token;

#[cfg(test)]
mod icon_tests;
#[cfg(test)]
mod store_tests;
