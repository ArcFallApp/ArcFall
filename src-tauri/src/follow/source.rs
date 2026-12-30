//! Where a check gets a channel's latest videos: the YouTube feeds first, yt-dlp's channel list
//! when a feed fails (and always on other sites).

use std::collections::HashSet;

use super::model::Channel;
use super::rss::{self, Feed};

/// One video a channel lists.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub id: String,
    pub url: String,
    pub title: Option<String>,
    /// Unix seconds.
    pub published: Option<i64>,
    pub thumb: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SourceError {
    Http(u16),
    /// 429 or YouTube's bot check: the whole pass stops.
    Blocked,
    Parse(String),
    Network(String),
}

impl std::fmt::Display for SourceError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SourceError::Http(code) => write!(f, "HTTP {code}"),
            SourceError::Blocked => write!(f, "blocked"),
            SourceError::Parse(why) => write!(f, "{why}"),
            SourceError::Network(why) => write!(f, "{why}"),
        }
    }
}

/// A channel tab yt-dlp lists (YouTube only; other sites have no tabs).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tab {
    Videos,
    Shorts,
    Streams,
}

/// What the add window shows about a channel, and what follow keeps of it.
#[derive(Debug, Clone, PartialEq, Eq, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelInfo {
    pub name: String,
    pub channel_id: Option<String>,
    /// `"youtube"` or yt-dlp's extractor key in lower case.
    pub site: String,
    pub avatar: Option<String>,
    pub count: Option<u64>,
    /// The YouTube `@handle`, so another link of the channel is known without asking again.
    pub handle: Option<String>,
}

/// How many entries the yt-dlp list asks for.
pub const FLAT_LIMIT: u32 = 30;

fn host_of(url: &str) -> Option<&str> {
    let rest = url.split_once("://")?.1;
    let host = rest.split(['/', '?', '#']).next()?;
    Some(host.rsplit('@').next().unwrap_or(host))
}

pub fn is_youtube(url: &str) -> bool {
    matches!(
        host_of(url).map(|h| h.to_ascii_lowercase()).as_deref(),
        Some("youtube.com" | "www.youtube.com" | "m.youtube.com")
    )
}

/// `Some("not a channel")` for a YouTube link that is not a channel's (a video, a Short, a
/// playlist): the rule of the add window's `channelUrl` — /@name, /channel/UC…, /c/name,
/// /user/name, then at most one of videos / shorts / streams / featured. Other sites: `None`.
pub fn refuses_as_not_channel(url: &str) -> Option<&'static str> {
    let url = url.trim();
    let host = host_of(url)?.to_ascii_lowercase();
    if host == "youtu.be" || host.ends_with(".youtu.be") {
        return Some("not a channel");
    }
    if !is_youtube(url) {
        return None;
    }
    let path = url.split_once("://").and_then(|(_, r)| r.split_once('/')).map_or("", |(_, p)| p);
    let path = path.split(['?', '#']).next().unwrap_or_default();
    let segs: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    let is = |s: &str, w: &str| s.eq_ignore_ascii_case(w);
    let tail = match segs.as_slice() {
        [h, rest @ ..] if h.len() > 1 && h.starts_with('@') => rest,
        [k, id, rest @ ..] if is(k, "channel") => {
            let ok = id.len() > 2 && id.get(..2).is_some_and(|p| p.eq_ignore_ascii_case("uc")) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
            if !ok {
                return Some("not a channel");
            }
            rest
        }
        [k, _, rest @ ..] if is(k, "c") || is(k, "user") => rest,
        _ => return Some("not a channel"),
    };
    match tail {
        [] => None,
        [t] if ["videos", "shorts", "streams", "featured"].iter().any(|w| is(t, w)) => None,
        _ => Some("not a channel"),
    }
}

/// How a YouTube channel link names its channel, when it does by id or handle.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum YtIdentity {
    /// `UC…`, as written (ids are case-sensitive).
    Id(String),
    /// `@name` in lower case (handles are not).
    Handle(String),
}

