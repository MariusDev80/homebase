//! Native file picker of the app launcher (spec app-launchers A2). Opened from Rust only: the
//! front never chooses nor sees a path. Like `backup/dialogs.rs`, the real picker exists only
//! under `cfg(not(test))` (a test binary that links the native dialog code dies, S11 of backup);
//! tests use a stand-in with the same name.

use std::path::PathBuf;

/// Blocking: called inside `spawn_blocking`. `None` = cancelled (or a choice without a file path).
pub trait AppPicker: Send + Sync {
    fn pick(&self) -> Option<PathBuf>;
}

#[cfg(not(test))]
mod native {
    use super::AppPicker;
    use std::path::PathBuf;
    use tauri::{AppHandle, Manager, Runtime};
    use tauri_plugin_dialog::DialogExt;

    pub struct NativePicker<R: Runtime>(pub AppHandle<R>);

    impl<R: Runtime> AppPicker for NativePicker<R> {
        /// The filter is only a help (the user can type `*.*`): the policy is applied afterwards
        /// by `FileInspector`. A shortcut (`.lnk`) is replaced by its target by Windows itself (S1).
        fn pick(&self) -> Option<PathBuf> {
            let builder = self
                .0
                .dialog()
                .file()
                .set_title("Choisir un programme")
                .add_filter("Programmes (*.exe)", &["exe"]);
            let builder = match self.0.get_webview_window("main") {
                Some(window) => builder.set_parent(&window),
                None => builder,
            };
            builder
                .blocking_pick_file()
                .and_then(|picked| picked.into_path().ok())
        }
    }
}

#[cfg(not(test))]
pub use native::*;

/// Test stand-in with the same name: nothing in a test binary reaches the native dialog.
#[cfg(test)]
pub use stub::*;

#[cfg(test)]
mod stub {
    use super::AppPicker;
    use std::path::PathBuf;
    use tauri::{AppHandle, Runtime};

    pub struct NativePicker<R: Runtime>(pub AppHandle<R>);

    impl<R: Runtime> AppPicker for NativePicker<R> {
        fn pick(&self) -> Option<PathBuf> {
            None
        }
    }
}
