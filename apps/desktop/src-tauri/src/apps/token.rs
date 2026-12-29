//! Per-installation key of the consent seal (spec app-launchers §5.5). 128 random bits in a file
//! at the root of the data folder, never in the database, an archive or an export, never logged.
//! Three distinct cases when it is read: absent (created), present but invalid (replaced, every
//! sealed row becomes « to confirm »), and any other I/O error (`Storage`, file left as is,
//! nothing cached, next call tries again).

use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const KEY_FILE: &str = "app-launchers.id";
/// A valid key file is 32 characters: nothing longer is worth reading.
const MAX_READ_BYTES: u64 = 256;

pub(crate) type Key = [u8; 16];

/// The key could not be read or written (`storage`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct KeyUnavailable;

/// The file operations of the key, injected so that a test can make them fail.
pub(crate) trait KeyIo: Send + Sync {
    /// Content of the file, `ErrorKind::NotFound` when absent.
    fn read(&self, path: &Path) -> io::Result<Vec<u8>>;
    /// Creates the file, `ErrorKind::AlreadyExists` when it is there.
    fn create_new(&self, path: &Path, contents: &[u8]) -> io::Result<()>;
    /// Replaces the content of the existing file.
    fn overwrite(&self, path: &Path, contents: &[u8]) -> io::Result<()>;
}

pub(crate) struct StdKeyIo;

fn write_synced(mut file: File, contents: &[u8]) -> io::Result<()> {
    file.write_all(contents)?;
    file.sync_all()
}

impl KeyIo for StdKeyIo {
    fn read(&self, path: &Path) -> io::Result<Vec<u8>> {
        let mut bytes = Vec::new();
        File::open(path)?
            .take(MAX_READ_BYTES)
            .read_to_end(&mut bytes)?;
        Ok(bytes)
    }

    fn create_new(&self, path: &Path, contents: &[u8]) -> io::Result<()> {
        let file = OpenOptions::new().write(true).create_new(true).open(path)?;
        write_synced(file, contents)
    }

    fn overwrite(&self, path: &Path, contents: &[u8]) -> io::Result<()> {
        write_synced(File::create(path)?, contents)
    }
}

/// The key of this installation, read at first need and kept in memory.
pub(crate) struct InstallKey {
    path: PathBuf,
    io: Box<dyn KeyIo>,
    cached: Mutex<Option<Key>>,
}

