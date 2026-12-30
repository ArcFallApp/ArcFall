// Process supervisor: the spawn/kill/line-forwarding primitives for yt-dlp.
//
// 1. `spawn_process` starts yt-dlp for a job.
// 2. `stop_process_tree` kills a process and its whole tree (`taskkill /T /F`; the app targets
//    Windows only).
// 3. `wire_process` reads both output streams line-by-line and forwards each non-empty line to
//    the actor as `DownloadCommand::LineReceived`.
//
// What a line or an exit means (progress, paused/cancelled/completed/error state, starting the
// next queued job) is decided by the actor in `manager.rs`. `wire_process` only reports that the
// process exited (via `DownloadCommand::ProcessExited`).

use std::process::Stdio;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use tokio::io::AsyncReadExt;
use tokio::process::Child;

use super::cookie_copy::{with_private_cookie_copy, CookieCopy, PreparedArgs};

use super::manager::DownloadCommand;
use super::state::DownloadJob;
use crate::security::url_policy::assert_valid_url;

/// Windows' `CREATE_NO_WINDOW` flag: no console window for the child. Only meaningful (and only compiles) on
/// Windows, which matches this project's Windows-only target.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// The argument vector a download process really gets: the URL after `--` re-validated, the
/// cookie file checked, and `--cookies` pointed at a private copy (`cookie_copy`) whose guard must
/// outlive the process.
fn prepare_spawn_args(job: &DownloadJob, args: &[String]) -> Result<PreparedArgs, String> {
    // Locate the last "--" separator and re-validate the argument right after it.
    let separator_index = args.iter().rposition(|a| a == "--");
    let separator_index = match separator_index {
        Some(idx) if idx < args.len() - 1 => idx,
        _ => {
            return Err("Invalid yt-dlp arguments: missing '--' URL separator.".to_string());
        }
    };
    // `safeArgs = [...args]; safeArgs[separatorIndex + 1] = assertValidUrl(...)`.
    let mut safe_args = args.to_vec();
    safe_args[separator_index + 1] = assert_valid_url(&safe_args[separator_index + 1])?;
    // Every run (start, queued start, resume) — yt-dlp would silently run logged out instead.
    // A cookie file that browser cookies replace is not sent, so it is not checked.
    if let (None, Some(cookies)) = (job.options.browser_cookies, &job.options.cookie_file) {
        if !std::path::Path::new(cookies).is_file() {
            return Err("The cookie file was not found.".to_string());
        }
    }
    with_private_cookie_copy(&safe_args)
}

/// `args` is the already-finished yt-dlp argument vector from `args_builder::build_args` — this function does
/// not rebuild it. As defense-in-depth (even though `build_args` / `with_yt_dlp_url_arg` already validated it
/// upstream), the URL argument immediately after the last `--` separator is re-validated with
/// `assert_valid_url` before spawning, and the (possibly re-normalized) result is substituted back into a
/// local copy of `args` before it's handed to `Command`, rather than discarding the re-validated value.
/// Returns `Err` instead of panicking if that re-validation fails, or if `args` doesn't have the expected `--
/// <url>` shape at all.
///
/// No stdin; stdout and stderr piped; the parent's environment inherited; run in the job's
/// output folder.
///
/// The returned `CookieCopy` (if any) must be kept until the process exits.
pub fn spawn_process(job: &DownloadJob, args: &[String]) -> Result<(Child, Option<CookieCopy>), String> {
    let (safe_args, cookie_copy) = prepare_spawn_args(job, args)?;

    let mut command = crate::deps::runtime::ytdlp_command();
    command
        .args(&safe_args)
        .current_dir(&job.output_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);

    log::info!("Spawning yt-dlp {}", crate::download::args_builder::redact_args(&safe_args).join(" "));

    let child = command.spawn().map_err(|err| {
        if err.kind() == std::io::ErrorKind::NotFound {
            "yt-dlp executable not found".to_string()
        } else {
            err.to_string()
        }
    })?;
    Ok((child, cookie_copy))
}

