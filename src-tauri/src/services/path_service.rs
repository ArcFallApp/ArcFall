// Filesystem side of the path commands (`path:exists`, `path:delete`). The allow-root
// check itself lives in `StoreService::assert_path_allowed`; opening/revealing goes through
// tauri-plugin-opener in `commands/path_commands.rs`.

use std::io::ErrorKind;
use std::path::Path;

/// Why `remove_file_force` failed. `InUse` is split out so the UI can tell the user to close the
/// program holding the file (typically the player "Play" opened) instead of a bare "could not delete".
#[derive(Debug, PartialEq, Eq)]
pub enum RemoveError {
    InUse,
    Other(String),
}

impl std::fmt::Display for RemoveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RemoveError::InUse => write!(f, "file is in use by another process"),
            RemoveError::Other(reason) => write!(f, "{reason}"),
        }
    }
}

/// Windows ERROR_SHARING_VIOLATION (32) / ERROR_LOCK_VIOLATION (33).
fn is_in_use(err: &std::io::Error) -> bool {
    cfg!(windows) && matches!(err.raw_os_error(), Some(32) | Some(33))
}

/// `fs.rm(path, { force: true })`: a missing file is success, a directory is
/// refused (no `recursive`), any other IO error is reported.
pub fn remove_file_force(path: &Path) -> Result<(), RemoveError> {
    if path.is_dir() {
        return Err(RemoveError::Other(format!("Refusing to delete a directory: {}", path.display())));
    }
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(()),
        Err(err) if is_in_use(&err) => Err(RemoveError::InUse),
        Err(err) => Err(RemoveError::Other(err.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("arcfall_path_service_{label}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn remove_file_force_deletes_an_existing_file() {
        let dir = temp_dir("rm_file");
        let file = dir.join("a.mp4");
        fs::write(&file, b"x").unwrap();
        assert!(remove_file_force(&file).is_ok());
        assert!(!file.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn remove_file_force_treats_a_missing_file_as_success() {
        // fs.rm(path, { force: true }) ignores ENOENT.
        let dir = temp_dir("rm_missing");
        assert!(remove_file_force(&dir.join("gone.mp4")).is_ok());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn remove_file_force_refuses_a_directory() {
        // fs.rm without `recursive` rejects directories (ERR_FS_EISDIR).
        let dir = temp_dir("rm_dir");
        let sub = dir.join("sub");
        fs::create_dir_all(&sub).unwrap();
        assert!(remove_file_force(&sub).is_err());
        assert!(sub.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn remove_file_force_reports_a_file_held_open_by_another_program_as_in_use() {
        // A media player keeps the file open without FILE_SHARE_DELETE → os error 32.
        use std::os::windows::fs::OpenOptionsExt;
        let dir = temp_dir("rm_in_use");
        let file = dir.join("playing.mp4");
        fs::write(&file, b"x").unwrap();
        let handle = fs::OpenOptions::new().read(true).share_mode(0).open(&file).unwrap();
        assert_eq!(remove_file_force(&file), Err(RemoveError::InUse));
        drop(handle);
        assert!(remove_file_force(&file).is_ok());
        let _ = fs::remove_dir_all(&dir);
    }
}
