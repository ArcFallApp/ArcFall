//! The follow check wired to the app: the real channel lister (RSS / yt-dlp) and download
//! starter, the channel's folder, and the timer loop that runs a pass every minute it is due.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use tauri::{AppHandle, Manager};

use super::model::{Channel, FolderChoice, VideoState};
use super::service::{FollowService, Lister, Starter};
use super::source::{self, Entry, SourceError, Tab};
use crate::download::metadata_service::{fetch_metadata_with_timeout, sanitize_title, Metadata};
use crate::download::output_template::effective_output_template;
use crate::settings::model::ProfileSettings;

/// How long one video's look-up may take.
const PROBE_TIMEOUT_MS: u64 = 30_000;
/// How often the loop looks whether a channel is due.
const TICK: Duration = Duration::from_secs(60);

/// A Windows device name (`CON`, `com1.txt`, …) as a folder name opens the device instead.
fn is_device_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).trim_end().to_ascii_lowercase();
    if ["con", "prn", "aux", "nul"].contains(&stem.as_str()) {
        return true;
    }
    let digits = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "\u{b9}", "\u{b2}", "\u{b3}"];
    ["com", "lpt"].iter().any(|p| stem.strip_prefix(p).is_some_and(|rest| digits.contains(&rest)))
}

/// A channel name as one folder name: no path characters, no control characters, no trailing
/// dot or space (Windows drops them), never a device name.
fn channel_folder_name(name: &str) -> String {
    let clean: String = name.chars().filter(|c| !c.is_control()).collect();
    let mut safe = sanitize_title(&clean).trim_end_matches(['.', ' ']).to_string();
    if safe.is_empty() || safe == ".." {
        safe = "channel".to_string();
    }
    if is_device_name(&safe) {
        safe.insert(0, '_');
    }
    safe
}

/// Where a channel's videos go, from the profile's folder and the channel's choice.
pub fn channel_output_dir(profile_dir: &str, folder: &FolderChoice, channel_name: &str) -> String {
    match folder {
        FolderChoice::ChannelSubfolder => Path::new(profile_dir).join(channel_folder_name(channel_name)).to_string_lossy().to_string(),
        FolderChoice::DownloadFolder => profile_dir.to_string(),
        FolderChoice::Custom(dir) => dir.clone(),
    }
}

/// Whether the profile's file name already opens a folder (the add window then suggests the
/// download folder itself, not a second channel folder).
pub fn template_makes_folder(profile: &ProfileSettings) -> bool {
    let template = effective_output_template(profile);
    template.contains('/') || template.contains('\\')
}

/// Seconds since 1970.
pub fn now_secs() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// 3 s plus 0–2 s between two channels.
fn gap() -> Duration {
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.subsec_nanos()).unwrap_or(0);
    Duration::from_millis(3_000 + u64::from(nanos % 2_001))
}

/// A channel's profile and its login / network arguments; a profile that is gone reads as the
/// default one (its own error surfaces when a download starts).
fn net_for(app: &AppHandle, profile_id: &str) -> Vec<String> {
    crate::commands::download_commands::follow_profile(app, profile_id)
        .or_else(|_| crate::commands::download_commands::follow_profile(app, "default"))
        .map(|(_, net)| net)
        .unwrap_or_default()
}

/// The value after `--proxy` in a profile's network arguments.
fn proxy_in(net: &[String]) -> Option<&str> {
    let at = net.iter().position(|a| a == "--proxy")?;
    net.get(at + 1).map(String::as_str).filter(|p| !p.is_empty())
}

/// The RSS client for a proxy (none: direct). `None` when reqwest cannot use that proxy (SOCKS):
/// the channel is then listed by yt-dlp, which goes through it, never around it.
fn rss_client(proxy: Option<&str>) -> Option<reqwest::Client> {
    let mut builder = reqwest::Client::builder().user_agent("ArcFall").timeout(Duration::from_secs(20));
    if let Some(p) = proxy {
        if !p.starts_with("http://") && !p.starts_with("https://") {
            return None;
        }
        builder = builder.proxy(reqwest::Proxy::all(p).ok()?);
    }
    builder.build().ok()
}

pub struct AppLister {
    app: AppHandle,
    /// The last proxy asked for and its client, so a pass does not build one per channel.
    client: std::sync::Mutex<Option<(Option<String>, Option<reqwest::Client>)>>,
}

impl AppLister {
    pub fn new(app: AppHandle) -> Self {
        Self { app, client: std::sync::Mutex::new(None) }
    }

    fn client_for(&self, proxy: Option<&str>) -> Option<reqwest::Client> {
        let mut cached = self.client.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        match cached.as_ref() {
            Some((p, c)) if p.as_deref() == proxy => c.clone(),
            _ => {
                let c = rss_client(proxy);
                *cached = Some((proxy.map(str::to_owned), c.clone()));
                c
            }
        }
    }
}

impl Lister for AppLister {
    async fn list(&self, ch: &Channel) -> Result<source::Listed, SourceError> {
        let net = net_for(&self.app, &ch.profile_id);
        let client = self.client_for(proxy_in(&net));
        source::list_entries(ch, client.as_ref(), &net).await
    }

