// Download manager actor.
//
// All download state (active jobs, paused jobs, the queue, logs and metadata) lives inside ONE
// tokio task (the "actor") that owns it exclusively. Wrapping those maps in `Arc<Mutex<...>>`
// would trade "obviously safe" for "safe only if every lock is ordered correctly". Instead every
// other part of the app (the Tauri commands, the process supervisor, background metadata pulls)
// talks to the actor only by sending a `DownloadCommand` over an `mpsc` channel and, where it
// needs an answer, awaiting it on a per-command `oneshot` channel. No download state is ever
// shared or locked.
//
// `QueueDownload` replies to its caller right after the synchronous placeholder-status setup
// instead of waiting for the metadata pull (up to 10 s): the actor handles one command at a time,
// so blocking there would stall every other download's cancel/pause/resume. The metadata pull,
// and the queue-vs-start decision that depends on it, run in a spawned background task that
// reports back with `DownloadCommand::MetadataPulled` — the same pattern
// `process_supervisor.rs::wire_process` uses for `LineReceived`/`ProcessExited`.
//
// Outbound, the actor sends `DownloadEvent`s over a second `mpsc` channel, so it can be driven
// and asserted against in tests without a Tauri `AppHandle`. The "lifecycle" section below
// `start_job` handles lines, process exit, cancel/pause/resume, queue scheduling and the
// metadata retry cascade. All actor state lives in one `Actor` struct that only `run_actor`'s
// task ever touches.

use std::collections::{HashMap, HashSet};

use serde::Serialize;
use serde_json::json;
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

use super::args_builder::{build_args, network_args};
use super::metadata_service::{
    self, build_display_title, fallback_title_from_url, fetch_metadata_with_timeout, get_youtube_thumb,
    is_unknownish_title, pull_metadata, sanitize_title,
};
use super::output_resolver::{find_downloaded_file, is_archive_skip_line, record_output_candidate, run_videos};
use super::secret_mask::{mask_line, secret_values};
use super::process_supervisor::{spawn_process, stop_process_tree, wire_process};
use super::progress_parser::{format_bytes, parse_ffmpeg_time, parse_progress};
use super::state::{DownloadJob, DownloadMeta, DownloadOptions, DownloadStatus, DownloadStore, QueuedJob};

// ---------------------------------------------------------------------------------------------
// Command/response types.
// ---------------------------------------------------------------------------------------------

/// Payload for `QueueDownload`. No `title` field: a title sent by the page is never used (the
/// title always comes from the job's own metadata, so one download's title cannot bleed into
/// another's).
///
/// By the time this reaches `QueueDownload`, `output_dir` is an already-validated,
/// already-resolved absolute path and `output_template` (if present) is already-validated — that
/// validation happens one layer up, in the Tauri command layer
/// (`commands::download_commands`).
#[derive(Debug, Clone)]
pub struct StartDownloadPayload {
    pub id: Option<String>,
    pub url: String,
    pub format: String,
    pub quality: String,
    pub output_dir: String,
    pub output_template: Option<String>,
    /// The profile settings, frozen when the download was started.
    pub options: DownloadOptions,
    /// Title/uploader/thumbnail the format window already fetched: the job is built from them at
    /// once, with no metadata request (kept in the frozen copy, so a restart skips it too).
    pub prefetched: Option<metadata_service::Metadata>,
}

/// What `QueueDownload` keeps for a job until its metadata arrives and the real `DownloadJob` is
/// built: the parts of the payload that are not part of `DownloadStatus`.
#[derive(Debug, Clone, Default)]
struct PendingJobInput {
    output_template: Option<String>,
    options: DownloadOptions,
}

/// What `QueueDownload` replies with. `title` is always `"~"` at that moment: the reply comes
/// before the metadata pull (see this module's doc comment).
#[derive(Debug, Clone, PartialEq)]
pub struct DownloadJobResult {
    pub id: String,
    pub title: String,
    /// `false` when the id was still live and the existing job was returned instead.
    pub queued: bool,
}

/// A job's log lines, oldest first.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct LogsResponse {
    pub lines: Vec<String>,
}

/// One outbound event the actor wants broadcast to the frontend. `channel` is one of the
/// `download:*` event names (`status`, `log`, `error`, `progress`, `complete`, …) and is passed
/// straight to `app_handle.emit(channel, payload)`. `payload` is a `serde_json::Value` because each
/// call site sends only the fields that event needs; a fixed struct would either be wrong-shaped
/// somewhere or need every field optional anyway.
#[derive(Debug, Clone, PartialEq)]
pub struct DownloadEvent {
    pub channel: &'static str,
    pub payload: serde_json::Value,
}

/// Messages the actor task accepts. See the module doc comment above for why this exists as a
/// message-passing design rather than shared mutex state.
pub enum DownloadCommand {
    QueueDownload {
        payload: StartDownloadPayload,
        respond_to: oneshot::Sender<DownloadJobResult>,
    },
    /// Internal — sent by the background task spawned from `QueueDownload` once
    /// `metadata_service::pull_metadata` resolves (or fails/times out, in which case `fetched` is
    /// `None`). No `respond_to`: nothing awaits this, it is a fire-and-forget notification into
    /// the actor. Drives the rest of queueing: the title/thumb resolution and the queue-vs-start
    /// decision.
    MetadataPulled {
        id: String,
        fetched: Option<metadata_service::Metadata>,
    },
    Cancel {
        id: String,
        respond_to: oneshot::Sender<bool>,
    },
    Pause {
        id: String,
        respond_to: oneshot::Sender<bool>,
    },
    /// Graceful quit: stop every running process tree; replies with how many were stopped.
    StopAllProcesses {
        respond_to: oneshot::Sender<usize>,
    },
    /// Undoes `StopAllProcesses` when the app did not quit after all ("When done: Shut down"
    /// refused by the system): the queue may start jobs again.
    ResumeQueue {
        respond_to: oneshot::Sender<()>,
    },
    Resume {
        id: String,
        respond_to: oneshot::Sender<bool>,
    },
    GetMeta {
        id: String,
        respond_to: oneshot::Sender<Option<DownloadStatus>>,
    },
    GetLogs {
        id: String,
        respond_to: oneshot::Sender<LogsResponse>,
    },
    /// The renderer removed this job's card: drop its status and log (see `DownloadStore::forget`).
    Forget {
        id: String,
        respond_to: oneshot::Sender<bool>,
    },
    /// The "Simultaneous downloads" setting changed (clamped to 1–5).
    SetMaxConcurrent {
        n: usize,
        respond_to: oneshot::Sender<()>,
    },
    /// Whether any job is running or waiting to run (see `has_active_or_queued`).
    HasActiveOrQueued {
        respond_to: oneshot::Sender<bool>,
    },
    /// Internal — sent by `process_supervisor` when a spawned yt-dlp process exits.
    /// No `respond_to`: nothing awaits this, it is a fire-and-forget notification into the actor.
    ProcessExited {
        id: String,
        /// The exited process — events whose pid is not the job's current `child_pid` are stale.
        pid: u32,
        exit_code: Option<i32>,
    },
    /// Internal — the background `find_downloaded_file` lookup started on a zero exit
    /// code finished. Carries the (already removed from `active`) meta it was resolving for.
    OutputResolved {
        meta: DownloadMeta,
        final_path: Option<String>,
        /// "TV'de oynasın" was on and ffprobe says a TV may not play the file.
        tv_warn: bool,
    },
    /// Internal — 1.2s after a pause's kill, re-kill if the same process is still stopping
    ///.
    PauseKillFollowup {
        id: String,
        pid: u32,
    },
    /// Internal — `start_job`'s second-stage metadata fetch finished.
    StartFetchDone {
        id: String,
        fetched: Option<metadata_service::Metadata>,
        fallback_thumb: Option<String>,
    },
    /// Internal — a queued-job metadata retry timer fired.
    QueuedRetryDue {
        id: String,
        token: u64,
        fallback_thumb: Option<String>,
    },
    /// Internal — the queued-job retry's `pull_metadata` (8 s) finished.
    QueuedRetryFetched {
        id: String,
        status: Option<String>,
        fallback_thumb: Option<String>,
        fetched: Result<Option<metadata_service::Metadata>, String>,
    },
    /// Internal — an active-job metadata retry timer fired.
    ActiveRetryDue {
        id: String,
        token: u64,
        fallback_thumb: Option<String>,
    },
    /// Internal — the active-job retry's `pull_metadata` (6 s) finished.
    ActiveRetryFetched {
        id: String,
        fallback_thumb: Option<String>,
        fetched: Result<Option<metadata_service::Metadata>, String>,
    },
    /// The start schedule opened or closed the gate (`services/start_schedule.rs`).
    SetGate {
        open: bool,
        opens_at_ms: Option<i64>,
        /// Closing pauses the running jobs (the "pause at the end" box).
        pause_at_end: bool,
        respond_to: oneshot::Sender<()>,
    },
    /// "Start now" on a card: this job may start whatever the gate says.
    StartNow {
        id: String,
        respond_to: oneshot::Sender<bool>,
    },
    GetGate {
        respond_to: oneshot::Sender<GateView>,
    },
    /// An app update is waiting for the running jobs: while held, nothing new starts (queued jobs
    /// stay queued, nothing is cancelled). Releasing starts what fits, as the gate opening does.
    SetUpdateHold {
        hold: bool,
        respond_to: oneshot::Sender<()>,
    },
    /// How many jobs have a yt-dlp process (see `running_count`).
    RunningCount {
        respond_to: oneshot::Sender<usize>,
    },
    /// Internal — sent by `process_supervisor` for every non-empty line read from a spawned
    /// yt-dlp process's stdout/stderr. No `respond_to`: nothing awaits this, it is a
    /// fire-and-forget notification into the actor, which turns the line into progress/log/error
    /// updates (`handle_line`).
    LineReceived {
        id: String,
        /// The emitting process — see `ProcessExited::pid`.
        pid: u32,
        line: String,
        /// `true` when the line came from stderr — the actor keeps the last such line as the
        /// failure message for a non-zero exit.
        from_stderr: bool,
    },
}

/// The start gate as the renderer sees it: whether the queue may start, when it opens next, the
/// jobs allowed through anyway ("start now") and the jobs the schedule paused.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GateView {
    pub open: bool,
    pub opens_at_ms: Option<i64>,
    pub start_now: Vec<String>,
    pub schedule_paused: Vec<String>,
}

/// Sent whenever the `GateView` changes; payload = `GateView`.
pub const GATE_EVENT: &str = "download:gate";

/// Bounded so a runaway caller backpressures instead of growing memory unboundedly. 64 is a
/// generous margin over `max_concurrent` (at most 5) plus queued/administrative traffic.
const COMMAND_CHANNEL_CAPACITY: usize = 64;

/// Bounded the same way `COMMAND_CHANNEL_CAPACITY` is above — see its doc comment. Sized more
/// generously than the command channel since a single active download can emit many
/// `"download:log"`/`"download:progress"` events in quick succession; a full event
/// channel or a dropped receiver must never block or fail the actor (see `emit`'s doc comment
/// below), so this is a soft cushion, not a correctness requirement.
const EVENT_CHANNEL_CAPACITY: usize = 256;

/// The "Simultaneous downloads" app setting (1–5) defaults to this.
pub const DEFAULT_MAX_CONCURRENT: usize = 3;
const MIN_MAX_CONCURRENT: usize = 1;
const MAX_MAX_CONCURRENT: usize = 5;

/// Returned by `DownloadManagerHandle`'s methods when the actor task cannot be reached — either
/// the `mpsc::Sender::send` failed (the actor's receiver was dropped, meaning its task ended) or
/// a `oneshot::Receiver::await` failed (the actor dropped that command's `respond_to` sender
/// without ever replying, e.g. because it panicked mid-command). A panic in one match arm would
/// end the whole actor task — every subsequent call from every `DownloadManagerHandle` clone (and,
/// eventually, every Tauri command built on top of them) needs a `Result` to report that instead
/// of panicking itself. Deliberately a single variant — this establishes the *shape* of
/// fallibility, not a rich error taxonomy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActorError {
    /// The actor task was unreachable for this request, either because it had already terminated
    /// or because it dropped the reply channel without responding.
    ActorUnavailable,
}

impl std::fmt::Display for ActorError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ActorError::ActorUnavailable => write!(f, "download manager actor is unavailable"),
        }
    }
}

impl std::error::Error for ActorError {}

/// Handle to the download manager actor task. Cheap to clone (an `mpsc::Sender` clone under the
/// hood), so it can be handed to multiple Tauri commands / call sites; `main.rs` puts it in
/// managed state via `.manage(...)`.
#[derive(Clone)]
pub struct DownloadManagerHandle {
    sender: mpsc::Sender<DownloadCommand>,
}

impl DownloadManagerHandle {
    /// Spawns the actor task on Tauri's singleton async runtime (`tauri::async_runtime::spawn`)
    /// and returns a handle to talk to it, plus the receiving half of the actor's outbound event
    /// channel (`DownloadEvent`) — see this module's doc comment for why that's a separate
    /// channel from `DownloadCommand` rather than a direct `AppHandle::emit` call from inside the
    /// actor. The actor owns all download state exclusively; nothing outside its own task touches
    /// that state directly — see the module doc comment.
    pub fn new(max_concurrent: usize) -> (Self, mpsc::Receiver<DownloadEvent>) {
        let (sender, receiver) = mpsc::channel(COMMAND_CHANNEL_CAPACITY);
        let (events_tx, events_rx) = mpsc::channel(EVENT_CHANNEL_CAPACITY);
        // The actor keeps its own clone of `sender` so background tasks it spawns (the
        // `MetadataPulled` reporter, `process_supervisor::wire_process`) can talk back to it —
        // see `run_actor`'s doc comment.
        let actor_sender = sender.clone();
        tauri::async_runtime::spawn(run_actor(receiver, actor_sender, events_tx, max_concurrent));
        (Self { sender }, events_rx)
    }

    /// Queues a download for the actor to handle — see `run_actor`'s `QueueDownload` handling
    /// (and this module's doc comment): it replies immediately, the metadata pull + queue-vs-start
    /// decision happen in the background.
    ///
    /// Returns `Err(ActorError::ActorUnavailable)` if the actor task cannot be reached (see
    /// `ActorError`'s doc comment).
    pub async fn queue_download(&self, payload: StartDownloadPayload) -> Result<DownloadJobResult, ActorError> {
        self.request(|respond_to| DownloadCommand::QueueDownload { payload, respond_to })
            .await
    }

    /// Cancels a download by id (active, paused or queued). `Ok(false)` when the id matches none
    /// of them.
    ///
    /// Returns `Err(ActorError::ActorUnavailable)` if the actor task cannot be reached.
    pub async fn cancel_download(&self, id: impl Into<String>) -> Result<bool, ActorError> {
        let id = id.into();
        self.request(|respond_to| DownloadCommand::Cancel { id, respond_to })
            .await
    }

    /// Pauses a running download. `Ok(false)` if it isn't running or is already stopping.
    pub async fn pause_download(&self, id: impl Into<String>) -> Result<bool, ActorError> {
        let id = id.into();
        self.request(|respond_to| DownloadCommand::Pause { id, respond_to })
            .await
    }

    /// Applies a new "Simultaneous downloads" value. Raising it starts queued jobs right away;
    /// lowering it lets running jobs finish (they are never stopped for it).
    pub async fn set_max_concurrent(&self, n: usize) -> Result<(), ActorError> {
        self.request(|respond_to| DownloadCommand::SetMaxConcurrent { n, respond_to }).await
    }

    /// Graceful quit: stops every running yt-dlp tree (jobs kept as paused) and returns the count.
    pub async fn stop_all_processes(&self) -> Result<usize, ActorError> {
        self.request(|respond_to| DownloadCommand::StopAllProcesses { respond_to }).await
    }

    /// After `stop_all_processes` when the app keeps running: the queue starts jobs again.
    pub async fn resume_queue(&self) -> Result<(), ActorError> {
        self.request(|respond_to| DownloadCommand::ResumeQueue { respond_to }).await
    }

    /// Resumes a paused download (or requeues it at the front when no slot is free).
    pub async fn resume_download(&self, id: impl Into<String>) -> Result<bool, ActorError> {
        let id = id.into();
        self.request(|respond_to| DownloadCommand::Resume { id, respond_to })
            .await
    }

    /// Looks up a download's metadata — the public status snapshot (`state::DownloadStatus`)
    /// rather than the runtime `state::DownloadMeta` (which can carry a live process handle and
    /// has no business crossing this command boundary; see `state.rs`'s module doc comment for
    /// the full distinction).
    ///
    /// Returns `Err(ActorError::ActorUnavailable)` if the actor task cannot be reached.
    pub async fn get_meta(&self, id: impl Into<String>) -> Result<Option<DownloadStatus>, ActorError> {
        let id = id.into();
        self.request(|respond_to| DownloadCommand::GetMeta { id, respond_to })
            .await
    }

    /// Looks up a download's log lines.
    ///
    /// Returns `Err(ActorError::ActorUnavailable)` if the actor task cannot be reached.
    pub async fn get_logs(&self, id: impl Into<String>) -> Result<LogsResponse, ActorError> {
        let id = id.into();
        self.request(|respond_to| DownloadCommand::GetLogs { id, respond_to })
            .await
    }

    /// Drops a finished job's status and log once its card is gone. `false` (and nothing
    /// dropped) while the job is running, paused, queued or held.
    pub async fn forget_download(&self, id: impl Into<String>) -> Result<bool, ActorError> {
        let id = id.into();
        self.request(|respond_to| DownloadCommand::Forget { id, respond_to })
            .await
    }

    /// See `DownloadCommand::SetGate`.
    pub async fn set_gate(&self, open: bool, opens_at_ms: Option<i64>, pause_at_end: bool) -> Result<(), ActorError> {
        self.request(|respond_to| DownloadCommand::SetGate { open, opens_at_ms, pause_at_end, respond_to }).await
    }

    /// `set_gate` without waiting, for app setup (no async context there). Commands are handled
    /// in order, so it is in place before any download queued after it.
    pub fn set_gate_now(&self, open: bool, opens_at_ms: Option<i64>, pause_at_end: bool) {
        let (respond_to, _) = oneshot::channel();
        if let Err(err) = self.sender.try_send(DownloadCommand::SetGate { open, opens_at_ms, pause_at_end, respond_to }) {
            log::warn!("start gate not set at startup: {err}");
        }
    }

    /// See `DownloadCommand::StartNow`; `false` for a job that is not waiting anywhere.
    pub async fn start_now(&self, id: String) -> Result<bool, ActorError> {
        self.request(|respond_to| DownloadCommand::StartNow { id, respond_to }).await
    }

    pub async fn gate(&self) -> Result<GateView, ActorError> {
        self.request(|respond_to| DownloadCommand::GetGate { respond_to }).await
    }

    /// `true` while any job is running, queued, or still resolving its metadata (and so about to
    /// be queued or started). Paused and held jobs have no running process and do not count. A
    /// dependency install is refused while this is `true`.
    pub async fn has_active_or_queued(&self) -> Result<bool, ActorError> {
        self.request(|respond_to| DownloadCommand::HasActiveOrQueued { respond_to })
            .await
    }

    /// See `DownloadCommand::SetUpdateHold`.
    pub async fn set_update_hold(&self, hold: bool) -> Result<(), ActorError> {
        self.request(|respond_to| DownloadCommand::SetUpdateHold { hold, respond_to }).await
    }

    /// Jobs running or resolving their metadata; queued jobs are not counted (they may never
    /// start while the start schedule is closed).
    pub async fn running_count(&self) -> Result<usize, ActorError> {
        self.request(|respond_to| DownloadCommand::RunningCount { respond_to }).await
    }

    /// Test-only — notifies the actor that a spawned process exited (production code sends
    /// `DownloadCommand::ProcessExited` directly from `process_supervisor`). `ProcessExited` carries no
    /// `respond_to` (see `DownloadCommand`), so there is no reply to await — the only failure mode is the
    /// send itself, reported the same way as every other method rather than swallowed.
    #[cfg(test)]
    pub async fn notify_process_exited(&self, id: impl Into<String>, pid: u32, exit_code: Option<i32>) -> Result<(), ActorError> {
        let id = id.into();
        self.sender
            .send(DownloadCommand::ProcessExited { id, pid, exit_code })
            .await
            .map_err(|_| ActorError::ActorUnavailable)
    }

    /// Shared "send a command, await its oneshot reply" plumbing used by every request/response
    /// method above. Both failure modes described on `ActorError` map to
    /// `Err(ActorError::ActorUnavailable)` here rather than panicking, so a failure inside
    /// `run_actor` surfaces as a normal `Result` all the way up to whatever calls
    /// `DownloadManagerHandle`, instead of taking down the caller (and, eventually, a Tauri
    /// command) with it.
    async fn request<T>(
        &self,
        make_command: impl FnOnce(oneshot::Sender<T>) -> DownloadCommand,
    ) -> Result<T, ActorError> {
        let (respond_to, response) = oneshot::channel();
        self.sender
            .send(make_command(respond_to))
            .await
            .map_err(|_| ActorError::ActorUnavailable)?;
        response.await.map_err(|_| ActorError::ActorUnavailable)
    }
}

// ---------------------------------------------------------------------------------------------
// Actor-side helpers — the status title-merge (`update_meta_patch`), queueing and starting a job,
// and small shared plumbing (`emit`, `push_log_and_emit`, `status_event_payload`, `now_ms`).
// Free functions taking the `Actor` state explicitly; that state lives nowhere reachable except
// `run_actor`'s task (see the module doc comment).
// ---------------------------------------------------------------------------------------------

/// Patch to apply via `update_meta_patch`. Each field is `Option<Option<T>>`: the outer `None` means "not
/// present in this patch, leave the existing value untouched"; `Some(v)` means "this field IS present in the
/// patch, set it to `v`" (where `v` itself may be `None`, e.g. explicitly clearing `thumb` back to absent).
/// Built via the chainable setter methods below rather than struct-literal syntax, both for readability at
/// call sites and so adding a field later doesn't require touching every existing `MetaPatch::default()...`
/// call site.
#[derive(Debug, Clone, Default)]
struct MetaPatch {
    id: Option<Option<String>>,
    url: Option<Option<String>>,
    format: Option<Option<String>>,
    quality: Option<Option<String>>,
    output_dir: Option<Option<String>>,
    title: Option<Option<String>>,
    thumb: Option<Option<String>>,
    status: Option<Option<String>>,
    percent: Option<Option<f64>>,
    paused: Option<Option<bool>>,
    error: Option<Option<String>>,
    path: Option<Option<String>>,
    speed: Option<Option<String>>,
    eta: Option<Option<String>>,
    total_size: Option<Option<String>>,
    elapsed: Option<Option<String>>,
    skipped: Option<Option<String>>,
    dry_run: Option<Option<bool>>,
    tv_warn: Option<Option<bool>>,
}

impl MetaPatch {
    fn id(mut self, v: impl Into<String>) -> Self {
        self.id = Some(Some(v.into()));
        self
    }
    fn url(mut self, v: impl Into<String>) -> Self {
        self.url = Some(Some(v.into()));
        self
    }
    fn format(mut self, v: impl Into<String>) -> Self {
        self.format = Some(Some(v.into()));
        self
    }
    fn quality(mut self, v: impl Into<String>) -> Self {
        self.quality = Some(Some(v.into()));
        self
    }
    fn output_dir(mut self, v: impl Into<String>) -> Self {
        self.output_dir = Some(Some(v.into()));
        self
    }
    fn title(mut self, v: impl Into<String>) -> Self {
        self.title = Some(Some(v.into()));
        self
    }
    /// Unlike the other string setters, this takes `Option<String>` directly rather than
    /// `impl Into<String>` — `thumb` genuinely can be explicitly absent (no thumbnail found), and
    /// that's a real, meaningful patch value distinct
    /// from "thumb wasn't part of this patch at all".
    fn thumb(mut self, v: Option<String>) -> Self {
        self.thumb = Some(v);
        self
    }
    fn status(mut self, v: impl Into<String>) -> Self {
        self.status = Some(Some(v.into()));
        self
    }
    fn percent(mut self, v: f64) -> Self {
        self.percent = Some(Some(v));
        self
    }
    fn paused(mut self, v: bool) -> Self {
        self.paused = Some(Some(v));
        self
    }
    fn error(mut self, v: impl Into<String>) -> Self {
        self.error = Some(Some(v.into()));
        self
    }
    /// Marks a trial; a normal start clears the mark (a reused id is a new attempt).
    fn dry_run(mut self, on: bool) -> Self {
        self.dry_run = Some(on.then_some(true));
        self
    }
    /// Set on every completion: a new run without the warning clears an old one.
    fn tv_warn(mut self, on: bool) -> Self {
        self.tv_warn = Some(on.then_some(true));
        self
    }
    fn skipped(mut self, v: impl Into<String>) -> Self {
        self.skipped = Some(Some(v.into()));
        self
    }
    /// A restart of an archive-skipped card is a new attempt.
    fn clear_skipped(mut self) -> Self {
        self.skipped = Some(None);
        self
    }
    fn path(mut self, v: impl Into<String>) -> Self {
        self.path = Some(Some(v.into()));
        self
    }
    fn speed(mut self, v: impl Into<String>) -> Self {
        self.speed = Some(Some(v.into()));
        self
    }
    fn eta(mut self, v: impl Into<String>) -> Self {
        self.eta = Some(Some(v.into()));
        self
    }
    fn total_size(mut self, v: impl Into<String>) -> Self {
        self.total_size = Some(Some(v.into()));
        self
    }
    fn elapsed(mut self, v: impl Into<String>) -> Self {
        self.elapsed = Some(Some(v.into()));
        self
    }
}

