//! ArcFall's own update: which GitHub release counts as a newer version, and when to look.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use arcfall_core::deps::net::{FetchError, Fetcher, Release, ReleaseAsset};
use arcfall_core::deps::verify::{find_checksum, sha256_file, ChecksumFormat};
use serde::Serialize;

pub const APP_REPO: &str = "ArcFallApp/ArcFall";
/// The startup check runs at most once a day.
pub const CHECK_INTERVAL_MS: u64 = 86_400_000;

/// Whether the startup check should run: never checked, or the last success is a day old.
pub fn check_due(last_ms: Option<u64>, now_ms: u64) -> bool {
    last_ms.map_or(true, |last| now_ms.saturating_sub(last) >= CHECK_INTERVAL_MS)
}

/// Where the setup is downloaded to: `%TEMP%\arcfall-update`.
pub fn update_dir() -> PathBuf {
    std::env::temp_dir().join("arcfall-update")
}

/// Deletes the setup an earlier update left behind; by the next start it has done its job.
pub fn remove_leftovers() {
    remove_leftovers_in(&update_dir());
}

fn remove_leftovers_in(dir: &Path) {
    if dir.exists() {
        if let Err(err) = std::fs::remove_dir_all(dir) {
            log::warn!("app update: could not remove the old setup folder: {err}");
        }
    }
}

/// The files of a release that is newer than the running app.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UpdateAssets {
    pub version: semver::Version,
    pub setup: ReleaseAsset,
    pub sha256_url: String,
    pub notes_url: Option<String>,
}

/// The update `release` offers over `current`, if any.
/// The tag is `v<version>` or `<version>`, a stable release above `current`; the setup and its
/// `.sha256` must be there under their exact names, the notes file is optional.
pub fn pick_update(release: &Release, current: &semver::Version) -> Option<UpdateAssets> {
    let raw = release.tag.strip_prefix('v').unwrap_or(&release.tag);
    let version = semver::Version::parse(raw).ok()?;
    if !version.pre.is_empty() || version <= *current {
        return None;
    }
    let find = |name: String| release.assets.iter().find(|a| a.name == name);
    let setup = find(format!("ArcFall-Setup-{version}.exe"))?.clone();
    let sha256_url = find(format!("ArcFall-Setup-{version}.exe.sha256"))?.url.clone();
    let notes_url = find(format!("ArcFall-{version}.json")).map(|a| a.url.clone());
    Some(UpdateAssets { version, setup, sha256_url, notes_url })
}

/// Where an update install is, sent to the window as `app-update:progress`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "stage", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum UpdateProgress {
    Downloading { received: u64, total: u64 },
    Verifying,
    Waiting { running: usize },
    Restarting,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UpdateError {
    Network,
    BadChecksum,
    Cancelled,
    Io,
    Spawn,
}

impl UpdateError {
    pub fn code(&self) -> &'static str {
        match self {
            UpdateError::Network => "network",
            UpdateError::BadChecksum => "badChecksum",
            UpdateError::Cancelled => "cancelled",
            UpdateError::Io => "io",
            UpdateError::Spawn => "spawn",
        }
    }
}

impl From<FetchError> for UpdateError {
    fn from(err: FetchError) -> Self {
        match err {
            FetchError::Cancelled => UpdateError::Cancelled,
            FetchError::Io(_) => UpdateError::Io,
            FetchError::Network(_) | FetchError::Refused(_) => UpdateError::Network,
        }
    }
}

/// Downloads the setup into `dir` and checks it against the release's `.sha256`; gives back the
/// file and the checksum it matched. On any failure the file is gone again.
pub async fn fetch_and_verify<F: Fetcher>(
    f: &F,
    a: &UpdateAssets,
    dir: &Path,
    progress: &(dyn Fn(UpdateProgress) + Sync),
    cancel: &AtomicBool,
) -> Result<(PathBuf, String), UpdateError> {
    std::fs::create_dir_all(dir).map_err(|_| UpdateError::Io)?;
    let dest = dir.join(&a.setup.name);
    let result = download_and_check(f, a, &dest, progress, cancel).await;
    if result.is_err() {
        let _ = std::fs::remove_file(&dest);
    }
    result.map(|sha| (dest, sha))
}

