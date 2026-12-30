//! The follow check: on a timer (also while the window is hidden), one channel at a time, it
//! lists each channel, looks at each new video once and queues it with the channel's profile and
//! folder. All changes go to follow.json and the renderer hears `follow:changed`.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::PathBuf;
use std::time::Duration;

use tokio::sync::{Mutex, Notify};

use super::decide::{self, plan_add, plan_pass, seen_line, OldVideos, MAX_PER_PASS};
use super::model::{push_rows, Channel, FolderChoice, FollowState, Interval, Pause, PauseChoice, VideoRow, VideoState, MAX_CHANNELS};
use super::persist::{append_seen, load_state, read_seen, remove_channel_files, save_state};
use super::source::{ChannelInfo, Entry, SourceError, Tab, YtIdentity};
use crate::download::metadata_service::Metadata;

/// `last_error` codes the renderer words itself.
pub const ERR_BLOCKED: &str = "blocked";
pub const ERR_PROFILE_MISSING: &str = "profileMissing";
/// A row whose download was cut by the app closing.
pub const ERR_INTERRUPTED: &str = "interrupted";

/// Lists a channel (RSS / yt-dlp). Injected so the check can be tested without the network.
pub trait Lister: Send + Sync {
    /// Every open feed, with the ids each RSS feed listed (none when yt-dlp was used).
    fn list(&self, ch: &Channel) -> impl Future<Output = Result<super::source::Listed, SourceError>> + Send;
    /// The longer yt-dlp list, when the feed's whole list was new.
    fn list_fallback(&self, ch: &Channel) -> impl Future<Output = Result<Vec<Entry>, SourceError>> + Send;
    /// One tab only (a feed the user just switched on).
    fn list_tab(&self, ch: &Channel, tab: Tab) -> impl Future<Output = Result<Vec<Entry>, SourceError>> + Send;
}

/// Looks at one video and starts downloads. Injected for the same reason.
pub trait Starter: Send + Sync {
    /// The video's details (`-J`); `None` when yt-dlp gave none (the download then asks itself).
    fn probe(&self, ch: &Channel, url: &str) -> impl Future<Output = Option<Metadata>> + Send;
    /// Queues one video with `ch`'s profile and folder; the job id.
    fn start(&self, ch: &Channel, url: &str, meta: Option<Metadata>) -> impl Future<Output = Result<String, String>> + Send;
    /// A started job's end when it is already over (done / failed); `None` while it runs.
    fn state_of(&self, job: &str) -> impl Future<Output = Option<VideoState>> + Send;
}

/// The download event channels a followed row can change on.
pub fn is_follow_relevant(channel: &str) -> bool {
    matches!(channel, "download:complete" | "download:error" | "download:progress" | "download:status")
}

/// The row state a download status means; `None` for one that changes nothing.
pub fn state_from_status(status: &str, error: Option<&str>) -> Option<VideoState> {
    match status {
        "completed" => Some(VideoState::Done),
        "error" => Some(VideoState::Error(error.unwrap_or("error").to_string())),
        "cancelled" => Some(VideoState::Error("cancelled".to_string())),
        "downloading" | "started" => Some(VideoState::Downloading),
        _ => None,
    }
}

/// The add window's answer.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddRequest {
    pub url: String,
    pub profile_id: String,
    pub old_videos: OldVideos,
    #[serde(default)]
    pub shorts: bool,
    #[serde(default)]
    pub live_recordings: bool,
    #[serde(default)]
    pub folder: FolderChoice,
}

/// A change from the channel page's ⋯ menu.
#[derive(Debug, Clone, PartialEq, Eq, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelPatch {
    pub profile_id: Option<String>,
    pub folder: Option<FolderChoice>,
    pub shorts: Option<bool>,
    pub live_recordings: Option<bool>,
}

/// A channel's site ("generic" when the look-up names none) and the key `add` stores it under.
fn site_and_key(url: &str, info: &ChannelInfo) -> (String, String) {
    let site = if info.site.is_empty() { "generic".to_string() } else { info.site.clone() };
    let id = info.channel_id.clone().unwrap_or_else(|| normalize_channel_url(url));
    let key = super::model::channel_key(&site, &id);
    (site, key)
}

pub struct FollowService {
    state: Mutex<FollowState>,
    state_path: PathBuf,
    seen_dir: PathBuf,
    /// One check at a time.
    pass: Mutex<()>,
    /// Channels resumed since their last check: their new videos wait for the user's answer.
    resumed: std::sync::Mutex<HashSet<String>>,
    /// Jobs started whose row is not written yet, with the last event that came for them meanwhile
    /// (a short video can finish while the next entries are still being looked at).
    early: std::sync::Mutex<HashMap<String, Option<VideoState>>>,
    /// Videos ("key id") a Download / retry is queuing right now: a second click skips them.
    in_flight: std::sync::Mutex<HashSet<String>>,
    /// "Check now" and resume wake the timer loop.
    pub wake: Notify,
    /// The next pass checks every unpaused channel ("Check now").
    force: std::sync::atomic::AtomicBool,
    on_change: Box<dyn Fn() + Send + Sync>,
}

fn entry_row(e: &Entry, state: VideoState) -> VideoRow {
    VideoRow { id: e.id.clone(), url: e.url.clone(), title: e.title.clone(), thumb: e.thumb.clone(), published: e.published, state, job_id: None }
}

fn row_entry(r: &VideoRow) -> Entry {
    Entry { id: r.id.clone(), url: r.url.clone(), title: r.title.clone(), published: r.published, thumb: r.thumb.clone() }
}

/// The videos one Download / retry took (see `FollowService::claim`); let go when dropped.
struct Claim<'a> {
    owner: &'a std::sync::Mutex<HashSet<String>>,
    ids: Vec<String>,
}

impl Drop for Claim<'_> {
    fn drop(&mut self) {
        let mut set = self.owner.lock().unwrap_or_else(|e| e.into_inner());
        for id in &self.ids {
            set.remove(id);
        }
    }
}

/// Rows a closed app left mid-way: their jobs are gone, so they read as interrupted (retryable).
fn normalize_after_restart(state: &mut FollowState) {
    for row in state.channels.iter_mut().flat_map(|c| c.videos.iter_mut()) {
        if matches!(row.state, VideoState::Queued | VideoState::Downloading) {
            row.state = VideoState::Error(ERR_INTERRUPTED.to_string());
            row.job_id = None;
        }
    }
}

/// A link compared across tabs and trailing slashes.
pub fn normalize_channel_url(url: &str) -> String {
    let url = url.trim();
    if super::source::is_youtube(url) {
        return super::source::tab_url(url, Tab::Videos).to_lowercase();
    }
    url.split(['?', '#']).next().unwrap_or(url).trim_end_matches('/').to_lowercase()
}