/// Runs `taskkill /PID <pid> /T /F` to
/// kill the process and its whole tree. This resolves to `false` (and logs a
/// warning) rather than propagating an error when `taskkill` itself fails to run or reports
/// failure — the caller only needs a best-effort success/fail signal, not the exact cause.
pub async fn stop_process_tree(pid: u32) -> bool {
    let mut command = std::process::Command::new("taskkill");
    command.args(["/PID", &pid.to_string(), "/T", "/F"]);

    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);

    match tokio::task::spawn_blocking(move || command.output()).await {
        Ok(Ok(output)) => {
            if output.status.success() {
                true
            } else {
                log::warn!(
                    "taskkill failed for pid {pid}: {}",
                    String::from_utf8_lossy(&output.stderr)
                );
                false
            }
        }
        Ok(Err(err)) => {
            log::warn!("taskkill failed for pid {pid}: {err}");
            false
        }
        Err(join_err) => {
            log::warn!("taskkill task failed for pid {pid}: {join_err}");
            false
        }
    }
}

/// Reads `child`'s stdout and stderr
/// concurrently, line by line, and sends every non-empty line to the actor as
/// `DownloadCommand::LineReceived`. Note this is NOT the same as `tokio::io::AsyncBufReadExt::lines()`/
/// `next_line()`: those only split on `\n` (with CRLF handling that strips one trailing `\r`
/// immediately before a `\n`), they do NOT treat a bare mid-buffer `\r` as its own line boundary
/// — e.g. a chunk like
/// `"50%\r60%\r70%\n"` must come through as three lines (`"50%"`, `"60%"`, `"70%"`), not one line
/// containing embedded `\r` characters. `forward_lines` below does its own byte-level `\r`->`\n`
/// normalization for exactly this reason — see its doc comment.
///
/// Everything downstream of "a line arrived" — output candidates, progress parsing, log storage,
/// status broadcasts — happens in the actor's `LineReceived` handler (see `manager.rs`).
///
/// Once `child`'s stdout/stderr readers both finish (i.e. both pipes closed, which happens when
/// the process exits) this awaits the child's exit status and sends exactly one
/// `DownloadCommand::ProcessExited` to the actor; what the exit means is decided there
/// (see module doc comment).
///
/// `child` must have been spawned with piped stdout/stderr (i.e. via `spawn_process` above) —
/// this function does nothing (aside from awaiting the exit status) for streams that are `None`.
pub async fn wire_process(
    id: String,
    mut child: Child,
    cookie_copy: Option<CookieCopy>,
    sender: tokio::sync::mpsc::Sender<DownloadCommand>,
) {
    // Every event carries the pid of the process it came from, so the actor can drop events from
    // a stale process whose job id has since been reused.
    let pid = child.id().unwrap_or(0);
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let stdout_task = stdout.map(|s| {
        let id = id.clone();
        let sender = sender.clone();
        tokio::spawn(forward_lines(id, pid, s, false, sender))
    });
    let stderr_task = stderr.map(|s| {
        let id = id.clone();
        let sender = sender.clone();
        tokio::spawn(forward_lines(id, pid, s, true, sender))
    });

    if let Some(task) = stdout_task {
        let _ = task.await;
    }
    if let Some(task) = stderr_task {
        let _ = task.await;
    }

    let exit_code = match child.wait().await {
        Ok(status) => status.code(),
        Err(err) => {
            log::warn!("failed to wait on child process for {id}: {err}");
            None
        }
    };
    // The process is gone: its private cookie copy goes too.
    drop(cookie_copy);

    let _ = sender
        .send(DownloadCommand::ProcessExited {
            id,
            pid,
            exit_code,
        })
        .await;
}

