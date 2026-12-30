// Profile and app settings (Ayarlar ekranı, 1. aşama). Rust owns these: the UI reads and changes
// them only through `commands::settings_commands`, and every value is validated here.

use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::download::custom_template::validate_custom_template;
use crate::settings::file_name::{default_file_name, legacy_file_name, parse_sections, parse_sections_strict, Section};
use crate::settings::danger::{valid_extractor_args, validate_danger, DangerField};

/// The quality values the quality picker offers; one list shared with the UI
/// (`src/config/quality-values.json`), so a value the UI can pick is always one Rust accepts.
pub static QUALITY_VALUES: Lazy<Vec<String>> = Lazy::new(|| {
    serde_json::from_str(include_str!("../../../src/config/quality-values.json"))
        .expect("src/config/quality-values.json must be a JSON array of strings")
});

pub const MAX_PROFILE_NAME_CHARS: usize = 40;
pub const MAX_SUB_LANGS_CHARS: usize = 100;
pub const MIN_CONCURRENT: u8 = 1;
pub const MAX_CONCURRENT: u8 = 5;
pub const MAX_PROXY_CHARS: usize = 512;
pub const MAX_VIDEO_PASSWORD_CHARS: usize = 256;
pub const MAX_SPONSORBLOCK_API_CHARS: usize = 256;
pub const MAX_USER_AGENT_CHARS: usize = 512;
pub const MAX_FORMAT_SORT_CHARS: usize = 200;

