//! Start of a consented program (spec app-launchers §5.3). The only place of the crate that
//! creates a process: `CreateProcessW` through `std`, never a shell, no argument, no elevation,
//! the working directory is the folder of the program, and the child is left alone (detached).

use std::io;
use std::os::windows::process::CommandExt;
use std::path::Path;

/// Windows error codes the command maps (the others are `launch_failed`).
pub const ERROR_FILE_NOT_FOUND: i32 = 2;
pub const ERROR_PATH_NOT_FOUND: i32 = 3;
pub const ERROR_ELEVATION_REQUIRED: i32 = 740;

const CREATE_DEFAULT_ERROR_MODE: u32 = 0x0400_0000;
/// A console program gets its own console, even when Homebase is attached to the one of
/// `npm run dev`; a GUI program is not affected (S4).
const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
pub const CREATION_FLAGS: u32 = CREATE_DEFAULT_ERROR_MODE | CREATE_NEW_CONSOLE;

/// Blocking: called inside `spawn_blocking`.
pub trait Spawner: Send + Sync {
    fn spawn(&self, exe: &Path, cwd: &Path) -> io::Result<()>;
}

pub struct StdSpawner;

fn has_exe_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
}

/// `std` runs a script through the command interpreter, so anything that is not an `.exe` is
/// refused here even though the policy already did (defence in depth).
fn ensure_exe(path: &Path) -> io::Result<()> {
    if has_exe_extension(path) {
        Ok(())
    } else {
        Err(io::Error::from(io::ErrorKind::InvalidInput))
    }
}

impl Spawner for StdSpawner {
    #[allow(
        clippy::zombie_processes,
        reason = "the child is deliberately detached: it outlives Homebase (S6)"
    )]
    fn spawn(&self, exe: &Path, cwd: &Path) -> io::Result<()> {
        ensure_exe(exe)?;
        std::process::Command::new(exe)
            .current_dir(cwd)
            .creation_flags(CREATION_FLAGS)
            .spawn()
            .map(drop)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_creation_flags_are_exactly_the_specified_ones() {
        assert_eq!(CREATION_FLAGS, 0x0400_0010);
    }

    #[test]
    fn a_program_that_is_not_an_exe_is_refused_before_any_process_is_created() {
        for name in [
            r"C:\a\run.bat",
            r"C:\a\run.cmd",
            r"C:\a\x.exe.lnk",
            r"C:\a\x",
        ] {
            let error = ensure_exe(Path::new(name)).expect_err("refused");
            assert_eq!(error.kind(), io::ErrorKind::InvalidInput, "{name}");
        }
        assert!(ensure_exe(Path::new(r"C:\a\X.EXE")).is_ok());
    }

    #[test]
    fn extension_check_is_case_insensitive_and_exact() {
        assert!(has_exe_extension(Path::new(r"C:\a\X.EXE")));
        assert!(!has_exe_extension(Path::new(r"C:\a\x.exe.bat")));
        assert!(!has_exe_extension(Path::new(r"C:\a\x")));
    }
}
