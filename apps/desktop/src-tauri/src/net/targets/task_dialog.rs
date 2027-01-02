//! Two-button dialog through the Win32 task dialog API (decision N19, option A), for the consents
//! and for « Quitter » (spec reliable-reminders 7.2).
//!
//! The dialog plugin cannot give the safe button the default without making Escape and the close
//! box look like a click on a custom button, so this one dialog is built by hand. The safe button
//! (`Labels::stay`) is the default one (Enter); Escape and the close box return IDCANCEL, which
//! is not the action either. The texts are plain text: hyperlinks are never enabled.
//!
//! All the `unsafe` code of this file is one call (the crate denies `unsafe_code`), and the call
//! itself is compiled outside tests only:
//! a test binary that links comctl32 v6 dies with 0xc0000139 (S11, see `backup/dialogs.rs`).

/// Custom button of the action.
pub const ID_PROCEED: i32 = 1001;
/// Custom button of the safe choice (default). Not IDCANCEL (2), which Escape and the close box
/// return.
pub const ID_STAY: i32 = 1002;

const S_OK: i32 = 0;

/// Texts of the two custom buttons.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Labels {
    pub proceed: &'static str,
    pub stay: &'static str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    /// A click or a key press on the action button.
    Proceed,
    /// Anything else the user can do: the safe button, Escape, the close box.
    Stay,
    /// Nothing was asked: the call failed, or a text holds a NUL.
    Failed,
}

/// `Proceed` only if the call succeeded AND the pressed button is the action one. A caller that
/// needs a consent treats `Failed` as a refusal.
pub fn decision(hr: i32, pressed: i32) -> Answer {
    match (hr, pressed) {
        (S_OK, ID_PROCEED) => Answer::Proceed,
        (S_OK, _) => Answer::Stay,
        _ => Answer::Failed,
    }
}

#[cfg(all(not(windows), not(test)))]
compile_error!(
    "Homebase is a Windows-only application: its native dialogs need the Win32 task dialog"
);

#[cfg(all(windows, not(test)))]
pub use ffi::show;

/// Test-only access to the NUL-aware UTF-16 conversion of the dialog texts.
#[cfg(all(windows, test))]
pub(crate) use config::wide;

/// Construction of the dialog description. Compiled in tests too (it never references the call
/// itself, so a test binary does not import comctl32).
#[cfg(windows)]
mod config {
    use super::{Labels, ID_PROCEED, ID_STAY};
    use std::ffi::c_void;
    use windows_sys::Win32::UI::Controls::{
        TASKDIALOGCONFIG, TASKDIALOG_BUTTON, TDF_ALLOW_DIALOG_CANCELLATION,
        TDF_POSITION_RELATIVE_TO_WINDOW, TD_WARNING_ICON,
    };

    /// UTF-16, NUL-terminated. `None` if the text contains a NUL (it would be cut short: closed
    /// failure rather than a silently altered text).
    pub fn wide(text: &str) -> Option<Vec<u16>> {
        if text.contains('\0') {
            return None;
        }
        Some(text.encode_utf16().chain(std::iter::once(0)).collect())
    }

    /// The configuration and the buffers its pointers refer to. The buffers live on the heap
    /// (`Vec`, `Box`), so moving this struct does not invalidate any pointer of `config`.
    // The buffers are read through the raw pointers of `config` only: they are kept alive here.
    #[allow(dead_code)]
    pub struct Built {
        pub config: TASKDIALOGCONFIG,
        pub title: Vec<u16>,
        pub body: Vec<u16>,
        pub proceed: Vec<u16>,
        pub stay: Vec<u16>,
        pub buttons: Box<[TASKDIALOG_BUTTON; 2]>,
    }

    pub fn build(hwnd: isize, title: &str, body: &str, labels: Labels) -> Option<Built> {
        let title = wide(title)?;
        let body = wide(body)?;
        let proceed = wide(labels.proceed)?;
        let stay = wide(labels.stay)?;
        let buttons = Box::new([
            TASKDIALOG_BUTTON {
                nButtonID: ID_PROCEED,
                pszButtonText: proceed.as_ptr(),
            },
            TASKDIALOG_BUTTON {
                nButtonID: ID_STAY,
                pszButtonText: stay.as_ptr(),
            },
        ]);
        let mut config = TASKDIALOGCONFIG {
            cbSize: std::mem::size_of::<TASKDIALOGCONFIG>() as u32,
            hwndParent: hwnd as *mut c_void,
            dwFlags: TDF_ALLOW_DIALOG_CANCELLATION | TDF_POSITION_RELATIVE_TO_WINDOW,
            pszWindowTitle: title.as_ptr(),
            pszContent: body.as_ptr(),
            cButtons: buttons.len() as u32,
            pButtons: buttons.as_ptr(),
            nDefaultButton: ID_STAY,
            ..Default::default()
        };
        config.Anonymous1.pszMainIcon = TD_WARNING_ICON;
        Some(Built {
            config,
            title,
            body,
            proceed,
            stay,
            buttons,
        })
    }
}

/// The only `unsafe` block of this file (the crate denies `unsafe_code`).
#[cfg(all(windows, not(test)))]
#[allow(unsafe_code)]
mod ffi {
    use super::config::build;
    use super::{decision, Answer, Labels};
    use std::ptr::null_mut;
    use windows_sys::Win32::UI::Controls::TaskDialogIndirect;

