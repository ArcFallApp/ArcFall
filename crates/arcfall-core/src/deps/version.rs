//! Version parsing and freshness rules for the managed tools.

use std::time::{SystemTime, UNIX_EPOCH};

pub const YTDLP_MAX_AGE_DAYS: i64 = 60;
pub const DENO_MIN: (u64, u64, u64) = (2, 3, 0);

/// Days since 1970-01-01 for a proleptic Gregorian date (Howard Hinnant).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Days since the epoch of the `YYYY.MM.DD` prefix of a yt-dlp version.
pub fn parse_ytdlp_date(version: &str) -> Option<i64> {
    let mut parts = version.trim().split('.');
    let y: i64 = parts.next()?.parse().ok()?;
    let m: i64 = parts.next()?.parse().ok()?;
    let d: i64 = parts.next()?.parse().ok()?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    Some(days_from_civil(y, m, d))
}

/// Parses `deno 2.9.9 (stable, ...)` into its version triple.
pub fn parse_deno_version(stdout: &str) -> Option<(u64, u64, u64)> {
    let rest = stdout.lines().next()?.trim().strip_prefix("deno ")?;
    let mut nums = rest.split_whitespace().next()?.split('.');
    let major = nums.next()?.parse().ok()?;
    let minor = nums.next()?.parse().ok()?;
    let patch = nums.next()?.parse().ok()?;
    Some((major, minor, patch))
}

pub fn today_days() -> i64 {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    (secs / 86_400) as i64
}

/// Unparsable versions are never reported as outdated.
pub fn ytdlp_is_outdated(version: &str, today: i64) -> bool {
    parse_ytdlp_date(version).is_some_and(|date| today - date > YTDLP_MAX_AGE_DAYS)
}

pub fn deno_is_outdated(version: (u64, u64, u64)) -> bool {
    version < DENO_MIN
}

pub fn ytdlp_is_newer(candidate: &str, current: &str) -> bool {
    match (parse_ytdlp_date(candidate), parse_ytdlp_date(current)) {
        (Some(c), Some(cur)) => c > cur,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_release_nightly_and_pip_versions() {
        let d = parse_ytdlp_date("2026.12.06").unwrap();
        assert_eq!(parse_ytdlp_date("2026.12.06.232355"), Some(d));
        assert_eq!(parse_ytdlp_date("2026.12.6"), Some(d));
        assert_eq!(parse_ytdlp_date("2026.12.07").unwrap() - d, 1);
        assert_eq!(parse_ytdlp_date("1970.01.01"), Some(0));
        assert_eq!(parse_ytdlp_date("garbage"), None);
        assert_eq!(parse_ytdlp_date("2026.13.01"), None);
    }

    #[test]
    fn ytdlp_outdated_after_60_days_only() {
        let d = parse_ytdlp_date("2026.10.01").unwrap();
        assert!(!ytdlp_is_outdated("2026.10.01", d + 60));
        assert!(ytdlp_is_outdated("2026.10.01", d + 61));
        assert!(!ytdlp_is_outdated("unknown", d + 1000));
    }

    #[test]
    fn parses_deno_version_line() {
        assert_eq!(
            parse_deno_version("deno 2.9.9 (stable, release, x86_64-pc-windows-msvc)\nv8 14.0\ntypescript 5.9"),
            Some((2, 9, 9))
        );
        assert_eq!(parse_deno_version("node v20"), None);
    }

    #[test]
    fn deno_below_2_3_is_outdated() {
        assert!(deno_is_outdated((2, 2, 9)));
        assert!(deno_is_outdated((1, 46, 0)));
        assert!(!deno_is_outdated((2, 3, 0)));
    }

    #[test]
    fn ytdlp_newer_compares_dates() {
        assert!(ytdlp_is_newer("2026.12.06", "2026.11.30"));
        assert!(!ytdlp_is_newer("2026.12.06", "2026.12.06"));
        assert!(!ytdlp_is_newer("x", "2026.12.06"));
    }

    #[test]
    fn today_is_after_2026() {
        assert!(today_days() > parse_ytdlp_date("2026.01.01").unwrap());
    }
}
