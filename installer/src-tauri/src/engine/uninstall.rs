// Uninstall: close the app, check the folder is really ours, remove the app, its registry keys,
// shortcuts, autostart and WebView cache, then apply the user's data choice to %APPDATA%\.arcfall.
// The installed `uninstall.exe` first copies itself to %TEMP% and runs from there (relocate_self),
// so the install folder can be removed completely.

use std::fmt;
use std::io;
use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use arcfall_core::ids;

use crate::detect::Installed;
use crate::engine::install::{Layout, CLOSE_TIMEOUT};
use crate::sys::{close_app, CloseOutcome, Sys};

/// Both off by default: only the app goes, the user's data and components stay.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct UninstallChoice {
    pub remove_settings: bool,
    pub remove_components: bool,
}

#[derive(Debug)]
pub enum UninstallError {
    AppStillRunning,
    /// The registered install folder failed the safety check; nothing was deleted.
    UnsafeDir(PathBuf, &'static str),
    /// Some things could not be removed; each entry names one.
    Incomplete(Vec<String>),
}

impl fmt::Display for UninstallError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            UninstallError::AppStillRunning => write!(f, "ArcFall is still running"),
            UninstallError::UnsafeDir(d, why) => write!(f, "refusing to remove {}: {why}", d.display()),
            UninstallError::Incomplete(items) => write!(f, "could not remove: {}", items.join(", ")),
        }
    }
}

impl std::error::Error for UninstallError {}

/// How often a removal is tried, and the pause between tries: a yt-dlp metadata probe may keep
/// a file in `bin\` open for a few seconds after the app has gone.
const REMOVE_TRIES: u32 = 8;
const REMOVE_PAUSE: Duration = Duration::from_millis(500);

fn lower(p: &Path) -> PathBuf {
    PathBuf::from(p.to_string_lossy().to_lowercase())
}

fn same_path(a: &Path, b: &Path) -> bool {
    lower(a) == lower(b)
}

/// Why `dir` can never be an install folder: empty, relative, a drive or share root, or one of the
/// user's well-known folders or a parent of one. The installer refuses such a folder up front, so
/// it never makes an install the uninstaller would refuse to remove.
pub fn unsafe_location(sys: &dyn Sys, dir: &Path) -> Option<&'static str> {
    if dir.as_os_str().is_empty() {
        return Some("empty path");
    }
    if !dir.is_absolute() {
        return Some("not an absolute path");
    }
    if !dir.components().any(|c| matches!(c, Component::Normal(_))) {
        return Some("a drive or share root");
    }
    let k = sys.known();
    let known = [&k.local_appdata, &k.appdata, &k.start_menu_programs, &k.desktop, &k.temp];
    if known.iter().any(|kd| lower(kd).starts_with(lower(dir))) {
        return Some("a user folder or one of its parents");
    }
    None
}

/// The install folder must pass `unsafe_location` and hold `app.exe`.
pub fn check_install_dir(sys: &dyn Sys, dir: &Path) -> Result<(), UninstallError> {
    let refuse = |why| Err(UninstallError::UnsafeDir(dir.to_path_buf(), why));
    if let Some(why) = unsafe_location(sys, dir) {
        return refuse(why);
    }
    if !sys.exists(&dir.join(ids::APP_EXE)) {
        return refuse("no app.exe in it");
    }
    Ok(())
}

/// Copies this exe to `%TEMP%\arcfall-uninstall-<random>\uninstall.exe` (a folder that did not
/// exist before) and returns that path. The caller relaunches it with
/// `--uninstall --from-temp <install_dir> [/S]` and exits, so the install folder can be removed.
pub fn relocate_self(sys: &dyn Sys, install_dir: &Path) -> io::Result<PathBuf> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let temp = &sys.known().temp;
    let folder = loop {
        let mut h = RandomState::new().build_hasher();
        h.write_u32(std::process::id());
        h.write_u64(COUNTER.fetch_add(1, Ordering::Relaxed));
        h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos()));
        let candidate = temp.join(format!("arcfall-uninstall-{:016x}", h.finish()));
        if !sys.exists(&candidate) {
            break candidate;
        }
    };
    sys.create_dir_all(&folder)?;
    let exe = folder.join("uninstall.exe");
    sys.copy_self_to(&exe)?;
    log::info!("uninstaller for {} relocated to {}", install_dir.display(), exe.display());
    Ok(exe)
}

