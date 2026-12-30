// The fixed field table of the file-name box (src/features/fileName/fields.json), shared with the
// renderer. Every yt-dlp field a template may name comes from here, never from the user.

use serde::Deserialize;
use std::sync::OnceLock;

const TABLE: &str = include_str!("../../../src/features/fileName/fields.json");

/// What a field holds; decides its bubble options and how its value is written.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum FieldKind {
    Date,
    Numeric,
    Boolean,
    List,
    String,
    /// Our Quality part: `height` followed by `p`, never in an audio download.
    Quality,
}

#[derive(Deserialize, Debug)]
pub struct FieldDef {
    pub key: String,
    /// The yt-dlp field expression (`uploader,channel` = the channel when there is no uploader).
    pub expr: String,
    /// Read only by the tests that check the groups; the window reads it from the same file.
    #[cfg(test)]
    pub group: String,
    #[serde(rename = "type")]
    pub kind: FieldKind,
    /// Written plainly (yt-dlp puts `NA` when missing); the rest are written only with a value.
    pub required: bool,
    /// A numeric field yt-dlp may give as a float: padding is `{:0N.0f}` (`{:0Nd}` raises there).
    #[serde(default)]
    pub float: bool,
    /// The example name's value (renderer only; kept here so the table parses whole).
    pub sample: String,
}

pub fn all() -> &'static [FieldDef] {
    static FIELDS: OnceLock<Vec<FieldDef>> = OnceLock::new();
    FIELDS.get_or_init(|| serde_json::from_str(TABLE).expect("fields.json is valid"))
}

pub fn field(key: &str) -> Option<&'static FieldDef> {
    all().iter().find(|f| f.key == key)
}

/// Whether the yt-dlp field `name` (one name of an expression such as `uploader,channel`) is
/// known to hold a number or a yes/no, never text. An unknown name is taken as text.
pub fn never_text(name: &str) -> bool {
    all().iter().any(|f| {
        matches!(f.kind, FieldKind::Numeric | FieldKind::Boolean | FieldKind::Quality) && f.expr.split(',').any(|n| n.trim() == name)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    fn keys_of(kind: FieldKind) -> HashSet<&'static str> {
        all().iter().filter(|f| f.kind == kind).map(|f| f.key.as_str()).collect()
    }

    fn set(items: &[&'static str]) -> HashSet<&'static str> {
        items.iter().copied().collect()
    }

    #[test]
    fn table_has_97_unique_fields_in_their_groups() {
        assert_eq!(all().len(), 97);
        let unique: HashSet<&str> = all().iter().map(|f| f.key.as_str()).collect();
        assert_eq!(unique.len(), 97);
        assert!(field("ext").is_none());
        let count = |g: &str| all().iter().filter(|f| f.group == g).count();
        let groups = [("common", 3), ("general", 54), ("playlist", 11), ("chapter", 3), ("episode", 8), ("track", 14), ("section", 4)];
        for (g, n) in groups {
            assert_eq!(count(g), n, "{g}");
        }
        let common: HashSet<&str> = all().iter().filter(|f| f.group == "common").map(|f| f.key.as_str()).collect();
        assert_eq!(common, set(&["title", "uploader", "quality"]));
    }

    #[test]
    fn types_follow_the_field_table() {
        assert_eq!(keys_of(FieldKind::Date), set(&["upload_date", "release_date", "modified_date"]));
        assert_eq!(keys_of(FieldKind::Boolean), set(&["is_live", "was_live", "playable_in_embed", "channel_is_verified"]));
        assert_eq!(
            keys_of(FieldKind::List),
            set(&["categories", "tags", "creators", "artists", "genres", "composers", "album_artists", "cast"])
        );
        assert_eq!(keys_of(FieldKind::Quality), set(&["quality"]));
        let numeric = keys_of(FieldKind::Numeric);
        for k in [
            "timestamp", "release_timestamp", "modified_timestamp", "duration", "view_count", "like_count", "comment_count",
            "channel_follower_count", "playlist_index", "playlist_count", "playlist_autonumber", "autonumber",
            "video_autonumber", "start_time", "end_time", "release_year", "average_rating", "age_limit", "epoch",
            "n_entries", "section_start", "section_end", "track_number", "disc_number", "season_number",
            "episode_number", "chapter_number", "section_number", "concurrent_view_count", "dislike_count",
            "repost_count", "save_count",
        ] {
            assert!(numeric.contains(k), "{k} is numeric");
        }
        for k in ["title", "duration_string", "uploader", "live_status", "album", "playlist_title", "id"] {
            assert_eq!(field(k).unwrap().kind, FieldKind::String, "{k}");
        }
    }

    #[test]
    fn required_set_matches_spec() {
        let required: HashSet<&str> = all().iter().filter(|f| f.required).map(|f| f.key.as_str()).collect();
        assert_eq!(
            required,
            set(&[
                "title", "fulltitle", "id", "display_id", "uploader", "upload_date", "extractor", "extractor_key",
                "webpage_url", "webpage_url_basename", "webpage_url_domain", "original_url", "epoch", "autonumber",
                "video_autonumber",
            ])
        );
    }

    #[test]
    fn every_expr_is_a_field_name() {
        for f in all() {
            let ok = !f.expr.is_empty()
                && f.expr.split(',').count() <= 2
                && f.expr.split(',').all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_lowercase() || c == '_'));
            assert!(ok, "{}: {}", f.key, f.expr);
            assert!(!f.sample.is_empty(), "{} has a sample", f.key);
        }
        assert_eq!(field("uploader").unwrap().expr, "uploader,channel");
        assert_eq!(field("quality").unwrap().expr, "height");
    }
}
