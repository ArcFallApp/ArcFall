// Finds the file a download produced.
//
// Two independent responsibilities, both ported here:
// 1. `extract_output_path_hint` — sniffs a single yt-dlp stdout line for a hint about the file
//    it just wrote/merged/downloaded.
// 2. `find_downloaded_file` — given a set of those hints accumulated over a job's run plus the
//    output directory, resolves the actual downloaded file on disk, via a three-phase fallback
//    chain: definitive hints -> best-scored candidate -> directory scan.
//
// `find_downloaded_file` uses `std::fs`/synchronous filesystem calls deliberately (not
// `tokio::fs`); async callers must wrap it in `tokio::task::spawn_blocking`.

use std::path::Path;

use once_cell::sync::Lazy;
use regex::Regex;

use super::state::OutputCandidate;
use crate::security::download_policy::{is_inside_root, lexically_normalize};

const TEMP_EXTENSIONS: [&str; 4] = [".part", ".ytdl", ".tmp", ".temp"];

/// Files written next to the video (`--write-info-json`, `--write-description`, thumbnails,
/// subtitles, `--keep-fragments` pieces): never the card's file, in any phase. `--mtime` dates the
/// video itself in the past, so the scan could otherwise pick the fresh side file instead.
/// Recorded as candidates all the same (a cancel removes their `.part`), but never picked.
const SIDE_FILE_SUFFIXES: [&str; 19] = [
    ".info.json", ".live_chat.json", ".description", ".jpg", ".jpeg", ".png", ".webp", ".vtt", ".srt", ".ass", ".lrc",
    ".ttml", ".srv1", ".srv2", ".srv3", ".json3", ".sbv", ".dfxp", ".ytdl",
];

fn is_side_file(name_lower: &str) -> bool {
    SIDE_FILE_SUFFIXES.iter().any(|ext| name_lower.ends_with(ext)) || name_lower.contains(".part-frag")
}

fn is_side_path(full: &str) -> bool {
    let name = Path::new(full).file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    is_side_file(&name)
}

/// Phase C (directory scan) limits: the scan never walks the whole tree. yt-dlp writes into the output folder
/// itself (templates may add a sub-folder or two), so three levels is plenty.
const MAX_SCAN_DEPTH: usize = 3;
const MAX_SCAN_ENTRIES: usize = 5_000;

/// The two hint kinds that can short-circuit `find_downloaded_file` in
/// Phase A without needing to score every candidate.
const DEFINITIVE_OUTPUT_KINDS: [&str; 2] = ["already_downloaded", "final_output"];

/// How much each hint kind is trusted. A plain `match`-backed lookup reads more
/// naturally here than a `HashMap` given the fixed, small (5-entry) key set — see
/// `output_hint_score` below.
fn output_hint_score(kind: &str) -> i32 {
    match kind {
        "already_downloaded" => 120,
        "final_output" => 110,
        "destination" => 80,
        "quoted_hint" => 60,
        _ => 40, // "unknown"
    }
}

fn looks_like_url(value: &str) -> bool {
    static URL_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^https?://").unwrap());
    URL_RE.is_match(value.trim())
}

/// Strips ANSI escape sequences. `\x1b` is ESC (`0x1B`).
fn strip_ansi(value: &str) -> String {
    static ANSI_RE: Lazy<Regex> = Lazy::new(|| Regex::new("\u{1b}\\[[0-9;]*m").unwrap());
    ANSI_RE.replace_all(value, "").into_owned()
}

fn strip_matching_quotes(value: &str) -> String {
    let s = value.trim();
    if s.is_empty() {
        return String::new();
    }
    let bytes = s.as_bytes();
    let first = bytes[0];
    let last = bytes[bytes.len() - 1];
    let is_matching_quote_pair =
        (first == b'"' && last == b'"') || (first == b'\'' && last == b'\'');
    if is_matching_quote_pair {
        if s.len() >= 2 {
            return s[1..s.len() - 1].trim().to_string();
        }
        return String::new();
    }
    s.to_string()
}

fn looks_like_file_path(value: &str) -> bool {
    let s = value.trim();
    if s.is_empty() || looks_like_url(s) {
        return false;
    }
    static DRIVE_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[A-Za-z]:[\\/]").unwrap());
    if DRIVE_RE.is_match(s) {
        return true;
    }
    if s.starts_with("\\\\") || s.starts_with('/') || s.starts_with("./") || s.starts_with("../") {
        return true;
    }
    if s.contains('\\') || s.contains('/') {
        return true;
    }
    static EXT_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\.[A-Za-z0-9]{2,8}$").unwrap());
    EXT_RE.is_match(s)
}

/// Char-count based (rather than byte-slicing) so a full-width/combining
/// character elsewhere in `full_path` can't shift a byte-offset extension cut.
fn strip_temp_extension(full_path: &str) -> Option<String> {
    if full_path.is_empty() {
        return None;
    }
    let lower = full_path.to_lowercase();
    for ext in TEMP_EXTENSIONS {
        if lower.ends_with(ext) {
            let keep = full_path.chars().count() - ext.chars().count();
            return Some(full_path.chars().take(keep).collect());
        }
    }
    None
}

