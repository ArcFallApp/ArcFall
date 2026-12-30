// Download state model: the collections (`active`, `paused`, `queue`, `held`, `logs`, `meta`)
// owned exclusively by the actor in `manager.rs`. This module is data model + CRUD only — no
// orchestration. Deciding *what should happen* on pause/resume/cancel (spawning/killing
// processes, scheduling metadata retries, deciding when to pull the next queued job) lives in
// `process_supervisor.rs` and the actor loop itself.
//
// Two different kinds of value live here — read this before using `meta`/`DownloadMeta`:
//
// 1. `active`/`paused` maps hold the RUNTIME WORKING OBJECT of a started job (`DownloadMeta`):
//    the job, its args, the child pid, pause/kill flags, run start time, output candidates.
//
// 2. `meta` holds a PUBLIC STATUS SNAPSHOT per job (`DownloadStatus`) — it accumulates partial
//    patches over the job's lifetime (title, thumb, status, progress, error, path, ...). It never
//    contains the job, args or child — it is what gets sent to the renderer, not the runtime
//    object.
//
// Keeping these distinct avoids a `meta` map whose values carry runtime state the frontend has no
// business seeing.
//
// The title-merge logic (preferring a resolved title over an "unknownish" placeholder) is NOT
// here — it belongs to the actor, not the state container; `get_meta`/`set_meta` are plain
// get/set. The metadata retry schedule is likewise the actor's, so `DownloadJob` carries only the
// static job-definition fields.

use crate::settings::model::{
    AudioFormat, AudioQuality, CookieBrowser, Fixup, Fragments, IpVersion, ProfileSettings, RecodeTarget, RemuxTarget, Retries,
    SleepRequests, SleepSubtitles, SponsorCategory, SubConvert,
};
use std::collections::{HashMap, VecDeque};

/// Ring-buffer log cap per job; the store enforces it.
pub const DEFAULT_MAX_LOG_LINES: usize = 2000;

/// Static job definition, built when a download is queued.
#[derive(Debug, Clone, PartialEq)]
pub struct DownloadJob {
    pub id: String,
    pub url: String,
    pub quality: String,
    pub format: String,
    pub output_dir: String,
    pub title: String,
    pub output_template: Option<String>,
    /// The profile settings frozen when the download was queued (Ayarlar ekranı).
    pub options: DownloadOptions,
}

/// What a profile changes about the yt-dlp command. `Default` is what ArcFall did before profiles
/// carried settings.
#[derive(Debug, Clone, PartialEq)]
pub struct DownloadOptions {
    pub audio_only: bool,
    pub audio_format: AudioFormat,
    pub write_subs: bool,
    pub sub_langs: String,
    pub embed_subs: bool,
    pub embed_thumbnail: bool,
    pub embed_metadata: bool,
    // Advanced level (Ayarlar 2. aşama), frozen at click time like the rest.
    pub audio_quality: AudioQuality,
    pub audio_language: String,
    /// "TV'de oynasın" (args_builder `tv_applies` says when it takes effect).
    pub tv_playable: bool,
    pub remux_video: RemuxTarget,
    pub recode_video: RecodeTarget,
    pub restrict_filenames: bool,
    pub overwrite: bool,
    pub auto_subs: bool,
    pub convert_subs: SubConvert,
    pub embed_chapters: bool,
    pub split_chapters: bool,
    pub write_thumbnail: bool,
    pub write_description: bool,
    pub video_password: String,
    pub cookie_file: Option<String>,
    /// Frozen like the rest; only "Retry with cookies" changes it on a frozen copy.
    pub browser_cookies: Option<CookieBrowser>,
    pub rate_limit: String,
    pub retries: Retries,
    pub concurrent_fragments: Fragments,
    pub sponsor_block: bool,
    pub sponsor_block_remove: Vec<SponsorCategory>,
    pub sponsor_block_mark: Vec<SponsorCategory>,
    pub use_archive: bool,
    pub archive_file: Option<String>,
    pub proxy: String,
    pub username: String,
    pub password: String,
    /// The format the user chose in the format window (Format sor); `None` = the profile decides.
    pub format_override: Option<FormatOverride>,
    /// "Choose parts": the chapters/time ranges to download, each as its own file; `None` = the whole video.
    pub sections: Option<SectionsChoice>,
    // Expert level (Ayarlar 3a).
    pub format_sort: String,
    pub mtime: bool,
    pub sleep_subtitles: SleepSubtitles,
    pub write_info_json: bool,
    pub fixup: Fixup,
    pub no_part: bool,
    pub keep_fragments: bool,
    pub abort_on_unavailable_fragment: bool,
    pub sponsor_block_api: String,
    pub ip_version: IpVersion,
    pub user_agent: String,
    pub sleep_requests: SleepRequests,
    pub verbose: bool,
    // Expert level (Ayarlar 3b-2); `headers` is filled from secrets.json like the passwords.
    pub no_check_certificates: bool,
    pub exec_before: String,
    pub exec_after: String,
    pub raw_args: String,
    pub extractor_args: String,
    pub postprocessor_args: String,
    pub headers: String,
    /// "Try without downloading": not a profile setting; set only from the start payload's
    /// `dryRun: true` and kept by Restart. Adds `--simulate`, drops the archive.
    pub dry_run: bool,
}

