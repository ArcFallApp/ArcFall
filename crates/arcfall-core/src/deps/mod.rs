pub mod version;
pub mod locate;
pub mod runtime;
pub mod verify;
pub mod sources;
pub mod net;
pub mod install;
pub mod gate;

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tool {
    Ytdlp,
    Deno,
    Ffmpeg,
}

impl Tool {
    pub const ALL: [Tool; 3] = [Tool::Ytdlp, Tool::Deno, Tool::Ffmpeg];

    pub fn exe_name(self) -> &'static str {
        match self {
            Tool::Ytdlp => "yt-dlp.exe",
            Tool::Deno => "deno.exe",
            Tool::Ffmpeg => "ffmpeg.exe",
        }
    }

    pub fn key(self) -> &'static str {
        match self {
            Tool::Ytdlp => "ytdlp",
            Tool::Deno => "deno",
            Tool::Ffmpeg => "ffmpeg",
        }
    }

    pub fn from_key(key: &str) -> Option<Tool> {
        Tool::ALL.into_iter().find(|t| t.key() == key)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolSource {
    App,
    System,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolState {
    Ok,
    Outdated,
    Missing,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolReport {
    pub tool: Tool,
    pub state: ToolState,
    pub version: Option<String>,
    pub source: Option<ToolSource>,
    #[serde(skip)]
    pub path: Option<PathBuf>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_keys_round_trip() {
        for t in Tool::ALL {
            assert_eq!(Tool::from_key(t.key()), Some(t));
        }
        assert_eq!(Tool::from_key("node"), None);
    }

    #[test]
    fn report_serializes_without_path() {
        let r = ToolReport {
            tool: Tool::Ytdlp,
            state: ToolState::Outdated,
            version: Some("2026.01.01".into()),
            source: Some(ToolSource::System),
            path: Some(PathBuf::from("C:/x/yt-dlp.exe")),
        };
        let v = serde_json::to_value(&r).unwrap();
        assert!(v.get("path").is_none());
        assert_eq!(v["tool"], "ytdlp");
        assert_eq!(v["state"], "outdated");
        assert_eq!(v["source"], "system");
    }
}
