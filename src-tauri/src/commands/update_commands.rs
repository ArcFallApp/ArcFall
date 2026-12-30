// ArcFall's own update: the startup / manual check, the install and its cancel.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};

use crate::deps::net::{FetchError, Fetcher, GithubFetcher, Release};
use crate::download::manager::DownloadManagerHandle;
use crate::services::app_update::{
    check_due, install_flow, pick_update, update_dir, UpdateAssets, UpdateProgress, APP_REPO,
};
use crate::services::shutdown::graceful_exit;
use crate::settings::store::read_settings;
use crate::services::store_service::{StoreService, APP_UPDATE_CHECKED_AT_KEY};

use super::ensure_object;

/// Tauri event carrying an `UpdateProgress` while `app_update_install` runs.
pub const PROGRESS_EVENT: &str = "app-update:progress";

/// The release the last check found, and the install in flight.
#[derive(Default)]
pub struct AppUpdateState {
    pending: Mutex<Option<UpdateAssets>>,
    cancel: Arc<AtomicBool>,
    busy: AtomicBool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateView {
    pub version: String,
    pub current: String,
    pub size: u64,
    /// The release's `ArcFall-<v>.json` notes; `None` when missing or not JSON.
    pub notes: Option<Value>,
}

/// Where the update looks: GitHub, or in a debug build a local test feed (`ARCFALL_UPDATE_FEED`).
enum UpdateFetcher {
    Github(GithubFetcher),
    #[cfg(debug_assertions)]
    Feed(dev_feed::FeedFetcher),
}

fn update_fetcher() -> Result<UpdateFetcher, String> {
    #[cfg(debug_assertions)]
    if let Some(feed) = dev_feed::FeedFetcher::from_env() {
        return Ok(UpdateFetcher::Feed(feed));
    }
    GithubFetcher::new().map(UpdateFetcher::Github).map_err(|_| "network".to_string())
}

impl Fetcher for UpdateFetcher {
    async fn latest_release(&self, repo: &str) -> Result<Release, FetchError> {
        match self {
            UpdateFetcher::Github(f) => f.latest_release(repo).await,
            #[cfg(debug_assertions)]
            UpdateFetcher::Feed(f) => f.latest_release().await,
        }
    }

    async fn get_small(&self, url: &str) -> Result<Vec<u8>, FetchError> {
        match self {
            UpdateFetcher::Github(f) => f.get_small(url).await,
            #[cfg(debug_assertions)]
            UpdateFetcher::Feed(f) => f.get_small(url).await,
        }
    }

    async fn download(
        &self,
        url: &str,
        dest: &Path,
        progress: &(dyn Fn(u64, Option<u64>) + Sync),
        cancel: &AtomicBool,
    ) -> Result<(), FetchError> {
        match self {
            UpdateFetcher::Github(f) => f.download(url, dest, progress, cancel).await,
            #[cfg(debug_assertions)]
            UpdateFetcher::Feed(f) => f.download(url, dest, progress, cancel).await,
        }
    }
}

/// Debug builds only: a local release feed for trying the update without a published release.
/// `ARCFALL_UPDATE_FEED=http://127.0.0.1:8765` serves `/releases/latest` in GitHub's release JSON
/// shape; its asset URLs are fetched as given, without the GitHub allowlist.
#[cfg(debug_assertions)]
mod dev_feed {
    use std::io::Write;
    use std::path::Path;
    use std::sync::atomic::{AtomicBool, Ordering};

    use serde::Deserialize;

    use crate::deps::net::{FetchError, Release, ReleaseAsset};

    pub struct FeedFetcher {
        base: String,
        client: reqwest::Client,
    }

    #[derive(Deserialize)]
    struct RawRelease {
        tag_name: String,
        assets: Vec<RawAsset>,
    }

    #[derive(Deserialize)]
    struct RawAsset {
        name: String,
        size: u64,
        browser_download_url: String,
    }

    fn net(e: impl std::fmt::Display) -> FetchError {
        FetchError::Network(e.to_string())
    }

