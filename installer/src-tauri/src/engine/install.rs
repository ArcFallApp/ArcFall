// Install, repair and update ArcFall into a per-user folder, with rollback.
//
// Taking over an old NSIS install needs no special branch: it used the same uninstall key, folder
// and file names, so installing over it replaces its files (its uninstall.exe is overwritten, never
// run) and leaves %APPDATA%\.arcfall (store.json, logs\, bin\) alone.

use std::fmt;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use arcfall_core::ids;

use crate::detect::{find_installed, Installed};
use crate::sys::{close_app, CloseOutcome, Sys};

/// How long a running ArcFall gets to quit on its own before its process tree is killed.
pub const CLOSE_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    Tr,
    En,
}

impl Lang {
    /// The app's own `language` values in store.json.
    pub fn store_value(self) -> &'static str {
        match self {
            Lang::Tr => "turkish",
            Lang::En => "english",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallOptions {
    pub dir: PathBuf,
    pub desktop: bool,
    pub start_menu: bool,
    pub autostart: bool,
    pub language: Lang,
    pub version: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    CloseApp,
    WriteFiles,
    Registry,
    Shortcuts,
    Commit,
}

#[derive(Debug)]
pub enum InstallError {
    AppStillRunning,
    /// The folder can never hold an install (see `unsafe_location`); nothing was changed.
    UnsafeDir(PathBuf, &'static str),
    Io { step: Step, source: io::Error },
}

impl fmt::Display for InstallError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            InstallError::AppStillRunning => write!(f, "ArcFall is still running"),
            InstallError::UnsafeDir(d, why) => write!(f, "cannot install into {}: {why}", d.display()),
            InstallError::Io { step, source } => write!(f, "{step:?} failed: {source}"),
        }
    }
}

impl std::error::Error for InstallError {}

/// Every path the engine touches for one install folder.
pub(crate) struct Layout {
    pub dir: PathBuf,
    pub app: PathBuf,
    pub app_new: PathBuf,
    pub app_old: PathBuf,
    pub uninstaller: PathBuf,
    pub desktop_lnk: PathBuf,
    pub start_lnk: PathBuf,
    pub data_dir: PathBuf,
    pub store: PathBuf,
}

impl Layout {
    pub(crate) fn new(sys: &dyn Sys, dir: &Path) -> Layout {
        let known = sys.known();
        let lnk = format!("{}.lnk", ids::PRODUCT_NAME);
        let data_dir = known.appdata.join(ids::DATA_DIR_NAME);
        Layout {
            dir: dir.to_path_buf(),
            app: dir.join(ids::APP_EXE),
            app_new: dir.join(format!("{}.new", ids::APP_EXE)),
            app_old: dir.join(format!("{}.old", ids::APP_EXE)),
            uninstaller: dir.join("uninstall.exe"),
            desktop_lnk: known.desktop.join(&lnk),
            start_lnk: known.start_menu_programs.join(&lnk),
            store: data_dir.join("store.json"),
            data_dir,
        }
    }
}

fn quoted(p: &Path) -> String {
    format!("\"{}\"", p.display())
}

const STR_VALUES: &[&str] = &[
    "DisplayName",
    "DisplayIcon",
    "DisplayVersion",
    "Publisher",
    "InstallLocation",
    "UninstallString",
    "QuietUninstallString",
    "MainBinaryName",
];
const DWORD_VALUES: &[&str] = &[
    "NoModify",
    "NoRepair",
    "EstimatedSize",
    "DesktopShortcut",
    "StartMenuShortcut",
];

enum Prev {
    Str(Option<String>),
    Dword(Option<u32>),
}

/// The registry values an install may change, as they were before it, for rollback.
struct RegSnapshot(Vec<(&'static str, &'static str, Prev)>);

