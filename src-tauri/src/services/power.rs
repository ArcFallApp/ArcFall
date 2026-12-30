// "When done: Sleep / Shut down".
// The renderer decides when the queue is finished; this side owns the 60 s countdown (a hidden or
// tray-bound WebView may throttle its own timers), brings the window forward and runs the action.
// The top-bar timer ("in 45 min") is followed here too, by the wall clock: tokio's timers do not
// know the machine slept, and a timer set for 21:32 must still aim at 21:32 after a sleep.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};

/// Seconds between the queue finishing and the action.
pub const COUNTDOWN_SECS: u32 = 60;

/// A timer that ran out more than this long ago (the machine slept through it) is dropped.
pub const LATE_LIMIT_SECS: u64 = 300;
/// The longest timer the panel takes, in minutes (24 h).
pub const MAX_TIMER_MINUTES: u32 = 1440;
/// A countdown step this much later than the one before means the machine slept in between.
pub const WAKE_GAP_MS: u64 = 5_000;

const COUNTDOWN_MS: u64 = COUNTDOWN_SECS as u64 * 1000;
const LATE_LIMIT_MS: u64 = LATE_LIMIT_SECS * 1000;

/// Milliseconds since the Unix epoch, by the wall clock.
pub fn wall_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// The end of a timer of `minutes`, or `None` outside 1..=MAX_TIMER_MINUTES.
pub fn timer_deadline(now_ms: u64, minutes: u32) -> Option<u64> {
    (1..=MAX_TIMER_MINUTES).contains(&minutes).then(|| now_ms + u64::from(minutes) * 60_000)
}

#[derive(Debug, PartialEq, Eq)]
pub enum Due {
    Wait,
    /// Start the 60 s warning (always a full one, even when the end has passed while asleep).
    Warn,
    /// The machine slept past the end by more than LATE_LIMIT_SECS: drop it.
    Expired,
}

