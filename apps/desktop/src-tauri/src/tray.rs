//! System tray icon. Native labels are hard-coded in French for the spike
//! (native i18n is out of scope).

use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Runtime};

const MENU_OPEN: &str = "open";
const MENU_MUTE: &str = "mute";
const MENU_QUIT: &str = "quit";

pub fn setup<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let open = MenuItemBuilder::with_id(MENU_OPEN, "Ouvrir Homebase").build(app)?;
    let mute = MenuItemBuilder::with_id(MENU_MUTE, "Arrêter la sonnerie").build(app)?;
    let quit = MenuItemBuilder::with_id(MENU_QUIT, "Quitter").build(app)?;
    let menu = MenuBuilder::new(app)
        .items(&[&open, &mute, &quit])
        .build()?;

    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("Homebase")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_OPEN => crate::show_main_window(app),
            MENU_MUTE => crate::schedule::mute(app),
            MENU_QUIT => crate::quit::request(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                crate::show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}
