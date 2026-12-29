//! Consent dialog through the Win32 task dialog API (decision N19, option A).
//!
//! The dialog plugin cannot give « Annuler » the default button without making Escape and the
//! close box look like a click on a custom button, so this one dialog is built by hand. « Annuler »
//! is the default button (Enter refuses); Escape and the close box return IDCANCEL (refusal).
//!
//! All the `unsafe` code of the crate lives here (the crate denies `unsafe_code`), and the call
//! itself is compiled outside tests only:
//! a test binary that links comctl32 v6 dies with 0xc0000139 (S11, see `backup/dialogs.rs`).

/// Custom button « Autoriser ».
pub const ID_ALLOW: i32 = 1001;
/// Custom button « Annuler » (default). Not IDCANCEL (2), which Escape and the close box return.
pub const ID_CANCEL_CUSTOM: i32 = 1002;

const S_OK: i32 = 0;

/// Consent only if the call succeeded AND the pressed button is « Autoriser ». Anything else
/// (the other button, Escape, the close box, an unexpected id, a failed call) is a refusal.
pub fn decision(hr: i32, pressed: i32) -> bool {
    hr == S_OK && pressed == ID_ALLOW
}

#[cfg(all(not(windows), not(test)))]
compile_error!(
    "Homebase is a Windows-only application: the consent dialog needs the Win32 task dialog"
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
    use super::{ID_ALLOW, ID_CANCEL_CUSTOM};
    use std::ffi::c_void;
    use windows_sys::Win32::UI::Controls::{
        TASKDIALOGCONFIG, TASKDIALOG_BUTTON, TDF_ALLOW_DIALOG_CANCELLATION,
        TDF_POSITION_RELATIVE_TO_WINDOW, TD_WARNING_ICON,
    };

    pub const LABEL_ALLOW: &str = "Autoriser";
    pub const LABEL_CANCEL: &str = "Annuler";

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
        pub allow: Vec<u16>,
        pub cancel: Vec<u16>,
        pub buttons: Box<[TASKDIALOG_BUTTON; 2]>,
    }

    pub fn build(hwnd: isize, title: &str, body: &str) -> Option<Built> {
        let title = wide(title)?;
        let body = wide(body)?;
        let allow = wide(LABEL_ALLOW)?;
        let cancel = wide(LABEL_CANCEL)?;
        let buttons = Box::new([
            TASKDIALOG_BUTTON {
                nButtonID: ID_ALLOW,
                pszButtonText: allow.as_ptr(),
            },
            TASKDIALOG_BUTTON {
                nButtonID: ID_CANCEL_CUSTOM,
                pszButtonText: cancel.as_ptr(),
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
            nDefaultButton: ID_CANCEL_CUSTOM,
            ..Default::default()
        };
        config.Anonymous1.pszMainIcon = TD_WARNING_ICON;
        Some(Built {
            config,
            title,
            body,
            allow,
            cancel,
            buttons,
        })
    }
}

/// The only place of the crate that may use `unsafe` (the crate denies `unsafe_code`).
#[cfg(all(windows, not(test)))]
#[allow(unsafe_code)]
mod ffi {
    use super::config::build;
    use super::decision;
    use std::ptr::null_mut;
    use windows_sys::Win32::UI::Controls::TaskDialogIndirect;

    /// Blocking modal dialog owned by `hwnd`. Must run on the thread that owns that window (the
    /// main thread). `true` only for a click or an Enter on « Autoriser ». A text containing a
    /// NUL is a refusal.
    pub fn show(hwnd: isize, title: &str, body: &str) -> bool {
        let Some(built) = build(hwnd, title, body) else {
            return false;
        };
        let mut pressed: i32 = 0;
        // SAFETY: `built.config` is fully initialised with `cbSize` correct. Every pointer in it
        // (title, body, the button array and its label buffers) points to a live, NUL-terminated
        // UTF-16 buffer or array owned by `built`, which outlives the call. The out-parameter
        // `pressed` is a valid `i32`; the two optional out-parameters are null, which the API
        // allows. No callback is set.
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
    fn only_a_successful_allow_is_a_consent() {
        assert!(decision(S_OK, ID_ALLOW));
    }

    #[test]
    fn every_other_outcome_is_a_refusal() {
        assert!(!decision(S_OK, ID_CANCEL_CUSTOM));
        assert!(!decision(S_OK, IDCANCEL));
        assert!(!decision(S_OK, IDOK));
        assert!(!decision(S_OK, 0));
        assert!(!decision(E_FAIL, ID_ALLOW));
        assert!(!decision(1, ID_ALLOW));
    }

    #[test]
    fn custom_ids_do_not_collide_with_the_standard_ones() {
        for id in [ID_ALLOW, ID_CANCEL_CUSTOM] {
            assert!(id > 100);
        }
        assert_ne!(ID_ALLOW, ID_CANCEL_CUSTOM);
    }
    #[cfg(windows)]
    mod built {
        use super::super::config::{build, wide, LABEL_ALLOW, LABEL_CANCEL};
        use super::super::{ID_ALLOW, ID_CANCEL_CUSTOM};
        use windows_sys::Win32::UI::Controls::{
            TASKDIALOGCONFIG, TDF_ALLOW_DIALOG_CANCELLATION, TDF_POSITION_RELATIVE_TO_WINDOW,
        };

        #[test]
        fn the_configuration_defaults_to_cancel_and_allows_escape() {
            let b = build(42, "titre", "corps").expect("built");
            // Packed struct: copy every field by value, never by reference.
            let c = b.config;
            let (default_button, flags, callback) = (c.nDefaultButton, c.dwFlags, c.pfCallback);
            let (common, size, parent) = (c.dwCommonButtons, c.cbSize, c.hwndParent);
            let (count, buttons) = (c.cButtons, c.pButtons);
            assert_eq!(default_button, ID_CANCEL_CUSTOM);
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
        fn the_buttons_are_allow_then_cancel() {
            let b = build(1, "t", "c").expect("built");
            // Packed fields: copy by value, never by reference.
            let (first, second) = (b.buttons[0], b.buttons[1]);
            let (id1, id2) = (first.nButtonID, second.nButtonID);
            let (p1, p2) = (first.pszButtonText, second.pszButtonText);
            assert_eq!((id1, id2), (ID_ALLOW, ID_CANCEL_CUSTOM));
            assert_eq!(p1, b.allow.as_ptr());
            assert_eq!(p2, b.cancel.as_ptr());
            let text = |v: &[u16]| String::from_utf16(&v[..v.len() - 1]).unwrap();
            assert_eq!(text(&b.allow), "Autoriser");
            assert_eq!(text(&b.cancel), "Annuler");
            assert_eq!((LABEL_ALLOW, LABEL_CANCEL), ("Autoriser", "Annuler"));
            assert_eq!(b.allow.last(), Some(&0));
        }

        #[test]
        fn a_text_with_a_nul_is_refused() {
            assert!(wide("a\0b").is_none());
            assert!(build(1, "a\0b", "c").is_none());
            assert!(build(1, "a", "c\0").is_none());
            assert_eq!(wide("é"), Some(vec![0xE9, 0]));
        }
    }
}
