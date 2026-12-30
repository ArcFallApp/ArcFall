// `path:exists`, `path:open`, `path:reveal`, `path:delete`.
//
// Every command first runs `StoreService::assert_path_allowed` (the target must sit inside an
// allowed output root) and, like `storeService.handlePathIpcError`, answers `false` with a
// warning instead of an error when the check or the operation fails. Opening/revealing uses
// tauri-plugin-opener from Rust only; no opener permission is granted to the webview.

use crate::services::path_service;
use crate::services::store_service::StoreService;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

fn downloads_dir(app_handle: &AppHandle) -> PathBuf {
    app_handle.path().download_dir().unwrap_or_else(|err| {
        log::warn!("Could not resolve downloads dir, falling back to current dir: {err}");
        PathBuf::from(".")
    })
}

/// `assert_path_allowed`, logging a refusal; `None` means "answer false".
fn allowed(channel: &str, path: &str, app_handle: &AppHandle, store: &StoreService) -> Option<PathBuf> {
    match store.assert_path_allowed(path, &downloads_dir(app_handle)) {
        Ok(safe) => Some(safe),
        Err(reason) => {
            log::warn!("{channel} rejected: target={path:?} reason={reason}");
            None
        }
    }
}

#[tauri::command]
pub fn path_exists(path: String, app_handle: AppHandle, state: State<Arc<StoreService>>) -> bool {
    allowed("path:exists", &path, &app_handle, &state).is_some_and(|safe| safe.exists())
}

#[tauri::command]
pub fn open_path(path: String, app_handle: AppHandle, state: State<Arc<StoreService>>) -> bool {
    let Some(safe) = allowed("path:open", &path, &app_handle, &state) else { return false };
    match app_handle.opener().open_path(safe.to_string_lossy(), None::<&str>) {
        Ok(()) => true,
        Err(err) => {
            log::warn!("path:open failed: path={} reason={err}", safe.display());
            false
        }
    }
}

#[tauri::command]
pub fn reveal_path(path: String, app_handle: AppHandle, state: State<Arc<StoreService>>) -> bool {
    let Some(safe) = allowed("path:reveal", &path, &app_handle, &state) else { return false };
    match app_handle.opener().reveal_item_in_dir(&safe) {
        Ok(()) => true,
        Err(err) => {
            log::warn!("path:reveal failed: path={} reason={err}", safe.display());
            false
        }
    }
}

/// Tools > Open App Folder: the app's own data folder (logs, settings, components), which sits
/// outside the output roots, so it takes no path from the webview and opens that one folder only.
#[tauri::command]
pub fn open_app_data_dir(app_handle: AppHandle) -> bool {
    let dir = match app_handle.path().config_dir() {
        Ok(base) => base.join(arcfall_core::ids::DATA_DIR_NAME),
        Err(err) => {
            log::warn!("app:openDataDir could not resolve the config dir: {err}");
            return false;
        }
    };
    match app_handle.opener().open_path(dir.to_string_lossy(), None::<&str>) {
        Ok(()) => true,
        Err(err) => {
            log::warn!("app:openDataDir failed: path={} reason={err}", dir.display());
            false
        }
    }
}

/// Unlike the other path commands this answers a status string, not a bool, so the UI can say
/// *why* a delete failed: "deleted" | "inUse" (another program holds the file) | "failed".
#[tauri::command]
pub fn delete_path(path: String, app_handle: AppHandle, state: State<Arc<StoreService>>) -> &'static str {
    let Some(safe) = allowed("path:delete", &path, &app_handle, &state) else { return "failed" };
    delete_outcome(path_service::remove_file_force(&safe), &path)
}

fn delete_outcome(result: Result<(), path_service::RemoveError>, path: &str) -> &'static str {
    match result {
        Ok(()) => "deleted",
        Err(reason) => {
            log::warn!("path:delete rejected: target={path:?} reason={reason}");
            match reason {
                path_service::RemoveError::InUse => "inUse",
                path_service::RemoveError::Other(_) => "failed",
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::path_service::RemoveError;

    #[test]
    fn delete_outcome_maps_each_result_to_a_status_string() {
        assert_eq!(delete_outcome(Ok(()), "a"), "deleted");
        assert_eq!(delete_outcome(Err(RemoveError::InUse), "a"), "inUse");
        assert_eq!(delete_outcome(Err(RemoveError::Other("x".into())), "a"), "failed");
    }
}
