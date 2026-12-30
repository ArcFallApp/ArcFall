//! A 1000 ms clipboard poller that reports newly
//! copied whitelisted media URLs to the main window as `clipboard:url`.
//!
//! The decision logic (`extract_whitelisted_url`, `WatcherState`) is pure and unit-tested; the
//! runtime part (`ClipboardService`) only wires it to the clipboard plugin, a tokio interval, the
//! main window's events and the tray checkbox.

/// `CLIPBOARD_WHITELIST`.
pub const CLIPBOARD_WHITELIST: [&str; 5] = ["youtube.com", "youtu.be", "soundcloud.com", "vimeo.com", "tiktok.com"];

pub fn default_whitelist() -> Vec<String> {
    CLIPBOARD_WHITELIST.iter().map(|d| d.to_string()).collect()
}

/// Scans whitespace-separated tokens from the LAST to the first and returns the first one that parses as a
/// URL whose host is a whitelisted domain or a subdomain of one, normalized by `Url::to_string` (lowercased
/// host, bare origin gains `/`).
pub fn extract_whitelisted_url(text: &str, whitelist: &[String]) -> Option<String> {
    text.split_whitespace().rev().find_map(|candidate| {
        let parsed = url::Url::parse(candidate).ok()?;
        let host = parsed.host_str()?.to_ascii_lowercase();
        let ok = whitelist
            .iter()
            .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")));
        ok.then(|| parsed.to_string())
    })
}

/// The poller's state: on/off, the last text and URL seen, and the whitelist captured when
/// watching started.
#[derive(Debug, Default)]
pub struct WatcherState {
    enabled: bool,
    last_text: String,
    last_url: String,
    whitelist: Vec<String>,
}

impl WatcherState {
    pub fn is_enabled(&self) -> bool {
        self.enabled
    }

    /// Whatever is already on the clipboard when watching starts is the
    /// baseline and is never reported.
    pub fn enable(&mut self, baseline: Option<String>, whitelist: Vec<String>) {
        self.enabled = true;
        let baseline = baseline.unwrap_or_default();
        self.last_url = extract_whitelisted_url(&baseline, &whitelist).unwrap_or_default();
        self.last_text = baseline;
        self.whitelist = whitelist;
    }

    /// Stops watching and forgets the last text and URL.
    pub fn disable(&mut self) {
        self.enabled = false;
        self.last_text.clear();
        self.last_url.clear();
    }

    /// One poll tick: returns the URL to report, if any.
    pub fn poll(&mut self, text: Option<String>) -> Option<String> {
        if !self.enabled {
            return None;
        }
        let text = text.filter(|t| !t.is_empty())?;
        if text == self.last_text {
            return None;
        }
        let next = extract_whitelisted_url(&text, &self.whitelist);
        self.last_text = text;
        let next = next?;
        if next == self.last_url {
            return None;
        }
        self.last_url = next.clone();
        Some(next)
    }
}

// ---- runtime -----------------------------------------------------------------------------------

use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_clipboard_manager::ClipboardExt;

use crate::services::store_service::{StoreService, CLIPBOARD_WATCH_KEY};
use crate::window::show_once::MAIN_WINDOW_LABEL;
use std::sync::Arc;

/// Remembers the watcher state (user request 2026-12-09), whichever side — UI or tray — changed it.
fn persist_watch_state(app: &AppHandle, enabled: bool) {
    let Some(store) = app.try_state::<Arc<StoreService>>() else { return };
    let _write = store.write_lock();
    let mut data = store.read();
    if !data.is_object() {
        data = serde_json::json!({});
    }
    data[CLIPBOARD_WATCH_KEY] = serde_json::json!(enabled);
    let _ = store.write(&data);
}

/// Managed state: the watcher plus the running poll task.
#[derive(Default)]
pub struct ClipboardService {
    state: Mutex<WatcherState>,
    task: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}

fn read_text(app: &AppHandle) -> Option<String> {
    app.clipboard().read_text().ok()
}

