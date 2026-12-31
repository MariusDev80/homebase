//! Single error type of the app launcher commands (spec app-launchers §6.2). Serialised as
//! `{ "kind": <snake_case>, … }` with camelCase fields, like `NetCommandError`.

use super::inspect::InspectError;
use super::path_policy::Unsupported;
use super::token::KeyUnavailable;
use crate::data::error::DataError;
use crate::net::targets::consent::GateRefusal;
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum AppLauncherError {
    InvalidInput { field: String },
    NotFound,
    LimitReached,
    AlreadyExists { id: String },
    Cancelled,
    Declined,
    DialogBusy { retry_after_ms: u64 },
    WindowHidden,
    UnsupportedFile { reason: Unsupported },
    Missing,
    Changed,
    Unconfirmed,
    Throttled { retry_after_ms: u64 },
    ElevationRequired,
    LaunchFailed,
    Busy,
    Unavailable,
    Storage,
}

impl AppLauncherError {
    pub fn invalid(field: &str) -> Self {
        Self::InvalidInput {
            field: field.to_owned(),
        }
    }
}

impl From<DataError> for AppLauncherError {
    fn from(error: DataError) -> Self {
        match error {
            DataError::InvalidInput { field } => Self::InvalidInput { field },
            DataError::NotFound => Self::NotFound,
            DataError::LimitReached => Self::LimitReached,
            DataError::Busy => Self::Busy,
            DataError::Unavailable => Self::Unavailable,
            DataError::Conflict
            | DataError::Constraint
            | DataError::Forbidden
            | DataError::CorruptData
            | DataError::Database
            | DataError::Storage
            | DataError::LastDashboard
            | DataError::TrashFull => Self::Storage,
        }
    }
}

impl From<GateRefusal> for AppLauncherError {
    fn from(refusal: GateRefusal) -> Self {
        match refusal {
            GateRefusal::Busy { retry_after_ms } => Self::DialogBusy { retry_after_ms },
            GateRefusal::WindowHidden => Self::WindowHidden,
        }
    }
}

impl From<InspectError> for AppLauncherError {
    fn from(error: InspectError) -> Self {
        match error {
            InspectError::Unsupported(reason) => Self::UnsupportedFile { reason },
            InspectError::Missing => Self::Missing,
        }
    }
}

impl From<KeyUnavailable> for AppLauncherError {
    fn from(_: KeyUnavailable) -> Self {
        Self::Storage
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn json(error: &AppLauncherError) -> String {
        serde_json::to_string(error).expect("serialize")
    }

    #[test]
    fn serialization_is_exact() {
        assert_eq!(
            json(&AppLauncherError::UnsupportedFile {
                reason: Unsupported::Network
            }),
            r#"{"kind":"unsupported_file","reason":"network"}"#
        );
        assert_eq!(
            json(&AppLauncherError::UnsupportedFile {
                reason: Unsupported::NotAFile
            }),
            r#"{"kind":"unsupported_file","reason":"not_a_file"}"#
        );
        assert_eq!(
            json(&AppLauncherError::Throttled {
                retry_after_ms: 1000
            }),
            r#"{"kind":"throttled","retryAfterMs":1000}"#
        );
        assert_eq!(
            json(&AppLauncherError::DialogBusy {
                retry_after_ms: 10_000
            }),
            r#"{"kind":"dialog_busy","retryAfterMs":10000}"#
        );
        assert_eq!(
            json(&AppLauncherError::AlreadyExists { id: "x".into() }),
            r#"{"kind":"already_exists","id":"x"}"#
        );
        assert_eq!(
            json(&AppLauncherError::invalid("label")),
            r#"{"kind":"invalid_input","field":"label"}"#
        );
        for (error, kind) in [
            (AppLauncherError::NotFound, "not_found"),
            (AppLauncherError::LimitReached, "limit_reached"),
            (AppLauncherError::Cancelled, "cancelled"),
            (AppLauncherError::Declined, "declined"),
            (AppLauncherError::WindowHidden, "window_hidden"),
            (AppLauncherError::Missing, "missing"),
            (AppLauncherError::Changed, "changed"),
            (AppLauncherError::Unconfirmed, "unconfirmed"),
            (AppLauncherError::ElevationRequired, "elevation_required"),
            (AppLauncherError::LaunchFailed, "launch_failed"),
            (AppLauncherError::Busy, "busy"),
            (AppLauncherError::Unavailable, "unavailable"),
            (AppLauncherError::Storage, "storage"),
        ] {
            assert_eq!(json(&error), format!(r#"{{"kind":"{kind}"}}"#));
        }
    }

    #[test]
    fn every_unsupported_reason_has_its_name() {
        for (reason, name) in [
            (Unsupported::Extension, "extension"),
            (Unsupported::Network, "network"),
            (Unsupported::Path, "path"),
            (Unsupported::Link, "link"),
            (Unsupported::NotAFile, "not_a_file"),
            (Unsupported::Empty, "empty"),
            (Unsupported::Offline, "offline"),
        ] {
            assert_eq!(
                json(&AppLauncherError::UnsupportedFile { reason }),
                format!(r#"{{"kind":"unsupported_file","reason":"{name}"}}"#)
            );
        }
    }

    #[test]
    fn data_errors_are_mapped() {
        assert_eq!(
            AppLauncherError::from(DataError::invalid("id")),
            AppLauncherError::invalid("id")
        );
        assert_eq!(
            AppLauncherError::from(DataError::NotFound),
            AppLauncherError::NotFound
        );
        assert_eq!(
            AppLauncherError::from(DataError::LimitReached),
            AppLauncherError::LimitReached
        );
        assert_eq!(
            AppLauncherError::from(DataError::Busy),
            AppLauncherError::Busy
        );
        assert_eq!(
            AppLauncherError::from(DataError::Unavailable),
            AppLauncherError::Unavailable
        );
        for other in [
            DataError::Conflict,
            DataError::Constraint,
            DataError::Forbidden,
            DataError::CorruptData,
            DataError::Database,
        ] {
            assert_eq!(AppLauncherError::from(other), AppLauncherError::Storage);
        }
    }

    #[test]
    fn gate_inspect_and_key_errors_are_mapped() {
        assert_eq!(
            AppLauncherError::from(GateRefusal::Busy { retry_after_ms: 7 }),
            AppLauncherError::DialogBusy { retry_after_ms: 7 }
        );
        assert_eq!(
            AppLauncherError::from(GateRefusal::WindowHidden),
            AppLauncherError::WindowHidden
        );
        assert_eq!(
            AppLauncherError::from(InspectError::Missing),
            AppLauncherError::Missing
        );
        assert_eq!(
            AppLauncherError::from(InspectError::Unsupported(Unsupported::Link)),
            AppLauncherError::UnsupportedFile {
                reason: Unsupported::Link
            }
        );
        assert_eq!(
            AppLauncherError::from(KeyUnavailable),
            AppLauncherError::Storage
        );
    }
}
