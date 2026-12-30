// URL checks for yt-dlp: `assert_valid_url` and `with_yt_dlp_url_arg`.
//
// Threat model (callers: `download/metadata_service.rs`, `download/process_supervisor.rs`):
// a URL string ultimately
// becomes an argument to the `yt-dlp` child process (spawned directly, no
// shell). `yt-dlp` uses a standard CLI arg parser: any argument that starts
// with `-` is interpreted as a flag, not a positional URL argument. If an
// attacker can get a URL-shaped value that actually starts with `-` (or is
// simply an arbitrary flag string) passed through to `yt-dlp`, they can
// inject arbitrary yt-dlp flags (e.g. `--exec`) — this is CLI *argument
// injection*, not shell injection (there's no shell here). `assert_valid_url`
// defends against this in two independent ways: (1) a `-`-prefix check that
// rejects anything that could be mistaken for a flag, and (2) restricting
// the scheme to `http`/`https` after confirming the value is a
// structurally-valid URL at all (rejecting garbage/malformed strings, not
// just wrong schemes). `with_yt_dlp_url_arg` adds a second, independent layer of
// defense-in-depth on top of that: even if a validated URL were somehow
// still flag-shaped, prefixing it with a literal `--` argument tells
// `yt-dlp`'s arg parser to stop treating subsequent tokens as flags at all.
//
// Both functions are pure — no I/O, no global state.

use url::Url;

/// Checks a URL before it reaches yt-dlp.
///
/// Checks, in order:
/// 1. non-empty after trimming
/// 2. does not start with `-` — the argument-injection defense.
///    Checked on the *trimmed* string, *before* any URL parsing is
///    attempted, so a value like `-https://evil.com` is rejected here even
///    though it superficially resembles a URL with a valid scheme — the
///    leading `-` alone is disqualifying, independent of what follows it.
/// 3. must parse as a structurally valid URL — rejects garbage
///    strings like `"not a url"`, not just wrong schemes.
/// 4. scheme must be `http` or `https`, case-insensitively.
///
/// On success, returns the parsed/normalized URL's string form rather than just `()`, which callers
/// (`with_yt_dlp_url_arg`, `metadata_service.rs`) use as the "safe" URL to pass onward, and which may differ
/// from the raw input (e.g. leading/trailing whitespace trimmed, or WHATWG URL serialization normalization
/// applied).
pub fn assert_valid_url(raw_url: &str) -> Result<String, String> {
    // 1. non-empty after trimming
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("Invalid URL: URL must not be empty.".to_string());
    }

    // 2. argument-injection defense: reject anything flag-shaped, checked
    // before URL parsing
    if trimmed.starts_with('-') {
        return Err("Invalid URL: URL must not start with '-'.".to_string());
    }

    // 3. must be a structurally valid URL
    let parsed = Url::parse(trimmed).map_err(|_| "Invalid URL: malformed URL.".to_string())?;

    // 4. scheme allowlist, case-insensitive. `url::Url` already
    // lowercases the scheme during parsing (WHATWG URL spec), but this is
    // compared case-insensitively regardless rather than relying on that
    // implementation detail.
    let scheme = parsed.scheme().to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return Err(format!(
            "Invalid URL protocol: only http and https are allowed (received '{}:').",
            parsed.scheme()
        ));
    }

    Ok(parsed.to_string())
}

