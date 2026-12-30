// "Start with Windows" (File menu). The HKCU Run value is the only source of truth: the installer's
// option writes the same value, so nothing is kept in store.json.

use std::path::Path;

use arcfall_core::{autostart, ids::RUN_KEY};

/// Writes or removes the Run value, then returns what the registry actually says.
pub fn apply_autostart(root: &str, exe: &Path, value: bool) -> bool {
    let result = if value { autostart::enable(root, exe) } else { autostart::disable(root) };
    if let Err(err) = result {
        log::warn!("start-with-Windows could not be changed: {err}");
    }
    autostart::is_enabled(root).unwrap_or(false)
}

#[tauri::command]
pub fn get_autostart() -> bool {
    autostart::is_enabled(RUN_KEY).unwrap_or(false)
}

#[tauri::command]
pub fn set_autostart(value: bool) -> bool {
    match std::env::current_exe() {
        Ok(exe) => apply_autostart(RUN_KEY, &exe, value),
        Err(err) => {
            log::warn!("start-with-Windows: current_exe failed: {err}");
            get_autostart()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root() -> String {
        format!(r"Software\ArcFallTest-{}", uuid::Uuid::new_v4())
    }

    fn cleanup(root: &str) {
        let _ = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER).delete_subkey_all(root);
    }

    #[test]
    fn apply_returns_the_state_read_back() {
        let root = temp_root();
        assert!(apply_autostart(&root, Path::new(r"C:\A\app.exe"), true));
        assert!(arcfall_core::autostart::is_enabled(&root).unwrap());
        assert!(!apply_autostart(&root, Path::new(r"C:\A\app.exe"), false));
        assert!(!arcfall_core::autostart::is_enabled(&root).unwrap());
        cleanup(&root);
    }
}
