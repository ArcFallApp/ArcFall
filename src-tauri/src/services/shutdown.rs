// Graceful quit. Every way out of the app (tray Quit, closing the main window, File > Exit, and the
// installer's `Local\ArcFall-Quit` event) stops the running yt-dlp trees first, so none is left
// orphaned and their `.part` files stay resumable.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::download::manager::DownloadManagerHandle;
use crate::services::power::WhenDoneTimer;

/// How long the download engine gets to stop its processes before the app exits anyway.
const STOP_TIMEOUT: Duration = Duration::from_secs(10);

/// Managed state: set once a quit has started.
#[derive(Default)]
pub struct ShutdownGate(AtomicBool);

impl ShutdownGate {
    /// `true` for the first caller only.
    pub fn begin(&self) -> bool {
        !self.0.swap(true, Ordering::SeqCst)
    }

    pub fn is_exiting(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

/// What closing the main window does (the "close to tray" app setting).
#[derive(Debug, PartialEq, Eq)]
pub enum CloseAction {
    Hide,
    Quit,
}

pub fn close_action(close_to_tray: bool) -> CloseAction {
    if close_to_tray {
        CloseAction::Hide
    } else {
        CloseAction::Quit
    }
}

/// `true` for the first quit request; it also drops a running "When done" countdown, so the
/// machine does not sleep or shut down while the app is quitting.
fn begin_quit(gate: &ShutdownGate, timer: &WhenDoneTimer) -> bool {
    if !gate.begin() {
        return false;
    }
    timer.cancel();
    true
}

/// Stops every download process, then exits. Safe to call from several places at once.
pub fn graceful_exit(app: &AppHandle) {
    if !begin_quit(&app.state::<ShutdownGate>(), &app.state::<WhenDoneTimer>()) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        stop_downloads(&app).await;
        app.exit(0);
    });
}

/// Stops every yt-dlp tree (at most `STOP_TIMEOUT`), so `.part` files stay resumable. Also the
/// first step of "When done: Shut down" (services/power.rs).
pub async fn stop_downloads(app: &AppHandle) {
    let downloads = app.state::<DownloadManagerHandle>().inner().clone();
    match tokio::time::timeout(STOP_TIMEOUT, downloads.stop_all_processes()).await {
        Ok(Ok(count)) => log::info!("quit: stopped {count} download process(es)"),
        Ok(Err(err)) => log::warn!("quit: could not stop downloads: {err:?}"),
        Err(_) => log::warn!("quit: stopping downloads timed out"),
    }
}

/// Undoes `stop_downloads` when the app stays open (a refused "When done: Shut down").
pub async fn resume_downloads(app: &AppHandle) {
    let downloads = app.state::<DownloadManagerHandle>().inner().clone();
    if let Err(err) = downloads.resume_queue().await {
        log::warn!("when-done: could not resume the queue: {err:?}");
    }
}

/// Waits on the installer's `Local\ArcFall-Quit` event on its own thread.
pub fn listen_for_quit_signal(app: &AppHandle) {
    let event = match arcfall_core::quit::QuitEvent::create(arcfall_core::quit::QUIT_EVENT_NAME) {
        Ok(event) => event,
        Err(err) => {
            log::warn!("quit signal unavailable: {err}");
            return;
        }
    };
    let app = app.clone();
    std::thread::spawn(move || {
        event.wait();
        log::info!("quit requested by the installer");
        graceful_exit(&app);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::power::PowerAction;

    #[test]
    fn closing_hides_to_the_tray_only_when_asked() {
        assert_eq!(close_action(true), CloseAction::Hide);
        assert_eq!(close_action(false), CloseAction::Quit);
    }

    #[test]
    fn quitting_cancels_a_when_done_countdown() {
        let gate = ShutdownGate::default();
        let timer = WhenDoneTimer::default();
        let gen = timer.start(PowerAction::Sleep);
        assert!(begin_quit(&gate, &timer));
        assert!(!timer.is_current(gen), "the countdown must not act while the app quits");
        assert_eq!(timer.take(gen), None);
        assert!(!begin_quit(&gate, &timer), "a second quit request must not run the shutdown again");
    }

    #[test]
    fn begin_is_true_only_once() {
        let gate = ShutdownGate::default();
        assert!(!gate.is_exiting());
        assert!(gate.begin());
        assert!(gate.is_exiting());
        assert!(!gate.begin(), "a second quit request must not run the shutdown again");
    }
}
