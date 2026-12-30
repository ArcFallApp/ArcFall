// The yt-dlp CLI argument list builder (`build_format_string`, `build_args`).
//
// **Security-critical.** This is the last stop before a URL-derived, quality/format-derived
// argument list is handed to a child-process spawn (`std::process::Command`, no shell). Argument
// injection there means an attacker-controlled value that starts with `-` gets interpreted by
// yt-dlp's arg parser as a flag instead of a positional value. That threat is already fully
// defended against by `crate::security::url_policy::with_yt_dlp_url_arg` (tested
// there) — this module REUSES that function for the URL-appending step rather than
// reimplementing the `--`-separator logic. See the `build_args` doc comment for the exact call site.
//
// `progress_parser.rs` parses yt-dlp stdout lines produced by the exact `PROGRESS_TEMPLATE`
// string, so any drift here silently breaks that parser.
//

use crate::settings::danger::{validate_danger, DangerField};
use crate::download::output_template::join_output_path;
use crate::download::state::DownloadJob;
use crate::security::url_policy::with_yt_dlp_url_arg;
use crate::settings::model::{
    AudioFormat, Fixup, Fragments, IpVersion, ProfileSettings, RecodeTarget, RemuxTarget, Retries, SleepRequests, SleepSubtitles,
    SponsorCategory, SubConvert,
};

/// The archive file ArcFall uses when the profile turns the archive on without choosing a file.
pub const DEFAULT_ARCHIVE_FILE_NAME: &str = "arcfall-arsiv.txt";

/// Byte-for-byte identical —
/// see module doc comment for why that matters.
pub const PROGRESS_TEMPLATE: &str = "%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.speed)s|%(progress.total_bytes_estimate)s|%(progress.eta)s|%(progress.elapsed)s";

/// Result of `build_args`: the finished argument vector plus the resolved output template
/// (the caller re-uses the template afterward, e.g. for the job's meta and logging, so it is
/// carried through rather than discarded).
#[derive(Debug, Clone, PartialEq)]
pub struct BuildArgsResult {
    pub args: Vec<String>,
    pub output_template: String,
}

/// Order of checks:
/// 1. `job.format == "mp3"` short-circuits to `"bestaudio/best"` — the actual audio
///    extraction flags (`-x --audio-format mp3 --audio-quality 0`) are NOT added here; those are
///    appended separately in `build_args`.
/// 2. `quality` trimmed.
/// 3. "already an explicit yt-dlp format string" detection: either an exact match
///    against a fixed allowlist of bare keywords, OR the presence of any of `[ ] + = /` anywhere
///    in the string. Either way, the string is returned completely
///    unmodified — this is a pass-through, not a transformation.
/// 4. otherwise, extract the first run of digits/)`, i.e. the *first*
///    digit run anywhere in the string, not the whole string) and derive
///    `bestvideo[height<=N]+bestaudio/best` from it. `Number(match[1])` means
///    leading zeros are stripped by the numeric round-trip (e.g. "0720p" -> 720) — mirrored here
///    via `str::parse::<u64>`.
/// 5. no digits found at all (including an empty/missing quality) falls back to
///    `"bestvideo+bestaudio/best"`.
///
/// "TV'de oynasın" (`tv_applies`): H.264 + AAC streams go first, ahead of the expression above,
/// which stays as the fallback for a site that offers none.
pub fn build_format_string(job: &DownloadJob) -> String {
    // A chosen format replaces the profile's whole selection (quality, audio only, language).
    if let Some(chosen) = &job.options.format_override {
        return chosen.format_id.clone();
    }
    let normal = normal_format_string(job);
    if !tv_applies(job) {
        return normal;
    }
    const V: &str = "[vcodec~='^(avc|h264)']";
    const A: &str = "[acodec~='^(mp4a|aac)']";
    let cap = height_cap(job.quality.trim()).map_or(String::new(), |h| format!("[height<={h}]"));
    let video = format!("bestvideo{cap}{V}+bestaudio{A}");
    let single = format!("best{cap}{V}{A}");
    let lang = job.options.audio_language.as_str();
    // TV first, then the audio language, then today's choice.
    if lang.is_empty() {
        format!("{video}/{single}/{normal}")
    } else {
        format!("{video}[language^={lang}]/{video}/{single}/{normal}")
    }
}

/// When "TV'de oynasın" changes the download: a video (not audio only, no format picked in the
/// window), no re-encode, no remux into anything but MP4, and one of ArcFall's own quality presets
/// (`best`, `bestvideo+bestaudio/best`, `<N>p`); a hand-written format string is left alone.
pub(crate) fn tv_applies(job: &DownloadJob) -> bool {
    let o = &job.options;
    o.tv_playable
        && !o.audio_only
        && o.format_override.is_none()
        && o.recode_video == RecodeTarget::None
        && matches!(o.remux_video, RemuxTarget::None | RemuxTarget::Mp4)
        && {
            let q = job.quality.trim();
            q == "best" || q == "bestvideo+bestaudio/best" || height_cap(q).is_some()
        }
}

/// The height of an `<N>p` preset (`1080p` -> 1080); anything else has none.
fn height_cap(q: &str) -> Option<u64> {
    let digits = q.strip_suffix('p')?;
    if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok()
}

/// Today's expression without "TV'de oynasın": the preset plus the preferred audio language.
fn normal_format_string(job: &DownloadJob) -> String {
    let base = base_format_string(job);
    let lang = job.options.audio_language.as_str();
    if lang.is_empty() {
        return base;
    }
    // Preferred audio language (validated when saved: `[a-z-]` code, never flag- or selector-shaped).
    // Only ArcFall's own presets get it, with the plain preset as fallback when no track matches;
    // other presets and hand-written format strings download exactly what they did before.
    if job.options.audio_only {
        return format!("bestaudio[language^={lang}]/bestaudio/best");
    }
    if base == "bestvideo+bestaudio/best" {
        return format!("bestvideo+bestaudio[language^={lang}]/{base}");
    }
    if let Some(video) = base.strip_suffix("+bestaudio/best").filter(|v| v.starts_with("bestvideo[height<=")) {
        return format!("{video}+bestaudio[language^={lang}]/{base}");
    }
    base
}

fn base_format_string(job: &DownloadJob) -> String {
    // 1. audio-only short-circuit
    if job.options.audio_only {
        return "bestaudio/best".to_string();
    }

    // 2. trim
    let q = job.quality.trim();

    // Plain `best` only accepts a pre-merged single file, which some videos
    // lack ("Requested format is not available") — fall back to merging separate streams.
    if q == "best" {
        return "best/bestvideo+bestaudio".to_string();
    }

    // 3. explicit-format detection
    const EXPLICIT_KEYWORDS: [&str; 5] = [
        "best",
        "bestvideo",
        "worstvideo",
        "bestaudio",
        "bestvideo+bestaudio/best",
    ];
    let looks_like_explicit_format_string =
        EXPLICIT_KEYWORDS.contains(&q) || q.chars().any(|c| matches!(c, '[' | ']' | '+' | '=' | '/'));
    if looks_like_explicit_format_string {
        return q.to_string();
    }

    // 4. first digit run -> height cap
    let first_digit_run: String = q
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .take_while(|c| c.is_ascii_digit())
        .collect();
    if let Ok(height) = first_digit_run.parse::<u64>() {
        return format!("bestvideo[height<={height}]+bestaudio/best");
    }

    // 5. no digits at all -> default
    "bestvideo+bestaudio/best".to_string()
}

/// The `format`/`quality` a job shows (cards, events) for a profile: the audio format and
/// `bestaudio/best` when it downloads audio only, else `mp4` and the chosen quality.
/// A remux or recode sets the video's final container, the recode winning (it decides the
/// container itself).
pub fn job_format_and_quality(p: &ProfileSettings) -> (String, String) {
    if p.audio_only {
        (p.audio_format.as_arg().to_string(), "bestaudio/best".to_string())
    } else if p.recode_video != RecodeTarget::None {
        (p.recode_video.as_arg().to_string(), p.quality.clone())
    } else if p.remux_video != RemuxTarget::None {
        (p.remux_video.as_arg().to_string(), p.quality.clone())
    } else {
        ("mp4".to_string(), p.quality.clone())
    }
}

/// The archive file a job records into, or `None` when the profile does not use the archive.
pub fn archive_path(job: &DownloadJob) -> Option<String> {
    let o = &job.options;
    // A trial records nothing and must not answer "already downloaded" either.
    // A part job neither: its parts are not the whole video.
    if !o.use_archive || o.dry_run || o.sections.is_some() {
        return None;
    }
    Some(match &o.archive_file {
        Some(file) => file.clone(),
        None => join_output_path(&job.output_dir, DEFAULT_ARCHIVE_FILE_NAME),
    })
}

/// Login and network values: `--flag=value` as one token, so a value starting with `-` can never
/// be read as a flag. Also sent with the metadata requests made before a download.
pub fn network_args(o: &crate::download::state::DownloadOptions) -> Vec<String> {
    let mut args = Vec::new();
    if !o.video_password.is_empty() {
        args.push(format!("--video-password={}", o.video_password));
    }
    // A user name alone would make yt-dlp ask for the password on the (hidden) console.
    if !o.username.is_empty() && !o.password.is_empty() {
        args.push(format!("--username={}", o.username));
    }
    if !o.password.is_empty() {
        args.push(format!("--password={}", o.password));
    }
    // Browser cookies win: the profile's cookie file is then not sent (no ambiguity).
    if let Some(browser) = o.browser_cookies {
        args.push(format!("--cookies-from-browser={}", browser.as_arg()));
    } else if let Some(cookies) = &o.cookie_file {
        args.push(format!("--cookies={cookies}"));
    }
    if !o.proxy.is_empty() {
        args.push(format!("--proxy={}", o.proxy));
    }
    // Like the proxy: a site that blocks one IP family or a user agent blocks the info request too.
    match o.ip_version {
        IpVersion::Any => {}
        IpVersion::V4 => args.push("--force-ipv4".to_string()),
        IpVersion::V6 => args.push("--force-ipv6".to_string()),
    }
    if !o.user_agent.is_empty() {
        args.push(format!("--user-agent={}", o.user_agent));
    }
    // Ayarlar 3b-2: a site that needs these needs them for the information too.
    if o.no_check_certificates {
        args.push("--no-check-certificates".to_string());
    }
    args.extend(header_args(&o.headers));
    if !o.extractor_args.is_empty() {
        args.push(format!("--extractor-args={}", o.extractor_args));
    }
    args
}