fn to_hex(key: &Key) -> String {
    key.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// 32 lowercase hexadecimal characters, once the line end is trimmed.
fn parse(bytes: &[u8]) -> Option<Key> {
    let text = std::str::from_utf8(bytes)
        .ok()?
        .trim_end_matches(['\r', '\n']);
    if text.len() != 32 {
        return None;
    }
    let mut key = [0_u8; 16];
    for (slot, pair) in key.iter_mut().zip(text.as_bytes().chunks(2)) {
        let digit = |b: u8| match b {
            b'0'..=b'9' => Some(b - b'0'),
            b'a'..=b'f' => Some(b - b'a' + 10),
            _ => None,
        };
        *slot = digit(pair[0])? << 4 | digit(pair[1])?;
    }
    Some(key)
}

fn fresh_key() -> Result<Key, KeyUnavailable> {
    let mut key = [0_u8; 16];
    getrandom::fill(&mut key).map_err(|_| KeyUnavailable)?;
    Ok(key)
}

impl InstallKey {
    /// `root` is the data folder (the one that holds the database).
    pub(crate) fn new(root: &Path) -> Self {
        Self::with_io(root, Box::new(StdKeyIo))
    }

    pub(crate) fn with_io(root: &Path, io: Box<dyn KeyIo>) -> Self {
        Self {
            path: root.join(KEY_FILE),
            io,
            cached: Mutex::new(None),
        }
    }

    /// The key; created or replaced if need be. An error caches nothing.
    pub(crate) fn get(&self) -> Result<Key, KeyUnavailable> {
        let mut cached = self.cached.lock().map_err(|_| KeyUnavailable)?;
        if let Some(key) = *cached {
            return Ok(key);
        }
        let key = self.load()?;
        *cached = Some(key);
        Ok(key)
    }

    fn load(&self) -> Result<Key, KeyUnavailable> {
        match self.io.read(&self.path) {
            Ok(bytes) => match parse(&bytes) {
                Some(key) => Ok(key),
                None => {
                    let key = fresh_key()?;
                    self.io
                        .overwrite(&self.path, to_hex(&key).as_bytes())
                        .map_err(|_| KeyUnavailable)?;
                    Ok(key)
                }
            },
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let key = fresh_key()?;
                match self.io.create_new(&self.path, to_hex(&key).as_bytes()) {
                    Ok(()) => Ok(key),
                    // Lost a race: another call created it first, read what it wrote.
                    Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                        let bytes = self.io.read(&self.path).map_err(|_| KeyUnavailable)?;
                        parse(&bytes).ok_or(KeyUnavailable)
                    }
                    Err(_) => Err(KeyUnavailable),
                }
            }
            Err(_) => Err(KeyUnavailable),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use tempfile::TempDir;

    fn key_file(dir: &TempDir) -> PathBuf {
        dir.path().join(KEY_FILE)
    }

    #[test]
    fn the_key_is_created_then_read_back_identically() {
        let dir = TempDir::new().expect("dir");
        let first = InstallKey::new(dir.path()).get().expect("key");
        let text = fs::read_to_string(key_file(&dir)).expect("file");
        assert_eq!(text.len(), 32);
        assert!(text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
        assert_eq!(parse(text.as_bytes()), Some(first));
        // A new holder (a restart) reads the same key, and so does the cached one.
        let again = InstallKey::new(dir.path());
        assert_eq!(again.get(), Ok(first));
        assert_eq!(again.get(), Ok(first));
        assert_eq!(fs::read_to_string(key_file(&dir)).expect("file"), text);
    }

    #[test]
    fn two_installations_have_different_keys() {
        let a = TempDir::new().expect("dir");
        let b = TempDir::new().expect("dir");
        assert_ne!(
            InstallKey::new(a.path()).get().expect("a"),
            InstallKey::new(b.path()).get().expect("b")
        );
    }

    #[test]
    fn a_line_end_after_the_key_is_tolerated() {
        let dir = TempDir::new().expect("dir");
        fs::write(key_file(&dir), format!("{}\r\n", "ab".repeat(16))).expect("write");
        assert_eq!(InstallKey::new(dir.path()).get(), Ok([0xAB; 16]));
        assert_eq!(
            fs::read_to_string(key_file(&dir)).expect("file"),
            format!("{}\r\n", "ab".repeat(16)),
            "a valid file is never rewritten"
        );
    }

    #[test]
    fn invalid_content_is_replaced() {
        for bad in [
            "".to_owned(),
            "abc".to_owned(),
            "AB".repeat(16),
            "zz".repeat(16),
            "ab".repeat(17),
            format!("{}x", "ab".repeat(16)),
        ] {
            let dir = TempDir::new().expect("dir");
            fs::write(key_file(&dir), &bad).expect("write");
            let key = InstallKey::new(dir.path()).get().expect("key");
            let text = fs::read_to_string(key_file(&dir)).expect("file");
            assert_ne!(text, bad, "{bad:?}");
            assert_eq!(parse(text.as_bytes()), Some(key), "{bad:?}");
        }
    }

    #[test]
    fn non_utf8_content_is_replaced() {
        let dir = TempDir::new().expect("dir");
        fs::write(key_file(&dir), [0xFF_u8, 0xFE, 0x00]).expect("write");
        let key = InstallKey::new(dir.path()).get().expect("key");
        assert_eq!(
            parse(fs::read_to_string(key_file(&dir)).expect("file").as_bytes()),
            Some(key)
        );
    }

    #[test]
    fn a_missing_folder_is_a_storage_error() {
        let dir = TempDir::new().expect("dir");
        let holder = InstallKey::new(&dir.path().join("absent"));
        assert_eq!(holder.get(), Err(KeyUnavailable));
        assert!(!dir.path().join("absent").exists());
    }

    /// Fails like a locked or forbidden file: reading is denied until `denied` is cleared.
    struct Flaky {
        denied: Arc<AtomicBool>,
        refuse_create: bool,
    }

    impl KeyIo for Flaky {
        fn read(&self, path: &Path) -> io::Result<Vec<u8>> {
            if self.denied.load(Ordering::SeqCst) {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            StdKeyIo.read(path)
        }

        fn create_new(&self, path: &Path, contents: &[u8]) -> io::Result<()> {
            if self.refuse_create {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
            StdKeyIo.create_new(path, contents)
        }

        fn overwrite(&self, path: &Path, contents: &[u8]) -> io::Result<()> {
            StdKeyIo.overwrite(path, contents)
        }
    }

    #[test]
    fn an_unreadable_file_is_left_alone_and_retried() {
        let dir = TempDir::new().expect("dir");
        let key = [0x11_u8; 16];
        fs::write(key_file(&dir), to_hex(&key)).expect("write");
        let denied = Arc::new(AtomicBool::new(true));
        let holder = InstallKey::with_io(
            dir.path(),
            Box::new(Flaky {
                denied: denied.clone(),
                refuse_create: false,
            }),
        );
        assert_eq!(holder.get(), Err(KeyUnavailable));
        assert_eq!(holder.get(), Err(KeyUnavailable));
        assert_eq!(
            fs::read_to_string(key_file(&dir)).expect("file"),
            to_hex(&key),
            "content unchanged"
        );
        denied.store(false, Ordering::SeqCst);
        assert_eq!(holder.get(), Ok(key));
    }

    #[test]
    fn a_failed_creation_is_a_storage_error_and_is_retried() {
        let dir = TempDir::new().expect("dir");
        let holder = InstallKey::with_io(
            dir.path(),
            Box::new(Flaky {
                denied: Arc::new(AtomicBool::new(false)),
                refuse_create: true,
            }),
        );
        assert_eq!(holder.get(), Err(KeyUnavailable));
        assert!(!key_file(&dir).exists());
        let healthy = InstallKey::new(dir.path());
        assert!(healthy.get().is_ok());
    }

    /// Another call creates the file between our read and our creation.
    struct Racing {
        reads: Mutex<u32>,
    }

    impl KeyIo for Racing {
        fn read(&self, path: &Path) -> io::Result<Vec<u8>> {
            let mut reads = self.reads.lock().expect("lock");
            *reads += 1;
            if *reads == 1 {
                return Err(io::ErrorKind::NotFound.into());
            }
            StdKeyIo.read(path)
        }

        fn create_new(&self, path: &Path, _contents: &[u8]) -> io::Result<()> {
            StdKeyIo.create_new(path, to_hex(&[0x22; 16]).as_bytes())?;
            Err(io::ErrorKind::AlreadyExists.into())
        }

        fn overwrite(&self, path: &Path, contents: &[u8]) -> io::Result<()> {
            StdKeyIo.overwrite(path, contents)
        }
    }

    #[test]
    fn a_lost_creation_race_reads_the_winner() {
        let dir = TempDir::new().expect("dir");
        let holder = InstallKey::with_io(
            dir.path(),
            Box::new(Racing {
                reads: Mutex::new(0),
            }),
        );
        assert_eq!(holder.get(), Ok([0x22; 16]));
    }
}