fn is_temp_path(full_path: &str) -> bool {
    let lower = full_path.to_lowercase();
    TEMP_EXTENSIONS.iter().any(|ext| lower.ends_with(ext))
}

/// A path starting with a bare separator (`\` or `/`) counts as absolute, whether or not it has a drive
/// letter — e.g. `\dl\video.mp4`. Rust's `Path::is_absolute()` on Windows is stricter: it requires a
/// drive/UNC prefix *and* a root, so a driveless-rooted path like `\dl\video.mp4` reports `false`. This
/// helper widens the check (`Path::is_absolute()` already covers the drive/UNC case; the extra `starts_with`
/// arm covers the driveless-rooted case Rust misses).
fn is_absolute_or_rooted(cleaned: &str, candidate: &Path) -> bool {
    candidate.is_absolute() || cleaned.starts_with('\\') || cleaned.starts_with('/')
}

/// Reuses
/// `security::download_policy::lexically_normalize` for the lexical `.`/`..`-collapsing part of
/// path resolution rather than reimplementing it (see that function's doc
/// comment).
///
/// Uses `is_absolute_or_rooted` rather than `Path::is_absolute()` alone to decide the
/// absolute-vs-relative-to-`output_dir` branch — see that helper's doc comment for why a bare
/// `Path::is_absolute()` check would silently reroot a driveless-rooted Windows hint under
/// `output_dir` instead of normalizing it as-is.
fn normalize_output_path(raw_path: &str, output_dir: &str) -> Option<String> {
    let cleaned = strip_matching_quotes(&strip_ansi(raw_path));
    if cleaned.is_empty() || looks_like_url(&cleaned) {
        return None;
    }
    let candidate = Path::new(&cleaned);
    let normalized = if is_absolute_or_rooted(&cleaned, candidate) {
        lexically_normalize(candidate)
    } else {
        let base = if output_dir.is_empty() {
            Path::new(".")
        } else {
            Path::new(output_dir)
        };
        lexically_normalize(&base.join(candidate))
    };
    Some(normalized.to_string_lossy().into_owned())
}

/// `normalize_output_path`, kept only when the result sits inside `output_dir`: a hint can be any quoted path
/// yt-dlp printed, and the resolved file is what the card's open / reveal / delete actions act on.
fn normalize_output_path_inside(raw_path: &str, output_dir: &str) -> Option<String> {
    if output_dir.is_empty() {
        return None;
    }
    let full = normalize_output_path(raw_path, output_dir)?;
    is_inside_root(Path::new(&full), Path::new(output_dir)).then_some(full)
}

/// One yt-dlp stdout-line output-path hint. `kind` is a plain `String` (not an enum) — matching the existing
/// convention `state::OutputCandidate.kind` already uses, rather than introducing a new type that
/// would need conversion at the boundary between the two.
#[derive(Debug, Clone, PartialEq)]
pub struct OutputHint {
    pub kind: String,
    pub raw_path: String,
}

static SPLIT_CHAPTERS_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)^\[SplitChapters\]").unwrap());
static ARCHIVE_SKIP_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)^\[download\]\s.*has already been recorded in the archive\s*$").unwrap());

/// yt-dlp's `[download] <id>: <title> has already been recorded in the archive`: the video was
/// skipped on purpose (`--download-archive`), so no file is coming.
pub fn is_archive_skip_line(line: &str) -> bool {
    ARCHIVE_SKIP_RE.is_match(strip_ansi(line).trim())
}