/// A `download:error` payload. A trial says so (`"dryRun": true`): the windows and the OS
/// notification then need no status lookup to tell (the status may be gone by then).
fn error_payload(id: &str, error: &str, with_status: bool, dry_run: bool) -> serde_json::Value {
    let mut payload = json!({ "id": id, "error": error });
    if with_status {
        payload["status"] = json!("error");
    }
    if dry_run {
        payload["dryRun"] = json!(true);
    }
    payload
}

/// Applies `patch` on top of `store`'s current `DownloadStatus` for `id` (creating a fresh default one if
/// none exists yet), with the title-merge rule: every field in `patch` overwrites the existing value UNLESS
/// it's `title` — an incoming title only replaces the existing one when the incoming title is not
/// "unknownish" (`metadata_service::is_unknownish_title`) AND the existing title is unknownish
/// (`is_unknownish_title(None)`/`is_unknownish_title(Some(""))` are both `true`, so a missing title counts as
/// unknownish). Fields not present in `patch` (`MetaPatch`'s outer `None`) do NOT clear the existing value —
/// see `MetaPatch`'s doc comment.
///
/// Returns the merged `DownloadStatus` — callers use this both to persist the patch and to build the exact
/// broadcast payload for the corresponding `download:status` event (see `status_event_payload`).
fn update_meta_patch(store: &mut DownloadStore, id: &str, patch: MetaPatch) -> DownloadStatus {
    let mut next = store.get_meta(id).cloned().unwrap_or_default();

    if let Some(incoming_title) = patch.title.clone() {
        let existing_unknown = is_unknownish_title(next.title.as_deref());
        let incoming_unknown = is_unknownish_title(incoming_title.as_deref());
        if !incoming_unknown && existing_unknown {
            next.title = incoming_title;
        }
        // else: keep the existing title — `next.title` already holds it, nothing to do.
    }

    macro_rules! apply_field {
        ($field:ident) => {
            if let Some(value) = patch.$field {
                next.$field = value;
            }
        };
    }
    apply_field!(id);
    apply_field!(url);
    apply_field!(format);
    apply_field!(quality);
    apply_field!(output_dir);
    apply_field!(thumb);
    apply_field!(status);
    apply_field!(percent);
    apply_field!(paused);
    apply_field!(error);
    apply_field!(path);
    apply_field!(speed);
    apply_field!(eta);
    apply_field!(total_size);
    apply_field!(elapsed);
    apply_field!(skipped);
    apply_field!(dry_run);
    apply_field!(tv_warn);

    store.set_meta(id, next.clone());
    next
}

/// Send on the outbound event channel. Errors are ignored: a gone window never fails the
/// caller, so a dropped
/// receiver must not break the actor. A full channel is NOT dropped — `send().await` waits, which
/// briefly backpressures the actor; deliberate, since losing progress/status events would leave
/// the UI stale, and `main.rs`'s forwarder drains the channel continuously.
async fn emit(events: &mpsc::Sender<DownloadEvent>, channel: &'static str, payload: serde_json::Value) {
    let _ = events.send(DownloadEvent { channel, payload }).await;
}

/// Milliseconds since the Unix epoch.
/// `0` on any platform/clock error (should not happen in practice) rather than panicking, same
/// convention as `output_resolver.rs::mtime_ms`.
fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Appends `line` to `id`'s log AND emits it as a `"download:log"` event — `DownloadStore::
/// push_log` itself only appends to the in-memory ring buffer; the broadcast is a separate,
/// deliberate side effect at each call site. Shared by `start_job`'s log lines and by
/// `LineReceived`'s handling.
async fn push_log_and_emit(store: &mut DownloadStore, events: &mpsc::Sender<DownloadEvent>, id: &str, line: impl Into<String>) {
    let line = line.into();
    store.push_log(id, line.clone());
    emit(events, "download:log", json!({ "id": id, "line": line })).await;
}

/// Handles `DownloadCommand::QueueDownload` — the synchronous first half of queueing. Builds the placeholder
/// status, replies to the caller immediately (see this module's doc comment for why), then spawns the
/// background task that resolves metadata and reports back via `DownloadCommand::MetadataPulled`.
async fn handle_queue_download(
    a: &mut Actor,
    payload: StartDownloadPayload,
    respond_to: oneshot::Sender<DownloadJobResult>,
) {
    // The caller's id, else a fresh UUID.
    let id = payload
        .id
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| Uuid::new_v4().to_string());

    // A restart reuses the item's id. If that id is still live (resolving metadata, queued,
    // active or paused), starting it again would overwrite the running job's meta and orphan its
    // yt-dlp process, so the request is answered with the existing job instead.
    if is_live(a, &id) {
        let title = a.store.get_meta(&id).and_then(|m| m.title.clone()).unwrap_or_else(|| "~".to_string());
        let _ = respond_to.send(DownloadJobResult { id, title, queued: false });
        return;
    }

    // `output_dir` is already validated/resolved by the time it reaches here (Tauri command
    // layer), and the folder is created there too (`commands::download_commands::start_download`),
    // not here: a slow/unreachable network path must not stall the actor loop.

    // A thumbnail the format window already had wins.
    let derived_thumb = payload
        .prefetched
        .as_ref()
        .and_then(|m| m.thumb.clone())
        .or_else(|| get_youtube_thumb(&payload.url));
    let placeholder_title = payload
        .prefetched
        .as_ref()
        .and_then(|m| m.title.clone())
        .filter(|t| !is_unknownish_title(Some(t)))
        .map(|t| build_display_title(Some(&t), m_uploader(&payload.prefetched)))
        .unwrap_or_else(|| "~".to_string());

    // Defaults only for the empty string (a non-empty, even whitespace-only, string is kept).
    let format = if payload.format.is_empty() { "mp4".to_string() } else { payload.format.clone() };
    let quality = if payload.quality.is_empty() { "720p".to_string() } else { payload.quality.clone() };

    // Note: the broadcast is the RAW placeholder — NOT `update_meta_patch`'s merged return value. These can
    // genuinely differ: `"~"` is itself "unknownish", so `update_meta_patch`'s title-merge rule never
    // actually stores it into a fresh job's meta (see `update_meta_patch`'s doc comment) — but the broadcast
    // (and this command's own reply, below) must still show `"~"` as the momentary placeholder title. So the
    // emitted JSON is built from these same local values, not read back from the store after the patch is
    // applied.
    let placeholder_patch = MetaPatch::default()
        .id(id.clone())
        .url(payload.url.clone())
        .format(format.clone())
        .quality(quality.clone())
        .output_dir(payload.output_dir.clone())
        .title(placeholder_title.clone())
        .status("metadata")
        .percent(100.0)
        .paused(false)
        .thumb(derived_thumb.clone())
        .clear_skipped()
        .dry_run(payload.options.dry_run);
    update_meta_patch(&mut a.store, &id, placeholder_patch);
    let mut placeholder = json!({
        "id": id,
        "url": payload.url,
        "format": format,
        "quality": quality,
        "outputDir": payload.output_dir,
        "title": placeholder_title,
        "status": "metadata",
        "percent": 100.0,
        "paused": false,
        "thumb": derived_thumb,
    });
    if payload.options.dry_run {
        placeholder["dryRun"] = json!(true);
    }
    emit(&a.events, "download:status", placeholder).await;

    // Reply now (see module doc comment), rather than after `pull_metadata` resolves.
    // `title: "~"` is the unknown-title placeholder at this point.
    let _ = respond_to.send(DownloadJobResult { id: id.clone(), title: "~".to_string(), queued: true });

    // `output_template` isn't part of `DownloadStatus` (it's never broadcast), so it can't be
    // recovered from the store the way url/format/quality/output_dir can once `MetadataPulled`
    // arrives — it's stashed here, keyed by id, and consumed (removed) in `handle_metadata_pulled`
    // when the real `DownloadJob` is built.
    a.pending_job_inputs.insert(
        id.clone(),
        PendingJobInput { output_template: payload.output_template.clone(), options: payload.options.clone() },
    );

    // `pull_metadata` (10 s) runs in the background instead of blocking
    // this command's handling (see module doc comment). Whatever happens (success, failure,
    // timeout) is reported back as `Option<Metadata>`; an `Err` from `pull_metadata` (e.g. the URL
    // somehow fails `assert_valid_url`'s re-check) is treated the same as "nothing found".
    let url = payload.url.clone();
    let net = network_args(&payload.options);
    let sender = a.sender.clone();
    let bg_id = id.clone();
    let prefetched = payload.prefetched.clone();
    tokio::spawn(async move {
        // Sent from a task even when prefetched: the actor must not await its own channel.
        let fetched = match prefetched {
            Some(known) => Some(known),
            None => pull_metadata(&url, 10000, &net).await.ok().flatten(),
        };
        let _ = sender.send(DownloadCommand::MetadataPulled { id: bg_id, fetched }).await;
    });
}

fn m_uploader(m: &Option<metadata_service::Metadata>) -> Option<&str> {
    m.as_ref().and_then(|m| m.uploader.as_deref())
}

/// Whether `id` names a job that has not reached a terminal state yet.
fn is_live(a: &Actor, id: &str) -> bool {
    a.pending_job_inputs.contains_key(id)
        || a.store.has_active(id)
        || a.store.has_paused(id)
        || a.store.queue_contains(id)
        || a.store.has_held(id)
}

/// Handles `DownloadCommand::Forget`: a job that is not over (running, queued, held, or still
/// resolving its metadata, about to be queued) is refused.
fn handle_forget(a: &mut Actor, id: &str) -> bool {
    let forgotten = !is_live(a, id) && a.store.forget(id);
    if forgotten {
        a.start_now.remove(id);
        a.schedule_paused.retain(|p| p != id);
    }
    forgotten
}

/// Whether the start gate lets `id` start now.
fn may_start(a: &Actor, id: &str) -> bool {
    !a.update_hold && (a.gate_open || a.start_now.contains(id))
}

fn gate_view(a: &Actor) -> GateView {
    let mut start_now: Vec<String> = a.start_now.iter().cloned().collect();
    start_now.sort();
    GateView { open: a.gate_open, opens_at_ms: a.opens_at_ms, start_now, schedule_paused: a.schedule_paused.clone() }
}

/// Sends `GATE_EVENT` when the view changed since the last one sent.
async fn sync_gate(a: &mut Actor) {
    let view = gate_view(a);
    if view != a.last_gate_view {
        a.last_gate_view = view.clone();
        emit(&a.events, GATE_EVENT, serde_json::to_value(&view).unwrap_or_default()).await;
    }
}

/// See `DownloadManagerHandle::has_active_or_queued`. A job resolving its metadata has a yt-dlp
/// metadata process running and is about to be queued or started.
fn has_active_or_queued(a: &Actor) -> bool {
    a.store.active_len() > 0 || !a.store.queue.is_empty() || !a.pending_job_inputs.is_empty()
}

/// See `DownloadManagerHandle::running_count`.
fn running_count(a: &Actor) -> usize {
    a.store.active_len() + a.pending_job_inputs.len()
}

/// See `DownloadCommand::SetUpdateHold`.
async fn handle_set_update_hold(a: &mut Actor, hold: bool) {
    let was = a.update_hold;
    a.update_hold = hold;
    if was && !hold {
        start_next_from_queue(a).await;
    }
}

/// Handles `DownloadCommand::MetadataPulled` — the rest of queueing: title/thumb resolution from the fetched
/// metadata, then the queue-vs-start decision.
async fn handle_metadata_pulled(
    a: &mut Actor,
    id: String,
    fetched: Option<metadata_service::Metadata>,
) {
    // Defensive: the job could theoretically have been removed between `QueueDownload` and this
    // background task reporting back (e.g. a future cancel-from-queue path). Shouldn't happen
    // today (nothing removes a `meta` entry yet), but no-op rather than panic/insert garbage if it
    // ever does.
    let Some(existing) = a.store.get_meta(&id).cloned() else {
        a.pending_job_inputs.remove(&id);
        return;
    };
    // Cancelled while resolving: `cancel_inactive` already dropped the pending entry and announced
    // the cancellation, so there is nothing left to start.
    if !a.pending_job_inputs.contains_key(&id) {
        return;
    }

    // `payload.title` is always absent per `handle_queue_download`'s note, so this
    // simplifies to `fetched.title ?? "~"`.
    let base_title = fetched.as_ref().and_then(|m| m.title.clone()).unwrap_or_else(|| "~".to_string());
    let base_uploader = fetched.as_ref().and_then(|m| m.uploader.clone()).unwrap_or_default();
    let display_title = build_display_title(Some(&base_title), Some(&base_uploader));
    let fallback_display = if is_unknownish_title(Some(&display_title)) {
        fallback_title_from_url(existing.url.as_deref().unwrap_or_default())
    } else {
        display_title.clone()
    };

    // The fetched thumb, else the derived one. `existing.thumb` already holds
    // the derived thumb — it was set verbatim by `handle_queue_download`'s placeholder patch and
    // nothing has touched it since.
    let resolved_thumb = fetched
        .as_ref()
        .and_then(|m| m.thumb.clone())
        .filter(|s| !s.is_empty())
        .or_else(|| existing.thumb.clone());

    // The file-safe title.
    let safe_title = sanitize_title(if is_unknownish_title(Some(&fallback_display)) {
        "arcfall-download"
    } else {
        &fallback_display
    });

    // Url/quality/format/outputDir are unchanged carry-overs from the placeholder
    // patch `handle_queue_download` applied — safe to read back from `existing`.
    let input = a.pending_job_inputs.remove(&id).unwrap_or_default();
    let job = DownloadJob {
        id: id.clone(),
        url: existing.url.clone().unwrap_or_default(),
        quality: existing.quality.clone().unwrap_or_default(),
        format: existing.format.clone().unwrap_or_default(),
        output_dir: existing.output_dir.clone().unwrap_or_default(),
        title: fallback_display.clone(),
        output_template: input.output_template,
        options: input.options,
    };

    // As with the placeholder in `handle_queue_download`, the emitted JSON is built
    // from these same local values rather than read
    // back from `update_meta_patch`'s return value — see that function's call site comment above
    // for why those can differ.
    let initial_patch = MetaPatch::default()
        .id(job.id.clone())
        .url(job.url.clone())
        .format(job.format.clone())
        .quality(job.quality.clone())
        .output_dir(job.output_dir.clone())
        .title(fallback_display.clone())
        .thumb(resolved_thumb.clone())
        .status("metadata")
        .percent(100.0)
        .paused(false);
    update_meta_patch(&mut a.store, &id, initial_patch);
    emit(
        &a.events,
        "download:status",
        json!({
            "id": job.id,
            "url": job.url,
            "format": job.format,
            "quality": job.quality,
            "outputDir": job.output_dir,
            "title": fallback_display,
            "thumb": resolved_thumb,
            "status": "metadata",
            "percent": 100.0,
            "paused": false,
        }),
    )
    .await;

    // A stream that is live now or has not started yet is refused, not recorded: the card ends
    // in the error state like any failed download, so "Retry" works once the stream is over.
    if let Some(state) = fetched.as_ref().and_then(|m| m.live.as_ref()) {
        let msg = metadata_service::live_refusal(state);
        a.pause_on_arrival.remove(&id);
        update_meta_patch(&mut a.store, &id, MetaPatch::default().id(id.clone()).error(msg.clone()).status("error"));
        emit(&a.events, "download:error", error_payload(&id, &msg, true, job.options.dry_run)).await;
        forget_retry(a, &id);
        return;
    }

    // The fetched display title was unknownish, so a background
    // metadata retry cascade is armed for this job.
    let needs_meta_retry = is_unknownish_title(Some(&display_title));
    if needs_meta_retry {
        a.meta_retries.insert(
            id.clone(),
            MetaRetry {
                url: job.url.clone(),
                net: network_args(&job.options),
                start_time: now_ms(),
                next_delay: 2000,
                max_ms: 60000,
                timer_token: None,
            },
        );
    }

    // Paused while resolving: hold it rather than queue or start it.
    if a.pause_on_arrival.remove(&id) {
        a.store.hold(QueuedJob { job: job.clone(), safe_title, resume_meta: None });
        update_meta_patch(&mut a.store, &id, MetaPatch::default().id(id.clone()).status("paused").paused(true));
        emit(&a.events, "download:status", json!({ "id": id, "status": "paused", "paused": true })).await;
        return;
    }

    // A closed start gate queues it too (the card says when it starts).
    if a.store.active_len() >= a.max_concurrent || !may_start(a, &id) {
        a.store.push_queue(QueuedJob { job: job.clone(), safe_title, resume_meta: None });
        if needs_meta_retry {
            schedule_queued_retry(a, &id, resolved_thumb.clone()).await;
        }

        let queued_patch = MetaPatch::default()
            .id(job.id.clone())
            .url(job.url.clone())
            .format(job.format.clone())
            .quality(job.quality.clone())
            .output_dir(job.output_dir.clone())
            .title(fallback_display.clone())
            .thumb(resolved_thumb.clone())
            .status("queued")
            .percent(0.0)
            .paused(false);
        update_meta_patch(&mut a.store, &id, queued_patch);
        emit(
            &a.events,
            "download:status",
            json!({
                "id": job.id,
                "url": job.url,
                "format": job.format,
                "quality": job.quality,
                "outputDir": job.output_dir,
                "title": fallback_display,
                "thumb": resolved_thumb,
                "status": "queued",
                "percent": 0.0,
                "paused": false,
            }),
        )
        .await;
    } else {
        if !start_job(a, job, safe_title).await {
            // The job errored before its process existed, so no `ProcessExited` will ever free
            // its slot — move the queue along here.
            start_next_from_queue(a).await;
            return;
        }
        // After a direct start, any armed retry timer is dropped and the retry window
        // restarts from now.
        if let Some(retry) = a.meta_retries.get_mut(&id) {
            if retry.timer_token.take().is_some() {
                retry.next_delay = retry.next_delay.max(500);
            }
            retry.start_time = now_ms();
        }
    }
}

/// Starts a job's yt-dlp process, including the retry-timer cleanup and the second-stage
/// `fetch_metadata_with_timeout`.
/// Returns `false` when yt-dlp could not be started (the job is then marked errored); the caller
/// must move on to the next queued job.
async fn start_job(
    a: &mut Actor,
    job: DownloadJob,
    safe_title: String,
) -> bool {
    // A queued-retry timer must not keep running once the job starts.
    clear_retry(a, &job.id);
    a.stream_percent.remove(&job.id); // a restart reusing the id starts from zero
    a.section_secs.remove(&job.id);
    a.stream_bytes.remove(&job.id);
    a.archive_skipped.remove(&job.id);

    // `build_args` returning `Result` only exists because `with_yt_dlp_url_arg` inside it can fail on a genuinely
    // malformed URL — by this point that should already be impossible (the URL was already
    // validated once via `pull_metadata`'s `assert_valid_url`, and upstream, in the command
    // layer). Handled defensively rather than `.unwrap()`.
    let build_result = match build_args(&job, &safe_title) {
        Ok(result) => result,
        Err(err) => {
            update_meta_patch(&mut a.store, &job.id, MetaPatch::default().id(job.id.clone()).error(err.clone()).status("error"));
            emit(&a.events, "download:error", error_payload(&job.id, &err, true, job.options.dry_run)).await;
            forget_retry(a, &job.id);
            return false;
        }
    };

    let (child, cookie_copy) = match spawn_process(&job, &build_result.args) {
        Ok(spawned) => spawned,
        Err(err) => {
            update_meta_patch(&mut a.store, &job.id, MetaPatch::default().id(job.id.clone()).error(err.clone()).status("error"));
            emit(&a.events, "download:error", error_payload(&job.id, &err, true, job.options.dry_run)).await;
            forget_retry(a, &job.id);
            return false;
        }
    };

    let meta = DownloadMeta {
        job: job.clone(),
        safe_title,
        args: build_result.args.clone(),
        child_pid: child.id(),
        killed: false,
        paused: false,
        stopping_for_pause: false,
        done: false,
        meta_refresh_requested: false,
        run_started_at: Some(now_ms()),
        output_candidates: Vec::new(),
    };

    a.store.remove_paused(&job.id);
    a.store.insert_active(job.id.clone(), meta);

    // Second-stage metadata fetch for a job that starts with an unknownish title. The
    // result comes back as `StartFetchDone`; see `handle_start_fetch_done`.
    if is_unknownish_title(Some(&job.title)) {
        let fallback_thumb = a
            .store
            .get_meta(&job.id)
            .and_then(|m| m.thumb.clone())
            .or_else(|| get_youtube_thumb(&job.url));
        let sender = a.sender.clone();
        let (id, url, net) = (job.id.clone(), job.url.clone(), network_args(&job.options));
        tokio::spawn(async move {
            let fetched = fetch_metadata_with_timeout(&url, 6000, &net).await.ok().flatten();
            let _ = sender.send(DownloadCommand::StartFetchDone { id, fetched, fallback_thumb }).await;
        });
    }

    push_log_and_emit(&mut a.store, &a.events, &job.id, format!("ArcFall Version: {}", env!("CARGO_PKG_VERSION"))).await;
    push_log_and_emit(
        &mut a.store,
        &a.events,
        &job.id,
        format!("System Information: {} {}", std::env::consts::OS, std::env::consts::ARCH),
    )
    .await;
    for line in argument_log_lines(&build_result.args) {
        push_log_and_emit(&mut a.store, &a.events, &job.id, line).await;
    }
    push_log_and_emit(&mut a.store, &a.events, &job.id, "----").await;
    push_log_and_emit(&mut a.store, &a.events, &job.id, "").await;

    // Wiring the process is spawned rather than awaited inline — `wire_process`
    // only resolves once the whole download finishes, and awaiting it here would block the actor
    // loop for the entire download's duration (same reasoning as the `MetadataPulled` background
    // task above).
    tokio::spawn(wire_process(job.id.clone(), child, cookie_copy, a.sender.clone()));

    // As with the placeholder broadcasts above, this is built from `job`'s
    // own fields directly, not read back from
    // `update_meta_patch`'s return value.
    let start_patch = MetaPatch::default()
        .id(job.id.clone())
        .status("started")
        .url(job.url.clone())
        .format(job.format.clone())
        .quality(job.quality.clone())
        .output_dir(job.output_dir.clone())
        .title(job.title.clone())
        .paused(false)
        .percent(0.0);
    update_meta_patch(&mut a.store, &job.id, start_patch);
    emit(
        &a.events,
        "download:status",
        json!({
            "id": job.id,
            "status": "started",
            "url": job.url,
            "format": job.format,
            "quality": job.quality,
            "outputDir": job.output_dir,
            "title": job.title,
            "paused": false,
            "percent": 0.0,
        }),
    )
    .await;
    true
}

// ---------------------------------------------------------------------------------------------
// Lifecycle: line handling, process exit, cancel/pause/resume, queue scheduling and
// the metadata retry cascade.
// ---------------------------------------------------------------------------------------------

/// A job's metadata retry state. Every armed timer carries a fresh `token`, and a `*RetryDue`
/// command whose token no longer matches `timer_token` is simply dropped — `clear_retry` is
/// "forget the token".
#[derive(Debug, Clone, PartialEq)]
struct MetaRetry {
    url: String,
    /// The job's login/network options, so retried metadata requests reach the video too.
    net: Vec<String>,
    start_time: i64,
    next_delay: u64,
    max_ms: i64,
    timer_token: Option<u64>,
}

/// The job log's command lines, with the video password and proxy credentials masked (the log is
/// shown on screen and can be copied).
fn argument_log_lines(args: &[String]) -> Vec<String> {
    let shown = super::args_builder::redact_args(args);
    let mut lines = vec![format!("Using yt-dlp Command: yt-dlp {}", shown.join(" ")), String::new(), "Arguments:".to_string()];
    lines.extend(shown.iter().map(|arg| format!("  {arg}")));
    lines
}

