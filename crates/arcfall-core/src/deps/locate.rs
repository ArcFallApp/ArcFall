//! Finding the tools on disk and asking them what version they are.

use super::version::{
    deno_is_outdated, parse_deno_version, today_days, ytdlp_is_outdated,
};
use super::{Tool, ToolReport, ToolSource, ToolState};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::time::Duration;

const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// App copy first (if present), then each PATH directory holding the exe; order kept, no repeats.
pub fn candidates(
    tool: Tool,
    app_bin: &Path,
    path_var: Option<&std::ffi::OsStr>,
) -> Vec<(PathBuf, ToolSource)> {
    let mut found: Vec<(PathBuf, ToolSource)> = Vec::new();
    let mut push = |path: PathBuf, source: ToolSource| {
        if path.is_file() && !found.iter().any(|(p, _)| *p == path) {
            found.push((path, source));
        }
    };
    push(app_bin.join(tool.exe_name()), ToolSource::App);
    for dir in path_var.into_iter().flat_map(std::env::split_paths) {
        push(dir.join(tool.exe_name()), ToolSource::System);
    }
    found
}

/// Runs the tool's version command; stdout (first line for ffmpeg) on success.
pub async fn probe(tool: Tool, exe: &Path) -> Option<String> {
    let flag = if tool == Tool::Ffmpeg { "-version" } else { "--version" };
    let mut command = tokio::process::Command::new(exe);
    command
        .arg(flag)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);

    let output = tokio::time::timeout(PROBE_TIMEOUT, command.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let text = if tool == Tool::Ffmpeg {
        stdout.lines().next().unwrap_or("")
    } else {
        stdout.trim()
    };
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

/// The first candidate that runs decides the report.
pub async fn scan_tool<P, Fut>(
    tool: Tool,
    candidates: Vec<(PathBuf, ToolSource)>,
    today: i64,
    probe: P,
) -> ToolReport
where
    P: Fn(Tool, PathBuf) -> Fut,
    Fut: Future<Output = Option<String>>,
{
    for (path, source) in candidates {
        let Some(raw) = probe(tool, path.clone()).await else {
            continue;
        };
        let (version, outdated) = match tool {
            Tool::Ytdlp => {
                let v = raw.trim().to_string();
                let outdated = ytdlp_is_outdated(&v, today);
                (v, outdated)
            }
            Tool::Deno => match parse_deno_version(&raw) {
                Some((a, b, c)) => (format!("{a}.{b}.{c}"), deno_is_outdated((a, b, c))),
                None => (raw.trim().to_string(), false),
            },
            Tool::Ffmpeg => (raw.lines().next().unwrap_or("").trim().to_string(), false),
        };
        return ToolReport {
            tool,
            state: if outdated { ToolState::Outdated } else { ToolState::Ok },
            version: Some(version),
            source: Some(source),
            path: Some(path),
        };
    }
    ToolReport {
        tool,
        state: ToolState::Missing,
        version: None,
        source: None,
        path: None,
    }
}

/// Scans all tools against the real PATH, concurrently, in `Tool::ALL` order.
pub async fn scan(app_bin: &Path) -> Vec<ToolReport> {
    let path_var = std::env::var_os("PATH");
    let today = today_days();
    let one = |tool: Tool| {
        let cands = candidates(tool, app_bin, path_var.as_deref());
        async move { scan_tool(tool, cands, today, |t, p| async move { probe(t, &p).await }).await }
    };
    let (ytdlp, deno, ffmpeg) = tokio::join!(one(Tool::Ytdlp), one(Tool::Deno), one(Tool::Ffmpeg));
    vec![ytdlp, deno, ffmpeg]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::deps::version::parse_ytdlp_date;
    use std::collections::HashMap;
    use std::ffi::OsString;

    fn touch(dir: &Path, name: &str) -> PathBuf {
        std::fs::create_dir_all(dir).unwrap();
        let p = dir.join(name);
        std::fs::write(&p, b"").unwrap();
        p
    }

    fn fake_probe(
        map: HashMap<PathBuf, Option<String>>,
    ) -> impl Fn(Tool, PathBuf) -> std::future::Ready<Option<String>> {
        move |_, p| std::future::ready(map.get(&p).cloned().flatten())
    }

    #[test]
    fn candidates_put_the_app_copy_before_path_entries() {
        let root = std::env::temp_dir().join(format!("arcfall-locate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let app = root.join("app");
        let d1 = root.join("d1");
        let d2 = root.join("d2");
        let empty = root.join("empty");
        std::fs::create_dir_all(&empty).unwrap();
        let a = touch(&app, "ffmpeg.exe");
        let p1 = touch(&d1, "ffmpeg.exe");
        let p2 = touch(&d2, "ffmpeg.exe");
        let path_var: OsString =
            std::env::join_paths([&empty, &d1, &d2, &d1]).unwrap();
        let got = candidates(Tool::Ffmpeg, &app, Some(&path_var));
        assert_eq!(
            got,
            vec![
                (a, ToolSource::App),
                (p1, ToolSource::System),
                (p2, ToolSource::System)
            ]
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn scan_skips_an_app_copy_that_fails_to_run() {
        let app = PathBuf::from("app/yt-dlp.exe");
        let sys = PathBuf::from("sys/yt-dlp.exe");
        let cands = vec![(app.clone(), ToolSource::App), (sys.clone(), ToolSource::System)];
        let today = parse_ytdlp_date("2026.12.11").unwrap();

        let map = HashMap::from([(app.clone(), None), (sys.clone(), Some("2026.12.06".to_string()))]);
        let r = scan_tool(Tool::Ytdlp, cands.clone(), today, fake_probe(map)).await;
        assert_eq!(r.state, ToolState::Ok);
        assert_eq!(r.source, Some(ToolSource::System));
        assert_eq!(r.path, Some(sys.clone()));

        let map = HashMap::from([(app, None), (sys, None)]);
        let r = scan_tool(Tool::Ytdlp, cands, today, fake_probe(map)).await;
        assert_eq!(r.state, ToolState::Missing);
        assert_eq!(r.version, None);
    }

    #[tokio::test]
    async fn scan_marks_old_system_ytdlp_outdated() {
        let sys = PathBuf::from("sys/yt-dlp.exe");
        let map = HashMap::from([(sys.clone(), Some("2026.01.01".to_string()))]);
        let today = parse_ytdlp_date("2026.12.11").unwrap();
        let r = scan_tool(Tool::Ytdlp, vec![(sys, ToolSource::System)], today, fake_probe(map)).await;
        assert_eq!(r.state, ToolState::Outdated);
        assert_eq!(r.source, Some(ToolSource::System));
    }

    #[tokio::test]
    async fn scan_reduces_deno_output_to_the_version() {
        let sys = PathBuf::from("sys/deno.exe");
        let map = HashMap::from([(sys.clone(), Some("deno 2.1.0 (stable, release, x86_64-pc-windows-msvc)".to_string()))]);
        let r = scan_tool(Tool::Deno, vec![(sys, ToolSource::System)], 0, fake_probe(map)).await;
        assert_eq!(r.state, ToolState::Outdated);
        assert_eq!(r.version.as_deref(), Some("2.1.0"));
    }
}
