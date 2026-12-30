//! YouTube's channel feeds: `feeds/videos.xml?playlist_id=UULF…` (uploads without Shorts and
//! streams), `UUSH…` (Shorts), `UULV…` (stream recordings). Each lists the latest 15.

use once_cell::sync::Lazy;
use regex::Regex;

use super::source::{Entry, SourceError};

/// The only address the follow check asks without yt-dlp.
pub const RSS_PREFIX: &str = "https://www.youtube.com/feeds/videos.xml?playlist_id=";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Feed {
    Uploads,
    Shorts,
    Live,
}

/// `UC…` channel id → the feed's playlist id; `None` for an id that does not start with `UC`.
pub fn playlist_id(channel_id: &str, feed: Feed) -> Option<String> {
    let rest = channel_id.strip_prefix("UC").filter(|rest| !rest.is_empty())?;
    let prefix = match feed {
        Feed::Uploads => "UULF",
        Feed::Shorts => "UUSH",
        Feed::Live => "UULV",
    };
    Some(format!("{prefix}{rest}"))
}

pub fn rss_url(playlist_id: &str) -> String {
    format!("{RSS_PREFIX}{playlist_id}")
}

/// The `<entry>` blocks of a feed, newest first as YouTube lists them.
pub fn parse_rss(xml: &str) -> Result<Vec<Entry>, String> {
    static FEED: Lazy<Regex> = Lazy::new(|| Regex::new(r"<feed[\s>]").unwrap());
    static ENTRY: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)<entry>(.*?)</entry>").unwrap());
    static VIDEO_ID: Lazy<Regex> = Lazy::new(|| Regex::new(r"<yt:videoId>([^<]+)</yt:videoId>").unwrap());
    static TITLE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)<title>(.*?)</title>").unwrap());
    static PUBLISHED: Lazy<Regex> = Lazy::new(|| Regex::new(r"<published>([^<]+)</published>").unwrap());
    static THUMB: Lazy<Regex> = Lazy::new(|| Regex::new(r#"<media:thumbnail\s+url="([^"]+)""#).unwrap());

    if !FEED.is_match(xml) {
        return Err("not a YouTube feed".to_string());
    }
    let capture = |re: &Regex, text: &str| re.captures(text).map(|c| decode_entities(c[1].trim()));
    Ok(ENTRY
        .captures_iter(xml)
        .filter_map(|block| {
            let body = &block[1];
            let id = capture(&VIDEO_ID, body).filter(|id| !id.is_empty())?;
            Some(Entry {
                url: format!("https://www.youtube.com/watch?v={id}"),
                title: capture(&TITLE, body).filter(|t| !t.is_empty()),
                published: capture(&PUBLISHED, body).and_then(|p| rfc3339_to_unix(&p)),
                thumb: capture(&THUMB, body),
                id,
            })
        })
        .collect())
}

/// The five XML entities YouTube writes (`&amp;` last, so `&amp;lt;` stays `&lt;`).
fn decode_entities(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&apos;", "'").replace("&amp;", "&")
}

/// `2026-12-27T16:00:27+00:00` (or `Z`) → Unix seconds.
fn rfc3339_to_unix(s: &str) -> Option<i64> {
    static RFC3339: Lazy<Regex> = Lazy::new(|| {
        Regex::new(r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$").unwrap()
    });
    let c = RFC3339.captures(s.trim())?;
    let n = |i: usize| c[i].parse::<i64>().ok();
    let (y, m, d) = (n(1)?, n(2)?, n(3)?);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    // Days since 1970-01-01 (Howard Hinnant's days_from_civil).
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    let mut secs = days * 86_400 + n(4)? * 3600 + n(5)? * 60 + n(6)?;
    if c.get(8).is_some() {
        let offset = n(9)? * 3600 + n(10)? * 60;
        secs -= if &c[8] == "+" { offset } else { -offset };
    }
    Some(secs)
}

/// Asks one feed. 429 → `Blocked`; any other non-200 → `Http`.
pub async fn fetch_rss(client: &reqwest::Client, url: &str) -> Result<Vec<Entry>, SourceError> {
    if !url.starts_with(RSS_PREFIX) {
        return Err(SourceError::Parse("not a feed address".to_string()));
    }
    let response = client.get(url).send().await.map_err(|e| SourceError::Network(e.to_string()))?;
    match response.status().as_u16() {
        200 => {}
        429 => return Err(SourceError::Blocked),
        code => return Err(SourceError::Http(code)),
    }
    let text = response.text().await.map_err(|e| SourceError::Network(e.to_string()))?;
    parse_rss(&text).map_err(SourceError::Parse)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn playlist_ids_from_uc_id() {
        assert_eq!(playlist_id("UCabc", Feed::Uploads).as_deref(), Some("UULFabc"));
        assert_eq!(playlist_id("UCabc", Feed::Shorts).as_deref(), Some("UUSHabc"));
        assert_eq!(playlist_id("UCabc", Feed::Live).as_deref(), Some("UULVabc"));
        assert_eq!(playlist_id("xyz", Feed::Uploads), None);
        assert_eq!(playlist_id("UC", Feed::Uploads), None);
        assert_eq!(rss_url("UULFabc"), "https://www.youtube.com/feeds/videos.xml?playlist_id=UULFabc");
    }

    #[test]
    fn parses_rss_entries() {
        let entries = parse_rss(include_str!("testdata/uulf.xml")).unwrap();
        assert_eq!(entries.len(), 3);
        let first = &entries[0];
        assert_eq!(first.id, "hbVNV68LKy4");
        assert_eq!(first.url, "https://www.youtube.com/watch?v=hbVNV68LKy4");
        assert_eq!(first.title.as_deref(), Some("take to the skies & \"more\" with @MichelleKhare"));
        assert_eq!(first.published, Some(1_798_387_227));
        assert_eq!(first.thumb.as_deref(), Some("https://i1.ytimg.com/vi/hbVNV68LKy4/hqdefault.jpg"));
        assert_eq!(entries[2].id, "0HCad9I0hag");
    }

    #[test]
    fn bad_xml_is_parse_error() {
        assert!(parse_rss("<!DOCTYPE html><html><title>Error 503</title></html>").is_err());
        assert!(parse_rss("").is_err());
    }

    #[test]
    fn an_empty_feed_is_no_entries() {
        let xml = "<?xml version=\"1.0\"?><feed xmlns=\"http://www.w3.org/2005/Atom\"><title>X</title></feed>";
        assert_eq!(parse_rss(xml).unwrap(), Vec::new());
    }

    #[test]
    fn rfc3339_offsets() {
        assert_eq!(rfc3339_to_unix("2026-12-27T16:00:27+00:00"), Some(1_798_387_227));
        assert_eq!(rfc3339_to_unix("2026-12-27T16:00:27Z"), Some(1_798_387_227));
        assert_eq!(rfc3339_to_unix("2026-12-26T18:00:40+03:00"), Some(1_798_297_240));
        assert_eq!(rfc3339_to_unix("yesterday"), None);
    }
}