/// `Name: Value` lines (settings/danger.rs `normalize_headers`) as `--add-headers=Name:Value`.
fn header_args(headers: &str) -> Vec<String> {
    headers
        .lines()
        .filter_map(|line| line.split_once(':'))
        .map(|(name, value)| format!("--add-headers={}:{}", name.trim(), value.trim_start()))
        .collect()
}

/// A copy of `args` safe for `main.log` and the clipboard: the video password, user name, password,
/// a proxy's `user:password@` and a link's login and token values become `***`.
pub fn redact_args(args: &[String]) -> Vec<String> {
    args.iter()
        .map(|a| {
            for flag in ["--video-password=", "--username=", "--password="] {
                if a.starts_with(flag) {
                    return format!("{flag}***");
                }
            }
            // The header's name stays readable, its value (a token, a cookie) does not.
            if let Some((name, _)) = a.strip_prefix("--add-headers=").and_then(|h| h.split_once(':')) {
                return format!("--add-headers={name}:***");
            }
            if let Some(proxy) = a.strip_prefix("--proxy=") {
                if let (Some(scheme_end), Some(at)) = (proxy.find("://"), proxy.rfind('@')) {
                    if at > scheme_end {
                        return format!("--proxy={}://***{}", &proxy[..scheme_end], &proxy[at..]);
                    }
                }
            }
            redact_link(a)
        })
        .collect()
}

/// Query parameter names whose value is a credential (matched without case, as part of the name).
const SECRET_QUERY_NAMES: &[&str] = &["token", "key", "sig", "auth", "pass", "secret", "session"];

/// A link's `user:password@` and the values of its credential-like query parameters become `***`;
/// anything that is not an http(s) link, or holds neither, comes back unchanged.
fn redact_link(a: &str) -> String {
    let Some(scheme_end) = a.find("://").filter(|_| a.starts_with("http://") || a.starts_with("https://")) else {
        return a.to_string();
    };
    let rest_start = scheme_end + 3;
    let authority_end = a[rest_start..].find(['/', '?', '#']).map_or(a.len(), |i| rest_start + i);
    let mut out = String::with_capacity(a.len());
    out.push_str(&a[..rest_start]);
    match a[rest_start..authority_end].rfind('@') {
        Some(at) => {
            out.push_str("***");
            out.push_str(&a[rest_start + at..authority_end]);
        }
        None => out.push_str(&a[rest_start..authority_end]),
    }
    let tail = &a[authority_end..];
    let (before_fragment, fragment) = tail.split_at(tail.find('#').unwrap_or(tail.len()));
    match before_fragment.split_once('?') {
        Some((path, query)) => {
            out.push_str(path);
            out.push('?');
            let parts: Vec<String> = query
                .split('&')
                .map(|pair| match pair.split_once('=') {
                    Some((name, _)) if SECRET_QUERY_NAMES.iter().any(|s| name.to_ascii_lowercase().contains(s)) => format!("{name}=***"),
                    _ => pair.to_string(),
                })
                .collect();
            out.push_str(&parts.join("&"));
        }
        None => out.push_str(before_fragment),
    }
    out.push_str(fragment);
    out
}

fn category_arg(list: &[SponsorCategory]) -> String {
    let mut sorted = list.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    sorted.iter().map(SponsorCategory::as_arg).collect::<Vec<_>>().join(",")
}

/// yt-dlp embeds subtitles only in mp4/webm/mkv videos: an audio-only download would fetch them
/// and keep none (settingsModel.ts `inactiveNote` dims the row the same way).
fn embeds_subs(o: &crate::download::state::DownloadOptions) -> bool {
    o.embed_subs && !audio_only(o) && !o.format_override.as_ref().is_some_and(|c| c.audio_only)
}

/// Audio only as the arguments see it: a chosen format replaces it (the user picked the streams).
fn audio_only(o: &crate::download::state::DownloadOptions) -> bool {
    o.audio_only && o.format_override.is_none()
}

/// Recode/remux run with a chosen format only when the window's convert switch is on.
fn converts(o: &crate::download::state::DownloadOptions) -> bool {
    !audio_only(o) && o.format_override.as_ref().map_or(true, |c| c.convert)
}

