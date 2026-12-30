// Runs without a window: silent install (/S), quiet update (/S /UPDATE) and silent uninstall.
// Also the first step of every uninstall started from the install folder: copy ourselves to
// %TEMP% and run from there, so the folder can be removed.

use std::io;
use std::path::{Path, PathBuf};

use arcfall_core::ids;

use crate::cli::Mode;
use crate::detect::{decide, find_installed, Action, Installed};
use crate::engine::install::{install, update, InstallOptions, Lang};
use crate::engine::uninstall::{relocate_self, schedule_temp_cleanup, uninstall, UninstallChoice};
use crate::sys::Sys;

/// The app.exe to write, decoded only when it is needed.
pub type PayloadFn<'a> = &'a dyn Fn() -> io::Result<Vec<u8>>;

/// The install an uninstall acts on: the folder a relocated copy was started from, else the
/// registered one. A `--from-temp` folder that is not the registered install is refused: the
/// uninstall would otherwise delete the registered install's keys for a folder it never owned.
pub fn uninstall_target(sys: &dyn Sys, relocated_from: Option<&Path>) -> Option<Installed> {
    let registered = find_installed(sys);
    let Some(dir) = relocated_from else {
        return registered;
    };
    match registered {
        Some(r) if !same_dir(&r.dir, dir) => {
            log::error!("--from-temp {} is not the registered install {}", dir.display(), r.dir.display());
            None
        }
        r => Some(Installed { dir: dir.to_path_buf(), version: r.and_then(|i| i.version) }),
    }
}

/// The `%TEMP%\arcfall-uninstall-*` folder a relocated uninstaller runs from, to delete after it
/// exits; None for any other location, so nothing else is ever removed that way.
pub fn relocated_temp_folder(self_exe: &Path, temp: &Path) -> Option<PathBuf> {
    let folder = self_exe.parent()?;
    let name = folder.file_name()?.to_string_lossy().to_lowercase();
    let in_temp = folder.parent().is_some_and(|p| same_dir(p, temp));
    (in_temp && name.starts_with("arcfall-uninstall-")).then(|| folder.to_path_buf())
}

fn same_dir(a: &Path, b: &Path) -> bool {
    let n = |p: &Path| p.to_string_lossy().trim_end_matches(['\\', '/']).to_lowercase();
    n(a) == n(b)
}

/// An uninstall run from inside the install folder copies itself to %TEMP%, starts the copy with
/// the same arguments plus `--from-temp <dir>`, and this process exits (Some(exit code)).
/// None: carry on here.
pub fn relocate_if_needed(mode: &Mode, sys: &dyn Sys, self_exe: &Path, args: &[String]) -> Option<i32> {
    let Mode::Uninstall { relocated_from: None, .. } = mode else {
        return None;
    };
    let installed = find_installed(sys)?;
    if !self_exe.parent().is_some_and(|p| same_dir(p, &installed.dir)) {
        return None;
    }
    let copy = match relocate_self(sys, &installed.dir) {
        Ok(c) => c,
        Err(e) => {
            log::error!("could not copy the uninstaller to %TEMP%: {e}");
            return Some(1);
        }
    };
    let mut relaunch: Vec<String> = args.to_vec();
    relaunch.push("--from-temp".into());
    relaunch.push(installed.dir.to_string_lossy().into_owned());
    match sys.spawn(&copy, &relaunch) {
        Ok(()) => {
            log::info!("uninstaller relocated to {}", copy.display());
            Some(0)
        }
        Err(e) => {
            log::error!("could not start {}: {e}", copy.display());
            Some(1)
        }
    }
}

/// The silent install's choices: shortcuts on, autostart off, the system language, no components.
fn silent_options(sys: &dyn Sys, dir: Option<&Path>, version: &semver::Version, lang: Lang) -> InstallOptions {
    let dir = find_installed(sys)
        .map(|i| i.dir)
        .or_else(|| dir.map(Path::to_path_buf))
        .unwrap_or_else(|| sys.known().local_appdata.join(ids::PRODUCT_NAME));
    InstallOptions {
        dir,
        desktop: true,
        start_menu: true,
        autostart: false,
        language: lang,
        version: version.to_string(),
    }
}

fn relaunch_app(sys: &dyn Sys, dir: &Path, args: &[String]) {
    let exe: PathBuf = dir.join(ids::APP_EXE);
    if let Err(e) = sys.spawn(&exe, args) {
        log::error!("could not restart {}: {e}", exe.display());
    }
}

