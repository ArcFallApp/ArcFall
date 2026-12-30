// The optional component step (yt-dlp, ffmpeg, Deno) on top of the shared `arcfall_core::deps`
// code. A component failure never fails the install: every tool gets its own result.

use crate::sys::KnownDirs;
use arcfall_core::deps::install::{install_tool, InstallError, InstallProgress};
use arcfall_core::deps::locate::scan;
use arcfall_core::deps::net::Fetcher;
use arcfall_core::deps::{Tool, ToolState};
use arcfall_core::ids::DATA_DIR_NAME;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

/// Fixed size estimates (MB) shown next to each component; about 270 MB in all.
pub const COMPONENT_SIZE_MB: [(Tool, u32); 3] = [(Tool::Ytdlp, 18), (Tool::Ffmpeg, 200), (Tool::Deno, 50)];

/// Install order, whatever order the caller passes.
const ORDER: [Tool; 3] = [Tool::Ytdlp, Tool::Ffmpeg, Tool::Deno];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ComponentEvent {
    Started(Tool),
    Progress(InstallProgress),
    Done(Tool),
    Failed(Tool, String),
    Skipped(Tool),
}

/// `%APPDATA%\.arcfall\bin`, the folder the app itself looks in first.
pub fn bin_dir(known: &KnownDirs) -> PathBuf {
    known.appdata.join(DATA_DIR_NAME).join("bin")
}

/// Tools that are missing or outdated (app copy and PATH both considered).
pub async fn missing(bin: &Path) -> Vec<Tool> {
    scan(bin)
        .await
        .into_iter()
        .filter(|r| matches!(r.state, ToolState::Missing | ToolState::Outdated))
        .map(|r| r.tool)
        .collect()
}

/// One tool's download and install; the real one is `install_tool` over a `Fetcher`.
#[allow(async_fn_in_trait)] // used generically, never as `dyn`
pub trait ToolInstaller {
    async fn install(
        &self,
        tool: Tool,
        bin: &Path,
        progress: &(dyn Fn(InstallProgress) + Sync),
        cancel: &AtomicBool,
    ) -> Result<(), InstallError>;
}

struct FetcherInstaller<'a, F: Fetcher>(&'a F);

impl<F: Fetcher> ToolInstaller for FetcherInstaller<'_, F> {
    async fn install(
        &self,
        tool: Tool,
        bin: &Path,
        progress: &(dyn Fn(InstallProgress) + Sync),
        cancel: &AtomicBool,
    ) -> Result<(), InstallError> {
        install_tool(self.0, tool, bin, progress, cancel).await
    }
}

pub async fn install_components<F: Fetcher>(
    f: &F,
    tools: &[Tool],
    bin: &Path,
    cancel: &AtomicBool,
    emit: &(dyn Fn(ComponentEvent) + Sync),
) -> Vec<(Tool, Result<(), String>)> {
    run_components(&FetcherInstaller(f), tools, bin, cancel, emit).await
}

