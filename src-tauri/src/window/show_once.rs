//! A window is shown once, when its page first finishes loading. Tauri's `on_page_load` fires on
//! every load of every webview (reloads, HMR full reloads), so the decision is gated here: the
//! `main` window and each detached log window (`log-<n>`) are shown on their own first finished
//! load only. Otherwise a window hidden to the tray would pop back up on the next reload.

use super::log_window::is_log_window_label;
use std::collections::HashSet;
use std::sync::Mutex;

pub const MAIN_WINDOW_LABEL: &str = "main";

#[derive(Default)]
pub struct ShowOnce {
    shown: Mutex<HashSet<String>>,
}

impl ShowOnce {
    /// Returns `true` exactly once per window: for its first finished page load.
    pub fn should_show(&self, label: &str, load_finished: bool) -> bool {
        let gated = label == MAIN_WINDOW_LABEL || is_log_window_label(label);
        gated && load_finished && self.shown.lock().unwrap().insert(label.to_string())
    }

    /// Drops a destroyed log window's entry so the set does not grow with every window opened.
    /// The main window's entry is kept: its gate must never reopen.
    pub fn forget(&self, label: &str) {
        if is_log_window_label(label) {
            self.shown.lock().unwrap().remove(label);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shows_main_on_first_finished_load() {
        assert!(ShowOnce::default().should_show("main", true));
    }

    #[test]
    fn does_not_show_again_on_later_loads() {
        let gate = ShowOnce::default();
        assert!(gate.should_show("main", true));
        assert!(!gate.should_show("main", true));
        assert!(!gate.should_show("main", true));
    }

    #[test]
    fn started_event_neither_shows_nor_consumes_the_gate() {
        let gate = ShowOnce::default();
        assert!(!gate.should_show("main", false));
        assert!(gate.should_show("main", true));
    }

    #[test]
    fn other_windows_never_show_and_do_not_consume_the_gate() {
        let gate = ShowOnce::default();
        assert!(!gate.should_show("log", true));
        assert!(gate.should_show("main", true));
        assert!(!gate.should_show("log", true));
    }

    #[test]
    fn each_log_window_shows_once_on_its_first_finished_load() {
        let gate = ShowOnce::default();
        assert!(!gate.should_show("log-1", false));
        assert!(gate.should_show("log-1", true));
        assert!(!gate.should_show("log-1", true));
        assert!(gate.should_show("log-2", true));
        assert!(gate.should_show("main", true));
    }

    #[test]
    fn forgetting_a_closed_log_window_releases_its_entry() {
        let gate = ShowOnce::default();
        assert!(gate.should_show("log-7", true));
        gate.forget("log-7");
        assert!(gate.should_show("log-7", true));
    }

    #[test]
    fn forgetting_main_does_not_reopen_its_gate() {
        let gate = ShowOnce::default();
        assert!(gate.should_show("main", true));
        gate.forget("main");
        assert!(!gate.should_show("main", true));
    }
}
