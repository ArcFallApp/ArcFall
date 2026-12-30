//! "Start with Windows": the `ArcFall` value under the HKCU Run key. The registry value is the only
//! source of truth, shared by the app's menu toggle and the installer's option.

use std::io;
use std::path::Path;

use winreg::enums::{HKEY_CURRENT_USER, KEY_READ};
use winreg::RegKey;

use crate::ids::RUN_VALUE;

fn not_found(err: &io::Error) -> bool {
    err.kind() == io::ErrorKind::NotFound
}

/// `root` is the HKCU subkey path, normally `ids::RUN_KEY`.
pub fn is_enabled(root: &str) -> io::Result<bool> {
    let key = match RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(root, KEY_READ) {
        Ok(key) => key,
        Err(err) if not_found(&err) => return Ok(false),
        Err(err) => return Err(err),
    };
    match key.get_raw_value(RUN_VALUE) {
        Ok(_) => Ok(true),
        Err(err) if not_found(&err) => Ok(false),
        Err(err) => Err(err),
    }
}

/// Writes `"<exe>"` (quoted, as Windows expects for paths with spaces).
pub fn enable(root: &str, exe: &Path) -> io::Result<()> {
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(root)?;
    key.set_value(RUN_VALUE, &format!("\"{}\"", exe.display()))
}

/// Removing a value that is not there is not an error.
pub fn disable(root: &str) -> io::Result<()> {
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(root)?;
    match key.delete_value(RUN_VALUE) {
        Err(err) if !not_found(&err) => Err(err),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A throwaway HKCU subtree, deleted on drop.
    struct TempKey(String);
    impl TempKey {
        fn new() -> Self {
            TempKey(format!(r"Software\ArcFallTest-{}", uuid::Uuid::new_v4()))
        }
    }
    impl Drop for TempKey {
        fn drop(&mut self) {
            let _ = RegKey::predef(HKEY_CURRENT_USER).delete_subkey_all(&self.0);
        }
    }

    #[test]
    fn enable_then_is_enabled() {
        let k = TempKey::new();
        enable(&k.0, Path::new(r"C:\x y\app.exe")).unwrap();
        assert!(is_enabled(&k.0).unwrap());
        let raw: String = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(&k.0)
            .unwrap()
            .get_value(crate::ids::RUN_VALUE)
            .unwrap();
        assert_eq!(raw, "\"C:\\x y\\app.exe\"");
    }

    #[test]
    fn disable_removes_value_and_is_idempotent() {
        let k = TempKey::new();
        enable(&k.0, Path::new(r"C:\a\app.exe")).unwrap();
        disable(&k.0).unwrap();
        disable(&k.0).unwrap();
        assert!(!is_enabled(&k.0).unwrap());
    }

    #[test]
    fn missing_key_reads_as_disabled() {
        let k = TempKey::new();
        assert!(!is_enabled(&k.0).unwrap());
        disable(&k.0).unwrap();
    }
}