/// Seven ordered regex matchers are
/// tried in sequence — first match whose captured group passes `looks_like_file_path` wins; if
/// none match, any quoted substring that passes `looks_like_file_path` becomes a `"quoted_hint"`.
pub fn extract_output_path_hint(line: &str) -> Option<OutputHint> {
    let text = strip_ansi(line);
    let text = text.trim();
    // `--split-chapters` writes one extra file per chapter; the card keeps the whole video.
    if text.is_empty() || SPLIT_CHAPTERS_RE.is_match(text) {
        return None;
    }

    static MATCHERS: Lazy<Vec<(&'static str, Regex)>> = Lazy::new(|| {
        vec![
            (
                "already_downloaded",
                Regex::new(r"(?i)^\[download\]\s+(.+?)\s+has already been downloaded\b").unwrap(),
            ),
            (
                "final_output",
                Regex::new(r"(?i)^\[Merger\]\s+Merging formats into\s+(.+)$").unwrap(),
            ),
            (
                "final_output",
                Regex::new(r"(?i)^\[ExtractAudio\]\s+Destination:\s+(.+)$").unwrap(),
            ),
            (
                // `--remux-video` / `--recode-video`: "Remuxing video from webm to mkv;
                // Destination: <path>" (yt-dlp postprocessor/ffmpeg.py, FFmpegVideoConvertorPP).
                "final_output",
                Regex::new(r"(?i)^\[(?:VideoRemuxer|VideoConvertor)\]\s+\w+ video from\s+\S+\s+to\s+\S+;\s+Destination:\s+(.+)$")
                    .unwrap(),
            ),
            (
                "final_output",
                Regex::new(
                    r"(?i)^\[(?:Metadata|EmbedThumbnail|ThumbnailsConvertor)\]\s+.+?\s+to\s+(.+)$",
                )
                .unwrap(),
            ),
            (
                "final_output",
                Regex::new(r"(?i)^\[Fixup\w*\]\s+.+?\s+of\s+(.+)$").unwrap(),
            ),
            (
                "destination",
                Regex::new(r"(?i)^\[download\]\s+Destination:\s+(.+)$").unwrap(),
            ),
        ]
    });

    for (kind, re) in MATCHERS.iter() {
        let Some(caps) = re.captures(text) else {
            continue;
        };
        let Some(m) = caps.get(1) else { continue };
        let raw_path = strip_matching_quotes(m.as_str());
        if !looks_like_file_path(&raw_path) {
            continue;
        }
        return Some(OutputHint {
            kind: kind.to_string(),
            raw_path,
        });
    }

    static QUOTED_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r#"["']([^"']+)["']"#).unwrap());
    if let Some(caps) = QUOTED_RE.captures(text) {
        if let Some(m) = caps.get(1) {
            let raw_path = m.as_str();
            if looks_like_file_path(raw_path) {
                return Some(OutputHint {
                    kind: "quoted_hint".to_string(),
                    raw_path: raw_path.to_string(),
                });
            }
        }
    }

    None
}

/// The key candidate paths are compared by: lowercased on Windows.
fn normalize_candidate_key(full_path: &str) -> String {
    if cfg!(windows) {
        full_path.to_lowercase()
    } else {
        full_path.to_string()
    }
}

/// Max candidates kept per job.
const MAX_OUTPUT_CANDIDATES: usize = 48;

/// Lives here
/// (not in `process_supervisor.rs`) because it needs this module's private `normalize_output_path`/
/// `normalize_candidate_key`. Sniffs `line` for an output-path hint and records it in
/// `candidates`: a path already present (by case-insensitive key on Windows) only has its `kind`
/// upgraded when the new hint scores higher, and its `seen_at` refreshed; a new path is appended,
/// and the list is capped at the newest 48 entries. Called by the actor for every line of an
/// active download.
pub fn record_output_candidate(candidates: &mut Vec<OutputCandidate>, output_dir: &str, line: &str, now_ms: i64) {
    if output_dir.is_empty() || line.is_empty() {
        return;
    }
    let Some(hint) = extract_output_path_hint(line) else {
        return;
    };
    let Some(full) = normalize_output_path(&hint.raw_path, output_dir) else {
        return;
    };

    let key = normalize_candidate_key(&full);
    if let Some(existing) = candidates.iter_mut().find(|c| normalize_candidate_key(&c.path) == key) {
        if output_hint_score(&hint.kind) > output_hint_score(&existing.kind) {
            existing.kind = hint.kind;
        }
        existing.seen_at = now_ms;
        return;
    }

    candidates.push(OutputCandidate { path: full, kind: hint.kind, seen_at: now_ms });
    if candidates.len() > MAX_OUTPUT_CANDIDATES {
        let excess = candidates.len() - MAX_OUTPUT_CANDIDATES;
        candidates.drain(0..excess);
    }
}

/// Every video file a run left in `dir`, `final_path` first: a playlist's entries each have one.
/// Side files, temporary files, format pieces (`name.f137.mp4`, merged and normally deleted)
/// and paths outside `dir` are left out; a file named twice counts once.
pub fn run_videos(dir: &str, final_path: &str, candidates: &[OutputCandidate]) -> Vec<String> {
    static FORMAT_PIECE_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\.f[0-9A-Za-z_-]+\.[0-9A-Za-z]+$").unwrap());
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    let mut add = |full: String| {
        if seen.insert(normalize_candidate_key(&full)) {
            out.push(full);
        }
    };
    add(final_path.to_string());
    for c in candidates {
        let Some(full) = normalize_output_path_inside(&c.path, dir) else { continue };
        if is_side_path(&full) || is_temp_path(&full) || FORMAT_PIECE_RE.is_match(&full) {
            continue;
        }
        if Path::new(&full).is_file() {
            add(full);
        }
    }
    out
}

/// Milliseconds since the Unix epoch, like a file's modified time. `0` on any platform/clock
/// error (should not happen in practice) rather than panicking.
fn mtime_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// For a normalized full path, the ordered list of trial paths
/// to `stat` — the temp-extension-stripped variant first (if it differs from the full path), then
/// the full path itself.
fn trial_paths(full: &str) -> Vec<String> {
    let mut paths = vec![full.to_string()];
    if let Some(no_temp) = strip_temp_extension(full) {
        if no_temp != full {
            paths.insert(0, no_temp);
        }
    }
    paths
}

