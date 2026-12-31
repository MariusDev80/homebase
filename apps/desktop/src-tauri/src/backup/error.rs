use crate::net::targets::consent::GateRefusal;
use serde::Serialize;
use std::io;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum BackupError {
    Busy,
    RestartPending,
    NotFound,
    /// `dashboard_delete` refused: it is the only dashboard left.
    LastDashboard,
    /// The trash holds as many groups as it may: a configuration import is refused.
    TrashFull,
    InvalidId,
    NoDatabase,
    TooLarge,
    DiskFull,
    InvalidArchive {
        problem: ArchiveProblem,
    },
    SchemaTooNew {
        archive: i64,
        supported: i64,
    },
    InvalidImport {
        problem: ImportProblem,
    },
    /// `io::ErrorKind` name or internal code; never a path.
    Io {
        code: String,
    },
    /// Extended SQLite code or "other".
    Database {
        code: String,
    },
    /// The native restore confirmation was refused, closed, or could not be shown.
    Declined,
    /// Another native dialog is open, or one was refused less than 10 s ago.
    DialogBusy {
        retry_after_ms: u64,
    },
    /// The main window is hidden, minimised or not the active window.
    WindowHidden,
    /// `timeZone` is not a valid IANA zone (ADR-003).
    InvalidTimeZone,
}

impl From<GateRefusal> for BackupError {
    fn from(refusal: GateRefusal) -> Self {
        match refusal {
            GateRefusal::Busy { retry_after_ms } => BackupError::DialogBusy { retry_after_ms },
            GateRefusal::WindowHidden => BackupError::WindowHidden,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ArchiveProblem {
    NotZip,
    Zip64,
    TooManyEntries,
    OverlappingEntries,
    UnexpectedEntry,
    DuplicateEntry,
    EncryptedEntry,
    UnsupportedCompression,
    EntryTooLarge,
    TotalTooLarge,
    MissingManifest,
    MissingDatabase,
    InvalidManifest,
    UnsupportedFormat,
    ManifestMismatch,
    SizeMismatch,
    ChecksumMismatch,
    CorruptEntry,
    ImageTypeMismatch,
    NotSqlite,
    IntegrityFailed,
    NotHomebase,
    UnexpectedSchema,
    DirtyMigration,
    UnknownMigration,
    ForeignKeyViolation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ImportProblem {
    NotConfig,
    NotUtf8,
    NoDashboard,
    TooManyDashboards,
    TooManyWidgets,
    TooManySettings,
    InvalidId,
    DuplicateId,
    InvalidName,
    InvalidIcon,
    InvalidTheme,
    InvalidWidgetType,
    InvalidGrid,
    InvalidSortOrder,
    InvalidConfig,
    InvalidConfigVersion,
    InvalidSettingKey,
    SecretSetting,
    InvalidSettingValue,
    Constraint,
}

impl From<io::Error> for BackupError {
    fn from(e: io::Error) -> Self {
        if e.kind() == io::ErrorKind::StorageFull {
            BackupError::DiskFull
        } else {
            BackupError::Io {
                code: format!("{:?}", e.kind()),
            }
        }
    }
}

/// SQLITE_FULL (13) maps to `DiskFull`; other database errors keep their SQLite code only.
impl From<sqlx::Error> for BackupError {
    fn from(e: sqlx::Error) -> Self {
        if let sqlx::Error::Io(io_error) = e {
            return io_error.into();
        }
        let code = e
            .as_database_error()
            .and_then(|d| d.code())
            .map(|c| c.into_owned())
            .unwrap_or_else(|| "other".to_owned());
        // Raw messages stay on stderr; only the code reaches the front.
        if code == "13" {
            eprintln!("backup: sqlite disk full");
            return BackupError::DiskFull;
        }
        eprintln!("backup: database error: {e}");
        BackupError::Database { code }
    }
}

impl From<zip::result::ZipError> for BackupError {
    fn from(e: zip::result::ZipError) -> Self {
        match e {
            zip::result::ZipError::Io(io_error) => io_error.into(),
            other => {
                eprintln!("backup: zip error: {other}");
                BackupError::Io { code: "zip".into() }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn storage_full_maps_to_disk_full() {
        let e: BackupError = io::Error::from(io::ErrorKind::StorageFull).into();
        assert_eq!(e, BackupError::DiskFull);
    }

    #[test]
    fn io_error_carries_kind_only() {
        let e: BackupError = io::Error::new(io::ErrorKind::AlreadyExists, "C:/secret/path").into();
        assert_eq!(
            e,
            BackupError::Io {
                code: "AlreadyExists".into()
            }
        );
    }

    #[test]
    fn serialization_shape() {
        let json = serde_json::to_string(&BackupError::InvalidArchive {
            problem: ArchiveProblem::NotZip,
        })
        .expect("json");
        assert_eq!(json, r#"{"kind":"invalid_archive","problem":"not_zip"}"#);
        assert_eq!(
            serde_json::to_string(&BackupError::Busy).expect("json"),
            r#"{"kind":"busy"}"#
        );
    }

    #[test]
    fn restore_confirmation_variants_serialize_exactly() {
        let json = |e: BackupError| serde_json::to_string(&e).expect("json");
        assert_eq!(json(BackupError::Declined), r#"{"kind":"declined"}"#);
        assert_eq!(
            json(BackupError::DialogBusy {
                retry_after_ms: 10_000
            }),
            r#"{"kind":"dialog_busy","retryAfterMs":10000}"#
        );
        assert_eq!(
            json(BackupError::WindowHidden),
            r#"{"kind":"window_hidden"}"#
        );
        assert_eq!(
            json(BackupError::InvalidTimeZone),
            r#"{"kind":"invalid_time_zone"}"#
        );
        assert_eq!(
            json(BackupError::SchemaTooNew {
                archive: 5,
                supported: 3
            }),
            r#"{"kind":"schema_too_new","archive":5,"supported":3}"#
        );
    }

    #[test]
    fn gate_refusals_convert() {
        assert_eq!(
            BackupError::from(GateRefusal::Busy {
                retry_after_ms: 1_000
            }),
            BackupError::DialogBusy {
                retry_after_ms: 1_000
            }
        );
        assert_eq!(
            BackupError::from(GateRefusal::WindowHidden),
            BackupError::WindowHidden
        );
    }
}