/// A format picked in the format window, frozen with the job so Restart and "copy command line"
/// keep it. `format_id` passed `metadata_service::valid_format_override`; `container` is the
/// result extension the UI predicted (`[a-z0-9]{1,5}`), used only for the thumbnail rule.
#[derive(Debug, Clone, PartialEq)]
pub struct FormatOverride {
    pub format_id: String,
    /// The window's "convert anyway" switch: the profile's recode/remux runs only when it is on.
    pub convert: bool,
    pub container: String,
    /// No video stream was chosen: like an audio-only profile, subtitles are not embedded.
    pub audio_only: bool,
}

/// One part chosen in the parts window: a chapter (by its title, with its times) or a time range.
/// Checked by `download_commands::parse_sections`: finite, `start >= 0`, `end > start` or `None` (to the end).
#[derive(Debug, Clone, PartialEq)]
pub struct SectionItem {
    pub title: Option<String>,
    pub start: f64,
    pub end: Option<f64>,
}

/// The parts of a "Choose parts" job, frozen with it so Restart downloads the same parts.
#[derive(Debug, Clone, PartialEq)]
pub struct SectionsChoice {
    pub items: Vec<SectionItem>,
    /// "Exact cut (slow)": `--force-keyframes-at-cuts`.
    pub exact: bool,
}

impl SectionsChoice {
    /// The parts' total length in seconds; `None` when a part runs to an unknown end.
    pub fn total_secs(&self) -> Option<f64> {
        self.items.iter().map(|i| i.end.map(|end| end - i.start)).sum()
    }
}

impl Default for DownloadOptions {
    fn default() -> Self {
        Self::from_profile(&ProfileSettings::default())
    }
}

