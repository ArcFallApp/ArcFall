//! The follow state kept in `follow.json` (camelCase, shared with the renderer).

use serde::{Deserialize, Serialize};

/// The most channels one install follows (keeps the checks light on the sites).
pub const MAX_CHANNELS: usize = 200;
/// The most video rows a channel keeps in `follow.json`.
pub const MAX_ROWS: usize = 50;

/// How often the channels are checked (one setting for all of them).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Interval {
    M30,
    #[default]
    H1,
    H3,
    H6,
    D1,
}

impl Interval {
    pub fn secs(self) -> u64 {
        match self {
            Interval::M30 => 30 * 60,
            Interval::H1 => 3600,
            Interval::H3 => 3 * 3600,
            Interval::H6 => 6 * 3600,
            Interval::D1 => 24 * 3600,
        }
    }
}

/// The pause menu: 1, 3, 7 or 10 days, or until the user resumes it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PauseChoice {
    Days(u32),
    UntilResumed,
}

/// Where a channel's videos go.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum FolderChoice {
    /// The profile's download folder \ the channel's name.
    #[default]
    ChannelSubfolder,
    /// The profile's download folder itself.
    DownloadFolder,
    /// A folder the user picked (an allowed root).
    Custom(String),
}

/// What happened to one video of a channel, as its row on the channel page says.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VideoState {
    Done,
    Downloading,
    Queued,
    /// Already there when the channel was added.
    BeforeAdd,
    Error(String),
    /// Live or not started yet: downloads once it has ended.
    LiveWaiting,
    /// Came out while the channel was paused and the user chose Skip.
    PausedWindow,
    /// Came out while the channel was paused; waits for Download / Skip.
    PendingDecision,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoRow {
    pub id: String,
    pub url: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub thumb: Option<String>,
    /// Unix seconds.
    #[serde(default)]
    pub published: Option<i64>,
    pub state: VideoState,
    /// The download job this row started, while its card can still report on it.
    #[serde(default)]
    pub job_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pause {
    /// Unix seconds.
    pub since: i64,
    /// Unix seconds; `None` = until the user resumes it.
    #[serde(default)]
    pub until: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    /// File-safe id, also the name of its seen file (`follow/<key>.txt`).
    pub key: String,
    pub url: String,
    /// `"youtube"` or yt-dlp's extractor key in lower case; the first word of a seen line.
    pub site: String,
    #[serde(default)]
    pub yt_channel_id: Option<String>,
    /// The YouTube `@handle` at the time it was added, if yt-dlp gave one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handle: Option<String>,
    pub name: String,
    #[serde(default)]
    pub avatar: Option<String>,
    pub profile_id: String,
    #[serde(default)]
    pub folder: FolderChoice,
    #[serde(default)]
    pub shorts: bool,
    #[serde(default)]
    pub live_recordings: bool,
    #[serde(default)]
    pub paused: Option<Pause>,
    pub added_at: i64,
    #[serde(default)]
    pub last_check: Option<i64>,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub unseen_badge: u32,
    #[serde(default)]
    pub videos: Vec<VideoRow>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FollowState {
    pub version: u32,
    pub interval: Interval,
    pub tray_hint_shown: bool,
    pub channels: Vec<Channel>,
}

impl Default for FollowState {
    fn default() -> Self {
        Self { version: 1, interval: Interval::default(), tray_hint_shown: false, channels: Vec::new() }
    }
}

/// `site` + `id` as a file name: lower case, `[a-z0-9_-]` kept, the rest `_`, at most 80.
pub fn channel_key(site: &str, id: &str) -> String {
    format!("{site}_{id}")
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-' { c } else { '_' })
        .take(80)
        .collect()
}

/// New rows go first; a row whose id is already there replaces it in place. At most `MAX_ROWS`.
pub fn push_rows(ch: &mut Channel, rows: Vec<VideoRow>) {
    for row in rows.into_iter().rev() {
        match ch.videos.iter_mut().find(|known| known.id == row.id) {
            Some(known) => *known = row,
            None => ch.videos.insert(0, row),
        }
    }
    ch.videos.truncate(MAX_ROWS);
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn row(id: &str, state: VideoState) -> VideoRow {
        VideoRow {
            id: id.into(),
            url: format!("https://www.youtube.com/watch?v={id}"),
            title: Some(format!("T {id}")),
            thumb: None,
            published: Some(1_700_000_000),
            state,
            job_id: None,
        }
    }

    pub(crate) fn channel(key: &str) -> Channel {
        Channel {
            key: key.into(),
            url: "https://www.youtube.com/@x".into(),
            site: "youtube".into(),
            yt_channel_id: Some("UCabc".into()),
            handle: None,
            name: "X".into(),
            avatar: None,
            profile_id: "default".into(),
            folder: FolderChoice::ChannelSubfolder,
            shorts: false,
            live_recordings: false,
            paused: None,
            added_at: 1_700_000_000,
            last_check: None,
            last_error: None,
            unseen_badge: 0,
            videos: Vec::new(),
        }
    }

    #[test]
    fn interval_seconds() {
        assert_eq!(Interval::M30.secs(), 1800);
        assert_eq!(Interval::H1.secs(), 3600);
        assert_eq!(Interval::H3.secs(), 3 * 3600);
        assert_eq!(Interval::H6.secs(), 6 * 3600);
        assert_eq!(Interval::D1.secs(), 24 * 3600);
        assert_eq!(Interval::default(), Interval::H1);
    }

    #[test]
    fn channel_key_is_file_safe() {
        assert_eq!(channel_key("youtube", "UC-x/y"), "youtube_uc-x_y");
        assert_eq!(channel_key("vimeo", "a b:c\\d"), "vimeo_a_b_c_d");
        assert_eq!(channel_key("youtube", &"z".repeat(200)).len(), 80);
    }

    #[test]
    fn push_rows_keeps_newest_50_and_updates_same_id() {
        let mut ch = channel("k");
        push_rows(&mut ch, (0..50).rev().map(|n| row(&format!("v{n}"), VideoState::BeforeAdd)).collect());
        assert_eq!(ch.videos.len(), 50);
        assert_eq!(ch.videos[0].id, "v49");
        push_rows(&mut ch, vec![row("new2", VideoState::Queued), row("new1", VideoState::Queued)]);
        assert_eq!(ch.videos.len(), MAX_ROWS);
        assert_eq!(ch.videos[0].id, "new2");
        assert_eq!(ch.videos[1].id, "new1");
        assert_eq!(ch.videos.last().unwrap().id, "v2", "the oldest two fell off");
        push_rows(&mut ch, vec![row("v10", VideoState::Done)]);
        assert_eq!(ch.videos.len(), MAX_ROWS);
        let v10 = ch.videos.iter().position(|r| r.id == "v10").unwrap();
        assert_eq!(ch.videos[v10].state, VideoState::Done);
        assert_eq!(ch.videos[0].id, "new2", "an update keeps its place");
    }

    #[test]
    fn state_serializes_camel_case_with_readable_enums() {
        let mut ch = channel("k");
        ch.folder = FolderChoice::Custom("D:/V".into());
        ch.videos.push(row("a", VideoState::Error("boom".into())));
        let s = FollowState { channels: vec![ch], ..FollowState::default() };
        let v = serde_json::to_value(&s).unwrap();
        assert_eq!(v["interval"], "h1");
        assert_eq!(v["trayHintShown"], false);
        assert_eq!(v["channels"][0]["ytChannelId"], "UCabc");
        assert_eq!(v["channels"][0]["folder"], serde_json::json!({ "custom": "D:/V" }));
        assert_eq!(v["channels"][0]["videos"][0]["state"], serde_json::json!({ "error": "boom" }));
        assert_eq!(serde_json::to_value(VideoState::LiveWaiting).unwrap(), "liveWaiting");
        assert_eq!(serde_json::to_value(PauseChoice::Days(7)).unwrap(), serde_json::json!({ "days": 7 }));
        assert_eq!(serde_json::to_value(PauseChoice::UntilResumed).unwrap(), "untilResumed");
        assert_eq!(serde_json::to_value(FolderChoice::ChannelSubfolder).unwrap(), "channelSubfolder");
    }
}
