// Dependency bootstrap commands: find yt-dlp/Deno/ffmpeg, report release sizes, and install the
// ones the user agreed to into `%APPDATA%\.arcfall\bin`.

use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};

use crate::deps::gate::DepsGate;
use crate::deps::install::{asset_size, install_tool, InstallError, InstallProgress};
use crate::deps::net::{Fetcher, GithubFetcher};
use crate::deps::sources::release_spec;
use crate::deps::version::{parse_ytdlp_date, ytdlp_is_newer};
use crate::deps::{locate, runtime, Tool, ToolReport, ToolSource};
use crate::download::manager::DownloadManagerHandle;
use crate::settings::store::read_settings;
use crate::services::store_service::{
    next_checked_at, update_check_due, StoreService, DEPENDENCY_UPDATE_CHECKED_AT_KEY,
    DEPENDENCY_YTDLP_LATEST_KEY,
};

use super::ensure_object;

/// Tauri event carrying an `InstallProgress` while `deps_install` runs.
pub const PROGRESS_EVENT: &str = "deps:progress";

/// Managed state: the app's own bin folder and the cancel flag of the running install.
pub struct DepsState {
    pub bin_dir: PathBuf,
    pub cancel: Arc<AtomicBool>,
}

impl DepsState {
    pub fn new(bin_dir: PathBuf) -> Self {
        Self { bin_dir, cancel: Arc::new(AtomicBool::new(false)) }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DepsScanResult {
    pub tools: Vec<ToolReport>,
    /// Newer yt-dlp release tag, only checked for the app's own copy.
    pub ytdlp_update: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallOutcome {
    pub tool: Tool,
    pub ok: bool,
    /// `InstallError::code()` on failure.
    pub error: Option<String>,
}

impl InstallOutcome {
    fn from_result(tool: Tool, result: &Result<(), InstallError>) -> Self {
        match result {
            Ok(()) => Self { tool, ok: true, error: None },
            Err(err) => Self { tool, ok: false, error: Some(err.code().to_string()) },
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn parse_tools(keys: &[String]) -> Result<Vec<Tool>, String> {
    keys.iter()
        .map(|key| Tool::from_key(key).ok_or_else(|| format!("unknown tool: {key}")))
        .collect()
}

fn busy_outcomes(tools: &[Tool]) -> Vec<InstallOutcome> {
    tools
        .iter()
        .map(|&tool| InstallOutcome::from_result(tool, &Err(InstallError::Busy)))
        .collect()
}

/// Installs `tools` one after another; once one is cancelled the rest are not started and are
/// reported `cancelled`. Each outcome is logged to main.log.
async fn install_in_order<F, Fut>(tools: &[Tool], mut install: F) -> Vec<InstallOutcome>
where
    F: FnMut(Tool) -> Fut,
    Fut: Future<Output = Result<(), InstallError>>,
{
    let mut outcomes = Vec::with_capacity(tools.len());
    let mut cancelled = false;
    for &tool in tools {
        let result = if cancelled { Err(InstallError::Cancelled) } else { install(tool).await };
        cancelled |= result == Err(InstallError::Cancelled);
        match &result {
            Ok(()) => log::info!("dependency install {}: ok", tool.key()),
            Err(err) => log::warn!("dependency install {}: {} ({err:?})", tool.key(), err.code()),
        }
        outcomes.push(InstallOutcome::from_result(tool, &result));
    }
    outcomes
}

/// Latest yt-dlp release tag. `Err` when the lookup failed.
async fn latest_ytdlp_tag() -> Result<String, String> {
    let spec = release_spec(Tool::Ytdlp).ok_or("no yt-dlp release for this platform")?;
    let fetcher = GithubFetcher::new()?;
    let release = fetcher.latest_release(spec.repo).await.map_err(|e| e.to_string())?;
    Ok(release.tag)
}

/// What the yt-dlp update check keeps between runs (the two backend-only store keys).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct UpdateCheckRecord {
    /// `dependencyUpdateCheckedAt`: when a lookup last succeeded.
    checked_at: Option<u64>,
    /// `dependencyYtdlpLatest`: a release tag newer than the app's copy, found by that lookup.
    latest: Option<String>,
}

impl UpdateCheckRecord {
    fn load(data: &Value) -> Self {
        Self {
            checked_at: data.get(DEPENDENCY_UPDATE_CHECKED_AT_KEY).and_then(Value::as_u64),
            latest: data.get(DEPENDENCY_YTDLP_LATEST_KEY).and_then(Value::as_str).map(String::from),
        }
    }
}

/// Folds this scan's lookup (`None` when none ran) into `stored` and returns the record to keep
/// plus the update to show. A successful lookup moves the timestamp and replaces the stored tag;
/// a failed one changes nothing. The stored tag is shown while it is newer than `installed`, and
/// dropped once `installed` has caught up (kept, not shown, while `installed` cannot be read).
fn resolve_ytdlp_update(
    stored: &UpdateCheckRecord,
    installed: &str,
    now: u64,
    lookup: Option<Result<String, String>>,
) -> (UpdateCheckRecord, Option<String>) {
    let mut next = stored.clone();
    if let Some(lookup) = lookup {
        next.checked_at = next_checked_at(stored.checked_at, now, lookup.is_ok());
        if let Ok(tag) = lookup {
            next.latest = Some(tag);
        }
    }
    let shown = next.latest.clone().filter(|tag| ytdlp_is_newer(tag, installed));
    if shown.is_none() && parse_ytdlp_date(installed).is_some() {
        next.latest = None;
    }
    (next, shown)
}

// ---- deps_scan ------------------------------------------------------------------------------

/// Whether a scan looks for a newer yt-dlp: always when asked to, otherwise only when "keep
/// yt-dlp up to date" is on and the last check is old enough.
pub fn should_lookup(force: bool, keep_updated: bool, due: bool) -> bool {
    force || (keep_updated && due)
}

/// Finds the tools and points every yt-dlp call site at the one found. For the app's own yt-dlp
/// it also looks for a newer release, at most every 30 days unless `force_update_check`; that
/// lookup is the only network call a scan makes.
#[tauri::command]
pub async fn deps_scan(
    force_update_check: Option<bool>,
    deps: State<'_, DepsState>,
    store: State<'_, Arc<StoreService>>,
) -> Result<DepsScanResult, String> {
    let tools = locate::scan(&deps.bin_dir).await;
    let ytdlp = tools.iter().find(|r| r.tool == Tool::Ytdlp);
    runtime::set_resolved(deps.bin_dir.clone(), ytdlp.and_then(|r| r.path.clone()));

    let mut ytdlp_update = None;
    if let Some(report) = ytdlp.filter(|r| r.source == Some(ToolSource::App)) {
        let stored = UpdateCheckRecord::load(&store.read());
        let now = now_ms();
        let keep_updated = read_settings(&store).app.keep_ytdlp_updated;
        let due = update_check_due(stored.checked_at, now);
        let lookup = if should_lookup(force_update_check.unwrap_or(false), keep_updated, due) {
            let lookup = latest_ytdlp_tag().await;
            if let Err(err) = &lookup {
                log::warn!("yt-dlp update check failed: {err}");
            }
            Some(lookup)
        } else {
            None
        };
        let installed = report.version.as_deref().unwrap_or_default();
        let (next, update) = resolve_ytdlp_update(&stored, installed, now, lookup);
        ytdlp_update = update;
        if next != stored {
            let _write = store.write_lock();
            let mut data = ensure_object(store.read());
            data[DEPENDENCY_UPDATE_CHECKED_AT_KEY] = json!(next.checked_at);
            data[DEPENDENCY_YTDLP_LATEST_KEY] = json!(next.latest);
            if let Err(err) = store.write(&data) {
                log::warn!("could not save the yt-dlp update check: {err}");
            }
        }
    }
    Ok(DepsScanResult { tools, ytdlp_update })
}

// ---- deps_sizes -----------------------------------------------------------------------------

/// Download size per tool key. A tool whose release lookup fails is left out.
#[tauri::command]
pub async fn deps_sizes(tools: Vec<String>) -> HashMap<String, u64> {
    let mut sizes = HashMap::new();
    let fetcher = match GithubFetcher::new() {
        Ok(fetcher) => fetcher,
        Err(err) => {
            log::warn!("dependency size lookup unavailable: {err}");
            return sizes;
        }
    };
    for key in tools {
        let Some(tool) = Tool::from_key(&key) else { continue };
        let Some(spec) = release_spec(tool) else { continue };
        match fetcher.latest_release(spec.repo).await {
            Ok(release) => {
                if let Some(size) = asset_size(&release, tool) {
                    sizes.insert(key, size);
                }
            }
            Err(err) => log::warn!("dependency size lookup for {key} failed: {err}"),
        }
    }
    sizes
}

// ---- deps_install / deps_cancel_install -----------------------------------------------------

/// Installs the given tools in order. Every tool is reported `busy` while a download is active
/// or queued, or another install runs.
#[tauri::command]
pub async fn deps_install(
    tools: Vec<String>,
    app: AppHandle,
    deps: State<'_, DepsState>,
    gate: State<'_, DepsGate>,
    manager: State<'_, DownloadManagerHandle>,
) -> Result<Vec<InstallOutcome>, String> {
    let tools = parse_tools(&tools)?;
    // The gate is taken before the download check, so a start/resume issued from here on waits
    // for this install instead of slipping in after the check. Held until the function returns:
    // it is also what keeps two installs off install.rs's shared scratch files.
    let Some(_install) = gate.try_begin_install() else {
        log::warn!("dependency install refused: another install is running");
        return Ok(busy_outcomes(&tools));
    };
    if manager.has_active_or_queued().await.map_err(|e| e.to_string())? {
        log::warn!("dependency install refused: downloads are active or queued");
        return Ok(busy_outcomes(&tools));
    }

    deps.cancel.store(false, Ordering::SeqCst);
    let fetcher = GithubFetcher::new()?;
    let progress = |p: InstallProgress| {
        let _ = app.emit(PROGRESS_EVENT, p);
    };
    let (fetcher, bin_dir, cancel) = (&fetcher, deps.bin_dir.as_path(), deps.cancel.as_ref());
    let progress = &progress;
    Ok(install_in_order(&tools, |tool| install_tool(fetcher, tool, bin_dir, progress, cancel)).await)
}

/// Asks the running install to stop; the tools after it are reported `cancelled`.
#[tauri::command]
pub fn deps_cancel_install(deps: State<'_, DepsState>) -> bool {
    deps.cancel.store(true, Ordering::SeqCst);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_update_lookup_runs_when_forced_or_when_kept_updated_and_due() {
        assert!(!should_lookup(false, false, true));
        assert!(should_lookup(true, false, false));
        assert!(should_lookup(false, true, true));
        assert!(!should_lookup(false, true, false));
    }

    #[test]
    fn unknown_tool_keys_are_rejected() {
        assert_eq!(parse_tools(&["ffmpeg".into(), "ytdlp".into()]), Ok(vec![Tool::Ffmpeg, Tool::Ytdlp]));
        assert!(parse_tools(&["deno".into(), "node".into()]).is_err());
    }

    #[test]
    fn busy_reports_every_tool_busy() {
        let out = busy_outcomes(&[Tool::Deno, Tool::Ffmpeg]);
        assert_eq!(out.len(), 2);
        assert!(out.iter().all(|o| !o.ok && o.error.as_deref() == Some("busy")));
        assert_eq!(
            serde_json::to_value(&out[0]).unwrap(),
            json!({ "tool": "deno", "ok": false, "error": "busy" })
        );
    }

    #[tokio::test]
    async fn tools_after_a_cancelled_one_are_not_started() {
        let mut started = Vec::new();
        let out = install_in_order(&[Tool::Ytdlp, Tool::Deno, Tool::Ffmpeg], |tool| {
            started.push(tool);
            let result = match tool {
                Tool::Ytdlp => Ok(()),
                _ => Err(InstallError::Cancelled),
            };
            std::future::ready(result)
        })
        .await;
        assert_eq!(started, vec![Tool::Ytdlp, Tool::Deno]);
        let errors: Vec<_> = out.iter().map(|o| o.error.as_deref()).collect();
        assert_eq!(errors, vec![None, Some("cancelled"), Some("cancelled")]);
        assert!(out[0].ok);
    }

    #[tokio::test]
    async fn a_failed_tool_does_not_stop_the_next() {
        let out = install_in_order(&[Tool::Deno, Tool::Ffmpeg], |tool| {
            std::future::ready(match tool {
                Tool::Deno => Err(InstallError::ChecksumMismatch),
                _ => Ok(()),
            })
        })
        .await;
        assert_eq!(out[0].error.as_deref(), Some("checksumMismatch"));
        assert!(out[1].ok);
    }

    fn record(checked_at: Option<u64>, latest: Option<&str>) -> UpdateCheckRecord {
        UpdateCheckRecord { checked_at, latest: latest.map(String::from) }
    }

    #[test]
    fn a_due_check_that_finds_a_newer_tag_shows_and_stores_it() {
        let (next, shown) =
            resolve_ytdlp_update(&record(None, None), "2026.11.01", 100, Some(Ok("2026.12.06".into())));
        assert_eq!(shown.as_deref(), Some("2026.12.06"));
        assert_eq!(next, record(Some(100), Some("2026.12.06")));
    }

    #[test]
    fn a_due_check_that_finds_nothing_newer_clears_the_stored_tag() {
        let (next, shown) = resolve_ytdlp_update(
            &record(Some(5), Some("2026.11.01")),
            "2026.12.06",
            100,
            Some(Ok("2026.12.06".into())),
        );
        assert_eq!(shown, None);
        assert_eq!(next, record(Some(100), None));
    }

    #[test]
    fn a_stored_newer_tag_is_still_shown_when_no_check_is_due() {
        let stored = record(Some(5), Some("2026.12.06"));
        let (next, shown) = resolve_ytdlp_update(&stored, "2026.11.01", 100, None);
        assert_eq!(shown.as_deref(), Some("2026.12.06"));
        assert_eq!(next, stored);
    }

    #[test]
    fn a_stored_tag_is_dropped_once_the_installed_copy_caught_up() {
        let (next, shown) = resolve_ytdlp_update(&record(Some(5), Some("2026.12.06")), "2026.12.06", 100, None);
        assert_eq!(shown, None);
        assert_eq!(next, record(Some(5), None));
        let (_, shown) = resolve_ytdlp_update(&record(Some(5), Some("2026.12.06")), "2027.01.02", 100, None);
        assert_eq!(shown, None);
    }

    #[test]
    fn an_unreadable_installed_version_hides_but_keeps_the_stored_tag() {
        let stored = record(Some(5), Some("2026.12.06"));
        let (next, shown) = resolve_ytdlp_update(&stored, "", 100, None);
        assert_eq!(shown, None);
        assert_eq!(next, stored);
    }

    #[test]
    fn a_failed_check_keeps_the_timestamp_and_the_stored_tag() {
        let stored = record(Some(5), Some("2026.12.06"));
        let (next, shown) = resolve_ytdlp_update(&stored, "2026.11.01", 100, Some(Err("offline".into())));
        assert_eq!(shown.as_deref(), Some("2026.12.06"));
        assert_eq!(next, stored);
        let (next, shown) = resolve_ytdlp_update(&record(None, None), "2026.11.01", 100, Some(Err("offline".into())));
        assert_eq!(shown, None);
        assert_eq!(next, record(None, None));
    }

    #[test]
    fn scan_result_is_camel_case() {
        let v = serde_json::to_value(DepsScanResult { tools: vec![], ytdlp_update: Some("2026.12.06".into()) }).unwrap();
        assert_eq!(v, json!({ "tools": [], "ytdlpUpdate": "2026.12.06" }));
    }
}
