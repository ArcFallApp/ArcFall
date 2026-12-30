// External-link policy: which URLs may be opened in the user's system browser
// (`assert_allowed_external_url`), with its trusted-domain list.
//
// This is a DIFFERENT, stricter policy than `url_policy.rs`'s
// `assert_valid_url`: that one gates URLs handed to the
// `yt-dlp` child process and allows both `http:`/`https:`; this one gates
// URLs opened in the system browser and allows `https:` ONLY
// — an attacker-controlled URL slipping past this check is a
// phishing risk, not a CLI-argument-injection risk, hence the tighter
// scheme allowlist and the domain allowlist on top of it.
//
// Used by `window/external_links.rs` (every webview's `window.open`).
// `default_trusted_external_domains` is test-only.

use url::Url;

/// The built-in trusted domains.
const DEFAULT_TRUSTED_EXTERNAL_DOMAINS: &[&str] =
    &["youtube.com", "youtu.be", "soundcloud.com", "vimeo.com", "tiktok.com"];

/// Returns the 5 built-in trusted domains as owned `String`s,
/// with no env-var extension applied. Callers that want the
/// env-extended list go through `load_trusted_external_domains` (or, in
/// tests, `merge_trusted_domains` directly) instead.
#[cfg(test)]
pub fn default_trusted_external_domains() -> Vec<String> {
    DEFAULT_TRUSTED_EXTERNAL_DOMAINS
        .iter()
        .map(|s| s.to_string())
        .collect()
}

/// The built-in domains plus `extra`. Pure — takes the already-parsed extra
/// entries as a parameter rather than reading `std::env` itself. Entries are
/// deduplicated while preserving first-seen order.
pub fn merge_trusted_domains(extra: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for d in DEFAULT_TRUSTED_EXTERNAL_DOMAINS
        .iter()
        .map(|s| s.to_string())
        .chain(extra.iter().cloned())
    {
        if !out.contains(&d) {
            out.push(d);
        }
    }
    out
}

/// Parses the extra-domains env var: comma-separated, trimmed, lowercased, blanks dropped.
/// Takes the raw value as a parameter (`None` = unset) rather than reading `std::env` itself, keeping this a pure,
/// directly-testable function — see `load_trusted_external_domains` for the
/// one place this crate actually reads the env var.
pub fn parse_env_trusted_domains(raw: Option<&str>) -> Vec<String> {
    raw.unwrap_or("")
        .split(',')
        .map(|entry| entry.trim().to_lowercase())
        .filter(|entry| !entry.is_empty())
        .collect()
}

/// The full trusted-domain list, including the env-var read
/// (`ARCFALL_EXTERNAL_TRUSTED_DOMAINS`). This is the one place in
/// this module that performs I/O; real callers (Tauri command handlers)
/// call this once to build the list to pass into
/// `assert_allowed_external_url`. Tests exercise the pure halves
/// (`merge_trusted_domains`, `parse_env_trusted_domains`) and
/// `assert_allowed_external_url` directly with hand-built lists instead of
/// mutating process env.
pub fn load_trusted_external_domains() -> Vec<String> {
    let raw = std::env::var("ARCFALL_EXTERNAL_TRUSTED_DOMAINS").ok();
    merge_trusted_domains(&parse_env_trusted_domains(raw.as_deref()))
}

/// Whether `hostname` is a trusted domain or a subdomain of one.
///
/// Matching is exact-or-dot-boundary-suffix, NOT a naive substring/suffix
/// check: `evilyoutube.com` does not match `youtube.com` (no `.` boundary
/// before `youtube.com`), and `youtube.com.evil.com` does not match either
/// (its actual suffix is `.evil.com`, not `.youtube.com`).
pub fn is_trusted_external_domain(hostname: &str, trusted_domains: &[String]) -> bool {
    let normalized = hostname.trim().to_lowercase();
    if normalized.is_empty() {
        return false;
    }
    trusted_domains
        .iter()
        .any(|domain| normalized == *domain || normalized.ends_with(&format!(".{domain}")))
}

