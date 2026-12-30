// yt-dlp progress-line parser.
//
// Pure, side-effect-free line parsing: turns a single yt-dlp stdout line into a `ProgressUpdate`,
// via two formats tried in order —
// 1. the modern `--progress-template` pipe-delimited format (`parse_progress_template`, matching
//    `args_builder::PROGRESS_TEMPLATE` byte-for-byte — see that module's doc comment), and
// 2. a fallback regex for yt-dlp's legacy `[download]  42.0% of  10.5MiB at  1.2MiB/s ETA 00:30`
//    human-readable line (`parse_legacy_progress`), for older yt-dlp builds or lines that don't
//    match the template.

use once_cell::sync::Lazy;
use regex::Regex;

/// Byte-value regex: `^([0-9]+(?:\.[0-9]+)?)\s*([KMGTP]?i?B)(?:\/s)?$`,
/// case-insensitive.
static BYTE_VALUE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)^([0-9]+(?:\.[0-9]+)?)\s*([KMGTP]?i?B)(?:/s)?$").unwrap());

/// yt-dlp's legacy `[download]` line regex, case-insensitive.
static LEGACY_PROGRESS_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)^\[download\]\s+([\d.]+)%.*?of\s+([\d.]+[KMGTP]?i?B).*?at\s+([\d.]+[KMGTP]?i?B/s).*?ETA\s+([0-9:]+)",
    )
    .unwrap()
});

/// ffmpeg's `time=HH:MM:SS.xx` (a part download, which yt-dlp hands to ffmpeg).
static FFMPEG_TIME_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"time=(-?)(\d+):(\d{2}):(\d{2}(?:\.\d+)?)").unwrap());

/// The seconds of media ffmpeg has written so far, from a stats line. It starts below zero when
/// the cut begins after a keyframe: that is read as 0. `time=N/A` and other lines → `None`.
pub fn parse_ffmpeg_time(line: &str) -> Option<f64> {
    let caps = FFMPEG_TIME_RE.captures(line)?;
    if !caps[1].is_empty() {
        return Some(0.0);
    }
    let h: f64 = caps[2].parse().ok()?;
    let m: f64 = caps[3].parse().ok()?;
    let s: f64 = caps[4].parse().ok()?;
    Some(h * 3600.0 + m * 60.0 + s)
}

/// One parsed progress line's complete output. Every field is always populated by both parse
/// paths (never absent) — unlike `state::DownloadStatus`'s `Option<String>` fields, which model a
/// *patch-accumulated* status snapshot across a job's whole lifetime. Do not conflate the two
/// types; they model different things.
#[derive(Debug, Clone, PartialEq)]
pub struct ProgressUpdate {
    pub percent: u32,
    pub speed: String,
    pub eta: String,
    pub total_size: String,
    /// The bytes `total_size` was formatted from (this stream only), when known.
    pub total_bytes: Option<f64>,
    pub elapsed: String,
}

/// Tries a direct `Number(str)`-equivalent parse first (e.g. a bare `"1234"` with no unit
/// suffix), and only falls back to the regex+unit-map parse if that isn't finite — preserving
/// that exact two-step order matters: a regex-only port would reject bare numeric strings.
pub fn parse_byte_value(raw: &str) -> Option<f64> {
    let s = raw.trim();
    if s.is_empty() || s == "None" {
        return None;
    }

    // Direct parse first.
    if let Ok(direct) = s.parse::<f64>() {
        if direct.is_finite() {
            return Some(direct);
        }
    }

    // Regex + unit-map fallback.
    let caps = BYTE_VALUE_RE.captures(s)?;
    let value: f64 = caps.get(1)?.as_str().parse().ok()?;
    let unit = caps.get(2)?.as_str().to_uppercase();
    let power = power_for_unit(&unit);
    let base: f64 = if unit.contains('I') { 1024.0 } else { 1000.0 };
    Some(value * base.powi(power))
}