/// A chapter title as an anchored Python regex: a backslash before every ASCII character that is
/// not a letter, digit or `_` (yt-dlp matches `--download-sections` chapters with `re.search`).
pub fn chapter_pattern(title: &str) -> String {
    let mut out = String::with_capacity(title.len() + 8);
    out.push('^');
    for c in title.chars() {
        if c.is_ascii() && !c.is_ascii_alphanumeric() && c != '_' {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('$');
    out
}

/// One `--download-sections=` token per part (a titled chapter by its title, anything else as a
/// `*start-end` range), then `--force-keyframes-at-cuts` for an exact cut of a video.
pub fn section_args(s: &crate::download::state::SectionsChoice, audio_only: bool) -> Vec<String> {
    let mut args: Vec<String> = s
        .items
        .iter()
        .map(|item| match &item.title {
            Some(title) => format!("--download-sections={}", chapter_pattern(title)),
            None => {
                let end = item.end.map_or_else(|| "inf".to_string(), |e| e.to_string());
                format!("--download-sections=*{}-{end}", item.start)
            }
        })
        .collect();
    if s.exact && !audio_only {
        args.push("--force-keyframes-at-cuts".to_string());
    }
    args
}

/// Advanced-level flags (Ayarlar 2. aşama), each only when it changes something, so a default
/// profile's argv stays exactly what it was.
fn push_advanced_args(job: &DownloadJob, args: &mut Vec<String>) {
    let o = &job.options;
    let mut push = |items: &[&str]| args.extend(items.iter().map(|s| s.to_string()));
    if converts(o) {
        if o.recode_video != RecodeTarget::None {
            push(&["--recode-video", o.recode_video.as_arg()]);
        } else if o.remux_video != RemuxTarget::None {
            push(&["--remux-video", o.remux_video.as_arg()]);
        }
    }
    if o.restrict_filenames {
        push(&["--restrict-filenames"]);
    }
    // `--force-overwrites` implies `--no-continue` in yt-dlp, whatever the order.
    if o.overwrite {
        push(&["--force-overwrites"]);
    }
    if o.auto_subs && (o.write_subs || embeds_subs(o)) {
        push(&["--write-auto-subs"]);
    }
    if o.convert_subs != SubConvert::None && o.write_subs {
        push(&["--convert-subs", o.convert_subs.as_arg()]);
    }
    // `--embed-metadata` embeds chapters unless told not to; without it they need their own flag.
    if o.embed_metadata && !o.embed_chapters {
        push(&["--no-embed-chapters"]);
    } else if !o.embed_metadata && o.embed_chapters {
        push(&["--embed-chapters"]);
    }
    // Chosen parts already split the video: splitting by chapter too would multiply the files.
    if o.split_chapters && o.sections.is_none() {
        push(&["--split-chapters"]);
    }
    if o.write_thumbnail {
        push(&["--write-thumbnail"]);
    }
    if o.write_description {
        push(&["--write-description"]);
    }
    if !o.rate_limit.is_empty() {
        push(&[&format!("--limit-rate={}", o.rate_limit)]);
    }
    if o.retries != Retries::R10 {
        push(&["--retries", o.retries.as_arg()]);
    }
    if o.concurrent_fragments != Fragments::F1 {
        push(&["--concurrent-fragments", o.concurrent_fragments.as_arg()]);
    }
    if o.sponsor_block {
        if !o.sponsor_block_remove.is_empty() {
            push(&["--sponsorblock-remove", &category_arg(&o.sponsor_block_remove)]);
        }
        if !o.sponsor_block_mark.is_empty() {
            push(&["--sponsorblock-mark", &category_arg(&o.sponsor_block_mark)]);
        }
        if !o.sponsor_block_api.is_empty() {
            push(&[&format!("--sponsorblock-api={}", o.sponsor_block_api)]);
        }
    }
    push_expert_args(o, &mut push);
    if let Some(archive) = archive_path(job) {
        push(&[&format!("--download-archive={archive}")]);
    }
    args.extend(network_args(o));
}

/// Expert-level flags (Ayarlar 3a), each only when it changes something. Free text is one
/// `--flag=value` token; its value was validated when it was saved.
fn push_expert_args(o: &crate::download::state::DownloadOptions, push: &mut impl FnMut(&[&str])) {
    if !o.format_sort.is_empty() {
        push(&[&format!("--format-sort={}", o.format_sort)]);
    }
    if o.mtime {
        push(&["--mtime"]);
    }
    if o.sleep_subtitles != SleepSubtitles::S0 && (o.write_subs || embeds_subs(o)) {
        push(&["--sleep-subtitles", o.sleep_subtitles.as_arg()]);
    }
    if o.write_info_json {
        push(&["--write-info-json"]);
    }
    if o.fixup != Fixup::DetectOrWarn {
        push(&["--fixup", o.fixup.as_arg()]);
    }
    if o.no_part {
        push(&["--no-part"]);
    }
    if o.keep_fragments {
        push(&["--keep-fragments"]);
    }
    if o.abort_on_unavailable_fragment {
        push(&["--abort-on-unavailable-fragments"]);
    }
    if o.sleep_requests != SleepRequests::S0 {
        push(&["--sleep-requests", o.sleep_requests.as_arg()]);
    }
    if o.verbose {
        push(&["--verbose"]);
    }
    // A trial makes no file, so the profile's commands do not run either.
    if !o.dry_run {
        if !o.exec_before.is_empty() {
            push(&[&format!("--exec=before_dl:{}", o.exec_before)]);
        }
        if !o.exec_after.is_empty() {
            push(&[&format!("--exec=after_move:{}", o.exec_after)]);
        }
    }
    if !o.postprocessor_args.is_empty() {
        push(&[&format!("--postprocessor-args={}", o.postprocessor_args)]);
    }
    if o.dry_run {
        push(&["--simulate"]);
    }
}

/// A Windows device name (NUL, CON, COM1…, also with an extension): Windows cannot make a folder
/// named so (yt-dlp fails "Cannot write"). The empty match at the start puts "_" before it.
pub(crate) const RESERVED_NAME: &str = r"(?i)^(?=(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:[.\s]|$))";

/// Order: `--ignore-config --no-plugin-dirs --encoding utf-8 --continue --newline --progress-template <T>`, then
/// `--embed-metadata` (profile option, on by default), `--format <format> --output <template>`,
/// then from the profile: audio only `-x --audio-format <fmt> --audio-quality 0`, `--write-subs`,
/// `--embed-subs`, `--sub-langs <langs>` (when either subtitle option is on), `--embed-thumbnail`.
///
/// The URL-appending step is NOT reimplemented here —
/// it calls straight through to the already-ported, already-tested
/// `crate::security::url_policy::with_yt_dlp_url_arg`, which both validates `job.url` (rejecting
/// anything flag-shaped or non-http(s)) and appends the `--` separator + safe URL as two
/// independent-defense-in-depth layers against CLI argument injection. A validation failure there
/// propagates out as `Err`.
pub fn build_args(job: &DownloadJob, safe_title: &str) -> Result<BuildArgsResult, String> {
    // A chosen format is checked again where the argv is built, whatever path froze it.
    if let Some(chosen) = &job.options.format_override {
        let container_ok = (1..=5).contains(&chosen.container.len())
            && chosen.container.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit());
        if !crate::download::metadata_service::valid_format_override(&chosen.format_id) || !container_ok {
            return Err("The chosen format is not valid.".to_string());
        }
    }
    let format = build_format_string(job);

    // The job's template, else `<safe title>.%(ext)s`; an explicitly-empty stored template is treated the
    // same as "not set".
    let output_template = match &job.output_template {
        Some(t) if !t.is_empty() => t.clone(),
        _ => format!("{safe_title}.%(ext)s"),
    };

    let o = &job.options;
    let mut args: Vec<String> = vec![
        "--ignore-config".to_string(),
        // No plugin folder either: a plugin lying next to yt-dlp or in the user's folders would
        // run inside every download.
        "--no-plugin-dirs".to_string(),
        // Without it yt-dlp writes file names in the ANSI code page (cp1254 on
        // Turkish Windows) — "Doğru" arrives as "Do\xf0ru" and "｜" is dropped — so the paths read
        // back from its output (open / delete / cancel cleanup) would not match the files on disk.
        "--encoding".to_string(),
        "utf-8".to_string(),
        "--continue".to_string(),
        "--newline".to_string(),
        "--progress-template".to_string(),
        PROGRESS_TEMPLATE.to_string(),
    ];
    if o.embed_metadata {
        args.push("--embed-metadata".to_string());
    }
    args.extend(["--format".to_string(), format, "--output".to_string(), output_template.clone()]);
    if let Some(sections) = &o.sections {
        let audio_stream = audio_only(o) || o.format_override.as_ref().is_some_and(|c| c.audio_only);
        args.extend(section_args(sections, audio_stream));
    }
    // A folder in the template comes from a remote value (a channel, list or album name…). yt-dlp's file-name
    // cleaning keeps ".." (and Windows drops trailing dots and spaces), so a value made only of
    // dots and spaces would name the parent folder. Leading dots and spaces are replaced before
    // the name is built, so a length limit cannot cut "..x" down to "..".
    // A number, yes/no or quality value cannot be dots, and yt-dlp warns on each one it is given.
    let folders: Vec<String> = crate::download::output_template::folder_fields(&output_template)
        .into_iter()
        .filter(|name| !crate::download::file_name_fields::never_text(name))
        .collect();
    if !folders.is_empty() {
        args.extend(["--replace-in-metadata".to_string(), folders.join(","), r"^[.\s]+".to_string(), "_".to_string()]);
        args.extend(["--replace-in-metadata".to_string(), folders.join(","), RESERVED_NAME.to_string(), "_".to_string()]);
    }

    // Audio only: extract with the profile's audio format and quality.
    if audio_only(o) {
        args.extend(["-x", "--audio-format", o.audio_format.as_arg(), "--audio-quality", o.audio_quality.as_arg()].map(String::from));
    }
    if o.write_subs {
        args.push("--write-subs".to_string());
    }
    if embeds_subs(o) {
        args.push("--embed-subs".to_string());
    }
    // `sub_langs` was validated when it was saved (settings::model::valid_sub_langs): never flag-shaped.
    if o.write_subs || embeds_subs(o) {
        args.extend(["--sub-langs".to_string(), o.sub_langs.clone()]);
    }
    // yt-dlp embeds thumbnails only in mp3/m4a/opus/flac/ogg and mp4/mkv; in wav it fails the
    // finished download, so a wav profile simply skips it.
    // A webm recode cannot hold a cover either.
    let wav = audio_only(o) && o.audio_format == AudioFormat::Wav;
    let webm = (converts(o) && o.recode_video == RecodeTarget::Webm)
        || o.format_override.as_ref().is_some_and(|c| c.container == "webm" && !(c.convert && (o.recode_video != RecodeTarget::None || o.remux_video != RemuxTarget::None)));
    if o.embed_thumbnail && !wav && !webm {
        args.push("--embed-thumbnail".to_string());
    }
    // A merged VP9/AV1 video would otherwise land in webm, which takes no thumbnail; mp4 also
    // matches what the card says. A remux/recode runs after the merge and sets the final container.
    // A chosen format keeps the container the user saw in the window.
    // "TV'de oynasın" always wants MP4.
    if !audio_only(o) && o.format_override.is_none() && (o.embed_thumbnail || o.embed_subs || tv_applies(job)) {
        args.extend(["--merge-output-format".to_string(), "mp4".to_string()]);
    }
    // A choice (and a part) is one video's: a link that is also a playlist downloads only that video.
    if o.format_override.is_some() || o.sections.is_some() {
        args.push("--no-playlist".to_string());
    }
    // Stored values are read back without today's rules (settings/store.rs): check them here, so
    // one a newer rule refuses stops the download instead of running.
    for (field, value) in [
        (DangerField::ExecBefore, &o.exec_before),
        (DangerField::ExecAfter, &o.exec_after),
        (DangerField::PostprocessorArgs, &o.postprocessor_args),
    ] {
        validate_danger(field, &serde_json::Value::String(value.clone())).map_err(|reason| {
            format!("A dangerous setting of this profile is no longer valid ({}): {reason} Change it in Settings.", field.key())
        })?;
    }
    push_advanced_args(job, &mut args);
    // Raw arguments last, so they are what the user sees right before the URL. Split again: a
    // value saved under an older blocked list must not slip through.
    let raw = crate::settings::danger::split_raw_args(&o.raw_args).map_err(|reason| {
        format!("The raw arguments of this profile are no longer allowed: {reason} Change them in Settings.")
    })?;
    args.extend(raw);

    // Reuse, do not reimplement, the `--`-separator + URL-validation logic.
    let args = with_yt_dlp_url_arg(&args, &job.url)?;

    Ok(BuildArgsResult {
        args,
        output_template,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::download::state::{DownloadJob, DownloadOptions};
    use crate::settings::model::{AudioFormat, ProfileSettings};

    fn job(format: &str, quality: &str) -> DownloadJob {
        DownloadJob {
            id: "job-1".to_string(),
            url: "https://youtube.com/watch?v=abc".to_string(),
            quality: quality.to_string(),
            format: format.to_string(),
            output_dir: "/tmp/arcfall".to_string(),
            title: "Some Title".to_string(),
            output_template: None,
            options: DownloadOptions { audio_only: format == "mp3", ..DownloadOptions::default() },
        }
    }

    fn job_with(options: DownloadOptions, quality: &str) -> DownloadJob {
        DownloadJob { options, ..job("mp4", quality) }
    }

    fn flag_index(args: &[String], flag: &str) -> Option<usize> {
        args.iter().position(|a| a == flag)
    }

    // ---- profile options --------------------------------------------------------------------

    #[test]
    fn default_options_produce_todays_exact_args() {
        let r = build_args(&job_with(DownloadOptions::default(), "1080p"), "T").unwrap();
        assert_eq!(
            r.args,
            vec![
                "--ignore-config", "--no-plugin-dirs", "--encoding", "utf-8", "--continue", "--newline", "--progress-template", PROGRESS_TEMPLATE,
                "--embed-metadata", "--format", "bestvideo[height<=1080]+bestaudio/best", "--output", "T.%(ext)s",
                "--", "https://youtube.com/watch?v=abc",
            ]
        );
    }

    #[test]
    fn audio_only_uses_the_chosen_audio_format() {
        let opts = DownloadOptions { audio_only: true, audio_format: AudioFormat::Flac, ..DownloadOptions::default() };
        let r = build_args(&job_with(opts, "1080p"), "T").unwrap();
        let i = flag_index(&r.args, "-x").unwrap();
        assert_eq!(&r.args[i..i + 5], ["-x", "--audio-format", "flac", "--audio-quality", "0"]);
        assert_eq!(r.args[flag_index(&r.args, "--format").unwrap() + 1], "bestaudio/best");
    }

    #[test]
    fn wav_gets_no_embedded_thumbnail() {
        // yt-dlp cannot embed a thumbnail in wav and fails the download after it finished.
        let opts = DownloadOptions { audio_only: true, audio_format: AudioFormat::Wav, embed_thumbnail: true, ..DownloadOptions::default() };
        let r = build_args(&job_with(opts, "1080p"), "T").unwrap();
        assert_eq!(flag_index(&r.args, "--embed-thumbnail"), None);
        let opts = DownloadOptions { audio_only: true, audio_format: AudioFormat::Mp3, embed_thumbnail: true, ..DownloadOptions::default() };
        assert!(flag_index(&build_args(&job_with(opts, "1080p"), "T").unwrap().args, "--embed-thumbnail").is_some());
    }

    #[test]
    fn video_with_embedded_extras_is_merged_into_mp4() {
        // A VP9/AV1 merge would otherwise be webm, where a thumbnail cannot be embedded.
        for opts in [
            DownloadOptions { embed_thumbnail: true, ..DownloadOptions::default() },
            DownloadOptions { embed_subs: true, ..DownloadOptions::default() },
        ] {
            let r = build_args(&job_with(opts, "1080p"), "T").unwrap();
            let i = flag_index(&r.args, "--merge-output-format").expect("merge format");
            assert_eq!(r.args[i + 1], "mp4");
        }
        let plain = build_args(&job_with(DownloadOptions::default(), "1080p"), "T").unwrap();
        assert_eq!(flag_index(&plain.args, "--merge-output-format"), None);
        let audio = DownloadOptions { audio_only: true, embed_thumbnail: true, ..DownloadOptions::default() };
        assert_eq!(flag_index(&build_args(&job_with(audio, "1080p"), "T").unwrap().args, "--merge-output-format"), None);
    }

    #[test]
    fn embed_metadata_off_drops_the_flag() {
        let opts = DownloadOptions { embed_metadata: false, ..DownloadOptions::default() };
        let r = build_args(&job_with(opts, "720p"), "T").unwrap();
        assert_eq!(flag_index(&r.args, "--embed-metadata"), None);
    }

    #[test]
    fn subtitle_and_thumbnail_flags_follow_the_settings() {
        let tail = |opts: DownloadOptions| {
            let r = build_args(&job_with(opts, "720p"), "T").unwrap();
            let start = flag_index(&r.args, "--output").unwrap() + 2;
            r.args[start..].to_vec()
        };
        let base = DownloadOptions::default();
        assert_eq!(
            tail(DownloadOptions { write_subs: true, ..base.clone() }),
            ["--write-subs", "--sub-langs", "tr,en", "--", "https://youtube.com/watch?v=abc"]
        );
        assert_eq!(
            tail(DownloadOptions { embed_subs: true, sub_langs: "en".into(), ..base.clone() }),
            ["--embed-subs", "--sub-langs", "en", "--merge-output-format", "mp4", "--", "https://youtube.com/watch?v=abc"]
        );
        assert_eq!(
            tail(DownloadOptions { write_subs: true, embed_subs: true, embed_thumbnail: true, ..base.clone() }),
            ["--write-subs", "--embed-subs", "--sub-langs", "tr,en", "--embed-thumbnail", "--merge-output-format", "mp4", "--", "https://youtube.com/watch?v=abc"]
        );
        assert_eq!(tail(base), ["--", "https://youtube.com/watch?v=abc"]);
    }

    #[test]
    fn options_and_job_format_come_from_the_profile() {
        let mut p = ProfileSettings { quality: "720p".into(), ..Default::default() };
        assert_eq!(job_format_and_quality(&p), ("mp4".to_string(), "720p".to_string()));
        p.audio_only = true;
        p.audio_format = AudioFormat::Opus;
        p.embed_thumbnail = true;
        assert_eq!(job_format_and_quality(&p), ("opus".to_string(), "bestaudio/best".to_string()));
        let o = DownloadOptions::from_profile(&p);
        assert!(o.audio_only && o.embed_thumbnail && o.embed_metadata);
        assert_eq!(o.audio_format, AudioFormat::Opus);
    }

    // ---- advanced options (Ayarlar 2. aşama) --------------------------------------------------

    use crate::settings::model::{AudioQuality, Fragments, RecodeTarget, RemuxTarget, Retries, SponsorCategory, SubConvert};

    fn with_profile(edit: impl FnOnce(&mut ProfileSettings), quality: &str) -> DownloadJob {
        let mut p = ProfileSettings::default();
        edit(&mut p);
        job_with(DownloadOptions::from_profile(&p), quality)
    }

    fn args_for(edit: impl FnOnce(&mut ProfileSettings)) -> Vec<String> {
        build_args(&with_profile(edit, "1080p"), "T").unwrap().args
    }

    fn has(args: &[String], flag: &str) -> bool {
        args.iter().any(|a| a == flag)
    }

    fn after(args: &[String], flag: &str) -> String {
        args[flag_index(args, flag).unwrap_or_else(|| panic!("{flag} missing in {args:?}")) + 1].clone()
    }

    // ---- "TV'de oynasın" ------------------------------------------------------------------------

    const TV_V: &str = "[vcodec~='^(avc|h264)']";
    const TV_A: &str = "[acodec~='^(mp4a|aac)']";

    fn tv_job(edit: impl FnOnce(&mut ProfileSettings), quality: &str) -> DownloadJob {
        with_profile(
            |p| {
                p.tv_playable = true;
                edit(p)
            },
            quality,
        )
    }

    #[test]
    fn tv_format_table() {
        let tv = |q: &str| build_format_string(&tv_job(|_| {}, q));
        assert_eq!(
            tv("1080p"),
            format!("bestvideo[height<=1080]{TV_V}+bestaudio{TV_A}/best[height<=1080]{TV_V}{TV_A}/bestvideo[height<=1080]+bestaudio/best")
        );
        assert_eq!(
            tv("bestvideo+bestaudio/best"),
            format!("bestvideo{TV_V}+bestaudio{TV_A}/best{TV_V}{TV_A}/bestvideo+bestaudio/best")
        );
        assert_eq!(tv("best"), format!("bestvideo{TV_V}+bestaudio{TV_A}/best{TV_V}{TV_A}/best/bestvideo+bestaudio"));
        assert_eq!(
            build_format_string(&tv_job(|p| p.audio_language = "tr".into(), "720p")),
            format!(
                "bestvideo[height<=720]{TV_V}+bestaudio{TV_A}[language^=tr]/bestvideo[height<=720]{TV_V}+bestaudio{TV_A}/best[height<=720]{TV_V}{TV_A}/bestvideo[height<=720]+bestaudio[language^=tr]/bestvideo[height<=720]+bestaudio/best"
            )
        );
        for q in ["bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]", "bestvideo", "worstvideo"] {
            assert_eq!(tv(q), build_format_string(&with_profile(|_| {}, q)), "{q}");
        }
    }

    #[test]
    fn tv_needs_a_video_profile() {
        assert_eq!(build_format_string(&tv_job(|p| p.audio_only = true, "1080p")), "bestaudio/best");
        let plain = "bestvideo[height<=1080]+bestaudio/best";
        assert_eq!(build_format_string(&tv_job(|p| p.recode_video = RecodeTarget::Mp4, "1080p")), plain);
        assert_eq!(build_format_string(&tv_job(|p| p.remux_video = RemuxTarget::Mkv, "1080p")), plain);
        assert_eq!(build_format_string(&tv_job(|p| p.remux_video = RemuxTarget::Mov, "1080p")), plain);
        assert!(build_format_string(&tv_job(|p| p.remux_video = RemuxTarget::Mp4, "1080p")).starts_with("bestvideo[height<=1080][vcodec"));
    }

    #[test]
    fn format_choice_wins_over_tv() {
        let mut j = tv_job(|_| {}, "1080p");
        j.options.format_override = Some(crate::download::state::FormatOverride { format_id: "137+140".into(), convert: false, container: "mp4".into(), audio_only: false });
        assert!(!tv_applies(&j));
        assert_eq!(build_format_string(&j), "137+140");
        assert!(!has(&build_args(&j, "T").unwrap().args, "--merge-output-format"));
    }

    #[test]
    fn tv_merges_into_mp4_once() {
        let args = build_args(&tv_job(|p| { p.embed_thumbnail = false; p.embed_subs = false; }, "1080p"), "T").unwrap().args;
        assert_eq!(after(&args, "--merge-output-format"), "mp4");
        let args = build_args(&tv_job(|p| p.embed_thumbnail = true, "1080p"), "T").unwrap().args;
        assert_eq!(args.iter().filter(|a| *a == "--merge-output-format").count(), 1, "{args:?}");
    }

    #[test]
    fn tv_keeps_user_format_sort() {
        let args = build_args(&tv_job(|p| p.format_sort = "vcodec:av01".into(), "1080p"), "T").unwrap().args;
        assert!(has(&args, "--format-sort=vcodec:av01"), "{args:?}");
        assert!(after(&args, "--format").starts_with(&format!("bestvideo[height<=1080]{TV_V}")), "{args:?}");
    }

    #[test]
    fn default_profile_argv_is_unchanged() {
        // A new profile option must not change what a default profile sends to yt-dlp.
        let r = build_args(&job_with(DownloadOptions::from_profile(&ProfileSettings::default()), "1080p"), "T").unwrap();
        assert_eq!(
            r.args,
            [
                "--ignore-config",
                "--no-plugin-dirs",
                "--encoding",
                "utf-8",
                "--continue",
                "--newline",
                "--progress-template",
                "%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.speed)s|%(progress.total_bytes_estimate)s|%(progress.eta)s|%(progress.elapsed)s",
                "--embed-metadata",
                "--format",
                "bestvideo[height<=1080]+bestaudio/best",
                "--output",
                "T.%(ext)s",
                "--",
                "https://youtube.com/watch?v=abc",
            ]
        );
    }

    #[test]
    fn audio_quality_replaces_fixed_zero() {
        let args = args_for(|p| {
            p.audio_only = true;
            p.audio_quality = AudioQuality::K192;
        });
        let i = flag_index(&args, "-x").unwrap();
        assert_eq!(&args[i..i + 5], ["-x", "--audio-format", "mp3", "--audio-quality", "192K"]);
    }

    #[test]
    fn audio_language_injection_table() {
        let fmt = |quality: &str, audio_only: bool| {
            build_format_string(&with_profile(
                |p| {
                    p.audio_language = "tr".into();
                    p.audio_only = audio_only;
                },
                quality,
            ))
        };
        assert_eq!(fmt("1080p", false), "bestvideo[height<=1080]+bestaudio[language^=tr]/bestvideo[height<=1080]+bestaudio/best");
        assert_eq!(fmt("bestvideo+bestaudio/best", false), "bestvideo+bestaudio[language^=tr]/bestvideo+bestaudio/best");
        assert_eq!(fmt("1080p", true), "bestaudio[language^=tr]/bestaudio/best");
        assert_eq!(fmt("best", false), "best/bestvideo+bestaudio");
        assert_eq!(fmt("bestvideo", false), "bestvideo");
        let mp4 = "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]";
        assert_eq!(fmt(mp4, false), mp4);
        // No language: unchanged.
        assert_eq!(build_format_string(&with_profile(|_| {}, "720p")), "bestvideo[height<=720]+bestaudio/best");
    }

    #[test]
    fn recode_wins_over_remux() {
        let args = args_for(|p| {
            p.remux_video = RemuxTarget::Mkv;
            p.recode_video = RecodeTarget::Mp4;
        });
        assert_eq!(after(&args, "--recode-video"), "mp4");
        assert!(!has(&args, "--remux-video"));
        assert_eq!(after(&args_for(|p| p.remux_video = RemuxTarget::Mov), "--remux-video"), "mov");
    }

    #[test]
    fn video_rows_ignored_when_audio_only() {
        let args = args_for(|p| {
            p.audio_only = true;
            p.remux_video = RemuxTarget::Mkv;
            p.recode_video = RecodeTarget::Webm;
        });
        assert!(!has(&args, "--remux-video") && !has(&args, "--recode-video"));
    }

    #[test]
    fn audio_only_never_embeds_subtitles() {
        // yt-dlp embeds subtitles only in mp4/webm/mkv videos: an audio file would get none.
        let embed_only = args_for(|p| {
            p.audio_only = true;
            p.embed_subs = true;
            p.auto_subs = true;
        });
        assert!(!has(&embed_only, "--embed-subs") && !has(&embed_only, "--sub-langs") && !has(&embed_only, "--write-auto-subs"));
        let with_files = args_for(|p| {
            p.audio_only = true;
            p.embed_subs = true;
            p.write_subs = true;
            p.auto_subs = true;
        });
        assert!(!has(&with_files, "--embed-subs"));
        assert!(has(&with_files, "--write-subs") && has(&with_files, "--sub-langs") && has(&with_files, "--write-auto-subs"));
    }

    #[test]
    fn webm_recode_skips_embed_thumbnail() {
        let args = args_for(|p| {
            p.embed_thumbnail = true;
            p.recode_video = RecodeTarget::Webm;
        });
        assert!(!has(&args, "--embed-thumbnail"));
        // The merge-into-mp4 rule stays: the recode runs after the merge.
        assert_eq!(after(&args, "--merge-output-format"), "mp4");
        assert!(has(&args_for(|p| {
            p.embed_thumbnail = true;
            p.recode_video = RecodeTarget::Mkv;
        }), "--embed-thumbnail"));
    }

    #[test]
    fn chapter_flags_table() {
        let flags = |meta: bool, chapters: bool| {
            let args = args_for(|p| {
                p.embed_metadata = meta;
                p.embed_chapters = chapters;
            });
            (has(&args, "--embed-chapters"), has(&args, "--no-embed-chapters"))
        };
        assert_eq!(flags(true, true), (false, false));
        assert_eq!(flags(true, false), (false, true));
        assert_eq!(flags(false, true), (true, false));
        assert_eq!(flags(false, false), (false, false));
    }

    #[test]
    fn simple_switches_add_their_flags() {
        let args = args_for(|p| {
            p.restrict_filenames = true;
            p.overwrite = true;
            p.split_chapters = true;
            p.write_thumbnail = true;
            p.write_description = true;
        });
        for flag in ["--restrict-filenames", "--force-overwrites", "--split-chapters", "--write-thumbnail", "--write-description"] {
            assert!(has(&args, flag), "{flag}");
        }
    }

    #[test]
    fn subtitle_extras_need_subtitles() {
        let alone = args_for(|p| {
            p.auto_subs = true;
            p.convert_subs = SubConvert::Srt;
        });
        assert!(!has(&alone, "--write-auto-subs") && !has(&alone, "--convert-subs"));
        let with = args_for(|p| {
            p.write_subs = true;
            p.auto_subs = true;
            p.convert_subs = SubConvert::Srt;
        });
        assert!(has(&with, "--write-auto-subs"));
        assert_eq!(after(&with, "--convert-subs"), "srt");
        let embed_only = args_for(|p| {
            p.embed_subs = true;
            p.auto_subs = true;
            p.convert_subs = SubConvert::Srt;
        });
        assert!(has(&embed_only, "--write-auto-subs") && !has(&embed_only, "--convert-subs"));
    }

    #[test]
    fn free_text_values_are_single_tokens() {
        let args = args_for(|p| {
            p.video_password = "-x".into();
            p.proxy = "http://127.0.0.1:8080".into();
            p.rate_limit = "2M".into();
            p.cookie_file = Some("C:\\Users\\me\\Desktop\\-cookies.txt".into());
        });
        for (token, raw) in [
            ("--video-password=-x", "-x"),
            ("--proxy=http://127.0.0.1:8080", "http://127.0.0.1:8080"),
            ("--limit-rate=2M", "2M"),
            ("--cookies=C:\\Users\\me\\Desktop\\-cookies.txt", "C:\\Users\\me\\Desktop\\-cookies.txt"),
        ] {
            assert_eq!(args.iter().filter(|a| *a == token).count(), 1, "{token}");
            assert!(!has(&args, raw), "{raw} must not be its own argument");
        }
        let sep = flag_index(&args, "--").unwrap();
        assert!(flag_index(&args, "--video-password=-x").unwrap() < sep);
    }

    #[test]
    fn retries_and_fragments_only_when_not_default() {
        let args = args_for(|p| {
            p.retries = Retries::Infinite;
            p.concurrent_fragments = Fragments::F4;
        });
        assert_eq!(after(&args, "--retries"), "infinite");
        assert_eq!(after(&args, "--concurrent-fragments"), "4");
        let plain = args_for(|_| {});
        assert!(!has(&plain, "--retries") && !has(&plain, "--concurrent-fragments"));
    }

    #[test]
    fn sponsorblock_off_emits_nothing() {
        let args = args_for(|p| p.sponsor_block_mark = vec![SponsorCategory::Intro]);
        assert!(!args.iter().any(|a| a.starts_with("--sponsorblock")));
    }

    #[test]
    fn sponsorblock_lists_in_enum_order() {
        let args = args_for(|p| {
            p.sponsor_block = true;
            p.sponsor_block_remove = vec![SponsorCategory::Outro, SponsorCategory::Sponsor];
            p.sponsor_block_mark = vec![SponsorCategory::MusicOfftopic, SponsorCategory::Intro];
        });
        assert_eq!(after(&args, "--sponsorblock-remove"), "sponsor,outro");
        assert_eq!(after(&args, "--sponsorblock-mark"), "intro,music_offtopic");
        let empty = args_for(|p| {
            p.sponsor_block = true;
            p.sponsor_block_remove = vec![];
        });
        assert!(!args.is_empty() && !empty.iter().any(|a| a.starts_with("--sponsorblock")));
    }

    #[test]
    fn archive_default_path_is_in_output_folder() {
        let j = with_profile(|p| p.use_archive = true, "1080p");
        let expected = crate::download::output_template::join_output_path(&j.output_dir, "arcfall-arsiv.txt");
        assert_eq!(archive_path(&j), Some(expected.clone()));
        assert!(has(&build_args(&j, "T").unwrap().args, &format!("--download-archive={expected}")));
        let chosen = with_profile(
            |p| {
                p.use_archive = true;
                p.archive_file = Some("D:\\a.txt".into());
            },
            "1080p",
        );
        assert_eq!(archive_path(&chosen).as_deref(), Some("D:\\a.txt"));
        assert_eq!(archive_path(&with_profile(|p| p.archive_file = Some("D:\\a.txt".into()), "1080p")), None);
    }

    #[test]
    fn redact_args_masks_password_and_proxy_credentials() {
        let args: Vec<String> = [
            "--video-password=-gizli şifre",
            "--username=ali",
            "--password=hesap",
            "--proxy=socks5h://user:pw@host:1080",
            "--proxy=http://127.0.0.1:8080",
            "--cookies=C:\\c.txt",
            "--",
            "https://e.com/v",
        ]
        .map(String::from)
        .to_vec();
        assert_eq!(
            redact_args(&args),
            ["--video-password=***", "--username=***", "--password=***", "--proxy=socks5h://***@host:1080", "--proxy=http://127.0.0.1:8080", "--cookies=C:\\c.txt", "--", "https://e.com/v"]
        );
    }

    #[test]
    fn network_args_are_password_cookies_and_proxy_only() {
        let o = DownloadOptions::from_profile(&ProfileSettings {
            video_password: "pw".into(),
            username: "u".into(),
            password: "-p".into(),
            cookie_file: Some("C:\\c.txt".into()),
            proxy: "http://h:1".into(),
            rate_limit: "2M".into(),
            ..ProfileSettings::default()
        });
        assert_eq!(
            network_args(&o),
            ["--video-password=pw", "--username=u", "--password=-p", "--cookies=C:\\c.txt", "--proxy=http://h:1"]
        );
        assert!(network_args(&DownloadOptions::default()).is_empty());
    }

    #[test]
    fn a_user_name_without_a_password_is_not_sent() {
        // yt-dlp asks for the password on the console when --username comes alone; the hidden
        // console would make the download wait forever.
        let alone = DownloadOptions::from_profile(&ProfileSettings { username: "u".into(), ..ProfileSettings::default() });
        assert!(network_args(&alone).is_empty(), "{:?}", network_args(&alone));
    }

    // ---- expert options (Ayarlar 3a) -----------------------------------------------------------

    use crate::settings::model::{Fixup, IpVersion, SleepRequests, SleepSubtitles};

    #[test]
    fn expert_flags_map_to_argv() {
        let args = args_for(|p| {
            p.format_sort = "res,vcodec:h264,+size".into();
            p.mtime = true;
            p.write_info_json = true;
            p.fixup = Fixup::Never;
            p.no_part = true;
            p.keep_fragments = true;
            p.abort_on_unavailable_fragment = true;
            p.sleep_requests = SleepRequests::S2;
            p.verbose = true;
        });
        assert!(has(&args, "--format-sort=res,vcodec:h264,+size"), "{args:?}");
        for flag in ["--mtime", "--write-info-json", "--no-part", "--keep-fragments", "--abort-on-unavailable-fragments", "--verbose"] {
            assert!(has(&args, flag), "{flag} missing in {args:?}");
        }
        assert_eq!(after(&args, "--fixup"), "never");
        assert_eq!(after(&args, "--sleep-requests"), "2");
        // Everything stays before the `--` URL separator.
        let sep = flag_index(&args, "--").unwrap();
        assert!(flag_index(&args, "--verbose").unwrap() < sep);
        // Defaults add none of them.
        let plain = args_for(|_| {});
        for flag in ["--fixup", "--sleep-requests", "--sleep-subtitles", "--verbose", "--mtime", "--no-part", "--force-ipv4", "--simulate"] {
            assert!(!has(&plain, flag), "{flag}");
        }
        assert!(!plain.iter().any(|a| a.starts_with("--format-sort") || a.starts_with("--user-agent") || a.starts_with("--sponsorblock-api")));
        assert_eq!(after(&args_for(|p| p.fixup = Fixup::Force), "--fixup"), "force");
        assert_eq!(after(&args_for(|p| p.fixup = Fixup::Warn), "--fixup"), "warn");
    }

    #[test]
    fn sleep_subtitles_needs_subtitles() {
        assert!(!has(&args_for(|p| p.sleep_subtitles = SleepSubtitles::S5), "--sleep-subtitles"));
        let written = args_for(|p| {
            p.sleep_subtitles = SleepSubtitles::S5;
            p.write_subs = true;
        });
        assert_eq!(after(&written, "--sleep-subtitles"), "5");
        let embedded = args_for(|p| {
            p.sleep_subtitles = SleepSubtitles::S10;
            p.embed_subs = true;
        });
        assert_eq!(after(&embedded, "--sleep-subtitles"), "10");
        // An audio-only profile embeds no subtitles, so it does not wait for them either.
        let audio = args_for(|p| {
            p.sleep_subtitles = SleepSubtitles::S1;
            p.embed_subs = true;
            p.audio_only = true;
        });
        assert!(!has(&audio, "--sleep-subtitles"));
    }

    #[test]
    fn sponsorblock_api_needs_sponsorblock() {
        let off = args_for(|p| p.sponsor_block_api = "https://sb.example.org".into());
        assert!(!off.iter().any(|a| a.starts_with("--sponsorblock-api")), "{off:?}");
        let on = args_for(|p| {
            p.sponsor_block_api = "https://sb.example.org".into();
            p.sponsor_block = true;
        });
        assert!(has(&on, "--sponsorblock-api=https://sb.example.org"), "{on:?}");
    }

    #[test]
    fn ip_and_user_agent_reach_network_args() {
        let o = DownloadOptions::from_profile(&ProfileSettings {
            ip_version: IpVersion::V4,
            user_agent: "-UA x/1".into(),
            ..ProfileSettings::default()
        });
        assert_eq!(network_args(&o), ["--force-ipv4", "--user-agent=-UA x/1"]);
        let v6 = DownloadOptions::from_profile(&ProfileSettings { ip_version: IpVersion::V6, ..ProfileSettings::default() });
        assert_eq!(network_args(&v6), ["--force-ipv6"]);
        // And they reach the download itself.
        let args = args_for(|p| p.user_agent = "UA/1".into());
        assert!(has(&args, "--user-agent=UA/1"));
    }

    #[test]
    fn verbose_and_sleep_requests_stay_out_of_network_args() {
        let o = DownloadOptions::from_profile(&ProfileSettings {
            verbose: true,
            sleep_requests: SleepRequests::S5,
            format_sort: "res".into(),
            ..ProfileSettings::default()
        });
        assert!(network_args(&o).is_empty());
    }

    #[test]
    fn dry_run_has_simulate_and_no_archive() {
        let mut job = with_profile(|p| p.use_archive = true, "1080p");
        assert!(archive_path(&job).is_some());
        job.options.dry_run = true;
        assert_eq!(archive_path(&job), None);
        let args = build_args(&job, "T").unwrap().args;
        assert!(has(&args, "--simulate"), "{args:?}");
        assert!(!args.iter().any(|a| a.starts_with("--download-archive")), "{args:?}");
        assert!(flag_index(&args, "--simulate").unwrap() < flag_index(&args, "--").unwrap());
    }

    #[test]
    fn browser_cookies_flag() {
        let o = DownloadOptions::from_profile(&ProfileSettings {
            cookies_browser: crate::settings::model::CookieBrowser::Firefox,
            cookies_from_browser: true,
            ..ProfileSettings::default()
        });
        assert_eq!(network_args(&o), ["--cookies-from-browser=firefox"]);
        let off = DownloadOptions::from_profile(&ProfileSettings {
            cookies_browser: crate::settings::model::CookieBrowser::Firefox,
            ..ProfileSettings::default()
        });
        assert!(network_args(&off).is_empty());
    }

    #[test]
    fn browser_cookies_drop_cookie_file() {
        let o = DownloadOptions::from_profile(&ProfileSettings {
            cookie_file: Some("C:\\c.txt".into()),
            cookies_browser: crate::settings::model::CookieBrowser::Chrome,
            cookies_from_browser: true,
            ..ProfileSettings::default()
        });
        let args = network_args(&o);
        assert!(args.contains(&"--cookies-from-browser=chrome".to_string()), "{args:?}");
        assert!(!args.iter().any(|a| a.starts_with("--cookies=")), "{args:?}");
    }

    #[test]
    fn card_label_follows_recode_then_remux() {
        let mut p = ProfileSettings { remux_video: RemuxTarget::Mkv, ..ProfileSettings::default() };
        assert_eq!(job_format_and_quality(&p).0, "mkv");
        p.recode_video = RecodeTarget::Webm;
        assert_eq!(job_format_and_quality(&p).0, "webm");
        p.audio_only = true;
        assert_eq!(job_format_and_quality(&p).0, "mp3");
    }

    // ---- build_format_string ---------------------------------------------------------------

    #[test]
    fn mp3_format_produces_bestaudio_best() {
        assert_eq!(build_format_string(&job("mp3", "720p")), "bestaudio/best");
    }

    #[test]
    fn mp3_format_ignores_quality_entirely() {
        // job.format == "mp3" short-circuits before quality is even inspected.
        assert_eq!(build_format_string(&job("mp3", "")), "bestaudio/best");
        assert_eq!(build_format_string(&job("mp3", "best")), "bestaudio/best");
    }

    #[test]
    fn resolution_quality_derives_height_capped_format_string() {
        assert_eq!(
            build_format_string(&job("mp4", "720p")),
            "bestvideo[height<=720]+bestaudio/best"
        );
    }

    #[test]
    fn other_resolution_values_derive_correctly() {
        assert_eq!(
            build_format_string(&job("mp4", "1080p")),
            "bestvideo[height<=1080]+bestaudio/best"
        );
        assert_eq!(
            build_format_string(&job("mp4", "480p")),
            "bestvideo[height<=480]+bestaudio/best"
        );
    }

    #[test]
    fn digit_extraction_takes_the_first_run_of_digits_only() {
        // The FIRST digit run is used anywhere in the string, e.g.
        // "1080p60" should derive height=1080, not 60.
        assert_eq!(
            build_format_string(&job("mp4", "1080p60")),
            "bestvideo[height<=1080]+bestaudio/best"
        );
    }

    #[test]
    fn leading_zeros_in_quality_are_numerically_normalized() {
        // Leading zeros go away in the numeric round-trip.
        assert_eq!(
            build_format_string(&job("mp4", "0720p")),
            "bestvideo[height<=720]+bestaudio/best"
        );
    }

    #[test]
    fn explicit_format_keyword_passes_through_unchanged() {
        for kw in ["bestvideo", "worstvideo", "bestaudio"] {
            assert_eq!(build_format_string(&job("mp4", kw)), kw);
        }
    }

    #[test]
    fn best_falls_back_to_merging_when_no_single_file_format_exists() {
        // Some videos (e.g. A4LNfnCgiV8) have no pre-merged format, so plain `best` fails with
        // "Requested format is not available". Prefer the single file, else merge.
        assert_eq!(build_format_string(&job("mp4", "best")), "best/bestvideo+bestaudio");
        assert_eq!(build_format_string(&job("mp4", "  best ")), "best/bestvideo+bestaudio");
    }

    #[test]
    fn explicit_bracketed_format_string_passes_through_unchanged() {
        let explicit = "bestvideo[height<=1080]+bestaudio";
        assert_eq!(build_format_string(&job("mp4", explicit)), explicit);
    }

    #[test]
    fn explicit_format_string_with_slash_passes_through_unchanged() {
        // A bare "/" also marks an explicit format string, independent of brackets.
        let explicit = "bestvideo+bestaudio/best";
        assert_eq!(build_format_string(&job("mp4", explicit)), explicit);
    }

    #[test]
    fn empty_quality_defaults_to_bestvideo_plus_bestaudio() {
        assert_eq!(
            build_format_string(&job("mp4", "")),
            "bestvideo+bestaudio/best"
        );
    }

    #[test]
    fn missing_digit_and_non_explicit_quality_falls_back_to_default() {
        assert_eq!(
            build_format_string(&job("mp4", "hd")),
            "bestvideo+bestaudio/best"
        );
    }

    #[test]
    fn whitespace_only_quality_is_treated_as_empty() {
        assert_eq!(
            build_format_string(&job("mp4", "   ")),
            "bestvideo+bestaudio/best"
        );
    }

    // ---- build_args -------------------------------------------------------------------------

    #[test]
    fn build_args_ends_with_separator_then_url() {
        // Proves with_yt_dlp_url_arg is actually being called (not reimplemented): the returned
        // Vec's last two elements must be "--" then the (safe/normalized) URL.
        let result = build_args(&job("mp4", "720p"), "My Video").unwrap();
        let n = result.args.len();
        assert_eq!(result.args[n - 2], "--");
        assert_eq!(result.args[n - 1], "https://youtube.com/watch?v=abc");
    }

    #[test]
    fn build_args_fixed_flags_appear_in_order_with_correct_values() {
        let result = build_args(&job("mp4", "720p"), "My Video").unwrap();
        let expected_prefix = vec![
            "--ignore-config".to_string(),
            "--no-plugin-dirs".to_string(),
            "--encoding".to_string(),
            "utf-8".to_string(),
            "--continue".to_string(),
            "--newline".to_string(),
            "--progress-template".to_string(),
            PROGRESS_TEMPLATE.to_string(),
            "--embed-metadata".to_string(),
            "--format".to_string(),
            "bestvideo[height<=720]+bestaudio/best".to_string(),
            "--output".to_string(),
            "My Video.%(ext)s".to_string(),
        ];
        assert_eq!(&result.args[0..expected_prefix.len()], expected_prefix.as_slice());
    }

    #[test]
    fn build_args_appends_mp3_audio_flags_after_fixed_flags_before_separator() {
        let result = build_args(&job("mp3", "720p"), "My Song").unwrap();
        // fixed flags occupy indices 0..13, mp3 flags occupy 13..18, then "--" + url.
        assert_eq!(result.args[13], "-x");
        assert_eq!(result.args[14], "--audio-format");
        assert_eq!(result.args[15], "mp3");
        assert_eq!(result.args[16], "--audio-quality");
        assert_eq!(result.args[17], "0");
        assert_eq!(result.args[18], "--");
        assert_eq!(result.args[19], "https://youtube.com/watch?v=abc");
        assert_eq!(result.args.len(), 20);
    }

    #[test]
    fn build_args_omits_mp3_flags_for_non_mp3_format() {
        let result = build_args(&job("mp4", "720p"), "My Video").unwrap();
        assert!(!result.args.iter().any(|a| a == "-x"));
        assert!(!result.args.iter().any(|a| a == "--audio-format"));
    }

    #[test]
    fn build_args_defaults_output_template_from_safe_title_when_none_provided() {
        let result = build_args(&job("mp4", "720p"), "Safe Title").unwrap();
        assert_eq!(result.output_template, "Safe Title.%(ext)s");
    }

    #[test]
    fn build_args_uses_explicit_output_template_when_provided() {
        let mut j = job("mp4", "720p");
        j.output_template = Some("custom/%(title)s.%(ext)s".to_string());
        let result = build_args(&j, "Safe Title").unwrap();
        assert_eq!(result.output_template, "custom/%(title)s.%(ext)s");
        assert!(result.args.contains(&"custom/%(title)s.%(ext)s".to_string()));
    }

    #[test]
    fn the_guard_replaces_leading_dots_so_a_cut_name_cannot_become_dot_dot() {
        // `%(album&{:.2}|.)s/` would write ".." for an album named "..x".
        let mut j = job("mp4", "720p");
        j.output_template = Some("%(album&{:.2}|.)s/%(title)s.%(ext)s".to_string());
        let args = build_args(&j, "T").unwrap().args;
        let guard = ["--replace-in-metadata", "album", r"^[.\s]+", "_"].map(String::from);
        assert!(args.windows(4).any(|w| w == guard), "{args:?}");
    }

    #[test]
    fn metadata_guard_covers_every_folder_field() {
        let mut j = job("mp4", "720p");
        j.output_template = Some("%(playlist_title|.)s/%(album&{:.20}|.)S/%(release_date>%Y&{}|.)s/%(title)s - %(id)s.%(ext)s".to_string());
        let args = build_args(&j, "T").unwrap().args;
        let guard = ["--replace-in-metadata", "playlist_title,album,release_date", r"^[.\s]+", "_"].map(String::from);
        assert!(args.windows(4).any(|w| w == guard), "{args:?}");
    }

    #[test]
    fn a_folder_named_like_a_windows_device_gets_an_underscore() {
        // A channel named "NUL" made the download fail: Windows cannot make that folder.
        let mut j = job("mp4", "720p");
        j.output_template = Some("%(uploader,channel)s/%(title)s.%(ext)s".to_string());
        let args = build_args(&j, "T").unwrap().args;
        let guard = ["--replace-in-metadata", "uploader,channel", RESERVED_NAME, "_"].map(String::from);
        assert!(args.windows(4).any(|w| w == guard), "{args:?}");
        j.output_template = Some("%(title)s.%(ext)s".to_string());
        assert!(!args_has_reserved_guard(&build_args(&j, "T").unwrap().args));
    }

    fn args_has_reserved_guard(args: &[String]) -> bool {
        args.iter().any(|a| a == RESERVED_NAME)
    }

    #[test]
    fn the_guard_leaves_out_number_fields_which_cannot_be_dots() {
        // yt-dlp prints a WARNING for each number field given to --replace-in-metadata.
        let mut j = job("mp4", "720p");
        j.output_template = Some("%(release_year)s/%(playlist_index)s/%(uploader,channel)s/%(title)s.%(ext)s".to_string());
        let args = build_args(&j, "T").unwrap().args;
        let guard = ["--replace-in-metadata", "uploader,channel", r"^[.\s]+", "_"].map(String::from);
        assert!(args.windows(4).any(|w| w == guard), "{args:?}");
        j.output_template = Some("%(release_year)s/%(height)s/%(title)s.%(ext)s".to_string());
        assert!(!has(&build_args(&j, "T").unwrap().args, "--replace-in-metadata"));
    }

    #[test]
    fn a_folder_template_keeps_dot_only_folder_names_from_leaving_the_output_folder() {
        // A channel or list named ".." (any extractor may set it) would otherwise name the
        // parent folder; yt-dlp keeps ".." through its own file-name cleaning.
        let guard = ["--replace-in-metadata", "uploader,channel", r"^[.\s]+", "_"].map(String::from);
        let mut j = job("mp4", "720p");
        j.output_template = Some("%(uploader,channel)s/%(title)s.%(ext)s".to_string());
        let args = build_args(&j, "T").unwrap().args;
        assert!(args.windows(4).any(|w| w == guard), "{args:?}");
        j.output_template = Some("%(title)s.%(ext)s".to_string());
        assert!(!has(&build_args(&j, "T").unwrap().args, "--replace-in-metadata"));
    }

    #[test]
    fn build_args_treats_empty_string_output_template_as_unset() {
        // An explicitly-empty template falls through to the safe-title-derived default, same as none.
        let mut j = job("mp4", "720p");
        j.output_template = Some(String::new());
        let result = build_args(&j, "Safe Title").unwrap();
        assert_eq!(result.output_template, "Safe Title.%(ext)s");
    }

    #[test]
    fn build_args_propagates_invalid_url_error_instead_of_swallowing_it() {
        // AssertValidUrl's throw (inside withYtDlpUrlArg) propagates uncaught out of
        // buildArgs. Confirms build_args doesn't swallow or convert the error.
        let mut j = job("mp4", "720p");
        j.url = "ftp://example.com/video".to_string();
        let result = build_args(&j, "Safe Title");
        assert!(result.is_err());
    }

    #[test]
    fn build_args_rejects_flag_shaped_url() {
        // Proves the argument-injection defense is actually wired in at this layer too.
        let mut j = job("mp4", "720p");
        j.url = "--exec=rm -rf /".to_string();
        let result = build_args(&j, "Safe Title");
        assert!(result.is_err());
    }

    #[test]
    fn progress_template_matches_js_source_exactly() {
        assert_eq!(
            PROGRESS_TEMPLATE,
            "%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.speed)s|%(progress.total_bytes_estimate)s|%(progress.eta)s|%(progress.elapsed)s"
        );
    }

    // ---- a chosen format (Format sor) --------------------------------------------------------

    use crate::download::state::FormatOverride;

    fn chosen(edit: impl FnOnce(&mut ProfileSettings), id: &str, convert: bool, container: &str) -> Vec<String> {
        let mut j = with_profile(edit, "1080p");
        j.options.format_override = Some(FormatOverride { format_id: id.to_string(), convert, container: container.to_string(), audio_only: false });
        build_args(&j, "T").unwrap().args
    }

    #[test]
    fn override_replaces_format() {
        let args = chosen(|_| {}, "399+140", false, "mp4");
        assert_eq!(after(&args, "--format"), "399+140");
        assert_eq!(after(&args_for(|_| {}), "--format"), "bestvideo[height<=1080]+bestaudio/best");
    }

    #[test]
    fn override_drops_audio_only_keeps_cookies() {
        let args = chosen(
            |p| {
                p.audio_only = true;
                p.audio_format = AudioFormat::Mp3;
                p.cookie_file = Some("C:/c/cookies.txt".to_string());
            },
            "399+140",
            false,
            "mp4",
        );
        assert!(!has(&args, "-x"));
        assert!(!has(&args, "--audio-format"));
        assert!(!has(&args, "--audio-quality"));
        assert!(has(&args, "--cookies=C:/c/cookies.txt"), "{args:?}");
    }

    #[test]
    fn override_ignores_audio_language() {
        let args = chosen(|p| p.audio_language = "tr".to_string(), "248+251", false, "webm");
        assert!(!args.iter().any(|a| a.contains("language^=")), "{args:?}");
    }

    #[test]
    fn override_never_merges_to_mp4() {
        let args = chosen(|p| { p.embed_thumbnail = true; p.embed_subs = true; }, "248+251", false, "webm");
        assert!(!has(&args, "--merge-output-format"), "{args:?}");
    }

    #[test]
    fn override_skips_thumbnail_in_webm() {
        assert!(!has(&chosen(|p| p.embed_thumbnail = true, "248+251", false, "webm"), "--embed-thumbnail"));
        assert!(has(&chosen(|p| p.embed_thumbnail = true, "399+140", false, "mp4"), "--embed-thumbnail"));
    }

    #[test]
    fn override_convert_switch() {
        assert!(!has(&chosen(|p| p.recode_video = RecodeTarget::Mp4, "248+251", false, "webm"), "--recode-video"));
        assert_eq!(after(&chosen(|p| p.recode_video = RecodeTarget::Mp4, "248+251", true, "webm"), "--recode-video"), "mp4");
        assert!(!has(&chosen(|p| p.remux_video = RemuxTarget::Mkv, "399+140", false, "mp4"), "--remux-video"));
        assert_eq!(after(&chosen(|p| p.remux_video = RemuxTarget::Mkv, "399+140", true, "mp4"), "--remux-video"), "mkv");
        // An audio-only profile's choice of a video still converts when asked (audio only no longer applies).
        assert!(has(&chosen(|p| { p.audio_only = true; p.remux_video = RemuxTarget::Mkv; }, "399+140", true, "mp4"), "--remux-video"));
    }

    #[test]
    fn override_adds_no_playlist() {
        assert!(has(&chosen(|_| {}, "18", false, "mp4"), "--no-playlist"));
        assert!(!has(&args_for(|_| {}), "--no-playlist"));
    }

    #[test]
    fn override_keeps_other_options() {
        let args = chosen(
            |p| {
                p.write_subs = true;
                p.sponsor_block = true;
                p.sponsor_block_remove = vec![SponsorCategory::Sponsor];
                p.use_archive = true;
                p.rate_limit = "5M".to_string();
                p.proxy = "http://127.0.0.1:8080".to_string();
            },
            "399+140",
            false,
            "mp4",
        );
        for flag in ["--write-subs", "--sponsorblock-remove", "--limit-rate=5M", "--proxy=http://127.0.0.1:8080"] {
            assert!(has(&args, flag), "{flag} missing in {args:?}");
        }
        assert!(args.iter().any(|a| a.starts_with("--download-archive=")));
    }

    #[test]
    fn override_is_checked_where_the_argv_is_built() {
        for (id, container) in [("best/worst", "mp4"), ("-x", "mp4"), ("399", "../x")] {
            let mut j = with_profile(|_| {}, "1080p");
            j.options.format_override = Some(FormatOverride { format_id: id.to_string(), convert: false, container: container.to_string(), audio_only: false });
            assert!(build_args(&j, "T").is_err(), "{id}/{container} must be refused");
        }
    }

    #[test]
    fn override_thumbnail_after_conversion() {
        // webm converted by a remux/recode no longer is webm: the cover goes in.
        assert!(has(&chosen(|p| { p.embed_thumbnail = true; p.remux_video = RemuxTarget::Mkv; }, "248+251", true, "webm"), "--embed-thumbnail"));
        assert!(has(&chosen(|p| { p.embed_thumbnail = true; p.recode_video = RecodeTarget::Mp4; }, "248+251", true, "webm"), "--embed-thumbnail"));
        // A recode to webm cannot hold one, whatever was chosen.
        assert!(!has(&chosen(|p| { p.embed_thumbnail = true; p.recode_video = RecodeTarget::Webm; }, "399+140", true, "mp4"), "--embed-thumbnail"));
    }

    #[test]
    fn audio_only_choice_embeds_no_subtitles() {
        // Like an audio-only profile: subtitle files may still be written, never embedded.
        let audio = |edit: fn(&mut ProfileSettings)| {
            let mut j = with_profile(edit, "1080p");
            j.options.format_override =
                Some(FormatOverride { format_id: "251".to_string(), convert: false, container: "webm".to_string(), audio_only: true });
            build_args(&j, "T").unwrap().args
        };
        let embed_only = audio(|p| { p.embed_subs = true; p.auto_subs = true; });
        assert!(!has(&embed_only, "--embed-subs") && !has(&embed_only, "--sub-langs") && !has(&embed_only, "--write-auto-subs"), "{embed_only:?}");
        let with_files = audio(|p| { p.embed_subs = true; p.write_subs = true; });
        assert!(!has(&with_files, "--embed-subs"));
        assert!(has(&with_files, "--write-subs") && has(&with_files, "--sub-langs"));
        // A choice with video still embeds them.
        assert!(has(&chosen(|p| p.embed_subs = true, "248+251", false, "webm"), "--embed-subs"));
    }

    #[test]
    fn override_on_audio_profile_acts_as_video() {
        let args = chosen(|p| { p.audio_only = true; p.audio_format = AudioFormat::Wav; p.embed_thumbnail = true; p.embed_subs = true; }, "399+140", false, "mp4");
        assert!(has(&args, "--embed-thumbnail"));
        assert!(has(&args, "--embed-subs"));
        assert!(!has(&args, "-x"));
    }

    // ---- dangerous rows (Ayarlar 3b-2) ---------------------------------------------------------

    fn danger_profile(p: &mut ProfileSettings) {
        p.no_check_certificates = true;
        p.exec_before = "echo a".into();
        p.exec_after = "-x {}".into();
        p.raw_args = "--write-comments \"--concurrent-fragments=4\"".into();
        p.postprocessor_args = "ffmpeg:-y".into();
        p.extractor_args = "youtube:player_client=web".into();
        p.headers = "Referer: a\nX-Y: b:c".into();
    }

    #[test]
    fn danger_rows_map_to_argv() {
        let args = args_for(danger_profile);
        let sep = flag_index(&args, "--").unwrap();
        assert_eq!(&args[sep - 2..sep], ["--write-comments", "--concurrent-fragments=4"], "{args:?}");
        for row in [
            "--no-check-certificates",
            "--add-headers=Referer:a",
            "--add-headers=X-Y:b:c",
            "--extractor-args=youtube:player_client=web",
            "--exec=before_dl:echo a",
            "--exec=after_move:-x {}",
            "--postprocessor-args=ffmpeg:-y",
        ] {
            let i = flag_index(&args, row).unwrap_or_else(|| panic!("{row} missing in {args:?}"));
            assert!(i < sep - 2, "{row} after the raw arguments: {args:?}");
        }
        assert!(flag_index(&args, "--exec=before_dl:echo a").unwrap() < flag_index(&args, "--exec=after_move:-x {}").unwrap());
    }

    #[test]
    fn exec_is_left_out_of_dry_run_and_info() {
        let mut job = with_profile(danger_profile, "1080p");
        job.options.dry_run = true;
        let args = build_args(&job, "T").unwrap().args;
        assert!(!args.iter().any(|a| a.starts_with("--exec")), "{args:?}");
        assert!(!network_args(&job.options).iter().any(|a| a.starts_with("--exec")));
    }

    #[test]
    fn raw_and_postprocessor_args_reach_dry_run() {
        let mut job = with_profile(danger_profile, "1080p");
        job.options.dry_run = true;
        let args = build_args(&job, "T").unwrap().args;
        let sep = flag_index(&args, "--").unwrap();
        assert_eq!(&args[sep - 2..sep], ["--write-comments", "--concurrent-fragments=4"], "{args:?}");
        assert!(has(&args, "--postprocessor-args=ffmpeg:-y"), "{args:?}");
        let net = network_args(&job.options);
        assert!(!net.iter().any(|a| a == "--write-comments" || a.starts_with("--postprocessor-args")), "{net:?}");
    }

    #[test]
    fn network_args_carry_certificates_headers_extractor() {
        let mut p = ProfileSettings::default();
        danger_profile(&mut p);
        assert_eq!(
            network_args(&DownloadOptions::from_profile(&p)),
            [
                "--no-check-certificates",
                "--add-headers=Referer:a",
                "--add-headers=X-Y:b:c",
                "--extractor-args=youtube:player_client=web"
            ]
        );
    }

    #[test]
    fn stored_raw_args_no_longer_allowed_block_the_download() {
        let job = with_profile(|p| p.raw_args = "--write-comments --exec=x".into(), "1080p");
        assert_eq!(
            build_args(&job, "T").unwrap_err(),
            "The raw arguments of this profile are no longer allowed: ArcFall does not allow --exec in the raw arguments. Change them in Settings."
        );
    }

    #[test]
    fn redact_args_hides_a_links_login_and_token_but_keeps_the_rest() {
        let args: Vec<String> = [
            "--",
            "https://ali:gizli@e.com/v?id=7&token=abc&Signature=s1#t",
        ]
        .map(String::from)
        .to_vec();
        assert_eq!(redact_args(&args), ["--", "https://***@e.com/v?id=7&token=***&Signature=***#t"]);
        // An ordinary link is left as it is.
        let plain = vec!["https://www.youtube.com/watch?v=abc&list=x".to_string()];
        assert_eq!(redact_args(&plain), plain);
    }

    #[test]
    fn redact_args_hides_header_values() {
        let args: Vec<String> = ["--add-headers=Authorization:Bearer x:y", "--add-headers=X:", "--extractor-args=a:b=c"]
            .map(String::from)
            .to_vec();
        assert_eq!(redact_args(&args), ["--add-headers=Authorization:***", "--add-headers=X:***", "--extractor-args=a:b=c"]);
    }

    #[test]
    fn stored_danger_values_no_longer_valid_block_the_download() {
        let job = with_profile(|p| p.postprocessor_args = "nope".into(), "1080p");
        assert_eq!(
            build_args(&job, "T").unwrap_err(),
            "A dangerous setting of this profile is no longer valid (postprocessorArgs): The postprocessor arguments must look like Name:arguments, at most 1024 characters, on one line. Change it in Settings."
        );
        // The row is named: the two commands share one reason sentence.
        let job = with_profile(|p| p.exec_after = "a\nb".into(), "1080p");
        assert!(build_args(&job, "T").unwrap_err().starts_with("A dangerous setting of this profile is no longer valid (execAfter): The command"));
        let job = with_profile(|p| p.exec_before = "a\nb".into(), "1080p");
        assert!(build_args(&job, "T").unwrap_err().starts_with("A dangerous setting of this profile is no longer valid (execBefore): The command"));
    }

    // ---- Choose parts -----------------------------------------------------------------------

    fn part(title: Option<&str>, start: f64, end: Option<f64>) -> crate::download::state::SectionItem {
        crate::download::state::SectionItem { title: title.map(str::to_string), start, end }
    }

    fn with_parts(items: Vec<crate::download::state::SectionItem>, exact: bool, base: DownloadOptions) -> DownloadOptions {
        DownloadOptions { sections: Some(crate::download::state::SectionsChoice { items, exact }), ..base }
    }

    #[test]
    fn chapter_pattern_escapes_regex_and_keeps_unicode() {
        assert_eq!(chapter_pattern("Giriş (1/2) [a.b]"), r"^Giriş\ \(1\/2\)\ \[a\.b\]$");
        assert_eq!(chapter_pattern("a*b+c?|^$ 🎵"), r"^a\*b\+c\?\|\^\$\ 🎵$");
        assert_eq!(chapter_pattern("x_1"), "^x_1$");
    }

    #[test]
    fn part_job_args() {
        let opts = with_parts(vec![part(Some("Intro"), 0.0, Some(10.0)), part(None, 75.0, Some(220.0)), part(None, 300.5, None)], false, DownloadOptions::default());
        let args = build_args(&job_with(opts, "1080p"), "T").unwrap().args;
        let sep = flag_index(&args, "--").unwrap();
        let want = ["--download-sections=^Intro$", "--download-sections=*75-220", "--download-sections=*300.5-inf"];
        let at: Vec<usize> = want.iter().map(|w| flag_index(&args, w).unwrap_or_else(|| panic!("{w} missing: {args:?}"))).collect();
        assert!(at.windows(2).all(|w| w[0] < w[1]) && at[2] < sep, "{args:?}");
        assert_eq!(args.iter().filter(|a| *a == "--no-playlist").count(), 1);
        assert!(!has(&args, "--force-keyframes-at-cuts"));
    }

    #[test]
    fn a_part_job_with_a_chosen_format_has_one_no_playlist() {
        let mut opts = with_parts(vec![part(None, 1.0, Some(2.0))], false, DownloadOptions::default());
        opts.format_override = Some(crate::download::state::FormatOverride { format_id: "18".into(), convert: false, container: "mp4".into(), audio_only: false });
        let args = build_args(&job_with(opts, "1080p"), "T").unwrap().args;
        assert_eq!(args.iter().filter(|a| *a == "--no-playlist").count(), 1, "{args:?}");
    }

    #[test]
    fn an_untitled_chapter_goes_as_a_range() {
        let args = build_args(&job_with(with_parts(vec![part(None, 30.0, Some(40.0))], false, DownloadOptions::default()), "1080p"), "T").unwrap().args;
        assert!(has(&args, "--download-sections=*30-40"), "{args:?}");
    }

    #[test]
    fn exact_cut_adds_force_keyframes_except_for_audio_only() {
        let video = build_args(&job_with(with_parts(vec![part(None, 1.0, Some(2.0))], true, DownloadOptions::default()), "1080p"), "T").unwrap().args;
        assert!(has(&video, "--force-keyframes-at-cuts"));
        let audio = DownloadOptions { audio_only: true, ..DownloadOptions::default() };
        let audio = build_args(&job_with(with_parts(vec![part(None, 1.0, Some(2.0))], true, audio), "1080p"), "T").unwrap().args;
        assert!(!has(&audio, "--force-keyframes-at-cuts"));
        let mut chosen = job_with(with_parts(vec![part(None, 1.0, Some(2.0))], true, DownloadOptions::default()), "1080p");
        chosen.options.format_override =
            Some(FormatOverride { format_id: "251".to_string(), convert: false, container: "webm".to_string(), audio_only: true });
        assert!(!has(&build_args(&chosen, "T").unwrap().args, "--force-keyframes-at-cuts"));
    }

    #[test]
    fn a_part_job_skips_archive_and_split_chapters() {
        let base = DownloadOptions { use_archive: true, split_chapters: true, ..DownloadOptions::default() };
        let job = job_with(with_parts(vec![part(None, 1.0, Some(2.0))], false, base), "1080p");
        let args = build_args(&job, "T").unwrap().args;
        assert!(!args.iter().any(|a| a.starts_with("--download-archive=")), "{args:?}");
        assert!(!has(&args, "--split-chapters"));
        assert_eq!(archive_path(&job), None);
    }

    #[test]
    fn a_job_without_sections_is_unchanged() {
        let base = DownloadOptions { use_archive: true, split_chapters: true, ..DownloadOptions::default() };
        let args = build_args(&job_with(base, "1080p"), "T").unwrap().args;
        assert!(!args.iter().any(|a| a.starts_with("--download-sections")));
        assert!(args.iter().any(|a| a.starts_with("--download-archive=")) && has(&args, "--split-chapters"));
        assert!(!has(&args, "--no-playlist"));
    }

}
