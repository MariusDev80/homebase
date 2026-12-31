//! Single error type of the network commands (spec http-client §11.4). Serialised as
//! `{ "kind": <snake_case>, … }` with camelCase fields, like `DataError`.

use super::resolver::ResolveError;
use super::url_policy::UrlPolicyError;
use crate::data::error::DataError;
use serde::Serialize;

/// Why a URL or host was refused (`forbidden_url.reason`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ForbiddenUrlReason {
    Invalid,
    Scheme,
    Credentials,
    TooLong,
    Port,
    LocalName,
    SingleLabel,
    LanNotAllowed,
}

// The variants of the lots OH3 to OH5 (fetch, feeds, probes) are declared now: the contract is
// frozen in §11.4 and the front translation table is closed over all of them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum NetCommandError {
    InvalidInput {
        field: String,
    },
    ForbiddenUrl {
        reason: ForbiddenUrlReason,
    },
    ForbiddenAddress,
    PrivateName,
    Dns,
    AlreadyExists {
        id: String,
    },
    LimitReached,
    Declined,
    DialogBusy {
        retry_after_ms: u64,
    },
    WindowHidden,
    NotFound,
    WrongKind,
    ClientUnavailable,
    Network,
    Timeout,
    UpstreamStatus {
        status: u16,
        #[serde(skip_serializing_if = "Option::is_none")]
        retry_after_ms: Option<u64>,
    },
    Blocked {
        retry_after_ms: u64,
    },
    TooManyRedirects,
    InsecureRedirect,
    TooLarge,
    NotAFeed,
    InvalidResponse,
    Throttled {
        retry_after_ms: u64,
    },
    Busy,
    Unavailable,
    Storage,
}

impl NetCommandError {
    pub fn invalid(field: &str) -> Self {
        Self::InvalidInput {
            field: field.to_owned(),
        }
    }
}

impl From<DataError> for NetCommandError {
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

impl From<UrlPolicyError> for NetCommandError {
    fn from(error: UrlPolicyError) -> Self {
        let reason = match error {
            UrlPolicyError::ForbiddenAddress => return Self::ForbiddenAddress,
            UrlPolicyError::Invalid => ForbiddenUrlReason::Invalid,
            UrlPolicyError::Scheme => ForbiddenUrlReason::Scheme,
            UrlPolicyError::Credentials => ForbiddenUrlReason::Credentials,
            UrlPolicyError::TooLong => ForbiddenUrlReason::TooLong,
            UrlPolicyError::Port => ForbiddenUrlReason::Port,
            UrlPolicyError::LocalName => ForbiddenUrlReason::LocalName,
            UrlPolicyError::SingleLabel => ForbiddenUrlReason::SingleLabel,
            UrlPolicyError::LanNotAllowed => ForbiddenUrlReason::LanNotAllowed,
        };
        Self::ForbiddenUrl { reason }
    }
}

impl From<ResolveError> for NetCommandError {
    fn from(error: ResolveError) -> Self {
        match error {
            ResolveError::NotFound => Self::Dns,
            ResolveError::Forbidden { all_lan: true } => Self::PrivateName,
            ResolveError::Forbidden { all_lan: false } => Self::ForbiddenAddress,
            ResolveError::LocalName => Self::ForbiddenUrl {
                reason: ForbiddenUrlReason::LocalName,
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn json(error: &NetCommandError) -> String {
        serde_json::to_string(error).expect("serialize")
    }

    #[test]
    fn serialization_is_exact() {
        assert_eq!(
            json(&NetCommandError::DialogBusy {
                retry_after_ms: 10_000
            }),
            r#"{"kind":"dialog_busy","retryAfterMs":10000}"#
        );
        assert_eq!(
            json(&NetCommandError::ForbiddenUrl {
                reason: ForbiddenUrlReason::Scheme
            }),
            r#"{"kind":"forbidden_url","reason":"scheme"}"#
        );
        assert_eq!(
            json(&NetCommandError::ForbiddenUrl {
                reason: ForbiddenUrlReason::LanNotAllowed
            }),
            r#"{"kind":"forbidden_url","reason":"lan_not_allowed"}"#
        );
        assert_eq!(
            json(&NetCommandError::AlreadyExists { id: "x".into() }),
            r#"{"kind":"already_exists","id":"x"}"#
        );
        assert_eq!(
            json(&NetCommandError::invalid("label")),
            r#"{"kind":"invalid_input","field":"label"}"#
        );
        assert_eq!(
            json(&NetCommandError::WindowHidden),
            r#"{"kind":"window_hidden"}"#
        );
        assert_eq!(
            json(&NetCommandError::UpstreamStatus {
                status: 429,
                retry_after_ms: Some(120_000)
            }),
            r#"{"kind":"upstream_status","status":429,"retryAfterMs":120000}"#
        );
        assert_eq!(
            json(&NetCommandError::UpstreamStatus {
                status: 500,
                retry_after_ms: None
            }),
            r#"{"kind":"upstream_status","status":500}"#
        );
    }

    #[test]
    fn data_errors_are_mapped() {
        assert_eq!(
            NetCommandError::from(DataError::invalid("id")),
            NetCommandError::invalid("id")
        );
        assert_eq!(
            NetCommandError::from(DataError::NotFound),
            NetCommandError::NotFound
        );
        assert_eq!(
            NetCommandError::from(DataError::LimitReached),
            NetCommandError::LimitReached
        );
        assert_eq!(
            NetCommandError::from(DataError::Busy),
            NetCommandError::Busy
        );
        assert_eq!(
            NetCommandError::from(DataError::Unavailable),
            NetCommandError::Unavailable
        );
        for other in [
            DataError::Conflict,
            DataError::Constraint,
            DataError::Forbidden,
            DataError::CorruptData,
            DataError::Database,
        ] {
            assert_eq!(NetCommandError::from(other), NetCommandError::Storage);
        }
    }

    #[test]
    fn policy_and_resolver_errors_are_mapped() {
        assert_eq!(
            NetCommandError::from(UrlPolicyError::ForbiddenAddress),
            NetCommandError::ForbiddenAddress
        );
        assert_eq!(
            NetCommandError::from(UrlPolicyError::SingleLabel),
            NetCommandError::ForbiddenUrl {
                reason: ForbiddenUrlReason::SingleLabel
            }
        );
        assert_eq!(
            NetCommandError::from(ResolveError::NotFound),
            NetCommandError::Dns
        );
        assert_eq!(
            NetCommandError::from(ResolveError::Forbidden { all_lan: true }),
            NetCommandError::PrivateName
        );
        assert_eq!(
            NetCommandError::from(ResolveError::Forbidden { all_lan: false }),
            NetCommandError::ForbiddenAddress
        );
    }
}
