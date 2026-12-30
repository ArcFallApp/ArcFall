// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
// Lives in the shared `arcfall-core` crate; aliased so `crate::deps::…` paths keep working.
use arcfall_core::deps;
mod security;
mod services;
mod settings;
mod download;
mod window;
mod follow;
#[cfg(test)]
mod test_support;

use commands::deps_commands::DepsState;
use deps::gate::DepsGate;
use download::manager::DownloadManagerHandle;
use services::clipboard_service::ClipboardService;
use services::store_service::StoreService;
use std::sync::Arc;
use window::show_once::{ShowOnce, MAIN_WINDOW_LABEL};
use tauri::{Emitter, Manager, WebviewWindowBuilder};

fn main() {
    let builder = tauri::Builder::default();
    // First among the plugins, so a second start is caught before any setup runs (the second
    // process exits there without touching store.json or secrets.json). Release builds only: the
    // lock is named after the bundle identifier, so a dev build would otherwise just raise an
    // installed ArcFall and quit.
    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
        if !services::tray_service::show_main_window(app) {
            log::warn!("a second ArcFall was started, but the main window could not be shown");
        }
    }));
    builder
        .plugin(tauri_plugin_clipboard_manager::init())
        // Used from Rust only (path_commands.rs): no opener permission is granted to the webview.
        // Its page script is left out: it would send every `<a target="_blank">` click to
        // `open_url`, which the page may not call. Those clicks reach `on_new_window` instead, and
        // the external link policy.
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        // Used from Rust only (window_commands.rs `select_output`): no dialog permission for the page.
        .plugin(tauri_plugin_dialog::init())
        // Used from Rust only (services/os_notify.rs): no notification permission for the page.
        .plugin(tauri_plugin_notification::init())
        .manage(ClipboardService::default())
        // Dependency installs vs. download starts/resumes (deps/gate.rs).
        .manage(DepsGate::default())
        // Serializes every change to the profiles and app settings (commands/settings_commands.rs).
        .manage(commands::settings_commands::SettingsLock::default())
        // The one profile import waiting for the user's confirmation.
        .manage(commands::settings_commands::PendingImports::default())
        .manage(commands::danger_commands::ConfirmGate::default())
        .manage(commands::download_commands::FrozenDownloads::default())
        // Graceful quit (services/shutdown.rs).
        .manage(services::shutdown::ShutdownGate::default())
        // "When done: Sleep / Shut down" countdown (services/power.rs).
        .manage(services::power::WhenDoneTimer::default())
        // ArcFall's own update (commands/update_commands.rs).
        .manage(commands::update_commands::AppUpdateState::default())
        .setup(|app| {
            // IMPORTANT: must be `config_dir().join(".arcfall")`, NOT
            // `app_handle.path().app_data_dir()` — the latter appends the
            // bundle identifier (`com.arcfall.app`) and would resolve to a
            // different directory than `%APPDATA%/.arcfall`, where the app
            // keeps its settings, store and logs. Using the wrong path here
            // would silently orphan every setting already saved.
            let app_data_dir = app.path().config_dir()?.join(".arcfall");

            // Log: info level to `%APPDATA%/.arcfall/logs/main.log`, capped at
            // 1 MiB with one rotated copy kept (main.old.log). Console
            // output only in dev builds; a release build has no console (windows_subsystem).
            let mut log_targets = vec![tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Folder {
                path: app_data_dir.join("logs"),
                file_name: Some("main".into()),
            })];
            if cfg!(debug_assertions) {
                log_targets.push(tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout));
            }
            app.handle().plugin(
                tauri_plugin_log::Builder::new()
                    .clear_targets()
                    .targets(log_targets)
                    .level(log::LevelFilter::Info)
                    .max_file_size(1024 * 1024)
                    .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepOne)
                    .build(),
            )?;

            // Private cookie-file copies left by a run that crashed (download/cookie_copy.rs).
            download::cookie_copy::remove_leftovers();
            // The setup an earlier update downloaded (services/app_update.rs).
            services::app_update::remove_leftovers();

            // The app's own copies of yt-dlp/Deno/ffmpeg: `%APPDATA%\.arcfall\bin`.
            app.manage(DepsState::new(app_data_dir.join("bin")));
            app.manage(services::year_stats::YearStatsState::new(app_data_dir.join("year-stats.json")));
            let store = Arc::new(StoreService::new(app_data_dir.clone()));
            // Before anything saves the settings: moves the plain secrets of an older ArcFall out
            // of store.json (commands/settings_commands.rs `open_secrets`).
            let secrets = commands::settings_commands::open_secrets(&store);
            app.manage(commands::settings_commands::SecretsState(std::sync::Mutex::new(secrets)));
            app.manage(store);

            // Channel follow: %APPDATA%\.arcfall\follow.json + follow\<channel>.txt; every change
            // tells the renderer (`follow:changed`).
            let change_app = app.handle().clone();
            let follow_service = Arc::new(follow::service::FollowService::load(
                app_data_dir.join("follow.json"),
                app_data_dir.join("follow"),
                Box::new(move || {
                    if let Err(err) = change_app.emit("follow:changed", ()) {
                        log::warn!("broadcast failed for follow:changed: {err}");
                    }
                }),
            ));
            app.manage(follow_service.clone());
            app.manage(commands::follow_commands::FollowProbeCache::default());

            // The main window is declared in tauri.conf.json with `"create": false` and built here,
            // because a `window.open` handler can only
            // be attached through the builder.
            let main_config = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == MAIN_WINDOW_LABEL)
                .cloned()
                .ok_or("tauri.conf.json has no main window")?;
            let link_app = app.handle().clone();
            let nav_app = app.handle().clone();
            WebviewWindowBuilder::from_config(app.handle(), &main_config)?
                .on_new_window(move |url, _features| {
                    window::external_links::deny_and_open_externally(&link_app, url.as_str(), "mainWindow.setWindowOpenHandler")
                })
                // A link followed inside the window (no target="_blank") must not replace the app.
                .on_navigation(move |url| window::external_links::allow_app_navigation(&nav_app, url, "mainWindow.navigation"))
                .build()?;

            // Download engine: the actor owns all download state; its outbound events are
            // forwarded to every window unchanged.
            let max_concurrent = settings::store::read_settings(&app.state::<Arc<StoreService>>()).app.max_concurrent;
            let (downloads, mut events) = DownloadManagerHandle::new(max_concurrent as usize);
            app.manage(downloads);
            // Start schedule: the gate is set before anything can queue a download.
            services::start_schedule::init(app.handle());
            services::start_schedule::spawn_loop(app.handle().clone());
            let app_handle = app.handle().clone();
            // A followed channel's video row follows its job, on its own task in event order:
            // its follow.json write never holds up the cards' events.
            let follow_events = follow_service.clone();
            let (follow_tx, mut follow_rx) = tokio::sync::mpsc::unbounded_channel::<(&'static str, serde_json::Value)>();
            tauri::async_runtime::spawn(async move {
                while let Some((channel, payload)) = follow_rx.recv().await {
                    follow_events.on_download_event(channel, &payload).await;
                }
            });
            tauri::async_runtime::spawn(async move {
                let mut notify_gate = services::os_notify::NotifyGate::default();
                while let Some(event) = events.recv().await {
                    if let Err(err) = app_handle.emit(event.channel, event.payload.clone()) {
                        log::warn!("broadcast failed for {}: {err}", event.channel);
                    }
                    if follow::service::is_follow_relevant(event.channel) {
                        let _ = follow_tx.send((event.channel, event.payload.clone()));
                    }
                    if !notify_gate.admit(event.channel, &event.payload) {
                        continue;
                    }
                    // On its own task: looking up a failed job's title asks the download actor,
                    // which must never wait on this loop.
                    let notify_app = app_handle.clone();
                    tauri::async_runtime::spawn(async move {
                        services::os_notify::maybe_notify(&notify_app, &event).await;
                    });
                }
            });

            // The follow timer: a pass once dependencies are ready, then every minute it is due.
            follow::runtime::spawn_loop(app.handle().clone(), follow_service);

            // System tray.
            services::tray_service::create_tray(app.handle())?;
            app.state::<ClipboardService>().restore(app.handle());
            // The installer asks a running ArcFall to quit through a named event.
            services::shutdown::listen_for_quit_signal(app.handle());
            Ok(())
        })
        // The main window hides to the tray on minimize; Tauri has no
        // minimize event, so an OS-initiated minimize (taskbar, Win+Down) is caught on resize.
        // The title-bar button hides directly (`window_action`).
        .on_window_event(|window, event| match event {
            // Closing the main window (title bar, Alt+F4) hides it to the tray when "close to tray"
            // is on, and otherwise quits: the download processes are stopped first instead of
            // leaving yt-dlp orphaned. File > Exit always quits (`window_action("quit")`).
            tauri::WindowEvent::CloseRequested { api, .. } if window.label() == MAIN_WINDOW_LABEL => {
                if !window.state::<services::shutdown::ShutdownGate>().is_exiting() {
                    api.prevent_close();
                    let close_to_tray = settings::store::read_settings(&window.state::<Arc<StoreService>>()).app.close_to_tray;
                    match services::shutdown::close_action(close_to_tray) {
                        services::shutdown::CloseAction::Hide => {
                            if let Err(err) = services::tray_service::hide_main_window(window.app_handle()) {
                                log::warn!("could not hide the main window: {err}");
                            }
                        }
                        services::shutdown::CloseAction::Quit => services::shutdown::graceful_exit(window.app_handle()),
                    }
                }
            }
            tauri::WindowEvent::Resized(_) => {
                if window.label() == MAIN_WINDOW_LABEL && window.is_minimized().unwrap_or(false) {
                    let _ = services::tray_service::hide_main_window(window.app_handle());
                }
            }
            tauri::WindowEvent::Destroyed => {
                window.state::<ShowOnce>().forget(window.label());
                // Closing the main window also closes every detached log window.
                if window.label() == MAIN_WINDOW_LABEL {
                    for (label, other) in window.app_handle().webview_windows() {
                        if window::log_window::is_log_window_label(&label) {
                            let _ = other.close();
                        }
                    }
                }
            }
            _ => {}
        })
        // The window
        // is created hidden (`visible: false`) and shown once its page has finished loading, so
        // there is no white flash before the React UI paints. Gated to the main window's first
        // finished load only (see window/show_once.rs) — reloads must not re-show a hidden window.
        .manage(ShowOnce::default())
        .on_page_load(|webview, payload| {
            let finished = payload.event() == tauri::webview::PageLoadEvent::Finished;
            // did-finish-load → broadcastBackgroundStatus, on every main load.
            if finished && webview.label() == MAIN_WINDOW_LABEL {
                webview.state::<ClipboardService>().broadcast_status(webview.app_handle());
            }
            if webview.state::<ShowOnce>().should_show(webview.label(), finished) {
                if let Err(err) = webview.window().show() {
                    log::warn!("could not show window {}: {err}", webview.label());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_app_version,
            commands::autostart_commands::get_autostart,
            commands::autostart_commands::set_autostart,
            commands::get_default_output,
            commands::path_commands::path_exists,
            commands::path_commands::open_path,
            commands::path_commands::reveal_path,
            commands::path_commands::open_app_data_dir,
            commands::path_commands::delete_path,
            commands::get_stored_preferences,
            commands::settings_commands::settings_get,
            commands::settings_commands::profile_update,
            commands::settings_commands::profile_output_template,
            commands::settings_commands::custom_template_preview,
            commands::settings_commands::file_name_check,
            commands::settings_commands::profile_set_output_dir,
            commands::settings_commands::profile_pick_file,
            commands::settings_commands::profile_clear_file,
            commands::settings_commands::profile_create,
            commands::settings_commands::profile_rename,
            commands::settings_commands::profile_delete,
            commands::settings_commands::profile_set_active,
            commands::settings_commands::profile_set_secret,
            commands::danger_commands::profile_set_danger,
            commands::settings_commands::secrets_dismiss_lost,
            commands::settings_commands::app_settings_update,
            commands::settings_commands::profiles_export,
            commands::settings_commands::profiles_import_pick,
            commands::settings_commands::profiles_import_confirm,
            commands::settings_commands::url_rule_add,
            commands::settings_commands::url_rule_update,
            commands::settings_commands::url_rule_remove,
            commands::settings_commands::url_rule_move,
            commands::settings_commands::url_rules_add_music_preset,
            commands::settings_commands::url_rule_match,
            commands::set_stored_preferences,
            commands::download_commands::start_download,
            commands::download_commands::restart_download,
            commands::download_commands::restart_with_browser_cookies,
            commands::download_commands::restart_with_format,
            commands::download_commands::list_formats,
            commands::download_commands::download_command_line,
            commands::download_commands::cancel_download,
            commands::download_commands::pause_download,
            commands::download_commands::resume_download,
            commands::download_commands::forget_download,
            commands::follow_commands::follow_state,
            commands::follow_commands::follow_probe,
            commands::follow_commands::follow_add,
            commands::follow_commands::follow_remove,
            commands::follow_commands::follow_pause,
            commands::follow_commands::follow_resume,
            commands::follow_commands::follow_decide,
            commands::follow_commands::follow_set,
            commands::follow_commands::follow_interval,
            commands::follow_commands::follow_check_now,
            commands::follow_commands::follow_viewed,
            commands::follow_commands::follow_retry,
            commands::follow_commands::follow_tray_hint_shown,
            commands::follow_commands::follow_followed_key,
            commands::schedule_commands::start_schedule_get,
            commands::schedule_commands::start_schedule_set,
            commands::schedule_commands::start_schedule_tray_hint_shown,
            commands::schedule_commands::download_start_now,
            commands::schedule_commands::download_gate_get,
            commands::download_commands::get_logs,
            commands::download_commands::year_stats_record,
            commands::download_commands::year_stats_get,
            commands::download_commands::get_download_meta,
            commands::deps_commands::deps_scan,
            commands::deps_commands::deps_sizes,
            commands::deps_commands::deps_install,
            commands::deps_commands::deps_cancel_install,
            commands::update_commands::app_update_check,
            commands::update_commands::app_update_install,
            commands::update_commands::app_update_cancel,
            commands::clipboard_commands::read_clipboard_text,
            commands::clipboard_commands::start_clipboard_watch,
            commands::clipboard_commands::stop_clipboard_watch,
            commands::clipboard_commands::get_background_clipboard_status,
            commands::clipboard_commands::window_action,
            commands::clipboard_commands::focus_main_window,
            commands::window_commands::select_output,
            commands::window_commands::open_log_window,
            commands::window_commands::log_renderer,
            commands::power_commands::when_done_start,
            commands::power_commands::when_done_cancel,
            commands::power_commands::when_done_now,
            commands::power_commands::timer_start,
            commands::power_commands::timer_set_action,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
