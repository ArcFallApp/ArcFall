// Tauri #[tauri::command] handlers the frontend calls through its IPC contract.

pub mod autostart_commands;
pub mod clipboard_commands;
pub mod danger_commands;
pub mod deps_commands;
pub mod download_commands;
pub mod follow_commands;
pub mod path_commands;
pub mod power_commands;
pub mod schedule_commands;
pub mod settings_commands;
pub mod update_commands;
pub mod window_commands;

use crate::services::store_service::StoreService;
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};

#[tauri::command]
pub fn get_app_version(app_handle: AppHandle) -> String {
    app_handle.package_info().version.to_string()
}

/// `read_store` always yields an object (missing/corrupt
/// file both fall back to `{}`), but guard defensively in case a
/// hand-edited store.json ever contains a non-object top level value, since
/// `Value`'s string-keyed index-assignment panics on non-object/array
/// variants other than `Null`.
fn ensure_object(value: Value) -> Value {
    if value.is_object() {
        value
    } else {
        json!({})
    }
}

// ---- store:getPreferences / store:setPreferences ------------------------
// UI preferences kept across restarts, see
// store_service::normalize_preferences.

#[tauri::command]
pub fn get_stored_preferences(state: State<Arc<StoreService>>) -> Value {
    let data = state.inner().read();
    crate::services::store_service::normalize_preferences(data.get(crate::services::store_service::PREFERENCES_KEY))
}

/// Merges `value` into the stored preferences and returns the result.
#[tauri::command]
pub fn set_stored_preferences(value: Value, state: State<Arc<StoreService>>) -> Value {
    use crate::services::store_service::{merge_preferences, with_legacy_preferences, PREFERENCES_KEY};
    let store = state.inner();
    let _write = store.write_lock();
    let mut data = ensure_object(store.read());
    let merged = merge_preferences(data.get(PREFERENCES_KEY), &value);
    data[PREFERENCES_KEY] = with_legacy_preferences(data.get(PREFERENCES_KEY), &merged);
    let _ = store.write(&data);
    merged
}

// ---- path:getDefaultOutput ----------------------------------------------

#[tauri::command]
pub fn get_default_output(app_handle: AppHandle, state: State<Arc<StoreService>>) -> String {
    let downloads_dir = match app_handle.path().download_dir() {
        Ok(dir) => dir,
        Err(err) => {
            log::warn!("Could not resolve downloads dir, falling back to current dir: {err}");
            std::path::PathBuf::from(".")
        }
    };
    state.inner().default_output_path(&downloads_dir).to_string_lossy().to_string()
}