impl RegSnapshot {
    fn take(sys: &dyn Sys) -> RegSnapshot {
        let mut v = Vec::new();
        for name in STR_VALUES {
            v.push((
                ids::UNINSTALL_KEY,
                *name,
                Prev::Str(sys.reg_read_str(ids::UNINSTALL_KEY, name)),
            ));
        }
        for name in DWORD_VALUES {
            v.push((
                ids::UNINSTALL_KEY,
                *name,
                Prev::Dword(sys.reg_read_dword(ids::UNINSTALL_KEY, name)),
            ));
        }
        v.push((
            ids::MANU_KEY,
            "",
            Prev::Str(sys.reg_read_str(ids::MANU_KEY, "")),
        ));
        v.push((
            ids::RUN_KEY,
            ids::RUN_VALUE,
            Prev::Str(sys.reg_read_str(ids::RUN_KEY, ids::RUN_VALUE)),
        ));
        RegSnapshot(v)
    }

    fn restore(&self, sys: &dyn Sys) {
        for (key, name, prev) in &self.0 {
            let res = match prev {
                Prev::Str(Some(s)) => sys.reg_write_str(key, name, s),
                Prev::Dword(Some(d)) => sys.reg_write_dword(key, name, *d),
                Prev::Str(None) | Prev::Dword(None) => sys.reg_delete_value(key, name),
            };
            if let Err(e) = res {
                log::warn!("rollback: could not restore {key}\\{name}: {e}");
            }
        }
    }
}

/// What an attempt changed, so a failure can undo exactly that.
#[derive(Default)]
struct Undo {
    dir_created: bool,
    store_created: bool,
    /// This attempt moved app.exe to app.exe.old, so a rollback moves it back. An app.exe.old
    /// left over from an earlier run is never restored over the current app.exe.
    app_moved: bool,
    shortcuts: Vec<PathBuf>,
}

fn io_at(step: Step) -> impl Fn(io::Error) -> InstallError {
    move |source| InstallError::Io { step, source }
}

fn close(sys: &dyn Sys, l: &Layout) -> Result<(), InstallError> {
    match close_app(sys, &l.dir, CLOSE_TIMEOUT) {
        CloseOutcome::NotRunning => Ok(()),
        CloseOutcome::Closed => {
            log::info!("closed the running ArcFall");
            Ok(())
        }
        CloseOutcome::Killed => {
            log::warn!("ArcFall did not quit within {CLOSE_TIMEOUT:?}; killed its process tree");
            Ok(())
        }
        CloseOutcome::Failed => {
            log::error!("ArcFall is still running and could not be closed");
            Err(InstallError::AppStillRunning)
        }
    }
}

/// app.exe is replaced through app.exe.new / app.exe.old so the previous one survives a failure.
fn write_files(sys: &dyn Sys, l: &Layout, payload: &[u8], undo: &mut Undo) -> io::Result<()> {
    if !sys.exists(&l.dir) {
        undo.dir_created = true;
    }
    sys.create_dir_all(&l.dir)?;
    sys.write_file(&l.app_new, payload)?;
    if sys.exists(&l.app) {
        if sys.exists(&l.app_old) {
            sys.remove_file(&l.app_old)?;
        }
        sys.rename(&l.app, &l.app_old)?;
        undo.app_moved = true;
    }
    sys.rename(&l.app_new, &l.app)?;
    sys.copy_self_to(&l.uninstaller)
}

fn write_registry(
    sys: &dyn Sys,
    l: &Layout,
    version: &str,
    desktop: bool,
    start_menu: bool,
) -> io::Result<()> {
    let k = ids::UNINSTALL_KEY;
    let uninstaller = quoted(&l.uninstaller);
    sys.reg_write_str(k, "DisplayName", ids::PRODUCT_NAME)?;
    sys.reg_write_str(k, "DisplayIcon", &quoted(&l.app))?;
    sys.reg_write_str(k, "DisplayVersion", version)?;
    sys.reg_write_str(k, "Publisher", ids::PUBLISHER)?;
    sys.reg_write_str(k, "InstallLocation", &quoted(&l.dir))?;
    sys.reg_write_str(k, "UninstallString", &format!("{uninstaller} --uninstall"))?;
    sys.reg_write_str(
        k,
        "QuietUninstallString",
        &format!("{uninstaller} --uninstall /S"),
    )?;
    sys.reg_write_str(k, "MainBinaryName", ids::APP_EXE)?;
    sys.reg_write_dword(k, "NoModify", 1)?;
    sys.reg_write_dword(k, "NoRepair", 1)?;
    sys.reg_write_dword(k, "DesktopShortcut", u32::from(desktop))?;
    sys.reg_write_dword(k, "StartMenuShortcut", u32::from(start_menu))?;
    sys.reg_write_str(ids::MANU_KEY, "", &l.dir.display().to_string())
}

