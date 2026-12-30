// Video details (title, uploader, thumbnail) for a download card.
//
// The pure metadata-fetching chain: `fetch_metadata` / `fetch_title_uploader` / `fetch_metadata_with_timeout`
// (spawning `yt-dlp` itself as a subprocess) plus `pull_metadata`, the entry point the download manager uses.
// A URL the user pastes is never sent to a third-party service — metadata comes from yt-dlp only. Also holds
// the pure string helpers used to derive a human-facing title: `sanitize_title`, `is_unknownish_title`,
// `build_display_title`, `fallback_title_from_url`.
//
// The metadata retry scheduler lives in `manager.rs`, on top of
// `pull_metadata` below.

use std::process::Stdio;
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use regex::Regex;
use tokio::io::AsyncReadExt;
use tokio::process::Child;

use crate::security::url_policy::{assert_valid_url, with_yt_dlp_url_arg};

use super::cookie_copy::{with_private_cookie_copy, PreparedArgs};

/// Windows' `CREATE_NO_WINDOW` flag — same value/purpose as `process_supervisor.rs`'s own private
/// constant of the same name (each subprocess-spawning module in this crate defines its own copy
/// rather than sharing a `pub` one, matching that module's precedent).
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Shared result shape every fetcher below returns a subset of. Unlike `progress_parser.rs`'s
/// `ProgressUpdate` (where every field is always populated), every field here is genuinely
/// optional: `title`/`uploader`/`thumb` are each independently possibly absent.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Metadata {
    pub title: Option<String>,
    pub uploader: Option<String>,
    pub thumb: Option<String>,
    /// Set when the link is a stream that is live now or has not started yet: such a link is
    /// refused rather than recorded (`live_refusal`).
    pub live: Option<LiveState>,
}

/// A stream ArcFall does not download: live now, or not started yet (`starts_at` in Unix seconds
/// when yt-dlp knows it).
#[derive(Debug, Clone, PartialEq)]
pub enum LiveState {
    Live,
    Upcoming { starts_at: Option<i64> },
}

/// The live state yt-dlp's JSON reports. `live_status` wins; older extractors only set `is_live`.
/// Finished streams (`was_live`, `post_live`) and plain videos are `None`: they download as usual.
pub fn live_state_of(json: &serde_json::Value) -> Option<LiveState> {
    match json.get("live_status").and_then(|v| v.as_str()) {
        Some("is_live") => Some(LiveState::Live),
        Some("is_upcoming") => Some(LiveState::Upcoming {
            starts_at: json.get("release_timestamp").and_then(|v| v.as_f64()).filter(|t| *t > 0.0).map(|t| t as i64),
        }),
        Some(_) => None,
        None => json.get("is_live").and_then(|v| v.as_bool()).filter(|l| *l).map(|_| LiveState::Live),
    }
}

/// True for an entry of a list (`playlist_id`/`playlist_index` set); a single video, also one
/// asked with `--no-playlist` from a `watch?v=…&list=…` link, has neither.
fn is_playlist_entry(json: &serde_json::Value) -> bool {
    ["playlist_id", "playlist_index"].iter().any(|k| json.get(k).is_some_and(|v| !v.is_null()))
}

/// The fixed English failure line for a refused stream; the UI matches it to a translated
/// message (src/lib/downloadErrorMessage.ts), reading the start time from it.
pub fn live_refusal(state: &LiveState) -> String {
    match state {
        LiveState::Live => "This is a live stream: live streams are not supported yet.".to_string(),
        LiveState::Upcoming { starts_at: Some(t) } => format!("This live stream has not started yet (starts at {t})."),
        LiveState::Upcoming { starts_at: None } => "This live stream has not started yet.".to_string(),
    }
}

impl Metadata {
    fn has_any_field(&self) -> bool {
        self.title.is_some() || self.uploader.is_some() || self.thumb.is_some()
    }
}

/// Replaces every run of `\ / : * ? " < > |`
/// with a single `"_"`, trims, and defaults to `"arcfall-download"` if the result is empty.
pub fn sanitize_title(name: &str) -> String {
    static UNSAFE_CHARS_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r#"[\\/:*?"<>|]+"#).unwrap());
    let safe = UNSAFE_CHARS_RE.replace_all(name, "_").trim().to_string();
    if safe.is_empty() {
        "arcfall-download".to_string()
    } else {
        safe
    }
}

/// Reads `child`'s stdout to EOF and awaits its exit, returning whatever bytes were collected.
/// Shared by `fetch_metadata` and `fetch_title_uploader`, both of which race this against a
/// timeout via `tokio::time::timeout` (see their doc comments for why the timeout branch does NOT
/// fall through to parsing this future's would-be output).
/// The settings every yt-dlp query below spawns with: no stdin, no console window, and killed if
/// the future awaiting it is dropped (otherwise yt-dlp runs on until its own timeout).
fn prepare_query(command: &mut tokio::process::Command) -> &mut tokio::process::Command {
    command.stdin(Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    command
}

/// The most of yt-dlp's format JSON kept in memory (a real one is well under 2 MB).
const FORMATS_STDOUT_CAP: u64 = 32 * 1024 * 1024;

/// Reads `reader` to its end, keeping only the first `cap` bytes; the rest is read and dropped so
/// the writing process never blocks on a full pipe.
async fn read_capped<R: tokio::io::AsyncRead + Unpin>(reader: &mut R, cap: u64) -> Vec<u8> {
    let mut kept = Vec::new();
    let _ = (&mut *reader).take(cap).read_to_end(&mut kept).await;
    let _ = tokio::io::copy(reader, &mut tokio::io::sink()).await;
    kept
}

async fn read_stdout_to_close(child: &mut Child) -> Vec<u8> {
    let mut buf = Vec::new();
    if let Some(mut stdout) = child.stdout.take() {
        let _ = stdout.read_to_end(&mut buf).await;
    }
    let _ = child.wait().await;
    buf
}

/// Returns `Result<Option<Metadata>, String>`: `Err` on invalid URL, `Ok(None)` on any other failure (spawn
/// error, timeout, empty/unparseable output), `Ok(Some(..))` on success.
///
/// Spawns `yt-dlp --dump-json --no-playlist -- <url>` (`with_yt_dlp_url_arg`), following the same
/// `CREATE_NO_WINDOW` / `Stdio` conventions as `process_supervisor.rs::spawn_process` — no stdin,
/// `stdout(Stdio::piped())`; stderr is `Stdio::null()` since nothing reads it here.
///
/// Enforces a `DUMP_JSON_LIMIT_MS` timeout via `tokio::time::timeout` racing
/// `read_stdout_to_close` against that deadline: if the process hasn't closed by then, the child
/// is killed (`Child::kill().await`, best-effort — the kill error is swallowed) and this returns
/// `Ok(None)` directly, WITHOUT attempting to parse whatever partial output had been collected.
///
/// If the process closes naturally within the deadline: splits the collected stdout on
/// `\n`, trims each line, finds the first line starting with `{` or `[`, and
/// `serde_json::from_str`s it. If parsing succeeds and the JSON object has a truthy `title`,
/// `thumbnail`, or `uploader` field, maps `title`/`thumbnail`/`uploader` -> `Metadata`'s
/// `title`/`thumb`/`uploader` and returns `Ok(Some(..))`. Otherwise (no matching line, parse
/// failure, or all three fields empty/absent), returns `Ok(None)` — never propagates a JSON-parse
/// error.
/// The argv of a metadata request before the `-- <url>` tail: `--ignore-config --no-plugin-dirs`
/// (a yt-dlp.conf or plugin folder on this machine must not change a query, as it cannot change a
/// download), `--encoding utf-8` (titles are
/// decoded as UTF-8, see args_builder::build_args), the request's own flags, then the job's login
/// and network options (`args_builder::network_args`), without which a region-locked or
/// password-protected video never gets a title.
/// What every yt-dlp run of ArcFall starts with: no config file and no plugin folder but its own.
pub(crate) const QUERY_ISOLATION: &[&str] = &["--ignore-config", "--no-plugin-dirs"];

fn metadata_argv(net: &[String], extra: &[&str]) -> Vec<String> {
    let mut argv: Vec<String> = QUERY_ISOLATION.iter().map(|s| s.to_string()).collect();
    argv.extend(["--encoding".to_string(), "utf-8".to_string()]);
    argv.extend(extra.iter().map(|s| s.to_string()));
    argv.extend(net.iter().cloned());
    argv
}

/// The full argv of a metadata request (`metadata_argv` + `-- <url>`), with `--cookies` pointed at
/// a private copy (`cookie_copy`) whose guard must outlive the process. `Err` for a bad URL;
/// `Ok(None)` when the cookie file cannot be copied — no title then, as when yt-dlp cannot start.
fn metadata_command_args(url: &str, net: &[String], extra: &[&str]) -> Result<Option<PreparedArgs>, String> {
    let safe_url = assert_valid_url(url)?;
    let args = with_yt_dlp_url_arg(&metadata_argv(net, extra), &safe_url)?;
    match with_private_cookie_copy(&args) {
        Ok(prepared) => Ok(Some(prepared)),
        Err(err) => {
            log::warn!("metadata request skipped: {err}");
            Ok(None)
        }
    }
}

/// How long one details pull may run before it is killed. YouTube often answers in 6.2-6.8 s:
/// with a 6 s limit every attempt was cut short and cards kept the "youtube.com - watch"
/// placeholder. A fast answer still returns at once; only a slow one waits longer.
pub(crate) const DUMP_JSON_LIMIT_MS: u64 = 15_000;
// YouTube was seen answering in up to 6.8 s: the limit must stay well above that.
const _: () = assert!(DUMP_JSON_LIMIT_MS >= 10_000);

/// The details pull's own flags. `--ignore-no-formats-error`: a stream that has not started has
/// no formats, and yt-dlp would print an error instead of the JSON that says so.
const DUMP_JSON_FLAGS: &[&str] = &["--dump-json", "--no-playlist", "--ignore-no-formats-error"];

pub async fn fetch_metadata(url: &str, net: &[String]) -> Result<Option<Metadata>, String> {
    let Some((args, _cookie_copy)) = metadata_command_args(url, net, DUMP_JSON_FLAGS)? else {
        return Ok(None);
    };

    let mut command = crate::deps::runtime::ytdlp_command();
    prepare_query(&mut command)
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(_) => return Ok(None),
    };

    match tokio::time::timeout(Duration::from_millis(DUMP_JSON_LIMIT_MS), read_stdout_to_close(&mut child)).await {
        Ok(buf) => Ok(parse_dump_json_output(&buf)),
        Err(_) => {
            let _ = child.kill().await;
            Ok(None)
        }
    }
}