impl DownloadOptions {
    pub fn from_profile(p: &ProfileSettings) -> Self {
        Self {
            audio_only: p.audio_only,
            audio_format: p.audio_format,
            write_subs: p.write_subs,
            sub_langs: p.sub_langs.clone(),
            embed_subs: p.embed_subs,
            embed_thumbnail: p.embed_thumbnail,
            embed_metadata: p.embed_metadata,
            audio_quality: p.audio_quality,
            audio_language: p.audio_language.clone(),
            tv_playable: p.tv_playable,
            remux_video: p.remux_video,
            recode_video: p.recode_video,
            restrict_filenames: p.restrict_filenames,
            overwrite: p.overwrite,
            auto_subs: p.auto_subs,
            convert_subs: p.convert_subs,
            embed_chapters: p.embed_chapters,
            split_chapters: p.split_chapters,
            write_thumbnail: p.write_thumbnail,
            write_description: p.write_description,
            video_password: p.video_password.clone(),
            cookie_file: p.cookie_file.clone(),
            browser_cookies: p.browser_cookies(),
            rate_limit: p.rate_limit.clone(),
            retries: p.retries,
            concurrent_fragments: p.concurrent_fragments,
            sponsor_block: p.sponsor_block,
            sponsor_block_remove: p.sponsor_block_remove.clone(),
            sponsor_block_mark: p.sponsor_block_mark.clone(),
            use_archive: p.use_archive,
            archive_file: p.archive_file.clone(),
            proxy: p.proxy.clone(),
            username: p.username.clone(),
            password: p.password.clone(),
            format_override: None,
            sections: None,
            format_sort: p.format_sort.clone(),
            mtime: p.mtime,
            sleep_subtitles: p.sleep_subtitles,
            write_info_json: p.write_info_json,
            fixup: p.fixup,
            no_part: p.no_part,
            keep_fragments: p.keep_fragments,
            abort_on_unavailable_fragment: p.abort_on_unavailable_fragment,
            sponsor_block_api: p.sponsor_block_api.clone(),
            ip_version: p.ip_version,
            user_agent: p.user_agent.clone(),
            sleep_requests: p.sleep_requests,
            verbose: p.verbose,
            no_check_certificates: p.no_check_certificates,
            exec_before: p.exec_before.clone(),
            exec_after: p.exec_after.clone(),
            raw_args: p.raw_args.clone(),
            extractor_args: p.extractor_args.clone(),
            postprocessor_args: p.postprocessor_args.clone(),
            headers: p.headers.clone(),
            dry_run: false,
        }
    }
}

/// One entry recorded while sniffing yt-dlp's stdout for the eventual output file path
/// (`output_resolver::record_output_candidate`).
#[derive(Debug, Clone, PartialEq)]
pub struct OutputCandidate {
    pub path: String,
    pub kind: String,
    /// Milliseconds since epoch, when the hint was (last) seen.
    pub seen_at: i64,
}

/// Runtime working object for an in-flight or paused download — the value type of both `active`
/// and `paused`, built when a job's process is started.
#[derive(Debug, Clone, PartialEq)]
pub struct DownloadMeta {
    pub job: DownloadJob,
    pub safe_title: String,
    pub args: Vec<String>,
    /// The child process's OS pid, once known — `None` before spawn / after the process has
    /// exited. The process handle itself is owned by `process_supervisor.rs`, so this struct
    /// stays `Clone`.
    pub child_pid: Option<u32>,
    pub killed: bool,
    pub paused: bool,
    pub stopping_for_pause: bool,
    pub done: bool,
    pub meta_refresh_requested: bool,
    /// Milliseconds since epoch, when the process was last (re)started.
    /// `None` before the process has ever been (re)started.
    pub run_started_at: Option<i64>,
    pub output_candidates: Vec<OutputCandidate>,
}

/// One entry in the `queue`: a new job, or a paused download requeued because
/// `max_concurrent` is already reached (`resume_meta` set).
#[derive(Debug, Clone, PartialEq)]
pub struct QueuedJob {
    pub job: DownloadJob,
    pub safe_title: String,
    /// Present when this entry represents a paused download being requeued rather than a brand
    /// new job.
    pub resume_meta: Option<DownloadMeta>,
}

/// Public status snapshot — the value type of `meta`. Every field is optional because it is
/// built up out of partial patches over the job's lifetime rather than constructed fully formed;
/// a freshly queued job's very first snapshot, for instance, only sets a handful of these.
/// See the module doc comment.
#[derive(Debug, Clone, PartialEq, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadStatus {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quality: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_dir: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumb: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paused: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub eta: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_size: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elapsed: Option<String>,
    /// `"archive"` when the video was skipped because the download archive already lists it: the
    /// card is completed but has no file.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skipped: Option<String>,
    /// `true` for a "Try without downloading" job (no file; no notification). Absent otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dry_run: Option<bool>,
    /// `true` when the finished file may not play on a TV (see `tv_check`). Absent otherwise; a
    /// page that reloads reads it back from here.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tv_warn: Option<bool>,
}

