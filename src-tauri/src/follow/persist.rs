//! `follow.json` and the per-channel seen files (`follow/<key>.txt`, yt-dlp archive lines).

use std::collections::HashSet;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use super::model::FollowState;

/// Missing → the default. Unreadable or broken → moved aside to `<path>.bad`, then the default,
/// so the app still opens.
pub fn load_state(path: &Path) -> FollowState {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return FollowState::default(),
        Err(err) => {
            log::warn!("could not read follow.json: {err}");
            set_aside(path);
            return FollowState::default();
        }
    };
    match serde_json::from_str(&text) {
        Ok(state) => state,
        Err(err) => {
            log::warn!("follow.json is broken, set aside: {err}");
            set_aside(path);
            FollowState::default()
        }
    }
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

fn set_aside(path: &Path) {
    let bad = with_suffix(path, ".bad");
    let _ = fs::remove_file(&bad);
    if let Err(err) = fs::rename(path, &bad) {
        log::warn!("could not set follow.json aside: {err}");
    }
}

/// Writes through a temp file and a rename, so a crash never leaves half a file.
pub fn save_state(path: &Path, s: &FollowState) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let text = serde_json::to_string(s).map_err(io::Error::other)?;
    let tmp = with_suffix(path, ".tmp");
    fs::write(&tmp, text)?;
    fs::rename(&tmp, path).inspect_err(|_| {
        let _ = fs::remove_file(&tmp);
    })
}

/// The seen lines (`youtube <id>`); a missing file is an empty set.
pub fn read_seen(path: &Path) -> HashSet<String> {
    fs::read_to_string(path)
        .map(|text| text.lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect())
        .unwrap_or_default()
}

/// Appends `lines`, one per line, creating the folder and the file when needed.
pub fn append_seen(path: &Path, lines: &[String]) -> io::Result<()> {
    if lines.is_empty() {
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut file = fs::OpenOptions::new().create(true).append(true).open(path)?;
    let mut text = String::new();
    for line in lines {
        text.push_str(line);
        text.push('\n');
    }
    file.write_all(text.as_bytes())
}

/// Deletes a channel's seen file (unfollow). A missing file is fine.
pub fn remove_channel_files(dir: &Path, key: &str) {
    let _ = fs::remove_file(dir.join(format!("{key}.txt")));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::follow::model::tests::channel;
    use crate::follow::model::Interval;
    use std::fs;
    use std::path::PathBuf;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("arcfall-follow-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn state_round_trips() {
        let d = dir("round");
        let p = d.join("follow.json");
        assert_eq!(load_state(&p), FollowState::default(), "missing file is the default");
        let s = FollowState { interval: Interval::H6, tray_hint_shown: true, channels: vec![channel("k1")], ..FollowState::default() };
        save_state(&p, &s).unwrap();
        assert_eq!(load_state(&p), s);
        assert!(!d.join("follow.json.tmp").exists());
        // Written often (every row change): one compact line, not indented text.
        assert!(!std::fs::read_to_string(&p).unwrap().contains('\n'));
    }

    #[test]
    fn corrupt_state_is_set_aside() {
        let d = dir("corrupt");
        let p = d.join("follow.json");
        fs::write(&p, "{\"channels\": [ {\"key\": ").unwrap();
        assert_eq!(load_state(&p), FollowState::default());
        assert!(d.join("follow.json.bad").exists());
        assert!(!p.exists());
    }

    #[test]
    fn seen_append_then_read() {
        let d = dir("seen");
        let p = d.join("follow").join("youtube_ucabc.txt");
        assert!(read_seen(&p).is_empty());
        append_seen(&p, &["youtube abc".into(), "youtube def".into()]).unwrap();
        append_seen(&p, &["youtube abc".into()]).unwrap();
        let seen = read_seen(&p);
        assert_eq!(seen.len(), 2);
        assert!(seen.contains("youtube abc") && seen.contains("youtube def"));
        remove_channel_files(&d.join("follow"), "youtube_ucabc");
        assert!(!p.exists());
        remove_channel_files(&d.join("follow"), "youtube_ucabc");
    }
}
