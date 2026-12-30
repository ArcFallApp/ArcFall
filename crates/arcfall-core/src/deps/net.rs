//! Network access for the dependency bootstrap: HTTPS-only host allowlist (applied to every request
//! and every redirect hop), GitHub release lookup and a cancellable streaming download.

use reqwest::Url;
use serde::Deserialize;
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

pub const ALLOWED_HOSTS: [&str; 4] = [
    "github.com",
    "api.github.com",
    "release-assets.githubusercontent.com",
    "objects.githubusercontent.com",
];

const SMALL_BODY_LIMIT: u64 = 1024 * 1024;
const MAX_REDIRECTS: usize = 10;
const READ_TIMEOUT: Duration = Duration::from_secs(30);
const CANCEL_POLL: Duration = Duration::from_millis(250);
const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);

/// `https` on the default port and a host that is exactly one of [`ALLOWED_HOSTS`].
pub fn is_allowed_url(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.host_str().is_some_and(|h| ALLOWED_HOSTS.contains(&h))
}

/// `https://github.com/<repo>/releases/download/...` only.
pub fn is_release_asset_url(url: &Url, repo: &str) -> bool {
    is_allowed_url(url)
        && url.host_str() == Some("github.com")
        && url.path().starts_with(&format!("/{repo}/releases/download/"))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseAsset {
    pub name: String,
    pub size: u64,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Release {
    pub tag: String,
    pub assets: Vec<ReleaseAsset>,
}

#[derive(Deserialize)]
struct RawRelease {
    tag_name: String,
    #[serde(default)]
    assets: Vec<RawAsset>,
}

#[derive(Deserialize)]
struct RawAsset {
    name: String,
    size: u64,
    browser_download_url: String,
}

/// Reads a GitHub "release" JSON; assets whose download URL is not a release asset of `repo` are dropped.
pub fn parse_release(json: &str, repo: &str) -> Result<Release, String> {
    let raw: RawRelease = serde_json::from_str(json).map_err(|e| format!("invalid release JSON: {e}"))?;
    let assets = raw
        .assets
        .into_iter()
        .filter(|a| Url::parse(&a.browser_download_url).is_ok_and(|u| is_release_asset_url(&u, repo)))
        .map(|a| ReleaseAsset { name: a.name, size: a.size, url: a.browser_download_url })
        .collect();
    Ok(Release { tag: raw.tag_name, assets })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FetchError {
    Network(String),
    Refused(String),
    Cancelled,
    Io(String),
}

impl std::fmt::Display for FetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FetchError::Network(m) => write!(f, "network error: {m}"),
            FetchError::Refused(m) => write!(f, "refused: {m}"),
            FetchError::Cancelled => write!(f, "cancelled"),
            FetchError::Io(m) => write!(f, "io error: {m}"),
        }
    }
}

#[allow(async_fn_in_trait)] // used generically, never as `dyn`
pub trait Fetcher {
    async fn latest_release(&self, repo: &str) -> Result<Release, FetchError>;
    /// Whole body in memory, capped at 1 MiB.
    async fn get_small(&self, url: &str) -> Result<Vec<u8>, FetchError>;
    async fn download(
        &self,
        url: &str,
        dest: &Path,
        progress: &(dyn Fn(u64, Option<u64>) + Sync),
        cancel: &AtomicBool,
    ) -> Result<(), FetchError>;
}

pub struct GithubFetcher {
    client: reqwest::Client,
}

impl GithubFetcher {
    pub fn new() -> Result<Self, String> {
        let policy = reqwest::redirect::Policy::custom(|attempt| {
            if !is_allowed_url(attempt.url()) {
                let target = attempt.url().to_string();
                attempt.error(format!("redirect to a non-allowlisted URL: {target}"))
            } else if attempt.previous().len() > MAX_REDIRECTS {
                attempt.error("too many redirects")
            } else {
                attempt.follow()
            }
        });
        let client = reqwest::Client::builder()
            .user_agent("ArcFall")
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(READ_TIMEOUT)
            .redirect(policy)
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self { client })
    }

    async fn send(&self, url: &str) -> Result<reqwest::Response, FetchError> {
        let parsed = Url::parse(url).map_err(|e| FetchError::Refused(format!("bad URL: {e}")))?;
        if !is_allowed_url(&parsed) {
            return Err(FetchError::Refused(format!("URL not allowed: {url}")));
        }
        self.client
            .get(parsed)
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|e| FetchError::Network(e.to_string()))
    }
}

impl Fetcher for GithubFetcher {
    async fn latest_release(&self, repo: &str) -> Result<Release, FetchError> {
        let body = self
            .get_small(&format!("https://api.github.com/repos/{repo}/releases/latest"))
            .await?;
        let text = String::from_utf8(body).map_err(|e| FetchError::Network(e.to_string()))?;
        parse_release(&text, repo).map_err(FetchError::Network)
    }

    async fn get_small(&self, url: &str) -> Result<Vec<u8>, FetchError> {
        let mut resp = self.send(url).await?;
        if resp.content_length().is_some_and(|l| l > SMALL_BODY_LIMIT) {
            return Err(FetchError::Refused("response too large".into()));
        }
        let mut out = Vec::new();
        while let Some(chunk) = resp.chunk().await.map_err(|e| FetchError::Network(e.to_string()))? {
            if out.len() as u64 + chunk.len() as u64 > SMALL_BODY_LIMIT {
                return Err(FetchError::Refused("response too large".into()));
            }
            out.extend_from_slice(&chunk);
        }
        Ok(out)
    }