async fn download_and_check<F: Fetcher>(
    f: &F,
    a: &UpdateAssets,
    dest: &Path,
    progress: &(dyn Fn(UpdateProgress) + Sync),
    cancel: &AtomicBool,
) -> Result<String, UpdateError> {
    let size = a.setup.size;
    let on_bytes = |received: u64, total: Option<u64>| {
        progress(UpdateProgress::Downloading { received, total: total.unwrap_or(size) });
    };
    f.download(&a.setup.url, dest, &on_bytes, cancel).await?;
    if cancel.load(Ordering::SeqCst) {
        return Err(UpdateError::Cancelled);
    }
    progress(UpdateProgress::Verifying);
    let sums = f.get_small(&a.sha256_url).await?;
    let expected = find_checksum(&String::from_utf8_lossy(&sums), ChecksumFormat::Sums, &a.setup.name)
        .ok_or(UpdateError::BadChecksum)?;
    let actual = sha256_file(dest).map_err(|_| UpdateError::Io)?;
    if actual == expected {
        Ok(expected)
    } else {
        Err(UpdateError::BadChecksum)
    }
}

/// Returns once no download runs; reports `Waiting` each time the number changes.
pub async fn wait_for_downloads<C, Fut>(
    running: C,
    progress: &(dyn Fn(UpdateProgress) + Sync),
    cancel: &AtomicBool,
    poll: Duration,
) -> Result<(), UpdateError>
where
    C: Fn() -> Fut,
    Fut: Future<Output = usize>,
{
    let mut last = None;
    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(UpdateError::Cancelled);
        }
        let n = running().await;
        if n == 0 {
            return Ok(());
        }
        if last != Some(n) {
            progress(UpdateProgress::Waiting { running: n });
            last = Some(n);
        }
        tokio::time::sleep(poll).await;
    }
}