/// Unit → power of 1024. Unmatched units (structurally impossible given
/// `BYTE_VALUE_RE`'s character classes, except for the degenerate `"IB"` case where the
/// K/M/G/T/P letter is absent) fall back to `0`.
fn power_for_unit(unit: &str) -> i32 {
    match unit {
        "B" => 0,
        "KB" | "KIB" => 1,
        "MB" | "MIB" => 2,
        "GB" | "GIB" => 3,
        "TB" | "TIB" => 4,
        "PB" | "PIB" => 5,
        _ => 0,
    }
}

pub fn format_bytes(bytes: f64) -> String {
    if !bytes.is_finite() || bytes <= 0.0 {
        return "~".to_string();
    }
    let units = ["B", "KB", "MB", "GB", "TB"];
    let mut value = bytes;
    let mut i = 0usize;
    while value >= 1024.0 && i < units.len() - 1 {
        value /= 1024.0;
        i += 1;
    }
    format!("{value:.1} {}", units[i])
}

/// A transfer rate: `format_bytes` per second ("2.1 MB/s"), so a finished card's last speed is
/// not read as a size. Unknown stays `"~"`.
pub fn format_speed(bytes_per_second: f64) -> String {
    let text = format_bytes(bytes_per_second);
    if text == "~" {
        text
    } else {
        format!("{text}/s")
    }
}