/// The state container itself: the collections plus the CRUD-level operations the actor calls
/// into instead of reaching into the maps directly.
#[derive(Debug)]
pub struct DownloadStore {
    pub active: HashMap<String, DownloadMeta>,
    pub paused: HashMap<String, DownloadMeta>,
    pub queue: VecDeque<QueuedJob>,
    /// Queued jobs the user paused before they started — see `hold`.
    pub held: HashMap<String, QueuedJob>,
    pub logs: HashMap<String, Vec<String>>,
    pub meta: HashMap<String, DownloadStatus>,
    max_log_lines: usize,
}

impl Default for DownloadStore {
    fn default() -> Self {
        Self::new()
    }
}

impl DownloadStore {
    /// A store with the default log cap (`DEFAULT_MAX_LOG_LINES`).
    pub fn new() -> Self {
        Self::with_max_log_lines(DEFAULT_MAX_LOG_LINES)
    }

    /// A store with a custom log cap.
    pub fn with_max_log_lines(max_log_lines: usize) -> Self {
        Self {
            active: HashMap::new(),
            paused: HashMap::new(),
            queue: VecDeque::new(),
            held: HashMap::new(),
            logs: HashMap::new(),
            meta: HashMap::new(),
            max_log_lines,
        }
    }

    // ---- logs ----------------------------------------------------------------------------
    // Per-job logs.

    /// Appends one line to `id`'s log, then trims from the front if that pushed the buffer past
    /// `max_log_lines`
    /// exactly: one line is pushed per call, and if
    /// that leaves the buffer over the limit, exactly the excess is dropped from the oldest end
    /// (not trimmed down to some smaller size, not a full reset).
    pub fn push_log(&mut self, id: &str, line: impl Into<String>) {
        let entry = self.logs.entry(id.to_string()).or_default();
        entry.push(line.into());
        if entry.len() > self.max_log_lines {
            let excess = entry.len() - self.max_log_lines;
            entry.drain(0..excess);
        }
    }

    /// A defensive copy, empty
    /// `Vec` for an unknown id rather than `None`.
    pub fn get_logs(&self, id: &str) -> Vec<String> {
        self.logs.get(id).cloned().unwrap_or_default()
    }

    // ---- meta (public status snapshot) ----------------------------------------------------
    // Status snapshots — plain get/set,
    // no merge logic (see module doc comment).

    pub fn get_meta(&self, id: &str) -> Option<&DownloadStatus> {
        self.meta.get(id)
    }

    pub fn set_meta(&mut self, id: &str, value: DownloadStatus) {
        self.meta.insert(id.to_string(), value);
    }

    // ---- active -----------------------------------------------------------------------------

    pub fn insert_active(&mut self, id: impl Into<String>, meta: DownloadMeta) -> Option<DownloadMeta> {
        self.active.insert(id.into(), meta)
    }

    pub fn remove_active(&mut self, id: &str) -> Option<DownloadMeta> {
        self.active.remove(id)
    }

    pub fn get_active(&self, id: &str) -> Option<&DownloadMeta> {
        self.active.get(id)
    }

    pub fn get_active_mut(&mut self, id: &str) -> Option<&mut DownloadMeta> {
        self.active.get_mut(id)
    }

    pub fn has_active(&self, id: &str) -> bool {
        self.active.contains_key(id)
    }

    /// Ids of every running job (graceful quit stops them all).
    pub fn active_ids(&self) -> Vec<String> {
        self.active.keys().cloned().collect()
    }

    /// How many jobs are running.
    pub fn active_len(&self) -> usize {
        self.active.len()
    }

    // ---- paused -----------------------------------------------------------------------------

    #[cfg(test)]
    pub fn insert_paused(&mut self, id: impl Into<String>, meta: DownloadMeta) -> Option<DownloadMeta> {
        self.paused.insert(id.into(), meta)
    }

    pub fn remove_paused(&mut self, id: &str) -> Option<DownloadMeta> {
        self.paused.remove(id)
    }

    pub fn get_paused(&self, id: &str) -> Option<&DownloadMeta> {
        self.paused.get(id)
    }

    pub fn has_paused(&self, id: &str) -> bool {
        self.paused.contains_key(id)
    }

    // ---- moving between active/paused ------------------------------------------------------
    // A move always pairs a removal from one map with an insert into the other; these two methods
    // do both at once instead of leaving callers to coordinate two separate calls.