impl FollowService {
    pub fn load(state_path: PathBuf, seen_dir: PathBuf, on_change: Box<dyn Fn() + Send + Sync>) -> Self {
        let mut state = load_state(&state_path);
        normalize_after_restart(&mut state);
        Self {
            state: Mutex::new(state),
            state_path,
            seen_dir,
            pass: Mutex::new(()),
            resumed: std::sync::Mutex::new(HashSet::new()),
            early: std::sync::Mutex::new(HashMap::new()),
            in_flight: std::sync::Mutex::new(HashSet::new()),
            wake: Notify::new(),
            force: std::sync::atomic::AtomicBool::new(false),
            on_change,
        }
    }

    /// Wakes the timer loop; `force`: the pass checks every unpaused channel, due or not.
    pub fn request_check(&self, force: bool) {
        if force {
            self.force.store(true, std::sync::atomic::Ordering::SeqCst);
        }
        self.wake.notify_one();
    }

    /// Whether "Check now" asked for the coming pass (and clears it).
    pub fn take_force(&self) -> bool {
        self.force.swap(false, std::sync::atomic::Ordering::SeqCst)
    }

    /// The `entries` of channel `key` no other Download / retry is queuing, now taken by this one.
    fn claim(&self, key: &str, entries: Vec<Entry>) -> (Vec<Entry>, Claim<'_>) {
        let mut set = self.in_flight.lock().unwrap_or_else(|e| e.into_inner());
        let mut ids = Vec::new();
        let free = entries
            .into_iter()
            .filter(|e| {
                let id = format!("{key} {}", e.id);
                let taken = set.insert(id.clone());
                if taken {
                    ids.push(id);
                }
                taken
            })
            .collect();
        (free, Claim { owner: &self.in_flight, ids })
    }

    fn take_resumed(&self, key: &str) -> bool {
        self.resumed.lock().unwrap_or_else(|e| e.into_inner()).remove(key)
    }

    fn mark_resumed(&self, key: &str) {
        self.resumed.lock().unwrap_or_else(|e| e.into_inner()).insert(key.to_string());
    }

    fn write_seen(&self, key: &str, lines: &[String]) {
        if let Err(err) = append_seen(&self.seen_path(key), lines) {
            log::warn!("could not write the seen list of {key}: {err}");
        }
    }

    /// Writes back what a check / decision changed on its copy of the channel, and its seen lines
    /// (gone meanwhile: both dropped, so a re-follow starts clean).
    async fn apply(&self, ch: &Channel, mut rows: Vec<VideoRow>, seen: &[String], badge: u32, checked_at: Option<i64>, clear_error: bool) {
        self.commit(|s| {
            // Under the state lock, like on_download_event: no event slips between the two.
            let mut early = self.early.lock().unwrap_or_else(|e| e.into_inner());
            for row in &mut rows {
                if let Some(Some(state)) = row.job_id.as_ref().and_then(|j| early.remove(j)) {
                    row.state = state;
                }
            }
            drop(early);
            let Some(c) = s.channels.iter_mut().find(|c| c.key == ch.key) else { return };
            // Under the state lock: an unfollow cannot come between the check and this write.
            self.write_seen(&ch.key, seen);
            if clear_error && c.last_error.as_deref() != Some(ERR_PROFILE_MISSING) {
                c.last_error = None;
            }
            // The copy's profile only when its own was gone (Default stood in); otherwise a
            // profile the user picked during the check stays.
            if ch.last_error.as_deref() == Some(ERR_PROFILE_MISSING) && c.last_error.as_deref() != Some(ERR_PROFILE_MISSING) {
                c.profile_id = ch.profile_id.clone();
                c.last_error = ch.last_error.clone();
            }
            if checked_at.is_some() {
                c.last_check = checked_at;
            }
            c.unseen_badge = c.unseen_badge.saturating_add(badge);
            push_rows(c, rows);
        })
        .await
    }

    async fn record_error(&self, key: &str, error: &str, now: i64) {
        self.commit(|s| {
            if let Some(c) = s.channels.iter_mut().find(|c| c.key == key) {
                c.last_error = Some(error.to_string());
                c.last_check = Some(now);
            }
        })
        .await
    }

    fn seen_path(&self, key: &str) -> PathBuf {
        self.seen_dir.join(format!("{key}.txt"))
    }

    pub async fn snapshot(&self) -> FollowState {
        self.state.lock().await.clone()
    }

    /// Changes the state under its lock, writes follow.json, tells the renderer.
    async fn commit<R>(&self, change: impl FnOnce(&mut FollowState) -> R) -> R {
        let out = {
            let mut state = self.state.lock().await;
            let out = change(&mut state);
            if let Err(err) = save_state(&self.state_path, &state) {
                log::warn!("could not write follow.json: {err}");
            }
            out
        };
        (self.on_change)();
        out
    }

    async fn channel(&self, key: &str) -> Option<Channel> {
        self.state.lock().await.channels.iter().find(|c| c.key == key).cloned()
    }