    async fn download(
        &self,
        url: &str,
        dest: &Path,
        progress: &(dyn Fn(u64, Option<u64>) + Sync),
        cancel: &AtomicBool,
    ) -> Result<(), FetchError> {
        let mut resp = or_cancelled(self.send(url), cancel).await??;
        let total = resp.content_length();
        let mut file = std::fs::File::create(dest).map_err(|e| FetchError::Io(e.to_string()))?;
        let result = stream_to_file(&mut resp, &mut file, total, progress, cancel).await;
        drop(file);
        if result.is_err() {
            let _ = std::fs::remove_file(dest);
        }
        result
    }
}

/// Awaits `fut`, re-checking `cancel` every [`CANCEL_POLL`] so a stalled connection stays cancellable.
async fn or_cancelled<F: std::future::Future>(fut: F, cancel: &AtomicBool) -> Result<F::Output, FetchError> {
    tokio::pin!(fut);
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(FetchError::Cancelled);
        }
        if let Ok(out) = tokio::time::timeout(CANCEL_POLL, &mut fut).await {
            return Ok(out);
        }
    }
}

async fn stream_to_file(
    resp: &mut reqwest::Response,
    file: &mut std::fs::File,
    total: Option<u64>,
    progress: &(dyn Fn(u64, Option<u64>) + Sync),
    cancel: &AtomicBool,
) -> Result<(), FetchError> {
    let mut received = 0u64;
    let mut last_report = Instant::now();
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(FetchError::Cancelled);
        }
        let next = or_cancelled(resp.chunk(), cancel).await?;
        let Some(chunk) = next.map_err(|e| FetchError::Network(e.to_string()))? else {
            break;
        };
        file.write_all(&chunk).map_err(|e| FetchError::Io(e.to_string()))?;
        received += chunk.len() as u64;
        if last_report.elapsed() >= PROGRESS_INTERVAL {
            progress(received, total);
            last_report = Instant::now();
        }
    }
    file.flush().map_err(|e| FetchError::Io(e.to_string()))?;
    // On disk before install.rs renames a raw download (yt-dlp) straight into bin.
    file.sync_all().map_err(|e| FetchError::Io(e.to_string()))?;
    progress(received, total);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn redirects_outside_the_allowlist_are_refused() {
        assert!(is_allowed_url(&u("https://release-assets.githubusercontent.com/x")));
        for bad in [
            "http://github.com/x",
            "https://github.com.evil.com/x",
            "https://evilgithub.com/x",
            "https://example.com/x",
        ] {
            assert!(!is_allowed_url(&u(bad)), "{bad}");
        }
    }

    #[test]
    fn release_asset_urls_must_belong_to_the_repo() {
        let repo = "yt-dlp/yt-dlp";
        assert!(is_release_asset_url(&u("https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.06/yt-dlp.exe"), repo));
        assert!(!is_release_asset_url(&u("https://github.com/other/repo/releases/download/1/yt-dlp.exe"), repo));
        assert!(!is_release_asset_url(&u("https://github.com/yt-dlp/yt-dlp/archive/refs/tags/1.zip"), repo));
        assert!(!is_release_asset_url(&u("https://example.com/yt-dlp/yt-dlp/releases/download/1/a"), repo));
    }

    #[test]
    fn parses_the_release_fixture() {
        let json = include_str!("../../tests/fixtures/deps/release-ytdlp.json");
        let r = parse_release(json, "yt-dlp/yt-dlp").unwrap();
        assert_eq!(r.tag, "2026.12.06");
        assert_eq!(r.assets.iter().find(|a| a.name == "yt-dlp.exe").unwrap().size, 23634477);

        let mut v: serde_json::Value = serde_json::from_str(json).unwrap();
        v["assets"].as_array_mut().unwrap().push(serde_json::json!({
            "name": "evil.exe", "size": 1, "browser_download_url": "https://example.com/evil.exe"
        }));
        let r = parse_release(&v.to_string(), "yt-dlp/yt-dlp").unwrap();
        assert!(r.assets.iter().all(|a| a.name != "evil.exe"));
    }

    #[tokio::test]
    async fn a_pending_future_is_abandoned_once_cancel_is_set() {
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        let c = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(400)).await;
            c.store(true, Ordering::Relaxed);
        });
        let r = or_cancelled(std::future::pending::<()>(), &cancel).await;
        assert_eq!(r, Err(FetchError::Cancelled));
        let done = or_cancelled(async { 7 }, &AtomicBool::new(false)).await;
        assert_eq!(done, Ok(7));
    }

    #[tokio::test]
    #[ignore]
    async fn live_latest_ytdlp_release() {
        let f = GithubFetcher::new().unwrap();
        let r = f.latest_release("yt-dlp/yt-dlp").await.unwrap();
        assert!(crate::deps::version::parse_ytdlp_date(&r.tag).is_some(), "{}", r.tag);
        println!("live tag: {}", r.tag);
    }
}
