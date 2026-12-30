// A private copy of the user's cookie file for each yt-dlp process.
//
// yt-dlp's `--cookies FILE` both reads the jar and writes it back when the process ends, and it
// has no read-only switch. Two processes on the same file (a title request and the download, or
// two downloads) or a process killed mid-write (cancel, metadata timeout) could truncate or empty
// the user's own file. So every process gets its own copy, deleted when the process is done; the
// user's file is only ever read.

use std::path::{Path, PathBuf};

const COOKIES_FLAG: &str = "--cookies=";
const DIR_NAME: &str = "arcfall-cookies";

/// The folder holding the copies, under the user's temp folder.
fn copies_dir() -> PathBuf {
    std::env::temp_dir().join(DIR_NAME)
}

/// A copy that lives as long as this value: dropping it deletes the file (best effort — a leftover
/// is removed by `remove_leftovers` at the next launch).
#[derive(Debug)]
pub struct CookieCopy {
    path: PathBuf,
}

impl CookieCopy {
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for CookieCopy {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

/// An argument vector ready to spawn, and the guard of the cookie copy it points at (if any).
pub type PreparedArgs = (Vec<String>, Option<CookieCopy>);

/// Returns `args` with the `--cookies=<file>` argument (if any) pointing at a fresh private copy of
/// that file, and the copy's guard. Without a cookies argument, returns `args` unchanged and `None`.
pub fn with_private_cookie_copy(args: &[String]) -> Result<PreparedArgs, String> {
    with_private_cookie_copy_in(&copies_dir(), args)
}

fn with_private_cookie_copy_in(dir: &Path, args: &[String]) -> Result<PreparedArgs, String> {
    // Only the options before the `--` URL separator are flags.
    let end = args.iter().position(|a| a == "--").unwrap_or(args.len());
    let Some(index) = args[..end].iter().position(|a| a.starts_with(COOKIES_FLAG)) else {
        return Ok((args.to_vec(), None));
    };
    let source = &args[index][COOKIES_FLAG.len()..];
    std::fs::create_dir_all(dir).map_err(|_| "The cookie file could not be prepared.".to_string())?;
    let copy = CookieCopy { path: dir.join(format!("{}.txt", uuid::Uuid::new_v4())) };
    std::fs::copy(source, copy.path()).map_err(|_| "The cookie file could not be read.".to_string())?;
    // The copy keeps the user's file's modified time on Windows; stamp it with now so the leftover
    // sweep of another window judges the copy's own age (best effort: a failure only weakens that).
    if let Ok(file) = std::fs::File::options().write(true).open(copy.path()) {
        let _ = file.set_modified(std::time::SystemTime::now());
    }
    let mut out = args.to_vec();
    out[index] = format!("{COOKIES_FLAG}{}", copy.path().display());
    Ok((out, Some(copy)))
}

/// Deletes copies left behind by an earlier run that ended without cleaning up (crash, power cut).
/// Called once at launch. Only copies older than an hour go: a second ArcFall window may be running,
/// and yt-dlp reads its copy within seconds of it being made.
pub fn remove_leftovers() {
    remove_leftovers_in(&copies_dir(), std::time::Duration::from_secs(60 * 60));
}

fn remove_leftovers_in(dir: &Path, max_age: std::time::Duration) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age > max_age);
        if old {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("arcfall-cookie-copy-test-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn the_process_gets_a_copy_and_the_users_file_is_never_its_target() {
        let root = temp_root("copy");
        let user_file = root.join("cookies.txt");
        std::fs::write(&user_file, "# Netscape HTTP Cookie File\nline\n").unwrap();
        let args = s(&["-f", "best", &format!("--cookies={}", user_file.display()), "--", "https://e.com/v"]);

        let (out, copy) = with_private_cookie_copy_in(&root.join("copies"), &args).unwrap();
        let copy = copy.expect("a copy is made");

        assert_eq!(out[2], format!("--cookies={}", copy.path().display()));
        assert_ne!(copy.path(), user_file.as_path());
        assert_eq!(std::fs::read_to_string(copy.path()).unwrap(), "# Netscape HTTP Cookie File\nline\n");
        assert_eq!(&out[..2], &args[..2]);
        assert_eq!(&out[3..], &args[3..]);

        // What yt-dlp does at exit: rewrite (here: empty) its jar. The user's file is untouched.
        std::fs::write(copy.path(), "").unwrap();
        assert_eq!(std::fs::read_to_string(&user_file).unwrap(), "# Netscape HTTP Cookie File\nline\n");
    }

    #[test]
    fn dropping_the_guard_deletes_the_copy() {
        let root = temp_root("drop");
        let user_file = root.join("cookies.txt");
        std::fs::write(&user_file, "x").unwrap();
        let args = s(&[&format!("--cookies={}", user_file.display()), "--", "https://e.com/v"]);
        let (_, copy) = with_private_cookie_copy_in(&root.join("copies"), &args).unwrap();
        let path = copy.as_ref().unwrap().path().to_path_buf();
        assert!(path.is_file());
        drop(copy);
        assert!(!path.exists());
        assert!(user_file.is_file());
    }

    #[test]
    fn two_processes_get_two_different_copies() {
        let root = temp_root("two");
        let user_file = root.join("cookies.txt");
        std::fs::write(&user_file, "x").unwrap();
        let args = s(&[&format!("--cookies={}", user_file.display()), "--", "https://e.com/v"]);
        let (_, a) = with_private_cookie_copy_in(&root.join("copies"), &args).unwrap();
        let (_, b) = with_private_cookie_copy_in(&root.join("copies"), &args).unwrap();
        assert_ne!(a.unwrap().path(), b.unwrap().path());
    }

    #[test]
    fn args_without_cookies_are_unchanged() {
        let root = temp_root("none");
        let args = s(&["-f", "best", "--", "https://e.com/--cookies=x"]);
        let (out, copy) = with_private_cookie_copy_in(&root.join("copies"), &args).unwrap();
        assert_eq!(out, args);
        assert!(copy.is_none());
        assert!(!root.join("copies").exists());
    }

    #[test]
    fn leftovers_older_than_the_limit_are_removed_and_fresh_copies_kept() {
        let root = temp_root("sweep");
        let old = root.join("old.txt");
        let fresh = root.join("fresh.txt");
        std::fs::write(&old, "x").unwrap();
        std::fs::write(&fresh, "x").unwrap();
        let two_hours_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(2 * 60 * 60);
        std::fs::File::options().write(true).open(&old).unwrap().set_modified(two_hours_ago).unwrap();

        remove_leftovers_in(&root, std::time::Duration::from_secs(60 * 60));

        assert!(!old.exists());
        assert!(fresh.exists());
    }

    #[test]
    fn a_fresh_copy_of_an_old_cookie_file_survives_the_leftover_sweep() {
        // Windows' copy keeps the source's modified time; the sweep must see the copy's own age.
        let root = temp_root("old-source");
        let user_file = root.join("cookies.txt");
        std::fs::write(&user_file, "# Netscape HTTP Cookie File\n").unwrap();
        let three_days_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(3 * 24 * 60 * 60);
        std::fs::File::options().write(true).open(&user_file).unwrap().set_modified(three_days_ago).unwrap();
        let copies = root.join("copies");
        let args = s(&[&format!("--cookies={}", user_file.display()), "--", "https://e.com/v"]);

        let (_, copy) = with_private_cookie_copy_in(&copies, &args).unwrap();
        remove_leftovers_in(&copies, std::time::Duration::from_secs(60 * 60));

        assert!(copy.unwrap().path().exists());
    }

    #[test]
    fn an_unreadable_cookie_file_is_an_error_without_its_path() {
        let root = temp_root("missing");
        let missing = root.join("gone.txt");
        let args = s(&[&format!("--cookies={}", missing.display()), "--", "https://e.com/v"]);
        let err = with_private_cookie_copy_in(&root.join("copies"), &args).unwrap_err();
        assert!(!err.contains("gone.txt"), "{err}");
    }
}