pub async fn run_components<I: ToolInstaller>(
    installer: &I,
    tools: &[Tool],
    bin: &Path,
    cancel: &AtomicBool,
    emit: &(dyn Fn(ComponentEvent) + Sync),
) -> Vec<(Tool, Result<(), String>)> {
    let mut out = Vec::new();
    for tool in ORDER.into_iter().filter(|t| tools.contains(t)) {
        if cancel.load(Ordering::Relaxed) {
            log::info!("component {}: skipped (cancelled)", tool.key());
            emit(ComponentEvent::Skipped(tool));
            out.push((tool, Err("skipped".to_string())));
            continue;
        }
        log::info!("component {}: installing into {}", tool.key(), bin.display());
        emit(ComponentEvent::Started(tool));
        let progress = |p: InstallProgress| emit(ComponentEvent::Progress(p));
        match installer.install(tool, bin, &progress, cancel).await {
            Ok(()) => {
                log::info!("component {}: installed", tool.key());
                emit(ComponentEvent::Done(tool));
                out.push((tool, Ok(())));
            }
            Err(e) => {
                log::warn!("component {}: failed: {e:?}", tool.key());
                let code = e.code().to_string();
                emit(ComponentEvent::Failed(tool, code.clone()));
                out.push((tool, Err(code)));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use arcfall_core::deps::install::InstallPhase;
    use std::sync::Mutex;

    /// Records each call; fails the tools in `fail`; sets `cancel` while installing `cancel_on`.
    struct FakeInstaller {
        calls: Mutex<Vec<Tool>>,
        fail: Vec<Tool>,
        cancel_on: Option<Tool>,
    }

    impl FakeInstaller {
        fn new(fail: Vec<Tool>, cancel_on: Option<Tool>) -> Self {
            Self { calls: Mutex::new(Vec::new()), fail, cancel_on }
        }
    }

    impl ToolInstaller for FakeInstaller {
        async fn install(
            &self,
            tool: Tool,
            _bin: &Path,
            progress: &(dyn Fn(InstallProgress) + Sync),
            cancel: &AtomicBool,
        ) -> Result<(), InstallError> {
            self.calls.lock().unwrap().push(tool);
            progress(InstallProgress { tool, phase: InstallPhase::Download, received: 1, total: Some(2) });
            if self.cancel_on == Some(tool) {
                cancel.store(true, Ordering::Relaxed);
            }
            if cancel.load(Ordering::Relaxed) {
                return Err(InstallError::Cancelled);
            }
            if self.fail.contains(&tool) {
                return Err(InstallError::ChecksumMismatch);
            }
            Ok(())
        }
    }

    #[tokio::test]
    async fn installs_in_fixed_order() {
        let fake = FakeInstaller::new(vec![], None);
        let events = Mutex::new(Vec::new());
        let emit = |e: ComponentEvent| events.lock().unwrap().push(e);
        let out = run_components(
            &fake,
            &[Tool::Deno, Tool::Ffmpeg, Tool::Ytdlp],
            Path::new("bin"),
            &AtomicBool::new(false),
            &emit,
        )
        .await;
        assert_eq!(*fake.calls.lock().unwrap(), vec![Tool::Ytdlp, Tool::Ffmpeg, Tool::Deno]);
        assert_eq!(out, vec![(Tool::Ytdlp, Ok(())), (Tool::Ffmpeg, Ok(())), (Tool::Deno, Ok(()))]);
        let events = events.into_inner().unwrap();
        assert_eq!(events.first(), Some(&ComponentEvent::Started(Tool::Ytdlp)));
        assert_eq!(events.last(), Some(&ComponentEvent::Done(Tool::Deno)));
        assert!(events.iter().any(|e| matches!(e, ComponentEvent::Progress(p) if p.tool == Tool::Ffmpeg)));
    }

    #[tokio::test]
    async fn only_the_requested_tools_are_installed() {
        let fake = FakeInstaller::new(vec![], None);
        let out = run_components(&fake, &[Tool::Deno, Tool::Ytdlp], Path::new("bin"), &AtomicBool::new(false), &|_| {}).await;
        assert_eq!(*fake.calls.lock().unwrap(), vec![Tool::Ytdlp, Tool::Deno]);
        assert_eq!(out.len(), 2);
    }

    #[tokio::test]
    async fn failure_of_one_does_not_stop_others() {
        let fake = FakeInstaller::new(vec![Tool::Ytdlp], None);
        let events = Mutex::new(Vec::new());
        let emit = |e: ComponentEvent| events.lock().unwrap().push(e);
        let out = run_components(&fake, &Tool::ALL, Path::new("bin"), &AtomicBool::new(false), &emit).await;
        assert_eq!(
            out,
            vec![
                (Tool::Ytdlp, Err("checksumMismatch".to_string())),
                (Tool::Ffmpeg, Ok(())),
                (Tool::Deno, Ok(())),
            ]
        );
        let events = events.into_inner().unwrap();
        assert!(events.contains(&ComponentEvent::Failed(Tool::Ytdlp, "checksumMismatch".into())));
        assert!(events.contains(&ComponentEvent::Done(Tool::Deno)));
    }

    #[tokio::test]
    async fn cancel_skips_remaining() {
        let fake = FakeInstaller::new(vec![], Some(Tool::Ffmpeg));
        let events = Mutex::new(Vec::new());
        let emit = |e: ComponentEvent| events.lock().unwrap().push(e);
        let cancel = AtomicBool::new(false);
        let out = run_components(&fake, &Tool::ALL, Path::new("bin"), &cancel, &emit).await;
        assert_eq!(
            out,
            vec![
                (Tool::Ytdlp, Ok(())),
                (Tool::Ffmpeg, Err("cancelled".to_string())),
                (Tool::Deno, Err("skipped".to_string())),
            ]
        );
        assert_eq!(*fake.calls.lock().unwrap(), vec![Tool::Ytdlp, Tool::Ffmpeg]);
        let events = events.into_inner().unwrap();
        assert!(events.contains(&ComponentEvent::Failed(Tool::Ffmpeg, "cancelled".into())));
        assert_eq!(events.last(), Some(&ComponentEvent::Skipped(Tool::Deno)));
    }

    #[test]
    fn bin_dir_is_under_roaming_data() {
        let known = KnownDirs {
            local_appdata: PathBuf::from(r"C:\L"),
            appdata: PathBuf::from(r"C:\R"),
            start_menu_programs: PathBuf::from(r"C:\S"),
            desktop: PathBuf::from(r"C:\D"),
            temp: PathBuf::from(r"C:\T"),
        };
        assert_eq!(bin_dir(&known), PathBuf::from(r"C:\R\.arcfall\bin"));
    }

    #[test]
    fn size_estimates_total_about_270_mb() {
        let total: u32 = COMPONENT_SIZE_MB.iter().map(|(_, mb)| mb).sum();
        assert_eq!(total, 268);
    }
}