/// A definitive/kind-scored candidate found to exist on disk during Phase B.
struct ScoredCandidate {
    full: String,
    mtime: i64,
    is_temp: bool,
    score: i32,
    seen_at: i64,
}

/// `output_candidates` reuses `state::OutputCandidate` (rather than a second, parallel type) —
/// the same type `process_supervisor.rs`'s (future) candidate-recording logic and this function
/// both need to agree on.
///
/// A plain synchronous `fn` (not `async fn`): async callers wrap it in
/// `tokio::task::spawn_blocking`.
pub fn find_downloaded_file(
    dir: &str,
    not_before: Option<i64>,
    output_candidates: &[OutputCandidate],
) -> Option<String> {
    match find_downloaded_file_inner(dir, not_before, output_candidates) {
        Ok(result) => result,
        Err(err) => {
            // Logged; the caller treats it as "no file found".
            log::warn!("findDownloadedFile failed: {err}");
            None
        }
    }
}

fn find_downloaded_file_inner(
    dir: &str,
    not_before: Option<i64>,
    output_candidates: &[OutputCandidate],
) -> std::io::Result<Option<String>> {
    let not_before = not_before.filter(|n| *n > 0);
    let floor = not_before.map(|n| n - 5000);

    // Phase A: definitive hints only, can short-circuit.
    for entry in output_candidates {
        let kind = if entry.kind.is_empty() {
            "unknown"
        } else {
            entry.kind.as_str()
        };
        if !DEFINITIVE_OUTPUT_KINDS.contains(&kind) {
            continue;
        }
        let Some(full) = normalize_output_path_inside(&entry.path, dir).filter(|f| !is_side_path(f)) else {
            continue;
        };
        for trial in trial_paths(&full) {
            if let Ok(meta) = std::fs::metadata(&trial) {
                if meta.is_file() {
                    return Ok(Some(trial));
                }
            }
        }
    }

    // Phase B: score every candidate, keep the single best.
    let mut best: Option<ScoredCandidate> = None;
    for entry in output_candidates {
        let kind = if entry.kind.is_empty() {
            "unknown"
        } else {
            entry.kind.as_str()
        };
        let seen_at = entry.seen_at;
        let Some(full) = normalize_output_path_inside(&entry.path, dir).filter(|f| !is_side_path(f)) else {
            continue;
        };
        for trial in trial_paths(&full) {
            let meta = match std::fs::metadata(&trial) {
                Ok(m) if m.is_file() => m,
                _ => continue,
            };
            let is_temp = is_temp_path(&trial);
            let score = output_hint_score(kind) + if is_temp { -100 } else { 0 };
            let mtime = mtime_ms(&meta);

            let is_better = match &best {
                None => true,
                Some(b) => {
                    score > b.score
                        || (score == b.score && seen_at > b.seen_at)
                        || (score == b.score && seen_at == b.seen_at && mtime > b.mtime)
                }
            };
            if is_better {
                best = Some(ScoredCandidate {
                    full: trial,
                    mtime,
                    is_temp,
                    score,
                    seen_at,
                });
            }
        }
    }

    if let Some(b) = &best {
        if !b.is_temp {
            return Ok(Some(b.full.clone()));
        }
    }

    // Phase C: directory DFS fallback scan, bounded: at most MAX_SCAN_DEPTH levels /
    // MAX_SCAN_ENTRIES entries, and only files written since the run started (minus 5 s slack).
    // A newest-file-of-any-age fallback could hand a card someone else's file; with no start time there is
    // nothing to tell this run's file apart, so no guess is made.
    let Some(floor) = floor else {
        return Ok(best.map(|b| b.full));
    };
    let mut stack: Vec<(std::path::PathBuf, usize)> = vec![(Path::new(dir).to_path_buf(), 0)];
    let mut newest_recent: Option<(String, i64)> = None;
    let mut seen_entries = 0usize;

    'scan: while let Some((current, depth)) = stack.pop() {
        let read = std::fs::read_dir(&current)?;
        for entry in read {
            seen_entries += 1;
            if seen_entries > MAX_SCAN_ENTRIES {
                log::warn!("findDownloadedFile: scan of {dir} stopped after {MAX_SCAN_ENTRIES} entries");
                break 'scan;
            }
            let entry = entry?;
            let file_type = entry.file_type()?;
            let path = entry.path();
            if file_type.is_dir() {
                if depth < MAX_SCAN_DEPTH {
                    stack.push((path, depth + 1));
                }
                continue;
            }
            let name_lower = entry.file_name().to_string_lossy().to_lowercase();
            if TEMP_EXTENSIONS.iter().any(|ext| name_lower.ends_with(ext)) || is_side_file(&name_lower) {
                continue;
            }
            let Ok(meta) = std::fs::metadata(&path) else {
                continue;
            };
            let mtime = mtime_ms(&meta);
            if mtime >= floor && newest_recent.as_ref().map_or(true, |(_, m)| mtime > *m) {
                newest_recent = Some((path.to_string_lossy().into_owned(), mtime));
            }
        }
    }

    if let Some((full, _)) = newest_recent {
        return Ok(Some(full));
    }

    Ok(best.map(|b| b.full))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remux_and_recode_destinations_are_final_output() {
        // Line shapes from yt-dlp's postprocessor/ffmpeg.py (FFmpegVideoConvertorPP.run).
        for (line, path) in [
            (r"[VideoRemuxer] Remuxing video from webm to mkv; Destination: C:\dl\a.mkv", r"C:\dl\a.mkv"),
            (r"[VideoConvertor] Converting video from webm to mp4; Destination: C:\dl\a.mp4", r"C:\dl\a.mp4"),
        ] {
            let hint = extract_output_path_hint(line).expect(line);
            assert_eq!((hint.kind.as_str(), hint.raw_path.as_str()), ("final_output", path), "{line}");
        }
    }

    #[test]
    fn split_chapter_lines_are_not_output_candidates() {
        assert_eq!(extract_output_path_hint(r"[SplitChapters] Chapter 001; Destination: C:\dl\a - 001 Intro.mp4"), None);
        assert_eq!(extract_output_path_hint(r"[SplitChapters] Chapter 002; Destination: C:\dl\Bob's 'x' - 002.mp4"), None);
    }

    #[test]
    fn archive_skip_line_is_recognized() {
        assert!(is_archive_skip_line("[download] abc123: Some Title has already been recorded in the archive"));
        assert!(is_archive_skip_line("[download] abc123: has already been recorded in the archive"));
        assert!(!is_archive_skip_line("[download] C:\\dl\\a.mp4 has already been downloaded"));
    }
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    // ---- record_output_candidate ------------------------------------------------

    #[test]
    fn record_output_candidate_adds_a_resolved_candidate_from_a_hint_line() {
        let mut candidates = Vec::new();
        record_output_candidate(&mut candidates, r"C:\out", "[download] Destination: clip.mp4", 10);
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].path, r"C:\out\clip.mp4");
        assert_eq!(candidates[0].kind, "destination");
        assert_eq!(candidates[0].seen_at, 10);
    }

    #[test]
    fn record_output_candidate_ignores_lines_without_a_hint_or_without_an_output_dir() {
        let mut candidates = Vec::new();
        record_output_candidate(&mut candidates, r"C:\out", "[youtube] abc: Downloading webpage", 1);
        record_output_candidate(&mut candidates, "", "[download] Destination: clip.mp4", 1);
        assert!(candidates.is_empty());
    }

    #[test]
    fn record_output_candidate_upgrades_kind_of_an_existing_path_only_when_score_is_higher() {
        let mut candidates = Vec::new();
        record_output_candidate(&mut candidates, r"C:\out", "[download] Destination: clip.mp4", 1);
        record_output_candidate(&mut candidates, r"C:\out", r#"[Merger] Merging formats into "clip.mp4""#, 2);
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].kind, "final_output");
        assert_eq!(candidates[0].seen_at, 2);

        record_output_candidate(&mut candidates, r"C:\out", "[download] Destination: clip.mp4", 3);
        assert_eq!(candidates[0].kind, "final_output", "lower score must not downgrade");
        assert_eq!(candidates[0].seen_at, 3, "seen_at refreshes regardless");
    }

    #[test]
    fn record_output_candidate_keeps_only_the_newest_48_entries() {
        let mut candidates = Vec::new();
        for i in 0..50 {
            record_output_candidate(&mut candidates, r"C:\out", &format!("[download] Destination: f{i}.mp4"), i);
        }
        assert_eq!(candidates.len(), 48);
        assert_eq!(candidates[0].path, r"C:\out\f2.mp4");
        assert_eq!(candidates[47].path, r"C:\out\f49.mp4");
    }

    // ---- extract_output_path_hint ------------------------------------------------------------

    #[test]
    fn extracts_already_downloaded_hint() {
        let hint =
            extract_output_path_hint("[download] C:\\dl\\video.mp4 has already been downloaded")
                .unwrap();
        assert_eq!(hint.kind, "already_downloaded");
        assert_eq!(hint.raw_path, "C:\\dl\\video.mp4");
    }

    #[test]
    fn extracts_final_output_hint_via_merger_subpattern() {
        let hint =
            extract_output_path_hint("[Merger] Merging formats into \"C:\\dl\\out.mkv\"").unwrap();
        assert_eq!(hint.kind, "final_output");
        assert_eq!(hint.raw_path, "C:\\dl\\out.mkv");
    }

    #[test]
    fn extracts_destination_hint() {
        let hint =
            extract_output_path_hint("[download] Destination: C:\\dl\\video.f137.mp4").unwrap();
        assert_eq!(hint.kind, "destination");
        assert_eq!(hint.raw_path, "C:\\dl\\video.f137.mp4");
    }

    #[test]
    fn extracts_quoted_hint_when_no_matcher_matches() {
        let hint =
            extract_output_path_hint("some unrelated log mentioning 'C:\\dl\\thing.mp4'").unwrap();
        assert_eq!(hint.kind, "quoted_hint");
        assert_eq!(hint.raw_path, "C:\\dl\\thing.mp4");
    }

    #[test]
    fn returns_none_when_nothing_matches() {
        assert_eq!(extract_output_path_hint("just a plain log line"), None);
    }

    #[test]
    fn rejects_a_captured_group_that_looks_like_a_url() {
        // Would otherwise match the "destination" matcher, but the captured group is a URL, so
        // `looks_like_file_path`/`looks_like_url` must reject it and the whole function falls
        // through to no match (no quoted substring here to fall back to either).
        let result = extract_output_path_hint("[download] Destination: https://example.com/x");
        assert_eq!(result, None);
    }

    // ---- normalize_output_path ---------------------------------------------------------------

    #[test]
    fn normalize_output_path_treats_backslash_rooted_driveless_path_as_absolute() {
        // Regression test: ANY leading separator counts as absolute, drive letter or not. Rust's
        // `Path::is_absolute()` alone requires a drive/UNC prefix and would report `false` here,
        // which would incorrectly join this hint under `output_dir` instead of normalizing it
        // as-is (staying driveless-rooted).
        let result = normalize_output_path("\\dl\\video.mp4", "C:\\output").unwrap();
        assert_eq!(
            result, "\\dl\\video.mp4",
            "a driveless-rooted hint must stay driveless-rooted, not get joined under output_dir"
        );
    }

    #[test]
    fn normalize_output_path_treats_forward_slash_rooted_driveless_path_as_absolute_like_node() {
        let result = normalize_output_path("/dl/video.mp4", "C:\\output").unwrap();
        assert_eq!(result, "\\dl\\video.mp4");
    }

    #[test]
    fn normalize_output_path_still_joins_a_plain_relative_path_under_output_dir() {
        // Sanity check that the fix didn't widen the "absolute-like" check too far: an ordinary
        // relative path (no leading separator at all) must still resolve against `output_dir`.
        let result = normalize_output_path("video.mp4", "C:\\output").unwrap();
        assert_eq!(result, "C:\\output\\video.mp4");
    }

    #[test]
    fn normalize_output_path_still_resolves_drive_lettered_absolute_paths_as_before() {
        let result = normalize_output_path("C:\\dl\\video.mp4", "C:\\output").unwrap();
        assert_eq!(result, "C:\\dl\\video.mp4");
    }

    // ---- find_downloaded_file --------------------------------------------------------------

    struct TempDir {
        path: std::path::PathBuf,
    }

    impl TempDir {
        fn new(tag: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path =
                std::env::temp_dir().join(format!("arcfall-output-resolver-test-{tag}-{nanos}"));
            fs::create_dir_all(&path).unwrap();
            Self { path }
        }

        fn path_str(&self) -> String {
            self.path.to_string_lossy().into_owned()
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn run_videos_lists_every_video_the_run_left_with_the_final_file_first() {
        let dir = TempDir::new("run-videos");
        let d = dir.path_str();
        let file = |name: &str| {
            let p = dir.path.join(name);
            fs::write(&p, b"x").unwrap();
            p.to_string_lossy().into_owned()
        };
        let one = file("One.mp4");
        let two = file("Two.mp4");
        let three = file("Three.mp4");
        let thumb = file("Two.webp");
        let piece = file("Two.f137.mp4"); // a format piece kept by `-k` is not the entry's video
        let c = |path: &str, kind: &str| OutputCandidate { path: path.to_string(), kind: kind.to_string(), seen_at: 1 };
        let candidates = vec![
            c(&one, "final_output"),
            c(&dir.path.join("One.f251.webm").to_string_lossy(), "destination"), // merged and deleted
            c(&piece, "destination"),
            c(&two, "already_downloaded"),
            c(&thumb, "final_output"),
            c(&two.to_uppercase(), "final_output"), // the same file in another case (Windows)
            c(&three, "destination"),
            c(r"C:\elsewhere\x.mp4", "final_output"), // outside the folder
        ];
        let got = run_videos(&d, &three, &candidates);
        let expected = if cfg!(windows) { vec![three.clone(), one, two] } else { vec![three.clone(), one, two.clone(), two.to_uppercase()] };
        // Off Windows the upper-case twin is a different (missing) file and drops out anyway.
        let expected: Vec<String> = expected.into_iter().filter(|p| std::path::Path::new(p).is_file()).collect();
        assert_eq!(got, expected);
    }

    #[test]
    fn phase_a_short_circuits_on_a_definitive_hint_that_exists() {
        let dir = TempDir::new("phase-a");
        let target = dir.path.join("final.mp4");
        fs::write(&target, b"data").unwrap();

        let candidates = vec![OutputCandidate {
            path: target.to_string_lossy().into_owned(),
            kind: "final_output".to_string(),
            seen_at: 1,
        }];

        let result = find_downloaded_file(&dir.path_str(), None, &candidates).unwrap();
        assert_eq!(result, target.to_string_lossy().into_owned());
    }

    #[test]
    fn phase_b_prefers_higher_score_regardless_of_seen_at() {
        let dir = TempDir::new("phase-b");
        let low_score = dir.path.join("low.mp4");
        let high_score = dir.path.join("high.mp4");
        fs::write(&low_score, b"data").unwrap();
        fs::write(&high_score, b"data").unwrap();

        // "destination" (80) beats "quoted_hint" (60) regardless of seen_at/mtime.
        let candidates = vec![
            OutputCandidate {
                path: low_score.to_string_lossy().into_owned(),
                kind: "quoted_hint".to_string(),
                seen_at: 999,
            },
            OutputCandidate {
                path: high_score.to_string_lossy().into_owned(),
                kind: "destination".to_string(),
                seen_at: 1,
            },
        ];

        let result = find_downloaded_file(&dir.path_str(), None, &candidates).unwrap();
        assert_eq!(result, high_score.to_string_lossy().into_owned());
    }

    #[test]
    fn phase_b_tie_breaks_on_seen_at_when_scores_are_equal() {
        let dir = TempDir::new("phase-b-seen-at");
        let earlier = dir.path.join("earlier.mp4");
        let later = dir.path.join("later.mp4");
        fs::write(&earlier, b"data").unwrap();
        fs::write(&later, b"data").unwrap();

        let candidates = vec![
            OutputCandidate {
                path: earlier.to_string_lossy().into_owned(),
                kind: "destination".to_string(),
                seen_at: 1,
            },
            OutputCandidate {
                path: later.to_string_lossy().into_owned(),
                kind: "destination".to_string(),
                seen_at: 2,
            },
        ];

        let result = find_downloaded_file(&dir.path_str(), None, &candidates).unwrap();
        assert_eq!(result, later.to_string_lossy().into_owned());
    }

    #[test]
    fn phase_b_tie_breaks_on_mtime_when_score_and_seen_at_are_equal() {
        let dir = TempDir::new("phase-b-mtime");
        let older = dir.path.join("older.mp4");
        let newer = dir.path.join("newer.mp4");
        fs::write(&older, b"data").unwrap();
        fs::write(&newer, b"data").unwrap();

        // Force explicit, unambiguous mtimes so the tie-break is deterministic regardless of how
        // fast the two `fs::write` calls above actually ran.
        let base = SystemTime::now() - std::time::Duration::from_secs(120);
        fs::OpenOptions::new()
            .write(true)
            .open(&older)
            .unwrap()
            .set_modified(base)
            .unwrap();
        fs::OpenOptions::new()
            .write(true)
            .open(&newer)
            .unwrap()
            .set_modified(base + std::time::Duration::from_secs(60))
            .unwrap();

        let candidates = vec![
            OutputCandidate {
                path: older.to_string_lossy().into_owned(),
                kind: "destination".to_string(),
                seen_at: 5,
            },
            OutputCandidate {
                path: newer.to_string_lossy().into_owned(),
                kind: "destination".to_string(),
                seen_at: 5,
            },
        ];

        let result = find_downloaded_file(&dir.path_str(), None, &candidates).unwrap();
        assert_eq!(result, newer.to_string_lossy().into_owned());
    }

    fn now_ms() -> i64 {
        SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as i64
    }

    fn set_age(path: &std::path::Path, secs: u64) {
        fs::OpenOptions::new()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(SystemTime::now() - std::time::Duration::from_secs(secs))
            .unwrap();
    }

    #[test]
    fn phase_c_falls_back_to_directory_scan_when_no_candidates_match() {
        let dir = TempDir::new("phase-c");
        let real_file = dir.path.join("scanned.mp4");
        fs::write(&real_file, b"data").unwrap();

        let result = find_downloaded_file(&dir.path_str(), Some(now_ms()), &[]).unwrap();
        assert_eq!(result, real_file.to_string_lossy().into_owned());
    }

    // The scan must not fall back to the newest file in the folder even
    // when it predates the run, or "delete file" on a card could remove an unrelated download.
    // `--mtime` gives the video the server's old date, so the scan cannot see it; the fresh
    // `.info.json` next to it must still never become the card's file.
    #[test]
    fn side_files_are_never_the_output() {
        let dir = TempDir::new("side-files");
        let video = dir.path.join("v.mp4");
        let info = dir.path.join("v.info.json");
        let thumb = dir.path.join("v.jpg");
        fs::write(&video, b"data").unwrap();
        set_age(&video, 3600 * 24 * 365);
        fs::write(&info, b"{}").unwrap();
        fs::write(&thumb, b"img").unwrap();
        let as_candidate = |path: &std::path::Path, kind: &str| OutputCandidate {
            path: path.to_string_lossy().into_owned(),
            kind: kind.to_string(),
            seen_at: 5,
        };
        // A thumbnail named as "final" (e.g. by a ThumbnailsConvertor line) is skipped in Phase A.
        let result = find_downloaded_file(&dir.path_str(), Some(now_ms()), &[as_candidate(&thumb, "final_output"), as_candidate(&video, "destination")]);
        assert_eq!(result, Some(video.to_string_lossy().into_owned()));
        // No candidate at all: the scan sees only side files written since the start → nothing.
        assert_eq!(find_downloaded_file(&dir.path_str(), Some(now_ms()), &[as_candidate(&info, "destination")]), None);
        // They are still recorded (a cancel cleans their `.part`), never picked.
        let mut candidates = Vec::new();
        record_output_candidate(&mut candidates, &dir.path_str(), &format!("[download] Destination: {}", info.display()), 1);
        assert_eq!(candidates.len(), 1);
        assert_eq!(find_downloaded_file(&dir.path_str(), None, &candidates), None);
    }

    #[test]
    fn fragment_files_are_side_files() {
        let dir = TempDir::new("fragments");
        fs::write(dir.path.join("v.mp4.part-Frag3"), b"frag").unwrap();
        fs::write(dir.path.join("v.f137.mp4.part-Frag12"), b"frag").unwrap();
        assert_eq!(find_downloaded_file(&dir.path_str(), Some(now_ms()), &[]), None);
        for name in ["v.mp4.part-frag3", "x.live_chat.json", "x.en.ttml", "x.srv3", "x.json3", "x.sbv", "x.dfxp", "x.srv1", "x.info.json", "x.en.vtt", "x.srt", "x.ass", "x.lrc", "x.webp", "x.png", "x.jpeg", "x.description", "x.ytdl"] {
            assert!(is_side_file(name), "{name}");
        }
        for name in ["x.mp4", "x.mkv", "x.mp3", "x.webm", "x.json.mp4", "x.opus"] {
            assert!(!is_side_file(name), "{name}");
        }
    }

    #[test]
    fn phase_c_never_returns_a_file_older_than_the_run() {
        let dir = TempDir::new("phase-c-stale");
        let old_file = dir.path.join("someone-elses.mp4");
        fs::write(&old_file, b"data").unwrap();
        set_age(&old_file, 3600);

        assert_eq!(find_downloaded_file(&dir.path_str(), Some(now_ms()), &[]), None);
    }

    #[test]
    fn phase_c_does_not_guess_without_a_run_start_time() {
        let dir = TempDir::new("phase-c-no-floor");
        fs::write(dir.path.join("any.mp4"), b"data").unwrap();

        assert_eq!(find_downloaded_file(&dir.path_str(), None, &[]), None);
    }

    #[test]
    fn phase_c_does_not_descend_past_the_depth_limit() {
        let dir = TempDir::new("phase-c-depth");
        let mut deep = dir.path.clone();
        for level in 0..=MAX_SCAN_DEPTH {
            deep = deep.join(format!("d{level}"));
        }
        fs::create_dir_all(&deep).unwrap();
        fs::write(deep.join("too-deep.mp4"), b"data").unwrap();

        assert_eq!(find_downloaded_file(&dir.path_str(), Some(now_ms()), &[]), None);
    }

    // A hint (e.g. a quoted path in yt-dlp output) naming a file
    // outside the job's output folder must not become the card's file.
    #[test]
    fn hints_outside_the_output_dir_are_ignored() {
        let dir = TempDir::new("hint-inside");
        let elsewhere = TempDir::new("hint-outside");
        let outside_file = elsewhere.path.join("not-ours.mp4");
        fs::write(&outside_file, b"data").unwrap();

        for kind in ["final_output", "destination", "quoted_hint"] {
            let candidates = vec![OutputCandidate {
                path: outside_file.to_string_lossy().into_owned(),
                kind: kind.to_string(),
                seen_at: 1,
            }];
            assert_eq!(find_downloaded_file(&dir.path_str(), Some(now_ms()), &candidates), None, "kind {kind}");
        }
    }

    #[test]
    fn phase_c_skips_temp_extensions() {
        let dir = TempDir::new("phase-c-skip-temp");
        let temp_file = dir.path.join("in-progress.mp4.part");
        fs::write(&temp_file, b"data").unwrap();

        // No non-temp file present anywhere, and no candidates -> nothing to return.
        let result = find_downloaded_file(&dir.path_str(), Some(now_ms()), &[]);
        assert_eq!(result, None);
    }

    #[test]
    fn phase_c_recurses_into_subdirectories() {
        let dir = TempDir::new("phase-c-recurse");
        let sub = dir.path.join("sub");
        fs::create_dir_all(&sub).unwrap();
        let nested_file = sub.join("nested.mp4");
        fs::write(&nested_file, b"data").unwrap();

        let result = find_downloaded_file(&dir.path_str(), Some(now_ms()), &[]).unwrap();
        assert_eq!(result, nested_file.to_string_lossy().into_owned());
    }
}