    /// Blocking dialog. With an owner (`hwnd` not 0) it is modal for that window and must run on
    /// the thread that owns it (the main thread); with `hwnd` 0 it has no owner and may run on
    /// any thread. A text containing a NUL is `Failed`.
    pub fn show(hwnd: isize, title: &str, body: &str, labels: Labels) -> Answer {
        let Some(built) = build(hwnd, title, body, labels) else {
            return Answer::Failed;
        };
        let mut pressed: i32 = 0;
        // SAFETY: `built.config` is fully initialised with `cbSize` correct. Every pointer in it
        // (title, body, the button array and its label buffers) points to a live, NUL-terminated
        // UTF-16 buffer or array owned by `built`, which outlives the call. The out-parameter
        // `pressed` is a valid `i32`; the two optional out-parameters are null, which the API
        // allows. No callback is set. `hwndParent` is null (no owner) or a handle of a window of
        // the calling thread.
        let hr = unsafe { TaskDialogIndirect(&built.config, &mut pressed, null_mut(), null_mut()) };
        decision(hr, pressed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const IDCANCEL: i32 = 2;
    const IDOK: i32 = 1;
    const E_FAIL: i32 = 0x8000_4005_u32 as i32;

    #[test]
    fn only_a_successful_action_button_proceeds() {
        assert_eq!(decision(S_OK, ID_PROCEED), Answer::Proceed);
    }

    #[test]
    fn every_other_button_of_a_successful_call_stays() {
        for pressed in [ID_STAY, IDCANCEL, IDOK, 0] {
            assert_eq!(decision(S_OK, pressed), Answer::Stay, "{pressed}");
        }
    }

    #[test]
    fn a_failed_call_is_not_an_answer() {
        for hr in [E_FAIL, 1] {
            for pressed in [ID_PROCEED, ID_STAY, 0] {
                assert_eq!(decision(hr, pressed), Answer::Failed, "{hr} {pressed}");
            }
        }
    }

    #[test]
    fn custom_ids_do_not_collide_with_the_standard_ones() {
        for id in [ID_PROCEED, ID_STAY] {
            assert!(id > 100);
        }
        assert_ne!(ID_PROCEED, ID_STAY);
    }

    #[cfg(windows)]
    mod built {
        use super::super::config::{build, wide};
        use super::super::{Labels, ID_PROCEED, ID_STAY};
        use windows_sys::Win32::UI::Controls::{
            TASKDIALOGCONFIG, TDF_ALLOW_DIALOG_CANCELLATION, TDF_POSITION_RELATIVE_TO_WINDOW,
        };

        const LABELS: Labels = Labels {
            proceed: "Faire",
            stay: "Rester",
        };

        #[test]
        fn the_configuration_defaults_to_the_safe_button_and_allows_escape() {
            let b = build(42, "titre", "corps", LABELS).expect("built");
            // Packed struct: copy every field by value, never by reference.
            let c = b.config;
            let (default_button, flags, callback) = (c.nDefaultButton, c.dwFlags, c.pfCallback);
            let (common, size, parent) = (c.dwCommonButtons, c.cbSize, c.hwndParent);
            let (count, buttons) = (c.cButtons, c.pButtons);
            assert_eq!(default_button, ID_STAY);
            assert_eq!(
                flags,
                TDF_ALLOW_DIALOG_CANCELLATION | TDF_POSITION_RELATIVE_TO_WINDOW
            );
            assert!(callback.is_none());
            assert_eq!(common, 0);
            assert_eq!(size as usize, std::mem::size_of::<TASKDIALOGCONFIG>());
            assert_eq!(parent as isize, 42);
            assert_eq!(count, 2);
            assert_eq!(buttons, b.buttons.as_ptr());
        }

        #[test]
        fn an_ownerless_dialog_has_a_null_parent() {
            let b = build(0, "titre", "corps", LABELS).expect("built");
            let c = b.config;
            let parent = c.hwndParent;
            assert!(parent.is_null());
        }

        #[test]
        fn the_buttons_carry_the_given_labels_action_first() {
            let b = build(1, "t", "c", LABELS).expect("built");
            // Packed fields: copy by value, never by reference.
            let (first, second) = (b.buttons[0], b.buttons[1]);
            let (id1, id2) = (first.nButtonID, second.nButtonID);
            let (p1, p2) = (first.pszButtonText, second.pszButtonText);
            assert_eq!((id1, id2), (ID_PROCEED, ID_STAY));
            assert_eq!(p1, b.proceed.as_ptr());
            assert_eq!(p2, b.stay.as_ptr());
            let text = |v: &[u16]| String::from_utf16(&v[..v.len() - 1]).unwrap();
            assert_eq!(text(&b.proceed), "Faire");
            assert_eq!(text(&b.stay), "Rester");
            assert_eq!(b.proceed.last(), Some(&0));
        }

        #[test]
        fn a_text_with_a_nul_is_refused() {
            assert!(wide("a\0b").is_none());
            assert!(build(1, "a\0b", "c", LABELS).is_none());
            assert!(build(1, "a", "c\0", LABELS).is_none());
            assert_eq!(wide("é"), Some(vec![0xE9, 0]));
        }
    }
}