/// Everything the actor task owns. Still never shared: it lives only inside `run_actor`'s task.
/// `pending_job_inputs`, `meta_retries` and `last_stderr` are per-job side state that has no
/// place on `DownloadStore`'s public shapes.
struct Actor {
    store: DownloadStore,
    events: mpsc::Sender<DownloadEvent>,
    /// The actor's own sender clone, for background tasks to report back over.
    sender: mpsc::Sender<DownloadCommand>,
    pending_job_inputs: HashMap<String, PendingJobInput>,
    /// Jobs paused while their metadata was still resolving: held instead of queued/started once
    /// `MetadataPulled` arrives. Always a subset of `pending_job_inputs`' keys.
    pause_on_arrival: HashSet<String>,
    /// Highest percent reported for the stream a running job is downloading now (progress never
    /// goes backwards within a stream).
    stream_percent: HashMap<String, u32>,
    /// A part job's progress: seconds of the finished parts, the current part's seconds, and the
    /// last percent sent (it never goes back).
    section_secs: HashMap<String, (f64, f64, u32)>,
    /// Per job: bytes of the streams already finished, and the size of the current one. A merged
    /// download (video, then audio) shows their sum, not the last stream alone.
    stream_bytes: HashMap<String, (f64, Option<f64>)>,
    /// Running jobs whose video the download archive already lists (yt-dlp said so).
    archive_skipped: HashSet<String>,
    meta_retries: HashMap<String, MetaRetry>,
    /// Last stderr line per running job — the failure message on a non-zero exit.
    last_stderr: HashMap<String, String>,
    /// Last `ERROR:` line per running job: with `--verbose` yt-dlp prints a traceback after it,
    /// so it wins over `last_stderr` on a non-zero exit.
    last_error_line: HashMap<String, String>,
    /// The secrets a running job's lines are masked with, worked out once per run (keyed by the
    /// run's pid: a restart may send other ones).
    line_secrets: HashMap<String, (u32, Vec<String>)>,
    next_token: u64,
    /// Set by `StopAllProcesses`: the app is quitting, so nothing new may start from the queue.
    shutting_down: bool,
    /// How many jobs may run at once (the "Simultaneous downloads" setting).
    max_concurrent: usize,
    /// The start schedule's gate: while closed, only `start_now` jobs may start.
    gate_open: bool,
    opens_at_ms: Option<i64>,
    /// Jobs the user let through the closed gate; kept until the card goes away (`Forget`).
    start_now: HashSet<String>,
    /// Running jobs the gate paused when it closed, in order: they go first when it opens.
    schedule_paused: Vec<String>,
    /// The last `GateView` sent, so an unchanged one is not sent again.
    last_gate_view: GateView,
    /// An app update is waiting for the running jobs: nothing new starts (`SetUpdateHold`).
    update_hold: bool,
}

impl Actor {
    fn new(sender: mpsc::Sender<DownloadCommand>, events: mpsc::Sender<DownloadEvent>) -> Self {
        Self {
            store: DownloadStore::new(),
            events,
            sender,
            pending_job_inputs: HashMap::new(),
            pause_on_arrival: HashSet::new(),
            stream_percent: HashMap::new(),
            section_secs: HashMap::new(),
            stream_bytes: HashMap::new(),
            archive_skipped: HashSet::new(),
            meta_retries: HashMap::new(),
            last_stderr: HashMap::new(),
            last_error_line: HashMap::new(),
            line_secrets: HashMap::new(),
            next_token: 0,
            shutting_down: false,
            max_concurrent: DEFAULT_MAX_CONCURRENT,
            gate_open: true,
            update_hold: false,
            opens_at_ms: None,
            start_now: HashSet::new(),
            schedule_paused: Vec::new(),
            last_gate_view: GateView { open: true, opens_at_ms: None, start_now: Vec::new(), schedule_paused: Vec::new() },
        }
    }
}

/// Builds a JSON object from `(key, value)` pairs, skipping `None`s.
fn json_obj(fields: Vec<(&str, Option<serde_json::Value>)>) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    for (key, value) in fields {
        if let Some(value) = value {
            map.insert(key.to_string(), value);
        }
    }
    serde_json::Value::Object(map)
}

fn non_empty(v: Option<String>) -> Option<String> {
    v.filter(|s| !s.is_empty())
}

fn clear_retry(a: &mut Actor, id: &str) {
    if let Some(retry) = a.meta_retries.get_mut(id) {
        retry.timer_token = None;
    }
}

/// Drops `id`'s retry state for good, once the job has left every map (finished, failed,
/// cancelled). A dropped entry also disarms any pending timer (its handler finds no entry and returns).
fn forget_retry(a: &mut Actor, id: &str) {
    a.meta_retries.remove(id);
}

/// Arms a retry timer for `id`, firing `make(token)` back into the actor after `next_delay` ms.
fn arm_timer(a: &mut Actor, id: &str, make: impl FnOnce(u64) -> DownloadCommand + Send + 'static) {
    let Some(retry) = a.meta_retries.get_mut(id) else {
        return;
    };
    a.next_token += 1;
    let token = a.next_token;
    retry.timer_token = Some(token);
    let delay = retry.next_delay;
    let sender = a.sender.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
        let _ = sender.send(make(token)).await;
    });
}

/// `true` (and the token is consumed) only if `token` is still the armed one for `id`.
fn take_due_token(a: &mut Actor, id: &str, token: u64) -> bool {
    match a.meta_retries.get_mut(id) {
        Some(retry) if retry.timer_token == Some(token) => {
            retry.timer_token = None;
            true
        }
        _ => false,
    }
}

/// Active-or-paused meta for `id` (a retry may find its job moved to `paused` by the time it
/// runs).
fn running_meta_mut<'s>(store: &'s mut DownloadStore, id: &str) -> Option<&'s mut DownloadMeta> {
    if store.active.contains_key(id) {
        store.active.get_mut(id)
    } else {
        store.paused.get_mut(id)
    }
}

static ERROR_RE: once_cell::sync::Lazy<regex::Regex> =
    once_cell::sync::Lazy::new(|| regex::Regex::new(r"(?i)^ERROR[:\s]").unwrap());
static ERROR_PREFIX_RE: once_cell::sync::Lazy<regex::Regex> =
    once_cell::sync::Lazy::new(|| regex::Regex::new(r"(?i)^ERROR[:\s]*").unwrap());
static DESTINATION_RE: once_cell::sync::Lazy<regex::Regex> =
    once_cell::sync::Lazy::new(|| regex::Regex::new(r"(?i)^\[download\]\s+Destination:").unwrap());

/// `--verbose` output: shown in the terminal view, never read for files or the archive.
fn is_debug_line(line: &str) -> bool {
    line.trim_start().starts_with("[debug]")
}

/// A Python traceback's lines (its header, indented frames, `File "…"` lines): never the card's
/// error text.
fn is_traceback_line(line: &str) -> bool {
    line.starts_with("Traceback (most recent call last):")
        || line.starts_with(char::is_whitespace)
        || line.starts_with("File \"")
}

/// Stores a running job's progress and sends it to the window (`download:progress`).
#[allow(clippy::too_many_arguments)]
async fn emit_progress(a: &mut Actor, id: &str, job: &DownloadJob, percent: u32, speed: &str, eta: &str, total_size: &str, elapsed: &str) {
    let patch = MetaPatch::default()
        .id(job.id.clone())
        .status("downloading")
        .url(job.url.clone())
        .format(job.format.clone())
        .quality(job.quality.clone())
        .output_dir(job.output_dir.clone())
        .paused(false)
        .percent(f64::from(percent))
        .speed(speed.to_string())
        .eta(eta.to_string())
        .total_size(total_size.to_string())
        .elapsed(elapsed.to_string());
    update_meta_patch(&mut a.store, id, patch);
    emit(
        &a.events,
        "download:progress",
        json!({
            "id": job.id,
            "status": "downloading",
            "url": job.url,
            "format": job.format,
            "quality": job.quality,
            "outputDir": job.output_dir,
            "paused": false,
            "percent": percent,
            "speed": speed,
            "eta": eta,
            "totalSize": total_size,
            "elapsed": elapsed,
        }),
    )
    .await;
}

/// Handles one output line: log, progress, errors, output candidates, and the last stderr line.
async fn handle_line(a: &mut Actor, id: String, pid: u32, line: String, from_stderr: bool) {
    let now = now_ms();
    let Some(meta) = a.store.get_active_mut(&id) else {
        return;
    };
    if meta.child_pid != Some(pid) {
        return; // a previous run of a reused id
    }
    // Parsing (progress, file names, archive) reads yt-dlp's own line: a password that is a
    // number or a word of the title must not break it. Only what leaves the actor — the log
    // ring, events and error text (which reach main.log) — is the masked copy.
    if a.line_secrets.get(&id).map(|(run, _)| *run) != Some(pid) {
        a.line_secrets.insert(id.clone(), (pid, secret_values(&meta.job.options)));
    }
    let masked = mask_line(&line, &a.line_secrets[&id].1);
    let debug = is_debug_line(&line);
    if from_stderr && !debug && !is_traceback_line(&line) {
        a.last_stderr.insert(id.clone(), masked.clone());
    }
    if ERROR_RE.is_match(&line) {
        a.last_error_line.insert(id.clone(), masked.clone());
    }
    if meta.done || meta.killed {
        return;
    }
    let output_dir = meta.job.output_dir.clone();
    // An archive line names no file; a quoted title in it must not become a candidate. A
    // `[debug]` line quotes the arguments (paths, the archive file) and is neither.
    if !debug {
        if is_archive_skip_line(&line) {
            a.archive_skipped.insert(id.clone());
        } else {
            record_output_candidate(&mut meta.output_candidates, &output_dir, &line, now);
        }
    }
    let job = meta.job.clone();
    // A new destination is a new stream (video, then audio): its progress starts over.
    if DESTINATION_RE.is_match(&line) {
        a.stream_percent.remove(&id);
        let entry = a.stream_bytes.entry(id.clone()).or_insert((0.0, None));
        entry.0 += entry.1.take().unwrap_or(0.0);
    }

    // A part job: yt-dlp hands each part to ffmpeg, so the percent comes from ffmpeg's `time=`
    // over the parts' total length. Its progress-template line comes once, at a part's end (100%):
    // not used. Each part starts with a Destination line and its own time from zero.
    if let Some(sections) = &job.options.sections {
        let entry = a.section_secs.entry(id.clone()).or_insert((0.0, 0.0, 0));
        if DESTINATION_RE.is_match(&line) {
            entry.0 += entry.1;
            entry.1 = 0.0;
        } else if let Some(t) = parse_ffmpeg_time(&line) {
            entry.1 = entry.1.max(t);
            let Some(total) = sections.total_secs().filter(|t| *t > 0.0) else { return };
            let raw = ((entry.0 + entry.1) / total * 100.0).floor().clamp(0.0, 99.0) as u32;
            entry.2 = entry.2.max(raw);
            let percent = entry.2;
            emit_progress(a, &id, &job, percent, "~", "~", "~", "~").await;
            return;
        } else if parse_progress(&line).is_some() {
            return;
        }
    }

    if let Some(mut progress) = parse_progress(&line) {
        // Fragmented DASH grows its size estimate as it goes, so the raw percent can dip
        // (48 → 47 → 48); within one stream it only ever moves forward.
        let floor = a.stream_percent.get(&id).copied().unwrap_or(0);
        progress.percent = progress.percent.max(floor);
        a.stream_percent.insert(id.clone(), progress.percent);
        let entry = a.stream_bytes.entry(id.clone()).or_insert((0.0, None));
        if progress.total_bytes.is_some() {
            entry.1 = progress.total_bytes;
        }
        if entry.0 > 0.0 {
            progress.total_size = format_bytes(entry.0 + entry.1.unwrap_or(0.0));
        }
        emit_progress(a, &id, &job, progress.percent, &progress.speed, &progress.eta, &progress.total_size, &progress.elapsed).await;
        return;
    }

    push_log_and_emit(&mut a.store, &a.events, &id, masked.clone()).await;

    if ERROR_RE.is_match(&line) {
        let stripped = ERROR_PREFIX_RE.replace(&masked, "").into_owned();
        let msg = if stripped.is_empty() { "Download failed".to_string() } else { stripped };
        update_meta_patch(&mut a.store, &id, MetaPatch::default().id(id.clone()).error(msg.clone()).status("error"));
        let trial = a.store.get_active(&id).is_some_and(|m| m.job.options.dry_run);
        emit(&a.events, "download:error", error_payload(&id, &msg, true, trial)).await;
    }
}

/// Handles a job's process exit.
async fn handle_process_exited(a: &mut Actor, id: String, pid: u32, exit_code: Option<i32>) {
    let Some(meta) = a.store.get_active(&id).cloned() else {
        // Cancelled (already removed) or never ours.
        return;
    };
    if meta.child_pid != Some(pid) {
        // A previous run of a reused id (e.g. cancel then restart): the current run is untouched.
        return;
    }
    let last_plain = a.last_stderr.remove(&id);
    a.line_secrets.remove(&id);
    let last_error = a.last_error_line.remove(&id).or(last_plain);
    // Only a clean exit reads the archive mark (in `handle_output_resolved`); every other ending
    // drops it here so it never outlives the run.
    if exit_code != Some(0) || meta.killed || meta.stopping_for_pause {
        a.archive_skipped.remove(&id);
    }

    if meta.stopping_for_pause {
        if let Some(m) = a.store.get_active_mut(&id) {
            m.paused = true;
            m.stopping_for_pause = false;
            m.child_pid = None;
        }
        clear_retry(a, &id);
        a.store.move_active_to_paused(&id);
        update_meta_patch(&mut a.store, &id, MetaPatch::default().id(id.clone()).status("paused").paused(true));
        emit(&a.events, "download:status", json!({ "id": id, "status": "paused", "paused": true })).await;
        // The gate paused it and has opened again before the process was gone: carry on.
        if a.gate_open && a.schedule_paused.contains(&id) {
            a.schedule_paused.retain(|p| *p != id);
            if resume_job(a, id).await {
                return;
            }
        }
        start_next_from_queue(a).await;
        return;
    }

    a.store.remove_active(&id);
    a.stream_percent.remove(&id);
    a.section_secs.remove(&id);
    a.stream_bytes.remove(&id);
    forget_retry(a, &id);

    if meta.killed {
        log::info!("Download {id} cancelled");
        update_meta_patch(&mut a.store, &id, MetaPatch::default().id(id.clone()).status("cancelled").paused(false));
        emit(&a.events, "download:status", json!({ "id": id, "status": "cancelled", "paused": false })).await;
        start_next_from_queue(a).await;
        return;
    }

    if exit_code == Some(0) && meta.job.options.dry_run {
        // A trial made no file: nothing to look for (and no archive mark to read).
        a.archive_skipped.remove(&id);
        complete_without_file(a, &meta, "dryRun").await;
        start_next_from_queue(a).await;
        return;
    }

    if exit_code == Some(0) && meta.output_candidates.is_empty() && a.archive_skipped.remove(&id) {
        // Skipped by the archive: completed, with no file. Nothing to look for and nothing to
        // probe (a fresh file in the folder belongs to another download). A run that also wrote
        // files (several entries, some archived) is a normal completion below.
        complete_without_file(a, &meta, "archive").await;
        start_next_from_queue(a).await;
        return;
    }

    if exit_code == Some(0) {
        // Resolving the output file touches the filesystem, so it runs on the blocking
        // pool and reports back as `OutputResolved`.
        let mut meta = meta;
        meta.done = true;
        meta.child_pid = None;
        let sender = a.sender.clone();
        tokio::spawn(async move {
            let lookup = meta.clone();
            let (final_path, tv_warn) = tokio::task::spawn_blocking(move || {
                let path = find_downloaded_file(&lookup.job.output_dir, lookup.run_started_at, &lookup.output_candidates);
                let tv_warn = match &path {
                    // A playlist leaves one video per entry: any of them may be the one a TV
                    // cannot play. The probe stops at the first that warns.
                    Some(p) if crate::download::args_builder::tv_applies(&lookup.job) => {
                        run_videos(&lookup.job.output_dir, p, &lookup.output_candidates)
                            .iter()
                            .any(|v| crate::download::tv_check::probe_tv_warning(v))
                    }
                    _ => false,
                };
                (path, tv_warn)
            })
            .await
            .unwrap_or((None, false));
            let _ = sender.send(DownloadCommand::OutputResolved { meta, final_path, tv_warn }).await;
        });
        return;
    }

    let code_text = exit_code.map_or_else(|| "null".to_string(), |c| c.to_string());
    let message = last_error
        .map(|e| ERROR_PREFIX_RE.replace(e.trim(), "").trim().to_string())
        .filter(|e| !e.is_empty())
        .unwrap_or_else(|| format!("Download failed with code {code_text}"));
    log::warn!("Download {id} failed (exit {code_text}): {message}");
    update_meta_patch(&mut a.store, &id, MetaPatch::default().id(id.clone()).error(message.clone()).status("error"));
    emit(&a.events, "download:error", error_payload(&id, &message, true, meta.job.options.dry_run)).await;
    start_next_from_queue(a).await;
}

/// A completed card with no file: skipped by the archive (`"archive"`) or a trial (`"dryRun"`).
async fn complete_without_file(a: &mut Actor, meta: &DownloadMeta, reason: &str) {
    let job = &meta.job;
    let id = job.id.clone();
    let patch = MetaPatch::default().id(id.clone()).percent(100.0).status("completed").skipped(reason);
    update_meta_patch(&mut a.store, &id, patch);
    emit(
        &a.events,
        "download:complete",
        json!({
            "id": id,
            "percent": 100,
            "status": "completed",
            "skipped": reason,
            "url": job.url,
            "format": job.format,
            "quality": job.quality,
            "outputDir": job.output_dir,
        }),
    )
    .await;
}

/// The asynchronous tail of the zero-exit branch.
async fn handle_output_resolved(a: &mut Actor, meta: DownloadMeta, final_path: Option<String>, tv_warn: bool) {
    let id = meta.job.id.clone();
    // A skip with no file completed in `handle_process_exited`; one that also wrote files is a
    // normal completion, so its mark only needs dropping.
    a.archive_skipped.remove(&id);
    let Some(final_path) = final_path else {
        let error = "Download finished but no output file was found";
        // Mark the error and keep the queue moving.
        update_meta_patch(&mut a.store, &id, MetaPatch::default().id(id.clone()).error(error).status("error"));
        emit(&a.events, "download:error", error_payload(&id, error, false, meta.job.options.dry_run)).await;
        start_next_from_queue(a).await;
        return;
    };

    let stored = a.store.get_meta(&id).cloned().unwrap_or_default();
    let thumb = non_empty(stored.thumb.clone()).or_else(|| get_youtube_thumb(&meta.job.url));
    let mut final_title = stored.title.clone().unwrap_or_else(|| meta.job.title.clone());
    if is_unknownish_title(Some(&final_title)) {
        let name = std::path::Path::new(&final_path)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let base = match name.rfind('.') {
            Some(i) if i + 1 < name.len() => name[..i].trim().to_string(),
            _ => name.trim().to_string(),
        };
        if !base.is_empty() && !is_unknownish_title(Some(&base)) {
            final_title = base;
        }
    }
    if is_unknownish_title(Some(&final_title)) {
        final_title = fallback_title_from_url(&meta.job.url);
    }

    let job = &meta.job;
    let patch = MetaPatch::default()
        .id(id.clone())
        .path(final_path.clone())
        .percent(100.0)
        .status("completed")
        .title(final_title.clone())
        .url(job.url.clone())
        .format(job.format.clone())
        .quality(job.quality.clone())
        .output_dir(job.output_dir.clone())
        .thumb(thumb.clone())
        .tv_warn(tv_warn);
    update_meta_patch(&mut a.store, &id, patch);
    let mut payload = json!({
        "id": id,
        "path": final_path,
        "percent": 100,
        "status": "completed",
        "title": final_title,
        "url": job.url,
        "format": job.format,
        "quality": job.quality,
        "outputDir": job.output_dir,
        "thumb": thumb,
    });
    if tv_warn {
        payload["tvWarn"] = json!(true);
    }
    emit(&a.events, "download:complete", payload).await;
    start_next_from_queue(a).await;
}

/// See `DownloadManagerHandle::set_max_concurrent`.
async fn handle_set_max_concurrent(a: &mut Actor, n: usize) {
    a.max_concurrent = n.clamp(MIN_MAX_CONCURRENT, MAX_MAX_CONCURRENT);
    start_next_from_queue(a).await;
}

/// Starts queued jobs while there are free slots, as a loop.
async fn start_next_from_queue(a: &mut Actor) {
    if a.shutting_down || a.update_hold {
        return;
    }
    loop {
        if a.store.active_len() >= a.max_concurrent {
            return;
        }
        let Some(next) = (if a.gate_open {
            a.store.pop_front_queue()
        } else {
            let start_now = &a.start_now;
            a.store.pop_front_queue_where(|id| start_now.contains(id))
        }) else {
            return;
        };
        if let Some(resume_meta) = next.resume_meta {
            if start_paused_meta(a, resume_meta).await {
                return;
            }
            continue;
        }
        if start_job(a, next.job, next.safe_title).await {
            return;
        }
        // Spawn failed: that job is errored, try the next one (same as the resume branch above).
    }
}

/// Respawns yt-dlp with the job's
/// original arguments (yt-dlp itself continues the partial download).
async fn start_paused_meta(a: &mut Actor, mut meta: DownloadMeta) -> bool {
    if meta.child_pid.is_some() || meta.done || meta.killed {
        return false;
    }
    let id = meta.job.id.clone();
    meta.paused = false;
    meta.stopping_for_pause = false;
    meta.killed = false;
    meta.run_started_at = Some(now_ms());

    let (child, cookie_copy) = match spawn_process(&meta.job, &meta.args) {
        Ok(spawned) => spawned,
        Err(err) => {
            update_meta_patch(&mut a.store, &id, MetaPatch::default().id(id.clone()).error(err.clone()).status("error"));
            emit(&a.events, "download:error", error_payload(&id, &err, true, meta.job.options.dry_run)).await;
            return false;
        }
    };
    meta.child_pid = child.id();
    a.store.remove_paused(&id);
    a.store.insert_active(id.clone(), meta);
    tokio::spawn(wire_process(id.clone(), child, cookie_copy, a.sender.clone()));

    let current_percent = a.store.get_meta(&id).and_then(|m| m.percent);
    let mut patch = MetaPatch::default().id(id.clone()).status("downloading").paused(false);
    if let Some(p) = current_percent {
        patch = patch.percent(p);
    }
    update_meta_patch(&mut a.store, &id, patch);
    let payload = json_obj(vec![
        ("id", Some(json!(id))),
        ("status", Some(json!("downloading"))),
        ("paused", Some(json!(false))),
        ("percent", current_percent.map(|p| json!(p))),
    ]);
    emit(&a.events, "download:status", payload).await;
    true
}

/// Kills `pid`'s process tree in the background — never awaited inside the actor.
/// Fire-and-forget kill (pause follow-up only — cancel waits for its kill, see `handle_cancel`).
fn kill_in_background(pid: u32) {
    tokio::spawn(async move {
        stop_process_tree(pid).await;
    });
}

async fn emit_cancelled(a: &mut Actor, id: &str) {
    update_meta_patch(&mut a.store, id, MetaPatch::default().id(id).status("cancelled").paused(false));
    emit(&a.events, "download:status", json!({ "id": id, "status": "cancelled", "paused": false })).await;
}

/// The active job is removed from the store immediately (later `LineReceived`/`ProcessExited`
/// for it are ignored), but the reply is only sent once `taskkill` has finished, so a caller that
/// restarts the same video right after cancelling never races the old yt-dlp on the same `.part`
/// file. The kill runs in a background task that owns `respond_to`, so the actor loop itself is
/// never blocked by it.
async fn handle_cancel(a: &mut Actor, id: String, respond_to: oneshot::Sender<bool>) {
    // A retry of this card waits for the gate again, unless the user let it through ("start now").
    a.schedule_paused.retain(|p| *p != id);
    if let Some(mut meta) = a.store.remove_active(&id) {
        meta.killed = true;
        meta.stopping_for_pause = false;
        meta.done = true;
        forget_retry(a, &id);
        a.last_stderr.remove(&id);
        a.last_error_line.remove(&id);
        a.line_secrets.remove(&id);
        a.stream_percent.remove(&id);
        a.section_secs.remove(&id);
        a.stream_bytes.remove(&id);
        a.archive_skipped.remove(&id);
        emit_cancelled(a, &id).await;
        start_next_from_queue(a).await;
        let pid = meta.child_pid.take();
        // The partial files go once the process is gone (it holds them open), and before the
        // reply, so a restart right after the cancel never finds them half-deleted.
        tokio::spawn(async move {
            if let Some(pid) = pid {
                if !stop_process_tree(pid).await {
                    log::warn!("cancelDownload kill failed for {id}");
                }
            }
            remove_partial_files_in_background(meta).await;
            let _ = respond_to.send(true);
        });
        return;
    }

    let ok = cancel_inactive(a, id).await;
    let _ = respond_to.send(ok);
}

/// Deletes a cancelled job's `.part`/intermediate files on a blocking thread.
async fn remove_partial_files_in_background(meta: DownloadMeta) {
    let id = meta.job.id.clone();
    let result = tokio::task::spawn_blocking(move || {
        crate::download::partial_cleanup::remove_partial_files(&meta.output_candidates, &meta.job.output_dir)
    })
    .await;
    match result {
        Ok(removed) if !removed.is_empty() => log::info!("cancelDownload removed {} partial file(s) for {id}", removed.len()),
        Ok(_) => {}
        Err(err) => log::warn!("cancelDownload partial-file cleanup failed for {id}: {err}"),
    }
}

/// Cancelling a paused/queued job — no process to wait for.
async fn cancel_inactive(a: &mut Actor, id: String) -> bool {
    if let Some(meta) = a.store.remove_paused(&id) {
        forget_retry(a, &id);
        while a.store.remove_from_queue(&id).is_some() {}
        emit_cancelled(a, &id).await;
        start_next_from_queue(a).await;
        remove_partial_files_in_background(meta).await;
        return true;
    }

    if a.store.remove_from_queue(&id).is_some() || a.store.take_held(&id).is_some() {
        forget_retry(a, &id);
        emit_cancelled(a, &id).await;
        start_next_from_queue(a).await;
        return true;
    }

    // Still resolving metadata: dropping the pending entry makes `MetadataPulled` a no-op.
    if a.pending_job_inputs.remove(&id).is_some() {
        a.pause_on_arrival.remove(&id);
        forget_retry(a, &id);
        emit_cancelled(a, &id).await;
        return true;
    }

    false
}

