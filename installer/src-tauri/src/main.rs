// ArcFall-Setup.exe: installs, updates (run by tauri-plugin-updater) and, copied into the install
// folder as uninstall.exe, uninstalls ArcFall.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod cli;
mod commands;
mod detect;
mod engine;
mod headless;
mod log;
mod payload;
mod sys;
mod webview2;

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::path::{Path, PathBuf};
use std::time::Duration;

use tauri::{Manager, WebviewWindowBuilder};

use cli::Mode;
use engine::install::Lang;
use sys::win::WinSys;
use sys::Sys;

/// The installer's own WebView2 data goes to a fresh temp folder that is deleted on exit, so it
/// leaves nothing behind.
fn webview_data_dir() -> PathBuf {
    let mut h = RandomState::new().build_hasher();
    h.write_u32(std::process::id());
    std::env::temp_dir().join(format!("arcfall-setup-wv-{:016x}", h.finish()))
}

/// The WebView2 browser processes keep the folder open until shortly after we exit. Try for a
/// moment; if it is still locked, a hidden `cmd` deletes it a few seconds after we are gone.
fn remove_webview_data(dir: &Path) {
    for _ in 0..8 {
        match std::fs::remove_dir_all(dir) {
            Ok(()) => return,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
            Err(_) => std::thread::sleep(Duration::from_millis(250)),
        }
    }
    match sys::win::delete_after_exit(dir) {
        Ok(()) => ::log::info!("{} is still in use; deleting it after exit", dir.display()),
        Err(e) => ::log::warn!("could not remove {}: {e}", dir.display()),
    }
}

/// A relocated uninstaller deletes its own `%TEMP%\arcfall-uninstall-*` copy after it exits,
/// whatever the outcome (cancelled included). Deleting at reboot needs admin rights.
fn remove_relocated_copy(mode: &Mode, self_exe: &Path) {
    if !matches!(mode, Mode::Uninstall { relocated_from: Some(_), .. }) {
        return;
    }
    if let Some(folder) = headless::relocated_temp_folder(self_exe, &std::env::temp_dir()) {
        if let Err(e) = sys::win::delete_after_exit(&folder) {
            ::log::warn!("could not schedule removal of {}: {e}", folder.display());
        }
    }
}

/// Exits with `code`, removing a relocated uninstaller's temp copy first.
fn exit(mode: &Mode, self_exe: &Path, code: i32) -> ! {
    remove_relocated_copy(mode, self_exe);
    std::process::exit(code);
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let self_exe = std::env::current_exe().unwrap_or_default();
    let exe_name = self_exe
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let parsed = cli::parse(&args, &exe_name);
    let relocated = matches!(parsed.mode, Mode::Uninstall { relocated_from: Some(_), .. });
    let silent = match &parsed.mode {
        Mode::Install { silent, .. } | Mode::Update { silent, .. } | Mode::Uninstall { silent, .. } => *silent,
    };

    // One setup at a time. A relocated uninstaller waits for its parent, which is exiting.
    let wait = if relocated { Duration::from_secs(10) } else { Duration::ZERO };
    let alone = sys::win::acquire_single_instance(sys::win::SETUP_MUTEX, wait);
    // Only the setup that owns the mutex may start the shared log afresh.
    let log_path = log::init(&std::env::temp_dir(), relocated || !alone);
    if !alone {
        ::log::warn!("another ArcFall setup is running; exiting ({:?})", parsed.mode);
        if !silent {
            webview2::tell(
                "ArcFall kurulumu zaten çalışıyor.",
                "ArcFall Setup is already running.",
            );
        }
        std::process::exit(1);
    }
    ::log::info!("ArcFall Setup {} {:?}", env!("CARGO_PKG_VERSION"), parsed.mode);
    if !parsed.ignored.is_empty() {
        ::log::warn!("ignored arguments: {:?}", parsed.ignored);
    }
    if !payload::is_embedded() {
        ::log::warn!("this build carries no app.exe; install and update will fail");
    }

    let context = tauri::generate_context!();
    let version = context.package_info().version.clone();

    // An uninstall started from the install folder continues from a copy in %TEMP%.
    match WinSys::new() {
        Ok(sys) => {
            if let Some(code) = headless::relocate_if_needed(&parsed.mode, &sys, &self_exe, &args) {
                std::process::exit(code);
            }
            if silent {
                // A silent install leaves a working app: WebView2 is installed without asking.
                if matches!(parsed.mode, Mode::Install { .. }) && webview2::ensure_webview2(true).is_err() {
                    ::log::error!("WebView2 is missing and could not be installed; ArcFall will not start until it is");
                }
                let lang = if commands::system_lang() == "tr" { Lang::Tr } else { Lang::En };
                let code = headless::run_headless(&parsed.mode, &sys, &version, lang, &payload::app_exe);
                if code == 0 && matches!(parsed.mode, Mode::Install { .. }) {
                    if let Err(e) = log::finalize(&sys.known().appdata) {
                        ::log::warn!("could not move the setup log: {e}");
                    }
                }
                exit(&parsed.mode, &self_exe, code);
            }
        }
        Err(e) => {
            ::log::error!("cannot start: {e}");
            exit(&parsed.mode, &self_exe, 1);
        }
    }

    // The passive update comes from the running app, which already uses WebView2.
    if !matches!(parsed.mode, Mode::Update { .. }) && webview2::ensure_webview2(false).is_err() {
        exit(&parsed.mode, &self_exe, 1);
    }

    // Set on the window, not through WEBVIEW2_USER_DATA_FOLDER: an environment variable would be
    // inherited by the app that "Launch" or an update starts, which would then run on this
    // throwaway profile.
    let wv_dir = webview_data_dir();
    let window_data_dir = wv_dir.clone();
    let mode = parsed.mode.clone();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .on_window_event(|window, event| {
            // Title bar close and Alt+F4 must not stop an install, update or uninstall halfway.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if !window.state::<commands::SetupState>().may_close() {
                    ::log::info!("close ignored: work in progress");
                    api.prevent_close();
                }
            }
        })
        .setup(move |app| {
            let version = semver::Version::parse(&app.package_info().version.to_string())?;
            app.manage(commands::SetupState::new(parsed.mode.clone(), version, log_path.clone()));
            let config = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == "main")
                .cloned()
                .ok_or("tauri.conf.json has no main window")?;
            let window = WebviewWindowBuilder::from_config(app.handle(), &config)?
                .data_directory(window_data_dir.clone())
                .build()?;
            window.show()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_context,
            commands::start_install,
            commands::start_update,
            commands::cancel,
            commands::start_uninstall,
            commands::launch_app,
            commands::open_log,
            commands::close_window,
            commands::pick_dir,
        ])
        .build(context)
        .expect("error while building the ArcFall installer");
    let code = app.run_return(|_, _| {});
    remove_webview_data(&wv_dir);
    exit(&mode, &self_exe, code);
}
