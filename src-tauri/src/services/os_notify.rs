// Windows notifications for finished and failed downloads (Ayarlar ekranı: "Windows bildirimleri").
// Sent from Rust only: the webview has no notification permission.

use serde_json::Value;
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::download::manager::{DownloadEvent, DownloadManagerHandle};
use crate::services::store_service::StoreService;
use crate::settings::store::read_settings;
use crate::window::show_once::MAIN_WINDOW_LABEL;
use std::sync::Arc;

fn text_field<'a>(payload: &'a Value, key: &str) -> Option<&'a str> {
    payload.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty() && *s != "~")
}

/// The notification's title and body for a download event, or `None` for events that get none.
/// The body is the download's title, or its URL while the title is still unknown.
pub fn notification_text(channel: &str, payload: &Value, language: &str) -> Option<(String, String)> {
    let turkish = language == "turkish";
    // A trial made no file and is watched in the terminal view: no notification. A failed trial
    // says so on its error event.
    if payload.get("skipped").and_then(Value::as_str) == Some("dryRun") || payload.get("dryRun") == Some(&Value::Bool(true)) {
        return None;
    }
    // Skipped by the download archive: nothing was downloaded, so it must not say "finished".
    let archived = payload.get("skipped").and_then(Value::as_str) == Some("archive");
    let title = match channel {
        "download:complete" if archived && turkish => "İndirme arşivinde kayıtlı",
        "download:complete" if archived => "Already in the download archive",
        "download:complete" if turkish => "İndirme bitti",
        "download:complete" => "Download finished",
        "download:error" if turkish => "İndirme başarısız",
        "download:error" => "Download failed",
        _ => return None,
    };
    let body = text_field(payload, "title").or_else(|| text_field(payload, "url")).unwrap_or_default();
    Some((title.to_string(), body.to_string()))
}

/// Notify only when the setting is on and the user is not already looking at the main window.
pub fn should_notify(enabled: bool, visible: bool, focused: bool, minimized: bool) -> bool {
    enabled && !(visible && focused && !minimized)
}

/// One notification per run of a download. A failed run sends `download:error` for its `ERROR:`
/// line and again when yt-dlp exits; only the first one notifies. A status of metadata, queued or
/// started begins a new run (a restart or resume), which may notify again. Fed every event, in
/// order, by the event loop.
#[derive(Default)]
pub struct NotifyGate {
    notified: std::collections::HashSet<String>,
}

impl NotifyGate {
    /// Whether this event should go on to `maybe_notify`.
    pub fn admit(&mut self, channel: &str, payload: &Value) -> bool {
        let id = payload.get("id").and_then(Value::as_str);
        match channel {
            "download:complete" | "download:error" => id.map_or(true, |id| self.notified.insert(id.to_string())),
            "download:status" => {
                let new_run = matches!(payload.get("status").and_then(Value::as_str), Some("metadata" | "queued" | "started"));
                if let (true, Some(id)) = (new_run, id) {
                    self.notified.remove(id);
                }
                false
            }
            _ => false,
        }
    }
}

/// A "Try without downloading" job: it never notifies (the user is watching the terminal view).
pub fn is_trial(meta: Option<&crate::download::state::DownloadStatus>) -> bool {
    meta.is_some_and(|m| m.dry_run == Some(true))
}