/// Reads `reader` in raw chunks, normalizes `\r` to `\n` at the
/// byte level, then splits on `\n` and forwards every non-empty resulting line to the actor as
/// `DownloadCommand::LineReceived`. This deliberately does NOT use
/// `tokio::io::AsyncBufReadExt::lines()` — that only splits on `\n`, so a bare mid-chunk `\r`
/// (e.g. a carriage-return progress redraw with no `\n`, or ffmpeg-style postprocessor output)
/// would come through embedded inside one oversized line instead of as its own line boundary.
///
/// Byte-level `\r`->`\n` replacement is safe to do before UTF-8 decoding here: both are single
/// ASCII bytes (`0x0D`/`0x0A`), and no valid UTF-8 continuation byte (`0x80..=0xBF`) or
/// multi-byte sequence lead byte collides with either value, so this can't corrupt a multi-byte
/// character that happens to straddle a `\r`.
///
/// Unterminated bytes are buffered across reads, so a line that straddles two chunks still comes
/// through as one line; a line is emitted once a `\n` (post-normalization) is found, or at EOF for
/// whatever's left over.
///
/// Shared by both the stdout and stderr readers in `wire_process`; `from_stderr` tells the actor
/// which stream a line came from.
async fn forward_lines<R>(id: String, pid: u32, mut reader: R, from_stderr: bool, sender: tokio::sync::mpsc::Sender<DownloadCommand>)
where
    R: tokio::io::AsyncRead + Unpin,
{
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 8192];

    loop {
        match reader.read(&mut chunk).await {
            Ok(0) => {
                // EOF — flush whatever's left as a final line, even without a terminating `\n`.
                if !buf.is_empty() {
                    emit_line(&id, pid, &buf, from_stderr, &sender).await;
                }
                break;
            }
            Ok(n) => {
                let old_len = buf.len();
                buf.extend_from_slice(&chunk[..n]);
                // Normalize `\r` to `\n` so it acts as a
                // line boundary too, before splitting. Only the newly-appended bytes need this;
                // anything already in `buf` was normalized (and had no trailing `\r` left
                // un-normalized) on a previous iteration.
                for byte in &mut buf[old_len..] {
                    if *byte == b'\r' {
                        *byte = b'\n';
                    }
                }

                // Split off complete lines (up to and including each `\n`); leave any trailing
                // partial line buffered for the next read.
                let mut consumed = 0;
                while let Some(rel_pos) = buf[consumed..].iter().position(|&b| b == b'\n') {
                    let line_end = consumed + rel_pos;
                    if line_end > consumed && !emit_line(&id, pid, &buf[consumed..line_end], from_stderr, &sender).await {
                        return; // actor is gone; nothing left to forward to.
                    }
                    consumed = line_end + 1;
                }
                buf.drain(0..consumed);
            }
            Err(err) => {
                log::warn!("error reading process output for {id}: {err}");
                break;
            }
        }
    }
}