/// Parse logic for `fetch_metadata`'s "process closed in time" path.
fn parse_dump_json_output(buf: &[u8]) -> Option<Metadata> {
    let text = String::from_utf8_lossy(buf);
    let first_line = text
        .split('\n')
        .map(str::trim)
        .find(|line| !line.is_empty() && (line.starts_with('{') || line.starts_with('[')))?;

    let json: serde_json::Value = serde_json::from_str(first_line).ok()?;

    let metadata = Metadata {
        title: json_str_field(&json, "title"),
        thumb: json_str_field(&json, "thumbnail"),
        uploader: json_str_field(&json, "uploader"),
        // A line from a playlist entry (a pure playlist or channel-tab link prints one per entry)
        // speaks for that entry, not for the whole list the job downloads.
        live: if is_playlist_entry(&json) { None } else { live_state_of(&json) },
    };

    if metadata.has_any_field() {
        Some(metadata)
    } else {
        None
    }
}

/// Same `assert_valid_url` + `Result`
/// shape as `fetch_metadata` (see its doc comment for why), and the same timeout-races-parse
/// structure.
///
/// Spawns `yt-dlp --get-title --get-uploader --no-playlist -- <url>`. On the process closing in
/// time, splits stdout on `\n`, trims each line, and filters out empty ones. If at
/// least one non-empty line remains, the first is `title` and the second (if present) is
/// `uploader` (`None` when there is only one line). Returns `Ok(None)` if no non-empty lines remain, or
/// on timeout (kill-and-return, same reasoning as `fetch_metadata`'s doc comment).
pub async fn fetch_title_uploader(url: &str, net: &[String]) -> Result<Option<Metadata>, String> {
    let Some((args, _cookie_copy)) = metadata_command_args(url, net, &["--get-title", "--get-uploader", "--no-playlist"])? else {
        return Ok(None);
    };

    let mut command = crate::deps::runtime::ytdlp_command();
    prepare_query(&mut command)
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(_) => return Ok(None),
    };

    match tokio::time::timeout(Duration::from_millis(5000), read_stdout_to_close(&mut child)).await {
        Ok(buf) => Ok(parse_title_uploader_output(&buf)),
        Err(_) => {
            let _ = child.kill().await;
            Ok(None)
        }
    }
}

/// Parse logic for `fetch_title_uploader`'s "process closed in time" path
///.
fn parse_title_uploader_output(buf: &[u8]) -> Option<Metadata> {
    let text = String::from_utf8_lossy(buf);
    let lines: Vec<&str> = text.split('\n').map(str::trim).filter(|l| !l.is_empty()).collect();

    if lines.is_empty() {
        return None;
    }

    Some(Metadata {
        title: lines.first().map(|s| s.to_string()),
        uploader: lines.get(1).map(|s| s.to_string()),
        thumb: None,
        live: None,
    })
}

/// `assert_valid_url` up front (propagates as `Err`).
///
/// Loops while `elapsed < timeout_ms`: calls `fetch_metadata(url)`; if it returns
/// `Ok(Some(m))` where `m` has any field set, returns that immediately. On `Ok(None)` or `Err`,
/// remembers the last `Option<Metadata>` result (an `Err` from `fetch_metadata` inside the loop is
/// ignored exactly like a `None`) and
/// sleeps 700ms before the next attempt.
///
/// After the loop, if `last_result` is still empty/`None` (no title AND no uploader), tries
/// `fetch_title_uploader` once more and merges (`merge_metadata` below): `simple`'s `title`/`uploader`
/// override `last_result`'s same-named fields when `simple`'s field is `Some`, otherwise `last_result`'s is
/// kept; `thumb` always comes from `last_result` unchanged. Returns whatever `last_result` ends up as — this
/// can be `None` if nothing was ever found; a `fetch_title_uploader` `Err` at this final step is swallowed,
/// just returning `last_result` unchanged.
pub async fn fetch_metadata_with_timeout(url: &str, timeout_ms: u64, net: &[String]) -> Result<Option<Metadata>, String> {
    let safe_url = assert_valid_url(url)?;
    let start = Instant::now();
    let mut last_result: Option<Metadata> = None;

    while (start.elapsed().as_millis() as u64) < timeout_ms {
        match fetch_metadata(&safe_url, net).await {
            Ok(Some(m)) if m.has_any_field() => return Ok(Some(m)),
            Ok(other) => last_result = other,
            Err(_) => { /* ignored like a None */ }
        }

        tokio::time::sleep(Duration::from_millis(700)).await;
    }

    let needs_fallback = match &last_result {
        None => true,
        Some(m) => m.title.is_none() && m.uploader.is_none(),
    };

    if needs_fallback {
        if let Ok(Some(simple)) = fetch_title_uploader(&safe_url, net).await {
            if simple.title.is_some() || simple.uploader.is_some() {
                return Ok(Some(merge_metadata(last_result, simple)));
            }
        }
        // A fetch_title_uploader `Err` or an `Ok(None)`/all-empty `simple` falls through to
        // "keep last_result".
    }

    Ok(last_result)
}

/// `{ ...last_result, ...simple }` — see `fetch_metadata_with_timeout`'s doc comment for
/// why this isn't a literal field-by-field overwrite.
fn merge_metadata(last_result: Option<Metadata>, simple: Metadata) -> Metadata {
    let last = last_result.unwrap_or_default();
    Metadata {
        title: simple.title.or(last.title),
        uploader: simple.uploader.or(last.uploader),
        thumb: last.thumb,
        live: last.live,
    }
}

/// The download manager's entry point (yt-dlp only, see the module comment). `assert_valid_url`
/// up front (propagates as `Err` — the one entry point where an invalid URL is NOT swallowed),
/// then the yt-dlp chain; its `Err` propagates too.
pub async fn pull_metadata(url: &str, timeout_ms: u64, net: &[String]) -> Result<Option<Metadata>, String> {
    let safe_url = assert_valid_url(url)?;
    fetch_metadata_with_timeout(&safe_url, timeout_ms, net).await
}

/// `true` if `val` is `None`, or (after trimming) empty, or exactly `"~"`, or
/// (lowercased) one of `"unknown"` / `"unknown title"` / `"unknown title / unknown"` /
/// `"untitled"`, or (trimmed) matches `^https?://` case-insensitively.
pub fn is_unknownish_title(val: Option<&str>) -> bool {
    static URL_PREFIX_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^https?://").unwrap());

    let Some(val) = val else {
        return true;
    };
    let trimmed = val.trim();
    if trimmed.is_empty() || trimmed == "~" {
        return true;
    }
    let lower = trimmed.to_lowercase();
    if lower == "unknown"
        || lower == "unknown title"
        || lower == "unknown title / unknown"
        || lower == "untitled"
    {
        return true;
    }
    URL_PREFIX_RE.is_match(trimmed)
}

