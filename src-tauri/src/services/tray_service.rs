//! Tray icon with "Show ArcFall" / background-clipboard
//! checkbox / "Quit", and double-click to show the main window.

use tauri::menu::{CheckMenuItem, MenuBuilder, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WebviewWindow, Wry};

use crate::services::clipboard_service::{default_whitelist, ClipboardService};
use crate::window::show_once::MAIN_WINDOW_LABEL;

const MENU_SHOW: &str = "tray-show";
const MENU_CLIPBOARD: &str = "tray-clipboard";
const MENU_QUIT: &str = "tray-quit";

/// The clipboard item's label changes with the state.
pub fn clipboard_label(enabled: bool) -> &'static str {
    if enabled {
        "Enabled Clipboard Watcher"
    } else {
        "Enable Background Clipboard"
    }
}

/// Managed handle to the checkbox, so `update_tray_menu` can resync it.
pub struct TrayState {
    clipboard_item: CheckMenuItem<Wry>,
}

/// `mainWindow.show(); mainWindow.focus();` — also restores a minimized window, since Tauri's
/// `show()` alone leaves it minimized.
pub fn show_main_window(app: &AppHandle) -> bool {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return false;
    };
    let _ = window.unminimize();
    let shown = window.show().is_ok();
    set_page_visible(&window, true);
    shown && window.set_focus().is_ok()
}

/// Hides the main window to the tray, and tells its page.
pub fn hide_main_window(app: &AppHandle) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        return Ok(());
    };
    // Minimized from outside (Show desktop): tao has not heard of it, and hiding rewrites the
    // window's style without WS_MINIMIZE, so it would come back off screen. Telling tao first
    // keeps it minimized under the hide; `show_main_window`'s unminimize then restores it.
    if window.is_minimized().unwrap_or(false) {
        window.minimize()?;
    }
    window.hide()?;
    set_page_visible(&window, false);
    Ok(())
}

/// Hiding a window alone leaves WebView2 drawing: the page still reads `visible` and its animation
/// frames run on at full rate in the tray (the winter snow did), so the page is told.
fn set_page_visible(window: &WebviewWindow, visible: bool) {
    let result = window.with_webview(move |webview| {
        #[cfg(windows)]
        // SAFETY: with_webview runs this on the main thread, where the controller lives.
        unsafe {
            if let Err(err) = webview.controller().SetIsVisible(visible) {
                log::warn!("could not tell the page it is {}: {err}", if visible { "shown" } else { "hidden" });
            }
        }
        #[cfg(not(windows))]
        let _ = (webview, visible);
    });
    if let Err(err) = result {
        log::warn!("could not reach the main window's webview: {err}");
    }
}

/// Builds the tray icon and its menu.
pub fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let enabled = app.state::<ClipboardService>().is_enabled();
    let show = MenuItem::with_id(app, MENU_SHOW, "Show ArcFall", true, None::<&str>)?;
    let clipboard_item = CheckMenuItem::with_id(app, MENU_CLIPBOARD, clipboard_label(enabled), true, enabled, None::<&str>)?;
    let quit = MenuItem::with_id(app, MENU_QUIT, "Quit", true, None::<&str>)?;
    let menu = MenuBuilder::new(app)
        .item(&show)
        .item(&PredefinedMenuItem::separator(app)?)
        .item(&clipboard_item)
        .item(&PredefinedMenuItem::separator(app)?)
        .item(&quit)
        .build()?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("ArcFall")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_SHOW => {
                show_main_window(app);
            }
            MENU_CLIPBOARD => {
                let service = app.state::<ClipboardService>();
                let next = !service.is_enabled();
                let result = service.set_enabled(app, next, default_whitelist());
                // The native checkbox toggles itself on click; if nothing changed (no main
                // window), put it back in step with the real state.
                update_tray_menu(app, result);
            }
            MENU_QUIT => super::shutdown::graceful_exit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } = event {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;

    app.manage(TrayState { clipboard_item });
    Ok(())
}

/// Keeps the checkbox and its label in step with
/// the watcher state, whichever side (UI or tray) changed it.
pub fn update_tray_menu(app: &AppHandle, enabled: bool) {
    let Some(tray) = app.try_state::<TrayState>() else {
        return;
    };
    let _ = tray.clipboard_item.set_checked(enabled);
    let _ = tray.clipboard_item.set_text(clipboard_label(enabled));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clipboard_label_follows_the_state() {
        assert_eq!(clipboard_label(true), "Enabled Clipboard Watcher");
        assert_eq!(clipboard_label(false), "Enable Background Clipboard");
    }
}