/// Decodes `bytes` as UTF-8 (lossily — malformed sequences become U+FFFD rather than halting the
/// stream) and, if the result is non-empty, sends it to the actor as `DownloadCommand::
/// LineReceived`` — empty lines are dropped, not forwarded).
/// Returns `false` if the actor is no longer reachable, so the caller can stop reading.
async fn emit_line(id: &str, pid: u32, bytes: &[u8], from_stderr: bool, sender: &tokio::sync::mpsc::Sender<DownloadCommand>) -> bool {
    let line = String::from_utf8_lossy(bytes).into_owned();
    if line.is_empty() {
        return true;
    }
    sender
        .send(DownloadCommand::LineReceived {
            id: id.to_string(),
            pid,
            line,
            from_stderr,
        })
        .await
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::process::Command;
    use tokio::sync::mpsc;

    fn sample_job() -> DownloadJob {
        DownloadJob {
            id: "job-1".to_string(),
            url: "https://example.com/video".to_string(),
            quality: "720p".to_string(),
            format: "mp4".to_string(),
            output_dir: std::env::temp_dir().to_string_lossy().to_string(),
            title: "~".to_string(),
            output_template: None,
            options: Default::default(),
        }
    }

    #[test]
    fn a_missing_cookie_file_stops_every_spawn() {
        // Resume and queued starts spawn without going through download:start's checks; yt-dlp
        // itself would silently run logged out.
        let mut job = sample_job();
        let missing = std::env::temp_dir().join("arcfall-no-such-cookies-file.txt");
        let _ = std::fs::remove_file(&missing);
        job.options.cookie_file = Some(missing.to_string_lossy().to_string());
        let args: Vec<String> = ["--", "https://example.com/video"].map(String::from).to_vec();
        let err = spawn_process(&job, &args).expect_err("must not spawn");
        assert!(err.contains("cookie file"), "{err}");
        assert!(!err.contains("arcfall-no-such-cookies-file"), "{err}");
    }

    #[test]
    fn browser_cookies_skip_missing_file_at_spawn() {
        // Browser cookies replace the cookie file, so a deleted one must not stop the run.
        let mut job = sample_job();
        let missing = std::env::temp_dir().join("arcfall-no-such-cookies-file-2.txt");
        let _ = std::fs::remove_file(&missing);
        job.options.cookie_file = Some(missing.to_string_lossy().to_string());
        job.options.browser_cookies = Some(crate::settings::model::CookieBrowser::Firefox);
        let args: Vec<String> = ["--cookies-from-browser=firefox", "--", "https://example.com/video"].map(String::from).to_vec();
        assert!(prepare_spawn_args(&job, &args).is_ok());
    }

    #[test]
    fn the_spawned_process_gets_a_private_copy_of_the_cookie_file() {
        // yt-dlp writes its jar back to --cookies at exit; the user's own file must never be it.
        let dir = std::env::temp_dir().join(format!("arcfall-spawn-cookies-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let user_file = dir.join("cookies.txt");
        std::fs::write(&user_file, "# Netscape HTTP Cookie File\n").unwrap();
        let mut job = sample_job();
        job.options.cookie_file = Some(user_file.to_string_lossy().to_string());
        let args: Vec<String> =
            [format!("--cookies={}", user_file.display()), "--".into(), "https://example.com/video".into()].to_vec();

        let (out, copy) = prepare_spawn_args(&job, &args).unwrap();
        let copy = copy.expect("a private copy");
        assert_eq!(out[0], format!("--cookies={}", copy.path().display()));
        assert_ne!(copy.path(), user_file.as_path());
    }

    // ---- spawn_process argument validation -------------------------------------------------
    // These don't require yt-dlp to be installed: an invalid-args error is returned before the
    // process is ever spawned.

    #[test]
    fn spawn_process_rejects_args_missing_the_separator() {
        let job = sample_job();
        let args = vec!["--newline".to_string()];
        let result = spawn_process(&job, &args);
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("separator"));
    }

    #[test]
    fn spawn_process_rejects_args_where_separator_is_the_last_element() {
        let job = sample_job();
        let args = vec!["--newline".to_string(), "--".to_string()];
        let result = spawn_process(&job, &args);
        assert!(result.is_err());
    }

    #[test]
    fn spawn_process_rejects_invalid_url_after_separator() {
        let job = sample_job();
        let args = vec!["--newline".to_string(), "--".to_string(), "not-a-url".to_string()];
        let result = spawn_process(&job, &args);
        assert!(result.is_err());
    }

    #[test]
    fn spawn_process_rejects_flag_shaped_url_after_separator() {
        let job = sample_job();
        let args = vec![
            "--newline".to_string(),
            "--".to_string(),
            "--exec=rm -rf /".to_string(),
        ];
        let result = spawn_process(&job, &args);
        assert!(result.is_err());
    }

    // Note: a "spawn_process actually launches yt-dlp successfully" test is intentionally not
    // included here — it would require yt-dlp to be installed and on PATH, which cargo test cannot
    // assume. The argument-validation behavior above (the part of spawn_process that doesn't
    // depend on yt-dlp existing) is covered instead.

    // ---- wire_process line forwarding -------------------------------------------------------
    // Spawns a real short-lived child process directly via tokio::process::Command (bypassing
    // spawn_process, which hardcodes the "yt-dlp" binary name) to prove the line-splitting/
    // filtering and ProcessExited-notification behavior without depending on yt-dlp being
    // installed.

    fn spawn_powershell_script(script: &str) -> Child {
        Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("powershell should be available on Windows")
    }

    fn spawn_cmd_echo(lines: &[&str]) -> Child {
        // `cmd /C echo ...` has quirky whitespace handling around `&`-joined commands (it tends
        // to leak stray spaces into the echoed text), which would make this test flaky for
        // reasons unrelated to what it's testing. `powershell -Command "Write-Output '...'; ..."`
        // gives exact control over each line, including a truly empty one, so the empty-line
        // filter is actually exercised.
        let script: String = lines
            .iter()
            .map(|line| format!("Write-Output '{}'", line.replace('\'', "''")))
            .collect::<Vec<_>>()
            .join("; ");
        spawn_powershell_script(&script)
    }

    #[tokio::test]
    async fn wire_process_forwards_non_empty_lines_and_drops_blank_ones() {
        let child = spawn_cmd_echo(&["hello", "", "world"]);
        let (sender, mut receiver) = mpsc::channel(16);

        wire_process("job-1".to_string(), child, None, sender).await;

        let mut lines = Vec::new();
        let mut exit_code = None;
        while let Ok(cmd) = receiver.try_recv() {
            match cmd {
                DownloadCommand::LineReceived { line, .. } => lines.push(line),
                DownloadCommand::ProcessExited { exit_code: code, .. } => exit_code = Some(code),
                _ => {}
            }
        }

        assert_eq!(lines, vec!["hello".to_string(), "world".to_string()]);
        assert_eq!(exit_code, Some(Some(0)));
    }

    #[tokio::test]
    async fn wire_process_sends_process_exited_after_streams_close() {
        let child = spawn_cmd_echo(&["done"]);
        let (sender, mut receiver) = mpsc::channel(16);

        wire_process("job-2".to_string(), child, None, sender).await;

        let mut saw_exit = false;
        while let Ok(cmd) = receiver.try_recv() {
            if let DownloadCommand::ProcessExited { id, exit_code, .. } = cmd {
                assert_eq!(id, "job-2");
                assert_eq!(exit_code, Some(0));
                saw_exit = true;
            }
        }
        assert!(saw_exit, "wire_process must notify the actor when the process exits");
    }

    #[tokio::test]
    async fn wire_process_treats_bare_carriage_returns_as_line_boundaries() {
        // Regression test: a chunk containing bare `\r` characters with no `\n` (e.g. a
        // carriage-return progress redraw, as ffmpeg/postprocessor output can produce) must be
        // split into separate lines — NOT
        // forwarded as a single line with embedded `\r` bytes, which is what
        // `tokio::io::AsyncBufReadExt::lines()` (splits only on `\n`) would have done.
        //
        // `[Console]::Out.Write(...)` (rather than `Write-Output`, which appends PowerShell's own
        // line terminator) gives exact control over the raw bytes written: this writes literally
        // "50%\r60%\r70%\n" as a single chunk.
        let child = spawn_powershell_script("[Console]::Out.Write(\"50%`r60%`r70%`n\")");
        let (sender, mut receiver) = mpsc::channel(16);

        wire_process("job-cr".to_string(), child, None, sender).await;

        let mut lines = Vec::new();
        while let Ok(cmd) = receiver.try_recv() {
            if let DownloadCommand::LineReceived { line, .. } = cmd {
                lines.push(line);
            }
        }

        assert_eq!(
            lines,
            vec!["50%".to_string(), "60%".to_string(), "70%".to_string()],
            "bare \\r characters must split lines the same way \\n does"
        );
    }

    #[tokio::test]
    async fn wire_process_flags_which_stream_each_line_came_from() {
        // `ProcessExited`'s error message uses the last stderr text, so the actor must know which stream a
        // line came from.
        let child = spawn_powershell_script(
            "[Console]::Out.Write(\"out-line`n\"); [Console]::Error.Write(\"err-line`n\")",
        );
        let (sender, mut receiver) = mpsc::channel(16);

        wire_process("job-streams".to_string(), child, None, sender).await;

        let mut seen = Vec::new();
        while let Ok(cmd) = receiver.try_recv() {
            if let DownloadCommand::LineReceived { line, from_stderr, .. } = cmd {
                seen.push((line, from_stderr));
            }
        }
        seen.sort();
        assert_eq!(seen, vec![("err-line".to_string(), true), ("out-line".to_string(), false)]);
    }

    // ---- stop_process_tree -------------------------------------------------------------------

    #[tokio::test]
    async fn stop_process_tree_kills_a_real_long_running_process() {
        // `ping -t` runs indefinitely until killed.
        let mut child = std::process::Command::new("ping")
            .args(["-t", "127.0.0.1"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("ping should be available on Windows");
        let pid = child.id();

        let killed = stop_process_tree(pid).await;
        assert!(killed, "taskkill should report success for a real running pid");

        // Give the OS a moment to actually tear the process down, then confirm it's gone by
        // trying to wait on it non-blockingly repeatedly, bounded by a short timeout.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            if let Ok(Some(_status)) = child.try_wait() {
                break;
            }
            if std::time::Instant::now() > deadline {
                panic!("process was not terminated by stop_process_tree within the timeout");
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }

    #[tokio::test]
    async fn stop_process_tree_returns_false_for_a_pid_that_does_not_exist() {
        // A PID that (almost certainly) does not correspond to a running process. taskkill will
        // fail and stop_process_tree must report that as `false` rather than panicking.
        let killed = stop_process_tree(999_999).await;
        assert!(!killed);
    }
}