/// If `is_unknownish_title(title)`,
/// returns `"~"`. Else computes `clean_uploader = if is_unknownish_title(uploader) { "" } else {
/// uploader.trim() }`. If `clean_uploader` is empty, returns `title` as-is (untrimmed — only
/// `uploader` is trimmed). Otherwise, case-insensitive compare: if
/// `title.to_lowercase() == clean_uploader.to_lowercase()`, or title (lowercased) ends with or
/// contains `" / " + uploader (lowercased)"`, returns `title` unchanged (avoids
/// `"X / Y / Y"`-style duplication); otherwise returns `format!("{title} / {clean_uploader}")`.
pub fn build_display_title(title: Option<&str>, uploader: Option<&str>) -> String {
    if is_unknownish_title(title) {
        return "~".to_string();
    }
    // Safe: is_unknownish_title(None) is always true, so reaching here
    // means `title` is `Some`.
    let title = title.unwrap_or_default();

    let clean_uploader = if is_unknownish_title(uploader) {
        String::new()
    } else {
        uploader.unwrap_or_default().trim().to_string()
    };

    if clean_uploader.is_empty() {
        return title.to_string();
    }

    let title_lower = title.to_lowercase();
    let uploader_lower = clean_uploader.to_lowercase();
    let suffix = format!(" / {uploader_lower}");
    if title_lower == uploader_lower || title_lower.ends_with(&suffix) || title_lower.contains(&suffix) {
        return title.to_string();
    }

    format!("{title} / {clean_uploader}")
}

/// Parses `url` via the `url` crate.
/// On parse failure, returns `"arcfall-download"`. On success: `host` is the URL's
/// host with a single leading `"www."` stripped (`str::strip_prefix`, unlike
/// `str::trim_start_matches`, which would strip repeated occurrences); `slug` is the last
/// non-empty path segment (split on `/`, filter empty, take last). If `slug` is present, composes
/// `format!("{host} - {slug}")`; else uses `host`, or `"arcfall-download"` if `host` is also empty.
/// Runs the composed string through `sanitize_title`, falling back to `"arcfall-download"` if
/// that's empty too (`sanitize_title` already defaults to it internally, so this outer fallback
/// is only a safety net).
pub fn fallback_title_from_url(url: &str) -> String {
    let Ok(parsed) = url::Url::parse(url) else {
        return "arcfall-download".to_string();
    };

    let hostname = parsed.host_str().unwrap_or("");
    let host = hostname.strip_prefix("www.").unwrap_or(hostname);

    let slug = parsed.path().split('/').rfind(|segment| !segment.is_empty());

    let composed = match slug {
        Some(slug) => format!("{host} - {slug}"),
        None if !host.is_empty() => host.to_string(),
        None => "arcfall-download".to_string(),
    };

    let sanitized = sanitize_title(&composed);
    if sanitized.is_empty() {
        "arcfall-download".to_string()
    } else {
        sanitized
    }
}

/// Parses `url`; if the host contains
/// "youtube.com", returns the `v` query parameter (`None` if absent). If the host contains
/// "youtu.be", returns the path with its leading `/` stripped. Any other host, or a URL
/// that fails to parse at all, returns `None`.
pub fn get_youtube_id(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    let host = parsed.host_str().unwrap_or("");

    if host.contains("youtube.com") {
        return parsed
            .query_pairs()
            .find(|(key, _)| key == "v")
            .map(|(_, value)| value.into_owned())
            .filter(|id| !id.is_empty());
    }

    if host.contains("youtu.be") {
        let path = parsed.path();
        return Some(path.strip_prefix('/').unwrap_or(path).to_string()).filter(|id| !id.is_empty());
    }

    None
}

pub fn get_youtube_thumb(url: &str) -> Option<String> {
    get_youtube_id(url).map(|id| format!("https://img.youtube.com/vi/{id}/hqdefault.jpg"))
}

/// A yt-dlp format id the user may pick: 1-64 chars from `[A-Za-z0-9_.@=-]`, not starting with
/// `-` (so it can never be read as a flag). The only place this rule lives; rows whose id fails it
/// are dropped from the list, so nothing listed is later rejected. yt-dlp's selector keywords
/// (`all`, `best`, `bv`, `best.2`, ...) are refused too: yt-dlp would read them as selectors.
pub fn valid_format_id(id: &str) -> bool {
    static KEYWORD_RE: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"^(all|mergeall|b|bv|ba|w|wv|wa|best|worst|bestvideo|bestaudio|worstvideo|worstaudio)(\.\d+)?$")
            .unwrap()
    });
    !KEYWORD_RE.is_match(id)
        && !id.is_empty()
        && id.len() <= 64
        && !id.starts_with('-')
        && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '@' | '=' | '-'))
}

/// A `--format` value made of a user's choice: one valid id, or two joined by a single `+`.
pub fn valid_format_override(s: &str) -> bool {
    let parts: Vec<&str> = s.split('+').collect();
    (1..=2).contains(&parts.len()) && parts.iter().all(|p| valid_format_id(p))
}

/// One row of a link's format list, as the format window shows it. `"none"` codecs are kept as
/// `Some("none")` (that is how a video-only or audio-only stream is told apart).
#[derive(serde::Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FormatEntry {
    pub id: String,
    pub ext: String,
    pub vcodec: Option<String>,
    pub acodec: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub fps: Option<f64>,
    pub tbr: Option<f64>,
    pub abr: Option<f64>,
    pub filesize: Option<u64>,
    pub filesize_approx: Option<u64>,
    pub language: Option<String>,
    pub format_note: Option<String>,
}

/// One chapter of a video, as the parts window lists it. Untitled chapters keep `""`.
#[derive(serde::Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Chapter {
    pub title: String,
    pub start_sec: f64,
    pub end_sec: f64,
}

/// What `list_formats` answers: a single video's streams, or "this is a playlist/channel" (those
/// are never asked; the UI downloads them with the profile).
#[derive(serde::Serialize, Debug, Clone, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FormatsAnswer {
    #[serde(rename_all = "camelCase")]
    Video {
        title: Option<String>,
        uploader: Option<String>,
        thumb: Option<String>,
        duration_sec: Option<f64>,
        formats: Vec<FormatEntry>,
        chapters: Vec<Chapter>,
    },
    Playlist,
}

fn json_u64(value: &serde_json::Value, key: &str) -> Option<u64> {
    let v = value.get(key)?;
    v.as_u64().or_else(|| v.as_f64().filter(|f| f.is_finite() && *f >= 0.0).map(|f| f.round() as u64))
}

fn json_f64(value: &serde_json::Value, key: &str) -> Option<f64> {
    value.get(key)?.as_f64().filter(|f| f.is_finite())
}

/// A file extension the format window may send as the container: 1-5 of `[a-z0-9]`.
pub fn valid_container(s: &str) -> bool {
    (1..=5).contains(&s.len()) && s.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
}

fn format_entry(row: &serde_json::Value) -> Option<FormatEntry> {
    let id = json_str_field(row, "format_id")?;
    if !valid_format_id(&id) {
        return None;
    }
    // A row whose ext start_download would refuse ("unknown_video", none) cannot be chosen.
    let ext = json_str_field(row, "ext").unwrap_or_default().to_ascii_lowercase();
    if !valid_container(&ext) {
        return None;
    }
    let vcodec = json_str_field(row, "vcodec");
    let acodec = json_str_field(row, "acodec");
    // Storyboards: YouTube's are sb0..sbN (usually mhtml). Other "sb..." ids are real streams.
    let storyboard = id.len() > 2 && id.starts_with("sb") && id[2..].chars().all(|c| c.is_ascii_digit());
    if ext == "mhtml" || storyboard {
        return None;
    }
    if vcodec.as_deref() == Some("none") && acodec.as_deref() == Some("none") {
        return None;
    }
    Some(FormatEntry {
        id,
        ext,
        vcodec,
        acodec,
        width: json_u64(row, "width").and_then(|n| u32::try_from(n).ok()),
        height: json_u64(row, "height").and_then(|n| u32::try_from(n).ok()),
        fps: json_f64(row, "fps"),
        tbr: json_f64(row, "tbr"),
        abr: json_f64(row, "abr"),
        filesize: json_u64(row, "filesize"),
        filesize_approx: json_u64(row, "filesize_approx"),
        language: json_str_field(row, "language"),
        format_note: json_str_field(row, "format_note"),
    })
}

/// The video's chapters with finite times, `start >= 0` and `end > start`; others are dropped.
fn chapters_of(json: &serde_json::Value) -> Vec<Chapter> {
    let Some(rows) = json.get("chapters").and_then(|c| c.as_array()) else { return Vec::new() };
    rows.iter()
        .filter_map(|row| {
            let start = json_f64(row, "start_time")?;
            let end = json_f64(row, "end_time")?;
            (start >= 0.0 && end > start).then(|| Chapter { title: json_str_field(row, "title").unwrap_or_default(), start_sec: start, end_sec: end })
        })
        .collect()
}