pub fn youtube_identity(url: &str) -> Option<YtIdentity> {
    let url = url.trim();
    if !is_youtube(url) || refuses_as_not_channel(url).is_some() {
        return None;
    }
    let path = url.split_once("://").and_then(|(_, r)| r.split_once('/')).map(|(_, p)| p)?;
    let mut segs = path.split(['?', '#']).next().unwrap_or_default().split('/').filter(|s| !s.is_empty());
    match segs.next()? {
        h if h.starts_with('@') => Some(YtIdentity::Handle(h.to_lowercase())),
        k if k.eq_ignore_ascii_case("channel") => segs.next().map(|id| YtIdentity::Id(id.to_string())),
        _ => None,
    }
}

/// A YouTube channel link with its tab replaced by `tab` (`…/@x/videos`); other sites unchanged.
pub fn tab_url(url: &str, tab: Tab) -> String {
    if !is_youtube(url) {
        return url.to_string();
    }
    let base = url.split(['?', '#']).next().unwrap_or(url).trim_end_matches('/');
    let base = ["/videos", "/shorts", "/streams", "/featured", "/live", "/playlists", "/community", "/about"]
        .iter()
        .find_map(|t| base.strip_suffix(t))
        .unwrap_or(base);
    let tab = match tab {
        Tab::Videos => "videos",
        Tab::Shorts => "shorts",
        Tab::Streams => "streams",
    };
    format!("{base}/{tab}")
}

/// `--ignore-config --no-plugin-dirs --flat-playlist -J --playlist-end 30` + the profile's network args + `-- <url with tab>`.
pub fn flat_args(url: &str, tab: Tab, net: &[String]) -> Result<Vec<String>, String> {
    let limit = FLAT_LIMIT.to_string();
    let mut argv: Vec<String> = crate::download::metadata_service::QUERY_ISOLATION
        .iter()
        .chain(["--encoding", "utf-8", "--flat-playlist", "-J", "--playlist-end", limit.as_str()].iter())
        .map(|s| s.to_string())
        .collect();
    argv.extend(net.iter().cloned());
    crate::security::url_policy::with_yt_dlp_url_arg(&argv, &tab_url(url, tab))
}

