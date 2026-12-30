//! Detached log window.
//!
//! Each `log:openWindow` call opens a NEW window (never reusing one), so labels are `log-<n>` from a
//! process-wide counter. The window loads the same frontend at `#/log/<encodeURIComponent(id)>`.

use std::sync::atomic::{AtomicU64, Ordering};

pub const LOG_WINDOW_LABEL_PREFIX: &str = "log-";

/// 1000x500, min 1000x500, frameless, `#121011` background, hidden until loaded.
pub const LOG_WINDOW_WIDTH: f64 = 1000.0;
pub const LOG_WINDOW_HEIGHT: f64 = 500.0;

static NEXT_LOG_WINDOW: AtomicU64 = AtomicU64::new(1);

pub fn is_log_window_label(label: &str) -> bool {
    label
        .strip_prefix(LOG_WINDOW_LABEL_PREFIX)
        .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()))
}

pub fn next_log_window_label() -> String {
    format!("{LOG_WINDOW_LABEL_PREFIX}{}", NEXT_LOG_WINDOW.fetch_add(1, Ordering::Relaxed))
}

/// Same as `encodeURIComponent`: everything except `A-Z a-z 0-9 - _ . ! ~ * ' ( )` is percent-encoded
/// as UTF-8 bytes.
pub fn encode_uri_component(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        let unreserved = byte.is_ascii_alphanumeric()
            || matches!(byte, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')');
        if unreserved {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// The app-relative URL the log window loads (`#/log/<encoded id>`).
pub fn log_window_path(download_id: &str) -> String {
    format!("index.html#/log/{}", encode_uri_component(download_id))
}

/// `log:openWindow`'s payload check. The bridge already unwraps `payload.id`; an empty id is refused.
pub fn normalize_log_window_id(id: Option<&str>) -> Option<String> {
    id.filter(|id| !id.is_empty()).map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_like_js_encode_uri_component() {
        assert_eq!(encode_uri_component("abc-123_x.y"), "abc-123_x.y");
        assert_eq!(encode_uri_component("a b/c?d#e&f"), "a%20b%2Fc%3Fd%23e%26f");
        assert_eq!(encode_uri_component("!~*'()"), "!~*'()");
        assert_eq!(encode_uri_component("ş"), "%C5%9F");
        assert_eq!(encode_uri_component("%"), "%25");
    }

    #[test]
    fn log_window_path_uses_the_hash_route() {
        assert_eq!(log_window_path("dl 1"), "index.html#/log/dl%201");
        assert_eq!(
            log_window_path("6f1c0d2e-aaaa-4bbb-8ccc-123456789abc"),
            "index.html#/log/6f1c0d2e-aaaa-4bbb-8ccc-123456789abc"
        );
    }

    #[test]
    fn labels_are_unique_and_recognised() {
        let first = next_log_window_label();
        let second = next_log_window_label();
        assert_ne!(first, second);
        assert!(is_log_window_label(&first));
        assert!(is_log_window_label(&second));
    }

    #[test]
    fn other_labels_are_not_log_windows() {
        assert!(!is_log_window_label("main"));
        assert!(!is_log_window_label("log"));
        assert!(!is_log_window_label("log-"));
        assert!(!is_log_window_label("log-x"));
        assert!(!is_log_window_label("catalog-1"));
    }

    #[test]
    fn empty_or_missing_id_is_refused() {
        assert_eq!(normalize_log_window_id(None), None);
        assert_eq!(normalize_log_window_id(Some("")), None);
        assert_eq!(normalize_log_window_id(Some("abc")), Some("abc".to_string()));
    }
}
