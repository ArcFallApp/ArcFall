// "When done: Sleep / Shut down": the renderer arms the countdown once the queue has finished;
// see services/power.rs for why the countdown lives here.

use std::future::Future;
use std::time::Duration;

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

use crate::services::power::{
    countdown_step, due, perform, timer_deadline, wall_ms, CountdownStep, Due, PowerAction, PowerError, WhenDoneTimer,
    COUNTDOWN_SECS,
};
use crate::services::shutdown::{resume_downloads, stop_downloads, ShutdownGate};
use crate::services::tray_service::show_main_window;

/// `{ remaining: number }` once a second while the countdown runs; `0` once the action is under way
/// (past cancelling).
pub const TICK_EVENT: &str = "whenDone:tick";
/// `{ action, ok }` after the action ran (sleep: after the machine wakes) or failed.
pub const RESULT_EVENT: &str = "whenDone:result";

/// `{}` when a timer or countdown ran out while the machine slept, too long ago to act on: it was
/// dropped.
pub const EXPIRED_EVENT: &str = "whenDone:expired";

/// Starts (or restarts) the countdown and brings the main window forward.
#[tauri::command]
pub fn when_done_start(app: AppHandle, action: PowerAction) -> bool {
    let gen = app.state::<WhenDoneTimer>().start(action);
    tauri::async_runtime::spawn(countdown(app, gen));
    true
}

/// The top-bar timer: `action` in `minutes` (1..=1440) by the wall clock; the 60 s countdown starts
/// a minute before the end. Returns the end (ms since the epoch), `None` for an invalid length.
#[tauri::command]
pub fn timer_start(app: AppHandle, action: PowerAction, minutes: u32) -> Option<u64> {
    let deadline = timer_deadline(wall_ms(), minutes)?;
    let gen = app.state::<WhenDoneTimer>().start(action);
    tauri::async_runtime::spawn(async move {
        loop {
            if !app.state::<WhenDoneTimer>().is_current(gen) {
                return;
            }
            match due(wall_ms(), deadline) {
                Due::Wait => tokio::time::sleep(Duration::from_secs(1)).await,
                Due::Warn => return countdown(app, gen).await,
                Due::Expired => return expire(&app),
            }
        }
    });
    Some(deadline)
}

/// Sleep <-> Shut down on a set timer: the end stays where it was.
#[tauri::command]
pub fn timer_set_action(app: AppHandle, action: PowerAction) -> bool {
    app.state::<WhenDoneTimer>().set_action(action)
}

fn expire(app: &AppHandle) {
    app.state::<WhenDoneTimer>().cancel();
    let _ = app.emit(EXPIRED_EVENT, json!({}));
}

/// The 60 s warning, then the action. A sleep in between restarts it in full, or drops it when the
/// machine woke more than LATE_LIMIT_SECS past its end.
async fn countdown(app: AppHandle, gen: u64) {
    const COUNTDOWN_MS: u64 = COUNTDOWN_SECS as u64 * 1000;
    show_main_window(&app);
    let mut left = COUNTDOWN_SECS;
    let mut prev = wall_ms();
    let mut end = prev + COUNTDOWN_MS;
    loop {
        if !app.state::<WhenDoneTimer>().is_current(gen) {
            return;
        }
        let _ = app.emit(TICK_EVENT, json!({ "remaining": left }));
        tokio::time::sleep(Duration::from_secs(1)).await;
        let now = wall_ms();
        match countdown_step(prev, now, end) {
            CountdownStep::Continue => {
                left -= 1;
                if left == 0 {
                    break;
                }
            }
            CountdownStep::Restart => {
                left = COUNTDOWN_SECS;
                end = now + COUNTDOWN_MS;
                show_main_window(&app);
            }
            CountdownStep::Expired => {
                if app.state::<WhenDoneTimer>().is_current(gen) {
                    expire(&app);
                }
                return;
            }
        }
        prev = now;
    }
    run(app, gen).await;
}

#[tauri::command]
pub fn when_done_cancel(app: AppHandle) -> bool {
    app.state::<WhenDoneTimer>().cancel();
    true
}

/// "Do it now": runs the running countdown's action at once.
#[tauri::command]
pub fn when_done_now(app: AppHandle) -> bool {
    let Some(gen) = app.state::<WhenDoneTimer>().current() else { return false };
    tauri::async_runtime::spawn(run(app, gen));
    true
}

async fn run(app: AppHandle, gen: u64) {
    run_steps(&app, gen).await;
}

/// The app as `run_steps` sees it: the real `AppHandle` below, a recorder in the tests.
trait RunHost {
    fn take(&self, gen: u64) -> Option<PowerAction>;
    /// Tells the renderer the action is past cancelling.
    fn under_way(&self);
    fn stop_downloads(&self) -> impl Future<Output = ()> + Send;
    fn perform(&self, action: PowerAction) -> impl Future<Output = Result<(), PowerError>> + Send;
    /// Starts the app's own exit, unless one has already started.
    fn begin_exit(&self);
    fn resume_downloads(&self) -> impl Future<Output = ()> + Send;
    fn report(&self, action: PowerAction, ok: bool);
}

