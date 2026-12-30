//! The one place that decides which yt-dlp every call site spawns.

use once_cell::sync::Lazy;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::sync::RwLock;

#[derive(Default)]
struct Resolved {
    bin_dir: Option<PathBuf>,
    ytdlp: Option<PathBuf>,
}

static RESOLVED: Lazy<RwLock<Resolved>> = Lazy::new(|| RwLock::new(Resolved::default()));

pub fn set_resolved(bin_dir: PathBuf, ytdlp: Option<PathBuf>) {
    let mut guard = RESOLVED.write().unwrap_or_else(|e| e.into_inner());
    guard.bin_dir = Some(bin_dir);
    guard.ytdlp = ytdlp;
}

/// `bin_dir` first, then the existing entries, without repeating `bin_dir`.
pub fn prefixed_path(bin_dir: &Path, current: Option<&OsStr>) -> OsString {
    let rest = current
        .into_iter()
        .flat_map(std::env::split_paths)
        .filter(|p| p != bin_dir);
    std::env::join_paths(std::iter::once(bin_dir.to_path_buf()).chain(rest))
        .unwrap_or_else(|_| bin_dir.as_os_str().to_os_string())
}

/// Bare `yt-dlp` until something is resolved, which keeps the pre-bootstrap behaviour.
pub fn ytdlp_command() -> tokio::process::Command {
    let guard = RESOLVED.read().unwrap_or_else(|e| e.into_inner());
    // Only touch the child PATH when a yt-dlp is resolved: otherwise a broken app copy in
    // bin_dir would be found through PATH and fail with os error 193 instead of NotFound.
    match (&guard.ytdlp, &guard.bin_dir) {
        (Some(path), bin_dir) => {
            let mut command = tokio::process::Command::new(path);
            // yt-dlp reads a yt-dlp.conf from its working folder; ArcFall's own may be anywhere
            // (the setup's "Start" leaves it where the setup ran). A download sets its own.
            if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
                command.current_dir(dir);
            }
            if let Some(bin_dir) = bin_dir {
                let current = std::env::var_os("PATH");
                command.env("PATH", prefixed_path(bin_dir, current.as_deref()));
            }
            command
        }
        (None, _) => tokio::process::Command::new("yt-dlp"),
    }
}

/// ffprobe from ArcFall's bin folder when it is there, else bare `ffprobe` (PATH).
fn ffprobe_program(bin_dir: Option<&Path>) -> PathBuf {
    bin_dir
        .map(|d| d.join("ffprobe.exe"))
        .filter(|p| p.is_file())
        .unwrap_or_else(|| PathBuf::from("ffprobe"))
}

/// A blocking ffprobe command (run it on a blocking thread), with no console window.
pub fn ffprobe_command() -> std::process::Command {
    let program = {
        let guard = RESOLVED.read().unwrap_or_else(|e| e.into_inner());
        ffprobe_program(guard.bin_dir.as_deref())
    };
    #[allow(unused_mut)]
    let mut command = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    command
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ffprobe_comes_from_bin_dir_when_it_is_there() {
        let dir = std::env::temp_dir().join(format!("arcfall-ffprobe-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(ffprobe_program(Some(&dir)), PathBuf::from("ffprobe"));
        std::fs::write(dir.join("ffprobe.exe"), b"x").unwrap();
        assert_eq!(ffprobe_program(Some(&dir)), dir.join("ffprobe.exe"));
        assert_eq!(ffprobe_program(None), PathBuf::from("ffprobe"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn prefixed_path_puts_bin_first_once() {
        let joined = prefixed_path(Path::new("C:\\b"), Some(OsStr::new("C:\\x;C:\\b")));
        let parts: Vec<PathBuf> = std::env::split_paths(&joined).collect();
        assert_eq!(parts, vec![PathBuf::from("C:\\b"), PathBuf::from("C:\\x")]);
    }

    struct ResetGuard;
    impl Drop for ResetGuard {
        fn drop(&mut self) {
            *RESOLVED.write().unwrap_or_else(|e| e.into_inner()) = Resolved::default();
        }
    }

    #[test]
    fn ytdlp_command_uses_resolved_program_and_path() {
        let _reset = ResetGuard;
        let bin = PathBuf::from("C:\\arcfall\\bin");
        let exe = bin.join("yt-dlp.exe");
        set_resolved(bin.clone(), Some(exe.clone()));
        let cmd = ytdlp_command();
        let std_cmd = cmd.as_std();
        assert_eq!(std_cmd.get_program(), exe.as_os_str());
        let path = std_cmd
            .get_envs()
            .find(|(k, _)| *k == OsStr::new("PATH"))
            .and_then(|(_, v)| v)
            .expect("PATH is set");
        assert_eq!(std::env::split_paths(path).next(), Some(bin.clone()));
        // Run from yt-dlp's own folder, never from wherever ArcFall was started (a yt-dlp.conf or
        // plugin folder lying there must not be picked up).
        assert_eq!(std_cmd.get_current_dir(), Some(bin.as_path()));

        // No yt-dlp resolved: bare program and no PATH override, even with a bin dir set.
        set_resolved(bin, None);
        let cmd = ytdlp_command();
        assert_eq!(cmd.as_std().get_program(), OsStr::new("yt-dlp"));
        assert!(cmd.as_std().get_envs().all(|(k, _)| k != OsStr::new("PATH")));
    }
}