fn make_shortcut(sys: &dyn Sys, l: &Layout, lnk: &Path, undo: &mut Undo) -> io::Result<()> {
    let existed = sys.exists(lnk);
    sys.create_shortcut(lnk, &l.app, ids::APP_ID)?;
    if !existed {
        undo.shortcuts.push(lnk.to_path_buf());
    }
    Ok(())
}

fn rollback(sys: &dyn Sys, l: &Layout, fresh: bool, snapshot: &RegSnapshot, undo: &Undo) {
    log::warn!("rolling back");
    let best_effort = |what: &str, res: io::Result<()>| {
        if let Err(e) = res {
            log::warn!("rollback: {what}: {e}");
        }
    };
    for lnk in &undo.shortcuts {
        best_effort("remove shortcut", sys.remove_file(lnk));
    }
    if undo.store_created {
        best_effort("remove store.json", sys.remove_file(&l.store));
    }
    if sys.exists(&l.app_new) {
        best_effort("remove app.exe.new", sys.remove_file(&l.app_new));
    }
    if undo.app_moved {
        best_effort("restore app.exe", sys.rename(&l.app_old, &l.app));
    } else if fresh {
        best_effort("remove app.exe", sys.remove_file(&l.app));
    }
    if fresh {
        best_effort("remove uninstall.exe", sys.remove_file(&l.uninstaller));
        if undo.dir_created {
            best_effort("remove install folder", sys.remove_dir_all(&l.dir));
        }
    }
    snapshot.restore(sys);
    if fresh {
        best_effort(
            "remove uninstall key",
            sys.reg_delete_tree(ids::UNINSTALL_KEY),
        );
        best_effort("remove app key", sys.reg_delete_tree(ids::MANU_KEY));
    }
}

/// Step 5: the new files stay. A leftover app.exe.old is harmless, so failing to delete it is only
/// logged. The size shown in Apps is measured now, without the replaced app.exe; it is only
/// informational, so a failure to write it is logged too.
fn commit(sys: &dyn Sys, l: &Layout) {
    if sys.exists(&l.app_old) {
        if let Err(e) = sys.remove_file(&l.app_old) {
            log::warn!("could not remove {}: {e}", l.app_old.display());
        }
    }
    let size = u32::try_from(sys.dir_size_kb(&l.dir)).unwrap_or(u32::MAX);
    if let Err(e) = sys.reg_write_dword(ids::UNINSTALL_KEY, "EstimatedSize", size) {
        log::warn!("could not write EstimatedSize: {e}");
    }
}