/// A choice list setting: its JSON name is what the UI stores, `as_arg` what yt-dlp gets.
macro_rules! choice_enum {
    ($(#[$meta:meta])* $name:ident { $($(#[$vmeta:meta])* $variant:ident => $arg:literal),+ $(,)? }) => {
        #[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Default)]
        $(#[$meta])*
        pub enum $name {
            $($(#[$vmeta])* $variant),+
        }

        impl $name {
            pub fn as_arg(&self) -> &'static str {
                match self {
                    $($name::$variant => $arg),+
                }
            }
        }
    };
}

choice_enum!(
    /// `--audio-quality`: `best` is yt-dlp's `0` (today's fixed value).
    AudioQuality {
        #[default] #[serde(rename = "best")] Best => "0",
        #[serde(rename = "320k")] K320 => "320K",
        #[serde(rename = "256k")] K256 => "256K",
        #[serde(rename = "192k")] K192 => "192K",
        #[serde(rename = "128k")] K128 => "128K",
    }
);
choice_enum!(
    #[serde(rename_all = "lowercase")]
    RemuxTarget { #[default] None => "none", Mp4 => "mp4", Mkv => "mkv", Mov => "mov" }
);
choice_enum!(
    #[serde(rename_all = "lowercase")]
    RecodeTarget { #[default] None => "none", Mp4 => "mp4", Mkv => "mkv", Webm => "webm" }
);
choice_enum!(
    /// `--cookies-from-browser`: whose cookies yt-dlp reads (its default profile).
    #[serde(rename_all = "lowercase")]
    CookieBrowser {
        #[default] None => "none",
        Firefox => "firefox",
        Chrome => "chrome",
        Edge => "edge",
        Brave => "brave",
        Opera => "opera",
        Vivaldi => "vivaldi",
    }
);
choice_enum!(
    #[serde(rename_all = "lowercase")]
    SubConvert { #[default] None => "none", Srt => "srt", Vtt => "vtt", Ass => "ass" }
);
choice_enum!(
    /// `--retries`; 10 is yt-dlp's own default, so it adds no flag.
    Retries {
        #[serde(rename = "3")] R3 => "3",
        #[default] #[serde(rename = "10")] R10 => "10",
        #[serde(rename = "20")] R20 => "20",
        #[serde(rename = "infinite")] Infinite => "infinite",
    }
);
choice_enum!(
    /// `--concurrent-fragments`; 1 is yt-dlp's own default, so it adds no flag.
    Fragments {
        #[default] #[serde(rename = "1")] F1 => "1",
        #[serde(rename = "2")] F2 => "2",
        #[serde(rename = "4")] F4 => "4",
        #[serde(rename = "8")] F8 => "8",
    }
);
choice_enum!(
    /// SponsorBlock categories, in the order they are passed to yt-dlp.
    #[serde(rename_all = "snake_case")]
    SponsorCategory {
        #[default] Sponsor => "sponsor",
        Intro => "intro",
        Outro => "outro",
        Selfpromo => "selfpromo",
        Preview => "preview",
        Filler => "filler",
        Interaction => "interaction",
        MusicOfftopic => "music_offtopic",
    }
);

// Expert level (Ayarlar 3a). The default of each adds no flag.
choice_enum!(
    /// `--sleep-subtitles` seconds; sent only when subtitles are written or embedded.
    SleepSubtitles {
        #[default] #[serde(rename = "0")] S0 => "0",
        #[serde(rename = "1")] S1 => "1",
        #[serde(rename = "3")] S3 => "3",
        #[serde(rename = "5")] S5 => "5",
        #[serde(rename = "10")] S10 => "10",
    }
);
choice_enum!(
    /// `--fixup`; `detect_or_warn` is yt-dlp's own default.
    #[serde(rename_all = "camelCase")]
    Fixup { #[default] DetectOrWarn => "detect_or_warn", Warn => "warn", Never => "never", Force => "force" }
);
/// `--force-ipv4` / `--force-ipv6`: two flags of their own (args_builder::network_args), not a
/// value, so not a `choice_enum`.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Default)]
#[serde(rename_all = "lowercase")]
pub enum IpVersion {
    #[default]
    Any,
    V4,
    V6,
}
choice_enum!(
    /// `--sleep-requests` seconds.
    SleepRequests {
        #[default] #[serde(rename = "0")] S0 => "0",
        #[serde(rename = "1")] S1 => "1",
        #[serde(rename = "2")] S2 => "2",
        #[serde(rename = "5")] S5 => "5",
    }
);

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum AudioFormat {
    #[default]
    Mp3,
    M4a,
    Opus,
    Flac,
    Wav,
    Best,
}

impl AudioFormat {
    pub fn as_arg(&self) -> &'static str {
        match self {
            AudioFormat::Mp3 => "mp3",
            AudioFormat::M4a => "m4a",
            AudioFormat::Opus => "opus",
            AudioFormat::Flac => "flac",
            AudioFormat::Wav => "wav",
            AudioFormat::Best => "best",
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum SettingsLevel {
    #[default]
    Simple,
    Advanced,
    Expert,
}

/// "URL çubuğunda kar": the winter snow on the URL bar melts as you type, stays still, or is not there.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum UrlSnow {
    #[default]
    Melt,
    Still,
    Off,
}

/// One profile's "download recipe". Defaults are what ArcFall did before profiles carried
/// settings, so an untouched install downloads exactly as before.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ProfileSettings {
    pub output_dir: Option<String>,
    /// The file-name box's sections (settings/file_name.rs); the old `templateParts`,
    /// `templateSeparator`, `folderSplit` and `partOptions` are only read to build it.
    pub file_name: Vec<Section>,
    /// Expert mode's hand-written template, without the extension (download/custom_template.rs).
    /// When set it names the files instead of `file_name`.
    pub custom_template: Option<String>,
    pub audio_only: bool,
    pub quality: String,
    /// "TV'de oynasın": H.264 + AAC streams merged into an MP4 (download/args_builder.rs `tv_applies`).
    pub tv_playable: bool,
    pub audio_format: AudioFormat,
    pub write_subs: bool,
    pub sub_langs: String,
    pub embed_subs: bool,
    pub embed_thumbnail: bool,
    pub embed_metadata: bool,
    // Advanced level (Ayarlar 2. aşama).
    pub audio_quality: AudioQuality,
    pub audio_language: String,
    pub remux_video: RemuxTarget,
    pub recode_video: RecodeTarget,
    pub restrict_filenames: bool,
    pub overwrite: bool,
    pub auto_subs: bool,
    pub convert_subs: SubConvert,
    pub embed_chapters: bool,
    pub split_chapters: bool,
    pub write_thumbnail: bool,
    pub write_description: bool,
    /// Kept in `secrets.json` (settings/secrets.rs), never in store.json, an export or the settings
    /// view: filled in memory right before a download. Masked in logs.
    #[serde(skip)]
    pub video_password: String,
    /// Set only by the file-dialog command, never by a patch.
    pub cookie_file: Option<String>,
    /// The browser whose cookies are sent; kept when cookies are turned off.
    pub cookies_browser: CookieBrowser,
    /// Never stored `true` with `cookies_browser == None` (see `settle_cookies`).
    pub cookies_from_browser: bool,
    pub rate_limit: String,
    pub retries: Retries,
    pub concurrent_fragments: Fragments,
    pub sponsor_block: bool,
    pub sponsor_block_remove: Vec<SponsorCategory>,
    pub sponsor_block_mark: Vec<SponsorCategory>,
    pub use_archive: bool,
    /// Set only by the file-dialog command; `None` means `arcfall-arsiv.txt` in the output folder.
    pub archive_file: Option<String>,
    /// In `secrets.json`, like `video_password`.
    #[serde(skip)]
    pub proxy: String,
    /// `--username` / `--password` (Expert, Giriş ve çerezler); in `secrets.json`.
    #[serde(skip)]
    pub username: String,
    #[serde(skip)]
    pub password: String,
    // Expert level (Ayarlar 3a).
    pub format_sort: String,
    pub mtime: bool,
    pub sleep_subtitles: SleepSubtitles,
    pub write_info_json: bool,
    pub fixup: Fixup,
    pub no_part: bool,
    pub keep_fragments: bool,
    pub abort_on_unavailable_fragment: bool,
    /// Never exported: a profile from someone else could report what you watch to their server.
    pub sponsor_block_api: String,
    pub ip_version: IpVersion,
    pub user_agent: String,
    pub sleep_requests: SleepRequests,
    pub verbose: bool,
    // Expert level (Ayarlar 3b-2). The five dangerous ones (settings/danger.rs `DangerField`) are
    // written only by `profile_set_danger`, after Rust's own confirmation.
    pub no_check_certificates: bool,
    pub exec_before: String,
    pub exec_after: String,
    pub raw_args: String,
    pub extractor_args: String,
    pub postprocessor_args: String,
    /// `--add-headers`, one `Name: Value` per line (settings/danger.rs `normalize_headers`); in
    /// `secrets.json` like the passwords: a header may carry `Authorization` or `Cookie`.
    #[serde(skip)]
    pub headers: String,
}

impl Default for ProfileSettings {
    fn default() -> Self {
        Self {
            output_dir: None,
            file_name: default_file_name(),
            custom_template: None,
            audio_only: false,
            quality: "1080p".to_string(),
            tv_playable: false,
            audio_format: AudioFormat::Mp3,
            write_subs: false,
            sub_langs: "tr,en".to_string(),
            embed_subs: false,
            embed_thumbnail: false,
            embed_metadata: true,
            audio_quality: AudioQuality::Best,
            audio_language: String::new(),
            remux_video: RemuxTarget::None,
            recode_video: RecodeTarget::None,
            restrict_filenames: false,
            overwrite: false,
            auto_subs: false,
            convert_subs: SubConvert::None,
            // `--embed-metadata` already embeds chapters, so "on" is today's behaviour.
            embed_chapters: true,
            split_chapters: false,
            write_thumbnail: false,
            write_description: false,
            video_password: String::new(),
            cookie_file: None,
            cookies_browser: CookieBrowser::None,
            cookies_from_browser: false,
            rate_limit: String::new(),
            retries: Retries::R10,
            concurrent_fragments: Fragments::F1,
            sponsor_block: false,
            sponsor_block_remove: vec![SponsorCategory::Sponsor],
            sponsor_block_mark: Vec::new(),
            use_archive: false,
            archive_file: None,
            proxy: String::new(),
            username: String::new(),
            password: String::new(),
            format_sort: String::new(),
            mtime: false,
            sleep_subtitles: SleepSubtitles::S0,
            write_info_json: false,
            fixup: Fixup::DetectOrWarn,
            no_part: false,
            keep_fragments: false,
            abort_on_unavailable_fragment: false,
            sponsor_block_api: String::new(),
            ip_version: IpVersion::Any,
            user_agent: String::new(),
            sleep_requests: SleepRequests::S0,
            verbose: false,
            no_check_certificates: false,
            exec_before: String::new(),
            exec_after: String::new(),
            raw_args: String::new(),
            extractor_args: String::new(),
            postprocessor_args: String::new(),
            headers: String::new(),
        }
    }
}

impl ProfileSettings {
    /// The browser to send cookies from, when cookies are on and a browser is chosen.
    pub fn browser_cookies(&self) -> Option<CookieBrowser> {
        (self.cookies_from_browser && self.cookies_browser != CookieBrowser::None).then_some(self.cookies_browser)
    }

    /// "On" without a browser means off: picking "none" in Settings just turns cookies off.
    pub fn settle_cookies(&mut self) {
        if self.cookies_browser == CookieBrowser::None {
            self.cookies_from_browser = false;
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub settings: ProfileSettings,
}

/// Settings that apply to every profile ("TÜM PROFİLLER").
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub language: String,
    pub max_concurrent: u8,
    pub close_to_tray: bool,
    pub os_notifications: bool,
    pub auto_clear_completed: bool,
    pub decorations: bool,
    pub reduce_motion: bool,
    pub keep_ytdlp_updated: bool,
    /// Look for a new ArcFall release at start-up (at most daily) and offer it.
    pub check_app_updates: bool,
    pub settings_level: SettingsLevel,
    /// Smart Mode: pick the profile from the URL rules (`settings::url_rules`). Off for everyone
    /// at first; the old `preferences.smartMode` is not carried over (it never did anything).
    pub smart_mode: bool,
    /// Format sor "always" (Shift+click on ☰): every link sent asks for its format first.
    pub ask_format_always: bool,
    /// Parça seç "always" (Shift+click on ✂): every link sent asks which parts to download first.
    pub ask_parts_always: bool,
    /// One switch per decoration, under `decorations` (the main switch): they count only while it is on.
    pub decor_snowfall: bool,
    pub decor_turuk_snow: bool,
    pub decor_url_snow: UrlSnow,
    /// Off: every day is an ordinary day of its season (no special day, New Year's included).
    pub decor_special_days: bool,
    /// The openings (29 October, 23 April), the 10 November minute, the New Year countdown and 00.00.
    pub decor_moments: bool,
    pub decor_done_spark: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            language: "english".to_string(),
            max_concurrent: 3,
            close_to_tray: false,
            os_notifications: true,
            auto_clear_completed: false,
            decorations: true,
            reduce_motion: false,
            keep_ytdlp_updated: true,
            check_app_updates: true,
            settings_level: SettingsLevel::Simple,
            smart_mode: false,
            ask_format_always: false,
            ask_parts_always: false,
            decor_snowfall: true,
            decor_turuk_snow: true,
            decor_url_snow: UrlSnow::Melt,
            decor_special_days: true,
            decor_moments: true,
            decor_done_spark: true,
        }
    }
}

pub fn valid_language(value: &str) -> bool {
    matches!(value, "english" | "turkish")
}

/// `--sub-langs` value: `all` or comma-separated language codes. Nothing that could start a flag,
/// no spaces, no regex syntax.
pub fn valid_sub_langs(s: &str) -> bool {
    if s.is_empty() || s.chars().count() > MAX_SUB_LANGS_CHARS {
        return false;
    }
    s.split(',').enumerate().all(|(i, part)| {
        // yt-dlp's "-name" excludes a language; only after the first part, so the whole value
        // never starts with "-".
        let part = if i > 0 { part.strip_prefix('-').unwrap_or(part) } else { part };
        if part == "all" {
            return true;
        }
        let mut chars = part.chars();
        matches!(chars.next(), Some(c) if c.is_ascii_alphanumeric())
            && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
    })
}

static AUDIO_LANGUAGE_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$").unwrap());
static RATE_LIMIT_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[0-9]{1,6}(\.[0-9]{1,2})?[KMGkmg]?$").unwrap());
// scheme (lower-cased before matching), optional user:pass@, host (a name, an IPv4 address or a
// bracketed IPv6 address), optional port; ASCII digits only.
static PROXY_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"^(https?|socks4a?|socks5h?)://([^\s@/]+@)?(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.\-]+)(:([0-9]{1,5}))?/?$").unwrap()
});

/// Preferred audio track language: empty (the video's own audio) or a language code like `tr`, `en-US`.
pub fn valid_audio_language(s: &str) -> bool {
    s.is_empty() || AUDIO_LANGUAGE_RE.is_match(s)
}

/// `--limit-rate` value, upper-cased (`2m` → `2M`); `None` when it is not a plain rate.
pub fn normalize_rate_limit(s: &str) -> Option<String> {
    if s.is_empty() {
        return Some(String::new());
    }
    // 0 means "no limit" to yt-dlp: the opposite of a limit the user typed.
    let is_zero = s.trim_end_matches(|c: char| c.is_ascii_alphabetic()).chars().all(|c| c == '0' || c == '.');
    (RATE_LIMIT_RE.is_match(s) && !is_zero).then(|| s.to_ascii_uppercase())
}

/// The proxy as stored and passed to yt-dlp: trimmed, scheme lower-cased; `None` when it is not a
/// plain proxy address (or its port is not 1-65535).
pub fn normalize_proxy(s: &str) -> Option<String> {
    let s = s.trim();
    if s.is_empty() {
        return Some(String::new());
    }
    if s.chars().count() > MAX_PROXY_CHARS || s.chars().any(char::is_control) {
        return None;
    }
    let (scheme, rest) = s.split_once("://")?;
    let normalized = format!("{}://{rest}", scheme.to_ascii_lowercase());
    let caps = PROXY_RE.captures(&normalized)?;
    if let Some(port) = caps.get(5) {
        if !matches!(port.as_str().parse::<u32>(), Ok(1..=65535)) {
            return None;
        }
    }
    Some(normalized)
}

pub fn valid_video_password(s: &str) -> bool {
    s.chars().count() <= MAX_VIDEO_PASSWORD_CHARS && !s.chars().any(char::is_control)
}

pub const PROXY_REFUSAL: &str = "The proxy must look like http://host:port or socks5://host:port. \
     In a user name or password, write @ as %40 and / as %2F.";

/// A secret as it is stored (the only way into `secrets.json`): the video password, user name and
/// password on one line and at most `MAX_VIDEO_PASSWORD_CHARS` long; the proxy normalized. Empty
/// means "clear".
pub fn validate_secret(field: crate::settings::secrets::SecretField, value: &str) -> Result<String, String> {
    use crate::settings::secrets::SecretField;
    let what = match field {
        SecretField::Proxy => return normalize_proxy(value).ok_or_else(|| PROXY_REFUSAL.to_string()),
        SecretField::Headers => return crate::settings::danger::normalize_headers(value),
        SecretField::VideoPassword => "video password",
        SecretField::Username => "user name",
        SecretField::Password => "password",
    };
    if valid_video_password(value) {
        Ok(value.to_string())
    } else {
        Err(format!("The {what} must be at most {MAX_VIDEO_PASSWORD_CHARS} characters, on one line."))
    }
}

static FORMAT_SORT_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[A-Za-z0-9_:+~.,]{1,200}$").unwrap());

/// `--format-sort` value: empty or yt-dlp's field list. The character set has no `-`, so the value
/// never looks like a flag.
pub fn valid_format_sort(s: &str) -> bool {
    s.is_empty() || (s.len() <= MAX_FORMAT_SORT_CHARS && FORMAT_SORT_RE.is_match(s))
}

/// `--sponsorblock-api` as stored: trimmed; empty, or an `https://` address with no user:password,
/// no spaces or control characters, at most `MAX_SPONSORBLOCK_API_CHARS`.
pub fn normalize_sponsorblock_api(s: &str) -> Option<String> {
    let s = s.trim();
    if s.is_empty() {
        return Some(String::new());
    }
    let ok = s.starts_with("https://")
        && s.len() > "https://".len()
        && s.chars().count() <= MAX_SPONSORBLOCK_API_CHARS
        && !s.contains('@')
        && !s.chars().any(|c| c.is_whitespace() || c.is_control());
    ok.then(|| s.to_string())
}

/// Printable ASCII only: yt-dlp sends it as an HTTP header, which Python encodes as latin-1, so
/// anything else would make every request fail.
pub fn valid_user_agent(s: &str) -> bool {
    s.len() <= MAX_USER_AGENT_CHARS && s.chars().all(|c| matches!(c, ' '..='~'))
}

fn choice<T: serde::de::DeserializeOwned>(value: &Value, what: &str) -> Result<T, String> {
    serde_json::from_value(value.clone()).map_err(|_| format!("Unknown {what}."))
}

/// A SponsorBlock category list without repeats, in the order given.
fn category_list(value: &Value) -> Result<Vec<SponsorCategory>, String> {
    let items: Vec<SponsorCategory> = choice(value, "SponsorBlock category")?;
    let mut out = Vec::new();
    for c in items {
        if !out.contains(&c) {
            out.push(c);
        }
    }
    Ok(out)
}

/// Invisible Unicode format characters (zero-width, bidi controls, BOM, soft hyphen, Hangul fillers…) that would
/// let a name look like another. The two joiners are handled in `has_invisible_char`.
fn is_invisible_format_char(c: char) -> bool {
    matches!(c,
        '\u{00AD}' | '\u{034F}' | '\u{061C}' | '\u{115F}' | '\u{1160}' | '\u{180E}' | '\u{200B}' | '\u{200E}' | '\u{200F}'
        | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{206F}'
        | '\u{3164}' | '\u{FEFF}' | '\u{FFA0}' | '\u{FFF9}'..='\u{FFFB}' | '\u{E0001}')
}

/// ZWJ/ZWNJ are part of emoji and of scripts such as Persian or Devanagari, so they pass between
/// two non-ASCII characters; next to ASCII (or at either end) they only hide something.
pub(crate) fn has_invisible_char(name: &str) -> bool {
    let chars: Vec<char> = name.chars().collect();
    chars.iter().enumerate().any(|(i, &c)| {
        if is_invisible_format_char(c) {
            return true;
        }
        if c != '\u{200C}' && c != '\u{200D}' {
            return false;
        }
        let non_ascii = |j: Option<usize>| j.and_then(|j| chars.get(j)).is_some_and(|n| !n.is_ascii());
        !(non_ascii(i.checked_sub(1)) && non_ascii(Some(i + 1)))
    })
}

pub fn normalize_profile_name(raw: &str) -> Result<String, String> {
    let name = raw.trim();
    if name.is_empty() {
        return Err("The profile name is empty.".to_string());
    }
    if name.chars().count() > MAX_PROFILE_NAME_CHARS {
        return Err(format!("The profile name is longer than {MAX_PROFILE_NAME_CHARS} characters."));
    }
    if name.chars().any(|c| c.is_control() || c == '\u{2028}' || c == '\u{2029}') || has_invisible_char(name) {
        return Err("The profile name contains control or invisible characters.".to_string());
    }
    Ok(name.to_string())
}

fn bool_value(key: &str, value: &Value) -> Result<bool, String> {
    value.as_bool().ok_or_else(|| format!("{key} must be true or false."))
}

/// Applies one known field; the single place a profile value is validated.
fn set_profile_field(settings: &mut ProfileSettings, key: &str, value: &Value) -> Result<(), String> {
    // Dangerous keys: reached only from the import parse (settings/transfer.rs keeps the values
    // apart) and tests; `apply_profile_patch` refuses them before calling here.
    if let Some(field) = DangerField::from_key(key) {
        set_danger_field(settings, field, &validate_danger(field, value)?);
        return Ok(());
    }
    match key {
        "outputDir" => return Err("outputDir is set through the folder dialog".to_string()),
        "fileName" => {
            if !value.is_array() {
                return Err("fileName must be a list.".to_string());
            }
            settings.file_name = parse_sections_strict(value).map_err(|e| e.message())?
        }
        "customTemplate" => {
            settings.custom_template = match value {
                Value::Null => None,
                Value::String(text) => Some(validate_custom_template(text).map_err(|e| e.message())?),
                _ => return Err("customTemplate must be text or null.".to_string()),
            }
        }
        "audioOnly" => settings.audio_only = bool_value(key, value)?,
        "quality" => {
            let quality = value.as_str().filter(|q| QUALITY_VALUES.iter().any(|v| v == q));
            settings.quality = quality.ok_or("Unknown quality.")?.to_string();
        }
        "audioFormat" => {
            settings.audio_format = serde_json::from_value(value.clone()).map_err(|_| "Unknown audio format.".to_string())?;
        }
        "writeSubs" => settings.write_subs = bool_value(key, value)?,
        "subLangs" => {
            let langs = value.as_str().filter(|s| valid_sub_langs(s));
            settings.sub_langs = langs
                .ok_or("Subtitle languages must be codes separated by commas, for example tr,en (or all).")?
                .to_string();
        }
        "embedSubs" => settings.embed_subs = bool_value(key, value)?,
        "embedThumbnail" => settings.embed_thumbnail = bool_value(key, value)?,
        "embedMetadata" => settings.embed_metadata = bool_value(key, value)?,
        "cookieFile" | "archiveFile" => return Err(format!("{key} is set through the file dialog")),
        "audioQuality" => settings.audio_quality = choice(value, "audio quality")?,
        "audioLanguage" => {
            let lang = value.as_str().filter(|s| valid_audio_language(s));
            settings.audio_language = lang.ok_or("The audio language must be a language code, for example tr or en-US.")?.to_string();
        }
        "remuxVideo" => settings.remux_video = choice(value, "remux format")?,
        "recodeVideo" => settings.recode_video = choice(value, "recode format")?,
        "restrictFilenames" => settings.restrict_filenames = bool_value(key, value)?,
        "overwrite" => settings.overwrite = bool_value(key, value)?,
        "autoSubs" => settings.auto_subs = bool_value(key, value)?,
        "convertSubs" => settings.convert_subs = choice(value, "subtitle format")?,
        "embedChapters" => settings.embed_chapters = bool_value(key, value)?,
        "tvPlayable" => settings.tv_playable = bool_value(key, value)?,
        "splitChapters" => settings.split_chapters = bool_value(key, value)?,
        "writeThumbnail" => settings.write_thumbnail = bool_value(key, value)?,
        "writeDescription" => settings.write_description = bool_value(key, value)?,
        "rateLimit" => {
            settings.rate_limit = value
                .as_str()
                .and_then(normalize_rate_limit)
                .ok_or("The speed limit must be a number with K, M or G, for example 2M.")?;
        }
        "retries" => settings.retries = choice(value, "retry count")?,
        "concurrentFragments" => settings.concurrent_fragments = choice(value, "fragment count")?,
        "sponsorBlock" => settings.sponsor_block = bool_value(key, value)?,
        "sponsorBlockRemove" => {
            let list = category_list(value)?;
            settings.sponsor_block_mark.retain(|c| !list.contains(c));
            settings.sponsor_block_remove = list;
        }
        "sponsorBlockMark" => {
            let list = category_list(value)?;
            settings.sponsor_block_remove.retain(|c| !list.contains(c));
            settings.sponsor_block_mark = list;
        }
        "useArchive" => settings.use_archive = bool_value(key, value)?,
        "cookiesBrowser" => settings.cookies_browser = choice(value, "browser")?,
        "cookiesFromBrowser" => settings.cookies_from_browser = bool_value(key, value)?,
        "formatSort" => {
            let v = value.as_str().filter(|s| valid_format_sort(s));
            settings.format_sort = v
                .ok_or("The format order must be yt-dlp sort fields separated by commas, for example res,vcodec:h264,+size.")?
                .to_string();
        }
        "mtime" => settings.mtime = bool_value(key, value)?,
        "sleepSubtitles" => settings.sleep_subtitles = choice(value, "subtitle wait")?,
        "writeInfoJson" => settings.write_info_json = bool_value(key, value)?,
        "fixup" => settings.fixup = choice(value, "fixup policy")?,
        "noPart" => settings.no_part = bool_value(key, value)?,
        "keepFragments" => settings.keep_fragments = bool_value(key, value)?,
        "abortOnUnavailableFragment" => settings.abort_on_unavailable_fragment = bool_value(key, value)?,
        "sponsorBlockApi" => {
            settings.sponsor_block_api = value.as_str().and_then(normalize_sponsorblock_api).ok_or_else(|| {
                format!("The SponsorBlock server must be an https:// address without a user name or password, at most {MAX_SPONSORBLOCK_API_CHARS} characters.")
            })?;
        }
        "ipVersion" => settings.ip_version = choice(value, "IP version")?,
        "userAgent" => {
            let v = value.as_str().filter(|s| valid_user_agent(s));
            settings.user_agent = v
                .ok_or_else(|| format!("The user agent must be at most {MAX_USER_AGENT_CHARS} characters, on one line, in plain Latin letters, digits and symbols."))?
                .to_string();
        }
        "sleepRequests" => settings.sleep_requests = choice(value, "request wait")?,
        "verbose" => settings.verbose = bool_value(key, value)?,
        "extractorArgs" => {
            let v = value.as_str().map(str::trim).filter(|s| s.is_empty() || valid_extractor_args(s));
            settings.extractor_args = v
                .ok_or("The extractor arguments must look like name:key=value, at most 1024 characters, on one line.")?
                .to_string();
        }
        _ => return Err(format!("Unknown profile setting: {key}")),
    }
    Ok(())
}

/// Stores an already validated value (`danger::validate_danger`) in its field.
pub fn set_danger_field(settings: &mut ProfileSettings, field: DangerField, value: &Value) {
    if field == DangerField::NoCheckCertificates {
        settings.no_check_certificates = value.as_bool().unwrap_or(false);
        return;
    }
    let text = value.as_str().unwrap_or_default().to_string();
    match field {
        DangerField::ExecBefore => settings.exec_before = text,
        DangerField::ExecAfter => settings.exec_after = text,
        DangerField::RawArgs => settings.raw_args = text,
        DangerField::PostprocessorArgs => settings.postprocessor_args = text,
        DangerField::NoCheckCertificates => {}
    }
}

/// The stored value of a dangerous field, as `profile_set_danger` compares it.
pub fn danger_value(settings: &ProfileSettings, field: DangerField) -> Value {
    match field {
        DangerField::NoCheckCertificates => Value::Bool(settings.no_check_certificates),
        DangerField::ExecBefore => Value::String(settings.exec_before.clone()),
        DangerField::ExecAfter => Value::String(settings.exec_after.clone()),
        DangerField::RawArgs => Value::String(settings.raw_args.clone()),
        DangerField::PostprocessorArgs => Value::String(settings.postprocessor_args.clone()),
    }
}

/// All or nothing: one invalid key rejects the whole patch.
pub fn apply_profile_patch(current: &ProfileSettings, patch: &Value) -> Result<ProfileSettings, String> {
    let patch = patch.as_object().ok_or("A settings change must be an object.")?;
    // The general path never writes a dangerous value: only `profile_set_danger` does, after its
    // native confirmation.
    if let Some(key) = patch.keys().find(|k| DangerField::from_key(k).is_some()) {
        return Err(format!("{key} is set through its confirmation."));
    }
    if let (Some(remove), Some(mark)) = (patch.get("sponsorBlockRemove"), patch.get("sponsorBlockMark")) {
        let (remove, mark) = (category_list(remove)?, category_list(mark)?);
        if remove.iter().any(|c| mark.contains(c)) {
            return Err("A SponsorBlock category cannot be both removed and marked.".to_string());
        }
    }
    let mut next = current.clone();
    for (key, value) in patch {
        set_profile_field(&mut next, key, value)?;
    }
    next.settle_cookies();
    Ok(next)
}

/// Fields added after a profile was saved take a value that keeps its downloads as they were.
/// `embedChapters`: chapters used to come with `embedMetadata` alone, so a profile saved without
/// the key keeps chapters exactly when it keeps metadata. `fileName`: built from the old
/// file-name keys, so the files are named exactly as before.
pub fn settle_missing_fields(settings: &mut ProfileSettings, saved: &Map<String, Value>) {
    if !saved.contains_key("fileName") {
        settings.file_name = legacy_file_name(saved);
    }
    if !saved.contains_key("embedChapters") {
        settings.embed_chapters = settings.embed_metadata;
    }
}

/// For imported files: applies the field if it is known and valid (`outputDir` never is) and
/// reports whether it did.
pub fn apply_profile_field_lenient(settings: &mut ProfileSettings, key: &str, value: &Value) -> bool {
    // The file name keeps its usable parts: an unusable text (or section) goes alone, and the
    // field still counts as dropped. The settings window's patches stay all or nothing.
    if key == "fileName" {
        let Ok(list) = parse_sections(value) else { return false };
        let whole = parse_sections_strict(value).is_ok_and(|strict| strict == list);
        settings.file_name = list;
        return whole;
    }
    set_profile_field(settings, key, value).is_ok()
}

fn set_app_field(settings: &mut AppSettings, key: &str, value: &Value) -> Result<(), String> {
    match key {
        "language" => {
            settings.language = value.as_str().filter(|l| valid_language(l)).ok_or("Unknown language.")?.to_string();
        }
        "maxConcurrent" => {
            let n = value
                .as_u64()
                .filter(|n| (MIN_CONCURRENT as u64..=MAX_CONCURRENT as u64).contains(n))
                .ok_or_else(|| format!("Simultaneous downloads must be {MIN_CONCURRENT}–{MAX_CONCURRENT}."))?;
            settings.max_concurrent = n as u8;
        }
        "closeToTray" => settings.close_to_tray = bool_value(key, value)?,
        "osNotifications" => settings.os_notifications = bool_value(key, value)?,
        "autoClearCompleted" => settings.auto_clear_completed = bool_value(key, value)?,
        "decorations" => settings.decorations = bool_value(key, value)?,
        "reduceMotion" => settings.reduce_motion = bool_value(key, value)?,
        "keepYtdlpUpdated" => settings.keep_ytdlp_updated = bool_value(key, value)?,
        "checkAppUpdates" => settings.check_app_updates = bool_value(key, value)?,
        "smartMode" => settings.smart_mode = bool_value(key, value)?,
        "askFormatAlways" => settings.ask_format_always = bool_value(key, value)?,
        "askPartsAlways" => settings.ask_parts_always = bool_value(key, value)?,
        "decorSnowfall" => settings.decor_snowfall = bool_value(key, value)?,
        "decorTurukSnow" => settings.decor_turuk_snow = bool_value(key, value)?,
        "decorUrlSnow" => {
            settings.decor_url_snow =
                serde_json::from_value(value.clone()).map_err(|_| "Unknown URL bar snow choice.".to_string())?;
        }
        "decorSpecialDays" => settings.decor_special_days = bool_value(key, value)?,
        "decorMoments" => settings.decor_moments = bool_value(key, value)?,
        "decorDoneSpark" => settings.decor_done_spark = bool_value(key, value)?,
        "settingsLevel" => {
            settings.settings_level =
                serde_json::from_value(value.clone()).map_err(|_| "Unknown settings level.".to_string())?;
        }
        _ => return Err(format!("Unknown app setting: {key}")),
    }
    Ok(())
}

/// All or nothing, like `apply_profile_patch`.
pub fn apply_app_patch(current: &AppSettings, patch: &Value) -> Result<AppSettings, String> {
    let patch: &Map<String, Value> = patch.as_object().ok_or("A settings change must be an object.")?;
    let mut next = current.clone();
    for (key, value) in patch {
        set_app_field(&mut next, key, value)?;
    }
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn defaults_match_todays_behaviour() {
        let p = ProfileSettings::default();
        assert_eq!(
            (p.quality.as_str(), p.audio_only, p.audio_format, p.embed_metadata, p.embed_subs, p.embed_thumbnail, p.write_subs),
            ("1080p", false, AudioFormat::Mp3, true, false, false, false)
        );
        assert_eq!(p.file_name, default_file_name());
        assert_eq!(p.sub_langs, "tr,en");
        assert_eq!(p.output_dir, None);
        let a = AppSettings::default();
        assert_eq!(
            (a.max_concurrent, a.close_to_tray, a.os_notifications, a.decorations, a.keep_ytdlp_updated, a.settings_level),
            (3, false, true, true, true, SettingsLevel::Simple)
        );
        assert_eq!((a.language.as_str(), a.auto_clear_completed, a.reduce_motion), ("english", false, false));
        assert_eq!(
            (a.decor_snowfall, a.decor_turuk_snow, a.decor_url_snow, a.decor_special_days, a.decor_moments, a.decor_done_spark),
            (true, true, UrlSnow::Melt, true, true, true)
        );
    }

    #[test]
    fn app_settings_default_checks_for_updates() {
        assert!(AppSettings::default().check_app_updates);
    }

    #[test]
    fn check_app_updates_key_sets_the_field() {
        let next = apply_app_patch(&AppSettings::default(), &json!({ "checkAppUpdates": false })).unwrap();
        assert!(!next.check_app_updates);
        assert!(apply_app_patch(&AppSettings::default(), &json!({ "checkAppUpdates": "no" })).is_err());
    }

    #[test]
    fn app_settings_without_decor_fields_load_with_defaults() {
        let a: AppSettings = serde_json::from_value(json!({"decorations": false})).unwrap();
        assert!(!a.decorations);
        let d = AppSettings::default();
        assert_eq!(
            (a.decor_snowfall, a.decor_turuk_snow, a.decor_url_snow, a.decor_special_days, a.decor_moments, a.decor_done_spark),
            (d.decor_snowfall, d.decor_turuk_snow, d.decor_url_snow, d.decor_special_days, d.decor_moments, d.decor_done_spark)
        );
    }

    #[test]
    fn app_patch_sets_decor_fields() {
        let cur = AppSettings::default();
        let next = apply_app_patch(&cur, &json!({"decorUrlSnow": "still", "decorMoments": false})).unwrap();
        assert_eq!((next.decor_url_snow, next.decor_moments), (UrlSnow::Still, false));
        let next = apply_app_patch(&cur, &json!({"decorUrlSnow": "off", "decorSnowfall": false, "decorTurukSnow": false, "decorSpecialDays": false, "decorDoneSpark": false})).unwrap();
        assert_eq!(
            (next.decor_url_snow, next.decor_snowfall, next.decor_turuk_snow, next.decor_special_days, next.decor_done_spark),
            (UrlSnow::Off, false, false, false, false)
        );
        assert!(apply_app_patch(&cur, &json!({"decorUrlSnow": "melt-ish"})).is_err());
        assert!(apply_app_patch(&cur, &json!({"decorSnowfall": 1})).is_err());
    }

    #[test]
    fn profile_patch_is_all_or_nothing() {
        let cur = ProfileSettings::default();
        assert!(apply_profile_patch(&cur, &json!({"audioOnly": true, "quality": "nope"})).is_err());
        let next = apply_profile_patch(&cur, &json!({"audioOnly": true, "audioFormat": "flac", "quality": "720p"})).unwrap();
        assert_eq!((next.audio_only, next.audio_format, next.quality.as_str()), (true, AudioFormat::Flac, "720p"));
    }

    #[test]
    fn profile_patch_rejects_unknown_keys_output_dir_and_wrong_types() {
        let cur = ProfileSettings::default();
        for bad in [
            json!({"x": 1}),
            json!({"outputDir": "C:\\x"}),
            json!({"audioOnly": "yes"}),
            json!({"subLangs": "-o evil"}),
            json!({"audioFormat": "aac"}),
            json!("str"),
        ] {
            assert!(apply_profile_patch(&cur, &bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn sub_langs_accept_codes_lists_and_all_only() {
        // P7: a later part may exclude a language (yt-dlp's "-name"); the first never starts with
        // "-", so the value is never flag-shaped.
        for ok in ["tr", "tr,en", "en-US,pt_BR", "all", "zh.Hans", "all,-live_chat"] {
            assert!(valid_sub_langs(ok), "{ok}");
        }
        let long = "x".repeat(101);
        for bad in ["", "-o", "-live_chat,en", "all,--x", "all,-", "tr,,en", "tr, en", "a;b", ".x", long.as_str()] {
            assert!(!valid_sub_langs(bad), "{bad}");
        }
    }

    #[test]
    fn custom_template_patch_is_checked_and_stored_without_extension() {
        let next = apply_profile_patch(&ProfileSettings::default(), &json!({"customTemplate": "%(uploader)s/%(title)s.%(ext)s"})).unwrap();
        assert_eq!(next.custom_template.as_deref(), Some("%(uploader)s/%(title)s"));
        let err = apply_profile_patch(&next, &json!({"customTemplate": "../x"})).unwrap_err();
        assert!(err.contains("inside the download folder"), "{err}");
        assert!(apply_profile_patch(&next, &json!({"customTemplate": 5})).is_err());
        assert_eq!(apply_profile_patch(&next, &json!({"customTemplate": null})).unwrap().custom_template, None);
    }

    #[test]
    fn a_saved_profile_without_custom_template_keeps_pills() {
        let p: ProfileSettings = serde_json::from_value(json!({"quality": "720p"})).unwrap();
        assert_eq!(p.custom_template, None);
        assert_eq!(p.file_name, default_file_name());
        assert_eq!(serde_json::to_value(&p).unwrap()["customTemplate"], Value::Null);
    }

    #[test]
    fn file_name_patch_is_repaired_and_never_empty() {
        let cur = ProfileSettings::default();
        let next = apply_profile_patch(&cur, &json!({"fileName": [{"kind": "field", "field": "junk"}]})).unwrap();
        assert_eq!(next.file_name, default_file_name());
        let list = json!([{"kind": "field", "field": "uploader"}, {"kind": "sep", "sep": "bracketOpen"}, {"kind": "field", "field": "id"}]);
        let next = apply_profile_patch(&cur, &json!({"fileName": list.clone()})).unwrap();
        assert_eq!(serde_json::to_value(&next.file_name).unwrap(), list);
        assert!(apply_profile_patch(&cur, &json!({"fileName": "title"})).is_err());
    }

    #[test]
    fn old_keys_are_refused_by_a_patch() {
        let cur = ProfileSettings::default();
        for bad in [
            json!({"templateParts": ["title"]}),
            json!({"templateSeparator": "dash"}),
            json!({"folderSplit": "year"}),
            json!({"partOptions": {"titleMax": 80}}),
        ] {
            assert!(apply_profile_patch(&cur, &bad).is_err(), "{bad}");
        }
        let keys: Vec<String> = serde_json::to_value(&cur).unwrap().as_object().unwrap().keys().cloned().collect();
        assert!(keys.contains(&"fileName".to_string()));
        assert!(!keys.iter().any(|k| crate::settings::file_name::LEGACY_KEYS.contains(&k.as_str())));
    }

    #[test]
    fn a_saved_profile_without_file_name_migrates() {
        let saved = json!({"templateParts": ["uploader", "title"], "templateSeparator": "underscore", "folderSplit": "year"});
        let mut p = ProfileSettings::default();
        settle_missing_fields(&mut p, saved.as_object().unwrap());
        assert_eq!(
            serde_json::to_value(&p.file_name).unwrap(),
            json!([
                {"kind": "field", "field": "upload_date", "mods": {"dateFormat": "y", "folder": true}},
                {"kind": "field", "field": "uploader"},
                {"kind": "sep", "sep": "underscore"},
                {"kind": "field", "field": "title"}
            ])
        );
        // A saved list is kept as it is.
        let saved = json!({"fileName": [{"kind": "field", "field": "id"}], "templateParts": ["uploader"]});
        let mut p = ProfileSettings { file_name: vec![Section::Field { field: "id".into(), mods: Default::default() }], ..Default::default() };
        settle_missing_fields(&mut p, saved.as_object().unwrap());
        assert_eq!(serde_json::to_value(&p.file_name).unwrap(), json!([{"kind": "field", "field": "id"}]));
    }

    #[test]
    fn app_patch_validates_ranges() {
        let cur = AppSettings::default();
        assert!(apply_app_patch(&cur, &json!({"maxConcurrent": 0})).is_err());
        assert!(apply_app_patch(&cur, &json!({"maxConcurrent": 6})).is_err());
        assert!(apply_app_patch(&cur, &json!({"maxConcurrent": 2.5})).is_err());
        assert!(apply_app_patch(&cur, &json!({"language": "german"})).is_err());
        assert!(apply_app_patch(&cur, &json!({"settingsLevel": "god"})).is_err());
        assert!(apply_app_patch(&cur, &json!({"closeToTray": true, "nope": 1})).is_err());
        let next = apply_app_patch(&cur, &json!({"maxConcurrent": 5, "settingsLevel": "expert", "closeToTray": true})).unwrap();
        assert_eq!((next.max_concurrent, next.settings_level, next.close_to_tray), (5, SettingsLevel::Expert, true));
    }

    #[test]
    fn profile_names_are_trimmed_and_bounded() {
        assert_eq!(normalize_profile_name("  Müzik ").unwrap(), "Müzik");
        assert_eq!(normalize_profile_name(&"ş".repeat(40)).unwrap().chars().count(), 40);
        let long = "x".repeat(41);
        for bad in ["", "   ", "a\u{7}b", long.as_str()] {
            assert!(normalize_profile_name(bad).is_err(), "{bad:?}");
        }
        // P8: invisible format characters would let a name look like another ("Default").
        for bad in ["Def\u{200B}ault", "\u{202E}tluafeD", "Default\u{2066}", "\u{FEFF}Default", "De\u{00AD}fault", "a\u{2060}b", "\u{3164}", "Default\u{3164}", "Def\u{034F}ault", "\u{115F}x", "x\u{FFA0}"] {
            assert!(normalize_profile_name(bad).is_err(), "{bad:?}");
        }
        // Joiners that real scripts and emoji need stay allowed.
        assert!(normalize_profile_name("👨\u{200D}💻 Code").is_ok());
        assert!(normalize_profile_name("Def\u{200C}ault").is_err());
        assert!(normalize_profile_name("\u{200D}x").is_err());
        // Line and paragraph separators would break the name onto a fake line of a confirmation.
        assert!(normalize_profile_name("A\u{2028}New value: x").is_err());
        assert!(normalize_profile_name("A\u{2029}x").is_err());
    }

    #[test]
    fn lenient_import_field_drops_bad_values_and_output_dir() {
        let mut s = ProfileSettings::default();
        assert!(!apply_profile_field_lenient(&mut s, "outputDir", &json!("C:\\x")));
        assert!(!apply_profile_field_lenient(&mut s, "quality", &json!("bestvideo; rm")));
        assert!(!apply_profile_field_lenient(&mut s, "future", &json!(1)));
        assert!(apply_profile_field_lenient(&mut s, "embedSubs", &json!(true)));
        assert!(s.embed_subs && s.output_dir.is_none() && s.quality == "1080p");
    }

    #[test]
    fn quality_values_come_from_the_shared_json() {
        assert!(QUALITY_VALUES.contains(&"1080p".to_string()));
        assert_eq!(QUALITY_VALUES.len(), 13);
    }

    #[test]
    fn default_profile_has_todays_advanced_values() {
        let p = ProfileSettings::default();
        assert_eq!(p.audio_quality, AudioQuality::Best);
        assert_eq!(p.audio_language, "");
        assert_eq!((p.remux_video, p.recode_video), (RemuxTarget::None, RecodeTarget::None));
        assert_eq!((p.restrict_filenames, p.overwrite, p.auto_subs), (false, false, false));
        assert_eq!(p.convert_subs, SubConvert::None);
        assert_eq!(
            (p.embed_chapters, p.split_chapters, p.write_thumbnail, p.write_description),
            (true, false, false, false)
        );
        assert_eq!((p.video_password.as_str(), p.cookie_file.clone()), ("", None));
        assert_eq!((p.rate_limit.as_str(), p.retries, p.concurrent_fragments), ("", Retries::R10, Fragments::F1));
        assert!(!p.sponsor_block);
        assert_eq!(p.sponsor_block_remove, vec![SponsorCategory::Sponsor]);
        assert!(p.sponsor_block_mark.is_empty());
        assert_eq!((p.use_archive, p.archive_file.clone(), p.proxy.as_str()), (false, None, ""));
    }

    #[test]
    fn old_store_without_new_fields_reads_defaults() {
        let p: ProfileSettings = serde_json::from_value(json!({"quality": "720p"})).unwrap();
        assert_eq!(p, ProfileSettings { quality: "720p".to_string(), ..ProfileSettings::default() });
    }

    #[test]
    fn advanced_enums_serialize_as_the_ui_names_them() {
        assert_eq!(serde_json::to_value(AudioQuality::K320).unwrap(), json!("320k"));
        assert_eq!(AudioQuality::K320.as_arg(), "320K");
        assert_eq!(AudioQuality::Best.as_arg(), "0");
        assert_eq!(serde_json::to_value(Retries::Infinite).unwrap(), json!("infinite"));
        assert_eq!(serde_json::to_value(Retries::R3).unwrap(), json!("3"));
        assert_eq!(serde_json::to_value(Fragments::F8).unwrap(), json!("8"));
        assert_eq!(serde_json::to_value(SponsorCategory::MusicOfftopic).unwrap(), json!("music_offtopic"));
        assert_eq!(SponsorCategory::MusicOfftopic.as_arg(), "music_offtopic");
        assert_eq!(serde_json::to_value(RemuxTarget::Mkv).unwrap(), json!("mkv"));
        assert_eq!(RecodeTarget::Webm.as_arg(), "webm");
        assert_eq!(SubConvert::Ass.as_arg(), "ass");
    }

    #[test]
    fn proxy_validation_table() {
        let long = format!("http://{}", "a".repeat(506));
        assert_eq!(long.chars().count(), 513);
        for ok in ["", "http://127.0.0.1:8080", "socks5h://u:p@host:1080", "https://proxy.example.com", "http://[::1]:8080", "http://h:65535"] {
            assert_eq!(normalize_proxy(ok).as_deref(), Some(ok), "{ok}");
        }
        for bad in [
            "ftp://x",
            "http://a b",
            "http://x\ny",
            "-x",
            "socks5://u:p@ss@host",
            long.as_str(),
            "http://h:65536",
            "http://h:99999",
            "http://h:0",
            "http://h:\u{663}\u{661}",
            "http://h:1:2",
        ] {
            assert_eq!(normalize_proxy(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn proxy_is_trimmed_and_its_scheme_lowercased() {
        assert_eq!(normalize_proxy(" http://h:1 ").as_deref(), Some("http://h:1"));
        assert_eq!(normalize_proxy("HTTP://Host:1").as_deref(), Some("http://Host:1"));
        assert_eq!(normalize_proxy("SOCKS5H://u:p@h:1080").as_deref(), Some("socks5h://u:p@h:1080"));
        assert_eq!(normalize_proxy("   ").as_deref(), Some(""));
        assert_eq!(normalize_proxy("http://x\n").as_deref(), Some("http://x"));
    }

    #[test]
    fn rate_limit_table() {
        assert_eq!(normalize_rate_limit("2m"), Some("2M".to_string()));
        assert_eq!(normalize_rate_limit("500K"), Some("500K".to_string()));
        assert_eq!(normalize_rate_limit("1.5M"), Some("1.5M".to_string()));
        assert_eq!(normalize_rate_limit("0.5M"), Some("0.5M".to_string()));
        assert_eq!(normalize_rate_limit(""), Some(String::new()));
        // 0 would mean "no limit" to yt-dlp, the opposite of what the user typed.
        for bad in ["2 M", "-1M", "2MB", "1234567K", "0", "0K", "0.0M", "00.00G"] {
            assert_eq!(normalize_rate_limit(bad), None, "{bad}");
        }
    }

    #[test]
    fn audio_language_table() {
        for ok in ["", "tr", "en-US", "pt-BR"] {
            assert!(valid_audio_language(ok), "{ok}");
        }
        for bad in ["TR", "t", "tr_TR", "-tr"] {
            assert!(!valid_audio_language(bad), "{bad}");
        }
    }

    #[test]
    fn patch_rejects_file_paths() {
        let cur = ProfileSettings::default();
        assert!(apply_profile_patch(&cur, &json!({"cookieFile": "C:\\x.txt"})).is_err());
        assert!(apply_profile_patch(&cur, &json!({"archiveFile": "C:\\a.txt"})).is_err());
    }

    #[test]
    fn patch_rejects_overlapping_sponsor_lists() {
        let cur = ProfileSettings::default();
        assert!(apply_profile_patch(&cur, &json!({"sponsorBlockRemove": ["sponsor"], "sponsorBlockMark": ["sponsor"]})).is_err());
        let next = apply_profile_patch(&cur, &json!({"sponsorBlockMark": ["sponsor"]})).unwrap();
        assert_eq!(next.sponsor_block_mark, vec![SponsorCategory::Sponsor]);
        assert!(next.sponsor_block_remove.is_empty());
        let deduped = apply_profile_patch(&cur, &json!({"sponsorBlockRemove": ["intro", "intro", "sponsor"]})).unwrap();
        assert_eq!(deduped.sponsor_block_remove, vec![SponsorCategory::Intro, SponsorCategory::Sponsor]);
        assert!(apply_profile_patch(&cur, &json!({"sponsorBlockRemove": ["ads"]})).is_err());
    }

    #[test]
    fn patch_refuses_secret_fields() {
        let cur = ProfileSettings::default();
        for key in ["videoPassword", "proxy", "username", "password"] {
            let patch = json!({ key: "x" });
            assert!(apply_profile_patch(&cur, &patch).is_err(), "{key}");
        }
        // A secret field next to an ordinary one: the whole patch is refused.
        assert!(apply_profile_patch(&cur, &json!({"audioOnly": true, "password": "x"})).is_err());
    }

    #[test]
    fn secret_fields_never_serialize() {
        let p = ProfileSettings {
            video_password: "vgizli".into(),
            proxy: "http://u:pgizli@h:1".into(),
            username: "ugizli".into(),
            password: "sgizli".into(),
            ..ProfileSettings::default()
        };
        let text = serde_json::to_string(&p).unwrap();
        for secret in ["vgizli", "pgizli", "ugizli", "sgizli", "videoPassword", "\"proxy\"", "username", "\"password\""] {
            assert!(!text.contains(secret), "{secret} in {text}");
        }
        // And an old store.json value is not read back into the profile.
        let read: ProfileSettings = serde_json::from_value(json!({"videoPassword": "eski", "proxy": "http://h:1"})).unwrap();
        assert_eq!((read.video_password.as_str(), read.proxy.as_str()), ("", ""));
    }

    #[test]
    fn validate_secret_table() {
        use crate::settings::secrets::SecretField::*;
        for (field, start) in [
            (VideoPassword, "The video password must be at most"),
            (Username, "The user name must be at most"),
            (Password, "The password must be at most"),
        ] {
            assert_eq!(validate_secret(field, "-gizli şifre").unwrap(), "-gizli şifre");
            assert_eq!(validate_secret(field, &"x".repeat(MAX_VIDEO_PASSWORD_CHARS)).unwrap().len(), MAX_VIDEO_PASSWORD_CHARS);
            assert_eq!(validate_secret(field, "").unwrap(), "");
            for bad in ["a\nb".to_string(), "x".repeat(MAX_VIDEO_PASSWORD_CHARS + 1)] {
                let err = validate_secret(field, &bad).unwrap_err();
                assert!(err.starts_with(start), "{err}");
            }
        }
        assert_eq!(validate_secret(Proxy, " HTTP://u:p@h:1 ").unwrap(), "http://u:p@h:1");
        assert_eq!(validate_secret(Proxy, "").unwrap(), "");
        for bad in ["--exec x", "http://u:p@ss@h:1", "http://h:0"] {
            let err = validate_secret(Proxy, bad).unwrap_err();
            assert!(err.contains("%40") && err.contains("%2F"), "{err}");
        }
    }

    #[test]
    fn tv_playable_is_off_by_default_and_patches_as_a_bool() {
        assert!(!ProfileSettings::default().tv_playable);
        let next = apply_profile_patch(&ProfileSettings::default(), &json!({"tvPlayable": true})).unwrap();
        assert!(next.tv_playable);
        assert!(apply_profile_patch(&ProfileSettings::default(), &json!({"tvPlayable": "yes"})).is_err());
    }

    #[test]
    fn advanced_patch_sets_every_field() {
        let next = apply_profile_patch(
            &ProfileSettings::default(),
            &json!({
                "audioQuality": "192k", "audioLanguage": "tr", "remuxVideo": "mkv", "recodeVideo": "webm",
                "restrictFilenames": true, "overwrite": true, "autoSubs": true, "convertSubs": "srt",
                "embedChapters": false, "splitChapters": true, "writeThumbnail": true, "writeDescription": true,
                "rateLimit": "2m", "retries": "infinite", "concurrentFragments": "4",
                "sponsorBlock": true, "useArchive": true
            }),
        )
        .unwrap();
        assert_eq!((next.audio_quality, next.audio_language.as_str()), (AudioQuality::K192, "tr"));
        assert_eq!((next.remux_video, next.recode_video), (RemuxTarget::Mkv, RecodeTarget::Webm));
        assert!(next.restrict_filenames && next.overwrite && next.auto_subs && next.split_chapters);
        assert!(next.write_thumbnail && next.write_description && next.sponsor_block && next.use_archive);
        assert!(!next.embed_chapters);
        assert_eq!(next.convert_subs, SubConvert::Srt);
        assert_eq!((next.rate_limit.as_str(), next.retries, next.concurrent_fragments), ("2M", Retries::Infinite, Fragments::F4));
        for bad in [
            json!({"audioQuality": "999k"}),
            json!({"audioLanguage": "-x"}),
            json!({"rateLimit": "fast"}),
            json!({"retries": 5}),
            json!({"concurrentFragments": "3"}),
            json!({"remuxVideo": "avi"}),
        ] {
            assert!(apply_profile_patch(&ProfileSettings::default(), &bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn audio_format_args_are_lowercase_names() {
        assert_eq!(AudioFormat::M4a.as_arg(), "m4a");
        assert_eq!(AudioFormat::Best.as_arg(), "best");
        assert_eq!(serde_json::to_value(AudioFormat::Opus).unwrap(), json!("opus"));
    }

    #[test]
    fn cookie_fields_default_off() {
        let p = ProfileSettings::default();
        assert_eq!((p.cookies_browser, p.cookies_from_browser), (CookieBrowser::None, false));
        assert_eq!(p.browser_cookies(), None);
    }

    #[test]
    fn cookie_patch_sets_browser_and_turns_on() {
        let next = apply_profile_patch(&ProfileSettings::default(), &json!({"cookiesBrowser": "firefox", "cookiesFromBrowser": true})).unwrap();
        assert_eq!(next.browser_cookies(), Some(CookieBrowser::Firefox));
        assert_eq!(CookieBrowser::Firefox.as_arg(), "firefox");
    }

    #[test]
    fn cookie_picking_none_turns_cookies_off() {
        let on = apply_profile_patch(&ProfileSettings::default(), &json!({"cookiesBrowser": "firefox", "cookiesFromBrowser": true})).unwrap();
        let next = apply_profile_patch(&on, &json!({"cookiesBrowser": "none"})).unwrap();
        assert!(!next.cookies_from_browser);
        assert_eq!(next.browser_cookies(), None);
        // Key order inside one patch does not matter.
        let next = apply_profile_patch(&on, &json!({"cookiesFromBrowser": true, "cookiesBrowser": "none"})).unwrap();
        assert!(!next.cookies_from_browser);
    }

    #[test]
    fn cookie_turning_on_without_browser_stays_off() {
        let next = apply_profile_patch(&ProfileSettings::default(), &json!({"cookiesFromBrowser": true})).unwrap();
        assert!(!next.cookies_from_browser);
    }

    #[test]
    fn cookie_unknown_browser_is_rejected() {
        assert!(apply_profile_patch(&ProfileSettings::default(), &json!({"cookiesBrowser": "safari"})).is_err());
        assert!(apply_profile_patch(&ProfileSettings::default(), &json!({"cookiesFromBrowser": "yes"})).is_err());
    }

    #[test]
    fn ask_parts_always_patch() {
        let cur = AppSettings::default();
        assert!(!cur.ask_parts_always);
        let next = apply_app_patch(&cur, &json!({"askPartsAlways": true})).unwrap();
        assert!(next.ask_parts_always);
        assert!(apply_app_patch(&cur, &json!({"askPartsAlways": "yes"})).is_err());
        assert_eq!(serde_json::to_value(&next).unwrap()["askPartsAlways"], json!(true));
    }

    #[test]
    fn ask_format_always_patch() {
        let cur = AppSettings::default();
        assert!(!cur.ask_format_always);
        let next = apply_app_patch(&cur, &json!({"askFormatAlways": true})).unwrap();
        assert!(next.ask_format_always);
        assert!(apply_app_patch(&cur, &json!({"askFormatAlways": "yes"})).is_err());
        assert_eq!(serde_json::to_value(&next).unwrap()["askFormatAlways"], json!(true));
    }

    #[test]
    fn expert_defaults_are_off() {
        let p = ProfileSettings::default();
        assert_eq!((p.format_sort.as_str(), p.mtime, p.write_info_json), ("", false, false));
        assert_eq!((p.sleep_subtitles, p.fixup), (SleepSubtitles::S0, Fixup::DetectOrWarn));
        assert_eq!((p.no_part, p.keep_fragments, p.abort_on_unavailable_fragment), (false, false, false));
        assert_eq!((p.sponsor_block_api.as_str(), p.ip_version, p.user_agent.as_str()), ("", IpVersion::Any, ""));
        assert_eq!((p.sleep_requests, p.verbose), (SleepRequests::S0, false));
        assert_eq!(serde_json::to_value(SleepSubtitles::S10).unwrap(), json!("10"));
        assert_eq!(serde_json::to_value(Fixup::DetectOrWarn).unwrap(), json!("detectOrWarn"));
        assert_eq!(serde_json::to_value(IpVersion::V6).unwrap(), json!("v6"));
        assert_eq!(serde_json::to_value(SleepRequests::S2).unwrap(), json!("2"));
        assert_eq!((Fixup::Force.as_arg(), SleepSubtitles::S3.as_arg(), SleepRequests::S5.as_arg()), ("force", "3", "5"));
    }

    #[test]
    fn format_sort_table() {
        let max = "r".repeat(200);
        for ok in ["", "res,vcodec:h264,+size", "res:1080", "~res", max.as_str()] {
            assert!(valid_format_sort(ok), "{ok}");
        }
        let long = "r".repeat(201);
        for bad in ["-f best", "res 1080", "a;b", "-res", long.as_str()] {
            assert!(!valid_format_sort(bad), "{bad}");
        }
        let err = apply_profile_patch(&ProfileSettings::default(), &json!({"formatSort": "a;b"})).unwrap_err();
        assert!(err.starts_with("The format order must"), "{err}");
    }

    #[test]
    fn sponsorblock_api_table() {
        assert_eq!(normalize_sponsorblock_api("").as_deref(), Some(""));
        assert_eq!(normalize_sponsorblock_api(" https://sb.example.org ").as_deref(), Some("https://sb.example.org"));
        let long = format!("https://{}", "a".repeat(249));
        assert_eq!(long.chars().count(), 257);
        for bad in ["http://x.org", "https://u:p@x.org", "https://x .org", "https://x\u{7}.org", "-https://x", long.as_str()] {
            assert_eq!(normalize_sponsorblock_api(bad), None, "{bad:?}");
        }
        let err = apply_profile_patch(&ProfileSettings::default(), &json!({"sponsorBlockApi": "http://x"})).unwrap_err();
        assert!(err.starts_with("The SponsorBlock server must"), "{err}");
    }

    #[test]
    fn user_agent_rejects_control_chars_and_513_chars() {
        assert!(valid_user_agent(""));
        assert!(valid_user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"));
        assert!(valid_user_agent(&"u".repeat(512)));
        assert!(!valid_user_agent(&"u".repeat(513)));
        assert!(!valid_user_agent("a\nb"));
        // Sent as an HTTP header (latin-1 in Python): a non-ASCII agent would break every request.
        assert!(!valid_user_agent("Mozilla/5.0 (Türkçe)"));
        assert!(!valid_user_agent("UA\u{7f}"));
        let err = apply_profile_patch(&ProfileSettings::default(), &json!({"userAgent": "a\tb"})).unwrap_err();
        assert!(err.starts_with("The user agent must"), "{err}");
    }

    #[test]
    fn expert_patch_roundtrip() {
        let next = apply_profile_patch(
            &ProfileSettings::default(),
            &json!({
                "formatSort": "res,+size", "mtime": true, "sleepSubtitles": "5", "writeInfoJson": true,
                "fixup": "never", "noPart": true, "keepFragments": true, "abortOnUnavailableFragment": true,
                "sponsorBlockApi": "https://sb.example.org", "ipVersion": "v4", "userAgent": "UA/1",
                "sleepRequests": "1", "verbose": true
            }),
        )
        .unwrap();
        assert_eq!((next.format_sort.as_str(), next.sleep_subtitles, next.fixup), ("res,+size", SleepSubtitles::S5, Fixup::Never));
        assert!(next.mtime && next.write_info_json && next.no_part && next.keep_fragments && next.abort_on_unavailable_fragment && next.verbose);
        assert_eq!((next.sponsor_block_api.as_str(), next.ip_version, next.user_agent.as_str()), ("https://sb.example.org", IpVersion::V4, "UA/1"));
        assert_eq!(next.sleep_requests, SleepRequests::S1);
        let back: ProfileSettings = serde_json::from_value(serde_json::to_value(&next).unwrap()).unwrap();
        assert_eq!(back, next);
        for bad in [
            json!({"sleepSubtitles": "2"}),
            json!({"fixup": "detect_or_warn"}),
            json!({"ipVersion": "4"}),
            json!({"sleepRequests": 1}),
            json!({"verbose": "yes"}),
            json!({"mtime": 1}),
        ] {
            assert!(apply_profile_patch(&ProfileSettings::default(), &bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn lenient_import_keeps_default_on_bad_expert_values() {
        let mut s = ProfileSettings::default();
        assert!(!apply_profile_field_lenient(&mut s, "formatSort", &json!("-o x")));
        assert!(!apply_profile_field_lenient(&mut s, "fixup", &json!("sometimes")));
        assert!(!apply_profile_field_lenient(&mut s, "userAgent", &json!("a\nb")));
        assert!(!apply_profile_field_lenient(&mut s, "ipVersion", &json!("v5")));
        assert_eq!(s, ProfileSettings::default());
        assert!(apply_profile_field_lenient(&mut s, "verbose", &json!(true)));
        assert!(s.verbose);
    }

    // ---- dangerous rows (Ayarlar 3b-2) ---------------------------------------------------------

    #[test]
    fn patch_refuses_danger_fields() {
        let cur = ProfileSettings::default();
        for (key, value) in [
            ("noCheckCertificates", json!(true)),
            ("execBefore", json!("echo a")),
            ("execAfter", json!("echo {}")),
            ("rawArgs", json!("--write-comments")),
            ("postprocessorArgs", json!("ffmpeg:-y")),
        ] {
            // Refused before any other key is looked at, even next to an invalid one.
            let err = apply_profile_patch(&cur, &json!({"quality": "nope", key: value})).unwrap_err();
            assert_eq!(err, format!("{key} is set through its confirmation."));
            let err = apply_profile_patch(&cur, &json!({"audioOnly": true, key: value})).unwrap_err();
            assert_eq!(err, format!("{key} is set through its confirmation."));
        }
        let next = apply_profile_patch(&cur, &json!({"extractorArgs": " youtube:player_client=web "})).unwrap();
        assert_eq!(next.extractor_args, "youtube:player_client=web");
        assert_eq!(apply_profile_patch(&next, &json!({"extractorArgs": ""})).unwrap().extractor_args, "");
        for bad in ["youtube", "youtube:a\nb", "-x:y"] {
            assert_eq!(
                apply_profile_patch(&cur, &json!({"extractorArgs": bad})).unwrap_err(),
                "The extractor arguments must look like name:key=value, at most 1024 characters, on one line."
            );
        }
    }

    #[test]
    fn patch_refuses_headers() {
        let cur = ProfileSettings::default();
        assert!(apply_profile_patch(&cur, &json!({"headers": "X-A: b"})).is_err());
        assert!(apply_profile_patch(&cur, &json!({"audioOnly": true, "headers": "X-A: b"})).is_err());
    }

    #[test]
    fn danger_fields_roundtrip_store_json() {
        let p = ProfileSettings {
            no_check_certificates: true,
            exec_before: "echo a".into(),
            exec_after: "echo {}".into(),
            raw_args: "--write-comments".into(),
            extractor_args: "youtube:player_client=web".into(),
            postprocessor_args: "ffmpeg:-y".into(),
            headers: "X-Token: gizli".into(),
            ..ProfileSettings::default()
        };
        let v = serde_json::to_value(&p).unwrap();
        for key in ["noCheckCertificates", "execBefore", "execAfter", "rawArgs", "extractorArgs", "postprocessorArgs"] {
            assert!(v.get(key).is_some(), "{key}");
        }
        assert!(v.get("headers").is_none() && !v.to_string().contains("gizli"), "{v}");
        let back: ProfileSettings = serde_json::from_value(v).unwrap();
        assert_eq!(back, ProfileSettings { headers: String::new(), ..p });
        let read: ProfileSettings = serde_json::from_value(json!({"headers": "X: y"})).unwrap();
        assert_eq!(read.headers, "");
    }

    #[test]
    fn set_danger_field_and_danger_value() {
        use crate::settings::danger::DangerField;
        let mut s = ProfileSettings::default();
        for field in DangerField::ALL {
            assert!(crate::settings::danger::is_off(&danger_value(&s, field)), "{field:?}");
        }
        set_danger_field(&mut s, DangerField::NoCheckCertificates, &json!(true));
        set_danger_field(&mut s, DangerField::ExecBefore, &json!("a"));
        set_danger_field(&mut s, DangerField::ExecAfter, &json!("b"));
        set_danger_field(&mut s, DangerField::RawArgs, &json!("--write-comments"));
        set_danger_field(&mut s, DangerField::PostprocessorArgs, &json!("ffmpeg:-y"));
        assert!(s.no_check_certificates);
        assert_eq!(
            (s.exec_before.as_str(), s.exec_after.as_str(), s.raw_args.as_str(), s.postprocessor_args.as_str()),
            ("a", "b", "--write-comments", "ffmpeg:-y")
        );
        assert_eq!(danger_value(&s, DangerField::NoCheckCertificates), json!(true));
        assert_eq!(danger_value(&s, DangerField::ExecAfter), json!("b"));
        // The lenient import parse can read them (settings/transfer.rs keeps them apart).
        let mut t = ProfileSettings::default();
        assert!(apply_profile_field_lenient(&mut t, "execAfter", &json!(" echo {} ")));
        assert_eq!(t.exec_after, "echo {}");
        assert!(!apply_profile_field_lenient(&mut t, "rawArgs", &json!("--exec=x")));
        assert!(!apply_profile_field_lenient(&mut t, "noCheckCertificates", &json!("yes")));
    }

    #[test]
    fn validate_secret_headers() {
        use crate::settings::secrets::SecretField;
        assert_eq!(validate_secret(SecretField::Headers, " X: y \n\n").unwrap(), "X: y");
        assert!(validate_secret(SecretField::Headers, "Bad Name: x").is_err());
        assert_eq!(validate_secret(SecretField::Headers, "").unwrap(), "");
    }
}