/// Download and verify, hold the download queue, wait for the running jobs, then hand the file
/// to `spawn`, checking it once more right before. Anything failing after the hold releases it
/// and removes the file.
#[allow(clippy::too_many_arguments)]
pub async fn install_flow<F, H, HFut, R, RFut, S>(
    fetcher: &F,
    assets: &UpdateAssets,
    dir: &Path,
    hold: H,
    running: R,
    spawn: S,
    progress: &(dyn Fn(UpdateProgress) + Sync),
    cancel: &AtomicBool,
    poll: Duration,
) -> Result<(), UpdateError>
where
    F: Fetcher,
    H: Fn(bool) -> HFut,
    HFut: Future<Output = ()>,
    R: Fn() -> RFut,
    RFut: Future<Output = usize>,
    S: FnOnce(&Path) -> std::io::Result<()>,
{
    let (file, sha) = fetch_and_verify(fetcher, assets, dir, progress, cancel).await?;
    hold(true).await;
    let handed_over = match wait_for_downloads(running, progress, cancel, poll).await {
        Ok(()) => {
            match sha256_file(&file) {
                Ok(now) if now == sha => {
                    progress(UpdateProgress::Restarting);
                    spawn(&file).map_err(|_| UpdateError::Spawn)
                }
                Ok(_) => Err(UpdateError::BadChecksum),
                Err(_) => Err(UpdateError::Io),
            }
        }
        Err(err) => Err(err),
    };
    if handed_over.is_err() {
        hold(false).await;
        let _ = std::fs::remove_file(&file);
    }
    handed_over
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rel(tag: &str, names: &[&str]) -> Release {
        Release {
            tag: tag.to_string(),
            assets: names
                .iter()
                .map(|n| ReleaseAsset {
                    name: (*n).to_string(),
                    size: 22_440_000,
                    url: format!("https://github.com/ArcFallApp/ArcFall/releases/download/{tag}/{n}"),
                })
                .collect(),
        }
    }

    fn v(s: &str) -> semver::Version {
        semver::Version::parse(s).unwrap()
    }

    const ALL_101: [&str; 3] =
        ["ArcFall-Setup-1.0.1.exe", "ArcFall-Setup-1.0.1.exe.sha256", "ArcFall-1.0.1.json"];

    #[test]
    fn newer_release_with_setup_and_checksum_is_offered() {
        let up = pick_update(&rel("v1.0.1", &ALL_101), &v("1.0.0")).unwrap();
        assert_eq!(up.version, v("1.0.1"));
        assert_eq!(up.setup.name, "ArcFall-Setup-1.0.1.exe");
        assert!(up.sha256_url.ends_with("/ArcFall-Setup-1.0.1.exe.sha256"));
        assert!(up.notes_url.is_some());
    }

    #[test]
    fn tag_without_v_is_accepted() {
        assert!(pick_update(&rel("1.0.1", &ALL_101), &v("1.0.0")).is_some());
    }

    #[test]
    fn same_or_older_version_is_not_offered() {
        let older = ["ArcFall-Setup-0.9.0.exe", "ArcFall-Setup-0.9.0.exe.sha256"];
        let same = ["ArcFall-Setup-1.0.0.exe", "ArcFall-Setup-1.0.0.exe.sha256"];
        assert_eq!(pick_update(&rel("v1.0.0", &same), &v("1.0.0")), None);
        assert_eq!(pick_update(&rel("v0.9.0", &older), &v("1.0.0")), None);
    }

    #[test]
    fn prerelease_or_bad_tag_is_not_offered() {
        let beta = ["ArcFall-Setup-1.1.0-beta.1.exe", "ArcFall-Setup-1.1.0-beta.1.exe.sha256"];
        assert_eq!(pick_update(&rel("v1.1.0-beta.1", &beta), &v("1.0.0")), None);
        assert_eq!(pick_update(&rel("nightly", &ALL_101), &v("1.0.0")), None);
        assert_eq!(pick_update(&rel("", &ALL_101), &v("1.0.0")), None);
    }

    #[test]
    fn missing_checksum_means_no_offer() {
        let no_sum = ["ArcFall-Setup-1.0.1.exe", "ArcFall-1.0.1.json"];
        let no_exe = ["ArcFall-Setup-1.0.1.exe.sha256", "ArcFall-1.0.1.json"];
        assert_eq!(pick_update(&rel("v1.0.1", &no_sum), &v("1.0.0")), None);
        assert_eq!(pick_update(&rel("v1.0.1", &no_exe), &v("1.0.0")), None);
    }

    #[test]
    fn missing_notes_still_offers() {
        let names = ["ArcFall-Setup-1.0.1.exe", "ArcFall-Setup-1.0.1.exe.sha256"];
        let up = pick_update(&rel("v1.0.1", &names), &v("1.0.0")).unwrap();
        assert_eq!(up.notes_url, None);
    }

    #[test]
    fn asset_names_must_match_the_tag_version() {
        let names = ["ArcFall-Setup-1.0.0.exe", "ArcFall-Setup-1.0.0.exe.sha256", "ArcFall-1.0.1.json"];
        assert_eq!(pick_update(&rel("v1.0.1", &names), &v("1.0.0")), None);
    }

    #[test]
    fn due_after_24h_or_never() {
        assert!(check_due(None, 5));
        assert!(!check_due(Some(0), 86_399_999));
        assert!(check_due(Some(0), 86_400_000));
        assert!(!check_due(Some(10), 5));
    }

    // ---- install pipeline --------------------------------------------------------------------

    use arcfall_core::deps::net::FetchError;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    struct FakeFetcher {
        body: Vec<u8>,
        sums: String,
        fail_download: bool,
    }

    impl Fetcher for FakeFetcher {
        async fn latest_release(&self, _repo: &str) -> Result<Release, FetchError> {
            Err(FetchError::Network("not used".into()))
        }
        async fn get_small(&self, _url: &str) -> Result<Vec<u8>, FetchError> {
            Ok(self.sums.clone().into_bytes())
        }
        async fn download(
            &self,
            _url: &str,
            dest: &Path,
            progress: &(dyn Fn(u64, Option<u64>) + Sync),
            _cancel: &AtomicBool,
        ) -> Result<(), FetchError> {
            if self.fail_download {
                return Err(FetchError::Network("offline".into()));
            }
            std::fs::write(dest, &self.body).map_err(|e| FetchError::Io(e.to_string()))?;
            progress(self.body.len() as u64, None);
            Ok(())
        }
    }

    fn sha_of(bytes: &[u8]) -> String {
        static N: AtomicUsize = AtomicUsize::new(0);
        let n = N.fetch_add(1, Ordering::SeqCst);
        let file = std::env::temp_dir().join(format!("arcfall-app-update-sha-{}-{n}", std::process::id()));
        std::fs::write(&file, bytes).unwrap();
        let sha = arcfall_core::deps::verify::sha256_file(&file).unwrap();
        let _ = std::fs::remove_file(&file);
        sha
    }

    fn tmp(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("arcfall-app-update-{label}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn assets() -> UpdateAssets {
        pick_update(&rel("v1.0.1", &ALL_101), &v("1.0.0")).unwrap()
    }

    fn good_fetcher() -> FakeFetcher {
        FakeFetcher {
            body: b"SETUP".to_vec(),
            sums: format!("{}  ArcFall-Setup-1.0.1.exe\n", sha_of(b"SETUP")),
            fail_download: false,
        }
    }

    fn recorder() -> Mutex<Vec<UpdateProgress>> {
        Mutex::new(Vec::new())
    }

    #[tokio::test]
    async fn good_file_passes_and_reports_stages() {
        let dir = tmp("good");
        let seen = recorder();
        let (path, sha) =
            fetch_and_verify(&good_fetcher(), &assets(), &dir, &|p| seen.lock().unwrap().push(p), &AtomicBool::new(false))
                .await
                .unwrap();
        assert_eq!(sha, sha_of(b"SETUP"));
        assert!(path.exists());
        assert_eq!(path.file_name().unwrap(), "ArcFall-Setup-1.0.1.exe");
        let seen = seen.into_inner().unwrap();
        assert_eq!(seen.first(), Some(&UpdateProgress::Downloading { received: 5, total: 22_440_000 }));
        assert_eq!(seen.last(), Some(&UpdateProgress::Verifying));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn bad_checksum_deletes_the_file() {
        let dir = tmp("bad");
        let mut f = good_fetcher();
        f.sums = format!("{}  ArcFall-Setup-1.0.1.exe\n", "0".repeat(64));
        let r = fetch_and_verify(&f, &assets(), &dir, &|_| {}, &AtomicBool::new(false)).await.map(|(p, _)| p);
        assert_eq!(r, Err(UpdateError::BadChecksum));
        assert!(!dir.join("ArcFall-Setup-1.0.1.exe").exists());
    }

    #[tokio::test]
    async fn checksum_for_another_name_is_bad() {
        let dir = tmp("other");
        let mut f = good_fetcher();
        f.sums = format!("{}  ArcFall-Setup-1.0.0.exe\n", sha_of(b"SETUP"));
        let r = fetch_and_verify(&f, &assets(), &dir, &|_| {}, &AtomicBool::new(false)).await.map(|(p, _)| p);
        assert_eq!(r, Err(UpdateError::BadChecksum));
        assert!(!dir.join("ArcFall-Setup-1.0.1.exe").exists());
    }

    #[tokio::test]
    async fn network_failure_leaves_nothing() {
        let dir = tmp("net");
        let mut f = good_fetcher();
        f.fail_download = true;
        let r = fetch_and_verify(&f, &assets(), &dir, &|_| {}, &AtomicBool::new(false)).await.map(|(p, _)| p);
        assert_eq!(r, Err(UpdateError::Network));
        assert!(!dir.join("ArcFall-Setup-1.0.1.exe").exists());
    }

    #[tokio::test]
    async fn waits_only_while_jobs_run() {
        let seq = [2usize, 2, 1, 0];
        let i = AtomicUsize::new(0);
        let seen = recorder();
        let r = wait_for_downloads(
            || {
                let n = seq[i.fetch_add(1, Ordering::SeqCst).min(3)];
                async move { n }
            },
            &|p| seen.lock().unwrap().push(p),
            &AtomicBool::new(false),
            Duration::from_millis(1),
        )
        .await;
        assert_eq!(r, Ok(()));
        assert_eq!(
            seen.into_inner().unwrap(),
            vec![UpdateProgress::Waiting { running: 2 }, UpdateProgress::Waiting { running: 1 }]
        );
    }

    #[tokio::test]
    async fn nothing_running_returns_at_once() {
        let seen = recorder();
        let r = wait_for_downloads(|| async { 0 }, &|p| seen.lock().unwrap().push(p), &AtomicBool::new(false), Duration::from_millis(1)).await;
        assert_eq!(r, Ok(()));
        assert!(seen.into_inner().unwrap().is_empty());
    }

    #[tokio::test]
    async fn cancel_while_waiting_returns_cancelled() {
        let cancel = AtomicBool::new(false);
        let polls = AtomicUsize::new(0);
        let r = wait_for_downloads(
            || {
                if polls.fetch_add(1, Ordering::SeqCst) >= 1 {
                    cancel.store(true, Ordering::SeqCst);
                }
                async { 1 }
            },
            &|_| {},
            &cancel,
            Duration::from_millis(1),
        )
        .await;
        assert_eq!(r, Err(UpdateError::Cancelled));
    }

    #[tokio::test]
    async fn cancel_while_waiting_releases_hold_and_deletes_file() {
        let dir = tmp("cancelwait");
        let cancel = AtomicBool::new(false);
        let holds = Mutex::new(Vec::new());
        let spawned = AtomicBool::new(false);
        let polls = AtomicUsize::new(0);
        let r = install_flow(
            &good_fetcher(),
            &assets(),
            &dir,
            |h| {
                holds.lock().unwrap().push(h);
                async {}
            },
            || {
                if polls.fetch_add(1, Ordering::SeqCst) >= 1 {
                    cancel.store(true, Ordering::SeqCst);
                }
                async { 1 }
            },
            |_p: &Path| {
                spawned.store(true, Ordering::SeqCst);
                Ok(())
            },
            &|_| {},
            &cancel,
            Duration::from_millis(1),
        )
        .await;
        assert_eq!(r, Err(UpdateError::Cancelled));
        assert_eq!(*holds.lock().unwrap(), vec![true, false]);
        assert!(!dir.join("ArcFall-Setup-1.0.1.exe").exists());
        assert!(!spawned.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn install_hands_the_verified_file_to_spawn() {
        let dir = tmp("spawn");
        let holds = Mutex::new(Vec::new());
        let spawned = Mutex::new(None);
        let seen = recorder();
        let r = install_flow(
            &good_fetcher(),
            &assets(),
            &dir,
            |h| {
                holds.lock().unwrap().push(h);
                async {}
            },
            || async { 0 },
            |p: &Path| {
                *spawned.lock().unwrap() = Some(p.to_path_buf());
                Ok(())
            },
            &|p| seen.lock().unwrap().push(p),
            &AtomicBool::new(false),
            Duration::from_millis(1),
        )
        .await;
        assert_eq!(r, Ok(()));
        assert_eq!(*holds.lock().unwrap(), vec![true]);
        assert_eq!(spawned.into_inner().unwrap(), Some(dir.join("ArcFall-Setup-1.0.1.exe")));
        assert_eq!(seen.into_inner().unwrap().last(), Some(&UpdateProgress::Restarting));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn failed_spawn_releases_hold_and_deletes_file() {
        let dir = tmp("spawnfail");
        let holds = Mutex::new(Vec::new());
        let r = install_flow(
            &good_fetcher(),
            &assets(),
            &dir,
            |h| {
                holds.lock().unwrap().push(h);
                async {}
            },
            || async { 0 },
            |_p: &Path| Err(std::io::Error::other("no")),
            &|_| {},
            &AtomicBool::new(false),
            Duration::from_millis(1),
        )
        .await;
        assert_eq!(r, Err(UpdateError::Spawn));
        assert_eq!(*holds.lock().unwrap(), vec![true, false]);
        assert!(!dir.join("ArcFall-Setup-1.0.1.exe").exists());
    }

    #[tokio::test]
    async fn file_changed_while_waiting_is_not_run() {
        let dir = tmp("tampered");
        let holds = Mutex::new(Vec::new());
        let spawned = AtomicBool::new(false);
        let file = dir.join("ArcFall-Setup-1.0.1.exe");
        let r = install_flow(
            &good_fetcher(),
            &assets(),
            &dir,
            |h| {
                holds.lock().unwrap().push(h);
                async {}
            },
            || {
                std::fs::write(&file, b"EVIL").unwrap();
                async { 0 }
            },
            |_p: &Path| {
                spawned.store(true, Ordering::SeqCst);
                Ok(())
            },
            &|_| {},
            &AtomicBool::new(false),
            Duration::from_millis(1),
        )
        .await;
        assert_eq!(r, Err(UpdateError::BadChecksum));
        assert!(!spawned.load(Ordering::SeqCst));
        assert_eq!(*holds.lock().unwrap(), vec![true, false]);
        assert!(!file.exists());
    }

    #[test]
    fn leftover_setup_folder_is_removed() {
        let dir = tmp("leftover");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("ArcFall-Setup-1.0.1.exe"), b"OLD").unwrap();
        remove_leftovers_in(&dir);
        assert!(!dir.exists());
        remove_leftovers_in(&dir); // already gone: no panic
    }

    #[test]
    fn update_dir_is_in_temp() {
        assert_eq!(update_dir(), std::env::temp_dir().join("arcfall-update"));
    }

    #[test]
    fn progress_serializes_camel_case_with_stage() {
        let v = serde_json::to_value(UpdateProgress::Downloading { received: 1, total: 2 }).unwrap();
        assert_eq!(v, serde_json::json!({ "stage": "downloading", "received": 1, "total": 2 }));
        let v = serde_json::to_value(UpdateProgress::Waiting { running: 3 }).unwrap();
        assert_eq!(v, serde_json::json!({ "stage": "waiting", "running": 3 }));
    }
}
