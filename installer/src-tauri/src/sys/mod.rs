// Everything the install/uninstall engines may touch on the machine, behind one trait so the
// engines can be tested against an in-memory fake. The real backend is `win::WinSys`.

use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub mod win;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunningApp {
    pub pid: u32,
    /// Number of child yt-dlp.exe processes, i.e. downloads that would be interrupted.
    pub active_downloads: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KnownDirs {
    pub local_appdata: PathBuf,
    pub appdata: PathBuf,
    pub start_menu_programs: PathBuf,
    pub desktop: PathBuf,
    pub temp: PathBuf,
}

pub trait Sys {
    // registry (HKCU, path relative)
    fn reg_read_str(&self, key: &str, name: &str) -> Option<String>;
    fn reg_write_str(&self, key: &str, name: &str, value: &str) -> io::Result<()>;
    fn reg_write_dword(&self, key: &str, name: &str, value: u32) -> io::Result<()>;
    fn reg_read_dword(&self, key: &str, name: &str) -> Option<u32>;
    fn reg_delete_value(&self, key: &str, name: &str) -> io::Result<()>;
    fn reg_delete_tree(&self, key: &str) -> io::Result<()>;
    // files
    /// Writes the whole file and flushes it to disk before returning.
    fn write_file(&self, path: &Path, bytes: &[u8]) -> io::Result<()>;
    fn rename(&self, from: &Path, to: &Path) -> io::Result<()>;
    fn remove_file(&self, path: &Path) -> io::Result<()>;
    fn remove_dir_all(&self, path: &Path) -> io::Result<()>;
    fn exists(&self, path: &Path) -> bool;
    fn dir_size_kb(&self, path: &Path) -> u64;
    fn create_dir_all(&self, path: &Path) -> io::Result<()>;
    /// The direct children of `path` (files and folders); a missing folder lists as empty.
    fn list_dir(&self, path: &Path) -> io::Result<Vec<PathBuf>>;
    fn copy_self_to(&self, dest: &Path) -> io::Result<()>;
    /// Schedules `path` for deletion at the next reboot (the uninstaller's temp copy).
    fn delete_on_reboot(&self, path: &Path) -> io::Result<()>;
    // shortcuts
    fn create_shortcut(&self, lnk: &Path, target: &Path, app_id: &str) -> io::Result<()>;
    fn shortcut_target(&self, lnk: &Path) -> Option<PathBuf>;
    // processes
    fn running_app(&self, install_dir: &Path) -> Option<RunningApp>;
    fn signal_quit(&self) -> bool;
    fn kill_tree(&self, pid: u32) -> bool;
    fn spawn(&self, exe: &Path, args: &[String]) -> io::Result<()>;
    fn sleep(&self, d: Duration);
    // well-known folders
    fn known(&self) -> &KnownDirs;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseOutcome {
    NotRunning,
    /// The app exited on its own after the quit signal.
    Closed,
    /// The app did not exit in time and its process tree was killed.
    Killed,
    Failed,
}

pub const CLOSE_POLL: Duration = Duration::from_millis(250);

/// Closes a running ArcFall from `install_dir`: signal the quit event, poll every 250 ms until
/// `timeout`, then kill the process tree.
/// An app that is not listening (a version from before the quit event) cannot react, so it is
/// killed without waiting.
pub fn close_app(sys: &dyn Sys, install_dir: &Path, timeout: Duration) -> CloseOutcome {
    let Some(app) = sys.running_app(install_dir) else {
        return CloseOutcome::NotRunning;
    };
    if sys.signal_quit() {
        let mut waited = Duration::ZERO;
        while waited < timeout {
            sys.sleep(CLOSE_POLL);
            waited += CLOSE_POLL;
            if sys.running_app(install_dir).is_none() {
                return CloseOutcome::Closed;
            }
        }
    }
    if !sys.kill_tree(app.pid) {
        return CloseOutcome::Failed;
    }
    // taskkill returns once the processes are told to end; give the files a moment to unlock.
    sys.sleep(CLOSE_POLL);
    match sys.running_app(install_dir) {
        None => CloseOutcome::Killed,
        Some(_) => CloseOutcome::Failed,
    }
}

#[cfg(test)]
pub use fake::FakeSys;

#[cfg(test)]
mod close_tests {
    use super::*;

    const DIR: &str = r"C:\U\ArcFall";

    fn running(sys: &FakeSys) {
        *sys.running.borrow_mut() = Some(RunningApp {
            pid: 42,
            active_downloads: 1,
        });
    }

    #[test]
    fn close_falls_back_to_kill_after_timeout() {
        let sys = FakeSys::new();
        running(&sys);
        sys.quit_after_polls.set(None);
        let out = close_app(&sys, Path::new(DIR), Duration::from_secs(15));
        assert_eq!(out, CloseOutcome::Killed);
        assert_eq!(sys.calls_matching("kill_tree"), vec!["kill_tree 42"]);
        // 15 s of 250 ms polls before the kill, plus one settle after it.
        assert_eq!(sys.calls_matching("sleep").len(), 61);
    }

    #[test]
    fn close_returns_closed_when_app_exits_after_signal() {
        let sys = FakeSys::new();
        running(&sys);
        sys.quit_after_polls.set(Some(2));
        let out = close_app(&sys, Path::new(DIR), Duration::from_secs(15));
        assert_eq!(out, CloseOutcome::Closed);
        assert!(sys.calls_matching("kill_tree").is_empty());
        assert_eq!(sys.calls_matching("signal_quit").len(), 1);
    }

    #[test]
    fn app_without_quit_listener_is_killed_without_waiting() {
        let sys = FakeSys::new();
        running(&sys);
        sys.listens.set(false);
        let out = close_app(&sys, Path::new(DIR), Duration::from_secs(15));
        assert_eq!(out, CloseOutcome::Killed);
        assert!(sys.calls_matching("sleep").len() <= 1);
    }

    #[test]
    fn not_running_does_nothing() {
        let sys = FakeSys::new();
        let out = close_app(&sys, Path::new(DIR), Duration::from_secs(15));
        assert_eq!(out, CloseOutcome::NotRunning);
        assert!(sys.calls.borrow().is_empty());
    }
}

#[cfg(test)]
mod fake {
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::collections::{BTreeMap, BTreeSet};

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub enum RegValue {
        Str(String),
        Dword(u32),
    }

    /// In-memory `Sys`. Registry keys and paths compare case-insensitively, like Windows.
    /// `fail_on` names one method (e.g. `"write_file"`) that fails the next time it is called.
    pub struct FakeSys {
        pub reg: RefCell<BTreeMap<String, BTreeMap<String, RegValue>>>,
        pub files: RefCell<BTreeMap<PathBuf, Vec<u8>>>,
        pub dirs: RefCell<BTreeSet<PathBuf>>,
        pub shortcuts: RefCell<BTreeMap<PathBuf, PathBuf>>,
        pub running: RefCell<Option<RunningApp>>,
        /// After the quit signal, how many more `running_app` polls still see the app;
        /// `None` = the app ignores the signal and keeps running.
        pub quit_after_polls: Cell<Option<usize>>,
        pub signalled: Cell<bool>,
        /// Whether the running app listens for the quit event (old versions do not).
        pub listens: Cell<bool>,
        /// Whether `kill_tree` actually ends the process (false: taskkill "succeeds", it stays).
        pub kill_works: Cell<bool>,
        pub fail_on: RefCell<Option<&'static str>>,
        /// A method that fails on every call.
        pub fail_always: RefCell<Option<&'static str>>,
        /// Every mutating or process call, in order, e.g. `"write_file C:\\U\\ArcFall\\app.exe"`.
        pub calls: RefCell<Vec<String>>,
        /// The bytes `copy_self_to` writes.
        pub self_bytes: Vec<u8>,
        pub known: KnownDirs,
    }

    fn norm(p: &Path) -> PathBuf {
        PathBuf::from(p.to_string_lossy().to_lowercase())
    }

    fn under(p: &Path, root: &Path) -> bool {
        norm(p).starts_with(norm(root))
    }

    impl FakeSys {
        pub fn new() -> Self {
            FakeSys {
                reg: RefCell::new(BTreeMap::new()),
                files: RefCell::new(BTreeMap::new()),
                dirs: RefCell::new(BTreeSet::new()),
                shortcuts: RefCell::new(BTreeMap::new()),
                running: RefCell::new(None),
                quit_after_polls: Cell::new(Some(0)),
                signalled: Cell::new(false),
                listens: Cell::new(true),
                kill_works: Cell::new(true),
                fail_on: RefCell::new(None),
                fail_always: RefCell::new(None),
                calls: RefCell::new(Vec::new()),
                self_bytes: b"SETUP-EXE".to_vec(),
                known: KnownDirs {
                    local_appdata: PathBuf::from(r"C:\U\AppData\Local"),
                    appdata: PathBuf::from(r"C:\U\AppData\Roaming"),
                    start_menu_programs: PathBuf::from(
                        r"C:\U\AppData\Roaming\Microsoft\Windows\Start Menu\Programs",
                    ),
                    desktop: PathBuf::from(r"C:\U\Desktop"),
                    temp: PathBuf::from(r"C:\U\AppData\Local\Temp"),
                },
            }
        }

        pub fn fail_once(&self, method: &'static str) {
            *self.fail_on.borrow_mut() = Some(method);
        }

        pub fn fail_always(&self, method: &'static str) {
            *self.fail_always.borrow_mut() = Some(method);
        }

        pub fn file(&self, path: &Path) -> Option<Vec<u8>> {
            let key = norm(path);
            self.files.borrow().get(&key).cloned()
        }

        pub fn calls_matching(&self, prefix: &str) -> Vec<String> {
            self.calls
                .borrow()
                .iter()
                .filter(|c| c.starts_with(prefix))
                .cloned()
                .collect()
        }

        fn record(&self, call: String) {
            self.calls.borrow_mut().push(call);
        }

        fn check(&self, method: &'static str) -> io::Result<()> {
            if *self.fail_always.borrow() == Some(method) {
                return Err(io::Error::other(format!("injected failure in {method}")));
            }
            let mut fail = self.fail_on.borrow_mut();
            if *fail == Some(method) {
                *fail = None;
                return Err(io::Error::other(format!("injected failure in {method}")));
            }
            Ok(())
        }

        fn key(key: &str) -> String {
            key.to_lowercase()
        }

        fn name(name: &str) -> String {
            name.to_lowercase()
        }
    }

    impl Sys for FakeSys {
        fn reg_read_str(&self, key: &str, name: &str) -> Option<String> {
            match self
                .reg
                .borrow()
                .get(&Self::key(key))?
                .get(&Self::name(name))?
            {
                RegValue::Str(s) => Some(s.clone()),
                RegValue::Dword(_) => None,
            }
        }

        fn reg_write_str(&self, key: &str, name: &str, value: &str) -> io::Result<()> {
            self.check("reg_write_str")?;
            self.record(format!("reg_write_str {key} {name}"));
            self.reg
                .borrow_mut()
                .entry(Self::key(key))
                .or_default()
                .insert(Self::name(name), RegValue::Str(value.to_string()));
            Ok(())
        }

        fn reg_write_dword(&self, key: &str, name: &str, value: u32) -> io::Result<()> {
            self.check("reg_write_dword")?;
            self.record(format!("reg_write_dword {key} {name}"));
            self.reg
                .borrow_mut()
                .entry(Self::key(key))
                .or_default()
                .insert(Self::name(name), RegValue::Dword(value));
            Ok(())
        }

        fn reg_read_dword(&self, key: &str, name: &str) -> Option<u32> {
            match self
                .reg
                .borrow()
                .get(&Self::key(key))?
                .get(&Self::name(name))?
            {
                RegValue::Dword(v) => Some(*v),
                RegValue::Str(_) => None,
            }
        }

        fn reg_delete_value(&self, key: &str, name: &str) -> io::Result<()> {
            self.check("reg_delete_value")?;
            self.record(format!("reg_delete_value {key} {name}"));
            if let Some(values) = self.reg.borrow_mut().get_mut(&Self::key(key)) {
                values.remove(&Self::name(name));
            }
            Ok(())
        }

        fn reg_delete_tree(&self, key: &str) -> io::Result<()> {
            self.check("reg_delete_tree")?;
            self.record(format!("reg_delete_tree {key}"));
            let root = Self::key(key);
            let prefix = format!("{root}\\");
            self.reg
                .borrow_mut()
                .retain(|k, _| *k != root && !k.starts_with(&prefix));
            Ok(())
        }

        fn write_file(&self, path: &Path, bytes: &[u8]) -> io::Result<()> {
            self.check("write_file")?;
            self.record(format!("write_file {}", path.display()));
            self.files.borrow_mut().insert(norm(path), bytes.to_vec());
            Ok(())
        }

        fn rename(&self, from: &Path, to: &Path) -> io::Result<()> {
            self.check("rename")?;
            self.record(format!("rename {} -> {}", from.display(), to.display()));
            let bytes = self.files.borrow_mut().remove(&norm(from)).ok_or_else(|| {
                io::Error::new(io::ErrorKind::NotFound, format!("{}", from.display()))
            })?;
            self.files.borrow_mut().insert(norm(to), bytes);
            Ok(())
        }

        fn remove_file(&self, path: &Path) -> io::Result<()> {
            self.check("remove_file")?;
            self.record(format!("remove_file {}", path.display()));
            self.files.borrow_mut().remove(&norm(path));
            self.shortcuts.borrow_mut().remove(&norm(path));
            Ok(())
        }

        fn remove_dir_all(&self, path: &Path) -> io::Result<()> {
            self.check("remove_dir_all")?;
            self.record(format!("remove_dir_all {}", path.display()));
            self.files.borrow_mut().retain(|p, _| !under(p, path));
            self.dirs.borrow_mut().retain(|p| !under(p, path));
            self.shortcuts.borrow_mut().retain(|p, _| !under(p, path));
            Ok(())
        }

        fn exists(&self, path: &Path) -> bool {
            let key = norm(path);
            self.files.borrow().contains_key(&key)
                || self.dirs.borrow().contains(&key)
                || self.files.borrow().keys().any(|p| under(p, path))
        }

        fn dir_size_kb(&self, path: &Path) -> u64 {
            let bytes: u64 = self
                .files
                .borrow()
                .iter()
                .filter(|(p, _)| under(p, path))
                .map(|(_, b)| b.len() as u64)
                .sum();
            bytes.div_ceil(1024)
        }

        fn create_dir_all(&self, path: &Path) -> io::Result<()> {
            self.check("create_dir_all")?;
            self.record(format!("create_dir_all {}", path.display()));
            self.dirs.borrow_mut().insert(norm(path));
            Ok(())
        }

        fn list_dir(&self, path: &Path) -> io::Result<Vec<PathBuf>> {
            self.check("list_dir")?;
            let root = norm(path);
            let mut out = BTreeSet::new();
            let files = self.files.borrow();
            let dirs = self.dirs.borrow();
            for p in files.keys().chain(dirs.iter()) {
                if let Ok(rest) = p.strip_prefix(&root) {
                    if let Some(first) = rest.components().next() {
                        out.insert(root.join(first));
                    }
                }
            }
            Ok(out.into_iter().collect())
        }

        fn copy_self_to(&self, dest: &Path) -> io::Result<()> {
            self.check("copy_self_to")?;
            self.record(format!("copy_self_to {}", dest.display()));
            self.files
                .borrow_mut()
                .insert(norm(dest), self.self_bytes.clone());
            Ok(())
        }

        fn delete_on_reboot(&self, path: &Path) -> io::Result<()> {
            self.check("delete_on_reboot")?;
            self.record(format!("delete_on_reboot {}", path.display()));
            Ok(())
        }

        fn create_shortcut(&self, lnk: &Path, target: &Path, app_id: &str) -> io::Result<()> {
            self.check("create_shortcut")?;
            self.record(format!(
                "create_shortcut {} -> {} ({app_id})",
                lnk.display(),
                target.display()
            ));
            self.shortcuts
                .borrow_mut()
                .insert(norm(lnk), target.to_path_buf());
            self.files.borrow_mut().insert(norm(lnk), Vec::new());
            Ok(())
        }

        fn shortcut_target(&self, lnk: &Path) -> Option<PathBuf> {
            self.shortcuts.borrow().get(&norm(lnk)).cloned()
        }

        fn running_app(&self, _install_dir: &Path) -> Option<RunningApp> {
            if self.signalled.get() {
                if let Some(left) = self.quit_after_polls.get() {
                    if left == 0 {
                        *self.running.borrow_mut() = None;
                    } else {
                        self.quit_after_polls.set(Some(left - 1));
                    }
                }
            }
            self.running.borrow().clone()
        }

        fn signal_quit(&self) -> bool {
            self.record("signal_quit".into());
            if !self.listens.get() {
                return false;
            }
            self.signalled.set(true);
            self.running.borrow().is_some()
        }

        fn kill_tree(&self, pid: u32) -> bool {
            self.record(format!("kill_tree {pid}"));
            let mut running = self.running.borrow_mut();
            if running.as_ref().is_some_and(|r| r.pid == pid) {
                if self.kill_works.get() {
                    *running = None;
                }
                true
            } else {
                false
            }
        }

        fn spawn(&self, exe: &Path, args: &[String]) -> io::Result<()> {
            self.check("spawn")?;
            self.record(format!("spawn {} {:?}", exe.display(), args));
            Ok(())
        }

        fn sleep(&self, d: Duration) {
            self.record(format!("sleep {}ms", d.as_millis()));
        }

        fn known(&self) -> &KnownDirs {
            &self.known
        }
    }

    #[test]
    fn fail_once_fails_exactly_once() {
        let sys = FakeSys::new();
        sys.fail_once("write_file");
        assert!(sys.write_file(Path::new(r"C:\a"), b"x").is_err());
        assert!(sys.write_file(Path::new(r"C:\a"), b"x").is_ok());
        assert_eq!(sys.file(Path::new(r"c:\A")), Some(b"x".to_vec()));
    }

    #[test]
    fn delete_tree_removes_subkeys_only_under_the_key() {
        let sys = FakeSys::new();
        sys.reg_write_str(r"Software\A", "x", "1").unwrap();
        sys.reg_write_str(r"Software\A\B", "x", "1").unwrap();
        sys.reg_write_str(r"Software\AB", "x", "1").unwrap();
        sys.reg_delete_tree(r"Software\A").unwrap();
        assert_eq!(sys.reg_read_str(r"Software\A\B", "x"), None);
        assert_eq!(sys.reg_read_str(r"Software\AB", "x"), Some("1".into()));
    }
}