/// Pads only seconds — minutes are left
/// unpadded. This asymmetry with `format_elapsed` (which pads both) is intentional; do not
/// "fix" it.
pub fn format_eta(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(num) = trimmed.parse::<f64>().ok().filter(|n| n.is_finite()) {
        let m = (num / 60.0).floor() as i64;
        let s = (num % 60.0).floor() as i64;
        return format!("{m}:{s:02}");
    }
    if trimmed.is_empty() {
        "~".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Pads both minutes and seconds — see
/// `format_eta`'s doc comment for the deliberate asymmetry.
pub fn format_elapsed(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(num) = trimmed.parse::<f64>().ok().filter(|n| n.is_finite()) {
        let m = (num / 60.0).floor() as i64;
        let s = (num % 60.0).floor() as i64;
        return format!("{m:02}:{s:02}");
    }
    if trimmed.is_empty() {
        "~".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Two deliberate asymmetries — do not "fix" either:
/// - `percent`'s `base_total` prefers `total` (if finite and `>0`) over `est_total`.
/// - `total_size`'s output prefers `est_total` (if finite and `>0`) over `total` — the OPPOSITE
///   order.
pub fn parse_progress_template(line: &str) -> Option<ProgressUpdate> {
    if !line.contains('|') {
        return None;
    }
    let parts: Vec<&str> = line.split('|').map(str::trim).collect();
    if parts.len() < 6 {
        return None;
    }

    let downloaded_raw = parts[0];
    let total_raw = parts[1];
    let speed_raw = parts[2];
    let est_raw = parts[3];
    let eta_raw = parts[4];
    let elapsed_raw = parts[5];

    let downloaded = parse_byte_value(downloaded_raw)?;
    let total = parse_byte_value(total_raw);
    let est_total = parse_byte_value(est_raw);
    let speed = parse_byte_value(speed_raw);

    // percent: prefers `total` over `est_total`.
    let base_total = match total {
        Some(t) if t > 0.0 => Some(t),
        _ => est_total,
    };
    let percent = match base_total {
        Some(bt) if bt > 0.0 => {
            let p = ((downloaded / bt) * 100.0).round();
            p.clamp(0.0, 100.0) as u32
        }
        _ => 0,
    };

    // total_size: prefers `est_total` over `total` — opposite of `base_total` above.
    let total_size_value = match est_total {
        Some(e) if e > 0.0 => Some(e),
        _ => total,
    };

    Some(ProgressUpdate {
        percent,
        speed: format_speed(speed.unwrap_or(f64::NAN)),
        eta: format_eta(eta_raw),
        total_size: format_bytes(total_size_value.unwrap_or(f64::NAN)),
        total_bytes: total_size_value.filter(|b| b.is_finite() && *b > 0.0),
        elapsed: format_elapsed(elapsed_raw),
    })
}

/// `elapsed` is always `"~"` in this
/// path — the legacy yt-dlp line format has no elapsed-time field.
pub fn parse_legacy_progress(line: &str) -> Option<ProgressUpdate> {
    let caps = LEGACY_PROGRESS_RE.captures(line)?;

    let percent_num = caps.get(1)?.as_str().parse::<f64>().unwrap_or(f64::NAN);
    let percent = if percent_num.is_finite() {
        percent_num.round().clamp(0.0, 100.0) as u32
    } else {
        0
    };

    let total = parse_byte_value(caps.get(2)?.as_str());
    let speed = parse_byte_value(caps.get(3)?.as_str());

    Some(ProgressUpdate {
        percent,
        speed: format_speed(speed.unwrap_or(f64::NAN)),
        eta: format_eta(caps.get(4)?.as_str()),
        total_size: format_bytes(total.unwrap_or(f64::NAN)),
        total_bytes: total.filter(|b| b.is_finite() && *b > 0.0),
        elapsed: "~".to_string(),
    })
}

/// The modern template format tried first,
/// falling back to the legacy regex.
pub fn parse_progress(line: &str) -> Option<ProgressUpdate> {
    parse_progress_template(line).or_else(|| parse_legacy_progress(line))
}

#[cfg(test)]
mod tests {
    use super::*;

    // ---- parse_byte_value --------------------------------------------------------------------

    #[test]
    fn parse_byte_value_bare_number_uses_direct_parse() {
        assert_eq!(parse_byte_value("1234"), Some(1234.0));
        assert_eq!(parse_byte_value("1234.5"), Some(1234.5));
    }

    #[test]
    fn parse_byte_value_kb_style_uses_base_1000() {
        assert_eq!(parse_byte_value("1KB"), Some(1000.0));
        assert_eq!(parse_byte_value("1.5MB"), Some(1_500_000.0));
    }

    #[test]
    fn parse_byte_value_kib_style_uses_base_1024() {
        assert_eq!(parse_byte_value("1KiB"), Some(1024.0));
        assert_eq!(parse_byte_value("2MiB"), Some(2.0 * 1024.0 * 1024.0));
    }

    #[test]
    fn parse_byte_value_accepts_speed_suffix() {
        assert_eq!(parse_byte_value("1.2MiB/s"), Some(1.2 * 1024.0 * 1024.0));
    }

    #[test]
    fn parse_byte_value_none_literal_is_none() {
        assert_eq!(parse_byte_value("None"), None);
    }

    #[test]
    fn parse_byte_value_garbage_is_none() {
        assert_eq!(parse_byte_value("not-a-number"), None);
        assert_eq!(parse_byte_value(""), None);
    }

    // ---- format_bytes / format_eta / format_elapsed -------------------------------------------

    #[test]
    fn format_bytes_non_finite_or_non_positive_is_tilde() {
        assert_eq!(format_bytes(f64::NAN), "~");
        assert_eq!(format_bytes(0.0), "~");
        assert_eq!(format_bytes(-5.0), "~");
    }

    #[test]
    fn format_bytes_scales_units() {
        assert_eq!(format_bytes(500.0), "500.0 B");
        assert_eq!(format_bytes(1536.0), "1.5 KB");
    }

    #[test]
    fn a_speed_says_per_second_and_an_unknown_one_stays_tilde() {
        assert_eq!(format_speed(1536.0), "1.5 KB/s");
        assert_eq!(format_speed(f64::NAN), "~");
        assert_eq!(format_speed(0.0), "~");
    }

    #[test]
    fn format_eta_and_format_elapsed_fallback_paths_are_tilde() {
        assert_eq!(format_eta(""), "~");
        assert_eq!(format_elapsed(""), "~");
    }

    #[test]
    fn format_eta_does_not_pad_minutes_but_format_elapsed_does() {
        // 65 seconds -> 1 minute, 5 seconds.
        assert_eq!(
            format_eta("65"),
            "1:05",
            "formatEta must not zero-pad minutes"
        );
        assert_eq!(
            format_elapsed("65"),
            "01:05",
            "formatElapsed must zero-pad both minutes and seconds"
        );
    }

    #[test]
    fn format_eta_and_format_elapsed_fall_back_to_trimmed_raw_when_non_numeric() {
        assert_eq!(format_eta("Unknown"), "Unknown");
        assert_eq!(format_elapsed("  mid-flight  "), "mid-flight");
    }

    // ---- parse_progress_template ---------------------------------------------------------------

    #[test]
    fn parse_progress_template_parses_a_realistic_line() {
        let line = "5242880|10485760|1048576|10485760|30|15";
        let update = parse_progress_template(line).unwrap();
        assert_eq!(update.percent, 50);
        assert_eq!(update.speed, "1.0 MB/s");
        assert_eq!(update.eta, "0:30");
        assert_eq!(update.elapsed, "00:15");
    }

    #[test]
    fn parse_progress_template_total_vs_est_total_preference_is_asymmetric() {
        // total = 1000 (usable), est_total = 2000 (usable) -- these disagree, so if the
        // percent/total_size preferences were accidentally swapped this test would catch it.
        // downloaded = 500 -> percent should use `total` (1000) => 50%.
        // total_size should use `est_total` (2000) => "2.0 KB", NOT "1.0 KB".
        let line = "500|1000|100|2000|10|5";
        let update = parse_progress_template(line).unwrap();
        assert_eq!(
            update.percent, 50,
            "percent must prefer `total` over `est_total`"
        );
        assert_eq!(
            update.total_size, "2.0 KB",
            "total_size must prefer `est_total` over `total`"
        );
    }

    #[test]
    fn parse_progress_template_requires_pipe_and_six_parts() {
        assert_eq!(parse_progress_template("no pipes here"), None);
        assert_eq!(parse_progress_template("1|2|3|4|5"), None);
    }

    #[test]
    fn parse_progress_template_requires_finite_downloaded() {
        assert_eq!(parse_progress_template("None|1000|100|1000|10|5"), None);
    }

    // ---- parse_legacy_progress -------------------------------------------------------------

    #[test]
    fn parse_legacy_progress_parses_a_realistic_line() {
        let line = "[download]  42.0% of   10.5MiB at    1.2MiB/s ETA 00:30";
        let update = parse_legacy_progress(line).unwrap();
        assert_eq!(update.percent, 42);
        assert_eq!(update.speed, "1.2 MB/s");
        assert_eq!(update.eta, "00:30");
        assert_eq!(update.total_size, "10.5 MB");
        assert_eq!(update.elapsed, "~");
    }

    #[test]
    fn parse_legacy_progress_rejects_non_matching_lines() {
        assert_eq!(parse_legacy_progress("hello world"), None);
    }

    // ---- parse_progress dispatch ------------------------------------------------------------

    #[test]
    fn parse_progress_prefers_template_then_falls_back_to_legacy() {
        assert!(parse_progress("5242880|10485760|1048576|10485760|30|15").is_some());
        assert!(
            parse_progress("[download]  42.0% of   10.5MiB at    1.2MiB/s ETA 00:30").is_some()
        );
        assert_eq!(parse_progress("neither format"), None);
    }

    #[test]
    fn ffmpeg_time_is_read_and_negative_is_zero() {
        assert_eq!(parse_ffmpeg_time("frame=  191 fps= 53 q=-1.0 size=     768KiB time=00:00:07.41 bitrate=1979.4kbits/s speed= 1.2x"), Some(7.41));
        assert_eq!(parse_ffmpeg_time("size=     577KiB time=01:02:03.50 bitrate= 945.5kbits/s speed=2.99x"), Some(3723.5));
        assert_eq!(parse_ffmpeg_time("frame=   34 fps=0.0 q=-1.0 size=       0KiB time=-00:00:08.58 bitrate=N/A speed=N/A"), Some(0.0));
        assert_eq!(parse_ffmpeg_time("size=       0KiB time=N/A bitrate=N/A speed=N/A"), None);
        assert_eq!(parse_ffmpeg_time("[download] Destination: a.mp4"), None);
    }

}