/// Pausing runs `taskkill /T /F` on the process tree; the job moves to `paused` when the resulting
/// `ProcessExited` arrives with `stopping_for_pause` set. Like `handle_cancel`, the
/// reply waits for the kill — sent from the background task, so the actor loop is not blocked.
async fn handle_pause(a: &mut Actor, id: String, respond_to: oneshot::Sender<bool>) {
    if !a.store.has_active(&id) {
        let ok = pause_inactive(a, &id).await;
        let _ = respond_to.send(ok);
        return;
    }
    let pid = match a.store.get_active_mut(&id) {
        Some(meta) if !meta.paused && !meta.stopping_for_pause => match meta.child_pid {
            Some(pid) => {
                meta.stopping_for_pause = true;
                meta.killed = false;
                pid
            }
            None => {
                let _ = respond_to.send(false);
                return;
            }
        },
        _ => {
            let _ = respond_to.send(false);
            return;
        }
    };

    let sender = a.sender.clone();
    tokio::spawn(async move {
        if !stop_process_tree(pid).await {
            log::warn!("pauseDownload graceful stop failed for {id}");
        }
        let _ = respond_to.send(true);
        tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
        let _ = sender.send(DownloadCommand::PauseKillFollowup { id, pid }).await;
    });
}

/// Pausing a job with no process (otherwise "pause all" would let queued jobs start as soon as
/// the active ones stopped). A queued job is held;
/// one still resolving metadata is held once `MetadataPulled` arrives.
async fn pause_inactive(a: &mut Actor, id: &str) -> bool {
    if let Some(queued) = a.store.remove_from_queue(id) {
        a.store.hold(queued);
    } else if a.pending_job_inputs.contains_key(id) && !a.pause_on_arrival.contains(id) {
        a.pause_on_arrival.insert(id.to_string());
    } else {
        return false;
    }
    update_meta_patch(&mut a.store, id, MetaPatch::default().id(id).status("paused").paused(true));
    emit(&a.events, "download:status", json!({ "id": id, "status": "paused", "paused": true })).await;
    true
}

/// Graceful quit. Each running job is marked `stopping_for_pause`, so its exit is recorded as a
/// pause (the `.part` file stays for a later resume) rather than as an error. The trees are
/// killed concurrently and the reply waits for all of them. Blocking the actor loop here is fine:
/// the app exits right after.
async fn handle_resume_queue(a: &mut Actor) {
    a.shutting_down = false;
    start_next_from_queue(a).await;
}

async fn handle_stop_all(a: &mut Actor) -> usize {
    a.shutting_down = true;
    let mut pids = Vec::new();
    for id in a.store.active_ids() {
        if let Some(meta) = a.store.get_active_mut(&id) {
            if let Some(pid) = meta.child_pid {
                meta.stopping_for_pause = true;
                meta.killed = false;
                pids.push(pid);
            }
        }
    }
    let stopped = pids.len();
    let kills: Vec<_> = pids.into_iter().map(|pid| tokio::spawn(stop_process_tree(pid))).collect();
    for kill in kills {
        let _ = kill.await;
    }
    stopped
}

/// The counterpart of `pause_inactive`.
async fn resume_inactive(a: &mut Actor, id: &str) -> bool {
    if a.pause_on_arrival.remove(id) {
        // Metadata has not arrived yet: let `MetadataPulled` queue or start it as usual.
        update_meta_patch(&mut a.store, id, MetaPatch::default().id(id).status("metadata").paused(false));
        emit(&a.events, "download:status", json!({ "id": id, "status": "metadata", "paused": false })).await;
        return true;
    }
    let Some(held) = a.store.take_held(id) else {
        return false;
    };
    if a.store.active_len() < a.max_concurrent && may_start(a, id) {
        let started = match held.resume_meta {
            Some(meta) => start_paused_meta(a, meta).await,
            None => start_job(a, held.job, held.safe_title).await,
        };
        if !started {
            start_next_from_queue(a).await;
        }
        return true;
    }
    a.store.push_front_queue(held);
    update_meta_patch(&mut a.store, id, MetaPatch::default().id(id).status("queued").paused(false));
    emit(&a.events, "download:status", json!({ "id": id, "status": "queued", "paused": false })).await;
    true
}

fn handle_pause_kill_followup(a: &mut Actor, id: &str, pid: u32) {
    if let Some(meta) = a.store.get_active(id) {
        if meta.stopping_for_pause && meta.child_pid == Some(pid) {
            kill_in_background(pid);
        }
    }
}

/// The user's "Resume": on a job the schedule paused it counts as "start now".
async fn handle_resume(a: &mut Actor, id: String) -> bool {
    if let Some(pos) = a.schedule_paused.iter().position(|p| *p == id) {
        a.schedule_paused.remove(pos);
        a.start_now.insert(id.clone());
    }
    resume_job(a, id).await
}

/// With no free slot, or the start
/// gate closed for it, the job waits at the front of the queue.
async fn resume_job(a: &mut Actor, id: String) -> bool {
    let Some(meta) = a.store.get_paused(&id).or_else(|| a.store.get_active(&id)).cloned() else {
        return resume_inactive(a, &id).await;
    };
    if meta.child_pid.is_some() || !meta.paused {
        return false;
    }

    if a.store.active_len() >= a.max_concurrent || !may_start(a, &id) {
        if !a.store.queue_contains(&id) {
            a.store.remove_paused(&id);
            a.store.push_front_queue(QueuedJob {
                job: meta.job.clone(),
                safe_title: meta.safe_title.clone(),
                resume_meta: Some(meta),
            });
        }
        let current_percent = a.store.get_meta(&id).and_then(|m| m.percent);
        let mut patch = MetaPatch::default().id(id.clone()).status("queued").paused(false);
        if let Some(p) = current_percent {
            patch = patch.percent(p);
        }
        update_meta_patch(&mut a.store, &id, patch);
        let payload = json_obj(vec![
            ("id", Some(json!(id))),
            ("status", Some(json!("queued"))),
            ("paused", Some(json!(false))),
            ("percent", current_percent.map(|p| json!(p))),
        ]);
        emit(&a.events, "download:status", payload).await;
        return true;
    }

    start_paused_meta(a, meta).await
}

/// The second-stage metadata fetch of a started job finished.
async fn handle_start_fetch_done(
    a: &mut Actor,
    id: String,
    fetched: Option<metadata_service::Metadata>,
    fallback_thumb: Option<String>,
) {
    if let Some(fresh) = fetched.filter(|m| m.title.is_some() || m.uploader.is_some() || m.thumb.is_some()) {
        if a.store.has_active(&id) {
            let next_title = build_display_title(
                Some(fresh.title.as_deref().unwrap_or("~")),
                Some(fresh.uploader.as_deref().unwrap_or("")),
            );
            let next_thumb = non_empty(fresh.thumb.clone()).or_else(|| fallback_thumb.clone());
            let title_known = !is_unknownish_title(Some(&next_title));

            let mut patch = MetaPatch::default();
            if next_thumb.is_some() {
                patch = patch.thumb(next_thumb.clone());
            }
            if title_known {
                patch = patch.title(next_title.clone());
            }
            update_meta_patch(&mut a.store, &id, patch);

            if title_known {
                if let Some(m) = a.store.get_active_mut(&id) {
                    m.job.title = next_title.clone();
                }
                emit(&a.events, "download:status", json!({ "id": id, "title": next_title, "thumb": next_thumb })).await;
            } else if let Some(thumb) = next_thumb {
                emit(&a.events, "download:status", json!({ "id": id, "thumb": thumb })).await;
            }
        }
    }

    let still_unknown = running_meta_mut(&mut a.store, &id).map(|m| is_unknownish_title(Some(&m.job.title)));
    if still_unknown == Some(true) {
        schedule_active_retry(a, &id, fallback_thumb).await;
    }
}

async fn schedule_queued_retry(a: &mut Actor, id: &str, fallback_thumb: Option<String>) {
    let Some(retry) = a.meta_retries.get(id).cloned() else {
        return;
    };

    if now_ms() - retry.start_time > retry.max_ms {
        let fallback_title = fallback_title_from_url(&retry.url);
        if !is_unknownish_title(Some(&fallback_title)) {
            let stored = a.store.get_meta(id).cloned().unwrap_or_default();
            let thumb = non_empty(stored.thumb.clone())
                .or_else(|| fallback_thumb.clone())
                .or_else(|| get_youtube_thumb(&retry.url));
            let mut patch = MetaPatch::default().title(fallback_title.clone());
            if thumb.is_some() {
                patch = patch.thumb(thumb.clone());
            }
            let merged = update_meta_patch(&mut a.store, id, patch);
            let payload = json_obj(vec![
                ("id", Some(json!(id))),
                ("title", Some(json!(fallback_title))),
                ("thumb", thumb.map(|t| json!(t))),
                ("status", Some(json!(merged.status.unwrap_or_else(|| "queued".to_string())))),
            ]);
            emit(&a.events, "download:status", payload).await;
        }
        return;
    }

    if a.store.has_active(id) {
        return;
    }

    let owned_id = id.to_string();
    arm_timer(a, id, move |token| DownloadCommand::QueuedRetryDue { id: owned_id, token, fallback_thumb });
}

/// A queued job's retry timer fired: up to the `pull_metadata` call.
async fn handle_queued_retry_due(a: &mut Actor, id: String, token: u64, fallback_thumb: Option<String>) {
    if !take_due_token(a, &id, token) {
        return;
    }
    let current = a.store.get_meta(&id).cloned().unwrap_or_default();
    if !is_unknownish_title(current.title.as_deref()) {
        return;
    }
    let (url, net) = (a.meta_retries[&id].url.clone(), a.meta_retries[&id].net.clone());
    let sender = a.sender.clone();
    let status = current.status.clone();
    tokio::spawn(async move {
        let fetched = pull_metadata(&url, 8000, &net).await;
        let _ = sender.send(DownloadCommand::QueuedRetryFetched { id, status, fallback_thumb, fetched }).await;
    });
}

/// A queued job's retry fetch finished.
async fn handle_queued_retry_fetched(
    a: &mut Actor,
    id: String,
    status: Option<String>,
    fallback_thumb: Option<String>,
    fetched: Result<Option<metadata_service::Metadata>, String>,
) {
    if let Ok(Some(fresh)) = &fetched {
        if fresh.title.is_some() || fresh.uploader.is_some() || fresh.thumb.is_some() {
            let display = build_display_title(
                Some(fresh.title.as_deref().unwrap_or("~")),
                Some(fresh.uploader.as_deref().unwrap_or("")),
            );
            let thumb = non_empty(fresh.thumb.clone()).or_else(|| fallback_thumb.clone());
            let title_known = !is_unknownish_title(Some(&display));

            let mut patch = MetaPatch::default();
            if thumb.is_some() {
                patch = patch.thumb(thumb.clone());
            }
            if title_known {
                patch = patch.title(display.clone());
            }
            update_meta_patch(&mut a.store, &id, patch);

            let payload = json_obj(vec![
                ("id", Some(json!(id))),
                ("status", status.map(|s| json!(s))),
                ("title", title_known.then(|| json!(display))),
                ("thumb", thumb.map(|t| json!(t))),
            ]);
            emit(&a.events, "download:status", payload).await;
            if title_known {
                return;
            }
        }
    }

    if let Some(retry) = a.meta_retries.get_mut(&id) {
        retry.next_delay = 2000;
    }
    schedule_queued_retry(a, &id, fallback_thumb).await;
}

async fn schedule_active_retry(a: &mut Actor, id: &str, fallback_thumb: Option<String>) {
    let Some(retry) = a.meta_retries.get(id).cloned() else {
        return;
    };
    let Some(meta) = running_meta_mut(&mut a.store, id) else {
        return;
    };
    if meta.done || meta.killed || !is_unknownish_title(Some(&meta.job.title)) {
        return;
    }

    if now_ms() - retry.start_time > retry.max_ms {
        let fallback = fallback_title_from_url(&meta.job.url);
        if !is_unknownish_title(Some(&fallback)) {
            meta.job.title = fallback.clone();
            let stored = a.store.get_meta(id).cloned().unwrap_or_default();
            let thumb = non_empty(stored.thumb.clone()).or_else(|| fallback_thumb.clone());
            let mut patch = MetaPatch::default().title(fallback.clone());
            if thumb.is_some() {
                patch = patch.thumb(thumb.clone());
            }
            let merged = update_meta_patch(&mut a.store, id, patch);
            let payload = json_obj(vec![
                ("id", Some(json!(id))),
                ("title", Some(json!(fallback))),
                ("thumb", thumb.map(|t| json!(t))),
                ("status", merged.status.map(|s| json!(s))),
                ("percent", merged.percent.map(|p| json!(p))),
            ]);
            emit(&a.events, "download:status", payload).await;
        }
        return;
    }

    let owned_id = id.to_string();
    arm_timer(a, id, move |token| DownloadCommand::ActiveRetryDue { id: owned_id, token, fallback_thumb });
}

/// A running job's retry timer fired: up to the `pull_metadata` call.
async fn handle_active_retry_due(a: &mut Actor, id: String, token: u64, fallback_thumb: Option<String>) {
    if !take_due_token(a, &id, token) {
        return;
    }
    let Some(meta) = running_meta_mut(&mut a.store, &id) else {
        return;
    };
    if meta.done || meta.killed {
        return;
    }
    let (url, net) = (meta.job.url.clone(), network_args(&meta.job.options));
    let sender = a.sender.clone();
    tokio::spawn(async move {
        let fetched = pull_metadata(&url, 6000, &net).await;
        let _ = sender.send(DownloadCommand::ActiveRetryFetched { id, fallback_thumb, fetched }).await;
    });
}

/// A running job's retry fetch finished.
async fn handle_active_retry_fetched(
    a: &mut Actor,
    id: String,
    fallback_thumb: Option<String>,
    fetched: Result<Option<metadata_service::Metadata>, String>,
) {
    let fresh = match fetched {
        Ok(fresh) => fresh.unwrap_or_default(),
        Err(_) => {
            if let Some(retry) = a.meta_retries.get_mut(&id) {
                retry.next_delay = 2000;
            }
            schedule_active_retry(a, &id, fallback_thumb).await;
            return;
        }
    };

    let display = build_display_title(
        Some(fresh.title.as_deref().unwrap_or("~")),
        Some(fresh.uploader.as_deref().unwrap_or("")),
    );
    let stored_thumb = a.store.get_meta(&id).and_then(|m| non_empty(m.thumb.clone()));
    let thumb = non_empty(fresh.thumb.clone()).or(stored_thumb).or_else(|| fallback_thumb.clone());
    let title_known = !is_unknownish_title(Some(&display));

    if thumb.is_some() || title_known {
        let mut patch = MetaPatch::default();
        if thumb.is_some() {
            patch = patch.thumb(thumb.clone());
        }
        if title_known {
            patch = patch.title(display.clone());
            if let Some(m) = running_meta_mut(&mut a.store, &id) {
                m.job.title = display.clone();
            }
        }
        let merged = update_meta_patch(&mut a.store, &id, patch);
        let payload = json_obj(vec![
            ("id", Some(json!(id))),
            ("title", title_known.then(|| json!(display))),
            ("thumb", thumb.clone().map(|t| json!(t))),
            ("status", merged.status.map(|s| json!(s))),
            ("percent", merged.percent.map(|p| json!(p))),
        ]);
        emit(&a.events, "download:status", payload).await;
    }

    let still_unknown = running_meta_mut(&mut a.store, &id).map(|m| is_unknownish_title(Some(&m.job.title)));
    if still_unknown == Some(true) {
        if let Some(retry) = a.meta_retries.get_mut(&id) {
            retry.next_delay = 2000;
        }
        schedule_active_retry(a, &id, thumb).await;
    }
}

/// Marks a running job as stopping for a pause and stops its process in the background. `None`
/// when it has no process yet or is already paused/stopping.
fn pause_active(a: &mut Actor, id: &str) -> Option<u32> {
    let meta = a.store.get_active_mut(id)?;
    if meta.paused || meta.stopping_for_pause {
        return None;
    }
    let pid = meta.child_pid?;
    meta.stopping_for_pause = true;
    meta.killed = false;
    let sender = a.sender.clone();
    let owned = id.to_string();
    tokio::spawn(async move {
        if !stop_process_tree(pid).await {
            log::warn!("schedule pause: graceful stop failed for {owned}");
        }
        tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
        let _ = sender.send(DownloadCommand::PauseKillFollowup { id: owned, pid }).await;
    });
    Some(pid)
}

/// See `DownloadCommand::SetGate`.
async fn handle_set_gate(a: &mut Actor, open: bool, opens_at_ms: Option<i64>, pause_at_end: bool) {
    let was_open = a.gate_open;
    a.gate_open = open;
    a.opens_at_ms = if open { None } else { opens_at_ms };

    if was_open && !open && pause_at_end {
        for id in a.store.active_ids() {
            if !a.start_now.contains(&id) && pause_active(a, &id).is_some() {
                a.schedule_paused.push(id);
            }
        }
    }

    if !was_open && open {
        let paused = std::mem::take(&mut a.schedule_paused);
        // While slots are free they start in order; the rest go back to the front of the queue
        // last-first, so they keep their order there.
        let mut waiting = Vec::new();
        for id in paused {
            if waiting.is_empty() && a.store.active_len() < a.max_concurrent {
                if !resume_job(a, id.clone()).await && a.store.has_active(&id) {
                    // Still stopping: its exit resumes it (see `handle_process_exited`).
                    a.schedule_paused.push(id);
                }
            } else {
                waiting.push(id);
            }
        }
        for id in waiting.into_iter().rev() {
            if !resume_job(a, id.clone()).await && a.store.has_active(&id) {
                a.schedule_paused.push(id);
            }
        }
        start_next_from_queue(a).await;
    }
    sync_gate(a).await;
}

/// See `DownloadCommand::StartNow`.
async fn handle_start_now(a: &mut Actor, id: String) -> bool {
    if a.schedule_paused.contains(&id) {
        a.schedule_paused.retain(|p| *p != id);
        a.start_now.insert(id.clone());
        resume_job(a, id).await;
    } else if let Some(queued) = a.store.remove_from_queue(&id) {
        a.start_now.insert(id.clone());
        if a.store.active_len() < a.max_concurrent {
            let started = match queued.resume_meta {
                Some(meta) => start_paused_meta(a, meta).await,
                None => start_job(a, queued.job, queued.safe_title).await,
            };
            if !started {
                start_next_from_queue(a).await;
            }
        } else {
            a.store.push_front_queue(queued);
        }
    } else if is_live(a, &id) {
        // Still resolving its metadata, or held/paused by the user: allowed through once it asks.
        a.start_now.insert(id.clone());
    } else {
        return false;
    }
    sync_gate(a).await;
    true
}