/// Interactive or `/S` install, repair and upgrade (including taking over an NSIS install).
pub fn install(
    sys: &dyn Sys,
    opts: &InstallOptions,
    payload: &[u8],
    progress: &dyn Fn(Step),
) -> Result<(), InstallError> {
    if let Some(why) = crate::engine::uninstall::unsafe_location(sys, &opts.dir) {
        return Err(InstallError::UnsafeDir(opts.dir.clone(), why));
    }
    let l = Layout::new(sys, &opts.dir);
    log::info!("install {} into {}", opts.version, l.dir.display());
    progress(Step::CloseApp);
    close(sys, &l)?;

    let fresh = find_installed(sys).is_none() && !sys.exists(&l.app);
    let snapshot = RegSnapshot::take(sys);
    let mut undo = Undo::default();
    let attempt = (|| {
        progress(Step::WriteFiles);
        write_files(sys, &l, payload, &mut undo).map_err(io_at(Step::WriteFiles))?;

        progress(Step::Registry);
        let reg = io_at(Step::Registry);
        write_registry(sys, &l, &opts.version, opts.desktop, opts.start_menu).map_err(&reg)?;
        if opts.autostart {
            sys.reg_write_str(ids::RUN_KEY, ids::RUN_VALUE, &quoted(&l.app))
                .map_err(&reg)?;
        }
        if fresh && !sys.exists(&l.store) {
            sys.create_dir_all(&l.data_dir).map_err(&reg)?;
            let json = format!(r#"{{"language":"{}"}}"#, opts.language.store_value());
            sys.write_file(&l.store, json.as_bytes()).map_err(&reg)?;
            undo.store_created = true;
        }

        progress(Step::Shortcuts);
        let sc = io_at(Step::Shortcuts);
        if opts.start_menu {
            make_shortcut(sys, &l, &l.start_lnk, &mut undo).map_err(&sc)?;
        }
        if opts.desktop {
            make_shortcut(sys, &l, &l.desktop_lnk, &mut undo).map_err(&sc)?;
        }
        Ok(())
    })();
    if let Err(e) = attempt {
        log::error!("install failed: {e}");
        rollback(sys, &l, fresh, &snapshot, &undo);
        return Err(e);
    }

    progress(Step::Commit);
    commit(sys, &l);
    log::info!("install finished");
    Ok(())
}

/// A remembered shortcut choice; an NSIS install never wrote one, so there it is whether the
/// shortcut exists now.
fn wants_shortcut(sys: &dyn Sys, name: &str, lnk: &Path) -> bool {
    match sys.reg_read_dword(ids::UNINSTALL_KEY, name) {
        Some(v) => v == 1,
        None => sys.exists(lnk),
    }
}

/// The updater's run: replace the files and registry, recreate a wanted shortcut that has gone
/// missing, and leave autostart, components and `.arcfall` alone.
pub fn update(
    sys: &dyn Sys,
    installed: &Installed,
    payload: &[u8],
    version: &str,
) -> Result<(), InstallError> {
    let l = Layout::new(sys, &installed.dir);
    log::info!("update to {version} in {}", l.dir.display());
    close(sys, &l)?;

    let desktop = wants_shortcut(sys, "DesktopShortcut", &l.desktop_lnk);
    let start_menu = wants_shortcut(sys, "StartMenuShortcut", &l.start_lnk);
    let snapshot = RegSnapshot::take(sys);
    let mut undo = Undo::default();
    let attempt = (|| {
        write_files(sys, &l, payload, &mut undo).map_err(io_at(Step::WriteFiles))?;
        write_registry(sys, &l, version, desktop, start_menu).map_err(io_at(Step::Registry))?;
        let sc = io_at(Step::Shortcuts);
        if start_menu && !sys.exists(&l.start_lnk) {
            make_shortcut(sys, &l, &l.start_lnk, &mut undo).map_err(&sc)?;
        }
        if desktop && !sys.exists(&l.desktop_lnk) {
            make_shortcut(sys, &l, &l.desktop_lnk, &mut undo).map_err(&sc)?;
        }
        Ok(())
    })();
    if let Err(e) = attempt {
        log::error!("update failed: {e}");
        rollback(sys, &l, false, &snapshot, &undo);
        return Err(e);
    }
    commit(sys, &l);
    log::info!("update finished");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sys::{FakeSys, RunningApp};

    const PAYLOAD: &[u8] = b"NEW";

    fn dir(sys: &FakeSys) -> PathBuf {
        sys.known().local_appdata.join("ArcFall")
    }

    fn data(sys: &FakeSys) -> PathBuf {
        sys.known().appdata.join(ids::DATA_DIR_NAME)
    }

    fn desktop_lnk(sys: &FakeSys) -> PathBuf {
        sys.known().desktop.join("ArcFall.lnk")
    }

    fn start_lnk(sys: &FakeSys) -> PathBuf {
        sys.known().start_menu_programs.join("ArcFall.lnk")
    }

    fn opts(sys: &FakeSys) -> InstallOptions {
        InstallOptions {
            dir: dir(sys),
            desktop: true,
            start_menu: true,
            autostart: false,
            language: Lang::En,
            version: "1.2.0".into(),
        }
    }

    fn run(sys: &FakeSys, o: &InstallOptions, payload: &[u8]) -> Result<(), InstallError> {
        install(sys, o, payload, &|_| {})
    }

    fn uninstall_str(sys: &FakeSys, name: &str) -> Option<String> {
        sys.reg_read_str(ids::UNINSTALL_KEY, name)
    }

    /// An existing install of `version`, the way NSIS left it.
    fn seed_nsis(sys: &FakeSys, version: &str) {
        let d = dir(sys);
        sys.reg_write_str(
            ids::UNINSTALL_KEY,
            "InstallLocation",
            &format!("\"{}\"", d.display()),
        )
        .unwrap();
        sys.reg_write_str(ids::UNINSTALL_KEY, "DisplayVersion", version)
            .unwrap();
        sys.reg_write_str(
            ids::UNINSTALL_KEY,
            "UninstallString",
            &format!("\"{}\"", d.join("uninstall.exe").display()),
        )
        .unwrap();
        sys.write_file(&d.join("app.exe"), b"OLD").unwrap();
        sys.write_file(&d.join("uninstall.exe"), b"NSIS-UNINSTALLER")
            .unwrap();
        sys.write_file(&data(sys).join("bin").join("yt-dlp.exe"), b"YT")
            .unwrap();
        sys.write_file(&data(sys).join("store.json"), br#"{"language":"turkish"}"#)
            .unwrap();
        sys.calls.borrow_mut().clear();
    }

    #[test]
    fn fresh_install_writes_files_registry_shortcuts() {
        let sys = FakeSys::new();
        let d = dir(&sys);
        run(&sys, &opts(&sys), PAYLOAD).unwrap();

        assert_eq!(sys.file(&d.join("app.exe")), Some(PAYLOAD.to_vec()));
        assert!(sys.exists(&d.join("uninstall.exe")));
        assert!(!sys.exists(&d.join("app.exe.old")));
        assert!(!sys.exists(&d.join("app.exe.new")));
        assert_eq!(
            uninstall_str(&sys, "DisplayVersion").as_deref(),
            Some("1.2.0")
        );
        assert_eq!(
            uninstall_str(&sys, "DisplayName").as_deref(),
            Some("ArcFall")
        );
        assert_eq!(uninstall_str(&sys, "Publisher").as_deref(), Some("arcfall"));
        assert_eq!(
            uninstall_str(&sys, "MainBinaryName").as_deref(),
            Some("app.exe")
        );
        assert_eq!(
            uninstall_str(&sys, "InstallLocation"),
            Some(format!("\"{}\"", d.display()))
        );
        assert_eq!(
            uninstall_str(&sys, "DisplayIcon"),
            Some(format!("\"{}\"", d.join("app.exe").display()))
        );
        assert_eq!(
            uninstall_str(&sys, "UninstallString"),
            Some(format!(
                "\"{}\" --uninstall",
                d.join("uninstall.exe").display()
            ))
        );
        assert_eq!(
            uninstall_str(&sys, "QuietUninstallString"),
            Some(format!(
                "\"{}\" --uninstall /S",
                d.join("uninstall.exe").display()
            ))
        );
        assert_eq!(sys.reg_read_dword(ids::UNINSTALL_KEY, "NoModify"), Some(1));
        assert_eq!(sys.reg_read_dword(ids::UNINSTALL_KEY, "NoRepair"), Some(1));
        assert_eq!(
            sys.reg_read_dword(ids::UNINSTALL_KEY, "DesktopShortcut"),
            Some(1)
        );
        assert_eq!(
            sys.reg_read_dword(ids::UNINSTALL_KEY, "StartMenuShortcut"),
            Some(1)
        );
        assert_eq!(
            sys.reg_read_str(ids::MANU_KEY, ""),
            Some(d.display().to_string())
        );
        assert_eq!(
            sys.shortcut_target(&desktop_lnk(&sys)),
            Some(d.join("app.exe"))
        );
        assert_eq!(
            sys.shortcut_target(&start_lnk(&sys)),
            Some(d.join("app.exe"))
        );
        // autostart was not selected
        assert_eq!(sys.reg_read_str(ids::RUN_KEY, ids::RUN_VALUE), None);
    }

    #[test]
    fn autostart_is_written_when_selected() {
        let sys = FakeSys::new();
        let mut o = opts(&sys);
        o.autostart = true;
        run(&sys, &o, PAYLOAD).unwrap();
        assert_eq!(
            sys.reg_read_str(ids::RUN_KEY, ids::RUN_VALUE),
            Some(format!("\"{}\"", dir(&sys).join("app.exe").display()))
        );
    }

    #[test]
    fn progress_reports_every_step_in_order() {
        let sys = FakeSys::new();
        let seen = std::cell::RefCell::new(Vec::new());
        install(&sys, &opts(&sys), PAYLOAD, &|s| seen.borrow_mut().push(s)).unwrap();
        assert_eq!(
            *seen.borrow(),
            vec![
                Step::CloseApp,
                Step::WriteFiles,
                Step::Registry,
                Step::Shortcuts,
                Step::Commit
            ]
        );
    }

    #[test]
    fn takeover_of_nsis_install_keeps_data_and_does_not_run_old_uninstaller() {
        let sys = FakeSys::new();
        seed_nsis(&sys, "1.0.0");
        run(&sys, &opts(&sys), PAYLOAD).unwrap();

        let d = dir(&sys);
        assert_eq!(sys.file(&d.join("app.exe")), Some(PAYLOAD.to_vec()));
        assert_eq!(
            sys.file(&d.join("uninstall.exe")),
            Some(sys.self_bytes.clone())
        );
        assert_eq!(
            sys.file(&data(&sys).join("bin").join("yt-dlp.exe")),
            Some(b"YT".to_vec())
        );
        assert_eq!(
            sys.file(&data(&sys).join("store.json")),
            Some(br#"{"language":"turkish"}"#.to_vec())
        );
        assert!(sys.calls_matching("spawn").is_empty());
        assert!(sys
            .calls_matching("remove_dir_all")
            .iter()
            .all(|c| !c.to_lowercase().contains(".arcfall")));
        assert!(!sys.exists(&d.join("app.exe.old")));
        assert_eq!(
            uninstall_str(&sys, "DisplayVersion").as_deref(),
            Some("1.2.0")
        );
    }

    #[test]
    fn fresh_install_seeds_language_only_without_store() {
        let sys = FakeSys::new();
        run(&sys, &opts(&sys), PAYLOAD).unwrap();
        assert_eq!(
            sys.file(&data(&sys).join("store.json")),
            Some(br#"{"language":"english"}"#.to_vec())
        );

        let sys = FakeSys::new();
        sys.write_file(&data(&sys).join("store.json"), br#"{"x":1}"#)
            .unwrap();
        let mut o = opts(&sys);
        o.language = Lang::Tr;
        run(&sys, &o, PAYLOAD).unwrap();
        assert_eq!(
            sys.file(&data(&sys).join("store.json")),
            Some(br#"{"x":1}"#.to_vec())
        );
    }

    #[test]
    fn running_app_is_closed_before_files_are_written() {
        let sys = FakeSys::new();
        seed_nsis(&sys, "1.0.0");
        *sys.running.borrow_mut() = Some(RunningApp {
            pid: 7,
            active_downloads: 0,
        });
        run(&sys, &opts(&sys), PAYLOAD).unwrap();
        let calls = sys.calls.borrow();
        let signal = calls.iter().position(|c| c == "signal_quit").unwrap();
        let write = calls
            .iter()
            .position(|c| c.starts_with("write_file"))
            .unwrap();
        assert!(signal < write, "{calls:?}");
    }

    #[test]
    fn app_that_cannot_be_closed_stops_the_install_untouched() {
        let sys = FakeSys::new();
        seed_nsis(&sys, "1.0.0");
        *sys.running.borrow_mut() = Some(RunningApp {
            pid: 7,
            active_downloads: 0,
        });
        sys.quit_after_polls.set(None);
        sys.kill_works.set(false);
        let err = run(&sys, &opts(&sys), PAYLOAD).unwrap_err();
        assert!(matches!(err, InstallError::AppStillRunning), "{err:?}");
        assert!(sys.calls_matching("write_file").is_empty());
        assert_eq!(sys.file(&dir(&sys).join("app.exe")), Some(b"OLD".to_vec()));
    }

    #[test]
    fn failure_in_shortcuts_rolls_back_fresh_install() {
        let sys = FakeSys::new();
        sys.fail_once("create_shortcut");
        let err = run(&sys, &opts(&sys), PAYLOAD).unwrap_err();
        assert!(
            matches!(
                err,
                InstallError::Io {
                    step: Step::Shortcuts,
                    ..
                }
            ),
            "{err:?}"
        );
        assert!(!sys.exists(&dir(&sys)));
        assert_eq!(uninstall_str(&sys, "InstallLocation"), None);
        assert_eq!(sys.reg_read_str(ids::MANU_KEY, ""), None);
        assert!(!sys.exists(&data(&sys).join("store.json")));
    }

    #[test]
    fn failed_fresh_install_into_an_existing_folder_removes_only_its_own_files() {
        let sys = FakeSys::new();
        let d = dir(&sys);
        sys.write_file(&d.join("notes.txt"), b"mine").unwrap();
        sys.fail_once("create_shortcut");
        run(&sys, &opts(&sys), PAYLOAD).unwrap_err();
        assert_eq!(sys.file(&d.join("notes.txt")), Some(b"mine".to_vec()));
        assert!(!sys.exists(&d.join("app.exe")));
        assert!(!sys.exists(&d.join("uninstall.exe")));
    }

    #[test]
    fn failure_restores_previous_exe_on_upgrade() {
        let sys = FakeSys::new();
        seed_nsis(&sys, "1.0.0");
        sys.fail_once("create_shortcut");
        run(&sys, &opts(&sys), PAYLOAD).unwrap_err();
        let d = dir(&sys);
        assert_eq!(sys.file(&d.join("app.exe")), Some(b"OLD".to_vec()));
        assert!(!sys.exists(&d.join("app.exe.old")));
        assert!(!sys.exists(&d.join("app.exe.new")));
        assert_eq!(
            uninstall_str(&sys, "DisplayVersion").as_deref(),
            Some("1.0.0")
        );
        assert_eq!(sys.reg_read_dword(ids::UNINSTALL_KEY, "NoModify"), None);
        assert_eq!(
            sys.file(&data(&sys).join("bin").join("yt-dlp.exe")),
            Some(b"YT".to_vec())
        );
    }

    #[test]
    fn failure_while_writing_the_exe_keeps_the_old_one() {
        let sys = FakeSys::new();
        seed_nsis(&sys, "1.0.0");
        sys.fail_once("copy_self_to");
        let err = run(&sys, &opts(&sys), PAYLOAD).unwrap_err();
        assert!(matches!(
            err,
            InstallError::Io {
                step: Step::WriteFiles,
                ..
            }
        ));
        assert_eq!(sys.file(&dir(&sys).join("app.exe")), Some(b"OLD".to_vec()));
    }

    #[test]
    fn update_keeps_autostart_store_and_bin_and_respects_deleted_desktop_shortcut() {
        let sys = FakeSys::new();
        let mut o = opts(&sys);
        o.desktop = false;
        o.autostart = true;
        run(&sys, &o, PAYLOAD).unwrap();
        sys.write_file(&data(&sys).join("bin").join("yt-dlp.exe"), b"YT")
            .unwrap();
        // the user deleted the start-menu shortcut by hand: it is remembered as wanted (1)
        sys.remove_file(&start_lnk(&sys)).unwrap();
        let run_value = sys.reg_read_str(ids::RUN_KEY, ids::RUN_VALUE);
        let store = sys.file(&data(&sys).join("store.json"));

        let installed = find_installed(&sys).unwrap();
        update(&sys, &installed, b"NEWER", "1.3.0").unwrap();

        let d = dir(&sys);
        assert_eq!(sys.file(&d.join("app.exe")), Some(b"NEWER".to_vec()));
        assert!(!sys.exists(&d.join("app.exe.old")));
        assert_eq!(
            uninstall_str(&sys, "DisplayVersion").as_deref(),
            Some("1.3.0")
        );
        assert_eq!(sys.reg_read_str(ids::RUN_KEY, ids::RUN_VALUE), run_value);
        assert_eq!(sys.file(&data(&sys).join("store.json")), store);
        assert_eq!(
            sys.file(&data(&sys).join("bin").join("yt-dlp.exe")),
            Some(b"YT".to_vec())
        );
        assert!(!sys.exists(&desktop_lnk(&sys)));
        assert!(sys.exists(&start_lnk(&sys)));
    }

    #[test]
    fn update_of_nsis_install_keeps_its_existing_shortcuts_only() {
        let sys = FakeSys::new();
        seed_nsis(&sys, "1.0.0");
        sys.create_shortcut(&start_lnk(&sys), &dir(&sys).join("app.exe"), ids::APP_ID)
            .unwrap();
        let installed = find_installed(&sys).unwrap();
        update(&sys, &installed, b"NEWER", "1.3.0").unwrap();
        assert_eq!(
            sys.reg_read_dword(ids::UNINSTALL_KEY, "StartMenuShortcut"),
            Some(1)
        );
        assert_eq!(
            sys.reg_read_dword(ids::UNINSTALL_KEY, "DesktopShortcut"),
            Some(0)
        );
        assert!(!sys.exists(&desktop_lnk(&sys)));
        assert_eq!(
            sys.file(&data(&sys).join("store.json")),
            Some(br#"{"language":"turkish"}"#.to_vec())
        );
    }

    #[test]
    fn estimated_size_is_written_in_kb() {
        let sys = FakeSys::new();
        let payload = vec![7u8; 3000];
        run(&sys, &opts(&sys), &payload).unwrap();
        // 3000 bytes of app.exe + 9 bytes of uninstall.exe
        assert_eq!(
            sys.reg_read_dword(ids::UNINSTALL_KEY, "EstimatedSize"),
            Some(3)
        );
    }

    #[test]
    fn install_refuses_a_folder_it_could_never_uninstall() {
        let sys = FakeSys::new();
        for bad in [PathBuf::from(r"C:\"), PathBuf::from(r"Apps\ArcFall"), sys.known().desktop.clone(), PathBuf::from(r"C:\U")] {
            let mut o = opts(&sys);
            o.dir = bad.clone();
            let err = run(&sys, &o, PAYLOAD).unwrap_err();
            assert!(matches!(err, InstallError::UnsafeDir(..)), "{bad:?}: {err:?}");
        }
        assert!(sys.calls_matching("write_file").is_empty());
    }

    #[test]
    fn estimated_size_leaves_out_the_replaced_app_exe() {
        let sys = FakeSys::new();
        seed_nsis(&sys, "1.0.0");
        let d = dir(&sys);
        sys.write_file(&d.join("app.exe"), &vec![1u8; 5000]).unwrap();
        sys.write_file(&d.join("uninstall.exe"), b"").unwrap();
        let payload = vec![7u8; 3000];
        run(&sys, &opts(&sys), &payload).unwrap();
        // 3000 bytes of app.exe + 9 bytes of uninstall.exe; the old 5000-byte app.exe is gone.
        assert_eq!(sys.reg_read_dword(ids::UNINSTALL_KEY, "EstimatedSize"), Some(3));
    }

    #[test]
    fn rollback_keeps_the_current_app_when_a_stale_old_exe_is_left_over() {
        let sys = FakeSys::new();
        seed_nsis(&sys, "1.0.0");
        let d = dir(&sys);
        sys.write_file(&d.join("app.exe"), b"CURRENT").unwrap();
        sys.write_file(&d.join("app.exe.old"), b"STALE").unwrap();
        sys.fail_once("write_file");
        assert!(run(&sys, &opts(&sys), PAYLOAD).is_err());
        assert_eq!(sys.file(&d.join("app.exe")), Some(b"CURRENT".to_vec()));
    }
}
