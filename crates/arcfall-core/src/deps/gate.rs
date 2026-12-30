//! Keeps dependency installs and downloads apart: one install at a time, and download
//! starts/resumes wait while an install runs.
//!
//! `install.rs` writes to fixed scratch paths in `bin\.download`, so every install must hold an
//! `InstallGuard` for its whole duration.

use tokio::sync::watch;

/// Managed state. The watched value is `true` while an install runs.
pub struct DepsGate {
    installing: watch::Sender<bool>,
}

impl Default for DepsGate {
    fn default() -> Self {
        Self { installing: watch::Sender::new(false) }
    }
}

/// Ends the install when dropped.
pub struct InstallGuard<'a> {
    gate: &'a DepsGate,
}

impl Drop for InstallGuard<'_> {
    fn drop(&mut self) {
        self.gate.installing.send_replace(false);
    }
}

impl DepsGate {
    /// `None` if an install is already running.
    pub fn try_begin_install(&self) -> Option<InstallGuard<'_>> {
        let began = self.installing.send_if_modified(|installing| {
            if *installing {
                false
            } else {
                *installing = true;
                true
            }
        });
        began.then_some(InstallGuard { gate: self })
    }

    /// Returns at once when no install runs, otherwise when it ends.
    pub async fn wait_until_idle(&self) {
        let mut rx = self.installing.subscribe();
        // The sender lives in `self`, so the channel cannot close while we wait.
        let _ = rx.wait_for(|installing| !*installing).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::time::Duration;

    #[tokio::test]
    async fn gate_holds_starts_until_install_ends() {
        let gate = Arc::new(DepsGate::default());
        let guard = gate.try_begin_install().expect("first install begins");
        let waiter = {
            let gate = gate.clone();
            tokio::spawn(async move { gate.wait_until_idle().await })
        };
        let mut waiter = waiter;
        assert!(
            tokio::time::timeout(Duration::from_millis(50), &mut waiter).await.is_err(),
            "a start must wait while an install runs"
        );
        drop(guard);
        tokio::time::timeout(Duration::from_secs(5), waiter)
            .await
            .expect("the start goes ahead once the install ends")
            .unwrap();
        // Idle gate: returns at once.
        tokio::time::timeout(Duration::from_millis(50), gate.wait_until_idle()).await.unwrap();
    }

    #[test]
    fn second_install_is_refused_while_one_runs() {
        let gate = DepsGate::default();
        let guard = gate.try_begin_install();
        assert!(guard.is_some());
        assert!(gate.try_begin_install().is_none());
        drop(guard);
        assert!(gate.try_begin_install().is_some(), "a new install may begin after the first ends");
    }
}