/// Parses `yt-dlp -J` output into a `FormatsAnswer`. A `_type` of `playlist`/`multi_video` is a
/// list; anything else is one video (no `formats` key → an empty list, which the window explains).
pub fn parse_formats_json(buf: &[u8]) -> Result<FormatsAnswer, String> {
    let text = String::from_utf8_lossy(buf);
    let line = text
        .split('\n')
        .map(str::trim)
        .find(|l| l.starts_with('{'))
        .ok_or_else(|| "yt-dlp returned no formats data.".to_string())?;
    let json: serde_json::Value = serde_json::from_str(line).map_err(|_| "yt-dlp returned no formats data.".to_string())?;
    if !json.is_object() {
        return Err("yt-dlp returned no formats data.".to_string());
    }
    if matches!(json.get("_type").and_then(|t| t.as_str()), Some("playlist") | Some("multi_video")) {
        return Ok(FormatsAnswer::Playlist);
    }
    if let Some(state) = live_state_of(&json) {
        return Err(live_refusal(&state));
    }
    let mut formats: Vec<FormatEntry> = json
        .get("formats")
        .and_then(|f| f.as_array())
        .map(|rows| rows.iter().filter_map(format_entry).collect())
        .unwrap_or_default();
    // One row per id (yt-dlp makes them unique, but a clash must not show two rows that both
    // highlight): the last one is kept, the one `-f <id>` downloads.
    let mut seen = std::collections::HashSet::new();
    formats.reverse();
    formats.retain(|f| seen.insert(f.id.clone()));
    formats.reverse();
    Ok(FormatsAnswer::Video {
        title: json_str_field(&json, "title"),
        uploader: json_str_field(&json, "uploader"),
        thumb: json_str_field(&json, "thumbnail"),
        duration_sec: json_f64(&json, "duration"),
        formats,
        chapters: chapters_of(&json),
    })
}

/// The last line of yt-dlp's stderr that starts with `ERROR:` (raw: the UI maps it to a reason).
fn last_error_line(stderr: &[u8]) -> Option<String> {
    String::from_utf8_lossy(stderr)
        .lines()
        .map(str::trim)
        .filter(|l| l.starts_with("ERROR:"))
        .last()
        .map(str::to_string)
}

/// The request's own flags. `--playlist-items 1` keeps a pure playlist/channel link fast (it is
/// only recognised as a list, never asked); a single video is unaffected by it.
const FORMATS_FLAGS: &[&str] = &["--dump-single-json", "--flat-playlist", "--no-playlist", "--playlist-items", "1"];

/// The second ask after YouTube said a stream has not started. Only then: on every ask this flag
/// would also turn other no-format failures (DRM, say) into an empty list without their reason.
const FORMATS_UPCOMING_FLAGS: &[&str] =
    &["--dump-single-json", "--flat-playlist", "--no-playlist", "--playlist-items", "1", "--ignore-no-formats-error"];

/// YouTube's own "this stream has not started" reason, which carries no start time.
fn is_youtube_not_started(line: &str) -> bool {
    let Some(rest) = line.strip_prefix("ERROR: [youtube] ") else {
        return false;
    };
    let Some((_, reason)) = rest.split_once(": ") else {
        return false;
    };
    ["This live event will begin", "Premieres in", "Premiere will begin"].iter().any(|p| reason.starts_with(p))
}

/// Asks yt-dlp for a link's formats (`-J --flat-playlist --no-playlist` + the profile's
/// network/cookie args). `Err` carries yt-dlp's last `ERROR:` line, or a fixed English reason.
/// When YouTube says the stream has not started, it asks once more for the start time.
pub async fn fetch_formats(url: &str, net: &[String], timeout_ms: u64) -> Result<FormatsAnswer, String> {
    match run_formats(url, net, FORMATS_FLAGS, timeout_ms).await {
        Err(line) if is_youtube_not_started(&line) => match run_formats(url, net, FORMATS_UPCOMING_FLAGS, timeout_ms).await {
            Err(refusal) if refusal.starts_with("This live stream has not started yet") => Err(refusal),
            _ => Err(line),
        },
        other => other,
    }
}

enum QueryFailure {
    Spawn,
    Timeout,
}

/// Runs yt-dlp with prepared `args` (cookie copy already made), reading stdout (capped) and stderr
/// to the end; killed past `timeout_ms`.
async fn spawn_and_read(args: &[String], timeout_ms: u64) -> Result<(Vec<u8>, Vec<u8>), QueryFailure> {
    let mut command = crate::deps::runtime::ytdlp_command();
    prepare_query(&mut command)
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = command.spawn().map_err(|_| QueryFailure::Spawn)?;
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let read_all = async {
        let mut out = Vec::new();
        let mut err = Vec::new();
        let read_out = async {
            if let Some(s) = stdout.as_mut() {
                out = read_capped(s, FORMATS_STDOUT_CAP).await;
            }
        };
        let read_err = async {
            if let Some(s) = stderr.as_mut() {
                let _ = s.read_to_end(&mut err).await;
            }
        };
        tokio::join!(read_out, read_err);
        (out, err)
    };

    let pair = match tokio::time::timeout(Duration::from_millis(timeout_ms), read_all).await {
        Ok(pair) => pair,
        Err(_) => {
            let _ = child.kill().await;
            return Err(QueryFailure::Timeout);
        }
    };
    let _ = child.wait().await;
    Ok(pair)
}

/// Something other than blanks or `null` (what yt-dlp -J prints when the page fails).
fn has_answer(out: &[u8]) -> bool {
    let text: Vec<u8> = out.iter().copied().filter(|b| !b.is_ascii_whitespace()).collect();
    !text.is_empty() && text != b"null"
}

/// Runs yt-dlp with a full argv (`… -- <url>`, see `url_policy::with_yt_dlp_url_arg`) and returns
/// its stdout. `Err` carries yt-dlp's last `ERROR:` line (secrets in `net` masked), or a fixed
/// English reason when it gave no answer.
pub async fn run_prepared_query(args: &[String], net: &[String], timeout_ms: u64) -> Result<Vec<u8>, String> {
    let (args, _cookie_copy) = super::cookie_copy::with_private_cookie_copy(args)?;
    let (out, err) = spawn_and_read(&args, timeout_ms).await.map_err(|why| match why {
        QueryFailure::Spawn => "Could not start yt-dlp.".to_string(),
        QueryFailure::Timeout => "yt-dlp took too long.".to_string(),
    })?;
    if has_answer(&out) {
        return Ok(out);
    }
    Err(last_error_line(&err)
        .map(|line| crate::download::secret_mask::mask_line(&line, &crate::download::secret_mask::secret_values_in_args(net)))
        .unwrap_or_else(|| "yt-dlp gave no answer.".to_string()))
}

async fn run_formats(url: &str, net: &[String], flags: &[&str], timeout_ms: u64) -> Result<FormatsAnswer, String> {
    let Some((args, _cookie_copy)) = metadata_command_args(url, net, flags)? else {
        return Err("The cookie file could not be read.".to_string());
    };
    let (out, err) = spawn_and_read(&args, timeout_ms).await.map_err(|why| match why {
        QueryFailure::Spawn => "Could not start yt-dlp.".to_string(),
        QueryFailure::Timeout => "Timed out fetching formats.".to_string(),
    })?;

    match parse_formats_json(&out) {
        Ok(answer) => Ok(answer),
        // The card shows this line: the password and proxy credentials it may quote are masked.
        Err(reason) => Err(last_error_line(&err)
            .map(|line| crate::download::secret_mask::mask_line(&line, &crate::download::secret_mask::secret_values_in_args(net)))
            .unwrap_or(reason)),
    }
}