    /// Pausing: moves a job from `active` to `paused`. Returns `false` (no-op) if `id` was
    /// not in `active`.
    pub fn move_active_to_paused(&mut self, id: &str) -> bool {
        match self.active.remove(id) {
            Some(meta) => {
                self.paused.insert(id.to_string(), meta);
                true
            }
            None => false,
        }
    }

    /// Resuming: moves a job from `paused` to `active`. Returns `false` (no-op) if `id` was
    /// not in `paused`.
    #[cfg(test)]
    pub fn move_paused_to_active(&mut self, id: &str) -> bool {
        match self.paused.remove(id) {
            Some(meta) => {
                self.active.insert(id.to_string(), meta);
                true
            }
            None => false,
        }
    }

    // ---- queue ------------------------------------------------------------------------------

    /// Enqueues at the
    /// back, for a brand new job when `max_concurrent` jobs are already running.
    pub fn push_queue(&mut self, job: QueuedJob) {
        self.queue.push_back(job);
    }

    /// Enqueues at the front, used when resuming a paused download can't start immediately.
    pub fn push_front_queue(&mut self, job: QueuedJob) {
        self.queue.push_front(job);
    }

    /// Dequeues the
    /// next job to start.
    pub fn pop_front_queue(&mut self) -> Option<QueuedJob> {
        self.queue.pop_front()
    }

    /// The first queued job `pred` accepts, taken out; the others keep their order. The start
    /// gate uses it: while it is closed only "start now" jobs may leave the queue.
    pub fn pop_front_queue_where(&mut self, pred: impl Fn(&str) -> bool) -> Option<QueuedJob> {
        let pos = self.queue.iter().position(|entry| pred(&entry.job.id))?;
        self.queue.remove(pos)
    }

    #[cfg(test)]
    pub fn queue_len(&self) -> usize {
        self.queue.len()
    }

    pub fn queue_contains(&self, id: &str) -> bool {
        self.queue.iter().any(|entry| entry.job.id == id)
    }

    /// Used when cancelling a paused or still-queued download: removes (at most) one entry
    /// matching `id` and hands back the removed entry, or `None` if `id` was never queued.
    pub fn remove_from_queue(&mut self, id: &str) -> Option<QueuedJob> {
        let pos = self.queue.iter().position(|entry| entry.job.id == id)?;
        self.queue.remove(pos)
    }

    // ---- held ------------------------------------------------------------------------------
    // A job the user paused before it had a process (still queued, or
    // still resolving metadata). It waits here, outside the queue, so a freed slot never starts
    // it; resuming puts it back in line.

    pub fn hold(&mut self, job: QueuedJob) {
        self.held.insert(job.job.id.clone(), job);
    }

    pub fn take_held(&mut self, id: &str) -> Option<QueuedJob> {
        self.held.remove(id)
    }

    pub fn has_held(&self, id: &str) -> bool {
        self.held.contains_key(id)
    }

    // ---- forget ----------------------------------------------------------------------------
    // The renderer removed a card, so its status snapshot and log go.
    // A job still running, paused, queued or held is refused and nothing is dropped.

