// The commands and events the installer UI uses. Nothing else is exposed: no file system, no
// shell. Long work runs on its own thread and reports through `setup:step` / `setup:finished`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use arcfall_core::deps::install::{InstallPhase, InstallProgress};
use arcfall_core::deps::locate::probe;
use arcfall_core::deps::net::GithubFetcher;
use arcfall_core::deps::Tool;
use arcfall_core::ids;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::cli::Mode;
use crate::detect::{decide, find_installed, Action, Installed};
use crate::engine::components::{self, ComponentEvent};
use crate::engine::install::{install, InstallOptions, Lang};
use crate::engine::uninstall::{schedule_temp_cleanup, uninstall, UninstallChoice};
use crate::sys::win::WinSys;
use crate::sys::Sys;

/// The GitHub Releases page behind the "All versions" link.
pub const RELEASES_URL: Option<&str> = Some("https://github.com/ArcFallApp/ArcFall/releases");

pub struct SetupState {
    pub mode: Mode,
    pub version: semver::Version,
    cancel: Arc<AtomicBool>,
    busy: AtomicBool,
    /// Set while an install, update or uninstall runs; the window refuses to close meanwhile.
    running: Arc<AtomicBool>,
    log_path: Mutex<PathBuf>,
    /// Where the app ended up (for "Launch").
    installed_dir: Mutex<Option<PathBuf>>,
}

impl SetupState {
    pub fn new(mode: Mode, version: semver::Version, log_path: PathBuf) -> Self {
        SetupState {
            mode,
            version,
            cancel: Arc::new(AtomicBool::new(false)),
            busy: AtomicBool::new(false),
            running: Arc::new(AtomicBool::new(false)),
            log_path: Mutex::new(log_path),
            installed_dir: Mutex::new(None),
        }
    }

    /// False while an install, update or uninstall runs: closing then would stop it halfway,
    /// past any rollback.
    pub fn may_close(&self) -> bool {
        !self.running.load(Ordering::SeqCst)
    }
}

/// Marks work as running until dropped. Dropped just before the finished event (the Updating
/// screen closes the window on it) and also when the worker thread panics.
struct Working(Arc<AtomicBool>);

