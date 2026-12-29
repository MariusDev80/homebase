//! What the disk says about a picked file (spec app-launchers §5.2, `StdInspector`). Only
//! `std::fs` is used: metadata, canonical path, and the `Zone.Identifier` stream.

use super::path_policy::{
    check_attributes, check_picked, is_from_internet, strip_canonical, Unsupported,
};
use std::fs::{self, File};
use std::io::Read;
use std::os::windows::fs::MetadataExt;
use std::path::Path;

/// Longest part of the `Zone.Identifier` stream that is read (A12).
const MAX_ZONE_BYTES: u64 = 1024;

/// Facts relevant to the consent and to the fingerprint (size and write time, A4 b).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileFacts {
    /// Canonical local path `X:\…`, never `\\?\` nor UNC.
    pub path: String,
    pub size: u64,
    /// FILETIME (100 ns ticks since 1601, UTC).
    pub write_time: u64,
    pub from_internet: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InspectError {
    Unsupported(Unsupported),
    /// Absent, or not readable by Homebase: it cannot be used either way.
    Missing,
}

impl From<Unsupported> for InspectError {
    fn from(reason: Unsupported) -> Self {
        Self::Unsupported(reason)
    }
}

pub trait FileInspector: Send + Sync {
    fn inspect(&self, picked: &Path) -> Result<FileFacts, InspectError>;
}

pub struct StdInspector;

impl FileInspector for StdInspector {
    /// `check_picked`, then the picked file itself (a link is refused, not followed), then the
    /// canonical path (an intermediate junction is followed, the final file must not be a link).
    fn inspect(&self, picked: &Path) -> Result<FileFacts, InspectError> {
        check_picked(picked)?;
        let meta = fs::symlink_metadata(picked).map_err(|_| InspectError::Missing)?;
        check_attributes(meta.file_attributes(), meta.file_size())?;
        let canonical = fs::canonicalize(picked).map_err(|_| InspectError::Missing)?;
        let path = strip_canonical(&canonical)?;
        let meta = fs::symlink_metadata(&path).map_err(|_| InspectError::Missing)?;
        check_attributes(meta.file_attributes(), meta.file_size())?;
        Ok(FileFacts {
            from_internet: read_zone(&path),
            size: meta.file_size(),
            write_time: meta.last_write_time(),
            path,
        })
    }
}

/// Absent stream, unreadable stream or odd content: not from the Internet.
fn read_zone(path: &str) -> bool {
    let Ok(file) = File::open(format!("{path}:Zone.Identifier")) else {
        return false;
    };
    let mut bytes = Vec::new();
    if file.take(MAX_ZONE_BYTES).read_to_end(&mut bytes).is_err() {
        return false;
    }
    is_from_internet(&String::from_utf8_lossy(&bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn exe(dir: &TempDir, name: &str, content: &[u8]) -> std::path::PathBuf {
        let path = dir.path().join(name);
        fs::write(&path, content).expect("write");
        path
    }

    fn expected_path(path: &Path) -> String {
        strip_canonical(&fs::canonicalize(path).expect("canonical")).expect("strip")
    }

    #[test]
    fn a_regular_exe_gives_its_facts() {
        let dir = TempDir::new().expect("dir");
        let path = exe(&dir, "App.exe", b"MZ0123456789");
        let facts = StdInspector.inspect(&path).expect("facts");
        assert_eq!(facts.path, expected_path(&path));
        assert!(!facts.path.starts_with(r"\\"));
        assert_eq!(facts.size, 12);
        assert!(facts.write_time > 0);
        assert!(!facts.from_internet);
        let again = StdInspector.inspect(&path).expect("facts");
        assert_eq!(again, facts);
    }

    #[test]
    fn the_internet_mark_is_read_from_the_stream() {
        let dir = TempDir::new().expect("dir");
        let path = exe(&dir, "dl.exe", b"MZ0123456789");
        let stream = format!("{}:Zone.Identifier", path.display());
        fs::write(stream, "[ZoneTransfer]\r\nZoneId=3\r\n").expect("stream");
        assert!(StdInspector.inspect(&path).expect("facts").from_internet);
    }

    #[test]
    fn an_absent_file_is_missing() {
        let dir = TempDir::new().expect("dir");
        let path = dir.path().join("nope.exe");
        assert_eq!(StdInspector.inspect(&path), Err(InspectError::Missing));
    }

    #[test]
    fn policy_refusals_come_back_as_unsupported() {
        let dir = TempDir::new().expect("dir");
        let script = exe(&dir, "run.bat", b"echo");
        assert_eq!(
            StdInspector.inspect(&script),
            Err(InspectError::Unsupported(Unsupported::Extension))
        );
        let empty = exe(&dir, "empty.exe", b"");
        assert_eq!(
            StdInspector.inspect(&empty),
            Err(InspectError::Unsupported(Unsupported::Empty))
        );
        let folder = dir.path().join("folder.exe");
        fs::create_dir(&folder).expect("dir");
        assert_eq!(
            StdInspector.inspect(&folder),
            Err(InspectError::Unsupported(Unsupported::NotAFile))
        );
        assert_eq!(
            StdInspector.inspect(Path::new(r"\\127.0.0.1\share\x.exe")),
            Err(InspectError::Unsupported(Unsupported::Network))
        );
        assert_eq!(
            StdInspector.inspect(Path::new("x.exe")),
            Err(InspectError::Unsupported(Unsupported::Path))
        );
    }

    #[test]
    fn a_symbolic_link_is_refused_when_it_can_be_created() {
        let dir = TempDir::new().expect("dir");
        let target = exe(&dir, "real.exe", b"MZ0123456789");
        let link = dir.path().join("link.exe");
        if std::os::windows::fs::symlink_file(&target, &link).is_err() {
            // No privilege to create symbolic links on this machine.
            return;
        }
        assert_eq!(
            StdInspector.inspect(&link),
            Err(InspectError::Unsupported(Unsupported::Link))
        );
    }
}
