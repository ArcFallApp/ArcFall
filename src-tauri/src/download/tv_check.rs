//! "TV'de oynasın": after the download, does the file really hold H.264 + AAC in an MP4?
//! When it does not, the card says the TV may not play it.

use serde_json::Value;

/// `true` when a TV may not play the file: not an `.mp4`/`.m4v`, or a video stream that is not
/// H.264 (an attached cover picture does not count), or an audio stream that is not AAC.
/// Subtitles and data streams do not matter. Output that cannot be read warns nothing.
pub fn tv_warning(path: &str, probe_json: &[u8]) -> bool {
    let Ok(doc) = serde_json::from_slice::<Value>(probe_json) else {
        return false;
    };
    let Some(streams) = doc["streams"].as_array().filter(|s| !s.is_empty()) else {
        return false;
    };
    let ext = std::path::Path::new(path)
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if ext != "mp4" && ext != "m4v" {
        return true;
    }
    streams.iter().any(|s| {
        let codec = s["codec_name"].as_str().unwrap_or("");
        match s["codec_type"].as_str() {
            Some("video") => s["disposition"]["attached_pic"].as_i64() != Some(1) && codec != "h264",
            Some("audio") => codec != "aac",
            _ => false,
        }
    })
}

/// Runs ffprobe on the finished file and asks `tv_warning`. A failed run warns nothing.
pub fn probe_tv_warning(path: &str) -> bool {
    // ArcFall hands over absolute paths; one starting with `-` would read as an option.
    if path.starts_with('-') {
        return false;
    }
    let mut cmd = crate::deps::runtime::ffprobe_command();
    cmd.args(["-v", "error", "-show_entries", "stream=codec_name,codec_type:stream_disposition=attached_pic", "-of", "json"])
        .arg(path);
    match output_within(cmd, PROBE_LIMIT) {
        Some(out) if out.status.success() => tv_warning(path, &out.stdout),
        Some(out) => {
            log::warn!("ffprobe could not read the file for the TV check (exit {:?})", out.status.code());
            false
        }
        None => false,
    }
}

/// How long the card may wait for ffprobe before it finishes without a TV note.
const PROBE_LIMIT: std::time::Duration = std::time::Duration::from_secs(15);

/// Runs `cmd` and returns its output, or `None` when it does not start or is still running at
/// `limit` (then it is killed). The card waits on this, so a hung program must not hold it.
fn output_within(mut cmd: std::process::Command, limit: std::time::Duration) -> Option<std::process::Output> {
    use std::io::Read;
    use std::process::Stdio;
    let mut child = match cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn() {
        Ok(c) => c,
        Err(e) => {
            log::warn!("ffprobe did not run for the TV check: {e}");
            return None;
        }
    };
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        buf
    });
    let deadline = std::time::Instant::now() + limit;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let stdout = reader.join().unwrap_or_default();
                return Some(std::process::Output { status, stdout, stderr: Vec::new() });
            }
            Ok(None) if std::time::Instant::now() < deadline => std::thread::sleep(std::time::Duration::from_millis(50)),
            Ok(None) => {
                log::warn!("ffprobe took longer than {limit:?} for the TV check; stopped");
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Err(e) => {
                log::warn!("ffprobe could not be waited on for the TV check: {e}");
                let _ = child.kill();
                return None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hanging_probe_is_stopped_at_the_deadline() {
        let mut slow = std::process::Command::new("ping");
        slow.args(["-n", "8", "127.0.0.1"]);
        let start = std::time::Instant::now();
        assert!(output_within(slow, std::time::Duration::from_millis(400)).is_none());
        assert!(start.elapsed() < std::time::Duration::from_secs(3), "waited {:?}", start.elapsed());
    }

    #[test]
    fn a_quick_probe_gives_its_output() {
        let mut quick = std::process::Command::new("cmd");
        quick.args(["/C", "echo", "hi"]);
        let out = output_within(quick, std::time::Duration::from_secs(10)).expect("finished");
        assert!(out.status.success());
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "hi");
    }

    fn probe(streams: &[(&str, &str, i64)]) -> Vec<u8> {
        let list: Vec<Value> = streams
            .iter()
            .map(|(name, kind, pic)| serde_json::json!({"codec_name": name, "codec_type": kind, "disposition": {"attached_pic": pic}}))
            .collect();
        serde_json::to_vec(&serde_json::json!({ "streams": list })).unwrap()
    }

    const MP4: &str = r"C:\a\x.mp4";

    #[test]
    fn h264_aac_mp4_is_fine() {
        assert!(!tv_warning(MP4, &probe(&[("h264", "video", 0), ("aac", "audio", 0)])));
    }

    #[test]
    fn vp9_or_opus_warns() {
        assert!(tv_warning(MP4, &probe(&[("vp9", "video", 0), ("aac", "audio", 0)])));
        assert!(tv_warning(MP4, &probe(&[("h264", "video", 0), ("opus", "audio", 0)])));
        assert!(tv_warning(MP4, &probe(&[("av1", "video", 0), ("aac", "audio", 0)])));
    }

    #[test]
    fn attached_cover_is_not_a_video_stream() {
        assert!(!tv_warning(MP4, &probe(&[("h264", "video", 0), ("aac", "audio", 0), ("mjpeg", "video", 1)])));
    }

    #[test]
    fn other_container_warns() {
        let ok = probe(&[("h264", "video", 0), ("aac", "audio", 0)]);
        assert!(tv_warning(r"C:\a\x.webm", &ok));
        assert!(tv_warning(r"C:\a\x.mkv", &ok));
        assert!(!tv_warning(r"C:\a\x.M4V", &ok));
    }

    #[test]
    fn subtitle_streams_are_ignored() {
        assert!(!tv_warning(MP4, &probe(&[("h264", "video", 0), ("aac", "audio", 0), ("mov_text", "subtitle", 0)])));
    }

    #[test]
    fn unreadable_probe_output_warns_nothing() {
        assert!(!tv_warning(MP4, b""));
        assert!(!tv_warning(MP4, b"not json"));
        assert!(!tv_warning(MP4, br#"{"streams":[]}"#));
    }
}