/// Run by the temp copy when it is done: the copy and its folder go at the next reboot. Without
/// admin rights this can fail; the copy then simply stays in %TEMP%.
pub fn schedule_temp_cleanup(sys: &dyn Sys, temp_exe: &Path) {
    let folder = temp_exe.parent().map(Path::to_path_buf);
    for p in std::iter::once(temp_exe.to_path_buf()).chain(folder) {
        if let Err(e) = sys.delete_on_reboot(&p) {
            log::warn!("could not schedule {} for deletion at reboot: {e}", p.display());
        }
    }
}

/// Runs `op` until it succeeds or the tries run out; records `what` in `failures` if it never does.
fn with_retry(sys: &dyn Sys, what: &Path, failures: &mut Vec<String>, op: impl Fn() -> io::Result<()>) -> bool {
    let mut last = None;
    for attempt in 1..=REMOVE_TRIES {
        match op() {
            Ok(()) => return true,
            Err(e) => {
                log::warn!("removing {} failed (try {attempt}/{REMOVE_TRIES}): {e}", what.display());
                last = Some(e);
                if attempt < REMOVE_TRIES {
                    sys.sleep(REMOVE_PAUSE);
                }
            }
        }
    }
    log::error!("gave up removing {}: {}", what.display(), last.map(|e| e.to_string()).unwrap_or_default());
    failures.push(what.display().to_string());
    false
}

fn remove_tree(sys: &dyn Sys, p: &Path, failures: &mut Vec<String>) -> bool {
    !sys.exists(p) || with_retry(sys, p, failures, || sys.remove_dir_all(p))
}