    pub fn forget(&mut self, id: &str) -> bool {
        if self.has_active(id) || self.has_paused(id) || self.queue_contains(id) || self.has_held(id) {
            return false;
        }
        self.meta.remove(id);
        self.logs.remove(id);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn download_status_serializes_camel_case_and_omits_absent_fields() {
        // This is the `meta` the renderer gets from `getLogs`/`getDownloadMeta`: only the keys a
        // patch has set, in camelCase.
        let status = DownloadStatus {
            id: Some("j1".into()),
            output_dir: Some("C:/out".into()),
            total_size: Some("10MB".into()),
            percent: Some(42.0),
            ..Default::default()
        };
        assert_eq!(
            serde_json::to_value(&status).unwrap(),
            serde_json::json!({ "id": "j1", "outputDir": "C:/out", "totalSize": "10MB", "percent": 42.0 })
        );
    }

    fn sample_job(id: &str) -> DownloadJob {
        DownloadJob {
            id: id.to_string(),
            url: format!("https://example.com/{id}"),
            quality: "720p".to_string(),
            format: "mp4".to_string(),
            output_dir: "/tmp/arcfall".to_string(),
            title: "~".to_string(),
            output_template: None,
            options: DownloadOptions::default(),
        }
    }

    fn sample_meta(id: &str) -> DownloadMeta {
        DownloadMeta {
            job: sample_job(id),
            safe_title: format!("safe-{id}"),
            args: vec!["--newline".to_string()],
            child_pid: Some(1234),
            killed: false,
            paused: false,
            stopping_for_pause: false,
            done: false,
            meta_refresh_requested: false,
            run_started_at: Some(1_000),
            output_candidates: Vec::new(),
        }
    }

    // ---- push_log ring-buffer trim --------------------------------------------------------

    #[test]
    fn push_log_accumulates_lines_under_the_limit() {
        let mut store = DownloadStore::new();
        store.push_log("job-1", "line-a");
        store.push_log("job-1", "line-b");
        assert_eq!(store.get_logs("job-1"), vec!["line-a", "line-b"]);
    }

    #[test]
    fn push_log_keeps_exactly_max_log_lines_when_exceeded() {
        let mut store = DownloadStore::with_max_log_lines(5);
        for i in 0..7 {
            store.push_log("job-1", format!("line-{i}"));
        }
        let logs = store.get_logs("job-1");
        assert_eq!(logs.len(), 5, "must be trimmed down to exactly the max");
    }

    #[test]
    fn push_log_drops_oldest_lines_first_and_preserves_order() {
        let mut store = DownloadStore::with_max_log_lines(5);
        for i in 0..7 {
            store.push_log("job-1", format!("line-{i}"));
        }
        // Pushed line-0..line-6 (7 lines) into a 5-line buffer: oldest two (line-0, line-1) are
        // evicted, leaving line-2..line-6 in original order.
        let logs = store.get_logs("job-1");
        assert_eq!(
            logs,
            vec!["line-2", "line-3", "line-4", "line-5", "line-6"]
        );
    }

    #[test]
    fn push_log_at_the_default_2000_line_cap_drops_exactly_the_oldest_one_per_overflow() {
        let mut store = DownloadStore::new();
        for i in 0..2001 {
            store.push_log("job-1", format!("line-{i}"));
        }
        let logs = store.get_logs("job-1");
        assert_eq!(logs.len(), DEFAULT_MAX_LOG_LINES);
        assert_eq!(logs.first().unwrap(), "line-1", "line-0 should have been evicted");
        assert_eq!(logs.last().unwrap(), "line-2000");
    }

    #[test]
    fn push_log_keeps_separate_buffers_per_id() {
        let mut store = DownloadStore::new();
        store.push_log("job-1", "a");
        store.push_log("job-2", "b");
        assert_eq!(store.get_logs("job-1"), vec!["a"]);
        assert_eq!(store.get_logs("job-2"), vec!["b"]);
    }

    #[test]
    fn get_logs_for_unknown_id_is_an_empty_vec() {
        let store = DownloadStore::new();
        assert_eq!(store.get_logs("nope"), Vec::<String>::new());
    }

    // ---- meta (status snapshot) get/set ----------------------------------------------------

    #[test]
    fn get_meta_for_unknown_id_is_none() {
        let store = DownloadStore::new();
        assert_eq!(store.get_meta("nope"), None);
    }

    #[test]
    fn set_meta_then_get_meta_round_trips() {
        let mut store = DownloadStore::new();
        let status = DownloadStatus {
            id: Some("job-1".to_string()),
            title: Some("Some Video".to_string()),
            status: Some("downloading".to_string()),
            percent: Some(42.0),
            ..Default::default()
        };
        store.set_meta("job-1", status.clone());
        assert_eq!(store.get_meta("job-1"), Some(&status));
    }

    #[test]
    fn set_meta_overwrites_rather_than_merges() {
        // set_meta is a plain insert — no merge logic (patch-merge semantics belong to the
        // actor/orchestration layer, not this state container).
        let mut store = DownloadStore::new();
        store.set_meta(
            "job-1",
            DownloadStatus {
                title: Some("First Title".to_string()),
                percent: Some(10.0),
                ..Default::default()
            },
        );
        store.set_meta(
            "job-1",
            DownloadStatus {
                percent: Some(20.0),
                ..Default::default()
            },
        );
        let meta = store.get_meta("job-1").unwrap();
        assert_eq!(meta.percent, Some(20.0));
        assert_eq!(meta.title, None, "second set_meta fully replaces, it does not merge");
    }

    // ---- active/paused CRUD ----------------------------------------------------------------

    #[test]
    fn insert_and_get_active() {
        let mut store = DownloadStore::new();
        store.insert_active("job-1", sample_meta("job-1"));
        assert!(store.has_active("job-1"));
        assert_eq!(store.active_len(), 1);
        assert_eq!(store.get_active("job-1").unwrap().job.id, "job-1");
    }

    #[test]
    fn remove_active_returns_the_removed_entry_and_clears_it() {
        let mut store = DownloadStore::new();
        store.insert_active("job-1", sample_meta("job-1"));
        let removed = store.remove_active("job-1");
        assert!(removed.is_some());
        assert!(!store.has_active("job-1"));
        assert_eq!(store.active_len(), 0);
    }

    #[test]
    fn remove_active_for_unknown_id_is_none() {
        let mut store = DownloadStore::new();
        assert_eq!(store.remove_active("nope"), None);
    }

    #[test]
    fn insert_active_returns_previous_value_like_map_set() {
        let mut store = DownloadStore::new();
        assert_eq!(store.insert_active("job-1", sample_meta("job-1")), None);
        let mut replacement = sample_meta("job-1");
        replacement.killed = true;
        let previous = store.insert_active("job-1", replacement);
        assert!(previous.is_some());
        assert!(!previous.unwrap().killed);
        assert!(store.get_active("job-1").unwrap().killed);
    }

    // ---- move between active/paused --------------------------------------------------------

    #[test]
    fn move_active_to_paused_relocates_the_entry() {
        let mut store = DownloadStore::new();
        store.insert_active("job-1", sample_meta("job-1"));
        assert!(store.move_active_to_paused("job-1"));
        assert!(!store.has_active("job-1"));
        assert!(store.has_paused("job-1"));
        assert_eq!(store.get_paused("job-1").unwrap().job.id, "job-1");
    }

    #[test]
    fn move_active_to_paused_is_a_noop_when_not_active() {
        let mut store = DownloadStore::new();
        assert!(!store.move_active_to_paused("nope"));
        assert!(!store.has_paused("nope"));
    }

    #[test]
    fn move_paused_to_active_relocates_the_entry() {
        let mut store = DownloadStore::new();
        store.insert_paused("job-1", sample_meta("job-1"));
        assert!(store.move_paused_to_active("job-1"));
        assert!(!store.has_paused("job-1"));
        assert!(store.has_active("job-1"));
    }

    #[test]
    fn move_paused_to_active_is_a_noop_when_not_paused() {
        let mut store = DownloadStore::new();
        assert!(!store.move_paused_to_active("nope"));
        assert!(!store.has_active("nope"));
    }

    #[test]
    fn round_trip_active_to_paused_and_back_preserves_the_meta() {
        let mut store = DownloadStore::new();
        let mut meta = sample_meta("job-1");
        meta.paused = true;
        store.insert_active("job-1", meta.clone());
        store.move_active_to_paused("job-1");
        store.move_paused_to_active("job-1");
        assert_eq!(store.get_active("job-1"), Some(&meta));
    }

    // ---- queue CRUD -------------------------------------------------------------------------

    fn sample_queued(id: &str) -> QueuedJob {
        QueuedJob {
            job: sample_job(id),
            safe_title: format!("safe-{id}"),
            resume_meta: None,
        }
    }

    #[test]
    fn push_and_pop_front_queue_is_fifo() {
        let mut store = DownloadStore::new();
        store.push_queue(sample_queued("job-1"));
        store.push_queue(sample_queued("job-2"));
        assert_eq!(store.queue_len(), 2);
        assert_eq!(store.pop_front_queue().unwrap().job.id, "job-1");
        assert_eq!(store.pop_front_queue().unwrap().job.id, "job-2");
        assert!(store.pop_front_queue().is_none());
    }

    #[test]
    fn push_front_queue_jumps_the_line() {
        let mut store = DownloadStore::new();
        store.push_queue(sample_queued("job-1"));
        store.push_front_queue(sample_queued("job-2"));
        assert_eq!(store.pop_front_queue().unwrap().job.id, "job-2");
        assert_eq!(store.pop_front_queue().unwrap().job.id, "job-1");
    }

    #[test]
    fn queue_contains_reflects_membership() {
        let mut store = DownloadStore::new();
        assert!(!store.queue_contains("job-1"));
        store.push_queue(sample_queued("job-1"));
        assert!(store.queue_contains("job-1"));
    }

    #[test]
    fn remove_from_queue_removes_only_the_matching_entry_and_preserves_order() {
        let mut store = DownloadStore::new();
        store.push_queue(sample_queued("job-1"));
        store.push_queue(sample_queued("job-2"));
        store.push_queue(sample_queued("job-3"));

        let removed = store.remove_from_queue("job-2");
        assert_eq!(removed.unwrap().job.id, "job-2");
        assert_eq!(store.queue_len(), 2);
        assert!(!store.queue_contains("job-2"));

        // Order of the remaining entries is preserved.
        assert_eq!(store.pop_front_queue().unwrap().job.id, "job-1");
        assert_eq!(store.pop_front_queue().unwrap().job.id, "job-3");
    }

    #[test]
    fn remove_from_queue_for_unknown_id_is_none_and_leaves_queue_untouched() {
        let mut store = DownloadStore::new();
        store.push_queue(sample_queued("job-1"));
        assert_eq!(store.remove_from_queue("nope"), None);
        assert_eq!(store.queue_len(), 1);
    }

    #[test]
    fn queued_job_can_carry_a_resume_meta_for_requeued_paused_downloads() {
        let mut queued = sample_queued("job-1");
        queued.resume_meta = Some(sample_meta("job-1"));
        let mut store = DownloadStore::new();
        store.push_queue(queued);
        let popped = store.pop_front_queue().unwrap();
        assert!(popped.resume_meta.is_some());
    }
    // ---- forget (a card the user removed) --------------------------------------------------

    #[test]
    fn forget_drops_meta_and_logs_of_a_finished_job() {
        let mut store = DownloadStore::new();
        store.push_log("job-1", "line");
        store.set_meta("job-1", DownloadStatus::default());
        assert!(store.forget("job-1"));
        assert!(store.get_meta("job-1").is_none());
        assert!(store.get_logs("job-1").is_empty());
        assert!(!store.logs.contains_key("job-1"));
    }

    #[test]
    fn forget_refuses_an_active_queued_paused_or_held_job() {
        let mut store = DownloadStore::new();
        store.insert_active("a", sample_meta("a"));
        store.push_queue(sample_queued("q"));
        store.insert_paused("p", sample_meta("p"));
        store.hold(sample_queued("h"));
        for id in ["a", "q", "p", "h"] {
            store.set_meta(id, DownloadStatus::default());
            store.push_log(id, "line");
            assert!(!store.forget(id), "{id} must be refused");
            assert!(store.get_meta(id).is_some(), "{id} meta must stay");
            assert_eq!(store.get_logs(id).len(), 1, "{id} logs must stay");
        }
    }

    #[test]
    fn pop_front_queue_where_skips_unmatched_and_keeps_order() {
        let mut store = DownloadStore::new();
        for id in ["a", "b", "c", "d"] {
            store.push_queue(sample_queued(id));
        }
        assert_eq!(store.pop_front_queue_where(|id| id == "c" || id == "d").unwrap().job.id, "c");
        assert!(store.pop_front_queue_where(|id| id == "z").is_none());
        let rest: Vec<_> = store.queue.iter().map(|q| q.job.id.clone()).collect();
        assert_eq!(rest, vec!["a", "b", "d"]);
    }
}