impl ClipboardService {
    pub fn is_enabled(&self) -> bool {
        self.state.lock().map(|s| s.is_enabled()).unwrap_or(false)
    }

    /// The clipboard text for `clipboard:readText`; `None` when empty.
    pub fn read_clipboard_text(app: &AppHandle) -> Option<String> {
        read_text(app).filter(|t| !t.is_empty())
    }

    /// Turns watching on or off. Returns the resulting state;
    /// `false` without a main window.
    pub fn set_enabled(&self, app: &AppHandle, enabled: bool, whitelist: Vec<String>) -> bool {
        if app.get_webview_window(MAIN_WINDOW_LABEL).is_none() {
            return false;
        }
        {
            let Ok(mut state) = self.state.lock() else { return false };
            if state.is_enabled() == enabled {
                return enabled;
            }
            if enabled {
                state.enable(read_text(app), whitelist);
            } else {
                state.disable();
            }
        }

        let mut task = self.task.lock().unwrap_or_else(|e| e.into_inner());
        if enabled {
            if task.is_none() {
                *task = Some(spawn_poller(app.clone()));
            }
        } else if let Some(handle) = task.take() {
            handle.abort();
        }
        drop(task);

        persist_watch_state(app, enabled);
        self.broadcast_status(app);
        crate::services::tray_service::update_tray_menu(app, enabled);
        enabled
    }

    /// Turns the watcher back on at startup if it was on when the app last ran.
    pub fn restore(&self, app: &AppHandle) {
        let was_on = app
            .try_state::<Arc<StoreService>>()
            .and_then(|store| store.read().get(CLIPBOARD_WATCH_KEY).and_then(serde_json::Value::as_bool))
            .unwrap_or(false);
        if was_on {
            self.set_enabled(app, true, default_whitelist());
        }
    }

    /// Tells the main window (only) whether background watching is on.
    pub fn broadcast_status(&self, app: &AppHandle) {
        let _ = app.emit_to(MAIN_WINDOW_LABEL, "clipboard:bgEnabled", self.is_enabled());
    }
}