/// yt-dlp's `-J --flat-playlist` answer → the channel and its entries.
pub fn parse_flat(json: &[u8]) -> Result<(ChannelInfo, Vec<Entry>), String> {
    let v: serde_json::Value = serde_json::from_slice(json).map_err(|e| format!("yt-dlp list: {e}"))?;
    if !v.is_object() {
        return Err("yt-dlp list: not a list".to_string());
    }
    let text = |v: &serde_json::Value, key: &str| v.get(key).and_then(|x| x.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let entries: Vec<Entry> = v
        .get("entries")
        .and_then(|e| e.as_array())
        .map(|list| {
            list.iter()
                .filter_map(|e| {
                    let id = text(e, "id")?;
                    Some(Entry {
                        url: text(e, "url").unwrap_or_else(|| id.clone()),
                        title: text(e, "title"),
                        published: e.get("timestamp").and_then(|t| t.as_f64()).map(|t| t as i64),
                        thumb: e
                            .get("thumbnails")
                            .and_then(|t| t.as_array())
                            .and_then(|t| t.last())
                            .and_then(|t| text(t, "url")),
                        id,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let first_ie = v
        .get("entries")
        .and_then(|e| e.as_array())
        .and_then(|list| list.iter().find_map(|e| text(e, "ie_key")));
    let site = first_ie
        .or_else(|| text(&v, "extractor_key"))
        .unwrap_or_default()
        .to_lowercase();
    // An empty YouTube channel has no entry to name "Youtube", only the tab extractor.
    let site = if site == "youtubetab" { "youtube".to_string() } else { site };
    let avatar = v.get("thumbnails").and_then(|t| t.as_array()).and_then(|list| {
        list.iter()
            .find(|t| t.get("id").and_then(|i| i.as_str()) == Some("avatar_uncropped"))
            .and_then(|t| text(t, "url"))
    });
    let handle = text(&v, "uploader_id").filter(|h| site == "youtube" && h.len() > 1 && h.starts_with('@'));
    let info = ChannelInfo {
        name: text(&v, "channel").or_else(|| text(&v, "uploader")).or_else(|| text(&v, "title")).unwrap_or_default(),
        channel_id: text(&v, "channel_id"),
        site,
        avatar,
        count: v.get("playlist_count").and_then(|c| c.as_u64()),
        handle,
    };
    Ok((info, entries))
}

/// True for yt-dlp's "too many requests" / bot-check errors.
pub fn is_blocked_error(line: &str) -> bool {
    let lower = line.to_lowercase();
    lower.contains("http error 429") || lower.contains("too many requests") || lower.contains("confirm you're not a bot") || lower.contains("confirm you’re not a bot")
}

/// Keeps the first entry of each id.
fn dedupe(entries: Vec<Entry>) -> Vec<Entry> {
    let mut seen = HashSet::new();
    entries.into_iter().filter(|e| seen.insert(e.id.clone())).collect()
}

async fn list_tab(url: &str, tab: Tab, net: &[String]) -> Result<(ChannelInfo, Vec<Entry>), SourceError> {
    let args = flat_args(url, tab, net).map_err(SourceError::Parse)?;
    let out = crate::download::metadata_service::run_prepared_query(&args, net, 60_000)
        .await
        .map_err(|line| if is_blocked_error(&line) { SourceError::Blocked } else { SourceError::Network(line) })?;
    parse_flat(&out).map_err(SourceError::Parse)
}

/// The feeds / tabs a channel's switches open.
fn feeds_of(ch: &Channel) -> Vec<(Feed, Tab)> {
    let mut feeds = vec![(Feed::Uploads, Tab::Videos)];
    if ch.shorts {
        feeds.push((Feed::Shorts, Tab::Shorts));
    }
    if ch.live_recordings {
        feeds.push((Feed::Live, Tab::Streams));
    }
    feeds
}

/// A feed that failed is replaced by yt-dlp's list, unless YouTube is refusing requests (429):
/// asking yt-dlp then would only add to the block.
fn feed_failure_tries_ytdlp(err: &SourceError) -> bool {
    *err != SourceError::Blocked
}

/// What a channel's list gave: its entries, and the ids each RSS feed listed (empty when yt-dlp
/// listed it).
pub type Listed = (Vec<Entry>, Vec<Vec<String>>);

/// The channel's latest entries. YouTube with a channel id: every open feed by RSS; if any feed
/// fails, every open tab by yt-dlp instead. Other sites: yt-dlp, no tabs. No `client` (a proxy
/// reqwest cannot use): yt-dlp only.
pub async fn list_entries(ch: &Channel, client: Option<&reqwest::Client>, net: &[String]) -> Result<Listed, SourceError> {
    if ch.site == "youtube" {
        if let (Some(id), Some(client)) = (ch.yt_channel_id.as_deref(), client) {
            match list_by_rss(ch, id, client).await {
                Ok(listed) => return Ok(listed),
                Err(err) if !feed_failure_tries_ytdlp(&err) => return Err(err),
                Err(err) => log::info!("follow: feed of {} failed ({err}), using yt-dlp", ch.key),
            }
        }
        return list_by_ytdlp(ch, net).await.map(|e| (e, Vec::new()));
    }
    let (_, entries) = list_tab(&ch.url, Tab::Videos, net).await?;
    Ok((entries, Vec::new()))
}

async fn list_by_rss(ch: &Channel, channel_id: &str, client: &reqwest::Client) -> Result<Listed, SourceError> {
    let mut all = Vec::new();
    let mut feeds = Vec::new();
    for (feed, _) in feeds_of(ch) {
        let id = rss::playlist_id(channel_id, feed).ok_or_else(|| SourceError::Parse("not a UC id".into()))?;
        let entries = rss::fetch_rss(client, &rss::rss_url(&id)).await?;
        feeds.push(entries.iter().map(|e| e.id.clone()).collect());
        all.extend(entries);
    }
    Ok((dedupe(all), feeds))
}

/// yt-dlp over every open tab (YouTube) — also what a check uses when RSS missed too much.
pub async fn list_by_ytdlp(ch: &Channel, net: &[String]) -> Result<Vec<Entry>, SourceError> {
    let mut all = Vec::new();
    for (_, tab) in feeds_of(ch) {
        let (_, entries) = list_tab(&ch.url, tab, net).await?;
        all.extend(entries);
    }
    Ok(dedupe(all))
}

/// One tab's latest entries (a feed the user just switched on).
pub async fn list_one_tab(url: &str, tab: Tab, net: &[String]) -> Result<Vec<Entry>, SourceError> {
    list_tab(url, tab, net).await.map(|(_, entries)| entries)
}

/// The add window's look-up: the channel's name, id, site and latest list.
pub async fn probe_channel(url: &str, net: &[String]) -> Result<(ChannelInfo, Vec<Entry>), SourceError> {
    list_tab(url, Tab::Videos, net).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_blocked_feed_does_not_fall_back_to_ytdlp() {
        assert!(!feed_failure_tries_ytdlp(&SourceError::Blocked));
        assert!(feed_failure_tries_ytdlp(&SourceError::Http(503)));
        assert!(feed_failure_tries_ytdlp(&SourceError::Network("timeout".into())));
    }

    #[test]
    fn flat_args_add_tab_and_limit() {
        let args = flat_args("https://www.youtube.com/@x", Tab::Videos, &["--proxy".into(), "http://p".into()]).unwrap();
        let joined = args.join(" ");
        // A yt-dlp.conf or plugin folder found by yt-dlp must not change what the list asks for.
        assert_eq!(&args[..2], ["--ignore-config", "--no-plugin-dirs"]);
        assert!(joined.contains("--flat-playlist"));
        assert!(joined.contains("-J"));
        let end = args.iter().position(|a| a == "--playlist-end").unwrap();
        assert_eq!(args[end + 1], "30");
        assert!(joined.contains("--proxy http://p"));
        assert_eq!(args.last().unwrap(), "https://www.youtube.com/@x/videos");
        assert_eq!(args[args.len() - 2], "--");
    }

    #[test]
    fn tab_url_replaces_a_tab_and_leaves_other_sites() {
        assert_eq!(tab_url("https://www.youtube.com/@x/featured", Tab::Shorts), "https://www.youtube.com/@x/shorts");
        assert_eq!(tab_url("https://www.youtube.com/channel/UCa/videos/", Tab::Streams), "https://www.youtube.com/channel/UCa/streams");
        assert_eq!(tab_url("https://youtube.com/c/name?si=1", Tab::Videos), "https://youtube.com/c/name/videos");
        assert_eq!(tab_url("https://vimeo.com/someone", Tab::Videos), "https://vimeo.com/someone");
        assert!(is_youtube("https://m.youtube.com/@x"));
        assert!(!is_youtube("https://notyoutube.com/@x"));
    }

    #[test]
    fn parse_flat_reads_channel_and_entries() {
        let json = br#"{
            "_type": "playlist", "id": "UCabc", "channel": "Chan", "channel_id": "UCabc",
            "title": "Chan - Videos", "playlist_count": 120, "extractor_key": "YoutubeTab",
            "thumbnails": [{"url": "https://yt/banner.jpg", "id": "banner_uncropped"}, {"url": "https://yt/avatar.jpg", "id": "avatar_uncropped"}],
            "entries": [
                {"_type": "url", "ie_key": "Youtube", "id": "v1", "url": "https://www.youtube.com/watch?v=v1", "title": "One",
                 "thumbnails": [{"url": "https://i.ytimg.com/vi/v1/hq.jpg"}], "timestamp": 1700000000},
                {"_type": "url", "ie_key": "Youtube", "id": "v2", "url": "https://www.youtube.com/watch?v=v2", "title": null},
                {"_type": "url", "ie_key": "Youtube", "url": "https://www.youtube.com/watch?v=noid"}
            ]
        }"#;
        let (info, entries) = parse_flat(json).unwrap();
        assert_eq!(info, ChannelInfo {
            name: "Chan".into(),
            channel_id: Some("UCabc".into()),
            site: "youtube".into(),
            avatar: Some("https://yt/avatar.jpg".into()),
            count: Some(120),
            handle: None,
        });
        assert_eq!(entries.len(), 2, "an entry without an id is dropped");
        assert_eq!(entries[0], Entry {
            id: "v1".into(),
            url: "https://www.youtube.com/watch?v=v1".into(),
            title: Some("One".into()),
            published: Some(1_700_000_000),
            thumb: Some("https://i.ytimg.com/vi/v1/hq.jpg".into()),
        });
        assert_eq!(entries[1].title, None);
    }

    #[test]
    fn parse_flat_on_another_site_uses_its_extractor() {
        let json = br#"{"_type": "playlist", "title": "someone", "uploader": "Some One", "extractor_key": "VimeoUser",
            "entries": [{"ie_key": "Vimeo", "id": "123", "url": "https://vimeo.com/123", "title": "V"}]}"#;
        let (info, entries) = parse_flat(json).unwrap();
        assert_eq!(info.name, "Some One");
        assert_eq!(info.site, "vimeo");
        assert_eq!(info.channel_id, None);
        assert_eq!(entries[0].id, "123");
        assert!(parse_flat(b"not json").is_err());
    }

    #[test]
    fn parse_flat_of_an_empty_youtube_channel_is_still_youtube() {
        let json = br#"{"_type": "playlist", "channel": "New", "channel_id": "UCnew", "extractor_key": "YoutubeTab", "entries": []}"#;
        let (info, entries) = parse_flat(json).unwrap();
        assert_eq!((info.site.as_str(), entries.len()), ("youtube", 0));
    }

    #[test]
    fn only_youtube_channel_links_are_youtube_channels() {
        for ok in ["https://www.youtube.com/@x", "https://youtube.com/@x/videos/", "https://m.youtube.com/channel/UCab-c?x=1",
                   "https://www.youtube.com/c/Name", "https://www.youtube.com/user/name/streams", "https://www.youtube.com/@x#top"] {
            assert!(refuses_as_not_channel(ok).is_none(), "{ok}");
        }
        for bad in ["https://www.youtube.com/watch?v=abc", "https://youtu.be/abc", "https://www.youtube.com/shorts/abc",
                    "https://www.youtube.com/playlist?list=PL1", "https://www.youtube.com/@x/playlists", "https://www.youtube.com/channel/xyz", "https://www.youtube.com/channel/ğx"] {
            assert_eq!(refuses_as_not_channel(bad), Some("not a channel"), "{bad}");
        }
        // Other sites are judged by yt-dlp.
        assert!(refuses_as_not_channel("https://vimeo.com/123").is_none());
    }

    #[test]
    fn youtube_links_name_their_channel_by_id_or_handle() {
        assert_eq!(youtube_identity("https://m.youtube.com/channel/UCab-c/videos?x=1"), Some(YtIdentity::Id("UCab-c".into())));
        assert_eq!(youtube_identity("https://www.youtube.com/@Some.One/shorts"), Some(YtIdentity::Handle("@some.one".into())));
        assert_eq!(youtube_identity("https://www.youtube.com/c/Name"), None);
        assert_eq!(youtube_identity("https://www.youtube.com/watch?v=abc"), None);
        assert_eq!(youtube_identity("https://vimeo.com/@x"), None);
    }

    #[test]
    fn parse_flat_refuses_what_is_not_a_list() {
        assert!(parse_flat(b"null").is_err());
        assert!(parse_flat(b"[1]").is_err());
    }

    #[test]
    fn parse_flat_keeps_the_youtube_handle() {
        let json = br#"{"_type": "playlist", "channel": "C", "channel_id": "UCc", "uploader_id": "@Cee", "entries": [{"ie_key": "Youtube", "id": "v"}]}"#;
        assert_eq!(parse_flat(json).unwrap().0.handle.as_deref(), Some("@Cee"));
        let other = br#"{"_type": "playlist", "uploader_id": "@x", "extractor_key": "Vimeo", "entries": []}"#;
        assert_eq!(parse_flat(other).unwrap().0.handle, None, "only YouTube handles");
    }

    #[test]
    fn blocked_errors() {
        assert!(is_blocked_error("ERROR: [youtube] x: Sign in to confirm you're not a bot. Use --cookies"));
        assert!(is_blocked_error("ERROR: Unable to download API page: HTTP Error 429: Too Many Requests"));
        assert!(!is_blocked_error("ERROR: [youtube:tab] x: This channel does not exist."));
    }
}