/// Runs an update over the registered install. Downgrades are refused (no change). With
/// `relaunch`, the app is started again with `app_args` whatever the outcome, since the updater
/// closed it. Ok(true) = files were updated.
pub fn run_update(
    sys: &dyn Sys,
    version: &semver::Version,
    payload: PayloadFn,
    relaunch: bool,
    app_args: &[String],
) -> Result<bool, String> {
    let Some(installed) = find_installed(sys) else {
        log::error!("update: no ArcFall install is registered");
        return Err("notInstalled".into());
    };
    let result = match decide(Some(&installed), version) {
        Action::Downgrade { installed: v } => {
            log::warn!("update: installed {v} is newer than {version}; nothing changed");
            Ok(false)
        }
        _ => payload()
            .map_err(|e| e.to_string())
            .and_then(|p| update(sys, &installed, &p, &version.to_string()).map_err(|e| e.to_string()))
            .map(|()| true),
    };
    if let Err(e) = &result {
        log::error!("update failed: {e}");
    }
    if relaunch {
        relaunch_app(sys, &installed.dir, app_args);
    }
    result
}

/// The whole run for `/S`. Returns the process exit code.
pub fn run_headless(mode: &Mode, sys: &dyn Sys, version: &semver::Version, lang: Lang, payload: PayloadFn) -> i32 {
    match mode {
        Mode::Install { dir, .. } => {
            if let Action::Downgrade { installed } = decide(find_installed(sys).as_ref(), version) {
                log::warn!("silent install: installed {installed} is newer than {version}; nothing changed");
                return 0;
            }
            let opts = silent_options(sys, dir.as_deref(), version, lang);
            let result = payload()
                .map_err(|e| e.to_string())
                .and_then(|p| install(sys, &opts, &p, &|s| log::info!("step {s:?}")).map_err(|e| e.to_string()));
            match result {
                Ok(()) => 0,
                Err(e) => {
                    log::error!("silent install failed: {e}");
                    1
                }
            }
        }
        Mode::Update { relaunch, app_args, .. } => match run_update(sys, version, payload, *relaunch, app_args) {
            Ok(_) => 0,
            Err(_) => 1,
        },
        Mode::Uninstall { relocated_from, .. } => {
            let Some(installed) = uninstall_target(sys, relocated_from.as_deref()) else {
                log::error!("silent uninstall: no ArcFall install found");
                return 1;
            };
            let result = uninstall(sys, &installed, UninstallChoice { remove_settings: false, remove_components: false });
            if relocated_from.is_some() {
                if let Ok(me) = std::env::current_exe() {
                    schedule_temp_cleanup(sys, &me);
                }
            }
            match result {
                Ok(()) => 0,
                Err(e) => {
                    log::error!("silent uninstall failed: {e}");
                    1
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sys::FakeSys;

    fn v(s: &str) -> semver::Version {
        semver::Version::parse(s).unwrap()
    }

    fn payload() -> io::Result<Vec<u8>> {
        Ok(b"NEW".to_vec())
    }

    fn dir(sys: &FakeSys) -> PathBuf {
        sys.known().local_appdata.join("ArcFall")
    }

    /// Installs version `ver` the normal way, so the registry and files look real.
    fn installed(sys: &FakeSys, ver: &str) {
        let code = run_headless(
            &Mode::Install { silent: true, dir: None },
            sys,
            &v(ver),
            Lang::En,
            &|| Ok(b"OLD".to_vec()),
        );
        assert_eq!(code, 0);
        sys.calls.borrow_mut().clear();
    }

    #[test]
    fn headless_update_downgrade_is_noop() {
        let sys = FakeSys::new();
        installed(&sys, "2.0.0");
        let mode = Mode::Update { silent: true, relaunch: false, app_args: vec![] };
        let decoded = std::cell::Cell::new(false);
        let code = run_headless(&mode, &sys, &v("1.0.0"), Lang::En, &|| {
            decoded.set(true);
            payload()
        });
        assert_eq!(code, 0);
        assert!(!decoded.get(), "a downgrade must not even decode the payload");
        assert_eq!(sys.file(&dir(&sys).join("app.exe")), Some(b"OLD".to_vec()));
        assert_eq!(sys.reg_read_str(ids::UNINSTALL_KEY, "DisplayVersion").as_deref(), Some("2.0.0"));
        let writes: Vec<String> = sys.calls.borrow().iter().filter(|c| !c.starts_with("sleep")).cloned().collect();
        assert!(writes.is_empty(), "{writes:?}");
    }

    #[test]
    fn headless_update_relaunches_with_args() {
        let sys = FakeSys::new();
        installed(&sys, "1.0.0");
        let mode = Mode::Update { silent: true, relaunch: true, app_args: vec!["a b".into()] };
        assert_eq!(run_headless(&mode, &sys, &v("1.1.0"), Lang::En, &payload), 0);
        assert_eq!(sys.file(&dir(&sys).join("app.exe")), Some(b"NEW".to_vec()));
        assert_eq!(sys.reg_read_str(ids::UNINSTALL_KEY, "DisplayVersion").as_deref(), Some("1.1.0"));
        let spawns = sys.calls_matching("spawn");
        assert_eq!(spawns, vec![format!("spawn {} {:?}", dir(&sys).join("app.exe").display(), ["a b"])]);
    }

    #[test]
    fn headless_update_without_install_fails() {
        let sys = FakeSys::new();
        let mode = Mode::Update { silent: true, relaunch: true, app_args: vec![] };
        assert_eq!(run_headless(&mode, &sys, &v("1.1.0"), Lang::En, &payload), 1);
        assert!(sys.calls_matching("write_file").is_empty());
    }

    #[test]
    fn headless_silent_install_has_no_components() {
        let sys = FakeSys::new();
        let target = PathBuf::from(r"C:\Apps\ArcFall");
        let mode = Mode::Install { silent: true, dir: Some(target.clone()) };
        assert_eq!(run_headless(&mode, &sys, &v("1.0.0"), Lang::Tr, &payload), 0);
        assert_eq!(sys.file(&target.join("app.exe")), Some(b"NEW".to_vec()));
        let bin = sys.known().appdata.join(ids::DATA_DIR_NAME).join("bin");
        let touched_bin: Vec<String> = sys
            .calls
            .borrow()
            .iter()
            .filter(|c| c.to_lowercase().contains(&bin.to_string_lossy().to_lowercase()))
            .cloned()
            .collect();
        assert!(touched_bin.is_empty(), "{touched_bin:?}");
        assert!(sys.calls_matching("spawn").is_empty());
        let store = sys.file(&sys.known().appdata.join(ids::DATA_DIR_NAME).join("store.json")).unwrap();
        assert!(String::from_utf8(store).unwrap().contains("turkish"));
    }

    #[test]
    fn headless_silent_install_refuses_downgrade() {
        let sys = FakeSys::new();
        installed(&sys, "2.0.0");
        let mode = Mode::Install { silent: true, dir: None };
        assert_eq!(run_headless(&mode, &sys, &v("1.0.0"), Lang::En, &payload), 0);
        assert_eq!(sys.file(&dir(&sys).join("app.exe")), Some(b"OLD".to_vec()));
    }

    #[test]
    fn from_temp_must_be_the_registered_install() {
        let sys = FakeSys::new();
        installed(&sys, "1.0.0");
        assert_eq!(uninstall_target(&sys, Some(&dir(&sys))).unwrap().dir, dir(&sys));
        assert!(uninstall_target(&sys, Some(Path::new(r"D:\Other"))).is_none());
        let empty = FakeSys::new();
        assert_eq!(uninstall_target(&empty, Some(Path::new(r"D:\Other"))).unwrap().dir, PathBuf::from(r"D:\Other"));
    }

    #[test]
    fn only_our_temp_copy_folder_is_cleaned_after_exit() {
        let temp = Path::new(r"C:\U\AppData\Local\Temp");
        assert_eq!(
            relocated_temp_folder(&temp.join("arcfall-uninstall-0123").join("uninstall.exe"), temp),
            Some(temp.join("arcfall-uninstall-0123"))
        );
        assert_eq!(relocated_temp_folder(&temp.join("uninstall.exe"), temp), None);
        assert_eq!(relocated_temp_folder(Path::new(r"C:\Apps\ArcFall\uninstall.exe"), temp), None);
        assert_eq!(relocated_temp_folder(&temp.join("x").join("arcfall-uninstall-1").join("u.exe"), temp), None);
    }

    #[test]
    fn uninstall_from_install_dir_relocates_first() {
        let sys = FakeSys::new();
        installed(&sys, "1.0.0");
        let mode = Mode::Uninstall { silent: true, relocated_from: None };
        let me = dir(&sys).join("uninstall.exe");
        let args = vec!["--uninstall".to_string(), "/S".to_string()];
        assert_eq!(relocate_if_needed(&mode, &sys, &me, &args), Some(0));
        let copies = sys.calls_matching("copy_self_to");
        assert_eq!(copies.len(), 1, "{copies:?}");
        let spawns = sys.calls_matching("spawn");
        assert_eq!(spawns.len(), 1);
        let d = dir(&sys).to_string_lossy().into_owned();
        assert!(spawns[0].contains("arcfall-uninstall-"), "{}", spawns[0]);
        assert!(spawns[0].ends_with(&format!("{:?}", ["--uninstall", "/S", "--from-temp", d.as_str()])), "{}", spawns[0]);
        // nothing was removed by this process
        assert!(sys.file(&dir(&sys).join("app.exe")).is_some());
    }

    #[test]
    fn uninstall_elsewhere_or_relocated_runs_in_place() {
        let sys = FakeSys::new();
        installed(&sys, "1.0.0");
        let me = PathBuf::from(r"C:\Downloads\ArcFall-Setup.exe");
        let mode = Mode::Uninstall { silent: false, relocated_from: None };
        assert_eq!(relocate_if_needed(&mode, &sys, &me, &[]), None);
        let mode = Mode::Uninstall { silent: false, relocated_from: Some(dir(&sys)) };
        assert_eq!(relocate_if_needed(&mode, &sys, &dir(&sys).join("uninstall.exe"), &[]), None);
        let mode = Mode::Install { silent: false, dir: None };
        assert_eq!(relocate_if_needed(&mode, &sys, &dir(&sys).join("uninstall.exe"), &[]), None);
        assert!(sys.calls_matching("copy_self_to").is_empty());
    }
}