    async fn list_fallback(&self, ch: &Channel) -> Result<Vec<Entry>, SourceError> {
        source::list_by_ytdlp(ch, &net_for(&self.app, &ch.profile_id)).await
    }

    async fn list_tab(&self, ch: &Channel, tab: Tab) -> Result<Vec<Entry>, SourceError> {
        source::list_one_tab(&ch.url, tab, &net_for(&self.app, &ch.profile_id)).await
    }
}

pub struct AppStarter {
    app: AppHandle,
}

impl AppStarter {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl Starter for AppStarter {
    async fn probe(&self, ch: &Channel, url: &str) -> Option<Metadata> {
        fetch_metadata_with_timeout(url, PROBE_TIMEOUT_MS, &net_for(&self.app, &ch.profile_id)).await.ok().flatten()
    }

    async fn start(&self, ch: &Channel, url: &str, meta: Option<Metadata>) -> Result<String, String> {
        let (profile, _) = crate::commands::download_commands::follow_profile(&self.app, &ch.profile_id)?;
        let dir = channel_output_dir(profile.output_dir.as_deref().unwrap_or_default(), &ch.folder, &ch.name);
        crate::commands::download_commands::start_download_from_rust(&self.app, &ch.profile_id, url, Some(&dir), meta).await
    }

    async fn state_of(&self, job: &str) -> Option<VideoState> {
        let manager = self.app.state::<crate::download::manager::DownloadManagerHandle>();
        let meta = manager.get_meta(job).await.ok().flatten()?;
        super::service::state_from_status(meta.status.as_deref()?, meta.error.as_deref())
    }
}

/// The timer: once a dependency install is over, a pass; then every minute a pass over the
/// channels that are due (a wake from sleep is caught at the next minute), or at once when
/// "Check now" / a resume wakes it.
pub fn spawn_loop(app: AppHandle, service: Arc<FollowService>) {
    tauri::async_runtime::spawn(async move {
        app.state::<crate::deps::gate::DepsGate>().wait_until_idle().await;
        let lister = AppLister::new(app.clone());
        let starter = AppStarter::new(app.clone());
        loop {
            let force = service.take_force();
            service.run_pass(&lister, &starter, now_secs(), gap, force).await;
            tokio::select! {
                _ = tokio::time::sleep(TICK) => {}
                _ = service.wake.notified() => {}
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proxy_is_read_from_the_network_arguments() {
        let net = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(proxy_in(&net(&["--cookies", "c.txt", "--proxy", "http://h:1"])), Some("http://h:1"));
        assert_eq!(proxy_in(&net(&["--cookies", "c.txt"])), None);
        assert_eq!(proxy_in(&net(&["--proxy", ""])), None);
        assert_eq!(proxy_in(&net(&["--proxy"])), None);
    }

    #[test]
    fn rss_client_goes_through_the_profile_proxy_or_not_at_all() {
        assert!(rss_client(None).is_some());
        assert!(rss_client(Some("http://127.0.0.1:8080")).is_some());
        // reqwest here has no SOCKS support: no RSS client, the check lists by yt-dlp (which uses it).
        assert!(rss_client(Some("socks5://127.0.0.1:1080")).is_none());
    }

    #[test]
    fn channel_output_dir_variants() {
        let base = "C:\\Videos";
        let sub = channel_output_dir(base, &FolderChoice::ChannelSubfolder, "Chan: The \"Best\"");
        assert_eq!(Path::new(&sub), Path::new(base).join("Chan_ The _Best_"));
        assert_eq!(channel_output_dir(base, &FolderChoice::DownloadFolder, "Chan"), base);
        assert_eq!(channel_output_dir(base, &FolderChoice::Custom("D:\\Other".into()), "Chan"), "D:\\Other");
        assert_eq!(Path::new(&channel_output_dir(base, &FolderChoice::ChannelSubfolder, "CON")), Path::new(base).join("_CON"));
        assert_eq!(Path::new(&channel_output_dir(base, &FolderChoice::ChannelSubfolder, "com1.tv")), Path::new(base).join("_com1.tv"));
        assert_eq!(Path::new(&channel_output_dir(base, &FolderChoice::ChannelSubfolder, "Console")), Path::new(base).join("Console"));
        assert_eq!(Path::new(&channel_output_dir(base, &FolderChoice::ChannelSubfolder, "End. ")), Path::new(base).join("End"));
        assert_eq!(Path::new(&channel_output_dir(base, &FolderChoice::ChannelSubfolder, "..")), Path::new(base).join("channel"));
    }

    #[test]
    fn template_makes_folder_detects_slash() {
        let plain = ProfileSettings::default();
        assert!(!template_makes_folder(&plain), "{}", effective_output_template(&plain));
        let foldered = ProfileSettings { custom_template: Some("%(channel)s/%(title)s".into()), ..ProfileSettings::default() };
        assert!(template_makes_folder(&foldered), "{}", effective_output_template(&foldered));
    }
}