    /// Looks at `entries` one by one and queues each; rows for the channel, seen lines to write.
    async fn queue_entries(&self, ch: &mut Channel, entries: &[Entry], starter: &impl Starter) -> (Vec<VideoRow>, Vec<String>, u32) {
        let mut rows = Vec::new();
        let mut seen = Vec::new();
        let mut queued = 0;
        for e in entries {
            let meta = starter.probe(ch, &e.url).await;
            let mut row = entry_row(e, VideoState::Queued);
            if let Some(m) = &meta {
                row.title = m.title.clone().or(row.title);
                row.thumb = m.thumb.clone().or(row.thumb);
                if m.live.is_some() {
                    // Not seen: looked at again until it has ended.
                    row.state = VideoState::LiveWaiting;
                    rows.push(row);
                    continue;
                }
            }
            let mut started = starter.start(ch, &e.url, meta.clone()).await;
            if matches!(&started, Err(msg) if msg.contains("profile not found")) && ch.profile_id != "default" {
                ch.profile_id = "default".to_string();
                ch.last_error = Some(ERR_PROFILE_MISSING.to_string());
                started = starter.start(ch, &e.url, meta).await;
            }
            match started {
                Ok(job) => {
                    self.early.lock().unwrap_or_else(|e| e.into_inner()).insert(job.clone(), None);
                    // Its end may have been sent before the slot existed (a spawn error).
                    if let Some(end) = starter.state_of(&job).await.filter(|s| matches!(s, VideoState::Done | VideoState::Error(_))) {
                        if let Some(slot @ None) = self.early.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&job) {
                            *slot = Some(end);
                        }
                    }
                    row.job_id = Some(job);
                    queued += 1;
                }
                Err(msg) => row.state = VideoState::Error(msg),
            }
            // Seen once queued, also when the start failed: it never loops; the row offers a retry.
            seen.push(seen_line(&ch.site, &e.id));
            rows.push(row);
        }
        (rows, seen, queued)
    }

    /// One channel's check. `Err(Blocked)` stops the pass; other errors land on the channel.
    pub async fn check_channel(&self, key: &str, lister: &impl Lister, starter: &impl Starter, now: i64) -> Result<(), SourceError> {
        let Some(mut ch) = self.channel(key).await else { return Ok(()) };
        let resumed = self.take_resumed(key);
        let seen = read_seen(&self.seen_path(key));
        let fail = |err: SourceError| async move {
            if resumed {
                self.mark_resumed(key);
            }
            let text = if err == SourceError::Blocked { ERR_BLOCKED.to_string() } else { err.to_string() };
            self.record_error(key, &text, now).await;
            Err(err)
        };
        let (entries, rss_feeds) = match lister.list(&ch).await {
            Ok(listed) => listed,
            Err(err) => return fail(err).await,
        };
        let mut plan = plan_pass(&ch, &entries, &seen, &rss_feeds, resumed);
        if plan.needs_fallback {
            match lister.list_fallback(&ch).await {
                Ok(longer) => plan = plan_pass(&ch, &longer, &seen, &[], resumed),
                Err(SourceError::Blocked) => return fail(SourceError::Blocked).await,
                // The feed's 15 are still better than nothing.
                Err(err) => log::warn!("follow: longer list of {key} failed: {err}"),
            }
        }
        // Paused or unfollowed while listing: nothing queued, nothing marked seen. Changes made
        // meanwhile (profile, folder) are used.
        match self.channel(key).await {
            Some(now_ch) if now_ch.paused.is_none() => ch = now_ch,
            _ => return Ok(()),
        }
        let mut rows: Vec<VideoRow> = plan.held_for_decision.iter().map(|e| entry_row(e, VideoState::PendingDecision)).collect();
        let (queued_rows, seen_lines, badge) = self.queue_entries(&mut ch, &plan.to_probe, starter).await;
        rows.extend(queued_rows);
        self.apply(&ch, rows, &seen_lines, badge, Some(now), true).await;
        Ok(())
    }

    /// Every channel that is due (and not paused), one at a time with `gap` between them. A
    /// paused channel whose time is up resumes first. `force`: every unpaused channel ("Check now").
    pub async fn run_pass(&self, lister: &impl Lister, starter: &impl Starter, now: i64, gap: impl Fn() -> Duration, force: bool) {
        let _one_at_a_time = self.pass.lock().await;
        let expired: Vec<String> = {
            let state = self.state.lock().await;
            state.channels.iter().filter(|c| c.paused.as_ref().is_some_and(|p| decide::pause_expired(p, now))).map(|c| c.key.clone()).collect()
        };
        if !expired.is_empty() {
            self.commit(|s| {
                for c in s.channels.iter_mut().filter(|c| expired.contains(&c.key)) {
                    c.paused = None;
                }
            })
            .await;
            for key in &expired {
                self.mark_resumed(key);
            }
        }
        let due: Vec<String> = {
            let state = self.state.lock().await;
            let resumed = self.resumed.lock().unwrap_or_else(|e| e.into_inner()).clone();
            state
                .channels
                .iter()
                .filter(|c| c.paused.is_none())
                .filter(|c| force || resumed.contains(&c.key) || decide::next_due(c.last_check, state.interval, now))
                .map(|c| c.key.clone())
                .collect()
        };
        for (i, key) in due.iter().enumerate() {
            if i > 0 {
                tokio::time::sleep(gap()).await;
            }
            if let Err(SourceError::Blocked) = self.check_channel(key, lister, starter, now).await {
                let rest: Vec<String> = due[i..].to_vec();
                self.commit(|s| {
                    // Counted as checked: the rest wait a whole interval, not a minute each.
                    for c in s.channels.iter_mut().filter(|c| rest.contains(&c.key)) {
                        c.last_error = Some(ERR_BLOCKED.to_string());
                        c.last_check = Some(now);
                    }
                })
                .await;
                log::warn!("follow: the site is refusing requests; the pass stops until the next one");
                break;
            }
        }
    }

    pub async fn add(&self, req: &AddRequest, info: &ChannelInfo, listed: Vec<Entry>, lister: &impl Lister, starter: &impl Starter, now: i64) -> Result<String, String> {
        let (site, key) = site_and_key(&req.url, info);
        let youtube = site == "youtube";
        let mut ch = Channel {
            key,
            url: req.url.trim().to_string(),
            yt_channel_id: if youtube { info.channel_id.clone() } else { None },
            handle: if youtube { info.handle.clone() } else { None },
            site,
            name: if info.name.is_empty() { req.url.trim().to_string() } else { info.name.clone() },
            avatar: info.avatar.clone(),
            profile_id: req.profile_id.clone(),
            folder: req.folder.clone(),
            shorts: youtube && req.shorts,
            live_recordings: youtube && req.live_recordings,
            paused: None,
            added_at: now,
            last_check: Some(now),
            last_error: None,
            unseen_badge: 0,
            videos: Vec::new(),
        };
        let wanted = normalize_channel_url(&ch.url);
        self.commit(|s| {
            if s.channels.len() >= MAX_CHANNELS {
                return Err("limit".to_string());
            }
            if s.channels.iter().any(|c| c.key == ch.key || normalize_channel_url(&c.url) == wanted) {
                return Err("already followed".to_string());
            }
            s.channels.push(ch.clone());
            Ok(())
        })
        .await?;

        // Everything listed now is "before": the feeds too (Shorts / recordings when switched on).
        let mut all = listed;
        if youtube {
            if let Ok((more, _)) = lister.list(&ch).await {
                all.extend(more);
            }
        }
        let all = decide::merge_entries(all);
        let (queue, mark) = plan_add(&all, req.old_videos);
        let mut seen: Vec<String> = mark.iter().map(|e| seen_line(&ch.site, &e.id)).collect();
        let mut rows: Vec<VideoRow> = mark.iter().map(|e| entry_row(e, VideoState::BeforeAdd)).collect();
        let (queued_rows, queued_seen, _) = self.queue_entries(&mut ch, &queue, starter).await;
        seen.extend(queued_seen);
        rows.splice(0..0, queued_rows);
        if req.old_videos == OldVideos::All {
            // One ordinary channel download, as the address bar would start it.
            if let Err(err) = starter.start(&ch, &ch.url, None).await {
                ch.last_error = Some(err);
            }
        }
        let error = ch.last_error.clone();
        self.apply(&ch, rows, &seen, 0, None, false).await;
        if let Some(error) = error.filter(|e| e != ERR_PROFILE_MISSING) {
            self.record_error(&ch.key, &error, now).await;
        }
        Ok(ch.key)
    }

    /// Unfollows `key`. Only a channel that was there has its seen file deleted, by its stored key
    /// (the renderer's text never names a file).
    pub async fn remove(&self, key: &str) {
        let removed = self
            .commit(|s| {
                let at = s.channels.iter().position(|c| c.key == key)?;
                Some(s.channels.remove(at).key)
            })
            .await;
        if let Some(stored) = removed {
            remove_channel_files(&self.seen_dir, &stored);
            self.take_resumed(&stored);
        }
    }

    pub async fn pause(&self, key: &str, choice: PauseChoice, now: i64) -> Result<(), String> {
        if !decide::valid_pause(choice) {
            return Err("not a pause length".to_string());
        }
        self.commit(|s| {
            let c = s.channels.iter_mut().find(|c| c.key == key).ok_or_else(|| "unknown channel".to_string())?;
            c.paused = Some(Pause { since: now, until: decide::pause_until(choice, now) });
            Ok(())
        })
        .await
    }

    /// Resumes now; the caller checks the channel right after (its new videos then wait).
    pub async fn resume(&self, key: &str) {
        let found = self
            .commit(|s| {
                let c = s.channels.iter_mut().find(|c| c.key == key)?;
                c.paused = None;
                Some(())
            })
            .await;
        if found.is_some() {
            self.mark_resumed(key);
        }
    }

    /// Download (at most 30, the rest wait) or Skip the videos that came out during a pause.
    pub async fn decide(&self, key: &str, download: bool, starter: &impl Starter) {
        let Some(mut ch) = self.channel(key).await else { return };
        let waiting: Vec<Entry> = ch.videos.iter().filter(|r| r.state == VideoState::PendingDecision).map(row_entry).collect();
        if download {
            let (batch, _claim) = self.claim(key, waiting);
            let batch: Vec<Entry> = batch.into_iter().take(MAX_PER_PASS).collect();
            if batch.is_empty() {
                return;
            }
            let (rows, seen, badge) = self.queue_entries(&mut ch, &batch, starter).await;
            self.apply(&ch, rows, &seen, badge, None, false).await;
        } else {
            // Not the ones a Download click is queuing right now.
            let (waiting, _claim) = self.claim(key, waiting);
            let seen: Vec<String> = waiting.iter().map(|e| seen_line(&ch.site, &e.id)).collect();
            let rows = waiting.iter().map(|e| entry_row(e, VideoState::PausedWindow)).collect();
            self.apply(&ch, rows, &seen, 0, None, false).await;
        }
    }

    pub async fn retry(&self, key: &str, video_id: &str, starter: &impl Starter) {
        let Some(mut ch) = self.channel(key).await else { return };
        // A row already on its way (queued, downloading, done) is not started again.
        let Some(entry) = ch
            .videos
            .iter()
            .find(|r| r.id == video_id && !matches!(r.state, VideoState::Queued | VideoState::Downloading | VideoState::Done))
            .map(row_entry)
        else {
            return;
        };
        let (batch, _claim) = self.claim(key, vec![entry]);
        if batch.is_empty() {
            return;
        }
        let (rows, seen, badge) = self.queue_entries(&mut ch, &batch, starter).await;
        self.apply(&ch, rows, &seen, badge, None, false).await;
    }

    pub async fn set(&self, key: &str, patch: &ChannelPatch, lister: &impl Lister) {
        let Some(ch) = self.channel(key).await else { return };
        let youtube = ch.site == "youtube";
        // A feed switched on: what it lists now counts as seen (no pile of old Shorts).
        let mut enabled = Vec::new();
        if youtube && patch.shorts == Some(true) && !ch.shorts {
            enabled.push(Tab::Shorts);
        }
        if youtube && patch.live_recordings == Some(true) && !ch.live_recordings {
            enabled.push(Tab::Streams);
        }
        for tab in enabled {
            match lister.list_tab(&ch, tab).await {
                Ok(entries) => self.write_seen(key, &decide::mark_on_enable(&ch.site, &entries)),
                Err(err) => log::warn!("follow: could not list the switched-on tab of {key}: {err}"),
            }
        }
        self.commit(|s| {
            let Some(c) = s.channels.iter_mut().find(|c| c.key == key) else { return };
            if let Some(profile) = &patch.profile_id {
                c.profile_id = profile.clone();
                if c.last_error.as_deref() == Some(ERR_PROFILE_MISSING) {
                    c.last_error = None;
                }
            }
            if let Some(folder) = &patch.folder {
                c.folder = folder.clone();
            }
            if let Some(on) = patch.shorts {
                c.shorts = youtube && on;
            }
            if let Some(on) = patch.live_recordings {
                c.live_recordings = youtube && on;
            }
        })
        .await
    }

    pub async fn set_interval(&self, interval: Interval) {
        self.commit(|s| s.interval = interval).await
    }

    pub async fn viewed(&self, key: &str) {
        self.commit(|s| {
            if let Some(ch) = s.channels.iter_mut().find(|c| c.key == key) {
                ch.unseen_badge = 0;
            }
        })
        .await
    }

    pub async fn tray_hint_shown(&self) {
        self.commit(|s| s.tray_hint_shown = true).await
    }

    /// Followed by this address or, as `add` judges it, by the channel the look-up found.
    pub async fn is_followed_as(&self, url: &str, info: &ChannelInfo) -> bool {
        let (_, key) = site_and_key(url, info);
        let wanted = normalize_channel_url(url);
        self.state.lock().await.channels.iter().any(|c| c.key == key || normalize_channel_url(&c.url) == wanted)
    }

    /// The followed channel a link points at: by its address, or for YouTube by the channel id or
    /// handle the link names. No look-up, so it is quick enough for the address bar.
    pub async fn followed_key(&self, url: &str) -> Option<String> {
        let wanted = normalize_channel_url(url);
        let identity = super::source::youtube_identity(url);
        let state = self.state.lock().await;
        let found = state.channels.iter().find(|c| {
            normalize_channel_url(&c.url) == wanted
                || match &identity {
                    Some(YtIdentity::Id(id)) => c.yt_channel_id.as_deref() == Some(id.as_str()),
                    Some(YtIdentity::Handle(h)) => c.handle.as_deref().is_some_and(|mine| mine.to_lowercase() == *h),
                    None => false,
                }
        });
        found.map(|c| c.key.clone())
    }

    /// A download event: the row whose job it is follows it (downloading / done / error).
    pub async fn on_download_event(&self, channel: &str, payload: &serde_json::Value) {
        let Some(id) = payload.get("id").and_then(|v| v.as_str()) else { return };
        let error = payload.get("error").and_then(|v| v.as_str());
        let status = match channel {
            "download:complete" => Some("completed"),
            "download:error" => Some("error"),
            "download:progress" => Some("downloading"),
            "download:status" => payload.get("status").and_then(|v| v.as_str()),
            _ => None,
        };
        let Some(next) = status.and_then(|st| state_from_status(st, error)) else { return };
        let changed = {
            let mut state = self.state.lock().await;
            let row = state.channels.iter_mut().flat_map(|c| c.videos.iter_mut()).find(|r| r.job_id.as_deref() == Some(id));
            if row.is_none() {
                if let Some(slot) = self.early.lock().unwrap_or_else(|e| e.into_inner()).get_mut(id) {
                    *slot = Some(next);
                }
                return;
            }
            match row {
                Some(row) if row.state != next => {
                    row.state = next;
                    if let Err(err) = save_state(&self.state_path, &state) {
                        log::warn!("could not write follow.json: {err}");
                    }
                    true
                }
                _ => false,
            }
        };
        if changed {
            (self.on_change)();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::follow::model::tests::channel;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex as StdMutex};

    fn entry(id: &str) -> Entry {
        Entry { id: id.into(), url: format!("https://www.youtube.com/watch?v={id}"), title: Some(format!("T {id}")), published: None, thumb: None }
    }

    #[derive(Default)]
    struct FakeLister {
        lists: StdMutex<std::collections::HashMap<String, Result<Vec<Entry>, SourceError>>>,
        tabs: StdMutex<Vec<Entry>>,
        calls: StdMutex<Vec<String>>,
    }
    impl FakeLister {
        fn set(&self, key: &str, r: Result<Vec<Entry>, SourceError>) {
            self.lists.lock().unwrap().insert(key.into(), r);
        }
    }
    impl Lister for FakeLister {
        async fn list(&self, ch: &Channel) -> Result<crate::follow::source::Listed, SourceError> {
            tokio::task::yield_now().await;
            self.calls.lock().unwrap().push(ch.key.clone());
            self.lists.lock().unwrap().get(&ch.key).cloned().unwrap_or(Ok(Vec::new())).map(|e| (e, Vec::new()))
        }
        async fn list_fallback(&self, ch: &Channel) -> Result<Vec<Entry>, SourceError> {
            self.list(ch).await.map(|(e, _)| e)
        }
        async fn list_tab(&self, _ch: &Channel, _tab: Tab) -> Result<Vec<Entry>, SourceError> {
            Ok(self.tabs.lock().unwrap().clone())
        }
    }

    #[derive(Default)]
    struct FakeStarter {
        live: StdMutex<HashSet<String>>,
        missing_profiles: StdMutex<HashSet<String>>,
        started: StdMutex<Vec<(String, String)>>,
        /// Jobs already over when their start returned (their events came first).
        over: StdMutex<HashMap<String, VideoState>>,
    }
    impl Starter for FakeStarter {
        async fn state_of(&self, job: &str) -> Option<VideoState> {
            self.over.lock().unwrap().get(job).cloned()
        }
        async fn probe(&self, _ch: &Channel, url: &str) -> Option<Metadata> {
            // Like the real -J call, the look-up lets other work run meanwhile.
            tokio::task::yield_now().await;
            let live = self.live.lock().unwrap().iter().any(|id| url.ends_with(id.as_str()));
            Some(Metadata {
                title: Some(format!("probed {url}")),
                live: live.then_some(crate::download::metadata_service::LiveState::Live),
                ..Metadata::default()
            })
        }
        async fn start(&self, ch: &Channel, url: &str, _meta: Option<Metadata>) -> Result<String, String> {
            if self.missing_profiles.lock().unwrap().contains(&ch.profile_id) {
                return Err("profile not found".into());
            }
            let mut started = self.started.lock().unwrap();
            started.push((ch.profile_id.clone(), url.to_string()));
            Ok(format!("job-{}", started.len()))
        }
    }

    /// The folder is returned too: keep it bound for the whole test, it is removed when dropped.
    fn service(name: &str) -> (FollowService, Arc<AtomicUsize>, crate::test_support::TestDir) {
        let d = crate::test_support::TestDir::new(&format!("arcfall-follow-svc-{name}"));
        let changes = Arc::new(AtomicUsize::new(0));
        let counter = changes.clone();
        let svc = FollowService::load(d.join("follow.json"), d.join("follow"), Box::new(move || {
            counter.fetch_add(1, Ordering::SeqCst);
        }));
        (svc, changes, d)
    }

    async fn with_channels(svc: &FollowService, keys: &[&str]) {
        svc.commit(|s| s.channels = keys.iter().map(|k| channel(k)).collect()).await;
    }

    fn no_gap() -> Duration {
        Duration::ZERO
    }

    #[tokio::test]
    async fn a_new_video_is_queued_marked_seen_and_badged() {
        let (svc, changes, _dir) = service("new");
        with_channels(&svc, &["a"]).await;
        let lister = FakeLister::default();
        lister.set("a", Ok(vec![entry("v1")]));
        let starter = FakeStarter::default();
        svc.check_channel("a", &lister, &starter, 5000).await.unwrap();
        let ch = svc.channel("a").await.unwrap();
        assert_eq!(ch.videos[0].state, VideoState::Queued);
        assert_eq!(ch.videos[0].job_id.as_deref(), Some("job-1"));
        assert_eq!(ch.videos[0].title.as_deref(), Some("probed https://www.youtube.com/watch?v=v1"));
        assert_eq!(ch.unseen_badge, 1);
        assert_eq!(ch.last_check, Some(5000));
        assert!(read_seen(&svc.seen_path("a")).contains("youtube v1"));
        assert!(changes.load(Ordering::SeqCst) > 0);
        // A second check queues nothing again.
        svc.check_channel("a", &lister, &starter, 9000).await.unwrap();
        assert_eq!(starter.started.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn one_failing_channel_does_not_stop_the_pass() {
        let (svc, _, _dir) = service("onefail");
        with_channels(&svc, &["a", "b"]).await;
        let lister = FakeLister::default();
        lister.set("a", Err(SourceError::Network("ERROR: This channel does not exist.".into())));
        lister.set("b", Ok(vec![entry("v1")]));
        let starter = FakeStarter::default();
        svc.run_pass(&lister, &starter, 5000, no_gap, false).await;
        let state = svc.snapshot().await;
        assert_eq!(state.channels[0].last_error.as_deref(), Some("ERROR: This channel does not exist."));
        assert_eq!(state.channels[1].videos[0].state, VideoState::Queued);
        assert_eq!(state.channels[1].last_error, None);
    }

    #[tokio::test]
    async fn blocked_stops_the_pass() {
        let (svc, _, _dir) = service("blocked");
        with_channels(&svc, &["a", "b"]).await;
        let lister = FakeLister::default();
        lister.set("a", Err(SourceError::Blocked));
        lister.set("b", Ok(vec![entry("v1")]));
        let starter = FakeStarter::default();
        svc.run_pass(&lister, &starter, 5000, no_gap, false).await;
        assert_eq!(*lister.calls.lock().unwrap(), vec!["a".to_string()]);
        let state = svc.snapshot().await;
        assert!(state.channels.iter().all(|c| c.last_error.as_deref() == Some(ERR_BLOCKED)));
        assert!(starter.started.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn after_a_block_the_rest_wait_for_the_next_interval() {
        let (svc, _, _dir) = service("blocked-wait");
        with_channels(&svc, &["a", "b", "c"]).await;
        let lister = FakeLister::default();
        lister.set("a", Err(SourceError::Blocked));
        let starter = FakeStarter::default();
        svc.run_pass(&lister, &starter, 5000, no_gap, false).await;
        // A minute later nothing is due: no channel-by-channel walk through the block.
        svc.run_pass(&lister, &starter, 5060, no_gap, false).await;
        assert_eq!(*lister.calls.lock().unwrap(), vec!["a".to_string()]);
    }

    #[tokio::test]
    async fn a_pass_skips_channels_not_due_or_paused() {
        let (svc, _, _dir) = service("due");
        with_channels(&svc, &["fresh", "paused", "due"]).await;
        svc.commit(|s| {
            s.channels[0].last_check = Some(4000);
            s.channels[1].paused = Some(Pause { since: 0, until: None });
        })
        .await;
        let lister = FakeLister::default();
        svc.run_pass(&lister, &FakeStarter::default(), 5000, no_gap, false).await;
        assert_eq!(*lister.calls.lock().unwrap(), vec!["due".to_string()]);
        svc.run_pass(&lister, &FakeStarter::default(), 5000, no_gap, true).await;
        assert_eq!(lister.calls.lock().unwrap().len(), 3, "check now: every unpaused one");
    }

    #[tokio::test]
    async fn live_entry_is_not_marked_seen() {
        let (svc, _, _dir) = service("live");
        with_channels(&svc, &["a"]).await;
        let lister = FakeLister::default();
        lister.set("a", Ok(vec![entry("onair")]));
        let starter = FakeStarter::default();
        starter.live.lock().unwrap().insert("onair".into());
        svc.check_channel("a", &lister, &starter, 5000).await.unwrap();
        let ch = svc.channel("a").await.unwrap();
        assert_eq!(ch.videos[0].state, VideoState::LiveWaiting);
        assert!(read_seen(&svc.seen_path("a")).is_empty());
        assert!(starter.started.lock().unwrap().is_empty());
        // Once it has ended it downloads.
        starter.live.lock().unwrap().clear();
        svc.check_channel("a", &lister, &starter, 9000).await.unwrap();
        assert_eq!(svc.channel("a").await.unwrap().videos[0].state, VideoState::Queued);
    }

    #[tokio::test]
    async fn deleted_profile_falls_back_to_default() {
        let (svc, _, _dir) = service("profile");
        with_channels(&svc, &["a"]).await;
        svc.commit(|s| s.channels[0].profile_id = "gone".into()).await;
        let lister = FakeLister::default();
        lister.set("a", Ok(vec![entry("v1")]));
        let starter = FakeStarter::default();
        starter.missing_profiles.lock().unwrap().insert("gone".into());
        svc.check_channel("a", &lister, &starter, 5000).await.unwrap();
        let ch = svc.channel("a").await.unwrap();
        assert_eq!(ch.profile_id, "default");
        assert_eq!(ch.last_error.as_deref(), Some(ERR_PROFILE_MISSING));
        assert_eq!(*starter.started.lock().unwrap(), vec![("default".to_string(), entry("v1").url)]);
    }

    #[tokio::test]
    async fn a_start_error_is_a_row_and_still_seen() {
        let (svc, _, _dir) = service("starterr");
        with_channels(&svc, &["a"]).await;
        svc.commit(|s| s.channels[0].profile_id = "default".into()).await;
        let lister = FakeLister::default();
        lister.set("a", Ok(vec![entry("v1")]));
        let starter = FakeStarter::default();
        starter.missing_profiles.lock().unwrap().insert("default".into());
        svc.check_channel("a", &lister, &starter, 5000).await.unwrap();
        let ch = svc.channel("a").await.unwrap();
        assert_eq!(ch.videos[0].state, VideoState::Error("profile not found".into()));
        assert!(read_seen(&svc.seen_path("a")).contains("youtube v1"));
    }

    #[tokio::test]
    async fn resume_holds_then_decide_skip_marks_seen() {
        let (svc, _, _dir) = service("resume");
        with_channels(&svc, &["a"]).await;
        svc.pause("a", PauseChoice::Days(1), 1000).await.unwrap();
        assert_eq!(svc.channel("a").await.unwrap().paused, Some(Pause { since: 1000, until: Some(1000 + 86_400) }));
        assert!(svc.pause("a", PauseChoice::Days(2), 1000).await.is_err());
        let lister = FakeLister::default();
        lister.set("a", Ok(vec![entry("v1"), entry("v2")]));
        let starter = FakeStarter::default();
        // Paused: the pass does not look at it. Time up: it resumes, and the new videos wait.
        svc.run_pass(&lister, &starter, 2000, no_gap, true).await;
        assert!(lister.calls.lock().unwrap().is_empty());
        svc.run_pass(&lister, &starter, 1000 + 86_400, no_gap, false).await;
        let ch = svc.channel("a").await.unwrap();
        assert_eq!(ch.paused, None);
        assert!(ch.videos.iter().all(|r| r.state == VideoState::PendingDecision));
        assert!(starter.started.lock().unwrap().is_empty());
        // The next normal pass leaves them waiting.
        svc.run_pass(&lister, &starter, 1000 + 86_400 + 4000, no_gap, true).await;
        assert!(starter.started.lock().unwrap().is_empty());
        svc.decide("a", false, &starter).await;
        let ch = svc.channel("a").await.unwrap();
        assert!(ch.videos.iter().all(|r| r.state == VideoState::PausedWindow));
        assert_eq!(read_seen(&svc.seen_path("a")).len(), 2);
        // A skipped row can still be downloaded on its own.
        svc.retry("a", "v2", &starter).await;
        assert_eq!(starter.started.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn decide_download_queues_at_most_30() {
        let (svc, _, _dir) = service("decide");
        with_channels(&svc, &["a"]).await;
        svc.resume("a").await;
        let lister = FakeLister::default();
        lister.set("a", Ok((0..35).map(|i| entry(&format!("v{i}"))).collect()));
        let starter = FakeStarter::default();
        svc.check_channel("a", &lister, &starter, 5000).await.unwrap();
        svc.decide("a", true, &starter).await;
        assert_eq!(starter.started.lock().unwrap().len(), MAX_PER_PASS);
        let ch = svc.channel("a").await.unwrap();
        assert_eq!(ch.videos.iter().filter(|r| r.state == VideoState::PendingDecision).count(), 5);
    }

    #[tokio::test]
    async fn a_double_click_queues_a_video_once() {
        let (svc, _, _dir) = service("double");
        with_channels(&svc, &["a"]).await;
        svc.resume("a").await;
        let lister = FakeLister::default();
        lister.set("a", Ok(vec![entry("v1"), entry("v2")]));
        let starter = FakeStarter::default();
        svc.check_channel("a", &lister, &starter, 5000).await.unwrap();
        tokio::join!(svc.decide("a", true, &starter), svc.decide("a", true, &starter));
        assert_eq!(starter.started.lock().unwrap().len(), 2, "two videos, each once");
        svc.decide("a", false, &starter).await;
        // A queued row is not queued again by a retry, neither twice at once.
        tokio::join!(svc.retry("a", "v1", &starter), svc.retry("a", "v1", &starter));
        assert_eq!(starter.started.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn two_retries_at_once_start_one_download() {
        let (svc, _, _dir) = service("double-retry");
        with_channels(&svc, &["a"]).await;
        svc.commit(|s| s.channels[0].videos.push(entry_row(&entry("v1"), VideoState::Error("x".into())))).await;
        let starter = FakeStarter::default();
        tokio::join!(svc.retry("a", "v1", &starter), svc.retry("a", "v1", &starter));
        assert_eq!(starter.started.lock().unwrap().len(), 1);
    }

    fn add_req(old: OldVideos) -> AddRequest {
        AddRequest { url: "https://www.youtube.com/@x".into(), profile_id: "default".into(), old_videos: old, shorts: false, live_recordings: false, folder: FolderChoice::ChannelSubfolder }
    }

    fn info() -> ChannelInfo {
        ChannelInfo { name: "X".into(), channel_id: Some("UCx".into()), site: "youtube".into(), avatar: None, count: Some(9), handle: None }
    }

    #[tokio::test]
    async fn add_only_new_marks_the_list_seen_and_queues_nothing() {
        let (svc, _, _dir) = service("addnew");
        let lister = FakeLister::default();
        let starter = FakeStarter::default();
        let key = svc.add(&add_req(OldVideos::OnlyNew), &info(), vec![entry("v1"), entry("v2")], &lister, &starter, 100).await.unwrap();
        assert_eq!(key, "youtube_ucx");
        let ch = svc.channel(&key).await.unwrap();
        assert_eq!(ch.yt_channel_id.as_deref(), Some("UCx"));
        assert!(ch.videos.iter().all(|r| r.state == VideoState::BeforeAdd));
        assert_eq!(read_seen(&svc.seen_path(&key)).len(), 2);
        assert!(starter.started.lock().unwrap().is_empty());
        assert_eq!(svc.add(&add_req(OldVideos::OnlyNew), &info(), vec![], &lister, &starter, 100).await.unwrap_err(), "already followed");
        assert_eq!(svc.followed_key("https://www.youtube.com/@x/videos").await.as_deref(), Some("youtube_ucx"));
        // Another address of the same channel: the probe says followed, as add would.
        assert!(svc.is_followed_as("https://www.youtube.com/channel/UCx", &info()).await);
        let other = ChannelInfo { channel_id: Some("UCy".into()), ..info() };
        assert!(!svc.is_followed_as("https://www.youtube.com/channel/UCy", &other).await);
    }

    #[tokio::test]
    async fn another_address_of_a_followed_channel_finds_it_without_asking() {
        let (svc, _, _dir) = service("aliases");
        let info = ChannelInfo { handle: Some("@Ex".into()), ..info() };
        let key = svc.add(&add_req(OldVideos::OnlyNew), &info, vec![], &FakeLister::default(), &FakeStarter::default(), 100).await.unwrap();
        assert_eq!(svc.channel(&key).await.unwrap().handle.as_deref(), Some("@Ex"));
        for url in ["https://www.youtube.com/@x", "https://www.youtube.com/channel/UCx/shorts", "https://m.youtube.com/@ex"] {
            assert_eq!(svc.followed_key(url).await.as_deref(), Some(key.as_str()), "{url}");
        }
        for url in ["https://www.youtube.com/channel/UCX", "https://www.youtube.com/@other", "https://vimeo.com/@ex"] {
            assert_eq!(svc.followed_key(url).await, None, "{url}");
        }
    }

    #[tokio::test]
    async fn a_pause_during_the_check_queues_nothing() {
        let (svc, _, _dir) = service("pause-mid");
        with_channels(&svc, &["a"]).await;
        let lister = FakeLister::default();
        lister.set("a", Ok(vec![entry("v1")]));
        let starter = FakeStarter::default();
        let (checked, paused) = tokio::join!(svc.check_channel("a", &lister, &starter, 5000), svc.pause("a", PauseChoice::UntilResumed, 5000));
        checked.unwrap();
        paused.unwrap();
        assert!(starter.started.lock().unwrap().is_empty());
        assert!(read_seen(&svc.seen_path("a")).is_empty(), "left for after the pause");
    }

    #[tokio::test]
    async fn a_profile_change_during_the_check_is_kept() {
        let (svc, _, _dir) = service("profile-mid");
        with_channels(&svc, &["a"]).await;
        let lister = FakeLister::default();
        lister.set("a", Ok(vec![entry("v1")]));
        let starter = FakeStarter::default();
        let patch = ChannelPatch { profile_id: Some("audio".into()), ..ChannelPatch::default() };
        let (checked, _) = tokio::join!(svc.check_channel("a", &lister, &starter, 5000), svc.set("a", &patch, &lister));
        checked.unwrap();
        assert_eq!(svc.channel("a").await.unwrap().profile_id, "audio");
    }

    /// Unfollows the channel while its video is being looked at.
    struct RemovingStarter<'a>(&'a FollowService, FakeStarter);
    impl Starter for RemovingStarter<'_> {
        async fn probe(&self, ch: &Channel, url: &str) -> Option<Metadata> {
            self.0.remove(&ch.key).await;
            self.1.probe(ch, url).await
        }
        async fn start(&self, ch: &Channel, url: &str, meta: Option<Metadata>) -> Result<String, String> {
            self.1.start(ch, url, meta).await
        }
        async fn state_of(&self, job: &str) -> Option<VideoState> {
            self.1.state_of(job).await
        }
    }

    #[tokio::test]
    async fn unfollowing_during_the_check_leaves_no_seen_file() {
        let (svc, _, _dir) = service("remove-mid");
        with_channels(&svc, &["a"]).await;
        let lister = FakeLister::default();
        lister.set("a", Ok(vec![entry("v1")]));
        let starter = RemovingStarter(&svc, FakeStarter::default());
        svc.check_channel("a", &lister, &starter, 5000).await.unwrap();
        assert!(!svc.seen_path("a").exists(), "a re-follow must start clean");
    }

    #[tokio::test]
    async fn removing_an_unknown_key_deletes_no_file() {
        let (svc, _, _dir) = service("remove-unknown");
        std::fs::create_dir_all(&svc.seen_dir).unwrap();
        let outside = svc.seen_dir.parent().unwrap().join("victim.txt");
        std::fs::write(&outside, "keep").unwrap();
        svc.remove("../victim").await;
        assert!(outside.exists(), "a key no channel has must not reach the disk");
    }

    #[tokio::test]
    async fn add_last5_queues_five_and_all_starts_one_channel_job() {
        let (svc, _, _dir) = service("add5");
        let lister = FakeLister::default();
        let starter = FakeStarter::default();
        let list: Vec<Entry> = (0..8).map(|i| entry(&format!("v{i}"))).collect();
        let key = svc.add(&add_req(OldVideos::Last5), &info(), list.clone(), &lister, &starter, 100).await.unwrap();
        assert_eq!(starter.started.lock().unwrap().len(), 5);
        assert_eq!(read_seen(&svc.seen_path(&key)).len(), 8);
        svc.remove(&key).await;
        assert!(!svc.seen_path(&key).exists());
        assert!(svc.snapshot().await.channels.is_empty());
        let key = svc.add(&add_req(OldVideos::All), &info(), list, &lister, &starter, 100).await.unwrap();
        let started = starter.started.lock().unwrap();
        assert_eq!(started.len(), 6);
        assert_eq!(started[5].1, "https://www.youtube.com/@x", "one job for the whole channel");
        drop(started);
        assert_eq!(read_seen(&svc.seen_path(&key)).len(), 8);
    }

    #[tokio::test]
    async fn add_rejects_the_201st_channel() {
        let (svc, _, _dir) = service("limit");
        svc.commit(|s| s.channels = (0..MAX_CHANNELS).map(|i| channel(&format!("k{i}"))).collect()).await;
        let err = svc.add(&add_req(OldVideos::OnlyNew), &info(), vec![], &FakeLister::default(), &FakeStarter::default(), 100).await.unwrap_err();
        assert_eq!(err, "limit");
    }

    #[tokio::test]
    async fn switching_shorts_on_marks_its_current_list_seen() {
        let (svc, _, _dir) = service("shorts");
        with_channels(&svc, &["a"]).await;
        let lister = FakeLister::default();
        *lister.tabs.lock().unwrap() = vec![entry("s1"), entry("s2")];
        svc.set("a", &ChannelPatch { shorts: Some(true), ..ChannelPatch::default() }, &lister).await;
        assert!(svc.channel("a").await.unwrap().shorts);
        assert_eq!(read_seen(&svc.seen_path("a")).len(), 2);
    }

    #[tokio::test]
    async fn download_events_move_the_row() {
        let (svc, _, _dir) = service("events");
        with_channels(&svc, &["a"]).await;
        let lister = FakeLister::default();
        lister.set("a", Ok(vec![entry("v1")]));
        svc.check_channel("a", &lister, &FakeStarter::default(), 5000).await.unwrap();
        svc.on_download_event("download:progress", &serde_json::json!({ "id": "job-1", "percent": 3 })).await;
        assert_eq!(svc.channel("a").await.unwrap().videos[0].state, VideoState::Downloading);
        svc.on_download_event("download:complete", &serde_json::json!({ "id": "job-1", "status": "completed" })).await;
        assert_eq!(svc.channel("a").await.unwrap().videos[0].state, VideoState::Done);
        svc.on_download_event("download:error", &serde_json::json!({ "id": "other", "error": "x" })).await;
        assert_eq!(svc.channel("a").await.unwrap().videos[0].state, VideoState::Done);
    }

    /// A short video can finish while the next entries are still being looked at, before its row
    /// (and job id) is written: the event must not be lost.
    #[tokio::test]
    async fn an_event_before_the_row_is_written_is_kept() {
        let (svc, _, _dir) = service("early");
        with_channels(&svc, &["a"]).await;
        let mut ch = svc.channel("a").await.unwrap();
        let starter = FakeStarter::default();
        let (rows, _, badge) = svc.queue_entries(&mut ch, &[entry("v1"), entry("v2")], &starter).await;
        svc.on_download_event("download:complete", &serde_json::json!({ "id": "job-1", "status": "completed" })).await;
        svc.on_download_event("download:error", &serde_json::json!({ "id": "job-2", "error": "boom" })).await;
        svc.apply(&ch, rows, &[], badge, None, false).await;
        let videos = svc.channel("a").await.unwrap().videos;
        let state_of = |id: &str| videos.iter().find(|r| r.id == id).unwrap().state.clone();
        assert_eq!(state_of("v1"), VideoState::Done);
        assert_eq!(state_of("v2"), VideoState::Error("boom".into()));
        // Someone else's job is not kept around.
        svc.on_download_event("download:complete", &serde_json::json!({ "id": "not-ours", "status": "completed" })).await;
        assert!(svc.early.lock().unwrap().is_empty());
    }

    /// A job that failed to spawn sends its error before its start returns the id: the row
    /// still ends as an error, not "Queued" until a restart.
    #[tokio::test]
    async fn a_job_over_before_its_start_returned_is_not_left_queued() {
        let (svc, _, _dir) = service("over-early");
        with_channels(&svc, &["a"]).await;
        let mut ch = svc.channel("a").await.unwrap();
        let starter = FakeStarter::default();
        starter.over.lock().unwrap().insert("job-1".into(), VideoState::Error("spawn failed".into()));
        let (rows, _, badge) = svc.queue_entries(&mut ch, &[entry("v1"), entry("v2")], &starter).await;
        svc.apply(&ch, rows, &[], badge, None, false).await;
        let videos = svc.channel("a").await.unwrap().videos;
        let state_of = |id: &str| videos.iter().find(|r| r.id == id).unwrap().state.clone();
        assert_eq!(state_of("v1"), VideoState::Error("spawn failed".into()));
        assert_eq!(state_of("v2"), VideoState::Queued);
    }

    #[test]
    fn only_row_changing_events_are_sent_to_the_follow_task() {
        for ch in ["download:complete", "download:error", "download:progress", "download:status"] {
            assert!(is_follow_relevant(ch), "{ch}");
        }
        assert!(!is_follow_relevant("download:log") && !is_follow_relevant("download:title"));
    }

    #[test]
    fn restart_turns_running_rows_into_interrupted() {
        let mut ch = channel("a");
        ch.videos = vec![
            VideoRow { state: VideoState::Queued, ..crate::follow::model::tests::row("q", VideoState::Queued) },
            crate::follow::model::tests::row("d", VideoState::Downloading),
            crate::follow::model::tests::row("ok", VideoState::Done),
        ];
        let mut state = FollowState { channels: vec![ch], ..FollowState::default() };
        normalize_after_restart(&mut state);
        let states: Vec<_> = state.channels[0].videos.iter().map(|r| r.state.clone()).collect();
        assert_eq!(states, vec![VideoState::Error(ERR_INTERRUPTED.into()), VideoState::Error(ERR_INTERRUPTED.into()), VideoState::Done]);
    }

    #[test]
    fn channel_urls_compare_across_tabs() {
        assert_eq!(normalize_channel_url("https://www.youtube.com/@X/videos/"), normalize_channel_url("https://www.youtube.com/@x"));
        assert_ne!(normalize_channel_url("https://www.youtube.com/@x"), normalize_channel_url("https://www.youtube.com/@y"));
        assert_eq!(normalize_channel_url("https://vimeo.com/Someone/"), "https://vimeo.com/someone");
    }
}