/// The actor loop itself: owns all download state (`Actor`) exclusively and processes one command
/// at a time, replying over each command's own `oneshot` channel where applicable. `sender` is the
/// actor's own clone of the `DownloadCommand` sender, so background tasks (metadata pulls,
/// `wire_process`, retry timers, kill follow-ups) can report back into this same loop.
async fn run_actor(
    mut receiver: mpsc::Receiver<DownloadCommand>,
    sender: mpsc::Sender<DownloadCommand>,
    events: mpsc::Sender<DownloadEvent>,
    max_concurrent: usize,
) {
    let mut a = Actor::new(sender, events);
    a.max_concurrent = max_concurrent.clamp(MIN_MAX_CONCURRENT, MAX_MAX_CONCURRENT);

    while let Some(cmd) = receiver.recv().await {
        match cmd {
            DownloadCommand::QueueDownload { payload, respond_to } => {
                handle_queue_download(&mut a, payload, respond_to).await;
            }
            DownloadCommand::MetadataPulled { id, fetched } => {
                handle_metadata_pulled(&mut a, id, fetched).await;
            }
            DownloadCommand::Cancel { id, respond_to } => {
                handle_cancel(&mut a, id, respond_to).await;
            }
            DownloadCommand::Pause { id, respond_to } => {
                handle_pause(&mut a, id, respond_to).await;
            }
            DownloadCommand::Resume { id, respond_to } => {
                let ok = handle_resume(&mut a, id).await;
                let _ = respond_to.send(ok);
            }
            DownloadCommand::GetMeta { id, respond_to } => {
                let _ = respond_to.send(a.store.get_meta(&id).cloned());
            }
            DownloadCommand::GetLogs { id, respond_to } => {
                let _ = respond_to.send(LogsResponse { lines: a.store.get_logs(&id) });
            }
            DownloadCommand::Forget { id, respond_to } => {
                let _ = respond_to.send(handle_forget(&mut a, &id));
            }
            DownloadCommand::SetMaxConcurrent { n, respond_to } => {
                handle_set_max_concurrent(&mut a, n).await;
                let _ = respond_to.send(());
            }
            DownloadCommand::HasActiveOrQueued { respond_to } => {
                let _ = respond_to.send(has_active_or_queued(&a));
            }
            DownloadCommand::ProcessExited { id, pid, exit_code } => {
                handle_process_exited(&mut a, id, pid, exit_code).await;
            }
            DownloadCommand::LineReceived { id, pid, line, from_stderr } => {
                handle_line(&mut a, id, pid, line, from_stderr).await;
            }
            DownloadCommand::OutputResolved { meta, final_path, tv_warn } => {
                handle_output_resolved(&mut a, meta, final_path, tv_warn).await;
            }
            DownloadCommand::StopAllProcesses { respond_to } => {
                let _ = respond_to.send(handle_stop_all(&mut a).await);
            }
            DownloadCommand::ResumeQueue { respond_to } => {
                handle_resume_queue(&mut a).await;
                let _ = respond_to.send(());
            }
            DownloadCommand::PauseKillFollowup { id, pid } => {
                handle_pause_kill_followup(&mut a, &id, pid);
            }
            DownloadCommand::StartFetchDone { id, fetched, fallback_thumb } => {
                handle_start_fetch_done(&mut a, id, fetched, fallback_thumb).await;
            }
            DownloadCommand::QueuedRetryDue { id, token, fallback_thumb } => {
                handle_queued_retry_due(&mut a, id, token, fallback_thumb).await;
            }
            DownloadCommand::QueuedRetryFetched { id, status, fallback_thumb, fetched } => {
                handle_queued_retry_fetched(&mut a, id, status, fallback_thumb, fetched).await;
            }
            DownloadCommand::ActiveRetryDue { id, token, fallback_thumb } => {
                handle_active_retry_due(&mut a, id, token, fallback_thumb).await;
            }
            DownloadCommand::ActiveRetryFetched { id, fallback_thumb, fetched } => {
                handle_active_retry_fetched(&mut a, id, fallback_thumb, fetched).await;
            }
            DownloadCommand::SetGate { open, opens_at_ms, pause_at_end, respond_to } => {
                handle_set_gate(&mut a, open, opens_at_ms, pause_at_end).await;
                let _ = respond_to.send(());
            }
            DownloadCommand::StartNow { id, respond_to } => {
                let ok = handle_start_now(&mut a, id).await;
                let _ = respond_to.send(ok);
            }
            DownloadCommand::GetGate { respond_to } => {
                let _ = respond_to.send(gate_view(&a));
            }
            DownloadCommand::SetUpdateHold { hold, respond_to } => {
                handle_set_update_hold(&mut a, hold).await;
                let _ = respond_to.send(());
            }
            DownloadCommand::RunningCount { respond_to } => {
                let _ = respond_to.send(running_count(&a));
            }
        }
        // Resume, cancel, forget… can change the marks too.
        sync_gate(&mut a).await;
    }

    log::info!("download manager actor loop exiting: all DownloadManagerHandle senders were dropped");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn job_log_argument_lines_mask_the_password() {
        let args: Vec<String> = ["--format", "best", "--video-password=gizli", "--proxy=http://u:p@h:1", "--", "https://e.com/v"]
            .map(String::from)
            .to_vec();
        let lines = argument_log_lines(&args);
        assert_eq!(lines[0], "Using yt-dlp Command: yt-dlp --format best --video-password=*** --proxy=http://***@h:1 -- https://e.com/v");
        assert!(lines.iter().any(|l| l == "  --video-password=***"));
        assert!(!lines.iter().any(|l| l.contains("gizli") || l.contains("u:p")));
    }

    fn sample_payload(url: &str) -> StartDownloadPayload {
        StartDownloadPayload {
            id: None,
            url: url.to_string(),
            format: "mp4".to_string(),
            quality: "720p".to_string(),
            output_dir: std::env::temp_dir().to_string_lossy().to_string(),
            output_template: None,
            options: Default::default(),
            prefetched: None,
        }
    }

    fn dummy_active_meta(id: &str) -> DownloadMeta {
        DownloadMeta {
            job: DownloadJob {
                id: id.to_string(),
                url: format!("https://example.com/{id}"),
                quality: "720p".to_string(),
                format: "mp4".to_string(),
                output_dir: std::env::temp_dir().to_string_lossy().to_string(),
                title: "Busy Job".to_string(),
                output_template: None,
                options: Default::default(),
            },
            safe_title: "Busy Job".to_string(),
            args: Vec::new(),
            child_pid: None,
            killed: false,
            paused: false,
            stopping_for_pause: false,
            done: false,
            meta_refresh_requested: false,
            run_started_at: None,
            output_candidates: Vec::new(),
        }
    }

    fn placeholder_patch(id: &str, url: &str) -> MetaPatch {
        MetaPatch::default()
            .id(id)
            .url(url)
            .format("mp4")
            .quality("720p")
            .output_dir(std::env::temp_dir().to_string_lossy().to_string())
            .title("~")
            .status("metadata")
            .percent(100.0)
            .paused(false)
            .thumb(None)
    }

    // ---- round-trip wiring -------------------------------------------------------------
    //
    // These tests exist to prove the channel/oneshot plumbing itself works end-to-end — that a
    // command sent over the `mpsc` channel actually reaches the actor task and its reply comes
    // back over the matching `oneshot` channel.

    #[tokio::test]
    async fn cancel_download_round_trips_through_the_actor_and_reports_not_found() {
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        let result = handle.cancel_download("nonexistent-id").await.unwrap();
        assert!(!result, "an unknown id must report not-found");
    }

    #[tokio::test]
    async fn queue_download_round_trips_and_replies_immediately_with_the_placeholder_title() {
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        let result = handle.queue_download(sample_payload("https://example.com/video")).await.unwrap();
        assert!(!result.id.is_empty(), "id should be non-empty");
        assert_eq!(result.title, "~", "reply happens before metadata resolves, with the unknown-title marker");
    }

    #[tokio::test]
    async fn queue_download_returns_quickly_rather_than_blocking_on_metadata() {
        // `queue_download` must NOT block for anywhere
        // near pull_metadata's up-to-10s budget. A generous 2s ceiling comfortably proves "this
        // did not wait for the network call" without being a flaky tight timing assertion.
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        let start = std::time::Instant::now();
        handle.queue_download(sample_payload("https://example.com/video")).await.unwrap();
        assert!(
            start.elapsed() < std::time::Duration::from_secs(2),
            "queue_download must reply immediately, not after pull_metadata resolves"
        );
    }

    #[tokio::test]
    async fn queue_download_hands_out_distinct_ids_across_calls() {
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        let first = handle.queue_download(sample_payload("https://example.com/a")).await.unwrap();
        let second = handle.queue_download(sample_payload("https://example.com/b")).await.unwrap();
        assert_ne!(first.id, second.id);
    }

    #[tokio::test]
    async fn queue_download_respects_a_caller_supplied_id() {
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        let mut payload = sample_payload("https://example.com/video");
        payload.id = Some("caller-chosen-id".to_string());
        let result = handle.queue_download(payload).await.unwrap();
        assert_eq!(result.id, "caller-chosen-id");
    }

    #[tokio::test]
    async fn queueing_a_live_id_again_reports_that_nothing_was_queued() {
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        let mut payload = sample_payload("https://example.com/video");
        payload.id = Some("live-id".to_string());
        assert!(handle.queue_download(payload.clone()).await.unwrap().queued);
        // Still resolving its metadata: the second request gets the existing job back.
        let again = handle.queue_download(payload).await.unwrap();
        assert_eq!(again.id, "live-id");
        assert!(!again.queued);
    }

    #[tokio::test]
    async fn queue_download_emits_a_download_status_event() {
        let (handle, mut events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        let result = handle.queue_download(sample_payload("https://example.com/event-check")).await.unwrap();

        let event = events.recv().await.expect("actor should emit a download:status event");
        assert_eq!(event.channel, "download:status");
        assert_eq!(event.payload["id"].as_str(), Some(result.id.as_str()));
        assert_eq!(event.payload["status"].as_str(), Some("metadata"));
        assert_eq!(event.payload["title"].as_str(), Some("~"));
    }

    #[tokio::test]
    async fn pause_and_resume_round_trip_and_report_not_found() {
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        assert!(!handle.pause_download("some-id").await.unwrap());
        assert!(!handle.resume_download("some-id").await.unwrap());
    }

    #[tokio::test]
    async fn get_meta_round_trips_and_returns_none_for_an_unknown_id() {
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        assert_eq!(handle.get_meta("some-id").await.unwrap(), None);
    }

    #[tokio::test]
    async fn get_meta_reflects_the_placeholder_status_set_by_queue_download() {
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        let result = handle.queue_download(sample_payload("https://example.com/video")).await.unwrap();
        let meta = handle.get_meta(result.id).await.unwrap().unwrap();
        // Title is the one exception: "~" is itself "unknownish", so `update_meta_patch`'s
        // title-merge rule never actually stores it for a brand-new job — the else-branch keeps
        // `existing.title`, which is absent here. The "~" the caller sees is `queue_download`'s
        // immediate reply and the `download:status` event payload, not what lands in the store.
        // This is intended, not a bug — see `handle_queue_download`'s
        // inline comment on this exact point.
        assert_eq!(meta.title, None);
        assert_eq!(meta.status.as_deref(), Some("metadata"));
        assert_eq!(meta.percent, Some(100.0));
        assert_eq!(meta.paused, Some(false));
    }

    #[tokio::test]
    async fn get_logs_round_trips_and_returns_empty_for_an_unknown_id() {
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        assert_eq!(handle.get_logs("some-id").await.unwrap(), LogsResponse::default());
    }

    #[tokio::test]
    async fn forget_download_round_trips_for_an_unknown_id() {
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        assert!(handle.forget_download("some-id").await.unwrap());
    }

    #[tokio::test]
    async fn notify_process_exited_does_not_hang_or_panic() {
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        handle.notify_process_exited("some-id", 0, Some(0)).await.unwrap();
        // No further assertion needed beyond "this completed successfully": ProcessExited has no
        // reply channel, so the only thing worth proving is that sending it doesn't hang or
        // panic, and that the actor is still alive afterwards (checked below via a follow-up
        // round trip).
        assert!(!handle.cancel_download("some-id").await.unwrap());
    }

    #[tokio::test]
    async fn concurrent_requests_each_receive_their_own_reply() {
        // Proves the per-command oneshot reply channels don't cross wires when several commands
        // are in flight against the same actor at once.
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        let (a, b, c) = tokio::join!(
            handle.cancel_download("a"),
            handle.cancel_download("b"),
            handle.cancel_download("c"),
        );
        assert!(!a.unwrap() && !b.unwrap() && !c.unwrap());
    }

    #[tokio::test]
    async fn cloned_handles_share_the_same_actor() {
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        let cloned = handle.clone();
        let first = handle.queue_download(sample_payload("https://example.com/first")).await.unwrap();
        let second = cloned.queue_download(sample_payload("https://example.com/second")).await.unwrap();
        // Ids are random UUIDs, so distinctness alone does not prove shared
        // state — confirm sharing directly instead:
        // a lookup through the OTHER handle must see what the first handle queued.
        assert_ne!(first.id, second.id);
        let meta = cloned.get_meta(first.id).await.unwrap();
        assert!(meta.is_some(), "a clone must see state set up via the original handle");
        let meta = handle.get_meta(second.id).await.unwrap();
        assert!(meta.is_some(), "the original handle must see state set up via a clone");
    }

    // ---- error path ---------------------------------------------------------------------

    #[tokio::test]
    async fn request_returns_actor_unavailable_when_the_actor_task_is_gone() {
        let (sender, receiver) = mpsc::channel::<DownloadCommand>(1);
        drop(receiver); // no actor task is reading from this channel anymore

        let handle = DownloadManagerHandle { sender };
        let result = handle.cancel_download("some-id").await;

        assert_eq!(result, Err(ActorError::ActorUnavailable));
    }

    // ---- MetadataPulled: title resolution ------------------------------------------------

    #[tokio::test]
    async fn metadata_pulled_updates_the_title_reflected_by_get_meta() {
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        let queued = handle.queue_download(sample_payload("https://example.com/resolve-me")).await.unwrap();
        assert_eq!(queued.title, "~");

        // Test-only introspection: send a synthetic `MetadataPulled` directly, bypassing the real
        // background metadata-fetch task (which would need network access / yt-dlp). This test
        // lives inside `manager`'s own `tests` submodule, so it can reach the handle's private
        // `sender` field directly, and `DownloadCommand`'s variants are already `pub`.
        handle
            .sender
            .send(DownloadCommand::MetadataPulled {
                id: queued.id.clone(),
                fetched: Some(metadata_service::Metadata {
                    title: Some("Resolved Title".to_string()),
                    uploader: None,
                    thumb: None,
                    live: None,
                }),
            })
            .await
            .unwrap();

        // The `mpsc` channel is FIFO and both sends below come from this single test task in
        // order, so `get_meta` is guaranteed to be processed strictly after `MetadataPulled` —
        // no sleep/poll needed.
        let meta = handle.get_meta(queued.id).await.unwrap().unwrap();
        assert_eq!(meta.title.as_deref(), Some("Resolved Title"));
    }

    #[tokio::test]
    async fn metadata_pulled_with_no_fetched_data_falls_back_to_a_url_derived_title() {
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        let queued = handle
            .queue_download(sample_payload("https://example.com/videos/my-cool-clip"))
            .await
            .unwrap();

        handle
            .sender
            .send(DownloadCommand::MetadataPulled { id: queued.id.clone(), fetched: None })
            .await
            .unwrap();

        let meta = handle.get_meta(queued.id).await.unwrap().unwrap();
        assert_eq!(meta.title.as_deref(), Some("example.com - my-cool-clip"));
    }

    #[tokio::test]
    async fn metadata_pulled_is_a_no_op_for_an_id_that_was_never_queued() {
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        handle
            .sender
            .send(DownloadCommand::MetadataPulled {
                id: "never-queued".to_string(),
                fetched: Some(metadata_service::Metadata {
                    title: Some("Should Not Appear".to_string()),
                    uploader: None,
                    thumb: None,
                    live: None,
                }),
            })
            .await
            .unwrap();

        assert_eq!(handle.get_meta("never-queued").await.unwrap(), None);
    }

    // ---- MetadataPulled: queue-vs-start threshold -----------------------------------------
    //
    // Driven directly against `handle_metadata_pulled` (a private free function in this module,
    // reachable from `mod tests`) with synthetic `active` entries, rather than through 3 real
    // `QueueDownload` -> `MetadataPulled` -> start_job round trips: `start_job` calls
    // `spawn_process`, which requires a real "yt-dlp" binary on PATH to actually populate
    // `active` — not something `cargo test` can assume (same reasoning as
    // `process_supervisor.rs`'s own tests, which assert `spawn_process`'s `Err` shape rather than
    // a live spawn). Seeding `active` directly is the faithful-enough alternative: it tests the
    // real threshold-comparison logic in `handle_metadata_pulled`, just without depending on
    // `start_job`'s downstream (and environment-dependent) success.

    #[test]
    fn forget_refuses_a_job_still_resolving_its_metadata() {
        let (mut a, _events_rx, _cmd_rx) = test_actor();
        let id = "resolving".to_string();
        update_meta_patch(&mut a.store, &id, placeholder_patch(&id, "https://example.com/v"));
        a.pending_job_inputs.insert(id.clone(), PendingJobInput::default());
        assert!(!handle_forget(&mut a, &id));
        assert!(a.store.get_meta(&id).is_some());
    }

    #[tokio::test]
    async fn metadata_pulled_queues_the_job_when_max_concurrent_is_already_reached() {
        let (mut a, _events_rx, _cmd_rx) = test_actor();
        for i in 0..DEFAULT_MAX_CONCURRENT {
            a.store.insert_active(format!("busy-{i}"), dummy_active_meta(&format!("busy-{i}")));
        }
        assert_eq!(a.store.active_len(), DEFAULT_MAX_CONCURRENT);


        let id = "new-job".to_string();
        update_meta_patch(&mut a.store, &id, placeholder_patch(&id, "https://example.com/new-video"));
        a.pending_job_inputs.insert(id.clone(), PendingJobInput::default());

        handle_metadata_pulled(
            &mut a,
            id.clone(),
            Some(metadata_service::Metadata {
                title: Some("New Video".to_string()),
                uploader: None,
                thumb: None,
                live: None,
            }),
        )
        .await;

        assert_eq!(a.store.queue_len(), 1, "the 4th job should be queued, not started");
        assert!(!a.store.has_active(&id));
        assert_eq!(a.store.get_meta(&id).unwrap().status.as_deref(), Some("queued"));
        assert_eq!(a.store.get_meta(&id).unwrap().percent, Some(0.0));
    }

    #[tokio::test]
    async fn metadata_pulled_attempts_to_start_rather_than_queue_when_under_the_limit() {
        let (mut a, _events_rx, _cmd_rx) = test_actor();

        let id = "solo-job".to_string();
        update_meta_patch(&mut a.store, &id, placeholder_patch(&id, "https://example.com/solo-video"));
        a.pending_job_inputs.insert(id.clone(), PendingJobInput::default());

        handle_metadata_pulled(
            &mut a,
            id.clone(),
            Some(metadata_service::Metadata {
                title: Some("Solo Video".to_string()),
                uploader: None,
                thumb: None,
                live: None,
            }),
        )
        .await;

        // Under the concurrency limit, the job must NOT be queued — `start_job` is attempted
        // instead (it will fail at `spawn_process` since no real "yt-dlp" binary is on PATH in
        // the test environment, emitting a `download:error` event rather than inserting into
        // `active`; either way, the one thing this test can assert without depending on yt-dlp
        // being installed is that it does not end up in the queue).
        assert_eq!(a.store.queue_len(), 0);
    }

    fn audio_flac_input() -> PendingJobInput {
        PendingJobInput {
            output_template: Some("%(title)s.%(ext)s".to_string()),
            options: DownloadOptions {
                audio_only: true,
                audio_format: crate::settings::model::AudioFormat::Flac,
                ..DownloadOptions::default()
            },
        }
    }

    fn some_metadata() -> Option<metadata_service::Metadata> {
        Some(metadata_service::Metadata { title: Some("Song".to_string()), uploader: None, thumb: None, live: None })
    }

    // ---- live streams are refused --------------------------------------------------------

    fn stream_metadata(live: metadata_service::LiveState) -> Option<metadata_service::Metadata> {
        Some(metadata_service::Metadata { title: Some("Stream".to_string()), uploader: None, thumb: None, live: Some(live) })
    }

    fn resolving(a: &mut Actor, id: &str) {
        update_meta_patch(&mut a.store, id, placeholder_patch(id, "https://example.com/stream"));
        a.pending_job_inputs.insert(id.to_string(), PendingJobInput::default());
    }

    #[tokio::test]
    async fn metadata_pulled_for_a_live_stream_fails_the_job() {
        let (mut a, mut ev, _c) = test_actor();
        resolving(&mut a, "s1");

        handle_metadata_pulled(&mut a, "s1".to_string(), stream_metadata(metadata_service::LiveState::Live)).await;

        let want = metadata_service::live_refusal(&metadata_service::LiveState::Live);
        let meta = a.store.get_meta("s1").unwrap();
        assert_eq!(meta.status.as_deref(), Some("error"));
        assert_eq!(meta.error.as_deref(), Some(want.as_str()));
        assert_eq!(meta.title.as_deref(), Some("Stream"));
        let events = drain(&mut ev);
        let error = events.iter().find(|e| e.channel == "download:error").expect("an error event");
        assert_eq!(error.payload["error"], json!(want));
        assert!(!has_active_or_queued(&a));
        assert!(!a.meta_retries.contains_key("s1"));
    }

    #[tokio::test]
    async fn metadata_pulled_for_an_upcoming_stream_says_when() {
        let (mut a, _ev, _c) = test_actor();
        resolving(&mut a, "s2");

        let upcoming = metadata_service::LiveState::Upcoming { starts_at: Some(1767225600) };
        handle_metadata_pulled(&mut a, "s2".to_string(), stream_metadata(upcoming)).await;

        assert_eq!(
            a.store.get_meta("s2").unwrap().error.as_deref(),
            Some("This live stream has not started yet (starts at 1767225600).")
        );
    }

    #[tokio::test]
    async fn a_live_job_is_not_queued_when_the_limit_is_reached() {
        let (mut a, _ev, _c) = test_actor();
        for i in 0..DEFAULT_MAX_CONCURRENT {
            a.store.insert_active(format!("busy-{i}"), dummy_active_meta(&format!("busy-{i}")));
        }
        resolving(&mut a, "s3");

        handle_metadata_pulled(&mut a, "s3".to_string(), stream_metadata(metadata_service::LiveState::Live)).await;

        assert_eq!(a.store.queue_len(), 0);
        assert_eq!(a.store.get_meta("s3").unwrap().status.as_deref(), Some("error"));
    }

    #[tokio::test]
    async fn a_live_job_paused_on_arrival_still_fails() {
        let (mut a, _ev, _c) = test_actor();
        resolving(&mut a, "s4");
        a.pause_on_arrival.insert("s4".to_string());

        handle_metadata_pulled(&mut a, "s4".to_string(), stream_metadata(metadata_service::LiveState::Live)).await;

        assert!(a.store.take_held("s4").is_none());
        assert_eq!(a.store.get_meta("s4").unwrap().status.as_deref(), Some("error"));
        assert!(!a.pause_on_arrival.contains("s4"), "the pause request must not linger for a later run");
    }

    #[tokio::test]
    async fn a_restarted_live_job_downloads_once_the_stream_is_over() {
        let (mut a, _ev, _c) = test_actor();
        for i in 0..DEFAULT_MAX_CONCURRENT {
            a.store.insert_active(format!("busy-{i}"), dummy_active_meta(&format!("busy-{i}")));
        }
        let mut payload = sample_payload("https://example.com/stream");
        payload.id = Some("s5".to_string());
        let (tx, _rx) = oneshot::channel();
        handle_queue_download(&mut a, payload.clone(), tx).await;
        handle_metadata_pulled(&mut a, "s5".to_string(), stream_metadata(metadata_service::LiveState::Live)).await;
        assert_eq!(a.store.get_meta("s5").unwrap().status.as_deref(), Some("error"));

        // "Retry" after the stream ended: the same id goes through the details pull again.
        let (tx, rx) = oneshot::channel();
        handle_queue_download(&mut a, payload, tx).await;
        assert_eq!(rx.await.unwrap().id, "s5");
        let mut over = stream_metadata(metadata_service::LiveState::Live);
        over.as_mut().unwrap().live = None;
        handle_metadata_pulled(&mut a, "s5".to_string(), over).await;

        assert_eq!(a.store.queue_len(), 1, "the finished stream queues like any video");
        assert_eq!(a.store.get_meta("s5").unwrap().status.as_deref(), Some("queued"));
    }

    #[tokio::test]
    async fn a_queued_job_keeps_the_profile_options_it_was_started_with() {
        let (mut a, _events_rx, _cmd_rx) = test_actor();
        for i in 0..DEFAULT_MAX_CONCURRENT {
            a.store.insert_active(format!("busy-{i}"), dummy_active_meta(&format!("busy-{i}")));
        }
        update_meta_patch(&mut a.store, "q1", placeholder_patch("q1", "https://example.com/q1"));
        a.pending_job_inputs.insert("q1".to_string(), audio_flac_input());

        handle_metadata_pulled(&mut a, "q1".to_string(), some_metadata()).await;

        let queued = a.store.pop_front_queue().expect("queued");
        assert_eq!(queued.job.options, audio_flac_input().options);
        assert_eq!(queued.job.output_template.as_deref(), Some("%(title)s.%(ext)s"));
    }

    #[tokio::test]
    async fn a_job_paused_while_resolving_keeps_the_profile_options() {
        let (mut a, _events_rx, _cmd_rx) = test_actor();
        update_meta_patch(&mut a.store, "p1", placeholder_patch("p1", "https://example.com/p1"));
        a.pending_job_inputs.insert("p1".to_string(), audio_flac_input());
        a.pause_on_arrival.insert("p1".to_string());

        handle_metadata_pulled(&mut a, "p1".to_string(), some_metadata()).await;

        let held = a.store.take_held("p1").expect("held");
        assert_eq!(held.job.options, audio_flac_input().options);
    }

    #[tokio::test]
    async fn raising_max_concurrent_starts_queued_jobs() {
        let (mut a, _events_rx, _cmd_rx) = test_actor();
        a.max_concurrent = 1;
        a.store.insert_active("busy".to_string(), dummy_active_meta("busy"));
        let waiting = dummy_active_meta("waiting");
        update_meta_patch(&mut a.store, "waiting", placeholder_patch("waiting", "https://example.com/waiting"));
        a.store.push_queue(QueuedJob { job: waiting.job, safe_title: "Waiting".to_string(), resume_meta: None });

        handle_set_max_concurrent(&mut a, 2).await;

        assert_eq!(a.max_concurrent, 2);
        // Taken from the queue to start (the start itself fails here: no yt-dlp in tests).
        assert_eq!(a.store.queue_len(), 0);
    }

    #[tokio::test]
    async fn lowering_max_concurrent_keeps_running_jobs() {
        let (mut a, _events_rx, _cmd_rx) = test_actor();
        for i in 0..DEFAULT_MAX_CONCURRENT {
            a.store.insert_active(format!("busy-{i}"), dummy_active_meta(&format!("busy-{i}")));
        }
        handle_set_max_concurrent(&mut a, 1).await;
        assert_eq!(a.max_concurrent, 1);
        assert_eq!(a.store.active_len(), DEFAULT_MAX_CONCURRENT);
    }

    #[tokio::test]
    async fn max_concurrent_is_kept_between_1_and_5() {
        let (mut a, _events_rx, _cmd_rx) = test_actor();
        handle_set_max_concurrent(&mut a, 9).await;
        assert_eq!(a.max_concurrent, 5);
        handle_set_max_concurrent(&mut a, 0).await;
        assert_eq!(a.max_concurrent, 1);
    }

    // ---- update_meta_patch: title-merge rule ----------------------------------------------

    #[test]
    fn update_meta_patch_unknown_to_known_title_overwrites() {
        let mut store = DownloadStore::new();
        update_meta_patch(&mut store, "job-1", MetaPatch::default().title("~"));
        let result = update_meta_patch(&mut store, "job-1", MetaPatch::default().title("Real Title"));
        assert_eq!(result.title.as_deref(), Some("Real Title"));
    }

    #[test]
    fn update_meta_patch_known_to_unknown_title_does_not_overwrite() {
        let mut store = DownloadStore::new();
        update_meta_patch(&mut store, "job-1", MetaPatch::default().title("Real Title"));
        let result = update_meta_patch(&mut store, "job-1", MetaPatch::default().title("~"));
        assert_eq!(result.title.as_deref(), Some("Real Title"));
    }

    #[test]
    fn update_meta_patch_unknown_to_unknown_title_does_not_overwrite() {
        let mut store = DownloadStore::new();
        // Seeded directly via `set_meta` (a plain overwrite) rather than through
        // `update_meta_patch`: an unknownish incoming title against an ABSENT existing title never
        // actually gets stored (see `update_meta_patch_absent_title_stays_absent_when_patched_with_
        // an_unknownish_title` below) — to exercise "unknown existing -> unknown incoming", the
        // existing title must concretely already BE some unknownish string, which requires
        // bypassing the merge logic to set up.
        store.set_meta(
            "job-1",
            DownloadStatus { title: Some("unknown".to_string()), ..Default::default() },
        );
        let result = update_meta_patch(&mut store, "job-1", MetaPatch::default().title("~"));
        assert_eq!(result.title.as_deref(), Some("unknown"));
    }

    #[test]
    fn update_meta_patch_absent_title_stays_absent_when_patched_with_an_unknownish_title() {
        // Documents the real (and easy-to-miss) title-merge consequence exercised by
        // `get_meta_reflects_the_placeholder_status_set_by_queue_download` above: patching an
        // absent title with an unknownish one (e.g. `"~"`) does NOT store the unknownish value —
        // the else-branch of the title merge
        // keeps `existing.title`, which is `None` here, not `patch.title`.
        let mut store = DownloadStore::new();
        let result = update_meta_patch(&mut store, "job-1", MetaPatch::default().title("~"));
        assert_eq!(result.title, None);
    }

    #[test]
    fn update_meta_patch_absent_to_known_title_overwrites() {
        let mut store = DownloadStore::new();
        let result = update_meta_patch(&mut store, "job-1", MetaPatch::default().title("Real Title"));
        assert_eq!(result.title.as_deref(), Some("Real Title"));
    }

    #[test]
    fn update_meta_patch_non_title_fields_always_overwrite_regardless_of_title_state() {
        let mut store = DownloadStore::new();
        update_meta_patch(&mut store, "job-1", MetaPatch::default().title("Real Title").percent(10.0));
        // The title in this patch is unknownish and must be rejected, but the non-title fields in
        // the SAME patch must still apply — per-field independence.
        let result = update_meta_patch(
            &mut store,
            "job-1",
            MetaPatch::default().title("~").percent(55.0).status("downloading"),
        );
        assert_eq!(result.title.as_deref(), Some("Real Title"), "title merge rule still applies");
        assert_eq!(result.percent, Some(55.0), "non-title fields overwrite unconditionally");
        assert_eq!(result.status.as_deref(), Some("downloading"));
    }

    #[test]
    fn update_meta_patch_fields_omitted_from_the_patch_are_left_untouched() {
        let mut store = DownloadStore::new();
        update_meta_patch(
            &mut store,
            "job-1",
            MetaPatch::default().title("Real Title").percent(10.0).status("metadata"),
        );
        let result = update_meta_patch(&mut store, "job-1", MetaPatch::default().percent(20.0));
        assert_eq!(result.percent, Some(20.0));
        assert_eq!(result.title.as_deref(), Some("Real Title"), "omitted fields must not be cleared");
        assert_eq!(result.status.as_deref(), Some("metadata"));
    }

    // ---- GetMeta / GetLogs round-tripping real data ----------------------------------------

    #[tokio::test]
    async fn push_log_and_emit_appends_to_the_store_and_emits_a_download_log_event() {
        let mut store = DownloadStore::new();
        let (events_tx, mut events_rx) = mpsc::channel(64);

        push_log_and_emit(&mut store, &events_tx, "job-1", "hello").await;
        push_log_and_emit(&mut store, &events_tx, "job-1", "world").await;

        assert_eq!(store.get_logs("job-1"), vec!["hello".to_string(), "world".to_string()]);

        let mut lines = Vec::new();
        while let Ok(event) = events_rx.try_recv() {
            assert_eq!(event.channel, "download:log");
            assert_eq!(event.payload["id"].as_str(), Some("job-1"));
            lines.push(event.payload["line"].as_str().unwrap().to_string());
        }
        assert_eq!(lines, vec!["hello".to_string(), "world".to_string()]);
    }

    #[tokio::test]
    async fn get_meta_and_get_logs_round_trip_real_data_through_the_actor() {
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        let queued = handle.queue_download(sample_payload("https://example.com/roundtrip")).await.unwrap();

        // update_meta_patch was exercised by queue_download's own placeholder patch above; GetMeta
        // must reflect exactly what it produced.
        let meta = handle.get_meta(queued.id.clone()).await.unwrap().unwrap();
        assert_eq!(meta.id.as_deref(), Some(queued.id.as_str()));
        assert_eq!(meta.url.as_deref(), Some("https://example.com/roundtrip"));

        // GetLogs for a job nothing has logged against yet must be honestly empty, not an error.
        let logs = handle.get_logs(queued.id).await.unwrap();
        assert_eq!(logs, LogsResponse::default());
    }

    // ---- dependency install gate --------------------------------------------------------

    #[tokio::test]
    async fn install_is_refused_while_downloads_are_active() {
        // Empty manager, through the real handle/actor round trip.
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        assert!(!handle.has_active_or_queued().await.unwrap());

        // Seeded directly (no real yt-dlp / network): a queued job counts.
        let (mut a, _ev, _c) = test_actor();
        assert!(!has_active_or_queued(&a));
        let q = dummy_active_meta("q1");
        a.store.push_queue(QueuedJob { job: q.job.clone(), safe_title: "q".into(), resume_meta: None });
        assert!(has_active_or_queued(&a));

        // A running job counts.
        let (mut a, _ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        assert!(has_active_or_queued(&a));

        // A job still resolving its metadata is about to be queued or started: it counts.
        let (mut a, _ev, _c) = test_actor();
        a.pending_job_inputs.insert("m1".to_string(), PendingJobInput::default());
        assert!(has_active_or_queued(&a));

        // Paused and held jobs have no running process: they do not count.
        let (mut a, _ev, _c) = test_actor();
        a.store.insert_paused("p1".to_string(), dummy_active_meta("p1"));
        let h = dummy_active_meta("h1");
        a.store.hold(QueuedJob { job: h.job.clone(), safe_title: "h".into(), resume_meta: None });
        assert!(!has_active_or_queued(&a));
    }

    // ---- Lifecycle (lines, exit, cancel/pause/resume, queue, metadata retry) ----

    fn test_actor() -> (Actor, mpsc::Receiver<DownloadEvent>, mpsc::Receiver<DownloadCommand>) {
        let (events_tx, events_rx) = mpsc::channel(512);
        let (cmd_tx, cmd_rx) = mpsc::channel(64);
        (Actor::new(cmd_tx, events_tx), events_rx, cmd_rx)
    }

    fn drain(rx: &mut mpsc::Receiver<DownloadEvent>) -> Vec<DownloadEvent> {
        let mut out = Vec::new();
        while let Ok(ev) = rx.try_recv() {
            out.push(ev);
        }
        out
    }

    fn channels(events: &[DownloadEvent]) -> Vec<&'static str> {
        events.iter().map(|e| e.channel).collect()
    }

    /// An active meta whose "process" is a pid `taskkill` can never find, so kill attempts in
    /// these tests are harmless no-ops.
    /// The fake pid `running_meta` jobs run under; events from any other pid are stale.
    const RUN_PID: u32 = u32::MAX;

    fn running_meta(id: &str) -> DownloadMeta {
        let mut meta = dummy_active_meta(id);
        meta.child_pid = Some(RUN_PID);
        meta
    }

    fn insert_running(a: &mut Actor, id: &str) {
        a.store.insert_active(id.to_string(), running_meta(id));
        update_meta_patch(&mut a.store, id, MetaPatch::default().id(id).status("downloading").title("Busy Job"));
    }

    const LEGACY_PROGRESS: &str = "[download]  42.0% of   10.5MiB at    1.2MiB/s ETA 00:30";

    #[tokio::test]
    async fn line_with_progress_updates_meta_and_emits_download_progress() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        handle_line(&mut a, "j1".into(), RUN_PID, LEGACY_PROGRESS.into(), false).await;

        let events = drain(&mut ev);
        assert_eq!(channels(&events), vec!["download:progress"]);
        assert_eq!(events[0].payload["percent"], json!(42));
        assert_eq!(events[0].payload["status"], json!("downloading"));
        assert_eq!(events[0].payload["paused"], json!(false));
        assert!(events[0].payload.get("totalSize").is_some());
        let meta = a.store.get_meta("j1").unwrap();
        assert_eq!(meta.percent, Some(42.0));
        assert_eq!(meta.status.as_deref(), Some("downloading"));
        assert!(a.store.get_logs("j1").is_empty(), "progress lines are not logged");
    }

    #[tokio::test]
    async fn non_progress_line_is_logged_and_emitted_as_download_log() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        handle_line(&mut a, "j1".into(), RUN_PID, "[youtube] abc: Downloading webpage".into(), false).await;

        assert_eq!(channels(&drain(&mut ev)), vec!["download:log"]);
        assert_eq!(a.store.get_logs("j1"), vec!["[youtube] abc: Downloading webpage".to_string()]);
    }

    #[tokio::test]
    async fn error_line_is_logged_and_also_emits_download_error() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        handle_line(&mut a, "j1".into(), RUN_PID, "ERROR: Video unavailable".into(), true).await;

        let events = drain(&mut ev);
        assert_eq!(channels(&events), vec!["download:log", "download:error"]);
        assert_eq!(events[1].payload, json!({ "id": "j1", "error": "Video unavailable", "status": "error" }));
        assert_eq!(a.store.get_meta("j1").unwrap().error.as_deref(), Some("Video unavailable"));
    }

    #[tokio::test]
    async fn lines_are_ignored_for_unknown_done_or_killed_jobs() {
        let (mut a, mut ev, _c) = test_actor();
        handle_line(&mut a, "ghost".into(), RUN_PID, "anything".into(), false).await;
        insert_running(&mut a, "done");
        a.store.get_active_mut("done").unwrap().done = true;
        handle_line(&mut a, "done".into(), RUN_PID, "anything".into(), false).await;
        assert!(drain(&mut ev).is_empty());
    }

    #[tokio::test]
    async fn lines_record_output_candidates_on_the_active_meta() {
        let (mut a, _ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        handle_line(&mut a, "j1".into(), RUN_PID, "[download] Destination: clip.mp4".into(), false).await;
        let candidates = &a.store.get_active("j1").unwrap().output_candidates;
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].kind, "destination");
    }

    #[tokio::test]
    async fn nonzero_exit_reports_the_last_stderr_line_as_the_error() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        handle_line(&mut a, "j1".into(), RUN_PID, "WARNING: boom happened".into(), true).await;
        drain(&mut ev);
        handle_process_exited(&mut a, "j1".into(), RUN_PID, Some(1)).await;

        let events = drain(&mut ev);
        assert_eq!(channels(&events), vec!["download:error"]);
        assert_eq!(events[0].payload, json!({ "id": "j1", "error": "WARNING: boom happened", "status": "error" }));
        assert!(!a.store.has_active("j1"));
        assert_eq!(a.store.get_meta("j1").unwrap().status.as_deref(), Some("error"));
    }

    #[tokio::test]
    async fn log_lines_are_masked_before_emit() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        {
            let o = &mut a.store.get_active_mut("j1").unwrap().job.options;
            o.video_password = "hunter2".into();
            o.proxy = "http://bob:pw9@h:1".into();
        }
        let line = "[debug] Command-line config: ['--video-password=hunter2', '--proxy=http://bob:pw9@h:1']";
        handle_line(&mut a, "j1".into(), RUN_PID, line.into(), true).await;
        handle_line(&mut a, "j1".into(), RUN_PID, "WARNING: wrong password hunter2".into(), true).await;
        let events = drain(&mut ev);
        let logged: Vec<String> = events.iter().filter(|e| e.channel == "download:log").map(|e| e.payload["line"].as_str().unwrap().to_string()).collect();
        assert_eq!(
            logged,
            [
                "[debug] Command-line config: ['--video-password=PRIVATE', '--proxy=http://PRIVATE@h:1']",
                "WARNING: wrong password PRIVATE"
            ]
        );
        assert_eq!(a.last_stderr.get("j1").map(String::as_str), Some("WARNING: wrong password PRIVATE"));
        assert!(!format!("{:?}", a.store.get_active("j1").unwrap().output_candidates).contains("hunter2"));
        handle_line(&mut a, "j1".into(), RUN_PID, "ERROR: bad password hunter2".into(), true).await;
        let events = drain(&mut ev);
        let error = events.iter().find(|e| e.channel == "download:error").unwrap();
        assert_eq!(error.payload["error"], json!("bad password PRIVATE"));
    }

    #[tokio::test]
    async fn a_run_works_out_its_secrets_once_and_a_new_run_again() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        a.store.get_active_mut("j1").unwrap().job.options.video_password = "first9".into();
        handle_line(&mut a, "j1".into(), RUN_PID, "WARNING: first9".into(), true).await;
        assert_eq!(a.line_secrets.get("j1").map(|(pid, _)| *pid), Some(RUN_PID));
        // A new run of the same id (a restart) may send other secrets.
        let next_pid = RUN_PID - 1;
        {
            let m = a.store.get_active_mut("j1").unwrap();
            m.job.options.video_password = "second9".into();
            m.child_pid = Some(next_pid);
        }
        handle_line(&mut a, "j1".into(), next_pid, "WARNING: second9".into(), true).await;
        let logged: Vec<String> = drain(&mut ev).iter().filter(|e| e.channel == "download:log").map(|e| e.payload["line"].as_str().unwrap().to_string()).collect();
        assert_eq!(logged, ["WARNING: PRIVATE", "WARNING: PRIVATE"]);
        handle_process_exited(&mut a, "j1".into(), next_pid, Some(1)).await;
        assert!(!a.line_secrets.contains_key("j1"));
        insert_running(&mut a, "j2");
        handle_line(&mut a, "j2".into(), RUN_PID, "x".into(), true).await;
        let (tx, _rx) = oneshot::channel();
        handle_cancel(&mut a, "j2".into(), tx).await;
        assert!(!a.line_secrets.contains_key("j2"));
    }

    #[tokio::test]
    async fn verbose_failure_keeps_error_line() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        for line in [
            "ERROR: [youtube] abc: Video unavailable",
            "Traceback (most recent call last):",
            "  File \"yt_dlp\\YoutubeDL.py\", line 1, in wrapper",
            "    raise ExtractorError(msg)",
            "yt_dlp.utils.ExtractorError: Video unavailable",
            "[debug] Exiting",
        ] {
            handle_line(&mut a, "j1".into(), RUN_PID, line.into(), true).await;
        }
        drain(&mut ev);
        handle_process_exited(&mut a, "j1".into(), RUN_PID, Some(1)).await;
        let events = drain(&mut ev);
        assert_eq!(events[0].payload["error"], json!("[youtube] abc: Video unavailable"));
        assert!(!a.last_error_line.contains_key("j1"));
    }

    #[tokio::test]
    async fn a_numeric_password_does_not_break_progress() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        a.store.get_active_mut("j1").unwrap().job.options.video_password = "2024".into();
        handle_line(&mut a, "j1".into(), RUN_PID, "5202400|10485760|1048576|10485760|30|15".into(), false).await;
        let events = drain(&mut ev);
        assert_eq!(channels(&events), vec!["download:progress"]);
        assert_eq!(events[0].payload["percent"], json!(50));
    }

    #[tokio::test]
    async fn a_password_in_the_title_keeps_the_real_file_name() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        a.store.get_active_mut("j1").unwrap().job.options.video_password = "wedding".into();
        handle_line(&mut a, "j1".into(), RUN_PID, "[download] Destination: Our wedding.mp4".into(), false).await;
        let candidates = format!("{:?}", a.store.get_active("j1").unwrap().output_candidates);
        assert!(candidates.contains("Our wedding.mp4"), "{candidates}");
        // What leaves the actor is still masked.
        let events = drain(&mut ev);
        let logged: Vec<&str> = events.iter().filter(|e| e.channel == "download:log").map(|e| e.payload["line"].as_str().unwrap()).collect();
        assert_eq!(logged, ["[download] Destination: Our PRIVATE.mp4"]);
    }

    #[tokio::test]
    async fn failure_without_error_line_uses_last_plain_stderr() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        for line in ["WARNING: first", "WARNING: boom happened", "[debug] ffmpeg exited", "Traceback (most recent call last):", "  File \"x.py\", line 2"] {
            handle_line(&mut a, "j1".into(), RUN_PID, line.into(), true).await;
        }
        drain(&mut ev);
        handle_process_exited(&mut a, "j1".into(), RUN_PID, Some(1)).await;
        assert_eq!(drain(&mut ev)[0].payload["error"], json!("WARNING: boom happened"));
    }

    #[tokio::test]
    async fn debug_lines_are_not_output_candidates() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        for line in [
            r"[debug] Command-line config: ['-o', 'C:\\out\\x.mp4', '--download-archive', 'a.txt']",
            "[debug] [download] x has already been recorded in the archive",
            "[debug] Merger: Destination: C:\\out\\y.mp4",
        ] {
            handle_line(&mut a, "j1".into(), RUN_PID, line.into(), false).await;
        }
        assert!(a.store.get_active("j1").unwrap().output_candidates.is_empty());
        assert!(!a.archive_skipped.contains("j1"));
        // Still shown in the terminal view.
        assert_eq!(drain(&mut ev).iter().filter(|e| e.channel == "download:log").count(), 3);
    }

    #[tokio::test]
    async fn nonzero_exit_without_stderr_uses_a_generic_message() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        handle_process_exited(&mut a, "j1".into(), RUN_PID, Some(2)).await;
        assert_eq!(drain(&mut ev)[0].payload["error"], json!("Download failed with code 2"));
    }

    #[tokio::test]
    async fn exit_while_stopping_for_pause_moves_the_job_to_paused() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        a.store.get_active_mut("j1").unwrap().stopping_for_pause = true;
        handle_process_exited(&mut a, "j1".into(), RUN_PID, Some(1)).await;

        let events = drain(&mut ev);
        assert_eq!(channels(&events), vec!["download:status"]);
        assert_eq!(events[0].payload, json!({ "id": "j1", "status": "paused", "paused": true }));
        assert!(!a.store.has_active("j1"));
        let paused = a.store.get_paused("j1").unwrap();
        assert!(paused.paused && !paused.stopping_for_pause && paused.child_pid.is_none());
    }

    #[tokio::test]
    async fn exit_for_a_job_that_is_no_longer_active_is_ignored() {
        let (mut a, mut ev, _c) = test_actor();
        handle_process_exited(&mut a, "ghost".into(), RUN_PID, Some(0)).await;
        assert!(drain(&mut ev).is_empty());
    }

    #[tokio::test]
    async fn dry_run_completes_without_file() {
        let (mut a, mut ev, mut cmds) = test_actor();
        insert_running(&mut a, "j1");
        a.store.get_active_mut("j1").unwrap().job.options.dry_run = true;
        handle_line(&mut a, "j1".into(), RUN_PID, "[download] Destination: clip.mp4".into(), false).await;
        drain(&mut ev);
        handle_process_exited(&mut a, "j1".into(), RUN_PID, Some(0)).await;
        let events = drain(&mut ev);
        let complete = events.iter().find(|e| e.channel == "download:complete").expect("completes at once");
        assert_eq!(complete.payload["skipped"], json!("dryRun"));
        assert_eq!(complete.payload["status"], json!("completed"));
        assert!(complete.payload.get("path").is_none());
        let meta = a.store.get_meta("j1").unwrap();
        assert_eq!((meta.skipped.as_deref(), meta.status.as_deref(), meta.path.as_deref()), (Some("dryRun"), Some("completed"), None));
        // No file lookup was started.
        assert!(cmds.try_recv().is_err());
        assert!(!a.store.has_active("j1"));
    }

    #[tokio::test]
    async fn a_failed_trial_says_so_on_its_error() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        a.store.get_active_mut("j1").unwrap().job.options.dry_run = true;
        handle_line(&mut a, "j1".into(), RUN_PID, "ERROR: Unsupported URL".into(), true).await;
        let events = drain(&mut ev);
        let error = events.iter().find(|e| e.channel == "download:error").unwrap();
        assert_eq!(error.payload["dryRun"], json!(true));
        handle_process_exited(&mut a, "j1".into(), RUN_PID, Some(1)).await;
        let events = drain(&mut ev);
        let error = events.iter().find(|e| e.channel == "download:error").unwrap();
        assert_eq!(error.payload["dryRun"], json!(true));
    }

    #[tokio::test]
    async fn a_trial_is_marked_on_its_status() {
        let (mut a, mut ev, _c) = test_actor();
        let mut payload = sample_payload("https://example.com/video");
        payload.options.dry_run = true;
        let (tx, _rx) = oneshot::channel();
        handle_queue_download(&mut a, payload, tx).await;
        let status = drain(&mut ev).into_iter().find(|e| e.channel == "download:status").unwrap();
        assert_eq!(status.payload["dryRun"], json!(true));
        let id = status.payload["id"].as_str().unwrap().to_string();
        assert_eq!(a.store.get_meta(&id).unwrap().dry_run, Some(true));
        // A normal start carries no mark.
        let (tx, _rx) = oneshot::channel();
        handle_queue_download(&mut a, sample_payload("https://example.com/other"), tx).await;
        let status = drain(&mut ev).into_iter().find(|e| e.channel == "download:status").unwrap();
        assert!(status.payload.get("dryRun").is_none());
    }

    #[tokio::test]
    async fn zero_exit_resolves_the_output_file_in_the_background_then_completes() {
        let dir = std::env::temp_dir().join(format!("arcfall-47b-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("My Clip.mp4");
        std::fs::write(&file, b"data").unwrap();

        let (mut a, mut ev, mut cmds) = test_actor();
        let mut meta = running_meta("j1");
        meta.job.output_dir = dir.to_string_lossy().to_string();
        meta.job.url = "https://example.com/watch".to_string();
        meta.job.title = "~".to_string();
        meta.run_started_at = Some(now_ms());
        a.store.insert_active("j1".to_string(), meta);
        update_meta_patch(&mut a.store, "j1", MetaPatch::default().id("j1").title("~"));
        handle_line(&mut a, "j1".into(), RUN_PID, format!(r#"[Merger] Merging formats into "{}""#, file.display()), false).await;
        drain(&mut ev);

        handle_process_exited(&mut a, "j1".into(), RUN_PID, Some(0)).await;
        assert!(!a.store.has_active("j1"));
        let cmd = tokio::time::timeout(std::time::Duration::from_secs(5), cmds.recv()).await.unwrap().unwrap();
        let DownloadCommand::OutputResolved { meta, final_path, .. } = cmd else {
            panic!("expected OutputResolved");
        };
        assert_eq!(final_path.as_deref(), Some(file.to_string_lossy().as_ref()));
        handle_output_resolved(&mut a, meta, final_path, false).await;

        let events = drain(&mut ev);
        assert_eq!(channels(&events), vec!["download:complete"]);
        let p = &events[0].payload;
        assert_eq!(p["status"], json!("completed"));
        assert_eq!(p["percent"], json!(100));
        assert_eq!(p["title"], json!("My Clip"), "unknownish title falls back to the file's base name");
        assert_eq!(a.store.get_meta("j1").unwrap().status.as_deref(), Some("completed"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn output_resolved_carries_the_tv_warning_only_when_there_is_one() {
        for warn in [true, false] {
            let (mut a, mut ev, _cmds) = test_actor();
            let mut meta = running_meta("j1");
            meta.done = true;
            update_meta_patch(&mut a.store, "j1", MetaPatch::default().id("j1").title("Clip"));
            meta.job.title = "Clip".to_string();
            handle_output_resolved(&mut a, meta, Some(r"C:\a\Clip.mp4".to_string()), warn).await;
            let events = drain(&mut ev);
            assert_eq!(channels(&events), vec!["download:complete"]);
            let p = &events[0].payload;
            if warn {
                assert_eq!(p["tvWarn"], json!(true));
            } else {
                assert!(p.get("tvWarn").is_none(), "{p}");
            }
            // A page that reloads reads the warning back from the meta.
            assert_eq!(a.store.get_meta("j1").unwrap().tv_warn, warn.then_some(true));
        }
    }

    #[tokio::test]
    async fn a_new_run_without_a_tv_warning_clears_the_old_one() {
        let (mut a, _ev, _cmds) = test_actor();
        update_meta_patch(&mut a.store, "j1", MetaPatch::default().id("j1").title("Clip"));
        let mut meta = running_meta("j1");
        meta.done = true;
        meta.job.title = "Clip".to_string();
        handle_output_resolved(&mut a, meta.clone(), Some(r"C:\a\Clip.mp4".to_string()), true).await;
        handle_output_resolved(&mut a, meta, Some(r"C:\a\Clip.mp4".to_string()), false).await;
        assert_eq!(a.store.get_meta("j1").unwrap().tv_warn, None);
    }

    #[tokio::test]
    async fn archive_skip_completes_without_path() {
        let (mut a, mut ev, mut cmds) = test_actor();
        let mut meta = running_meta("j1");
        meta.run_started_at = Some(now_ms());
        a.store.insert_active("j1".to_string(), meta);
        handle_line(&mut a, "j1".into(), RUN_PID, "[download] abc: Clip has already been recorded in the archive".into(), false).await;
        drain(&mut ev);
        handle_process_exited(&mut a, "j1".into(), RUN_PID, Some(0)).await;
        // Nothing to look for: no file search and no ffprobe run, the card completes at once.
        let events = drain(&mut ev);
        assert!(cmds.try_recv().is_err(), "an archive skip must not resolve (or probe) an output file");
        assert!(!a.archive_skipped.contains("j1"));
        assert_eq!(channels(&events), vec!["download:complete"]);
        let p = &events[0].payload;
        assert_eq!((p["status"].clone(), p["percent"].clone(), p["skipped"].clone()), (json!("completed"), json!(100), json!("archive")));
        assert!(p["path"].is_null());
        let stored = a.store.get_meta("j1").unwrap();
        assert_eq!((stored.status.as_deref(), stored.skipped.as_deref(), stored.path.as_deref()), (Some("completed"), Some("archive"), None));
    }

    #[tokio::test]
    async fn an_archive_line_with_a_quoted_title_is_still_a_skip() {
        // A title like `Watch "AC/DC live"` must not turn the archive line into an output candidate.
        let (mut a, mut ev, _cmds) = test_actor();
        let mut meta = running_meta("j1");
        meta.run_started_at = Some(now_ms());
        a.store.insert_active("j1".to_string(), meta);
        let line = r#"[download] 123: Watch "AC/DC live" has already been recorded in the archive"#;
        handle_line(&mut a, "j1".into(), RUN_PID, line.into(), false).await;
        drain(&mut ev);
        assert!(a.archive_skipped.contains("j1"));
        assert!(a.store.get_active("j1").unwrap().output_candidates.is_empty());
    }

    const ARCHIVE_LINE: &str = "[download] abc: Clip has already been recorded in the archive";

    #[tokio::test]
    async fn a_failed_run_clears_the_archive_mark() {
        let (mut a, _ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        handle_line(&mut a, "j1".into(), RUN_PID, ARCHIVE_LINE.into(), false).await;
        handle_process_exited(&mut a, "j1".into(), RUN_PID, Some(1)).await;
        assert!(!a.archive_skipped.contains("j1"));
    }

    #[tokio::test]
    async fn a_cancelled_run_clears_the_archive_mark() {
        let (mut a, _ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        handle_line(&mut a, "j1".into(), RUN_PID, ARCHIVE_LINE.into(), false).await;
        assert!(cancel(&mut a, "j1").await);
        assert!(!a.archive_skipped.contains("j1"));
    }

    #[tokio::test]
    async fn a_paused_run_clears_the_archive_mark() {
        let (mut a, _ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        handle_line(&mut a, "j1".into(), RUN_PID, ARCHIVE_LINE.into(), false).await;
        a.store.get_active_mut("j1").unwrap().stopping_for_pause = true;
        handle_process_exited(&mut a, "j1".into(), RUN_PID, Some(1)).await;
        assert!(!a.archive_skipped.contains("j1"));
    }

    #[tokio::test]
    async fn output_resolved_without_a_file_emits_error_and_marks_the_meta() {
        let (mut a, mut ev, _c) = test_actor();
        handle_output_resolved(&mut a, running_meta("j1"), None, false).await;
        let events = drain(&mut ev);
        assert_eq!(channels(&events), vec!["download:error"]);
        assert_eq!(events[0].payload["error"], json!("Download finished but no output file was found"));
        assert_eq!(a.store.get_meta("j1").unwrap().status.as_deref(), Some("error"));
    }

    #[tokio::test]
    async fn finishing_a_job_starts_the_next_queued_one() {
        let (mut a, _ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        let mut paused_next = dummy_active_meta("next");
        paused_next.done = true; // start_paused_meta refuses it, so nothing is spawned
        a.store.push_queue(QueuedJob { job: paused_next.job.clone(), safe_title: "x".into(), resume_meta: Some(paused_next) });
        handle_process_exited(&mut a, "j1".into(), RUN_PID, Some(1)).await;
        assert_eq!(a.store.queue_len(), 0, "the queue head must be taken once a slot frees up");
    }

    #[tokio::test]
    async fn cancel_active_marks_cancelled_and_ignores_later_lines_and_exit() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        assert!(cancel(&mut a, "j1").await);
        let events = drain(&mut ev);
        assert_eq!(channels(&events), vec!["download:status"]);
        assert_eq!(events[0].payload, json!({ "id": "j1", "status": "cancelled", "paused": false }));
        assert!(!a.store.has_active("j1"));

        handle_line(&mut a, "j1".into(), RUN_PID, "ERROR: late".into(), true).await;
        handle_process_exited(&mut a, "j1".into(), RUN_PID, Some(1)).await;
        assert!(drain(&mut ev).is_empty());
        assert_eq!(a.store.get_meta("j1").unwrap().status.as_deref(), Some("cancelled"));
    }

    #[tokio::test]
    async fn cancel_paused_and_cancel_queued_both_succeed() {
        let (mut a, mut ev, _c) = test_actor();
        for i in 0..DEFAULT_MAX_CONCURRENT {
            insert_running(&mut a, &format!("busy-{i}")); // keeps start_next_from_queue a no-op
        }
        a.store.insert_paused("p1".to_string(), dummy_active_meta("p1"));
        let q = dummy_active_meta("q1");
        a.store.push_queue(QueuedJob { job: q.job.clone(), safe_title: "q".into(), resume_meta: None });

        assert!(cancel(&mut a, "p1").await);
        assert!(!a.store.has_paused("p1"));
        assert_eq!(a.store.queue_len(), 1, "other queued jobs stay queued while no slot is free");
        assert!(cancel(&mut a, "q1").await);
        assert_eq!(a.store.queue_len(), 0);
        assert_eq!(channels(&drain(&mut ev)), vec!["download:status", "download:status"]);
        assert_eq!(a.store.get_meta("q1").unwrap().status.as_deref(), Some("cancelled"));
    }

    /// Pauses through the same reply path the actor loop uses and waits for the reply.
    async fn pause(a: &mut Actor, id: &str) -> bool {
        let (tx, rx) = oneshot::channel();
        handle_pause(a, id.to_string(), tx).await;
        rx.await.expect("pause must always reply")
    }

    fn spawn_ping() -> std::process::Child {
        std::process::Command::new("ping")
            .args(["-t", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("ping should be available on Windows")
    }

    /// True if `child` has exited within a grace far shorter than taskkill's own runtime.
    fn exited_promptly(child: &mut std::process::Child) -> bool {
        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(50);
        loop {
            if let Ok(Some(_)) = child.try_wait() {
                return true;
            }
            if std::time::Instant::now() > deadline {
                let _ = child.kill();
                return false;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }

    /// Graceful quit (installer / tray Quit): every running yt-dlp tree is stopped and kept as
    /// paused (its `.part` stays), and nothing new starts from the queue afterwards.
    #[tokio::test]
    async fn stop_all_processes_stops_every_active_job() {
        let (mut a, _ev, _c) = test_actor();
        let mut c1 = spawn_ping();
        let mut c2 = spawn_ping();
        let mut m1 = dummy_active_meta("j1");
        m1.child_pid = Some(c1.id());
        let mut m2 = dummy_active_meta("j2");
        m2.child_pid = Some(c2.id());
        a.store.insert_active("j1".to_string(), m1);
        a.store.insert_active("j2".to_string(), m2);
        a.store.push_queue(QueuedJob {
            job: dummy_active_meta("q1").job,
            safe_title: "safe-q1".into(),
            resume_meta: None,
        });

        assert_eq!(handle_stop_all(&mut a).await, 2);
        assert!(exited_promptly(&mut c1) && exited_promptly(&mut c2), "trees must be dead on reply");
        assert!(a.store.get_active("j1").unwrap().stopping_for_pause);
        assert!(a.store.get_active("j2").unwrap().stopping_for_pause);

        start_next_from_queue(&mut a).await;
        assert_eq!(a.store.queue_len(), 1, "the queue must not start while shutting down");
    }

    /// "When done: Shut down" stops everything first; when Windows then refuses to shut down the
    /// app stays open, and the queue must work again.
    #[tokio::test]
    async fn resume_queue_after_stop_all_lets_the_queue_run_again() {
        let (mut a, _ev, _c) = test_actor();
        handle_stop_all(&mut a).await;
        assert!(a.shutting_down);
        handle_resume_queue(&mut a).await;
        assert!(!a.shutting_down, "a failed shutdown must not leave the queue stopped");
    }

    /// Like cancel, the pause reply waits for the kill, so the UI never sees progress from a
    /// process it was told is paused.
    #[tokio::test]
    async fn pause_replies_only_after_the_process_is_killed() {
        let (mut a, _ev, _c) = test_actor();
        let mut child = spawn_ping();
        let mut meta = dummy_active_meta("j1");
        meta.child_pid = Some(child.id());
        a.store.insert_active("j1".to_string(), meta);

        assert!(pause(&mut a, "j1").await);
        assert!(exited_promptly(&mut child), "pause replied while the process was still running");
    }

    /// Cancels through the same reply path the actor loop uses and waits for the reply.
    async fn cancel(a: &mut Actor, id: &str) -> bool {
        let (tx, rx) = oneshot::channel();
        handle_cancel(a, id.to_string(), tx).await;
        rx.await.expect("cancel must always reply")
    }

    /// The Cancel reply must not arrive before the yt-dlp process tree is actually dead —
    /// otherwise an immediate restart of the same video can race the old process on the same
    /// `.part` file.
    #[tokio::test]
    async fn cancel_active_replies_only_after_the_process_is_killed() {
        let (mut a, _ev, _c) = test_actor();
        let mut child = std::process::Command::new("ping")
            .args(["-t", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("ping should be available on Windows");
        let mut meta = dummy_active_meta("j1");
        meta.child_pid = Some(child.id());
        a.store.insert_active("j1".to_string(), meta);

        assert!(cancel(&mut a, "j1").await);
        assert!(!a.store.has_active("j1"), "the job is removed as soon as cancel is handled");

        // taskkill /F returns once termination is done; allow only a tiny grace for the OS to
        // publish the exit status — far less than taskkill's own ~100-300 ms runtime.
        let deadline = std::time::Instant::now() + std::time::Duration::from_millis(50);
        let exited = loop {
            if let Ok(Some(_)) = child.try_wait() {
                break true;
            }
            if std::time::Instant::now() > deadline {
                break false;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        };
        if !exited {
            let _ = child.kill();
        }
        assert!(exited, "cancel replied while the process was still running");
    }

    #[tokio::test]
    async fn events_from_a_stale_process_of_a_reused_id_are_ignored() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1"); // current run: RUN_PID
        let stale_pid = 4242;
        handle_line(&mut a, "j1".into(), stale_pid, LEGACY_PROGRESS.into(), false).await;
        handle_line(&mut a, "j1".into(), stale_pid, "ERROR: from the old run".into(), true).await;
        handle_process_exited(&mut a, "j1".into(), stale_pid, Some(1)).await;

        assert!(drain(&mut ev).is_empty(), "stale events must not reach the frontend");
        assert!(a.store.has_active("j1"), "the current run must stay tracked");
        assert!(!a.last_stderr.contains_key("j1"));

        handle_process_exited(&mut a, "j1".into(), RUN_PID, Some(1)).await;
        assert!(!a.store.has_active("j1"), "the current run's own exit is still handled");
    }

    #[tokio::test]
    async fn a_restart_clears_the_archived_mark() {
        let (mut a, _ev, _cmds) = test_actor();
        update_meta_patch(&mut a.store, "j1", MetaPatch::default().id("j1").status("completed").skipped("archive"));
        let (tx, _rx) = oneshot::channel();
        let mut payload = sample_payload("https://example.com/again");
        payload.id = Some("j1".to_string());
        handle_queue_download(&mut a, payload, tx).await;
        assert_eq!(a.store.get_meta("j1").unwrap().skipped, None);
    }

    #[tokio::test]
    async fn an_archive_line_in_a_run_that_wrote_files_is_not_a_skip() {
        // Several entries (a list URL): some archived, others downloaded.
        let (mut a, mut ev, mut cmds) = test_actor();
        let dir = std::env::temp_dir().join(format!("arcfall-archive-mixed-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("Other.mp4");
        std::fs::write(&file, b"data").unwrap();
        let mut meta = running_meta("j1");
        meta.job.output_dir = dir.to_string_lossy().to_string();
        meta.run_started_at = Some(now_ms());
        a.store.insert_active("j1".to_string(), meta);
        handle_line(&mut a, "j1".into(), RUN_PID, "[download] abc: Clip has already been recorded in the archive".into(), false).await;
        handle_line(&mut a, "j1".into(), RUN_PID, format!(r#"[Merger] Merging formats into "{}""#, file.display()), false).await;
        drain(&mut ev);
        handle_process_exited(&mut a, "j1".into(), RUN_PID, Some(0)).await;
        let cmd = tokio::time::timeout(std::time::Duration::from_secs(5), cmds.recv()).await.unwrap().unwrap();
        let DownloadCommand::OutputResolved { meta, final_path, .. } = cmd else {
            panic!("expected OutputResolved");
        };
        handle_output_resolved(&mut a, meta, final_path, false).await;
        let events = drain(&mut ev);
        assert!(events[0].payload["skipped"].is_null(), "{:?}", events[0].payload);
        assert_eq!(events[0].payload["path"], json!(file.to_string_lossy()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn queueing_an_id_that_is_still_live_returns_the_existing_job() {
        let (mut a, _ev, mut cmds) = test_actor();
        insert_running(&mut a, "j1");
        let (tx, rx) = oneshot::channel();
        let mut payload = sample_payload("https://example.com/again");
        payload.id = Some("j1".to_string());
        handle_queue_download(&mut a, payload, tx).await;

        let reply = rx.await.unwrap();
        assert_eq!(reply.id, "j1");
        assert_eq!(reply.title, "Busy Job");
        assert_eq!(a.store.get_active("j1").unwrap().child_pid, Some(RUN_PID), "running job untouched");
        assert!(!a.pending_job_inputs.contains_key("j1"));
        assert!(cmds.try_recv().is_err(), "no second metadata pull is started");
    }

    #[tokio::test]
    async fn a_spawn_failure_moves_on_to_the_next_queued_job() {
        let (mut a, mut ev, _c) = test_actor();
        let missing_dir = std::env::temp_dir().join("arcfall-missing-dir-for-test").join("nope");
        for id in ["b", "c"] {
            let mut meta = dummy_active_meta(id);
            meta.job.output_dir = missing_dir.to_string_lossy().to_string();
            a.store.push_queue(QueuedJob { job: meta.job.clone(), safe_title: id.into(), resume_meta: None });
        }

        start_next_from_queue(&mut a).await;

        assert_eq!(a.store.queue_len(), 0, "C must be attempted after B fails to spawn");
        let errors = drain(&mut ev).into_iter().filter(|e| e.channel == "download:error").count();
        assert_eq!(errors, 2);
    }

    #[tokio::test]
    async fn cancel_unknown_id_returns_false() {
        let (mut a, mut ev, _c) = test_actor();
        assert!(!cancel(&mut a, "nope").await);
        assert!(drain(&mut ev).is_empty());
    }

    #[tokio::test]
    async fn pause_marks_stopping_and_rejects_repeat_or_non_running_jobs() {
        let (mut a, _ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        assert!(pause(&mut a, "j1").await);
        assert!(a.store.get_active("j1").unwrap().stopping_for_pause);
        assert!(!pause(&mut a, "j1").await, "already stopping");
        assert!(!pause(&mut a, "ghost").await);

        a.store.insert_active("noproc".to_string(), dummy_active_meta("noproc"));
        assert!(!pause(&mut a, "noproc").await, "no child process to stop");
    }

    #[tokio::test]
    async fn resume_when_at_capacity_requeues_at_the_front_as_queued() {
        let (mut a, mut ev, _c) = test_actor();
        for i in 0..DEFAULT_MAX_CONCURRENT {
            insert_running(&mut a, &format!("busy-{i}"));
        }
        let other = dummy_active_meta("other");
        a.store.push_queue(QueuedJob { job: other.job.clone(), safe_title: "o".into(), resume_meta: None });
        let mut p = dummy_active_meta("p1");
        p.paused = true;
        a.store.insert_paused("p1".to_string(), p);
        update_meta_patch(&mut a.store, "p1", MetaPatch::default().id("p1").percent(37.0));

        assert!(handle_resume(&mut a, "p1".into()).await);
        assert!(!a.store.has_paused("p1"));
        let head = a.store.pop_front_queue().unwrap();
        assert_eq!(head.job.id, "p1");
        assert!(head.resume_meta.is_some());
        let events = drain(&mut ev);
        assert_eq!(events[0].payload, json!({ "id": "p1", "status": "queued", "paused": false, "percent": 37.0 }));
    }

    #[tokio::test]
    async fn resume_rejects_jobs_that_are_not_paused() {
        let (mut a, _ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        assert!(!handle_resume(&mut a, "j1".into()).await);
        assert!(!handle_resume(&mut a, "ghost".into()).await);
    }

    // ---- metadata retry scheduler ---------------------------------------------------------

    fn seed_retry(a: &mut Actor, id: &str, start_time: i64, next_delay: u64) {
        a.meta_retries.insert(
            id.to_string(),
            MetaRetry { url: format!("https://example.com/{id}"), net: Vec::new(), start_time, next_delay, max_ms: 60000, timer_token: None },
        );
    }

    #[tokio::test]
    async fn queued_retry_past_its_deadline_applies_the_url_fallback_title() {
        let (mut a, mut ev, _c) = test_actor();
        update_meta_patch(&mut a.store, "q1", MetaPatch::default().id("q1").title("~").status("queued"));
        seed_retry(&mut a, "q1", now_ms() - 61_000, 2000);
        schedule_queued_retry(&mut a, "q1", None).await;

        let events = drain(&mut ev);
        assert_eq!(events[0].payload["title"], json!("example.com - q1"));
        assert_eq!(events[0].payload["status"], json!("queued"));
        assert_eq!(a.store.get_meta("q1").unwrap().title.as_deref(), Some("example.com - q1"));
    }

    #[tokio::test]
    async fn queued_retry_arms_a_timer_and_a_stale_token_is_ignored() {
        let (mut a, mut ev, mut cmds) = test_actor();
        update_meta_patch(&mut a.store, "q1", MetaPatch::default().id("q1").title("~").status("queued"));
        seed_retry(&mut a, "q1", now_ms(), 5);
        schedule_queued_retry(&mut a, "q1", None).await;
        let token = a.meta_retries["q1"].timer_token.expect("timer armed");

        let cmd = tokio::time::timeout(std::time::Duration::from_secs(2), cmds.recv()).await.unwrap().unwrap();
        assert!(matches!(cmd, DownloadCommand::QueuedRetryDue { ref id, token: t, .. } if id == "q1" && t == token));

        clear_retry(&mut a, "q1");
        handle_queued_retry_due(&mut a, "q1".into(), token, None).await;
        assert!(drain(&mut ev).is_empty());
        assert!(tokio::time::timeout(std::time::Duration::from_millis(50), cmds.recv()).await.is_err(), "no fetch started");
    }

    #[tokio::test]
    async fn queued_retry_fetch_with_a_title_updates_meta_and_stops_retrying() {
        let (mut a, mut ev, _c) = test_actor();
        update_meta_patch(&mut a.store, "q1", MetaPatch::default().id("q1").title("~").status("queued"));
        seed_retry(&mut a, "q1", now_ms(), 2000);
        let fetched = Ok(Some(metadata_service::Metadata { title: Some("Real".into()), uploader: Some("Chan".into()), thumb: None, live: None }));
        handle_queued_retry_fetched(&mut a, "q1".into(), Some("queued".into()), None, fetched).await;

        let events = drain(&mut ev);
        assert_eq!(events[0].payload, json!({ "id": "q1", "status": "queued", "title": "Real / Chan" }));
        assert_eq!(a.store.get_meta("q1").unwrap().title.as_deref(), Some("Real / Chan"));
        assert!(a.meta_retries["q1"].timer_token.is_none(), "no further retry armed");
    }

    #[tokio::test]
    async fn queued_retry_fetch_failure_rearms_with_a_2s_delay() {
        let (mut a, _ev, _c) = test_actor();
        update_meta_patch(&mut a.store, "q1", MetaPatch::default().id("q1").title("~").status("queued"));
        seed_retry(&mut a, "q1", now_ms(), 500);
        handle_queued_retry_fetched(&mut a, "q1".into(), Some("queued".into()), None, Err("boom".into())).await;
        assert_eq!(a.meta_retries["q1"].next_delay, 2000);
        assert!(a.meta_retries["q1"].timer_token.is_some());
    }

    #[tokio::test]
    async fn active_retry_fetch_with_a_title_updates_the_running_job_title() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        a.store.get_active_mut("j1").unwrap().job.title = "~".into();
        seed_retry(&mut a, "j1", now_ms(), 2000);
        let fetched = Ok(Some(metadata_service::Metadata { title: Some("Live".into()), uploader: None, thumb: Some("t.jpg".into()), live: None }));
        handle_active_retry_fetched(&mut a, "j1".into(), None, fetched).await;

        assert_eq!(a.store.get_active("j1").unwrap().job.title, "Live");
        let events = drain(&mut ev);
        assert_eq!(events[0].payload["title"], json!("Live"));
        assert_eq!(events[0].payload["thumb"], json!("t.jpg"));
        assert!(a.meta_retries["j1"].timer_token.is_none());
    }

    #[tokio::test]
    async fn active_retry_is_not_armed_for_jobs_with_a_known_title() {
        let (mut a, _ev, _c) = test_actor();
        insert_running(&mut a, "j1"); // job.title = "Busy Job"
        seed_retry(&mut a, "j1", now_ms(), 5);
        schedule_active_retry(&mut a, "j1", None).await;
        assert!(a.meta_retries["j1"].timer_token.is_none());
    }

    #[tokio::test]
    async fn start_fetch_done_with_a_title_updates_active_job_and_emits_status() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        a.store.get_active_mut("j1").unwrap().job.title = "~".into();
        let fetched = Some(metadata_service::Metadata { title: Some("Second Stage".into()), uploader: None, thumb: None, live: None });
        handle_start_fetch_done(&mut a, "j1".into(), fetched, Some("fb.jpg".into())).await;

        assert_eq!(a.store.get_active("j1").unwrap().job.title, "Second Stage");
        let events = drain(&mut ev);
        assert_eq!(events[0].payload, json!({ "id": "j1", "title": "Second Stage", "thumb": "fb.jpg" }));
    }

    #[tokio::test]
    async fn cancel_clears_any_armed_metadata_retry() {
        let (mut a, _ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        seed_retry(&mut a, "j1", now_ms(), 2000);
        a.meta_retries.get_mut("j1").unwrap().timer_token = Some(7);
        cancel(&mut a, "j1").await;
        assert!(a.meta_retries.get("j1").map_or(true, |r| r.timer_token.is_none()));
    }

    // `meta_retries` entries must not outlive their job.
    #[tokio::test]
    async fn cancelling_an_active_job_forgets_its_metadata_retry() {
        let (mut a, _ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        seed_retry(&mut a, "j1", now_ms(), 2000);
        cancel(&mut a, "j1").await;
        assert!(!a.meta_retries.contains_key("j1"));
    }

    #[tokio::test]
    async fn cancelling_queued_and_paused_jobs_forgets_their_metadata_retry() {
        let (mut a, _ev, _c) = test_actor();
        let queued = dummy_active_meta("q1");
        a.store.push_queue(QueuedJob { job: queued.job.clone(), safe_title: "x".into(), resume_meta: None });
        seed_retry(&mut a, "q1", now_ms(), 2000);
        a.store.insert_paused("p1".to_string(), dummy_active_meta("p1"));
        seed_retry(&mut a, "p1", now_ms(), 2000);

        assert!(cancel(&mut a, "q1").await);
        assert!(cancel(&mut a, "p1").await);
        assert!(a.meta_retries.is_empty());
    }

    #[tokio::test]
    async fn a_finished_process_forgets_its_metadata_retry_but_a_paused_one_keeps_it() {
        let (mut a, _ev, _c) = test_actor();
        insert_running(&mut a, "failed");
        seed_retry(&mut a, "failed", now_ms(), 2000);
        handle_process_exited(&mut a, "failed".into(), RUN_PID, Some(1)).await;
        assert!(!a.meta_retries.contains_key("failed"));

        insert_running(&mut a, "done");
        seed_retry(&mut a, "done", now_ms(), 2000);
        handle_process_exited(&mut a, "done".into(), RUN_PID, Some(0)).await;
        assert!(!a.meta_retries.contains_key("done"));

        insert_running(&mut a, "paused");
        a.store.get_active_mut("paused").unwrap().stopping_for_pause = true;
        seed_retry(&mut a, "paused", now_ms(), 2000);
        handle_process_exited(&mut a, "paused".into(), RUN_PID, None).await;
        assert!(a.meta_retries.contains_key("paused"), "resume reuses the paused job's retry state");
    }

    // ---- Pausing / cancelling jobs that have no process yet -------------------------

    fn fill_slots(a: &mut Actor) {
        for i in 0..DEFAULT_MAX_CONCURRENT {
            insert_running(a, &format!("busy-{i}"));
        }
    }

    fn queue_job(a: &mut Actor, id: &str) {
        let mut meta = dummy_active_meta(id);
        meta.job.title = "Queued Job".to_string();
        a.store.push_queue(QueuedJob { job: meta.job, safe_title: "Queued Job".to_string(), resume_meta: None });
        update_meta_patch(&mut a.store, id, MetaPatch::default().id(id).status("queued").title("Queued Job"));
    }

    #[tokio::test]
    async fn pausing_a_queued_job_holds_it_so_a_freed_slot_does_not_start_it() {
        let (mut a, mut ev, _c) = test_actor();
        fill_slots(&mut a);
        queue_job(&mut a, "q1");

        assert!(pause(&mut a, "q1").await, "a queued job can be paused");
        assert!(!a.store.queue_contains("q1"));
        assert!(a.store.has_held("q1"));
        assert_eq!(a.store.get_meta("q1").unwrap().status.as_deref(), Some("paused"));
        let events = drain(&mut ev);
        assert_eq!(events.last().unwrap().payload["status"], json!("paused"));
        assert_eq!(events.last().unwrap().payload["paused"], json!(true));

        handle_process_exited(&mut a, "busy-0".into(), RUN_PID, Some(0)).await;
        assert!(!a.store.has_active("q1"), "a held job must not take the freed slot");
        assert!(is_live(&a, "q1"));
    }

    #[tokio::test]
    async fn resuming_a_held_job_requeues_it_at_the_front_when_slots_are_full() {
        let (mut a, mut ev, _c) = test_actor();
        fill_slots(&mut a);
        queue_job(&mut a, "q1");
        queue_job(&mut a, "q2");
        assert!(pause(&mut a, "q1").await);
        drain(&mut ev);

        assert!(handle_resume(&mut a, "q1".into()).await);
        assert!(!a.store.has_held("q1"));
        assert_eq!(a.store.pop_front_queue().unwrap().job.id, "q1");
        assert_eq!(a.store.get_meta("q1").unwrap().status.as_deref(), Some("queued"));
        let events = drain(&mut ev);
        assert_eq!(events.last().unwrap().payload["status"], json!("queued"));
    }

    #[tokio::test]
    async fn cancelling_a_held_job_finishes_it() {
        let (mut a, mut ev, _c) = test_actor();
        fill_slots(&mut a);
        queue_job(&mut a, "q1");
        assert!(pause(&mut a, "q1").await);
        drain(&mut ev);

        assert!(cancel(&mut a, "q1").await);
        assert!(!is_live(&a, "q1"));
        assert_eq!(a.store.get_meta("q1").unwrap().status.as_deref(), Some("cancelled"));
    }

    #[tokio::test]
    async fn pausing_while_metadata_resolves_holds_the_job_when_metadata_arrives() {
        let (mut a, mut ev, _c) = test_actor();
        let id = "resolving".to_string();
        update_meta_patch(&mut a.store, &id, placeholder_patch(&id, "https://example.com/resolving"));
        a.pending_job_inputs.insert(id.clone(), PendingJobInput::default());

        assert!(pause(&mut a, &id).await, "a job still resolving metadata can be paused");
        assert_eq!(a.store.get_meta(&id).unwrap().status.as_deref(), Some("paused"));
        drain(&mut ev);

        let fetched = metadata_service::Metadata { title: Some("Resolved".to_string()), uploader: None, thumb: None, live: None };
        handle_metadata_pulled(&mut a, id.clone(), Some(fetched)).await;
        assert!(!a.store.has_active(&id), "a paused job must not start when its metadata arrives");
        assert!(!a.store.queue_contains(&id));
        assert!(a.store.has_held(&id));
        assert_eq!(a.store.get_meta(&id).unwrap().status.as_deref(), Some("paused"));
        assert_eq!(a.store.get_meta(&id).unwrap().title.as_deref(), Some("Resolved"));
    }

    #[tokio::test]
    async fn resuming_before_metadata_arrives_lets_the_job_continue_normally() {
        let (mut a, mut ev, _c) = test_actor();
        fill_slots(&mut a);
        let id = "resolving".to_string();
        update_meta_patch(&mut a.store, &id, placeholder_patch(&id, "https://example.com/resolving"));
        a.pending_job_inputs.insert(id.clone(), PendingJobInput::default());
        assert!(pause(&mut a, &id).await);

        assert!(handle_resume(&mut a, id.clone()).await);
        assert_eq!(a.store.get_meta(&id).unwrap().status.as_deref(), Some("metadata"));
        drain(&mut ev);

        handle_metadata_pulled(&mut a, id.clone(), None).await;
        assert!(a.store.queue_contains(&id), "slots are full, so the resumed job is queued as usual");
    }

    #[tokio::test]
    async fn cancelling_while_metadata_resolves_stops_the_job_from_ever_starting() {
        let (mut a, mut ev, _c) = test_actor();
        let id = "resolving".to_string();
        update_meta_patch(&mut a.store, &id, placeholder_patch(&id, "https://example.com/resolving"));
        a.pending_job_inputs.insert(id.clone(), PendingJobInput::default());

        assert!(cancel(&mut a, &id).await, "a job still resolving metadata can be cancelled");
        assert!(!is_live(&a, &id));
        drain(&mut ev);

        handle_metadata_pulled(&mut a, id.clone(), None).await;
        assert!(!a.store.has_active(&id));
        assert!(!a.store.queue_contains(&id));
        assert_eq!(a.store.get_meta(&id).unwrap().status.as_deref(), Some("cancelled"));
        assert!(drain(&mut ev).is_empty(), "nothing is announced for a cancelled job");
    }

    // ---- Progress never goes backwards within a stream -----------------------------

    fn template_line(downloaded: u64, estimate: u64) -> String {
        format!("{downloaded}|NA|1000|{estimate}|5|3")
    }

    async fn emitted_percent(a: &mut Actor, ev: &mut mpsc::Receiver<DownloadEvent>, line: String) -> serde_json::Value {
        handle_line(a, "j1".into(), RUN_PID, line, false).await;
        drain(ev).last().unwrap().payload["percent"].clone()
    }

    #[tokio::test]
    async fn a_shrinking_estimate_does_not_move_progress_backwards() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        assert_eq!(emitted_percent(&mut a, &mut ev, template_line(48, 100)).await, json!(48));
        // A growing size estimate on fragmented DASH: 48/102 rounds to 47.
        assert_eq!(emitted_percent(&mut a, &mut ev, template_line(48, 102)).await, json!(48));
        assert_eq!(a.store.get_meta("j1").unwrap().percent, Some(48.0));
        assert_eq!(emitted_percent(&mut a, &mut ev, template_line(60, 100)).await, json!(60));
    }

    #[tokio::test]
    async fn a_new_stream_starts_its_progress_from_zero_again() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        assert_eq!(emitted_percent(&mut a, &mut ev, template_line(100, 100)).await, json!(100));
        handle_line(&mut a, "j1".into(), RUN_PID, "[download] Destination: clip.f251.webm".into(), false).await;
        drain(&mut ev);
        assert_eq!(emitted_percent(&mut a, &mut ev, template_line(10, 100)).await, json!(10));
    }

    async fn emitted_total(a: &mut Actor, ev: &mut mpsc::Receiver<DownloadEvent>, line: &str) -> serde_json::Value {
        handle_line(a, "j1".into(), RUN_PID, line.to_string(), false).await;
        drain(ev).last().unwrap().payload["totalSize"].clone()
    }

    #[tokio::test]
    async fn a_merged_download_counts_every_stream_in_its_total() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        handle_line(&mut a, "j1".into(), RUN_PID, "[download] Destination: clip.f160.mp4".into(), false).await;
        drain(&mut ev);
        let video = emitted_total(&mut a, &mut ev, "1000000|1000000|1000|NA|0|3").await;
        assert_eq!(video, json!(format_bytes(1_000_000.0)));
        handle_line(&mut a, "j1".into(), RUN_PID, "[download] Destination: clip.f140.m4a".into(), false).await;
        drain(&mut ev);
        // The audio stream's own size is added to the finished video's, not shown alone.
        let audio = emitted_total(&mut a, &mut ev, "1000|500000|1000|NA|5|3").await;
        assert_eq!(audio, json!(format_bytes(1_500_000.0)));
        assert_eq!(a.store.get_meta("j1").unwrap().total_size.as_deref(), Some(format_bytes(1_500_000.0).as_str()));
    }

    // ---- Cancel removes the job's partial files -------------------------------------

    fn leftover_dir(label: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("arcfall_cancel_cleanup_{label}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn meta_with_leftover(id: &str, dir: &std::path::Path) -> DownloadMeta {
        let mut meta = dummy_active_meta(id);
        meta.job.output_dir = dir.to_string_lossy().into_owned();
        meta.output_candidates.push(crate::download::state::OutputCandidate {
            path: dir.join("clip.f137.mp4").to_string_lossy().into_owned(),
            kind: "destination".to_string(),
            seen_at: 0,
        });
        std::fs::write(dir.join("clip.f137.mp4.part"), b"x").unwrap();
        meta
    }

    #[tokio::test]
    async fn cancelling_a_running_job_removes_its_part_file_before_replying() {
        let (mut a, _ev, _c) = test_actor();
        let dir = leftover_dir("running");
        let mut meta = meta_with_leftover("r1", &dir);
        meta.child_pid = Some(RUN_PID);
        a.store.insert_active("r1".to_string(), meta);

        assert!(cancel(&mut a, "r1").await);
        assert!(!dir.join("clip.f137.mp4.part").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn cancelling_a_paused_job_removes_its_part_file() {
        let (mut a, _ev, _c) = test_actor();
        let dir = leftover_dir("paused");
        let mut meta = meta_with_leftover("p1", &dir);
        meta.paused = true;
        a.store.insert_paused("p1".to_string(), meta);

        assert!(cancel(&mut a, "p1").await);
        assert!(!dir.join("clip.f137.mp4.part").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn real_cancel_pause_resume_round_trip_through_the_handle() {
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        assert_eq!(handle.cancel_download("nope").await, Ok(false));
        assert_eq!(handle.pause_download("nope").await, Ok(false));
        assert_eq!(handle.resume_download("nope").await, Ok(false));
    }

    #[tokio::test]
    async fn prefetched_skips_metadata() {
        let (handle, mut events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        let mut payload = sample_payload("https://example.invalid/prefetched");
        payload.prefetched = Some(metadata_service::Metadata {
            title: Some("Chosen Title".to_string()),
            uploader: None,
            thumb: Some("https://i.ytimg.com/p.jpg".to_string()),
            live: None,
        });
        let start = std::time::Instant::now();
        handle.queue_download(payload).await.unwrap();
        let placeholder = events.recv().await.unwrap();
        assert_eq!(placeholder.payload["title"].as_str(), Some("Chosen Title"));
        assert_eq!(placeholder.payload["thumb"].as_str(), Some("https://i.ytimg.com/p.jpg"));
        // The job is built from the window's metadata at once: no yt-dlp metadata request (which
        // would take seconds for an unreachable host).
        let built = tokio::time::timeout(std::time::Duration::from_secs(2), events.recv()).await.unwrap().unwrap();
        assert_eq!(built.channel, "download:status");
        assert_eq!(built.payload["title"].as_str(), Some("Chosen Title"));
        assert!(start.elapsed() < std::time::Duration::from_secs(2));
    }

    #[tokio::test]
    async fn prefetched_unknownish_title_falls_back_to_url() {
        // A restart re-queues the frozen copy, whose prefetched title may be a placeholder.
        let (handle, mut events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        let mut payload = sample_payload("https://example.invalid/clip-42");
        payload.prefetched = Some(metadata_service::Metadata {
            title: Some("~".to_string()),
            uploader: Some("Someone".to_string()),
            thumb: None,
            live: None,
        });
        handle.queue_download(payload).await.unwrap();
        let placeholder = events.recv().await.unwrap();
        assert_eq!(placeholder.payload["title"].as_str(), Some("~"));
        let built = tokio::time::timeout(std::time::Duration::from_secs(2), events.recv()).await.unwrap().unwrap();
        assert_eq!(built.channel, "download:status");
        assert_eq!(built.payload["title"].as_str(), Some("example.invalid - clip-42"));
    }


    fn insert_running_parts(a: &mut Actor, id: &str, items: Vec<(f64, Option<f64>)>) {
        let mut meta = running_meta(id);
        meta.job.options.sections = Some(crate::download::state::SectionsChoice {
            items: items.into_iter().map(|(start, end)| crate::download::state::SectionItem { title: None, start, end }).collect(),
            exact: false,
        });
        a.store.insert_active(id.to_string(), meta);
        update_meta_patch(&mut a.store, id, MetaPatch::default().id(id).status("downloading").title("Parts"));
    }

    async fn percents_after(a: &mut Actor, ev: &mut mpsc::Receiver<DownloadEvent>, line: &str, stderr: bool) -> Vec<serde_json::Value> {
        handle_line(a, "j1".into(), RUN_PID, line.into(), stderr).await;
        drain(ev).into_iter().filter(|e| e.channel == "download:progress").map(|e| e.payload["percent"].clone()).collect()
    }

    #[tokio::test]
    async fn part_job_percent_comes_from_ffmpeg_time() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running_parts(&mut a, "j1", vec![(10.0, Some(20.0)), (60.0, Some(65.0))]);
        assert!(percents_after(&mut a, &mut ev, "[download] Destination: a [00.00.10-00.00.20].mp4", false).await.is_empty());
        assert_eq!(percents_after(&mut a, &mut ev, "size= 1KiB time=00:00:05.00 bitrate=N/A speed=1x", true).await, vec![json!(33)]);
        assert_eq!(percents_after(&mut a, &mut ev, "size= 1KiB time=00:00:10.00 bitrate=N/A speed=1x", true).await, vec![json!(66)]);
        // The template line a part ends with says 100%: ignored for a part job.
        assert!(percents_after(&mut a, &mut ev, "2094881|2094881|229413.9|NA|NA|9.13", false).await.is_empty());
        assert!(percents_after(&mut a, &mut ev, "[download] Destination: b [00.01.00-00.01.05].mp4", false).await.is_empty());
        assert_eq!(percents_after(&mut a, &mut ev, "size= 0KiB time=-00:00:02.99 bitrate=N/A speed=N/A", true).await, vec![json!(66)]);
        assert_eq!(percents_after(&mut a, &mut ev, "size= 1KiB time=00:00:02.50 bitrate=N/A speed=1x", true).await, vec![json!(83)]);
        // Never 100 before the job ends, and never back.
        assert_eq!(percents_after(&mut a, &mut ev, "size= 1KiB time=00:00:09.00 bitrate=N/A speed=1x", true).await, vec![json!(99)]);
        let meta = a.store.get_meta("j1").unwrap();
        assert_eq!(meta.percent, Some(99.0));
    }

    #[tokio::test]
    async fn part_job_with_unknown_length_sends_no_percent() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running_parts(&mut a, "j1", vec![(10.0, None)]);
        assert!(percents_after(&mut a, &mut ev, "[download] Destination: a.mp4", false).await.is_empty());
        assert!(percents_after(&mut a, &mut ev, "size= 1KiB time=00:00:05.00 bitrate=N/A speed=1x", true).await.is_empty());
    }

    #[tokio::test]
    async fn a_whole_video_job_ignores_ffmpeg_time() {
        let (mut a, mut ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        handle_line(&mut a, "j1".into(), RUN_PID, "size= 1KiB time=00:00:05.00 bitrate=N/A speed=1x".into(), true).await;
        assert!(!channels(&drain(&mut ev)).contains(&"download:progress"));
        handle_line(&mut a, "j1".into(), RUN_PID, LEGACY_PROGRESS.into(), false).await;
        assert_eq!(drain(&mut ev)[0].payload["percent"], json!(42));
    }


    // ---- Start gate (start schedule) --------------------------------------------------------

    /// A queued job whose spawn always fails (missing output folder): "started" shows up as a
    /// `download:error` for it, with no real process.
    fn queue_doomed(a: &mut Actor, id: &str) {
        let mut meta = dummy_active_meta(id);
        meta.job.output_dir = std::env::temp_dir().join("arcfall-missing-dir-for-test").join("nope").to_string_lossy().to_string();
        a.store.push_queue(QueuedJob { job: meta.job, safe_title: id.into(), resume_meta: None });
        update_meta_patch(&mut a.store, id, MetaPatch::default().id(id).status("queued"));
    }

    fn attempted(events: &[DownloadEvent]) -> Vec<String> {
        events
            .iter()
            .filter(|e| e.channel == "download:error")
            .map(|e| e.payload["id"].as_str().unwrap_or_default().to_string())
            .collect()
    }

    fn insert_paused_job(a: &mut Actor, id: &str) {
        let mut p = dummy_active_meta(id);
        p.paused = true;
        a.store.insert_paused(id.to_string(), p);
        update_meta_patch(&mut a.store, id, MetaPatch::default().id(id).status("paused").paused(true));
    }

    fn close_gate(a: &mut Actor) {
        a.gate_open = false;
        a.opens_at_ms = Some(1);
    }

    // ---- app update hold -------------------------------------------------------------------

    #[tokio::test]
    async fn hold_stops_queued_jobs_from_starting() {
        let (mut a, mut ev, _c) = test_actor();
        queue_doomed(&mut a, "a");
        handle_set_update_hold(&mut a, true).await;

        start_next_from_queue(&mut a).await;

        assert!(attempted(&drain(&mut ev)).is_empty());
        assert!(a.store.queue_contains("a"));
        assert_eq!(running_count(&a), 0);
    }

    #[tokio::test]
    async fn releasing_hold_starts_the_queue() {
        let (mut a, mut ev, _c) = test_actor();
        handle_set_update_hold(&mut a, true).await;
        queue_doomed(&mut a, "a");
        start_next_from_queue(&mut a).await;
        assert!(attempted(&drain(&mut ev)).is_empty());

        handle_set_update_hold(&mut a, false).await;

        assert_eq!(attempted(&drain(&mut ev)), vec!["a"]);
    }

    #[tokio::test]
    async fn hold_queues_a_new_job_instead_of_starting_it() {
        let (mut a, _ev, _c) = test_actor();
        handle_set_update_hold(&mut a, true).await;
        update_meta_patch(&mut a.store, "n1", placeholder_patch("n1", "https://example.com/n1"));
        a.pending_job_inputs.insert("n1".to_string(), PendingJobInput::default());

        handle_metadata_pulled(&mut a, "n1".into(), some_metadata()).await;

        assert_eq!(a.store.active_len(), 0);
        assert!(a.store.queue_contains("n1"));
    }

    #[tokio::test]
    async fn running_count_ignores_the_queue() {
        let (mut a, _ev, _c) = test_actor();
        insert_running(&mut a, "j1");
        queue_doomed(&mut a, "q1");
        queue_doomed(&mut a, "q2");
        assert_eq!(running_count(&a), 1);
        a.pending_job_inputs.insert("m1".to_string(), PendingJobInput::default());
        assert_eq!(running_count(&a), 2);
    }

    #[tokio::test]
    async fn hold_and_schedule_gate_are_independent() {
        // Gate closed, hold released: the gate still keeps the queue waiting.
        let (mut a, mut ev, _c) = test_actor();
        close_gate(&mut a);
        handle_set_update_hold(&mut a, true).await;
        queue_doomed(&mut a, "a");
        handle_set_update_hold(&mut a, false).await;
        assert!(attempted(&drain(&mut ev)).is_empty());
        assert!(a.store.queue_contains("a"));

        // Hold on, gate opens: the hold still keeps the queue waiting.
        let (mut a, mut ev, _c) = test_actor();
        close_gate(&mut a);
        handle_set_update_hold(&mut a, true).await;
        queue_doomed(&mut a, "b");
        handle_set_gate(&mut a, true, None, false).await;
        assert!(attempted(&drain(&mut ev)).is_empty());
        assert!(a.store.queue_contains("b"));
    }

    #[tokio::test]
    async fn update_hold_round_trip_through_the_handle() {
        let (handle, _events) = DownloadManagerHandle::new(DEFAULT_MAX_CONCURRENT);
        handle.set_update_hold(true).await.unwrap();
        assert_eq!(handle.running_count().await.unwrap(), 0);
        handle.set_update_hold(false).await.unwrap();
    }

    #[tokio::test]
    async fn closed_gate_queues_a_new_job() {
        let (mut a, _ev, _c) = test_actor();
        close_gate(&mut a);
        update_meta_patch(&mut a.store, "n1", placeholder_patch("n1", "https://example.com/n1"));
        a.pending_job_inputs.insert("n1".to_string(), PendingJobInput::default());

        handle_metadata_pulled(&mut a, "n1".into(), some_metadata()).await;

        assert_eq!(a.store.active_len(), 0);
        assert!(a.store.queue_contains("n1"));
        assert_eq!(a.store.get_meta("n1").unwrap().status.as_deref(), Some("queued"));
    }

    #[tokio::test]
    async fn closed_gate_keeps_the_queue_waiting_but_starts_start_now_jobs() {
        let (mut a, mut ev, _c) = test_actor();
        close_gate(&mut a);
        queue_doomed(&mut a, "a");
        queue_doomed(&mut a, "b");
        a.start_now.insert("b".to_string());

        start_next_from_queue(&mut a).await;

        assert_eq!(attempted(&drain(&mut ev)), vec!["b"]);
        assert!(a.store.queue_contains("a"));
    }

    #[tokio::test]
    async fn start_now_on_a_queued_job_starts_it() {
        let (mut a, mut ev, _c) = test_actor();
        close_gate(&mut a);
        queue_doomed(&mut a, "a");

        assert!(handle_start_now(&mut a, "a".into()).await);

        assert!(a.start_now.contains("a"));
        assert!(!a.store.queue_contains("a"));
        assert_eq!(attempted(&drain(&mut ev)), vec!["a"]);
    }

    #[tokio::test]
    async fn start_now_on_a_queued_job_with_no_slot_jumps_the_line() {
        let (mut a, mut ev, _c) = test_actor();
        close_gate(&mut a);
        fill_slots(&mut a);
        queue_doomed(&mut a, "a");
        queue_doomed(&mut a, "b");

        assert!(handle_start_now(&mut a, "b".into()).await);

        assert!(attempted(&drain(&mut ev)).is_empty());
        assert_eq!(a.store.pop_front_queue().unwrap().job.id, "b");
    }

    #[tokio::test]
    async fn start_now_unknown_id_is_false() {
        let (mut a, _ev, _c) = test_actor();
        assert!(!handle_start_now(&mut a, "ghost".into()).await);
        assert!(a.start_now.is_empty());
    }

    #[tokio::test]
    async fn closing_pauses_running_jobs_when_asked() {
        let (mut a, _ev, _c) = test_actor();
        insert_running(&mut a, "a");

        handle_set_gate(&mut a, false, Some(5), true).await;

        assert_eq!(a.schedule_paused, vec!["a".to_string()]);
        assert!(a.store.get_active("a").unwrap().stopping_for_pause);
    }

    #[tokio::test]
    async fn closing_without_pause_keeps_them_running() {
        let (mut a, _ev, _c) = test_actor();
        insert_running(&mut a, "a");

        handle_set_gate(&mut a, false, Some(5), false).await;

        assert!(a.schedule_paused.is_empty());
        assert!(!a.store.get_active("a").unwrap().stopping_for_pause);
    }

    #[tokio::test]
    async fn closing_skips_start_now_jobs() {
        let (mut a, _ev, _c) = test_actor();
        insert_running(&mut a, "a");
        a.start_now.insert("a".to_string());

        handle_set_gate(&mut a, false, Some(5), true).await;

        assert!(a.schedule_paused.is_empty());
        assert!(!a.store.get_active("a").unwrap().stopping_for_pause);
    }

    #[tokio::test]
    async fn closing_skips_a_job_with_no_process_yet() {
        let (mut a, _ev, _c) = test_actor();
        a.store.insert_active("a".to_string(), dummy_active_meta("a"));

        handle_set_gate(&mut a, false, Some(5), true).await;

        assert!(a.schedule_paused.is_empty());
        assert!(!a.store.get_active("a").unwrap().stopping_for_pause);
    }

    #[tokio::test]
    async fn opening_resumes_schedule_paused_before_the_queue() {
        let (mut a, mut ev, _c) = test_actor();
        a.max_concurrent = 1;
        close_gate(&mut a);
        insert_paused_job(&mut a, "a");
        a.schedule_paused.push("a".to_string());
        queue_doomed(&mut a, "b");

        handle_set_gate(&mut a, true, None, true).await;

        assert!(a.schedule_paused.is_empty());
        assert_eq!(attempted(&drain(&mut ev)), vec!["a", "b"], "a first; its spawn fails, so b follows");
        assert!(!a.start_now.contains("a"), "the gate resumed it, not the user");
    }

    #[tokio::test]
    async fn user_resume_of_a_schedule_paused_job_is_start_now() {
        let (mut a, mut ev, _c) = test_actor();
        close_gate(&mut a);
        insert_paused_job(&mut a, "a");
        a.schedule_paused.push("a".to_string());

        // The test job cannot spawn, so the reply is `false`; the attempt is what counts.
        handle_resume(&mut a, "a".into()).await;

        assert!(a.start_now.contains("a"));
        assert!(a.schedule_paused.is_empty());
        assert_eq!(attempted(&drain(&mut ev)), vec!["a"]);
    }

    #[tokio::test]
    async fn user_resume_while_closed_waits_in_queue() {
        let (mut a, mut ev, _c) = test_actor();
        close_gate(&mut a);
        insert_paused_job(&mut a, "a");

        assert!(handle_resume(&mut a, "a".into()).await);

        assert!(attempted(&drain(&mut ev)).is_empty());
        assert!(a.store.queue_contains("a"));
        assert_eq!(a.store.get_meta("a").unwrap().status.as_deref(), Some("queued"));
        assert!(!a.start_now.contains("a"));
    }

    #[tokio::test]
    async fn user_resume_of_a_held_job_while_closed_waits_in_queue() {
        let (mut a, mut ev, _c) = test_actor();
        close_gate(&mut a);
        queue_doomed(&mut a, "q");
        let held = a.store.remove_from_queue("q").unwrap();
        a.store.hold(held);

        assert!(handle_resume(&mut a, "q".into()).await);

        assert!(attempted(&drain(&mut ev)).is_empty());
        assert!(a.store.queue_contains("q"));
    }

    #[tokio::test]
    async fn cancel_drops_the_schedule_pause_mark() {
        let (mut a, _ev, _c) = test_actor();
        close_gate(&mut a);
        insert_paused_job(&mut a, "a");
        a.schedule_paused.push("a".to_string());
        a.start_now.insert("a".to_string());

        assert!(cancel(&mut a, "a").await);

        assert!(a.schedule_paused.is_empty());
        assert!(a.start_now.contains("a"), "start now lasts until the card goes away");
    }

    #[tokio::test]
    async fn forget_drops_both_marks() {
        let (mut a, _ev, _c) = test_actor();
        a.schedule_paused.push("a".to_string());
        a.start_now.insert("a".to_string());
        update_meta_patch(&mut a.store, "a", MetaPatch::default().id("a").status("cancelled"));

        assert!(handle_forget(&mut a, "a"));

        assert!(a.schedule_paused.is_empty());
        assert!(a.start_now.is_empty());
    }

    #[tokio::test]
    async fn gate_event_carries_the_view() {
        let (mut a, mut ev, _c) = test_actor();

        handle_set_gate(&mut a, false, Some(1_700_000_000_000), true).await;
        let gates: Vec<_> = drain(&mut ev).into_iter().filter(|e| e.channel == GATE_EVENT).collect();
        assert_eq!(gates.len(), 1);
        assert_eq!(
            gates[0].payload,
            json!({ "open": false, "opensAtMs": 1_700_000_000_000_i64, "startNow": [], "schedulePaused": [] })
        );

        handle_set_gate(&mut a, false, Some(1_700_000_000_000), true).await;
        assert!(drain(&mut ev).iter().all(|e| e.channel != GATE_EVENT), "same view, no event");
    }
}