impl Drop for Working {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Running {
    pub active_downloads: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct Context {
    pub mode: &'static str,
    pub action: &'static str,
    pub installed_version: Option<String>,
    pub version: String,
    pub default_dir: String,
    pub dir_locked: bool,
    pub lang: &'static str,
    pub running: Option<Running>,
    pub missing_components: Vec<String>,
    /// Fixed size estimate per component key, in MB.
    pub component_mb: BTreeMap<&'static str, u32>,
    pub releases_url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct InstallRequest {
    pub dir: String,
    pub desktop: bool,
    pub start_menu: bool,
    pub autostart: bool,
    pub lang: String,
    pub components: Vec<String>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct UninstallRequest {
    pub remove_settings: bool,
    pub remove_components: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct StepEvent {
    pub part: &'static str,
    pub state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub received: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ComponentResult {
    pub tool: &'static str,
    pub version: Option<String>,
    pub ok: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct FinishedEvent {
    pub ok: bool,
    pub components: Vec<ComponentResult>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub const STEP_EVENT: &str = "setup:step";
pub const FINISHED_EVENT: &str = "setup:finished";

/// Windows UI language: Turkish → "tr", anything else → "en".
pub fn system_lang() -> &'static str {
    const LANG_TURKISH: u16 = 0x1f;
    let id = unsafe { windows::Win32::Globalization::GetUserDefaultUILanguage() };
    if id & 0x3ff == LANG_TURKISH {
        "tr"
    } else {
        "en"
    }
}

fn mode_name(mode: &Mode) -> &'static str {
    match mode {
        Mode::Install { .. } => "install",
        Mode::Update { .. } => "update",
        Mode::Uninstall { .. } => "uninstall",
    }
}

fn action_name(action: &Action) -> &'static str {
    match action {
        Action::Fresh => "fresh",
        Action::Upgrade => "upgrade",
        Action::Repair => "repair",
        Action::Downgrade { .. } => "downgrade",
    }
}

fn tool_from_key(key: &str) -> Option<Tool> {
    Tool::from_key(key)
}

/// The install this run acts on: for a relocated uninstaller, the folder it was started from;
/// otherwise the registered one.
fn target_install(sys: &dyn Sys, mode: &Mode) -> Option<Installed> {
    match mode {
        Mode::Uninstall { relocated_from, .. } => crate::headless::uninstall_target(sys, relocated_from.as_deref()),
        _ => find_installed(sys),
    }
}

/// The install the UI's "Uninstall" removes: the uninstaller's own target, or, from the setup's
/// Welcome screen (install mode), the registered install. The setup runs from outside that
/// folder, so no relocation is needed. Never during an update.
fn uninstall_request_target(sys: &dyn Sys, mode: &Mode) -> Result<Installed, &'static str> {
    if matches!(mode, Mode::Update { .. }) {
        return Err("notUninstall");
    }
    target_install(sys, mode).ok_or("notInstalled")
}

fn default_dir(sys: &dyn Sys, mode: &Mode, installed: Option<&Installed>) -> PathBuf {
    if let Some(i) = installed {
        return i.dir.clone();
    }
    if let Mode::Install { dir: Some(d), .. } = mode {
        return d.clone();
    }
    sys.known().local_appdata.join(ids::PRODUCT_NAME)
}

#[tauri::command]
pub async fn get_context(state: State<'_, SetupState>) -> Result<Context, String> {
    let sys = WinSys::new().map_err(|e| e.to_string())?;
    let installed = target_install(&sys, &state.mode);
    let action = decide(installed.as_ref(), &state.version);
    let dir = default_dir(&sys, &state.mode, installed.as_ref());
    let running = sys
        .running_app(&dir)
        .map(|r| Running { active_downloads: r.active_downloads });
    let missing_components = match state.mode {
        Mode::Install { .. } => components::missing(&components::bin_dir(sys.known()))
            .await
            .into_iter()
            .map(|t| t.key().to_string())
            .collect(),
        _ => Vec::new(),
    };
    Ok(Context {
        mode: mode_name(&state.mode),
        action: action_name(&action),
        installed_version: installed
            .as_ref()
            .and_then(|i| i.version.as_ref().map(|v| v.to_string())),
        version: state.version.to_string(),
        default_dir: dir.display().to_string(),
        dir_locked: installed.is_some(),
        lang: system_lang(),
        running,
        missing_components,
        component_mb: components::COMPONENT_SIZE_MB.iter().map(|(t, mb)| (t.key(), *mb)).collect(),
        releases_url: RELEASES_URL.map(str::to_string),
    })
}

fn step(part: &'static str, state: &'static str) -> StepEvent {
    StepEvent { part, state, received: None, total: None, error: None }
}

/// What the UI shows for one component event.
pub fn component_step(event: &ComponentEvent) -> StepEvent {
    match event {
        ComponentEvent::Started(t) => step(t.key(), "downloading"),
        ComponentEvent::Progress(InstallProgress { tool, phase, received, total }) => {
            let state = match phase {
                InstallPhase::Download => "downloading",
                InstallPhase::Verify | InstallPhase::Extract | InstallPhase::Done => "verifying",
            };
            StepEvent { received: Some(*received), total: *total, ..step(tool.key(), state) }
        }
        ComponentEvent::Done(t) => step(t.key(), "done"),
        ComponentEvent::Failed(t, code) if code == "cancelled" => step(t.key(), "skipped"),
        ComponentEvent::Failed(t, code) => StepEvent { error: Some(code.clone()), ..step(t.key(), "error") },
        ComponentEvent::Skipped(t) => step(t.key(), "skipped"),
    }
}

fn finish(app: &AppHandle, ev: FinishedEvent) {
    if let Err(e) = app.emit(FINISHED_EVENT, ev) {
        log::error!("could not emit {FINISHED_EVENT}: {e}");
    }
}

fn emit_step(app: &AppHandle, ev: StepEvent) {
    if let Err(e) = app.emit(STEP_EVENT, ev) {
        log::warn!("could not emit {STEP_EVENT}: {e}");
    }
}

fn claim(state: &SetupState) -> Result<Working, String> {
    if state.busy.swap(true, Ordering::SeqCst) {
        return Err("busy".into());
    }
    state.cancel.store(false, Ordering::SeqCst);
    state.running.store(true, Ordering::SeqCst);
    Ok(Working(state.running.clone()))
}

#[tauri::command]
pub fn start_install(app: AppHandle, state: State<'_, SetupState>, opts: InstallRequest) -> Result<(), String> {
    let requested = PathBuf::from(opts.dir.trim());
    if !requested.is_absolute() {
        return Err("dirNotAbsolute".into());
    }
    let working = claim(&state)?;
    let version = state.version.to_string();
    let cancel = state.cancel.clone();
    let mode = state.mode.clone();
    std::thread::spawn(move || {
        let result = run_install(&app, &mode, requested, opts, &version, &cancel);
        drop(working);
        finish(&app, result);
    });
    Ok(())
}

fn run_install(
    app: &AppHandle,
    mode: &Mode,
    requested: PathBuf,
    opts: InstallRequest,
    version: &str,
    cancel: &AtomicBool,
) -> FinishedEvent {
    let failed = |error: String| FinishedEvent { ok: false, components: Vec::new(), error: Some(error) };
    let sys = match WinSys::new() {
        Ok(s) => s,
        Err(e) => return failed(e.to_string()),
    };
    // Over an existing install the folder is fixed, whatever the UI sent.
    let dir = target_install(&sys, mode).map(|i| i.dir).unwrap_or(requested);
    let language = if opts.lang == "tr" { Lang::Tr } else { Lang::En };
    let install_opts = InstallOptions {
        dir: dir.clone(),
        desktop: opts.desktop,
        start_menu: opts.start_menu,
        autostart: opts.autostart,
        language,
        version: version.to_string(),
    };

    emit_step(app, step("app", "downloading"));
    let payload = match crate::payload::app_exe() {
        Ok(p) => p,
        Err(e) => {
            log::error!("payload: {e}");
            emit_step(app, StepEvent { error: Some(e.to_string()), ..step("app", "error") });
            return failed(e.to_string());
        }
    };
    if let Err(e) = install(&sys, &install_opts, &payload, &|s| log::info!("step {s:?}")) {
        emit_step(app, StepEvent { error: Some(e.to_string()), ..step("app", "error") });
        return failed(e.to_string());
    }
    emit_step(app, step("app", "done"));
    if let Some(state) = app.try_state::<SetupState>() {
        *state.installed_dir.lock().unwrap_or_else(|e| e.into_inner()) = Some(dir.clone());
    }

    let tools: Vec<Tool> = opts.components.iter().filter_map(|k| tool_from_key(k)).collect();
    let bin = components::bin_dir(sys.known());
    let results = if tools.is_empty() {
        Vec::new()
    } else {
        let emit = |e: ComponentEvent| emit_step(app, component_step(&e));
        tauri::async_runtime::block_on(async {
            match GithubFetcher::new() {
                Ok(f) => components::install_components(&f, &tools, &bin, cancel, &emit).await,
                Err(e) => {
                    log::error!("no HTTP client: {e}");
                    tools.iter().map(|t| {
                        emit(ComponentEvent::Failed(*t, "network".into()));
                        (*t, Err("network".to_string()))
                    }).collect()
                }
            }
        })
    };
    let components = results
        .into_iter()
        .map(|(tool, r)| {
            let version = if r.is_ok() {
                tauri::async_runtime::block_on(probe(tool, &bin.join(tool.exe_name())))
            } else {
                None
            };
            ComponentResult { tool: tool.key(), version, ok: r.is_ok() }
        })
        .collect();

    match crate::log::finalize(&sys.known().appdata) {
        Ok(Some(moved)) => {
            if let Some(state) = app.try_state::<SetupState>() {
                *state.log_path.lock().unwrap_or_else(|e| e.into_inner()) = moved;
            }
        }
        Ok(None) => {}
        Err(e) => log::warn!("could not move the setup log: {e}"),
    }
    FinishedEvent { ok: true, components, error: None }
}

/// The passive update (`/P /UPDATE`): the Updating screen calls this once it listens for events.
/// On success the app is restarted (with `/R`) and the screen closes the window.
#[tauri::command]
pub fn start_update(app: AppHandle, state: State<'_, SetupState>) -> Result<(), String> {
    let Mode::Update { relaunch, app_args, .. } = state.mode.clone() else {
        return Err("notUpdate".into());
    };
    let working = claim(&state)?;
    let version = state.version.clone();
    std::thread::spawn(move || {
        emit_step(&app, step("app", "downloading"));
        let result = WinSys::new()
            .map_err(|e| e.to_string())
            .and_then(|sys| crate::headless::run_update(&sys, &version, &crate::payload::app_exe, relaunch, &app_args));
        let ev = match result {
            Ok(_) => {
                emit_step(&app, step("app", "done"));
                FinishedEvent { ok: true, components: Vec::new(), error: None }
            }
            Err(e) => {
                emit_step(&app, StepEvent { error: Some(e.clone()), ..step("app", "error") });
                FinishedEvent { ok: false, components: Vec::new(), error: Some(e) }
            }
        };
        drop(working);
        finish(&app, ev);
    });
    Ok(())
}

/// Stops the components only; the app's own files are written in seconds and roll back by
/// themselves on failure.
#[tauri::command]
pub fn cancel(state: State<'_, SetupState>) {
    log::info!("cancel requested");
    state.cancel.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub fn start_uninstall(app: AppHandle, state: State<'_, SetupState>, choice: UninstallRequest) -> Result<(), String> {
    let working = claim(&state)?;
    let mode = state.mode.clone();
    std::thread::spawn(move || {
        let ev = run_uninstall(&mode, choice);
        drop(working);
        finish(&app, ev);
    });
    Ok(())
}

fn run_uninstall(mode: &Mode, choice: UninstallRequest) -> FinishedEvent {
    let failed = |error: String| FinishedEvent { ok: false, components: Vec::new(), error: Some(error) };
    let sys = match WinSys::new() {
        Ok(s) => s,
        Err(e) => return failed(e.to_string()),
    };
    let installed = match uninstall_request_target(&sys, mode) {
        Ok(i) => i,
        Err(code) => {
            log::error!("uninstall refused: {code}");
            return failed(code.into());
        }
    };
    let choice = UninstallChoice {
        remove_settings: choice.remove_settings,
        remove_components: choice.remove_components,
    };
    let result = uninstall(&sys, &installed, choice);
    if matches!(mode, Mode::Uninstall { relocated_from: Some(_), .. }) {
        if let Ok(me) = std::env::current_exe() {
            schedule_temp_cleanup(&sys, &me);
        }
    }
    match result {
        Ok(()) => FinishedEvent { ok: true, components: Vec::new(), error: None },
        Err(e) => failed(e.to_string()),
    }
}

#[tauri::command]
pub fn launch_app(app: AppHandle, state: State<'_, SetupState>) -> Result<(), String> {
    let dir = state
        .installed_dir
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .ok_or("notInstalled")?;
    let sys = WinSys::new().map_err(|e| e.to_string())?;
    sys.spawn(&dir.join(ids::APP_EXE), &[]).map_err(|e| e.to_string())?;
    app.exit(0);
    Ok(())
}

#[tauri::command]
pub fn open_log(state: State<'_, SetupState>) -> Result<(), String> {
    let path = state.log_path.lock().unwrap_or_else(|e| e.into_inner()).clone();
    shell_open(&path)
}

fn shell_open(path: &Path) -> Result<(), String> {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let result = unsafe {
        ShellExecuteW(None, &HSTRING::from("open"), &HSTRING::from(path.as_os_str()), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL)
    };
    // ShellExecute reports success with a value above 32.
    if result.0 as isize > 32 {
        Ok(())
    } else {
        Err(format!("could not open {}", path.display()))
    }
}

#[tauri::command]
pub fn close_window(app: AppHandle, state: State<'_, SetupState>) -> Result<(), String> {
    if !state.may_close() {
        log::info!("close ignored: work in progress");
        return Err("busy".into());
    }
    app.exit(0);
    Ok(())
}

#[tauri::command]
pub async fn pick_dir(app: AppHandle, current: Option<String>) -> Result<Option<String>, String> {
    let mut dialog = app.dialog().file();
    if let Some(c) = current.as_deref().map(Path::new).and_then(|p| p.parent()).filter(|p| p.exists()) {
        dialog = dialog.set_directory(c);
    }
    let Some(picked) = dialog.blocking_pick_folder() else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    // Picking a folder installs into "<folder>\ArcFall", as NSIS did.
    let target = if path.file_name().is_some_and(|n| n.eq_ignore_ascii_case(ids::PRODUCT_NAME)) {
        path
    } else {
        path.join(ids::PRODUCT_NAME)
    };
    Ok(Some(target.display().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn component_events_map_to_ui_steps() {
        let p = ComponentEvent::Progress(InstallProgress {
            tool: Tool::Ffmpeg,
            phase: InstallPhase::Download,
            received: 5,
            total: Some(10),
        });
        assert_eq!(
            component_step(&p),
            StepEvent { part: "ffmpeg", state: "downloading", received: Some(5), total: Some(10), error: None }
        );
        let v = ComponentEvent::Progress(InstallProgress { tool: Tool::Deno, phase: InstallPhase::Extract, received: 1, total: None });
        assert_eq!(component_step(&v).state, "verifying");
        let f = component_step(&ComponentEvent::Failed(Tool::Ytdlp, "network".into()));
        assert_eq!((f.part, f.state, f.error.as_deref()), ("ytdlp", "error", Some("network")));
        assert_eq!(component_step(&ComponentEvent::Skipped(Tool::Deno)).state, "skipped");
        // The user's own cancel is not an error: the tool that was downloading shows "skipped".
        let c = component_step(&ComponentEvent::Failed(Tool::Ffmpeg, "cancelled".into()));
        assert_eq!((c.part, c.state, c.error.as_deref()), ("ffmpeg", "skipped", None));
        assert_eq!(component_step(&ComponentEvent::Done(Tool::Deno)).state, "done");
    }

    #[test]
    fn closing_is_refused_while_work_runs() {
        let mode = Mode::Install { silent: false, dir: None };
        let state = SetupState::new(mode, semver::Version::new(1, 0, 0), PathBuf::new());
        assert!(state.may_close());
        let working = claim(&state).unwrap();
        assert!(!state.may_close());
        assert!(claim(&state).is_err());
        drop(working);
        assert!(state.may_close());
    }

    #[test]
    fn closing_is_allowed_again_when_the_worker_panics() {
        let mode = Mode::Install { silent: false, dir: None };
        let state = SetupState::new(mode, semver::Version::new(1, 0, 0), PathBuf::new());
        let working = claim(&state).unwrap();
        let joined = std::thread::spawn(move || {
            let _w = working;
            panic!("worker failed");
        })
        .join();
        assert!(joined.is_err());
        assert!(state.may_close());
    }

    #[test]
    fn relocated_uninstall_targets_the_folder_it_came_from() {
        let sys = crate::sys::FakeSys::new();
        let mode = Mode::Uninstall { silent: false, relocated_from: Some(PathBuf::from(r"C:\X\ArcFall")) };
        assert_eq!(target_install(&sys, &mode).unwrap().dir, PathBuf::from(r"C:\X\ArcFall"));
        let plain = Mode::Uninstall { silent: false, relocated_from: None };
        assert!(target_install(&sys, &plain).is_none());
    }

    #[test]
    fn setup_uninstall_targets_the_registered_install_and_never_runs_in_update_mode() {
        let sys = crate::sys::FakeSys::new();
        let install = Mode::Install { silent: false, dir: None };
        assert_eq!(uninstall_request_target(&sys, &install).unwrap_err(), "notInstalled");
        let code = crate::headless::run_headless(
            &Mode::Install { silent: true, dir: None },
            &sys,
            &semver::Version::new(1, 0, 0),
            Lang::En,
            &|| Ok(b"APP".to_vec()),
        );
        assert_eq!(code, 0);
        let target = uninstall_request_target(&sys, &install).unwrap();
        assert_eq!(target.dir, sys.known().local_appdata.join("ArcFall"));
        let update = Mode::Update { silent: false, relaunch: false, app_args: vec![] };
        assert_eq!(uninstall_request_target(&sys, &update).unwrap_err(), "notUninstall");
    }

    #[test]
    fn default_dir_prefers_install_then_d_then_local_appdata() {
        let sys = crate::sys::FakeSys::new();
        let none = Mode::Install { silent: false, dir: None };
        assert_eq!(default_dir(&sys, &none, None), sys.known().local_appdata.join("ArcFall"));
        let d = Mode::Install { silent: true, dir: Some(PathBuf::from(r"D:\Apps\ArcFall")) };
        assert_eq!(default_dir(&sys, &d, None), PathBuf::from(r"D:\Apps\ArcFall"));
        let inst = Installed { dir: PathBuf::from(r"E:\AF"), version: None };
        assert_eq!(default_dir(&sys, &d, Some(&inst)), PathBuf::from(r"E:\AF"));
    }
}