/// The 1000 ms poller. First tick after one interval.
fn spawn_poller(app: AppHandle) -> tauri::async_runtime::JoinHandle<()> {
    tauri::async_runtime::spawn(async move {
        let period = std::time::Duration::from_millis(1000);
        let mut interval = tokio::time::interval_at(tokio::time::Instant::now() + period, period);
        loop {
            interval.tick().await;
            let text = read_text(&app);
            let service = app.state::<ClipboardService>();
            let next = match service.state.lock() {
                Ok(mut state) => state.poll(text),
                Err(_) => None,
            };
            if let Some(url) = next {
                if let Err(err) = app.emit_to(MAIN_WINDOW_LABEL, "clipboard:url", url) {
                    log::warn!("Clipboard watch failed: {err}");
                }
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wl() -> Vec<String> {
        default_whitelist()
    }

    // ---- extract_whitelisted_url ---------------------------------------------------------------

    #[test]
    fn extracts_a_whitelisted_url() {
        assert_eq!(
            extract_whitelisted_url("https://www.youtube.com/watch?v=abc", &wl()),
            Some("https://www.youtube.com/watch?v=abc".to_string())
        );
    }

    #[test]
    fn the_last_matching_token_wins() {
        let text = "first https://youtu.be/one then https://vimeo.com/2 and some words";
        assert_eq!(extract_whitelisted_url(text, &wl()), Some("https://vimeo.com/2".to_string()));
    }

    #[test]
    fn a_later_non_whitelisted_url_does_not_hide_an_earlier_match() {
        let text = "https://youtu.be/one https://example.com/x";
        assert_eq!(extract_whitelisted_url(text, &wl()), Some("https://youtu.be/one".to_string()));
    }

    #[test]
    fn matches_exact_domains_and_subdomains_only() {
        assert!(extract_whitelisted_url("https://m.youtube.com/watch?v=a", &wl()).is_some());
        assert!(extract_whitelisted_url("https://notyoutube.com/watch?v=a", &wl()).is_none());
        assert!(extract_whitelisted_url("https://youtube.com.evil.com/x", &wl()).is_none());
    }

    #[test]
    fn host_matching_is_case_insensitive_and_output_is_normalized() {
        // The host is lowercased.
        assert_eq!(
            extract_whitelisted_url("https://YouTube.COM/watch?v=a", &wl()),
            Some("https://youtube.com/watch?v=a".to_string())
        );
        // A bare origin gains the trailing slash.
        assert_eq!(extract_whitelisted_url("https://vimeo.com", &wl()), Some("https://vimeo.com/".to_string()));
    }

    #[test]
    fn non_urls_and_empty_text_yield_none() {
        assert_eq!(extract_whitelisted_url("", &wl()), None);
        assert_eq!(extract_whitelisted_url("youtube.com/watch?v=a just text", &wl()), None);
        assert_eq!(extract_whitelisted_url("mailto:someone@youtube.com", &wl()), None);
    }

    #[test]
    fn tokens_are_split_on_any_whitespace() {
        assert_eq!(
            extract_whitelisted_url("line one\n\thttps://tiktok.com/@a/video/1\r\n", &wl()),
            Some("https://tiktok.com/@a/video/1".to_string())
        );
    }

    #[test]
    fn a_custom_whitelist_replaces_the_default() {
        let custom = vec!["example.org".to_string()];
        assert!(extract_whitelisted_url("https://youtube.com/watch?v=a", &custom).is_none());
        assert!(extract_whitelisted_url("https://cdn.example.org/v", &custom).is_some());
    }

    // ---- WatcherState --------------------------------------------------------------------------

    #[test]
    fn the_baseline_clipboard_content_is_never_reported() {
        let mut s = WatcherState::default();
        s.enable(Some("https://youtu.be/already".into()), wl());
        assert_eq!(s.poll(Some("https://youtu.be/already".into())), None);
    }

    #[test]
    fn a_newly_copied_url_is_reported_once() {
        let mut s = WatcherState::default();
        s.enable(Some("nothing".into()), wl());
        assert_eq!(s.poll(Some("https://youtu.be/new".into())), Some("https://youtu.be/new".to_string()));
        assert_eq!(s.poll(Some("https://youtu.be/new".into())), None, "same text");
        assert_eq!(s.poll(Some("look: https://youtu.be/new".into())), None, "different text, same url");
    }

    #[test]
    fn non_matching_text_still_updates_the_last_text() {
        let mut s = WatcherState::default();
        s.enable(None, wl());
        assert_eq!(s.poll(Some("https://youtu.be/a".into())), Some("https://youtu.be/a".to_string()));
        assert_eq!(s.poll(Some("plain text".into())), None);
        // Copying the same URL again after other text is still the same last URL → not re-reported.
        assert_eq!(s.poll(Some("https://youtu.be/a".into())), None);
        assert_eq!(s.poll(Some("https://youtu.be/b".into())), Some("https://youtu.be/b".to_string()));
    }

    #[test]
    fn empty_or_unreadable_clipboard_is_ignored() {
        let mut s = WatcherState::default();
        s.enable(None, wl());
        assert_eq!(s.poll(None), None);
        assert_eq!(s.poll(Some(String::new())), None);
    }

    #[test]
    fn disabling_stops_reporting_and_resets_the_baseline() {
        let mut s = WatcherState::default();
        s.enable(None, wl());
        assert_eq!(s.poll(Some("https://youtu.be/a".into())), Some("https://youtu.be/a".to_string()));
        s.disable();
        assert!(!s.is_enabled());
        assert_eq!(s.poll(Some("https://youtu.be/z".into())), None);
        // Re-enabling with a fresh baseline: the clipboard's current URL is the new baseline.
        s.enable(Some("https://youtu.be/z".into()), wl());
        assert_eq!(s.poll(Some("https://youtu.be/z".into())), None);
        assert_eq!(s.poll(Some("https://youtu.be/a".into())), Some("https://youtu.be/a".to_string()));
    }
}