    impl FeedFetcher {
        pub fn from_env() -> Option<Self> {
            let base = std::env::var("ARCFALL_UPDATE_FEED").ok().filter(|s| !s.is_empty())?;
            log::warn!("app update: using the test feed {base}");
            Some(Self { base: base.trim_end_matches('/').to_string(), client: reqwest::Client::new() })
        }

        async fn get(&self, url: &str) -> Result<reqwest::Response, FetchError> {
            self.client.get(url).send().await.and_then(|r| r.error_for_status()).map_err(net)
        }

        pub async fn latest_release(&self) -> Result<Release, FetchError> {
            let body = self.get_small(&format!("{}/releases/latest", self.base)).await?;
            let raw: RawRelease = serde_json::from_slice(&body).map_err(net)?;
            let assets = raw
                .assets
                .into_iter()
                .map(|a| ReleaseAsset { name: a.name, size: a.size, url: a.browser_download_url })
                .collect();
            Ok(Release { tag: raw.tag_name, assets })
        }

        pub async fn get_small(&self, url: &str) -> Result<Vec<u8>, FetchError> {
            Ok(self.get(url).await?.bytes().await.map_err(net)?.to_vec())
        }

        pub async fn download(
            &self,
            url: &str,
            dest: &Path,
            progress: &(dyn Fn(u64, Option<u64>) + Sync),
            cancel: &AtomicBool,
        ) -> Result<(), FetchError> {
            let mut resp = self.get(url).await?;
            let total = resp.content_length();
            let mut file = std::fs::File::create(dest).map_err(|e| FetchError::Io(e.to_string()))?;
            let mut received = 0u64;
            while let Some(chunk) = resp.chunk().await.map_err(net)? {
                if cancel.load(Ordering::SeqCst) {
                    drop(file);
                    let _ = std::fs::remove_file(dest);
                    return Err(FetchError::Cancelled);
                }
                file.write_all(&chunk).map_err(|e| FetchError::Io(e.to_string()))?;
                received += chunk.len() as u64;
                progress(received, total);
            }
            Ok(())
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// A manual check always looks; the startup one only when the setting is on and a day has passed.
fn should_check(force: bool, enabled: bool, due: bool) -> bool {
    force || (enabled && due)
}

/// The `appUpdateCheckedAt` to keep and what the lookup found. Only a successful lookup moves the
/// timestamp, so an offline start tries again next time.
fn lookup_outcome(
    previous: Option<u64>,
    now: u64,
    lookup: Result<Release, FetchError>,
    current: &semver::Version,
) -> (Option<u64>, Result<Option<UpdateAssets>, String>) {
    match lookup {
        Ok(release) => (Some(now), Ok(pick_update(&release, current))),
        Err(_) => (previous, Err("network".to_string())),
    }
}

#[tauri::command]
pub async fn app_update_check(
    force: Option<bool>,
    app: AppHandle,
    state: State<'_, AppUpdateState>,
    store: State<'_, Arc<StoreService>>,
) -> Result<Option<AppUpdateView>, String> {
    let previous = store.read().get(APP_UPDATE_CHECKED_AT_KEY).and_then(Value::as_u64);
    let now = now_ms();
    let enabled = read_settings(&store).app.check_app_updates;
    if !should_check(force.unwrap_or(false), enabled, check_due(previous, now)) {
        return Ok(None);
    }
    let current = semver::Version::parse(&app.package_info().version.to_string()).map_err(|e| e.to_string())?;
    let fetcher = update_fetcher()?;
    let lookup = fetcher.latest_release(APP_REPO).await;
    if let Err(err) = &lookup {
        log::warn!("app update check failed: {err}");
    }
    let (next, found) = lookup_outcome(previous, now, lookup, &current);
    if next != previous {
        let _write = store.write_lock();
        let mut data = ensure_object(store.read());
        data[APP_UPDATE_CHECKED_AT_KEY] = json!(next);
        if let Err(err) = store.write(&data) {
            log::warn!("could not save the app update check: {err}");
        }
    }
    let Some(assets) = found? else {
        *state.pending.lock().unwrap_or_else(|e| e.into_inner()) = None;
        return Ok(None);
    };
    let notes = match &assets.notes_url {
        Some(url) => fetcher.get_small(url).await.ok().and_then(|body| serde_json::from_slice(&body).ok()),
        None => None,
    };
    let view = AppUpdateView {
        version: assets.version.to_string(),
        current: current.to_string(),
        size: assets.setup.size,
        notes,
    };
    *state.pending.lock().unwrap_or_else(|e| e.into_inner()) = Some(assets);
    Ok(Some(view))
}

/// Starts the setup's passive update; it closes this app, installs and opens the new version.
fn spawn_setup(file: &Path) -> std::io::Result<()> {
    std::process::Command::new(file).args(["/P", "/UPDATE", "/R", "/ARGS"]).spawn().map(|_| ())
}

#[tauri::command]
pub async fn app_update_install(
    app: AppHandle,
    state: State<'_, AppUpdateState>,
    downloads: State<'_, DownloadManagerHandle>,
) -> Result<(), String> {
    if state.busy.swap(true, Ordering::SeqCst) {
        return Err("busy".into());
    }
    let result = run_install(&app, &state, &downloads).await;
    state.busy.store(false, Ordering::SeqCst);
    result
}

async fn run_install(app: &AppHandle, state: &AppUpdateState, downloads: &DownloadManagerHandle) -> Result<(), String> {
    let assets = state.pending.lock().unwrap_or_else(|e| e.into_inner()).clone().ok_or("noUpdate")?;
    state.cancel.store(false, Ordering::SeqCst);
    let fetcher = update_fetcher()?;
    let dir = update_dir();
    let emit = |p: UpdateProgress| {
        let _ = app.emit(PROGRESS_EVENT, &p);
    };
    install_flow(
        &fetcher,
        &assets,
        &dir,
        move |hold| async move {
            if let Err(err) = downloads.set_update_hold(hold).await {
                log::warn!("app update: could not set the download hold: {err:?}");
            }
        },
        move || async move { downloads.running_count().await.unwrap_or(0) },
        spawn_setup,
        &emit,
        &state.cancel,
        Duration::from_secs(1),
    )
    .await
    .map_err(|err| {
        log::warn!("app update install failed: {}", err.code());
        err.code().to_string()
    })?;
    log::info!("app update {} handed to the installer; quitting", assets.version);
    graceful_exit(app);
    Ok(())
}

/// Stops the download or the wait; `false` when no install runs.
#[tauri::command]
pub fn app_update_cancel(state: State<'_, AppUpdateState>) -> bool {
    state.cancel.store(true, Ordering::SeqCst);
    state.busy.load(Ordering::SeqCst)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deps::net::ReleaseAsset;

    fn v(s: &str) -> semver::Version {
        semver::Version::parse(s).unwrap()
    }

    fn release_101() -> Release {
        let asset = |name: &str| ReleaseAsset {
            name: name.to_string(),
            size: 1,
            url: format!("https://github.com/ArcFallApp/ArcFall/releases/download/v1.0.1/{name}"),
        };
        Release {
            tag: "v1.0.1".into(),
            assets: vec![asset("ArcFall-Setup-1.0.1.exe"), asset("ArcFall-Setup-1.0.1.exe.sha256")],
        }
    }

    #[test]
    fn manual_check_always_looks_startup_needs_setting_and_due() {
        assert!(should_check(true, false, false));
        assert!(should_check(false, true, true));
        assert!(!should_check(false, false, true));
        assert!(!should_check(false, true, false));
    }

    #[test]
    fn failed_lookup_keeps_timestamp() {
        let (next, found) = lookup_outcome(Some(7), 100, Err(FetchError::Network("offline".into())), &v("1.0.0"));
        assert_eq!(next, Some(7));
        assert_eq!(found, Err("network".to_string()));
    }

    #[test]
    fn successful_lookup_moves_timestamp_even_without_update() {
        let (next, found) = lookup_outcome(None, 100, Ok(release_101()), &v("1.0.1"));
        assert_eq!(next, Some(100));
        assert_eq!(found, Ok(None));
        let (_, found) = lookup_outcome(None, 100, Ok(release_101()), &v("1.0.0"));
        assert_eq!(found.unwrap().unwrap().version, v("1.0.1"));
    }
}
