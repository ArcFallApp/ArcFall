//! Channel follow commands (wifi page, add window, channel page). Every answer is camelCase JSON;
//! the work itself is in `follow::service`, wired to the app by `follow::runtime`.

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tauri::{AppHandle, State};

use crate::deps::gate::DepsGate;
use crate::follow::model::{FolderChoice, Interval, PauseChoice};
use crate::follow::runtime::{now_secs, template_makes_folder, AppLister, AppStarter};
use crate::follow::service::{normalize_channel_url, AddRequest, ChannelPatch, FollowService, ERR_BLOCKED};
use crate::follow::source::{probe_channel, ChannelInfo, Entry, SourceError};

/// The add window's last look-up, so adding marks what it listed as seen without asking yt-dlp
/// again. Keyed by the normalized channel link.
#[derive(Default)]
pub struct FollowProbeCache(Mutex<Option<(String, ChannelInfo, Vec<Entry>)>>);

impl FollowProbeCache {
    fn put(&self, url: &str, info: ChannelInfo, entries: Vec<Entry>) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some((normalize_channel_url(url), info, entries));
    }

    fn take(&self, url: &str) -> Option<(ChannelInfo, Vec<Entry>)> {
        let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        match slot.take() {
            Some((key, info, entries)) if key == normalize_channel_url(url) => Some((info, entries)),
            other => {
                *slot = other;
                None
            }
        }
    }
}

type Follow<'a> = State<'a, Arc<FollowService>>;

fn source_error(err: SourceError) -> String {
    if err == SourceError::Blocked {
        ERR_BLOCKED.to_string()
    } else {
        err.to_string()
    }
}

/// A folder the user picked must be inside the allowed roots or just picked in the dialog (then
/// remembered); it is checked again at every start.
async fn check_folder(app: &AppHandle, folder: &FolderChoice) -> Result<(), String> {
    match folder {
        FolderChoice::Custom(dir) => crate::commands::download_commands::check_follow_folder(app, dir).await,
        _ => Ok(()),
    }
}

async fn look_up(app: &AppHandle, gate: &DepsGate, url: &str, profile_id: &str) -> Result<(ChannelInfo, Vec<Entry>, bool), String> {
    if let Some(refusal) = crate::follow::source::refuses_as_not_channel(url) {
        return Err(refusal.to_string());
    }
    let (profile, net) = crate::commands::download_commands::follow_profile(app, profile_id)?;
    gate.wait_until_idle().await;
    let (info, entries) = probe_channel(url.trim(), &net).await.map_err(source_error)?;
    Ok((info, entries, template_makes_folder(&profile)))
}

#[tauri::command]
pub async fn follow_state(follow: Follow<'_>) -> Result<Value, String> {
    serde_json::to_value(follow.snapshot().await).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn follow_probe(
    app: AppHandle,
    url: String,
    profile_id: String,
    follow: Follow<'_>,
    gate: State<'_, DepsGate>,
    cache: State<'_, FollowProbeCache>,
) -> Result<Value, String> {
    let (info, entries, makes_folder) = look_up(&app, &gate, &url, &profile_id).await?;
    let followed = follow.is_followed_as(&url, &info).await;
    let answer = json!({ "info": info, "templateMakesFolder": makes_folder, "followed": followed });
    cache.put(&url, info, entries);
    Ok(answer)
}

#[tauri::command]
pub async fn follow_add(
    app: AppHandle,
    request: AddRequest,
    follow: Follow<'_>,
    gate: State<'_, DepsGate>,
    cache: State<'_, FollowProbeCache>,
) -> Result<Value, String> {
    check_folder(&app, &request.folder).await?;
    let (info, entries) = match cache.take(&request.url) {
        Some(found) => found,
        None => {
            let (info, entries, _) = look_up(&app, &gate, &request.url, &request.profile_id).await?;
            (info, entries)
        }
    };
    let key = follow.add(&request, &info, entries, &AppLister::new(app.clone()), &AppStarter::new(app.clone()), now_secs()).await?;
    Ok(json!({ "key": key }))
}

#[tauri::command]
pub async fn follow_remove(key: String, follow: Follow<'_>) -> Result<Value, String> {
    follow.remove(&key).await;
    Ok(Value::Null)
}

#[tauri::command]
pub async fn follow_pause(key: String, choice: PauseChoice, follow: Follow<'_>) -> Result<Value, String> {
    follow.pause(&key, choice, now_secs()).await?;
    Ok(Value::Null)
}

/// Resumes and checks the channel at once; what came out meanwhile waits for the user's answer.
#[tauri::command]
pub async fn follow_resume(key: String, follow: Follow<'_>) -> Result<Value, String> {
    follow.resume(&key).await;
    follow.request_check(false);
    Ok(Value::Null)
}

#[tauri::command]
pub async fn follow_decide(app: AppHandle, key: String, download: bool, follow: Follow<'_>) -> Result<Value, String> {
    follow.decide(&key, download, &AppStarter::new(app)).await;
    Ok(Value::Null)
}

#[tauri::command]
pub async fn follow_set(app: AppHandle, key: String, patch: ChannelPatch, follow: Follow<'_>) -> Result<Value, String> {
    if let Some(folder) = &patch.folder {
        check_folder(&app, folder).await?;
    }
    follow.set(&key, &patch, &AppLister::new(app.clone())).await;
    Ok(Value::Null)
}

#[tauri::command]
pub async fn follow_interval(interval: Interval, follow: Follow<'_>) -> Result<Value, String> {
    follow.set_interval(interval).await;
    Ok(Value::Null)
}

#[tauri::command]
pub async fn follow_check_now(follow: Follow<'_>) -> Result<Value, String> {
    follow.request_check(true);
    Ok(Value::Null)
}

#[tauri::command]
pub async fn follow_viewed(key: String, follow: Follow<'_>) -> Result<Value, String> {
    follow.viewed(&key).await;
    Ok(Value::Null)
}

#[tauri::command]
pub async fn follow_retry(app: AppHandle, key: String, video_id: String, follow: Follow<'_>) -> Result<Value, String> {
    follow.retry(&key, &video_id, &AppStarter::new(app)).await;
    Ok(Value::Null)
}

#[tauri::command]
pub async fn follow_tray_hint_shown(follow: Follow<'_>) -> Result<Value, String> {
    follow.tray_hint_shown().await;
    Ok(Value::Null)
}

#[tauri::command]
pub async fn follow_followed_key(url: String, follow: Follow<'_>) -> Result<Option<String>, String> {
    Ok(follow.followed_key(&url).await)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probe_cache_hands_back_only_the_same_channel() {
        let cache = FollowProbeCache::default();
        let info = ChannelInfo { name: "Chan".into(), ..ChannelInfo::default() };
        cache.put("https://www.youtube.com/@chan", info.clone(), Vec::new());
        assert_eq!(cache.take("https://www.youtube.com/@other"), None, "another channel is not handed back");
        assert_eq!(cache.take("https://www.youtube.com/@Chan/featured/"), Some((info, Vec::new())), "same channel, other tab");
        assert_eq!(cache.take("https://www.youtube.com/@chan"), None, "taken once");
    }
}