/// Returns `[...args, "--", safe_url]`.
///
/// Pure, non-mutating: takes an immutable slice and returns a *new*
/// `Vec`, rather than mutating `args` in place. Propagates
/// `assert_valid_url`'s error to the caller.
pub fn with_yt_dlp_url_arg(args: &[String], raw_url: &str) -> Result<Vec<String>, String> {
    let safe_url = assert_valid_url(raw_url)?;

    let mut out = Vec::with_capacity(args.len() + 2);
    out.extend_from_slice(args);
    out.push("--".to_string());
    out.push(safe_url);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    // ---- basic cases ----

    #[test]
    fn accepts_valid_https_url() {
        let result = assert_valid_url("https://youtube.com/watch?v=dQw4w9WgXcQ");
        assert!(result.is_ok());
    }

    #[test]
    fn rejects_ftp_scheme() {
        let result = assert_valid_url("ftp://example.com/file");
        assert!(result.is_err());
    }

    #[test]
    fn rejects_flag_impersonating_strings() {
        assert!(assert_valid_url("-rf /").is_err());
        assert!(assert_valid_url("-rf").is_err());
        assert!(assert_valid_url("--exec").is_err());
    }

    #[test]
    fn with_yt_dlp_url_arg_output_contains_separator() {
        let args = vec!["--dump-json".to_string(), "--no-playlist".to_string()];
        let result = with_yt_dlp_url_arg(&args, "https://youtube.com/watch?v=abc").unwrap();
        assert!(result.contains(&"--".to_string()));
    }

    // ---- additional coverage ----

    #[test]
    fn accepts_valid_http_url() {
        // Verify from source: both "http:" and "https:"
        // are allowed, not just "https:".
        let result = assert_valid_url("http://example.com/video");
        assert!(result.is_ok());
    }

    #[test]
    fn rejects_malformed_non_url_string() {
        let result = assert_valid_url("not a url");
        assert!(result.is_err());
    }

    #[test]
    fn rejects_empty_string() {
        let result = assert_valid_url("");
        assert!(result.is_err());
    }

    #[test]
    fn rejects_whitespace_only_string() {
        // Trimmed before the empty check, so a whitespace-only
        // string is indistinguishable from an empty one.
        let result = assert_valid_url("   ");
        assert!(result.is_err());
    }

    #[test]
    fn rejects_url_looking_string_with_leading_dash() {
        // The flag-injection check is checked on the raw
        // (trimmed) string BEFORE URL parsing, so a value that starts with
        // "-" is rejected even though everything after the "-" looks like a
        // perfectly valid https URL.
        let result = assert_valid_url("-https://evil.com");
        assert!(result.is_err());
    }

    #[test]
    fn with_yt_dlp_url_arg_inserts_separator_as_own_element_immediately_before_url() {
        // Exact output shape: "--" must
        // be its own array element, immediately preceding the (safe) URL —
        // not concatenated into it, not placed elsewhere, and the original
        // args must be preserved unchanged and in order ahead of it.
        let args = vec!["--get-title".to_string(), "--get-uploader".to_string()];
        let result = with_yt_dlp_url_arg(&args, "https://youtube.com/watch?v=abc").unwrap();
        assert_eq!(
            result,
            vec![
                "--get-title".to_string(),
                "--get-uploader".to_string(),
                "--".to_string(),
                "https://youtube.com/watch?v=abc".to_string(),
            ]
        );
    }

    #[test]
    fn with_yt_dlp_url_arg_propagates_validation_error() {
        // assert_valid_url's error comes out of
        // with_yt_dlp_url_arg — it does not swallow or convert the error.
        let args = vec!["--dump-json".to_string()];
        let result = with_yt_dlp_url_arg(&args, "ftp://example.com");
        assert!(result.is_err());
    }

    #[test]
    fn with_yt_dlp_url_arg_works_with_empty_args_list() {
        // Note: "https://example.com" (empty path) round-trips through
        // WHATWG URL normalization as "https://example.com/" (trailing
        // slash added) — standard WHATWG behavior, not a Rust-specific quirk.
        let args: Vec<String> = vec![];
        let result = with_yt_dlp_url_arg(&args, "https://example.com").unwrap();
        assert_eq!(
            result,
            vec!["--".to_string(), "https://example.com/".to_string()]
        );
    }

    #[test]
    fn scheme_check_is_case_insensitive() {
        // A mixed-case scheme is
        // still accepted if it's http/https once lowercased.
        let result = assert_valid_url("HTTPS://example.com");
        assert!(result.is_ok());
    }

    #[test]
    fn rejects_other_disallowed_schemes() {
        // Beyond ftp: file:// and javascript: are also not http/https.
        assert!(assert_valid_url("file:///etc/passwd").is_err());
        assert!(assert_valid_url("javascript:alert(1)").is_err());
    }
}