/// Called for every download event after it was sent to the windows. Failures are only logged.
pub async fn maybe_notify(app: &AppHandle, event: &DownloadEvent) {
    if event.channel != "download:complete" && event.channel != "download:error" {
        return;
    }
    let Some(store) = app.try_state::<Arc<StoreService>>() else { return };
    let settings = read_settings(&store).app;
    let (visible, focused, minimized) = match app.get_webview_window(MAIN_WINDOW_LABEL) {
        Some(w) => (
            w.is_visible().unwrap_or(false),
            w.is_focused().unwrap_or(false),
            w.is_minimized().unwrap_or(false),
        ),
        None => (false, false, false),
    };
    if !should_notify(settings.os_notifications, visible, focused, minimized) {
        return;
    }
    // An error event carries only the id and the message: take the title and URL from the job.
    let mut payload = event.payload.clone();
    if event.channel == "download:error" {
        let id = payload.get("id").and_then(Value::as_str).map(str::to_string);
        if let (Some(id), Some(manager)) = (id, app.try_state::<DownloadManagerHandle>()) {
            if let Ok(Some(meta)) = manager.get_meta(id).await {
                if is_trial(Some(&meta)) {
                    return;
                }
                if let Some(obj) = payload.as_object_mut() {
                    if let Some(title) = meta.title {
                        obj.entry("title").or_insert(Value::String(title));
                    }
                    if let Some(url) = meta.url {
                        obj.entry("url").or_insert(Value::String(url));
                    }
                }
            }
        }
    }
    let Some((title, body)) = notification_text(event.channel, &payload, &settings.language) else { return };
    if let Err(err) = app.notification().builder().title(title).body(body).show() {
        log::warn!("Could not show the notification: {err}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn dry_run_events_do_not_notify() {
        let done = json!({ "id": "a", "title": "Song", "skipped": "dryRun" });
        assert_eq!(notification_text("download:complete", &done, "english"), None);
        // A failed trial says so on its error, whether or not its status can still be read.
        let failed = json!({ "id": "a", "error": "Unsupported URL", "status": "error", "dryRun": true });
        assert_eq!(notification_text("download:error", &failed, "english"), None);
        let trial = crate::download::state::DownloadStatus { dry_run: Some(true), ..Default::default() };
        assert!(is_trial(Some(&trial)));
        assert!(!is_trial(Some(&crate::download::state::DownloadStatus::default())));
        assert!(!is_trial(None));
    }

    #[test]
    fn finished_and_failed_downloads_get_a_title_and_body_in_the_app_language() {
        let done = json!({ "id": "a", "title": "Song", "url": "https://example.com/v" });
        assert_eq!(
            notification_text("download:complete", &done, "turkish"),
            Some(("İndirme bitti".to_string(), "Song".to_string()))
        );
        assert_eq!(
            notification_text("download:complete", &done, "english"),
            Some(("Download finished".to_string(), "Song".to_string()))
        );
        let failed = json!({ "id": "a", "error": "boom", "url": "https://example.com/v" });
        assert_eq!(
            notification_text("download:error", &failed, "english"),
            Some(("Download failed".to_string(), "https://example.com/v".to_string()))
        );
        assert_eq!(
            notification_text("download:error", &json!({ "title": "~", "url": "https://x.test/1" }), "turkish"),
            Some(("İndirme başarısız".to_string(), "https://x.test/1".to_string()))
        );
        assert_eq!(notification_text("download:progress", &done, "english"), None);
    }

    #[test]
    fn an_archive_skip_does_not_say_finished() {
        let skipped = json!({ "id": "a", "skipped": "archive", "url": "https://example.com/v" });
        assert_eq!(
            notification_text("download:complete", &skipped, "turkish"),
            Some(("İndirme arşivinde kayıtlı".to_string(), "https://example.com/v".to_string()))
        );
        assert_eq!(
            notification_text("download:complete", &skipped, "english"),
            Some(("Already in the download archive".to_string(), "https://example.com/v".to_string()))
        );
    }

    #[test]
    fn a_failed_run_notifies_once_and_a_new_run_can_notify_again() {
        let mut gate = NotifyGate::default();
        let err = json!({ "id": "a", "error": "Video unavailable", "status": "error" });
        // The ERROR: line, then the non-zero exit: one notification.
        assert!(gate.admit("download:error", &err));
        assert!(!gate.admit("download:log", &json!({ "id": "a", "line": "x" })));
        assert!(!gate.admit("download:error", &err));
        // Another job is not affected.
        assert!(gate.admit("download:error", &json!({ "id": "b", "error": "x" })));
        // A restart starts a new run of "a".
        assert!(!gate.admit("download:status", &json!({ "id": "a", "status": "queued" })));
        assert!(gate.admit("download:complete", &json!({ "id": "a", "title": "Song" })));
        assert!(!gate.admit("download:complete", &json!({ "id": "a", "title": "Song" })));
        // Progress and other events never notify.
        assert!(!gate.admit("download:progress", &json!({ "id": "c" })));
    }

    #[test]
    fn notify_only_when_on_and_the_user_is_not_looking_at_the_window() {
        assert!(!should_notify(true, true, true, false)); // visible and focused
        assert!(should_notify(true, false, false, false)); // hidden to the tray
        assert!(should_notify(true, true, false, true)); // minimized
        assert!(should_notify(true, true, false, false)); // another window has focus
        assert!(!should_notify(false, false, false, false)); // turned off
    }
}