/// Used by `parse_dump_json_output`: reads `key` off a JSON object, keeps it only if it's a string
/// and non-empty (an absent key, a non-string value, or an empty string are all treated as absent).
fn json_str_field(value: &serde_json::Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .filter(|s| !s.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_null_json_answer_is_no_answer() {
        // yt-dlp -J prints `null` when the page fails (HTTP 410…); its error line is the answer.
        assert!(!has_answer(b"null\n"));
        assert!(!has_answer(b"  \r\n"));
        assert!(has_answer(b"{\"_type\": \"playlist\"}"));
    }

    #[test]
    fn a_metadata_request_gets_a_private_copy_of_the_cookie_file() {
        let dir = std::env::temp_dir().join(format!("arcfall-meta-cookies-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let user_file = dir.join("cookies.txt");
        std::fs::write(&user_file, "# Netscape HTTP Cookie File\n").unwrap();
        let net = vec![format!("--cookies={}", user_file.display())];

        let (args, copy) = metadata_command_args("https://e.com/v", &net, &["--get-title"]).unwrap().unwrap();
        let copy = copy.expect("a private copy");
        assert!(args.contains(&format!("--cookies={}", copy.path().display())), "{args:?}");
        assert!(!args.iter().any(|a| a.contains("cookies.txt")), "{args:?}");
        assert_eq!(args[args.len() - 2..], ["--", "https://e.com/v"]);
    }

    // ---- sanitize_title -----------------------------------------------------------------------

    #[test]
    fn metadata_args_include_network_options() {
        let net = vec!["--video-password=pw".to_string(), "--proxy=http://h:1".to_string()];
        let argv = metadata_argv(&net, &["--dump-json", "--no-playlist"]);
        assert_eq!(argv, ["--ignore-config", "--no-plugin-dirs", "--encoding", "utf-8", "--dump-json", "--no-playlist", "--video-password=pw", "--proxy=http://h:1"]);
        assert_eq!(metadata_argv(&[], &["--get-title"]), ["--ignore-config", "--no-plugin-dirs", "--encoding", "utf-8", "--get-title"]);
    }

    #[test]
    fn sanitize_title_replaces_unsafe_characters_with_underscore() {
        assert_eq!(sanitize_title(r#"a\b/c:d*e?f"g<h>i|j"#), "a_b_c_d_e_f_g_h_i_j");
    }

    #[test]
    fn sanitize_title_collapses_runs_of_unsafe_chars_into_one_underscore() {
        assert_eq!(sanitize_title("a???b"), "a_b");
        assert_eq!(sanitize_title(r#"a/\:b"#), "a_b");
    }

    #[test]
    fn sanitize_title_trims_whitespace() {
        assert_eq!(sanitize_title("  My Video  "), "My Video");
    }

    #[test]
    fn sanitize_title_falls_back_to_default_when_empty_or_whitespace_only() {
        assert_eq!(sanitize_title(""), "arcfall-download");
        assert_eq!(sanitize_title("   "), "arcfall-download");
    }

    #[test]
    fn sanitize_title_all_unsafe_chars_collapse_to_a_single_underscore_not_the_default() {
        // The `+` quantifier in the replace regex collapses an entire run of unsafe
        // characters into ONE "_" — "///" becomes "_", a non-empty string, so the
        // empty-after-sanitize fallback does NOT kick in here. Deliberate, not an oversight.
        assert_eq!(sanitize_title("///"), "_");
    }

    #[test]
    fn sanitize_title_preserves_safe_characters() {
        assert_eq!(sanitize_title("My Video (2024) - Part 1"), "My Video (2024) - Part 1");
    }

    // ---- is_unknownish_title --------------------------------------------------------------------

    #[test]
    fn is_unknownish_title_none_is_unknownish() {
        assert!(is_unknownish_title(None));
    }

    #[test]
    fn is_unknownish_title_empty_or_whitespace_only_is_unknownish() {
        assert!(is_unknownish_title(Some("")));
        assert!(is_unknownish_title(Some("   ")));
    }

    #[test]
    fn is_unknownish_title_tilde_is_unknownish() {
        assert!(is_unknownish_title(Some("~")));
    }

    #[test]
    fn is_unknownish_title_known_placeholder_strings_are_unknownish_case_insensitively() {
        assert!(is_unknownish_title(Some("unknown")));
        assert!(is_unknownish_title(Some("Unknown")));
        assert!(is_unknownish_title(Some("UNKNOWN TITLE")));
        assert!(is_unknownish_title(Some("Unknown Title / Unknown")));
        assert!(is_unknownish_title(Some("untitled")));
        assert!(is_unknownish_title(Some("Untitled")));
    }

    #[test]
    fn is_unknownish_title_url_shaped_strings_are_unknownish() {
        assert!(is_unknownish_title(Some("https://example.com/video")));
        assert!(is_unknownish_title(Some("HTTP://example.com")));
    }

    #[test]
    fn is_unknownish_title_real_titles_are_not_unknownish() {
        assert!(!is_unknownish_title(Some("My Cool Video")));
        assert!(!is_unknownish_title(Some("Rick Astley - Never Gonna Give You Up")));
        // Contains "unknown" as a substring but isn't exactly one of the known placeholders.
        assert!(!is_unknownish_title(Some("The Unknown Soldier")));
    }

    // ---- build_display_title --------------------------------------------------------------------

    #[test]
    fn build_display_title_unknownish_title_is_tilde() {
        assert_eq!(build_display_title(None, Some("Some Uploader")), "~");
        assert_eq!(build_display_title(Some("~"), Some("Some Uploader")), "~");
        assert_eq!(build_display_title(Some("unknown"), None), "~");
    }

    #[test]
    fn build_display_title_no_clean_uploader_returns_title_unchanged() {
        assert_eq!(build_display_title(Some("My Video"), None), "My Video");
        assert_eq!(build_display_title(Some("My Video"), Some("unknown")), "My Video");
        assert_eq!(build_display_title(Some("My Video"), Some("   ")), "My Video");
    }

    #[test]
    fn build_display_title_dedup_when_title_equals_uploader_case_insensitively() {
        assert_eq!(build_display_title(Some("Some Channel"), Some("some channel")), "Some Channel");
    }

    #[test]
    fn build_display_title_dedup_when_title_ends_with_slash_uploader() {
        assert_eq!(
            build_display_title(Some("Cool Video / Some Channel"), Some("Some Channel")),
            "Cool Video / Some Channel"
        );
    }

    #[test]
    fn build_display_title_dedup_when_title_contains_slash_uploader_mid_string() {
        assert_eq!(
            build_display_title(Some("Cool Video / Some Channel / Extra"), Some("Some Channel")),
            "Cool Video / Some Channel / Extra"
        );
    }

    #[test]
    fn build_display_title_plain_concatenation_when_no_dedup_match() {
        assert_eq!(build_display_title(Some("My Video"), Some("Some Channel")), "My Video / Some Channel");
    }

    // ---- fallback_title_from_url ----------------------------------------------------------------

    #[test]
    fn fallback_title_from_url_composes_host_and_last_path_segment() {
        assert_eq!(
            fallback_title_from_url("https://example.com/videos/my-cool-video"),
            "example.com - my-cool-video"
        );
    }

    #[test]
    fn fallback_title_from_url_strips_leading_www_once() {
        assert_eq!(
            fallback_title_from_url("https://www.example.com/videos/clip"),
            "example.com - clip"
        );
    }

    #[test]
    fn fallback_title_from_url_does_not_strip_non_leading_or_repeated_www() {
        // "www.www.example.com" -> only the first "www." is stripped , leaving "www.example.com" as the host.
        assert_eq!(
            fallback_title_from_url("https://www.www.example.com/clip"),
            "www.example.com - clip"
        );
    }

    #[test]
    fn fallback_title_from_url_uses_host_only_when_no_path_segment() {
        assert_eq!(fallback_title_from_url("https://example.com"), "example.com");
        assert_eq!(fallback_title_from_url("https://example.com/"), "example.com");
    }

    #[test]
    fn fallback_title_from_url_sanitizes_the_composed_string() {
        // `*` is a valid, unencoded RFC 3986 path character (a sub-delim), so it survives URL
        // parsing intact as part of the last path segment/slug — unlike `:`/`?`/`/`, which are
        // URL-structural and would be consumed by parsing (as scheme/query/segment separators)
        // before `sanitize_title` ever sees them. This exercises `sanitize_title` actually being
        // applied to the composed "host - slug" string.
        assert_eq!(
            fallback_title_from_url("https://example.com/videos/my*cool"),
            "example.com - my_cool"
        );
    }

    #[test]
    fn fallback_title_from_url_unparseable_url_falls_back_to_default() {
        assert_eq!(fallback_title_from_url("not a url"), "arcfall-download");
        assert_eq!(fallback_title_from_url(""), "arcfall-download");
    }

    // ---- assert_valid_url propagation through the Result-returning entry points ------------------
    //
    // These don't require yt-dlp/network access: an invalid URL is rejected by `assert_valid_url`
    // before any subprocess is spawned or HTTP request made.

    #[tokio::test]
    async fn pull_metadata_propagates_invalid_url_as_err() {
        let result = pull_metadata("not-a-url", 1000, &[]).await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn pull_metadata_rejects_flag_shaped_url() {
        let result = pull_metadata("--exec=rm -rf /", 1000, &[]).await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn fetch_metadata_with_timeout_propagates_invalid_url_as_err() {
        let result = fetch_metadata_with_timeout("ftp://example.com", 1000, &[]).await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn fetch_metadata_propagates_invalid_url_as_err() {
        let result = fetch_metadata("not-a-url", &[]).await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn fetch_title_uploader_propagates_invalid_url_as_err() {
        let result = fetch_title_uploader("not-a-url", &[]).await;
        assert!(result.is_err());
    }

    // ---- fetch_metadata / fetch_title_uploader against a nonexistent binary -----------------------
    //
    // `Command::spawn()` fails synchronously when "yt-dlp" isn't on PATH in the test environment,
    // exercising the "spawn error -> Ok(None)" branch 
    // without needing yt-dlp installed or any network access. If yt-dlp *is* installed in whatever
    // environment runs this suite, these still pass: a valid URL just causes a real (bounded, since
    // the URL is fake) subprocess attempt whose eventual failure/timeout still resolves to
    // `Ok(None)` or `Ok(Some(..))` — either way `Ok(..)` is asserted, not `Err`, without asserting
    // Option::None strictly to avoid flaking against an environment where yt-dlp happens to be
    // present.

    #[tokio::test]
    async fn fetch_metadata_returns_ok_for_a_valid_url() {
        let result = fetch_metadata("https://example.com/video", &[]).await;
        assert!(result.is_ok(), "a valid URL must not produce Err even if yt-dlp is unavailable");
    }

    #[tokio::test]
    async fn fetch_title_uploader_returns_ok_for_a_valid_url() {
        let result = fetch_title_uploader("https://example.com/video", &[]).await;
        assert!(result.is_ok(), "a valid URL must not produce Err even if yt-dlp is unavailable");
    }

    // ---- live streams -----------------------------------------------------------------------

    fn live_of(text: &str) -> Option<LiveState> {
        live_state_of(&serde_json::from_str(text).unwrap())
    }

    #[test]
    fn live_state_reads_is_live() {
        assert_eq!(live_of(r#"{"title":"x","live_status":"is_live"}"#), Some(LiveState::Live));
    }

    #[test]
    fn live_state_reads_upcoming_with_start() {
        assert_eq!(
            live_of(r#"{"live_status":"is_upcoming","release_timestamp":1767225600}"#),
            Some(LiveState::Upcoming { starts_at: Some(1767225600) })
        );
    }

    #[test]
    fn live_state_upcoming_without_start() {
        let none = Some(LiveState::Upcoming { starts_at: None });
        assert_eq!(live_of(r#"{"live_status":"is_upcoming"}"#), none);
        assert_eq!(live_of(r#"{"live_status":"is_upcoming","release_timestamp":0}"#), none);
        assert_eq!(live_of(r#"{"live_status":"is_upcoming","release_timestamp":null}"#), none);
    }

    #[test]
    fn live_state_falls_back_to_is_live_bool() {
        assert_eq!(live_of(r#"{"is_live":true}"#), Some(LiveState::Live));
        assert_eq!(live_of(r#"{"is_live":false}"#), None);
    }

    #[test]
    fn finished_and_plain_videos_are_not_live() {
        for status in ["was_live", "post_live", "not_live"] {
            assert_eq!(live_of(&format!(r#"{{"live_status":"{status}","is_live":false}}"#)), None, "{status}");
        }
        assert_eq!(live_of(r#"{"title":"x"}"#), None);
    }

    #[test]
    fn dump_json_output_carries_the_live_state() {
        let result = parse_dump_json_output(b"{\"title\": \"Stream\", \"live_status\": \"is_live\"}\n").unwrap();
        assert_eq!(result.title.as_deref(), Some("Stream"));
        assert_eq!(result.live, Some(LiveState::Live));
        let plain = parse_dump_json_output(b"{\"title\": \"Clip\", \"live_status\": \"not_live\"}\n").unwrap();
        assert_eq!(plain.live, None);
    }

    #[test]
    fn a_playlist_whose_first_entry_is_a_stream_is_not_refused() {
        // A pure playlist / channel tab prints one line per entry; the job is the whole list.
        let entry = b"{\"title\": \"Soon\", \"live_status\": \"is_upcoming\", \"playlist_id\": \"PL1\", \"playlist_index\": 1}\n";
        assert_eq!(parse_dump_json_output(entry).unwrap().live, None);
        let single = b"{\"title\": \"Soon\", \"live_status\": \"is_upcoming\", \"playlist_id\": null, \"playlist_index\": null}\n";
        assert!(parse_dump_json_output(single).unwrap().live.is_some());
    }

    #[test]
    fn live_refusal_lines_are_fixed() {
        assert_eq!(live_refusal(&LiveState::Live), "This is a live stream: live streams are not supported yet.");
        assert_eq!(
            live_refusal(&LiveState::Upcoming { starts_at: Some(1767225600) }),
            "This live stream has not started yet (starts at 1767225600)."
        );
        assert_eq!(live_refusal(&LiveState::Upcoming { starts_at: None }), "This live stream has not started yet.");
    }

    #[test]
    fn formats_json_refuses_a_live_stream() {
        let live = br#"{"title":"x","live_status":"is_live","formats":[{"format_id":"95","ext":"mp4"}]}"#;
        assert_eq!(parse_formats_json(live).err(), Some(live_refusal(&LiveState::Live)));
        let upcoming = br#"{"title":"x","live_status":"is_upcoming","release_timestamp":1767225600}"#;
        assert_eq!(
            parse_formats_json(upcoming).err(),
            Some(live_refusal(&LiveState::Upcoming { starts_at: Some(1767225600) }))
        );
    }

    #[test]
    fn the_details_pull_still_answers_for_a_stream_without_formats() {
        // A not-yet-started stream has no formats; without this flag yt-dlp prints no JSON at all.
        assert!(metadata_argv(&[], DUMP_JSON_FLAGS).iter().any(|a| a == "--ignore-no-formats-error"));
    }

    // ---- pure parsing helpers (not exposed publicly, but directly testable within the module) -----

    #[test]
    fn parse_dump_json_output_extracts_first_json_line_with_truthy_field() {
        let buf = b"Some log noise\n{\"title\": \"My Video\", \"uploader\": \"Someone\", \"thumbnail\": \"http://x/y.jpg\"}\nmore noise\n";
        let result = parse_dump_json_output(buf).unwrap();
        assert_eq!(result.title, Some("My Video".to_string()));
        assert_eq!(result.uploader, Some("Someone".to_string()));
        assert_eq!(result.thumb, Some("http://x/y.jpg".to_string()));
    }

    #[test]
    fn parse_dump_json_output_returns_none_when_all_relevant_fields_are_falsy() {
        let buf = b"{\"id\": \"abc\"}\n";
        assert_eq!(parse_dump_json_output(buf), None);
    }

    #[test]
    fn parse_dump_json_output_returns_none_for_unparseable_or_missing_json_line() {
        assert_eq!(parse_dump_json_output(b"no json here at all\n"), None);
        assert_eq!(parse_dump_json_output(b"{not valid json\n"), None);
        assert_eq!(parse_dump_json_output(b""), None);
    }

    #[test]
    fn parse_title_uploader_output_splits_first_two_non_empty_lines() {
        let result = parse_title_uploader_output(b"My Title\nMy Uploader\n").unwrap();
        assert_eq!(result.title, Some("My Title".to_string()));
        assert_eq!(result.uploader, Some("My Uploader".to_string()));
        assert_eq!(result.thumb, None);
    }

    #[test]
    fn parse_title_uploader_output_single_line_has_no_uploader() {
        let result = parse_title_uploader_output(b"Only A Title\n").unwrap();
        assert_eq!(result.title, Some("Only A Title".to_string()));
        assert_eq!(result.uploader, None);
    }

    #[test]
    fn parse_title_uploader_output_filters_blank_lines() {
        let result = parse_title_uploader_output(b"\n\nMy Title\n\nMy Uploader\n\n").unwrap();
        assert_eq!(result.title, Some("My Title".to_string()));
        assert_eq!(result.uploader, Some("My Uploader".to_string()));
    }

    #[test]
    fn parse_title_uploader_output_all_blank_is_none() {
        assert_eq!(parse_title_uploader_output(b"\n\n  \n"), None);
        assert_eq!(parse_title_uploader_output(b""), None);
    }

    // ---- merge_metadata -----------------------------------------------------------------------

    #[test]
    fn merge_metadata_simple_fields_override_when_present() {
        let last = Some(Metadata {
            title: Some("Old Title".to_string()),
            uploader: Some("Old Uploader".to_string()),
            thumb: Some("http://thumb".to_string()),
            live: None,
        });
        let simple = Metadata {
            title: Some("New Title".to_string()),
            uploader: None,
            thumb: None,
            live: None,
        };
        let merged = merge_metadata(last, simple);
        assert_eq!(merged.title, Some("New Title".to_string()), "simple's title overrides last_result's");
        assert_eq!(
            merged.uploader,
            Some("Old Uploader".to_string()),
            "simple's None uploader must not clobber last_result's"
        );
        assert_eq!(
            merged.thumb,
            Some("http://thumb".to_string()),
            "thumb always comes from last_result; simple never carries one"
        );
    }

    #[test]
    fn merge_metadata_with_no_last_result_uses_simple_fields_only() {
        let simple = Metadata {
            title: Some("Title".to_string()),
            uploader: Some("Uploader".to_string()),
            thumb: None,
            live: None,
        };
        let merged = merge_metadata(None, simple);
        assert_eq!(merged.title, Some("Title".to_string()));
        assert_eq!(merged.uploader, Some("Uploader".to_string()));
        assert_eq!(merged.thumb, None);
    }

    // ---- get_youtube_id / get_youtube_thumb ----------------------------------------------------

    #[test]
    fn get_youtube_id_extracts_v_param_from_youtube_com() {
        assert_eq!(
            get_youtube_id("https://www.youtube.com/watch?v=dQw4w9WgXcQ"),
            Some("dQw4w9WgXcQ".to_string())
        );
    }

    #[test]
    fn get_youtube_id_extracts_path_from_youtu_be() {
        assert_eq!(
            get_youtube_id("https://youtu.be/dQw4w9WgXcQ"),
            Some("dQw4w9WgXcQ".to_string())
        );
    }

    #[test]
    fn get_youtube_id_non_youtube_url_is_none() {
        assert_eq!(get_youtube_id("https://example.com/watch?v=abc"), None);
    }

    #[test]
    fn get_youtube_id_malformed_url_is_none() {
        assert_eq!(get_youtube_id("not a url"), None);
    }

    #[test]
    fn get_youtube_id_empty_id_is_none() {
        // An empty id gives no thumbnail; a "/vi//hqdefault.jpg" URL is broken.
        assert_eq!(get_youtube_id("https://youtu.be/"), None);
        assert_eq!(get_youtube_id("https://www.youtube.com/watch?v="), None);
        assert_eq!(get_youtube_thumb("https://youtu.be/"), None);
    }

    #[test]
    fn get_youtube_id_youtube_com_without_v_param_is_none() {
        assert_eq!(get_youtube_id("https://www.youtube.com/watch"), None);
    }

    #[test]
    fn get_youtube_thumb_derives_hqdefault_url_from_youtu_be() {
        assert_eq!(
            get_youtube_thumb("https://youtu.be/dQw4w9WgXcQ"),
            Some("https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg".to_string())
        );
    }

    #[test]
    fn get_youtube_thumb_derives_hqdefault_url_from_youtube_com() {
        assert_eq!(
            get_youtube_thumb("https://youtube.com/watch?v=dQw4w9WgXcQ"),
            Some("https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg".to_string())
        );
    }

    #[test]
    fn get_youtube_thumb_non_youtube_url_is_none() {
        assert_eq!(get_youtube_thumb("https://example.com/video"), None);
    }

    #[test]
    fn get_youtube_thumb_malformed_url_is_none() {
        assert_eq!(get_youtube_thumb("not a url"), None);
    }

    // ---- json_str_field -----------------------------------------------------------------------

    #[test]
    fn json_str_field_treats_empty_string_as_absent() {
        let value: serde_json::Value = serde_json::json!({"title": ""});
        assert_eq!(json_str_field(&value, "title"), None);
    }

    #[test]
    fn json_str_field_treats_missing_key_or_non_string_as_absent() {
        let value: serde_json::Value = serde_json::json!({"title": 42});
        assert_eq!(json_str_field(&value, "title"), None);
        assert_eq!(json_str_field(&value, "missing"), None);
    }

    #[test]
    fn json_str_field_extracts_non_empty_string() {
        let value: serde_json::Value = serde_json::json!({"title": "Hello"});
        assert_eq!(json_str_field(&value, "title"), Some("Hello".to_string()));
    }

    #[test]
    fn format_id_rule() {
        for ok in ["399", "251-drc", "hls-1080p", "dash.v1@x=2"] {
            assert!(valid_format_id(ok), "{ok} should be valid");
        }
        let long = "a".repeat(65);
        for bad in ["", "-f", "a/b", "a b", "best[height<=1]", long.as_str()] {
            assert!(!valid_format_id(bad), "{bad} should be rejected");
        }
        assert!(valid_format_id(&"a".repeat(64)));
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_dropped_query_child_is_killed() {
        let mut command = tokio::process::Command::new("cmd");
        command.args(["/C", "ping -n 30 127.0.0.1 >NUL"]);
        prepare_query(&mut command);
        let child = command.spawn().unwrap();
        let pid = child.id().unwrap();
        drop(child);
        tokio::time::sleep(Duration::from_millis(800)).await;
        let out = std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .output()
            .unwrap();
        let listing = String::from_utf8_lossy(&out.stdout);
        assert!(!listing.contains(&pid.to_string()), "pid {pid} still running: {listing}");
    }

    #[tokio::test]
    async fn capped_read_keeps_at_most_the_cap_and_drains_the_rest() {
        let data = vec![b'x'; 1000];
        let mut reader: &[u8] = &data;
        let kept = read_capped(&mut reader, 300).await;
        assert_eq!(kept.len(), 300);
        assert!(reader.is_empty(), "the rest must be drained so the writer never blocks");
        let mut small: &[u8] = b"{}";
        assert_eq!(read_capped(&mut small, 300).await, b"{}".to_vec());
    }

    #[test]
    fn format_id_rule_rejects_yt_dlp_selector_keywords() {
        // These are read by yt-dlp as selectors, not ids ("all" downloads every stream).
        for kw in ["all", "mergeall", "b", "bv", "ba", "w", "wv", "wa", "best", "worst",
                   "bestvideo", "bestaudio", "worstvideo", "worstaudio", "best.2", "bv.3"] {
            assert!(!valid_format_id(kw), "{kw} should be rejected");
        }
        for ok in ["best1", "ball", "b-1", "allx"] {
            assert!(valid_format_id(ok), "{ok} should stay valid");
        }
    }

    #[test]
    fn override_rule() {
        assert!(valid_format_override("399+140"));
        assert!(valid_format_override("18"));
        for bad in ["399+140+251", "+140", "399+", "", "399++140", "best/worst"] {
            assert!(!valid_format_override(bad), "{bad} should be rejected");
        }
    }

    fn video_fixture(formats: serde_json::Value) -> Vec<u8> {
        serde_json::json!({
            "_type": "video",
            "title": "Big Buck Bunny",
            "uploader": "Blender",
            "thumbnail": "https://i.ytimg.com/vi/x/hq.jpg",
            "duration": 596.5,
            "formats": formats,
        })
        .to_string()
        .into_bytes()
    }

    #[test]
    fn parse_video_keeps_streams() {
        let buf = video_fixture(serde_json::json!([
            {"format_id": "18", "ext": "mp4", "vcodec": "avc1.42001E", "acodec": "mp4a.40.2", "width": 640, "height": 360, "fps": 25, "tbr": 500.5, "filesize": 1000},
            {"format_id": "399", "ext": "mp4", "vcodec": "av01.0.08M.08", "acodec": "none", "width": 1920, "height": 1080, "fps": 60.0, "tbr": 2000.0, "filesize_approx": 5000, "format_note": "1080p60"},
            {"format_id": "140", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2", "abr": 129.5, "language": "en"}
        ]));
        let FormatsAnswer::Video { title, uploader, thumb, duration_sec, formats, .. } = parse_formats_json(&buf).unwrap() else {
            panic!("expected a video answer");
        };
        assert_eq!(title.as_deref(), Some("Big Buck Bunny"));
        assert_eq!(uploader.as_deref(), Some("Blender"));
        assert_eq!(thumb.as_deref(), Some("https://i.ytimg.com/vi/x/hq.jpg"));
        assert_eq!(duration_sec, Some(596.5));
        assert_eq!(formats.len(), 3);
        assert_eq!(formats[0].id, "18");
        assert_eq!(formats[0].height, Some(360));
        assert_eq!(formats[0].fps, Some(25.0));
        assert_eq!(formats[0].filesize, Some(1000));
        assert_eq!(formats[1].acodec.as_deref(), Some("none"));
        assert_eq!(formats[1].filesize_approx, Some(5000));
        assert_eq!(formats[1].format_note.as_deref(), Some("1080p60"));
        assert_eq!(formats[2].vcodec.as_deref(), Some("none"));
        assert_eq!(formats[2].abr, Some(129.5));
        assert_eq!(formats[2].language.as_deref(), Some("en"));
    }

    #[test]
    fn parse_drops_storyboards_and_empty() {
        let buf = video_fixture(serde_json::json!([
            {"format_id": "sb0", "ext": "mhtml", "vcodec": "none", "acodec": "none"},
            {"format_id": "x1", "ext": "mhtml"},
            {"format_id": "nothing", "ext": "mp4", "vcodec": "none", "acodec": "none"},
            {"format_id": "18", "ext": "mp4", "vcodec": "avc1", "acodec": "mp4a"}
        ]));
        let FormatsAnswer::Video { formats, .. } = parse_formats_json(&buf).unwrap() else { panic!() };
        let ids: Vec<&str> = formats.iter().map(|f| f.id.as_str()).collect();
        assert_eq!(ids, vec!["18"]);
    }

    #[test]
    fn parse_drops_only_numbered_storyboard_ids() {
        // YouTube's storyboards are sb0..sbN; other sites may use ids that merely start with "sb".
        let buf = video_fixture(serde_json::json!([
            {"format_id": "sb2", "ext": "jpg", "vcodec": "jpg", "acodec": "none"},
            {"format_id": "sbs-1080", "ext": "mp4", "vcodec": "avc1", "acodec": "mp4a"},
            {"format_id": "sb", "ext": "mp4", "vcodec": "avc1", "acodec": "mp4a"}
        ]));
        let FormatsAnswer::Video { formats, .. } = parse_formats_json(&buf).unwrap() else { panic!() };
        let ids: Vec<&str> = formats.iter().map(|f| f.id.as_str()).collect();
        assert_eq!(ids, vec!["sbs-1080", "sb"]);
    }

    #[test]
    fn parse_keeps_only_usable_extensions() {
        // The window sends the row's ext as the container; start_download accepts [a-z0-9]{1,5}.
        let buf = video_fixture(serde_json::json!([
            {"format_id": "a", "ext": "unknown_video", "vcodec": "avc1", "acodec": "mp4a"},
            {"format_id": "b", "vcodec": "avc1", "acodec": "mp4a"},
            {"format_id": "c", "ext": "", "vcodec": "avc1", "acodec": "mp4a"},
            {"format_id": "d", "ext": "MP4", "vcodec": "avc1", "acodec": "mp4a"},
            {"format_id": "e", "ext": "webm", "vcodec": "vp9", "acodec": "none"}
        ]));
        let FormatsAnswer::Video { formats, .. } = parse_formats_json(&buf).unwrap() else { panic!() };
        let kept: Vec<(&str, &str)> = formats.iter().map(|f| (f.id.as_str(), f.ext.as_str())).collect();
        assert_eq!(kept, vec![("d", "mp4"), ("e", "webm")]);
    }

    #[test]
    fn parse_drops_ids_failing_the_rule() {
        let buf = video_fixture(serde_json::json!([
            {"format_id": "hls-1080p", "ext": "mp4", "vcodec": "avc1", "acodec": "mp4a"},
            {"format_id": "dash:v1", "ext": "mp4", "vcodec": "avc1", "acodec": "none"}
        ]));
        let FormatsAnswer::Video { formats, .. } = parse_formats_json(&buf).unwrap() else { panic!() };
        let ids: Vec<&str> = formats.iter().map(|f| f.id.as_str()).collect();
        assert_eq!(ids, vec!["hls-1080p"]);
    }

    #[test]
    fn parse_keeps_the_last_row_of_a_repeated_id() {
        // yt-dlp's `-f <id>` takes the last format with that id (its selector reverses the list).
        let buf = video_fixture(serde_json::json!([
            {"format_id": "18", "ext": "mp4", "vcodec": "avc1", "acodec": "mp4a", "height": 360},
            {"format_id": "22", "ext": "mp4", "vcodec": "avc1", "acodec": "mp4a", "height": 720},
            {"format_id": "18", "ext": "webm", "vcodec": "vp9", "acodec": "opus", "height": 480}
        ]));
        let FormatsAnswer::Video { formats, .. } = parse_formats_json(&buf).unwrap() else { panic!() };
        let kept: Vec<(&str, &str)> = formats.iter().map(|f| (f.id.as_str(), f.ext.as_str())).collect();
        assert_eq!(kept, vec![("22", "mp4"), ("18", "webm")]);
    }

    #[test]
    fn parse_playlist() {
        let buf = br#"{"_type":"playlist","title":"List","entries":[{"_type":"url","url":"https://x"}]}"#;
        assert_eq!(parse_formats_json(buf).unwrap(), FormatsAnswer::Playlist);
    }

    #[test]
    fn parse_missing_formats() {
        let buf = br#"{"title":"No formats here"}"#;
        let FormatsAnswer::Video { title, formats, .. } = parse_formats_json(buf).unwrap() else { panic!() };
        assert_eq!(title.as_deref(), Some("No formats here"));
        assert!(formats.is_empty());
    }

    #[test]
    fn parse_garbage_is_err() {
        assert!(parse_formats_json(b"").is_err());
        assert!(parse_formats_json(b"not json at all").is_err());
        assert!(parse_formats_json(b"[1,2]").is_err());
    }

    #[test]
    fn formats_answer_serializes_with_kind_tag() {
        let v = serde_json::to_value(FormatsAnswer::Playlist).unwrap();
        assert_eq!(v, serde_json::json!({"kind": "playlist"}));
        let v = serde_json::to_value(FormatsAnswer::Video { title: None, uploader: None, thumb: None, duration_sec: Some(1.0), formats: vec![], chapters: vec![] }).unwrap();
        assert_eq!(v["kind"], "video");
        assert_eq!(v["durationSec"], 1.0);
    }

    #[test]
    fn last_error_line_keeps_the_last_error() {
        let err = b"WARNING: something\nERROR: [youtube] x: first\nERROR: [youtube] x: Sign in to confirm you're not a bot\n";
        assert_eq!(last_error_line(err).as_deref(), Some("ERROR: [youtube] x: Sign in to confirm you're not a bot"));
        assert_eq!(last_error_line(b"WARNING: only"), None);
    }

    #[tokio::test]
    async fn fetch_formats_propagates_invalid_url_as_err() {
        assert!(fetch_formats("not a url", &[], 1000).await.is_err());
    }

    #[test]
    fn a_not_started_error_asks_again_for_the_start_time() {
        assert!(is_youtube_not_started("ERROR: [youtube] abc: This live event will begin in 3 hours."));
        assert!(is_youtube_not_started("ERROR: [youtube] abc: Premieres in 5 hours"));
        assert!(!is_youtube_not_started("ERROR: [vimeo] 1: Premieres in 5 hours"));
        assert!(!is_youtube_not_started("ERROR: [youtube] abc: Video unavailable"));
        let again = metadata_argv(&[], FORMATS_UPCOMING_FLAGS);
        assert!(again.iter().any(|a| a == "--ignore-no-formats-error"));
        assert!(!metadata_argv(&[], FORMATS_FLAGS).iter().any(|a| a == "--ignore-no-formats-error"));
    }

    #[test]
    fn formats_request_reads_one_playlist_item_only() {
        // A channel with thousands of videos must answer "playlist" quickly, not time out.
        let argv = metadata_argv(&[], FORMATS_FLAGS);
        for flag in ["--dump-single-json", "--flat-playlist", "--no-playlist", "--playlist-items", "1"] {
            assert!(argv.iter().any(|a| a == flag), "{flag} missing in {argv:?}");
        }
    }

    #[test]
    fn parse_multi_video_and_float_sizes() {
        assert_eq!(parse_formats_json(br#"{"_type":"multi_video","entries":[]}"#).unwrap(), FormatsAnswer::Playlist);
        let buf = video_fixture(serde_json::json!([
            {"format_id": "18", "ext": "mp4", "vcodec": "avc1", "acodec": "mp4a", "filesize_approx": 1234.6, "format_note": "360p"}
        ]));
        let answer = parse_formats_json(&buf).unwrap();
        let FormatsAnswer::Video { formats, .. } = &answer else { panic!() };
        assert_eq!(formats[0].filesize_approx, Some(1235));
        let v = serde_json::to_value(&answer).unwrap();
        assert_eq!(v["formats"][0]["filesizeApprox"], 1235);
        assert_eq!(v["formats"][0]["formatNote"], "360p");
    }


    #[test]
    fn chapters_are_read_and_broken_ones_dropped() {
        let buf = br#"{"title":"T","duration":100,"formats":[],"chapters":[{"title":"Intro","start_time":0,"end_time":10},{"title":"Bad","start_time":20,"end_time":20},{"start_time":30,"end_time":40},{"title":"Nan","start_time":"x","end_time":50}]}"#;
        let FormatsAnswer::Video { chapters, .. } = parse_formats_json(buf).unwrap() else { panic!() };
        // An untitled chapter keeps its times (the UI sends it as a range); end <= start and non-numbers go.
        assert_eq!(
            chapters,
            vec![
                Chapter { title: "Intro".into(), start_sec: 0.0, end_sec: 10.0 },
                Chapter { title: "".into(), start_sec: 30.0, end_sec: 40.0 },
            ]
        );
    }

    #[test]
    fn no_chapters_key_is_an_empty_list() {
        let answer = parse_formats_json(br#"{"title":"T","formats":[]}"#).unwrap();
        let FormatsAnswer::Video { chapters, .. } = &answer else { panic!() };
        assert!(chapters.is_empty());
        let v = serde_json::to_value(&answer).unwrap();
        assert_eq!(v["chapters"], serde_json::json!([]));
        let with = parse_formats_json(br#"{"formats":[],"chapters":[{"title":"A","start_time":1.5,"end_time":2}]}"#).unwrap();
        assert_eq!(serde_json::to_value(&with).unwrap()["chapters"], serde_json::json!([{"title":"A","startSec":1.5,"endSec":2.0}]));
    }

}