pub fn due(now_ms: u64, deadline_ms: u64) -> Due {
    if now_ms > deadline_ms + LATE_LIMIT_MS {
        Due::Expired
    } else if now_ms + COUNTDOWN_MS >= deadline_ms {
        Due::Warn
    } else {
        Due::Wait
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum CountdownStep {
    Continue,
    /// Woke from sleep in time: the warning starts over, a full 60 s.
    Restart,
    Expired,
}

/// One second of the 60 s countdown: `prev_ms` the wall clock at the step before, `end_ms` the
/// countdown's end.
pub fn countdown_step(prev_ms: u64, now_ms: u64, end_ms: u64) -> CountdownStep {
    if now_ms.saturating_sub(prev_ms) <= WAKE_GAP_MS {
        CountdownStep::Continue
    } else if now_ms > end_ms + LATE_LIMIT_MS {
        CountdownStep::Expired
    } else {
        CountdownStep::Restart
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PowerAction {
    Sleep,
    Shutdown,
}

impl PowerAction {
    pub fn as_str(self) -> &'static str {
        match self {
            PowerAction::Sleep => "sleep",
            PowerAction::Shutdown => "shutdown",
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum PowerError {
    /// No implementation on this OS yet (only built off Windows).
    #[cfg_attr(windows, allow(dead_code))]
    Unsupported,
    Failed(String),
}

/// One countdown at a time: every `start` makes a new generation and the older one's ticks and
/// action are dropped.
#[derive(Default)]
pub struct WhenDoneTimer(Mutex<(u64, Option<PowerAction>)>);

impl WhenDoneTimer {
    pub fn start(&self, action: PowerAction) -> u64 {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        guard.0 += 1;
        guard.1 = Some(action);
        guard.0
    }

    pub fn cancel(&self) {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        guard.0 += 1;
        guard.1 = None;
    }

    pub fn is_current(&self, gen: u64) -> bool {
        let guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        guard.0 == gen && guard.1.is_some()
    }

    /// Sleep <-> Shut down on a running timer or countdown: same generation, same end.
    pub fn set_action(&self, action: PowerAction) -> bool {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if guard.1.is_none() {
            return false;
        }
        guard.1 = Some(action);
        true
    }

    /// The generation of the running countdown, if any.
    pub fn current(&self) -> Option<u64> {
        let guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        guard.1.map(|_| guard.0)
    }

    /// Hands out `gen`'s action once ("Do it now" and the end of the countdown may race).
    pub fn take(&self, gen: u64) -> Option<PowerAction> {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if guard.0 != gen {
            return None;
        }
        guard.1.take()
    }
}

/// Developer dry run (debug builds only): `ARCFALL_POWER_DRY_RUN=ok|fail` answers instead of
/// putting the machine to sleep, so the flow can be checked live.
pub fn dry_run_outcome(var: Option<&str>) -> Option<Result<(), PowerError>> {
    match var {
        Some("ok") => Some(Ok(())),
        Some("fail") => Some(Err(PowerError::Failed("dry run".into()))),
        _ => None,
    }
}

/// Runs the action. Blocks (sleep returns after the machine wakes).
pub fn perform(action: PowerAction) -> Result<(), PowerError> {
    #[cfg(debug_assertions)]
    {
        let var = std::env::var("ARCFALL_POWER_DRY_RUN").ok();
        if let Some(outcome) = dry_run_outcome(var.as_deref()) {
            log::info!("when-done: dry run of {} → {outcome:?}", action.as_str());
            return outcome;
        }
    }
    platform::perform(action)
}

#[cfg(windows)]
mod platform {
    use super::{PowerAction, PowerError};
    use std::os::windows::process::CommandExt;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    /// SetSuspendState requires SeShutdownPrivilege enabled in the process token (Microsoft's
    /// docs); a normal user holds it but disabled. shutdown.exe enables its own.
    pub fn enable_shutdown_privilege() -> Result<(), PowerError> {
        use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_NOT_ALL_ASSIGNED, HANDLE, LUID};
        use windows::Win32::Security::{
            AdjustTokenPrivileges, LookupPrivilegeValueW, LUID_AND_ATTRIBUTES, SE_PRIVILEGE_ENABLED, SE_SHUTDOWN_NAME,
            TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
        };
        use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

        let failed = |e: windows::core::Error| PowerError::Failed(e.to_string());
        unsafe {
            let mut token = HANDLE::default();
            OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, &mut token).map_err(failed)?;
            let result = (|| {
                let mut luid = LUID::default();
                LookupPrivilegeValueW(None, SE_SHUTDOWN_NAME, &mut luid).map_err(failed)?;
                let privileges = TOKEN_PRIVILEGES {
                    PrivilegeCount: 1,
                    Privileges: [LUID_AND_ATTRIBUTES { Luid: luid, Attributes: SE_PRIVILEGE_ENABLED }],
                };
                AdjustTokenPrivileges(token, false, Some(&privileges), 0, None, None).map_err(failed)?;
                // Succeeds even when the token does not hold the privilege at all.
                if GetLastError() == ERROR_NOT_ALL_ASSIGNED {
                    return Err(PowerError::Failed("SeShutdownPrivilege not held".into()));
                }
                Ok(())
            })();
            let _ = CloseHandle(token);
            result
        }
    }

    pub fn perform(action: PowerAction) -> Result<(), PowerError> {
        match action {
            PowerAction::Sleep => {
                enable_shutdown_privilege()?;
                // Not hibernate, not forced, wake events stay on.
                let ok = unsafe { windows::Win32::System::Power::SetSuspendState(false, false, false) };
                if ok {
                    Ok(())
                } else {
                    Err(PowerError::Failed(std::io::Error::last_os_error().to_string()))
                }
            }
            PowerAction::Shutdown => {
                let status = std::process::Command::new("shutdown")
                    .args(["/s", "/t", "0"])
                    .creation_flags(CREATE_NO_WINDOW)
                    .status()
                    .map_err(|e| PowerError::Failed(e.to_string()))?;
                if status.success() {
                    Ok(())
                } else {
                    Err(PowerError::Failed(format!("shutdown.exe exited with {status}")))
                }
            }
        }
    }
}

// macOS (pmset sleepnow / shut down) and Linux (systemctl suspend / poweroff) come later.
#[cfg(not(windows))]
mod platform {
    use super::{PowerAction, PowerError};

    pub fn perform(_action: PowerAction) -> Result<(), PowerError> {
        Err(PowerError::Unsupported)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn action_parses_lowercase() {
        assert_eq!(serde_json::from_str::<PowerAction>("\"sleep\"").unwrap(), PowerAction::Sleep);
        assert_eq!(serde_json::from_str::<PowerAction>("\"shutdown\"").unwrap(), PowerAction::Shutdown);
        assert!(serde_json::from_str::<PowerAction>("\"hibernate\"").is_err());
        assert_eq!(PowerAction::Shutdown.as_str(), "shutdown");
    }

    #[test]
    fn countdown_is_sixty_seconds() {
        assert_eq!(COUNTDOWN_SECS, 60);
    }

    #[test]
    fn start_replaces_previous_generation() {
        let timer = WhenDoneTimer::default();
        let g1 = timer.start(PowerAction::Sleep);
        let g2 = timer.start(PowerAction::Shutdown);
        assert!(!timer.is_current(g1));
        assert!(timer.is_current(g2));
        assert_eq!(timer.current(), Some(g2));
        assert_eq!(timer.take(g1), None);
        assert_eq!(timer.take(g2), Some(PowerAction::Shutdown));
    }

    #[test]
    fn cancel_invalidates() {
        let timer = WhenDoneTimer::default();
        let g = timer.start(PowerAction::Sleep);
        timer.cancel();
        assert!(!timer.is_current(g));
        assert_eq!(timer.current(), None);
        assert_eq!(timer.take(g), None);
    }

    #[test]
    fn take_runs_once() {
        let timer = WhenDoneTimer::default();
        let g = timer.start(PowerAction::Sleep);
        assert_eq!(timer.take(g), Some(PowerAction::Sleep));
        assert_eq!(timer.take(g), None);
        assert!(!timer.is_current(g));
    }

    /// SetSuspendState needs SeShutdownPrivilege enabled; a normal user token holds it disabled.
    #[cfg(windows)]
    #[test]
    fn shutdown_privilege_can_be_enabled() {
        assert_eq!(platform::enable_shutdown_privilege(), Ok(()));
    }

    #[test]
    fn due_waits_warns_sixty_seconds_early_and_expires_after_five_late_minutes() {
        let d = 1_000_000_000;
        assert_eq!(due(d - 61_000, d), Due::Wait);
        assert_eq!(due(d - 60_000, d), Due::Warn);
        assert_eq!(due(d + 300_000, d), Due::Warn); // exactly 5 min late still warns
        assert_eq!(due(d + 300_001, d), Due::Expired);
    }

    #[test]
    fn countdown_restarts_after_a_short_sleep_and_expires_after_a_long_one() {
        let end = 1_000_060_000;
        assert_eq!(countdown_step(1_000_000_000, 1_000_001_000, end), CountdownStep::Continue);
        assert_eq!(countdown_step(1_000_000_000, 1_000_004_900, end), CountdownStep::Continue); // under the gap
        assert_eq!(countdown_step(1_000_000_000, 1_000_120_000, end), CountdownStep::Restart); // 2 min asleep
        assert_eq!(countdown_step(1_000_000_000, end + 300_001, end), CountdownStep::Expired);
        assert_eq!(countdown_step(1_000_000_000, 999_000_000, end), CountdownStep::Continue); // clock set back
    }

    #[test]
    fn timer_deadline_takes_one_to_1440_minutes() {
        assert_eq!(timer_deadline(5_000, 1), Some(65_000));
        assert_eq!(timer_deadline(5_000, 1440), Some(5_000 + 1440 * 60_000));
        assert_eq!(timer_deadline(5_000, 0), None);
        assert_eq!(timer_deadline(5_000, 1441), None);
    }

    #[test]
    fn set_action_swaps_the_action_and_keeps_the_generation() {
        let timer = WhenDoneTimer::default();
        assert!(!timer.set_action(PowerAction::Sleep)); // nothing running
        let g = timer.start(PowerAction::Sleep);
        assert!(timer.set_action(PowerAction::Shutdown));
        assert!(timer.is_current(g));
        assert_eq!(timer.take(g), Some(PowerAction::Shutdown));
        assert!(!timer.set_action(PowerAction::Sleep)); // taken: past changing
    }

    #[test]
    fn dry_run_reads_ok_and_fail_only() {
        assert_eq!(dry_run_outcome(Some("ok")), Some(Ok(())));
        assert!(matches!(dry_run_outcome(Some("fail")), Some(Err(PowerError::Failed(_)))));
        assert_eq!(dry_run_outcome(None), None);
        assert_eq!(dry_run_outcome(Some("yes")), None);
    }
}