pub fn uninstall(sys: &dyn Sys, installed: &Installed, choice: UninstallChoice) -> Result<(), UninstallError> {
    let l = Layout::new(sys, &installed.dir);
    log::info!("uninstall {} ({choice:?})", l.dir.display());

    // 1. The app must be gone before its files are touched.
    match close_app(sys, &l.dir, CLOSE_TIMEOUT) {
        CloseOutcome::NotRunning | CloseOutcome::Closed => {}
        CloseOutcome::Killed => log::warn!("ArcFall did not quit within {CLOSE_TIMEOUT:?}; killed its process tree"),
        CloseOutcome::Failed => {
            log::error!("ArcFall is still running and could not be closed");
            return Err(UninstallError::AppStillRunning);
        }
    }

    // 2. Nothing is deleted from a folder that fails the safety check.
    if let Err(e) = check_install_dir(sys, &l.dir) {
        log::error!("{e}");
        return Err(e);
    }
    let mut failures = Vec::new();

    // 3. Shortcuts, only those that point at this install.
    for lnk in [&l.desktop_lnk, &l.start_lnk] {
        match sys.shortcut_target(lnk) {
            Some(t) if same_path(&t, &l.app) => {
                with_retry(sys, lnk, &mut failures, || sys.remove_file(lnk));
            }
            Some(t) => log::info!("{} points at {}; left alone", lnk.display(), t.display()),
            None => {}
        }
    }

    // 4. Autostart, only if it starts this install.
    if let Some(v) = sys.reg_read_str(ids::RUN_KEY, ids::RUN_VALUE) {
        if same_path(Path::new(v.trim().trim_matches('"')), &l.app) {
            if let Err(e) = sys.reg_delete_value(ids::RUN_KEY, ids::RUN_VALUE) {
                log::error!("could not remove the autostart value: {e}");
                failures.push(format!("HKCU\\{}\\{}", ids::RUN_KEY, ids::RUN_VALUE));
            }
        } else {
            log::info!("autostart value {v} is not this install; left alone");
        }
    }

    // 5. Our files, then the folder if nothing else is in it (a folder the user picked may hold
    //    their own files; those are never deleted).
    let mut app_removed = true;
    for f in [&l.app, &l.app_new, &l.app_old, &l.uninstaller] {
        if sys.exists(f) && !with_retry(sys, f, &mut failures, || sys.remove_file(f)) {
            app_removed = false;
        }
    }
    match sys.list_dir(&l.dir) {
        Ok(rest) if rest.is_empty() => {
            remove_tree(sys, &l.dir, &mut failures);
        }
        Ok(rest) => log::warn!("{} keeps files that are not ArcFall's: {rest:?}", l.dir.display()),
        Err(e) => log::warn!("could not list {}: {e}", l.dir.display()),
    }

    // 6. The registry entries, unless the app is still there: then Apps keeps listing it, so the
    //    user can try again.
    if app_removed {
        for key in [ids::UNINSTALL_KEY, ids::MANU_KEY] {
            if let Err(e) = sys.reg_delete_tree(key) {
                log::error!("could not delete HKCU\\{key}: {e}");
                failures.push(format!("HKCU\\{key}"));
            }
        }
    }

    // 7. The WebView cache is not user data; it always goes.
    remove_tree(sys, &sys.known().local_appdata.join(ids::WEBVIEW_CACHE_DIR), &mut failures);

    // 8. The user's data choice.
    let data = &l.data_dir;
    match (choice.remove_settings, choice.remove_components) {
        (true, true) => {
            remove_tree(sys, data, &mut failures);
        }
        (true, false) => match sys.list_dir(data) {
            Ok(entries) => {
                for e in entries.iter().filter(|e| !e.file_name().is_some_and(|n| n.eq_ignore_ascii_case("bin"))) {
                    remove_tree(sys, e, &mut failures);
                }
            }
            Err(e) => {
                log::error!("could not list {}: {e}", data.display());
                failures.push(data.display().to_string());
            }
        },
        (false, true) => {
            remove_tree(sys, &data.join("bin"), &mut failures);
        }
        (false, false) => {}
    }

    if failures.is_empty() {
        log::info!("uninstall finished");
        Ok(())
    } else {
        Err(UninstallError::Incomplete(failures))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sys::{FakeSys, RunningApp};

    const DIR: &str = r"C:\U\AppData\Local\ArcFall";

    fn dir() -> PathBuf {
        PathBuf::from(DIR)
    }

    fn data(sys: &FakeSys) -> PathBuf {
        sys.known().appdata.join(".arcfall")
    }

    fn cache(sys: &FakeSys) -> PathBuf {
        sys.known().local_appdata.join("com.arcfall.app")
    }

    fn desktop_lnk(sys: &FakeSys) -> PathBuf {
        sys.known().desktop.join("ArcFall.lnk")
    }

    fn start_lnk(sys: &FakeSys) -> PathBuf {
        sys.known().start_menu_programs.join("ArcFall.lnk")
    }

    fn installed() -> Installed {
        Installed { dir: dir(), version: None }
    }

    /// A complete install with data, components, shortcuts, autostart and a WebView cache.
    fn setup() -> FakeSys {
        let sys = FakeSys::new();
        let d = dir();
        let app = d.join("app.exe");
        sys.write_file(&app, b"APP").unwrap();
        sys.write_file(&d.join("uninstall.exe"), b"UNINST").unwrap();
        sys.reg_write_str(ids::UNINSTALL_KEY, "InstallLocation", &format!("\"{DIR}\"")).unwrap();
        sys.reg_write_str(ids::UNINSTALL_KEY, "DisplayName", "ArcFall").unwrap();
        sys.reg_write_str(ids::MANU_KEY, "", DIR).unwrap();
        sys.reg_write_str(ids::RUN_KEY, ids::RUN_VALUE, &format!("\"{}\"", app.display())).unwrap();
        sys.create_shortcut(&desktop_lnk(&sys), &app, ids::APP_ID).unwrap();
        sys.create_shortcut(&start_lnk(&sys), &app, ids::APP_ID).unwrap();
        sys.write_file(&data(&sys).join("store.json"), b"{}").unwrap();
        sys.write_file(&data(&sys).join("logs").join("main.log"), b"log").unwrap();
        sys.write_file(&data(&sys).join("bin").join("yt-dlp.exe"), b"YT").unwrap();
        sys.write_file(&cache(&sys).join("EBWebView").join("x"), b"c").unwrap();
        sys.calls.borrow_mut().clear();
        sys
    }

    fn app_is_gone(sys: &FakeSys) {
        assert!(!sys.exists(&dir()), "install dir remains");
        assert!(sys.reg_read_str(ids::UNINSTALL_KEY, "DisplayName").is_none());
        assert!(sys.reg_read_str(ids::MANU_KEY, "").is_none());
        assert!(sys.reg_read_str(ids::RUN_KEY, ids::RUN_VALUE).is_none());
        assert!(!sys.exists(&desktop_lnk(sys)));
        assert!(!sys.exists(&start_lnk(sys)));
        assert!(!sys.exists(&cache(sys)));
    }

    #[test]
    fn refuses_root_and_empty_and_foreign_dirs() {
        let sys = setup();
        sys.write_file(Path::new(r"C:\app.exe"), b"x").unwrap();
        sys.write_file(Path::new(r"\\srv\share\app.exe"), b"x").unwrap();
        sys.write_file(&sys.known().local_appdata.join("app.exe"), b"x").unwrap();
        sys.write_file(Path::new(r"C:\U\app.exe"), b"x").unwrap();
        let other = Path::new(r"C:\U\Documents\Stuff");
        sys.write_file(&other.join("notes.txt"), b"x").unwrap();
        for bad in [
            Path::new(r"C:\"),
            Path::new(r"C:"),
            Path::new(""),
            Path::new(r"ArcFall"),
            Path::new(r"\\srv\share"),
            other,
            // known folders and their parents
            sys.known().local_appdata.as_path(),
            Path::new(r"C:\U"),
        ] {
            assert!(check_install_dir(&sys, bad).is_err(), "{bad:?} was accepted");
        }
        assert!(check_install_dir(&sys, &dir()).is_ok());

        let mut inst = installed();
        inst.dir = other.to_path_buf();
        let err = uninstall(&sys, &inst, UninstallChoice::default()).unwrap_err();
        assert!(matches!(err, UninstallError::UnsafeDir(..)), "{err:?}");
        assert!(sys.exists(&other.join("notes.txt")));
        assert!(sys.calls_matching("remove").is_empty(), "{:?}", sys.calls.borrow());
        assert!(sys.calls_matching("reg_delete").is_empty());
    }

    #[test]
    fn default_choice_keeps_all_data() {
        let sys = setup();
        uninstall(&sys, &installed(), UninstallChoice::default()).unwrap();
        app_is_gone(&sys);
        assert!(sys.exists(&data(&sys).join("store.json")));
        assert!(sys.exists(&data(&sys).join("logs").join("main.log")));
        assert!(sys.exists(&data(&sys).join("bin").join("yt-dlp.exe")));
    }

    #[test]
    fn settings_only_keeps_bin() {
        let sys = setup();
        let choice = UninstallChoice { remove_settings: true, remove_components: false };
        uninstall(&sys, &installed(), choice).unwrap();
        app_is_gone(&sys);
        assert!(!sys.exists(&data(&sys).join("store.json")));
        assert!(!sys.exists(&data(&sys).join("logs")));
        assert!(sys.exists(&data(&sys).join("bin").join("yt-dlp.exe")));
    }

    #[test]
    fn components_only_keeps_store_and_logs() {
        let sys = setup();
        let choice = UninstallChoice { remove_settings: false, remove_components: true };
        uninstall(&sys, &installed(), choice).unwrap();
        app_is_gone(&sys);
        assert!(sys.exists(&data(&sys).join("store.json")));
        assert!(sys.exists(&data(&sys).join("logs").join("main.log")));
        assert!(!sys.exists(&data(&sys).join("bin")));
    }

    #[test]
    fn both_removes_arcfall_entirely() {
        let sys = setup();
        let choice = UninstallChoice { remove_settings: true, remove_components: true };
        uninstall(&sys, &installed(), choice).unwrap();
        app_is_gone(&sys);
        assert!(!sys.exists(&data(&sys)));
        assert!(sys.calls_matching("remove_dir_all").iter().any(|c| c.to_lowercase().ends_with(r"roaming\.arcfall")));
    }

    #[test]
    fn foreign_shortcut_and_run_value_are_left_alone() {
        let sys = setup();
        let other = PathBuf::from(r"C:\Other\ArcFall\app.exe");
        sys.create_shortcut(&desktop_lnk(&sys), &other, ids::APP_ID).unwrap();
        sys.reg_write_str(ids::RUN_KEY, ids::RUN_VALUE, &format!("\"{}\"", other.display())).unwrap();
        uninstall(&sys, &installed(), UninstallChoice::default()).unwrap();
        assert!(sys.exists(&desktop_lnk(&sys)));
        assert_eq!(sys.shortcut_target(&desktop_lnk(&sys)), Some(other.clone()));
        assert!(sys.reg_read_str(ids::RUN_KEY, ids::RUN_VALUE).is_some());
        assert!(!sys.exists(&start_lnk(&sys)));
        assert!(!sys.exists(&dir()));
    }

    #[test]
    fn running_app_is_closed_first() {
        let sys = setup();
        *sys.running.borrow_mut() = Some(RunningApp { pid: 7, active_downloads: 0 });
        uninstall(&sys, &installed(), UninstallChoice::default()).unwrap();
        let calls = sys.calls.borrow();
        let quit = calls.iter().position(|c| c == "signal_quit").expect("no quit signal");
        let first_remove = calls.iter().position(|c| c.starts_with("remove")).unwrap();
        assert!(quit < first_remove, "{calls:?}");
    }

    #[test]
    fn app_that_cannot_be_closed_stops_the_uninstall() {
        let sys = setup();
        *sys.running.borrow_mut() = Some(RunningApp { pid: 7, active_downloads: 0 });
        sys.quit_after_polls.set(None);
        sys.kill_works.set(false);
        let err = uninstall(&sys, &installed(), UninstallChoice::default()).unwrap_err();
        assert!(matches!(err, UninstallError::AppStillRunning));
        assert!(sys.exists(&dir().join("app.exe")));
        assert!(sys.calls_matching("remove").is_empty());
    }

    #[test]
    fn foreign_files_in_the_install_dir_survive() {
        // A folder the user picked that already held their own files: only ours are removed.
        let sys = setup();
        sys.write_file(&dir().join("mine.txt"), b"user").unwrap();
        uninstall(&sys, &installed(), UninstallChoice::default()).unwrap();
        assert!(sys.exists(&dir().join("mine.txt")));
        assert!(!sys.exists(&dir().join("app.exe")));
        assert!(!sys.exists(&dir().join("uninstall.exe")));
        assert!(sys.reg_read_str(ids::UNINSTALL_KEY, "DisplayName").is_none());
    }

    #[test]
    fn a_locked_file_is_retried() {
        // A metadata-probe yt-dlp may outlive the app for a few seconds.
        let sys = setup();
        let choice = UninstallChoice { remove_settings: true, remove_components: true };
        sys.fail_once("remove_dir_all");
        uninstall(&sys, &installed(), choice).unwrap();
        app_is_gone(&sys);
        assert!(!sys.exists(&data(&sys)));
        assert!(!sys.calls_matching("sleep").is_empty());
    }

    #[test]
    fn failed_app_removal_keeps_the_uninstall_key() {
        let sys = setup();
        sys.fail_always("remove_file");
        let err = uninstall(&sys, &installed(), UninstallChoice::default()).unwrap_err();
        assert!(matches!(&err, UninstallError::Incomplete(items) if !items.is_empty()), "{err:?}");
        assert!(sys.exists(&dir().join("app.exe")));
        // still listed in Apps, so the user can try again
        assert_eq!(sys.reg_read_str(ids::UNINSTALL_KEY, "DisplayName").as_deref(), Some("ArcFall"));
    }

    #[test]
    fn temp_copy_and_folder_are_scheduled_and_failure_is_not_fatal() {
        let sys = FakeSys::new();
        let exe = relocate_self(&sys, &dir()).unwrap();
        schedule_temp_cleanup(&sys, &exe);
        let scheduled = sys.calls_matching("delete_on_reboot");
        assert_eq!(scheduled.len(), 2, "{scheduled:?}");
        assert!(scheduled[0].ends_with("uninstall.exe"));
        sys.fail_always("delete_on_reboot");
        schedule_temp_cleanup(&sys, &exe);
    }

    #[test]
    fn relocate_copies_into_a_fresh_random_temp_folder() {
        let sys = FakeSys::new();
        let a = relocate_self(&sys, &dir()).unwrap();
        let b = relocate_self(&sys, &dir()).unwrap();
        assert_ne!(a, b);
        for p in [&a, &b] {
            assert_eq!(p.file_name().unwrap(), "uninstall.exe");
            let parent = p.parent().unwrap();
            assert_eq!(parent.parent().unwrap(), sys.known().temp.as_path());
            assert!(parent.file_name().unwrap().to_string_lossy().starts_with("arcfall-uninstall-"));
            assert_eq!(sys.file(p), Some(sys.self_bytes.clone()));
        }
    }
}
