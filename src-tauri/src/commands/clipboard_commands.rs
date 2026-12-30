//! `clipboard:*` and the window controls
//! that the tray relies on.

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::services::clipboard_service::{default_whitelist, ClipboardService};
use crate::services::tray_service::{hide_main_window, show_main_window};
use crate::window::show_once::MAIN_WINDOW_LABEL;

#[tauri::command]
pub fn read_clipboard_text(app: AppHandle) -> Option<String> {
    ClipboardService::read_clipboard_text(&app)
}

/// The domain list is fixed in the backend, so a compromised page cannot widen what the watcher
/// forwards; the payload is still accepted for compatibility but ignored.
#[tauri::command]
pub fn start_clipboard_watch(app: AppHandle, service: State<'_, ClipboardService>, payload: Option<Value>) -> bool {
    let _ = payload;
    let ok = service.set_enabled(&app, true, default_whitelist());
    service.broadcast_status(&app);
    ok
}

#[tauri::command]
pub fn stop_clipboard_watch(app: AppHandle, service: State<'_, ClipboardService>) -> bool {
    service.set_enabled(&app, false, Vec::new());
    service.broadcast_status(&app);
    true
}

#[tauri::command]
pub fn get_background_clipboard_status(service: State<'_, ClipboardService>) -> Value {
    json!({ "enabled": service.is_enabled() })
}

#[derive(Debug, PartialEq, Eq)]
pub enum WindowAction {
    /// The main window hides to the tray instead; other windows minimize normally.
    Minimize,
    ToggleMaximize,
    Close,
    /// File > Exit: quit the app (stopping downloads first), whatever "close to tray" says.
    Quit,
    Unknown,
}

pub fn parse_window_action(action: Option<&str>) -> WindowAction {
    match action {
        Some("minimize") => WindowAction::Minimize,
        Some("maximize") => WindowAction::ToggleMaximize,
        Some("close") => WindowAction::Close,
        Some("quit") => WindowAction::Quit,
        _ => WindowAction::Unknown,
    }
}

/// `window:action` acts on the calling window (the one whose title-bar button was clicked). Any
/// action on an existing window (even an unknown one) answers `true`.
#[tauri::command]
pub fn window_action(window: WebviewWindow, action: Option<String>) -> bool {
    let result = match parse_window_action(action.as_deref()) {
        WindowAction::Minimize if window.label() == MAIN_WINDOW_LABEL => hide_main_window(window.app_handle()),
        WindowAction::Minimize => window.minimize(),
        WindowAction::ToggleMaximize => match window.is_maximized() {
            Ok(true) => window.unmaximize(),
            _ => window.maximize(),
        },
        WindowAction::Close => window.close(),
        WindowAction::Quit => {
            crate::services::shutdown::graceful_exit(window.app_handle());
            Ok(())
        }
        WindowAction::Unknown => Ok(()),
    };
    if let Err(err) = result {
        log::warn!("window:action failed for {}: {err}", window.label());
    }
    true
}

/// `window:focusMain`.
#[tauri::command]
pub fn focus_main_window(app: AppHandle) -> bool {
    show_main_window(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_actions_parse() {
        assert_eq!(parse_window_action(Some("minimize")), WindowAction::Minimize);
        assert_eq!(parse_window_action(Some("maximize")), WindowAction::ToggleMaximize);
        assert_eq!(parse_window_action(Some("close")), WindowAction::Close);
        assert_eq!(parse_window_action(Some("quit")), WindowAction::Quit);
        assert_eq!(parse_window_action(Some("fullscreen")), WindowAction::Unknown);
        assert_eq!(parse_window_action(None), WindowAction::Unknown);
    }
}