/// Checks a URL before it is opened in the system browser.
///
/// `trusted_domains: &[String]` is an explicit parameter (dependency
/// injection) rather than pulled from a hidden global/env read inside this
/// function — keeps the check itself pure/no-I/O.
/// Real callers pass `load_trusted_external_domains()`'s result (or a
/// cached copy of it); tests pass hand-built lists.
///
/// Checks, in order:
/// 1. non-empty after trimming
/// 2. must parse as a structurally valid URL
/// 3. scheme must be `https:` — and ONLY `https:`, unlike
///    `url_policy.rs::assert_valid_url`'s http-or-https
/// 4. hostname must match the trusted-domain allowlist
///
/// On success, returns the parsed/normalized URL's string form, like `url_policy.rs::assert_valid_url`'s same
/// choice.
pub fn assert_allowed_external_url(
    url: &str,
    trusted_domains: &[String],
) -> Result<String, String> {
    // 1. non-empty after trimming
    let candidate = url.trim();
    if candidate.is_empty() {
        return Err("External URL must not be empty.".to_string());
    }

    // 2. must be a structurally valid URL
    let parsed = Url::parse(candidate).map_err(|_| "External URL is malformed.".to_string())?;

    // 3. https-only scheme allowlist
    if parsed.scheme() != "https" {
        return Err(format!(
            "External URL protocol '{}:' is not allowed.",
            parsed.scheme()
        ));
    }

    // 4. hostname must be on the trusted-domain allowlist
    let hostname = parsed.host_str().unwrap_or("");
    if !is_trusted_external_domain(hostname, trusted_domains) {
        return Err(format!(
            "External URL domain '{hostname}' is not allowlisted."
        ));
    }

    Ok(parsed.to_string())
}

/// The only github.com pages the manual-install guide may open. github.com as a whole is NOT
/// trusted; these three official release pages are allowed by exact match.
pub const INSTALL_GUIDE_URLS: [&str; 3] = [
    "https://github.com/yt-dlp/yt-dlp/releases/latest",
    "https://github.com/denoland/deno/releases/latest",
    "https://github.com/yt-dlp/FFmpeg-Builds/releases/latest",
];

/// `true` only when `url` parses to exactly one of `INSTALL_GUIDE_URLS`: https, host
/// github.com, the exact path, no query, no fragment, no userinfo, default port. Nothing is
/// normalised beyond what `Url::parse` does (a trailing slash is a different path).
pub fn is_install_guide_url(url: &str) -> bool {
    let Ok(parsed) = Url::parse(url) else {
        return false;
    };
    // Comparing the serialised form covers scheme, host, port, path, query (including an
    // empty `?`), fragment and userinfo at once.
    INSTALL_GUIDE_URLS.contains(&parsed.as_str())
}

/// `https://github.com/ArcFallApp/ArcFall/releases/tag/v<major>.<minor>.<patch>` and nothing
/// else: the "All release notes" link of the update window.
pub fn is_app_release_notes_url(url: &str) -> bool {
    let Ok(parsed) = Url::parse(url) else {
        return false;
    };
    let Some(version) = parsed.as_str().strip_prefix("https://github.com/ArcFallApp/ArcFall/releases/tag/v") else {
        return false;
    };
    let parts: Vec<&str> = version.split('.').collect();
    parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}

/// ArcFall's own pages the app links to: the project page, the new-issue chooser ("Idea or
/// bug?"), all releases (What's new) and the author's profile (the credit line). Exact match only,
/// like `INSTALL_GUIDE_URLS`: github.com as a whole stays untrusted.
pub const APP_PROJECT_URLS: [&str; 4] = [
    "https://github.com/ArcFallApp/ArcFall",
    "https://github.com/ArcFallApp/ArcFall/issues/new/choose",
    "https://github.com/ArcFallApp/ArcFall/releases",
    "https://github.com/mergenworks",
];

