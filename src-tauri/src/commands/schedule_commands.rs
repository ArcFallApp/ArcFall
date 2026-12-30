//! Start schedule commands (services/start_schedule.rs): the stopwatch panel's "Başlangıç"
//! column and the cards' "Şimdi indir".

use std::sync::Arc;

use tauri::{AppHandle, Manager};

use crate::download::manager::{DownloadManagerHandle, GateView};
use crate::services::start_schedule::{apply_set, check, local_now, save, ScheduleState, StartSchedule};
use crate::services::store_service::StoreService;

#[tauri::command]
pub fn start_schedule_get(state: tauri::State<'_, ScheduleState>) -> StartSchedule {
    state.get()
}

#[tauri::command]
pub async fn start_schedule_set(app: AppHandle, schedule: StartSchedule) -> Result<StartSchedule, String> {
    let saved = {
        let state = app.state::<ScheduleState>();
        let mut current = state.0.lock().unwrap_or_else(|p| p.into_inner());
        let saved = apply_set(&app.state::<Arc<StoreService>>(), &current, schedule, local_now())?;
        *current = saved.clone();
        saved
    };
    // A settings change never pauses what is downloading: only the window's end does.
    check(&app, false).await;
    Ok(saved)
}

#[tauri::command]
pub async fn start_schedule_tray_hint_shown(app: AppHandle) -> Result<(), String> {
    let state = app.state::<ScheduleState>();
    let mut current = state.0.lock().unwrap_or_else(|p| p.into_inner());
    current.tray_hint_shown = true;
    save(&app.state::<Arc<StoreService>>(), &current).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn download_start_now(app: AppHandle, id: String) -> Result<bool, String> {
    app.state::<DownloadManagerHandle>().start_now(id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn download_gate_get(app: AppHandle) -> Result<GateView, String> {
    app.state::<DownloadManagerHandle>().gate().await.map_err(|e| e.to_string())
}