async fn run_steps(host: &impl RunHost, gen: u64) {
    let Some(action) = host.take(gen) else { return };
    host.under_way();
    if action == PowerAction::Shutdown {
        // The app's own quit first: yt-dlp trees stop, `.part` files stay resumable.
        host.stop_downloads().await;
    }
    let outcome = host.perform(action).await;
    if let Err(err) = &outcome {
        log::warn!("when-done: {} failed: {err:?}", action.as_str());
    }
    if action == PowerAction::Shutdown {
        if outcome.is_ok() {
            host.begin_exit();
            return;
        }
        // The app stays open: let the queue run again (stop_downloads froze it for the quit).
        host.resume_downloads().await;
    }
    host.report(action, outcome.is_ok());
}

impl RunHost for AppHandle {
    fn take(&self, gen: u64) -> Option<PowerAction> {
        self.state::<WhenDoneTimer>().take(gen)
    }

    fn under_way(&self) {
        let _ = self.emit(TICK_EVENT, json!({ "remaining": 0 }));
    }

    fn stop_downloads(&self) -> impl Future<Output = ()> + Send {
        stop_downloads(self)
    }

    async fn perform(&self, action: PowerAction) -> Result<(), PowerError> {
        tauri::async_runtime::spawn_blocking(move || perform(action))
            .await
            .unwrap_or_else(|err| Err(PowerError::Failed(err.to_string())))
    }

    fn begin_exit(&self) {
        if self.state::<ShutdownGate>().begin() {
            self.exit(0);
        }
    }

    fn resume_downloads(&self) -> impl Future<Output = ()> + Send {
        resume_downloads(self)
    }

    fn report(&self, action: PowerAction, ok: bool) {
        let _ = self.emit(RESULT_EVENT, json!({ "action": action, "ok": ok }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// Records each step; `perform` answers with `outcome`.
    struct Recorder {
        action: Mutex<Option<PowerAction>>,
        outcome: Result<(), PowerError>,
        steps: Mutex<Vec<String>>,
    }

    impl Recorder {
        fn new(action: Option<PowerAction>, outcome: Result<(), PowerError>) -> Self {
            Self { action: Mutex::new(action), outcome, steps: Mutex::new(Vec::new()) }
        }
        fn log(&self, step: impl Into<String>) {
            self.steps.lock().unwrap().push(step.into());
        }
        fn run(self) -> Vec<String> {
            tauri::async_runtime::block_on(run_steps(&self, 7));
            self.steps.into_inner().unwrap()
        }
    }

    impl RunHost for Recorder {
        fn take(&self, gen: u64) -> Option<PowerAction> {
            assert_eq!(gen, 7);
            self.action.lock().unwrap().take()
        }
        fn under_way(&self) {
            self.log("under_way");
        }
        async fn stop_downloads(&self) {
            self.log("stop_downloads")
        }
        async fn perform(&self, action: PowerAction) -> Result<(), PowerError> {
            self.log(format!("perform {}", action.as_str()));
            match &self.outcome {
                Ok(()) => Ok(()),
                Err(_) => Err(PowerError::Failed("test".into())),
            }
        }
        fn begin_exit(&self) {
            self.log("exit");
        }
        async fn resume_downloads(&self) {
            self.log("resume_downloads")
        }
        fn report(&self, action: PowerAction, ok: bool) {
            self.log(format!("report {} {ok}", action.as_str()));
        }
    }

    fn failed() -> Result<(), PowerError> {
        Err(PowerError::Failed("test".into()))
    }

    #[test]
    fn shutdown_stops_downloads_first_then_exits_without_a_report() {
        let steps = Recorder::new(Some(PowerAction::Shutdown), Ok(())).run();
        assert_eq!(steps, ["under_way", "stop_downloads", "perform shutdown", "exit"]);
    }

    #[test]
    fn a_refused_shutdown_resumes_the_queue_and_reports() {
        let steps = Recorder::new(Some(PowerAction::Shutdown), failed()).run();
        assert_eq!(steps, ["under_way", "stop_downloads", "perform shutdown", "resume_downloads", "report shutdown false"]);
    }

    #[test]
    fn sleep_leaves_downloads_alone_and_reports_after_waking() {
        let steps = Recorder::new(Some(PowerAction::Sleep), Ok(())).run();
        assert_eq!(steps, ["under_way", "perform sleep", "report sleep true"]);
    }

    #[test]
    fn a_failed_sleep_reports() {
        let steps = Recorder::new(Some(PowerAction::Sleep), failed()).run();
        assert_eq!(steps, ["under_way", "perform sleep", "report sleep false"]);
    }

    #[test]
    fn nothing_happens_once_the_action_was_taken_or_cancelled() {
        let steps = Recorder::new(None, Ok(())).run();
        assert!(steps.is_empty());
    }
}
