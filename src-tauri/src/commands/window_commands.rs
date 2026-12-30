// `dialog:selectOutput` and `log:openWindow`.
//
// Both are async commands on purpose: creating a window or a native dialog from a synchronous
// command deadlocks on Windows (WebView2), see `WebviewWindowBuilder::from_config`'s docs.

use crate::services::store_service::StoreService;
use crate::window::external_links::deny_and_open_externally;
use crate::window::renderer_log::renderer_log_line;
use crate::window::log_window::{
    log_window_path, next_log_window_label, normalize_log_window_id, LOG_WINDOW_HEIGHT, LOG_WINDOW_WIDTH,
};
use std::sync::Arc;
use tauri::{AppHandle, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

/// `dialog:selectOutput`: a native folder picker parented to the calling window. Cancel → `null`.
#[tauri::command]
pub async fn select_output(window: WebviewWindow, store: State<'_, Arc<StoreService>>) -> Result<Option<String>, ()> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_can_create_directories(true)
        .pick_folder(move |picked| {
            let _ = tx.send(picked);
        });
    let picked = rx.await.ok().flatten().and_then(|file_path| match file_path.into_path() {
        Ok(path) => Some(path.to_string_lossy().into_owned()),
        Err(err) => {
            log::warn!("dialog:selectOutput returned an unusable path: {err}");
            None
        }
    });
    Ok(store.accept_dialog_selection(picked))
}

/// `log:openWindow`: opens a new detached log window for one download, `false` for an empty id.
#[tauri::command]
pub async fn open_log_window(app: AppHandle, id: Option<String>) -> Result<bool, ()> {
    let Some(id) = normalize_log_window_id(id.as_deref()) else { return Ok(false) };
    let link_app = app.clone();
    let nav_app = app.clone();
    let built = WebviewWindowBuilder::new(&app, next_log_window_label(), WebviewUrl::App(log_window_path(&id).into()))
        .title("ArcFall")
        .inner_size(LOG_WINDOW_WIDTH, LOG_WINDOW_HEIGHT)
        .min_inner_size(LOG_WINDOW_WIDTH, LOG_WINDOW_HEIGHT)
        .decorations(false)
        .background_color(tauri::window::Color(0x12, 0x10, 0x11, 0xff))
        .visible(false)
        .on_new_window(move |url, _features| {
            deny_and_open_externally(&link_app, url.as_str(), "logWindow.setWindowOpenHandler")
        })
        .on_navigation(move |url| crate::window::external_links::allow_app_navigation(&nav_app, url, "logWindow.navigation"))
        .build();
    match built {
        Ok(_) => Ok(true),
        Err(err) => {
            log::warn!("log:openWindow failed for {id}: {err}");
            Ok(false)
        }
    }
}

/// Renderer console → `main.log` (see `window/renderer_log.rs`).
/// Fire-and-forget from the bridge; never fails.
#[tauri::command]
pub fn log_renderer(window: WebviewWindow, level: String, message: String, source: Option<String>) {
    let (log_level, line) = renderer_log_line(&level, &message, source.as_deref().unwrap_or(""), window.label());
    log::log!(log_level, "{line}");
}