/// `true` only when `url` parses to exactly one of `APP_PROJECT_URLS`.
pub fn is_app_project_url(url: &str) -> bool {
    Url::parse(url).is_ok_and(|parsed| APP_PROJECT_URLS.contains(&parsed.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_project_pages_are_allowed_exactly() {
        for url in APP_PROJECT_URLS {
            assert!(is_app_project_url(url), "{url}");
        }
        for url in [
            "http://github.com/ArcFallApp/ArcFall",
            "https://github.com/ArcFallApp/ArcFall/",
            "https://github.com/ArcFallApp/ArcFall?x=1",
            "https://github.com/ArcFallApp/ArcFall#a",
            "https://github.com/ArcFallApp/ArcFall/issues",
            "https://github.com/ArcFallApp/ArcFall/releases/../settings",
            "https://github.com/mergenworks/other",
            "https://github.com/Other",
            "https://user@github.com/mergenworks",
            "https://github.com:444/mergenworks",
            "https://github.com.evil.com/mergenworks",
        ] {
            assert!(!is_app_project_url(url), "{url}");
        }
    }

    #[test]
    fn app_release_notes_page_is_allowed_exactly() {
        assert!(is_app_release_notes_url("https://github.com/ArcFallApp/ArcFall/releases/tag/v1.0.1"));
        assert!(is_app_release_notes_url("https://github.com/ArcFallApp/ArcFall/releases/tag/v12.30.4"));
        for url in [
            "http://github.com/ArcFallApp/ArcFall/releases/tag/v1.0.1",
            "https://github.com/ArcFallApp/ArcFall/releases/tag/v1.0.1?x=1",
            "https://github.com/ArcFallApp/ArcFall/releases/tag/v1.0.1#a",
            "https://github.com/ArcFallApp/ArcFall/releases/tag/v1.0.1/",
            "https://github.com/ArcFallApp/ArcFall/releases/tag/v1.0",
            "https://github.com/ArcFallApp/ArcFall/releases/tag/v1.0.1-beta",
            "https://github.com/ArcFallApp/ArcFall/releases/tag/../../evil",
            "https://github.com/Other/ArcFall/releases/tag/v1.0.1",
            "https://user@github.com/ArcFallApp/ArcFall/releases/tag/v1.0.1",
            "https://github.com:444/ArcFallApp/ArcFall/releases/tag/v1.0.1",
            "https://github.com.evil.com/ArcFallApp/ArcFall/releases/tag/v1.0.1",
        ] {
            assert!(!is_app_release_notes_url(url), "{url}");
        }
    }

    // ---- basic cases ----

    #[test]
    fn accepts_https_youtube_com() {
        let domains = default_trusted_external_domains();
        let result = assert_allowed_external_url("https://youtube.com/watch?v=abc", &domains);
        assert!(result.is_ok());
    }

    #[test]
    fn rejects_http_scheme_for_youtube() {
        // Only `https:` is accepted, unlike url_policy.rs's
        // assert_valid_url which allows both http/https.
        let domains = default_trusted_external_domains();
        let result = assert_allowed_external_url("http://youtube.com/watch?v=abc", &domains);
        assert!(result.is_err());
    }

    #[test]
    fn rejects_untrusted_domain_evil_com() {
        let domains = default_trusted_external_domains();
        let result = assert_allowed_external_url("https://evil.com/phish", &domains);
        assert!(result.is_err());
    }

    #[test]
    fn accepts_subdomain_m_youtube_com() {
        // A real subdomain (dot boundary) is trusted.
        let domains = default_trusted_external_domains();
        let result = assert_allowed_external_url("https://m.youtube.com/watch?v=abc", &domains);
        assert!(result.is_ok());
    }

    // ---- suffix-bypass attacks: matching must NOT be naive substring/suffix ----

    #[test]
    fn rejects_suffix_bypass_evilyoutube_com() {
        // "evilyoutube.com" is neither == "youtube.com" nor ends with
        // ".youtube.com" — a naive `.ends_with("youtube.com")` (no dot
        // boundary) would wrongly accept this.
        let domains = default_trusted_external_domains();
        let result = assert_allowed_external_url("https://evilyoutube.com/watch", &domains);
        assert!(result.is_err());
    }

    #[test]
    fn rejects_suffix_bypass_youtube_com_dot_evil_com() {
        // "youtube.com.evil.com" ends with ".evil.com", not
        // ".youtube.com" — must be rejected.
        let domains = default_trusted_external_domains();
        let result =
            assert_allowed_external_url("https://youtube.com.evil.com/watch", &domains);
        assert!(result.is_err());
    }

    // ---- the other 4 default trusted domains ----

    #[test]
    fn accepts_youtu_be() {
        let domains = default_trusted_external_domains();
        let result = assert_allowed_external_url("https://youtu.be/abc123", &domains);
        assert!(result.is_ok());
    }

    #[test]
    fn accepts_soundcloud_com() {
        let domains = default_trusted_external_domains();
        let result = assert_allowed_external_url("https://soundcloud.com/artist/track", &domains);
        assert!(result.is_ok());
    }

    #[test]
    fn accepts_vimeo_com() {
        let domains = default_trusted_external_domains();
        let result = assert_allowed_external_url("https://vimeo.com/12345", &domains);
        assert!(result.is_ok());
    }

    #[test]
    fn accepts_tiktok_com() {
        let domains = default_trusted_external_domains();
        let result = assert_allowed_external_url("https://tiktok.com/@user/video/1", &domains);
        assert!(result.is_ok());
    }

    // ---- env-var extensibility (ARCFALL_EXTERNAL_TRUSTED_DOMAINS) ----

    #[test]
    fn extra_domain_via_merge_makes_previously_rejected_domain_accepted() {
        let domains = default_trusted_external_domains();
        // Baseline: not trusted yet.
        assert!(assert_allowed_external_url("https://example-cdn.org/x", &domains).is_err());

        let extended = merge_trusted_domains(&["example-cdn.org".to_string()]);
        assert!(assert_allowed_external_url("https://example-cdn.org/x", &extended).is_ok());
    }

    #[test]
    fn parse_env_trusted_domains_splits_trims_lowercases_and_filters_blanks() {
        let parsed = parse_env_trusted_domains(Some(" Example.ORG , , foo.bar ,bare.com"));
        assert_eq!(
            parsed,
            vec![
                "example.org".to_string(),
                "foo.bar".to_string(),
                "bare.com".to_string(),
            ]
        );
    }

    #[test]
    fn parse_env_trusted_domains_handles_none_as_empty() {
        assert_eq!(parse_env_trusted_domains(None), Vec::<String>::new());
    }

    #[test]
    fn merge_trusted_domains_dedups_while_preserving_order() {
        // Re-listing an already-default domain must not duplicate it.
        let merged = merge_trusted_domains(&["youtube.com".to_string(), "example.org".to_string()]);
        let count = merged.iter().filter(|d| *d == "youtube.com").count();
        assert_eq!(count, 1);
        assert!(merged.contains(&"example.org".to_string()));
    }

    // ---- additional coverage ----

    #[test]
    fn rejects_malformed_url() {
        let domains = default_trusted_external_domains();
        let result = assert_allowed_external_url("not a url", &domains);
        assert!(result.is_err());
    }

    #[test]
    fn rejects_empty_string() {
        let domains = default_trusted_external_domains();
        let result = assert_allowed_external_url("", &domains);
        assert!(result.is_err());
    }

    #[test]
    fn rejects_whitespace_only_string() {
        let domains = default_trusted_external_domains();
        let result = assert_allowed_external_url("   ", &domains);
        assert!(result.is_err());
    }

    #[test]
    fn returns_normalized_url_string_on_success() {
        let domains = default_trusted_external_domains();
        let result = assert_allowed_external_url("https://youtube.com/watch?v=abc", &domains);
        assert_eq!(result, Ok("https://youtube.com/watch?v=abc".to_string()));
    }

    #[test]
    fn domain_matching_is_case_insensitive_on_the_hostname_side() {
        // is_trusted_external_domain lowercases its *hostname* input defensively before comparing.
        // Note it does NOT re-lowercase `trusted_domains` entries at
        // comparison time — the list
        // is only ever lowercase because of how it's *constructed*
        // (literal-lowercase defaults + lowercased env entries).
        // So this test exercises `is_trusted_external_domain`
        // directly with a mixed-case hostname against an
        // already-lowercase domain list, which is the real shape of the
        // guarantee.
        let domains = vec!["youtube.com".to_string()];
        assert!(is_trusted_external_domain("YouTube.COM", &domains));
        assert!(is_trusted_external_domain("M.YouTube.com", &domains));
    }

    // ---- manual-install guide links (exact match only) ----

    #[test]
    fn install_guide_urls_are_allowed_exactly() {
        for url in INSTALL_GUIDE_URLS {
            assert!(is_install_guide_url(url), "{url}");
        }
    }

    #[test]
    fn other_github_paths_stay_blocked() {
        for url in [
            "https://github.com/yt-dlp/yt-dlp",
            "https://github.com/yt-dlp/yt-dlp/releases/latest?x=1",
            "https://github.com/yt-dlp/yt-dlp/releases/latest#frag",
            "https://github.com/yt-dlp/yt-dlp/releases/latest/",
            "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe",
            "http://github.com/yt-dlp/yt-dlp/releases/latest",
            "https://user@github.com/yt-dlp/yt-dlp/releases/latest",
            "https://github.com:8443/yt-dlp/yt-dlp/releases/latest",
            "https://github.com.evil.com/yt-dlp/yt-dlp/releases/latest",
            "not a url",
        ] {
            assert!(!is_install_guide_url(url), "{url}");
        }
    }

    #[test]
    fn rejects_other_disallowed_schemes() {
        let domains = default_trusted_external_domains();
        assert!(assert_allowed_external_url("ftp://youtube.com/file", &domains).is_err());
        assert!(assert_allowed_external_url("javascript:alert(1)", &domains).is_err());
    }
}
