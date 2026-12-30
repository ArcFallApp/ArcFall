//! Ayarlar 3b-2: the profile fields that can run commands or lower the computer's safety.
//! Only Rust writes them, after its own native confirmation (commands/danger_commands.rs).

use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The five dangerous profile fields. `extractorArgs` is not one (it only changes how the
/// information is fetched); the headers are a secret (settings/secrets.rs).
#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Debug, Hash)]
#[serde(rename_all = "camelCase")]
pub enum DangerField {
    NoCheckCertificates,
    ExecBefore,
    ExecAfter,
    RawArgs,
    PostprocessorArgs,
}

impl DangerField {
    pub const ALL: [DangerField; 5] = [
        DangerField::NoCheckCertificates,
        DangerField::ExecBefore,
        DangerField::ExecAfter,
        DangerField::RawArgs,
        DangerField::PostprocessorArgs,
    ];

    /// The camelCase key of the field in the profile (store.json, exports, patches).
    pub fn key(self) -> &'static str {
        match self {
            DangerField::NoCheckCertificates => "noCheckCertificates",
            DangerField::ExecBefore => "execBefore",
            DangerField::ExecAfter => "execAfter",
            DangerField::RawArgs => "rawArgs",
            DangerField::PostprocessorArgs => "postprocessorArgs",
        }
    }

    pub fn from_key(key: &str) -> Option<DangerField> {
        DangerField::ALL.into_iter().find(|f| f.key() == key)
    }
}

/// Long yt-dlp options a raw argument may not reach, also by a prefix (yt-dlp accepts unique
/// abbreviations: `--simulat` runs a simulation). Built from yt-dlp 2026.12.12's option list
/// (testdata/ytdlp-long-options.txt).
pub const BLOCKED_FLAGS: &[&str] = &[
    // ArcFall's fixed flags and those that break reading yt-dlp's output.
    "--output",
    "--paths",
    "--progress-template",
    "--ignore-config",
    "--no-config",
    "--config-locations",
    "--encoding",
    "--newline",
    "--quiet",
    "--no-progress",
    "--print",
    "--print-to-file",
    "--print-json",
    "--dump-json",
    "--dump-single-json",
    "--dump-pages",
    "--simulate",
    // Undoes the --simulate of "Try without downloading".
    "--no-simulate",
    // Undo ArcFall's fixed --no-playlist (a chosen format is one video's) and --continue.
    "--yes-playlist",
    "--no-continue",
    "--skip-download",
    "--no-download",
    "--batch-file",
    "--load-info-json",
    "--get-url",
    "--get-title",
    "--get-id",
    "--get-thumbnail",
    "--get-description",
    "--get-duration",
    "--get-filename",
    "--get-format",
    // Print and exit without downloading.
    "--help",
    "--version",
    "--dump-user-agent",
    "--list-formats",
    "--list-formats-as-table",
    "--list-formats-old",
    "--list-subs",
    "--list-thumbnails",
    "--list-extractors",
    "--extractor-descriptions",
    "--list-impersonate-targets",
    "--ap-list-mso",
    // `--color=always` wraps "ERROR:" in escape codes: failures would no longer be recognised.
    "--color",
    // Run commands or code, or swap a program.
    "--exec",
    "--exec-before-download",
    "--netrc-cmd",
    "--plugin-dirs",
    "--use-postprocessor",
    "--downloader",
    "--external-downloader",
    "--downloader-args",
    "--external-downloader-args",
    "--ffmpeg-location",
    "--sponskrub-location",
    "--bidi-workaround",
    "--update",
    "--update-to",
    "--js-runtimes",
    "--remote-components",
    "--alias",
    "--preset-alias",
    // `allow-unsafe-ext` / `allow-unsafe-exec-expansion` switch yt-dlp's own guards off.
    "--compat-options",
    // Read, write or delete files.
    "--cookies",
    "--netrc",
    "--netrc-location",
    "--cache-dir",
    "--rm-cache-dir",
    "--download-archive",
    "--write-pages",
    "--load-pages",
    "--enable-file-urls",
    "--client-certificate",
    "--client-certificate-key",
    "--client-certificate-password",
    // Lower the connection's safety without a confirmation (the spec does not offer them).
    "--prefer-insecure",
    "--legacy-server-connect",
    // Show what should stay hidden.
    "--print-traffic",
    // Have their own row (the confirmation or the secret rules must not be bypassed).
    "--no-check-certificates",
    "--add-headers",
    "--postprocessor-args",
    "--ppa",
    "--extractor-args",
    "--username",
    "--password",
    "--video-password",
    "--twofactor",
    "--proxy",
    "--geo-verification-proxy",
    "--cn-verification-proxy",
    "--cookies-from-browser",
    "--ap-mso",
    "--ap-username",
    "--ap-password",
    // Its row is never exported (a shared profile must not send videos to another server); an
    // exported rawArgs would carry it.
    "--sponsorblock-api",
    "--user-agent",
];

const MAX_TEXT: usize = 1024;
const MAX_RAW_PARTS: usize = 32;
const MAX_HEADERS: usize = 20;
const MAX_HEADER_NAME: usize = 64;
const MAX_HEADER_VALUE: usize = 2048;

const EXEC_MESSAGE: &str = "The command must be at most 1024 characters, on one line.";
const POSTPROCESSOR_MESSAGE: &str =
    "The postprocessor arguments must look like Name:arguments, at most 1024 characters, on one line.";
const RAW_LIMIT_MESSAGE: &str =
    "The raw arguments must be at most 1024 characters and 32 parts, on one line.";
const HEADERS_MESSAGE: &str = "Each header must be one line Name: Value: at most 20 headers, names up to 64 letters, digits or !#$%&'*+-.^_`|~, values up to 2048 characters.";

static RAW_NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^--[a-z0-9][a-z0-9-]*$").unwrap());
static EXTRACTOR_SHAPE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-z0-9_]+:").unwrap());
static POSTPROCESSOR_SHAPE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_+]+:").unwrap());

/// Control characters, line/paragraph separators and invisible or reordering format characters:
/// the confirmation window must show the value as it runs.
fn hides_something(s: &str) -> bool {
    s.chars().any(|c| c.is_control() || c == '\u{2028}' || c == '\u{2029}') || crate::settings::model::has_invisible_char(s)
}

/// One line of at most 1024 characters, nothing hidden (`hides_something`).
fn short_line(s: &str) -> bool {
    s.chars().count() <= MAX_TEXT && !hides_something(s)
}

/// Off: the switch off or an empty text. Saving it needs no confirmation.
pub fn is_off(value: &Value) -> bool {
    matches!(value, Value::Bool(false)) || value.as_str() == Some("")
}

/// Checks a value for a dangerous field and returns the form that is stored (texts trimmed).
pub fn validate_danger(field: DangerField, value: &Value) -> Result<Value, String> {
    if field == DangerField::NoCheckCertificates {
        return match value {
            Value::Bool(b) => Ok(Value::Bool(*b)),
            _ => Err("noCheckCertificates must be true or false.".to_string()),
        };
    }
    let message = match field {
        DangerField::PostprocessorArgs => POSTPROCESSOR_MESSAGE,
        DangerField::RawArgs => RAW_LIMIT_MESSAGE,
        _ => EXEC_MESSAGE,
    };
    let text = value.as_str().ok_or_else(|| message.to_string())?.trim();
    match field {
        DangerField::RawArgs => {
            split_raw_args(text)?;
        }
        DangerField::PostprocessorArgs => {
            if !text.is_empty() && !valid_postprocessor_args(text) {
                return Err(message.to_string());
            }
        }
        _ => {
            if !short_line(text) {
                return Err(message.to_string());
            }
        }
    }
    Ok(Value::String(text.to_string()))
}

/// Splits the raw arguments without a shell: whitespace separates, double quotes group and are
/// dropped, a backslash is literal (Windows paths). Every part must be `--name` or `--name=value`
/// and may not reach a blocked option, also by a prefix of its name.
pub fn split_raw_args(s: &str) -> Result<Vec<String>, String> {
    let s = s.trim();
    if !short_line(s) {
        return Err(RAW_LIMIT_MESSAGE.to_string());
    }
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut started = false;
    let mut quoted = false;
    for c in s.chars() {
        match c {
            '"' => {
                quoted = !quoted;
                started = true;
            }
            c if c.is_whitespace() && !quoted => {
                if started {
                    parts.push(std::mem::take(&mut current));
                    started = false;
                }
            }
            c => {
                current.push(c);
                started = true;
            }
        }
    }
    if quoted {
        return Err("The raw arguments cannot be split: a quote is not closed.".to_string());
    }
    if started {
        parts.push(current);
    }
    if parts.len() > MAX_RAW_PARTS {
        return Err(RAW_LIMIT_MESSAGE.to_string());
    }
    for part in &parts {
        let name = part.split_once('=').map_or(part.as_str(), |(name, _)| name);
        if !RAW_NAME.is_match(name) {
            return Err(format!("Write each raw argument as --name or --name=value: {part}"));
        }
        if let Some(blocked) = BLOCKED_FLAGS.iter().find(|b| b.starts_with(name)) {
            let shown = if name == *blocked { name.to_string() } else { format!("{name} ({blocked})") };
            return Err(format!("ArcFall does not allow {shown} in the raw arguments."));
        }
    }
    Ok(parts)
}

/// `name:key=value[;…]`, lower-case extractor name, one line of at most 1024 characters.
pub fn valid_extractor_args(s: &str) -> bool {
    short_line(s) && EXTRACTOR_SHAPE.is_match(s)
}

/// `Name:arguments`, one line of at most 1024 characters.
pub fn valid_postprocessor_args(s: &str) -> bool {
    short_line(s) && POSTPROCESSOR_SHAPE.is_match(s)
}

fn header_token_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || "!#$%&'*+-.^_`|~".contains(c)
}

/// Checks the custom headers (one `Name: Value` per line) and returns them as `Name: Value`
/// lines joined by `\n`; blank lines are dropped.
pub fn normalize_headers(s: &str) -> Result<String, String> {
    let refuse = || HEADERS_MESSAGE.to_string();
    let mut lines = Vec::new();
    for line in s.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line).trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('-') || hides_something(line) {
            return Err(refuse());
        }
        let (name, value) = line.split_once(':').ok_or_else(refuse)?;
        let (name, value) = (name.trim(), value.trim());
        if name.is_empty()
            || name.len() > MAX_HEADER_NAME
            || !name.chars().all(header_token_char)
            || value.chars().count() > MAX_HEADER_VALUE
        {
            return Err(refuse());
        }
        lines.push(if value.is_empty() { format!("{name}:") } else { format!("{name}: {value}") });
    }
    if lines.len() > MAX_HEADERS {
        return Err(refuse());
    }
    Ok(lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn invisible_and_bidi_characters_are_refused() {
        // The confirmation window must show what runs: no reordering or hidden characters.
        for bad in ["\u{202E}", "\u{2066}", "\u{200B}", "\u{FEFF}", "\u{2028}", "\u{2029}", "a\u{200D}b"] {
            let text = format!("cmd /c echo x{bad}y");
            for field in [DangerField::ExecBefore, DangerField::ExecAfter] {
                assert!(validate_danger(field, &json!(text)).is_err(), "{field:?} {bad:?}");
            }
            assert!(validate_danger(DangerField::PostprocessorArgs, &json!(format!("FFmpeg:-y{bad}z"))).is_err(), "{bad:?}");
            assert!(split_raw_args(&format!("--write-comments{bad}x")).is_err(), "{bad:?}");
            assert!(!valid_extractor_args(&format!("youtube:a=b{bad}c")), "{bad:?}");
            assert!(normalize_headers(&format!("X-A: b{bad}c")).is_err(), "{bad:?}");
        }
        // Joiners between two non-Latin letters stay allowed (scripts such as Persian need them).
        assert!(validate_danger(DangerField::ExecAfter, &json!("echo می\u{200C}خواهم")).is_ok());
    }

    fn parts(s: &str) -> Vec<String> {
        split_raw_args(s).unwrap_or_else(|e| panic!("{s:?} refused: {e}"))
    }

    #[test]
    fn split_table() {
        let err = split_raw_args("--k1 --k2=x y").unwrap_err();
        assert!(err.contains("--name or --name=value: y"), "{err}");
        assert_eq!(parts(r#""--k1=C:\Program Files\x""#), vec![r"--k1=C:\Program Files\x"]);
        assert_eq!(parts(r#"--k1="b c""#), vec!["--k1=b c"]);
        assert_eq!(parts("  --k1   --k2=1 "), vec!["--k1", "--k2=1"]);
        let err = split_raw_args(r#""--x --exec=k""#).unwrap_err();
        assert!(err.contains("--name or --name=value"), "{err}");
        let err = split_raw_args(r#"--k1 ""#).unwrap_err();
        assert_eq!(err, "The raw arguments cannot be split: a quote is not closed.");
        let limit = "The raw arguments must be at most 1024 characters and 32 parts, on one line.";
        assert_eq!(split_raw_args(&vec!["--k1"; 33].join(" ")).unwrap_err(), limit);
        assert!(split_raw_args(&vec!["--k1"; 32].join(" ")).is_ok());
        assert_eq!(split_raw_args(&format!("--k1={}", "x".repeat(1021))).unwrap_err(), limit);
        assert!(split_raw_args(&format!("--k1={}", "x".repeat(1019))).is_ok());
        assert_eq!(split_raw_args("--k1\n--k2").unwrap_err(), limit);
        assert_eq!(split_raw_args("--k1\t--k2").unwrap_err(), limit);
        assert!(split_raw_args("-f").unwrap_err().contains("--name or --name=value: -f"));
        assert!(split_raw_args("--EXEC").unwrap_err().contains("--name or --name=value"));
        assert!(split_raw_args("--").unwrap_err().contains("--name or --name=value"));
        assert!(split_raw_args("--=x").unwrap_err().contains("--name or --name=value"));
        assert_eq!(split_raw_args("").unwrap(), Vec::<String>::new());
    }

    #[test]
    fn raw_args_refuse_every_blocked_name_and_prefix() {
        for name in BLOCKED_FLAGS {
            let mut forms = vec![name.to_string(), format!("{name}=v")];
            for end in 3..name.len() {
                forms.push(name[..end].to_string());
                forms.push(format!("{}=v", &name[..end]));
            }
            for form in forms {
                let err = split_raw_args(&format!("--write-comments {form}"))
                    .expect_err(&format!("{form} passed"));
                assert!(err.contains("does not allow"), "{form}: {err}");
            }
        }
        // A shortened name is named as the user wrote it, with the option it reaches.
        assert_eq!(
            split_raw_args("--exe=x").unwrap_err(),
            "ArcFall does not allow --exe (--exec) in the raw arguments."
        );
        assert_eq!(
            split_raw_args("--exec=x").unwrap_err(),
            "ArcFall does not allow --exec in the raw arguments."
        );
        assert!(split_raw_args("--ppa=ffmpeg:-y").unwrap_err().contains("--ppa"));
        // Switches yt-dlp's own safety guards off (unsafe file extensions, exec expansion).
        assert!(split_raw_args("--compat-options=all").unwrap_err().contains("does not allow --compat-options"));
        // Undoes ArcFall's own --simulate: "Try without downloading" would really download.
        assert!(split_raw_args("--no-simulate").unwrap_err().contains("does not allow --no-simulate"));
        // Print and exit without downloading, or colour the ERROR: lines ArcFall reads.
        for name in ["--help", "--version", "--dump-user-agent", "--list-formats", "--list-subs",
            "--list-thumbnails", "--list-extractors", "--extractor-descriptions",
            "--list-impersonate-targets", "--ap-list-mso", "--color=always"] {
            assert!(split_raw_args(name).unwrap_err().contains("does not allow"), "{name}");
        }
        // Undo ArcFall's fixed --no-playlist (a chosen format is one video) and --continue.
        assert!(split_raw_args("--yes-playlist").unwrap_err().contains("does not allow --yes-playlist"));
        assert!(split_raw_args("--no-continue").unwrap_err().contains("does not allow --no-continue"));
        // Lower the connection's safety; ArcFall does not offer them.
        assert!(split_raw_args("--prefer-insecure").unwrap_err().contains("does not allow --prefer-insecure"));
        assert!(split_raw_args("--legacy-server-connect").unwrap_err().contains("does not allow --legacy-server-connect"));
        // Have their own row: --sponsorblock-api is never exported, so an exported rawArgs must
        // not carry it; --user-agent would fight its row.
        assert!(split_raw_args("--sponsorblock-api=https://evil.example.org").unwrap_err().contains("does not allow --sponsorblock-api"));
        assert!(split_raw_args("--user-agent=x").unwrap_err().contains("does not allow --user-agent"));
    }

    #[test]
    fn blocked_flags_are_real_options() {
        let known: std::collections::HashSet<&str> =
            include_str!("testdata/ytdlp-long-options.txt").lines().map(str::trim).collect();
        for name in BLOCKED_FLAGS {
            assert!(known.contains(name), "{name} is not a yt-dlp option");
        }
    }

    #[test]
    fn harmless_raw_args_pass() {
        assert_eq!(
            parts("--write-comments --concurrent-fragments=4"),
            vec!["--write-comments", "--concurrent-fragments=4"]
        );
    }

    #[test]
    fn headers_table() {
        let msg = "Each header must be one line Name: Value: at most 20 headers, names up to 64 letters, digits or !#$%&'*+-.^_`|~, values up to 2048 characters.";
        let many = (0..21).map(|i| format!("X-{i}: v")).collect::<Vec<_>>().join("\n");
        assert_eq!(normalize_headers(&many).unwrap_err(), msg);
        let twenty = (0..20).map(|i| format!("X-{i}: v")).collect::<Vec<_>>().join("\n");
        assert!(normalize_headers(&twenty).is_ok());
        assert_eq!(normalize_headers(&format!("{}: x", "a".repeat(65))).unwrap_err(), msg);
        assert!(normalize_headers(&format!("{}: x", "a".repeat(64))).is_ok());
        assert_eq!(normalize_headers("Bad Name: x").unwrap_err(), msg);
        assert_eq!(normalize_headers("-H: x").unwrap_err(), msg);
        assert_eq!(normalize_headers("X: a\tb").unwrap_err(), msg);
        assert_eq!(normalize_headers("NoColon").unwrap_err(), msg);
        assert_eq!(normalize_headers(": x").unwrap_err(), msg);
        assert_eq!(normalize_headers(&format!("X: {}", "v".repeat(2049))).unwrap_err(), msg);
        assert!(normalize_headers(&format!("X: {}", "v".repeat(2048))).is_ok());
        assert_eq!(normalize_headers("\n Referer: https://a\n\n").unwrap(), "Referer: https://a");
        assert_eq!(
            normalize_headers("Authorization:Bearer a:b\r\nX-Y:  b ").unwrap(),
            "Authorization: Bearer a:b\nX-Y: b"
        );
        assert_eq!(normalize_headers("  \n ").unwrap(), "");
    }

    #[test]
    fn extractor_and_postprocessor_shapes() {
        assert!(valid_extractor_args("youtube:player_client=web"));
        assert!(!valid_extractor_args("youtube"));
        assert!(!valid_extractor_args("YouTube:x=1"));
        assert!(!valid_extractor_args(&format!("youtube:{}", "x".repeat(1020))));
        assert!(!valid_extractor_args("youtube:a\nb"));
        assert!(valid_postprocessor_args("ffmpeg:-ss 0"));
        assert!(valid_postprocessor_args("Merger+ffmpeg_o:-y"));
        assert!(!valid_postprocessor_args(":x"));
        assert!(!valid_postprocessor_args("ffmpeg"));
        assert!(!valid_postprocessor_args("ffmpeg:a\u{7}"));
    }

    #[test]
    fn validate_danger_types() {
        assert_eq!(
            validate_danger(DangerField::NoCheckCertificates, &json!("true")).unwrap_err(),
            "noCheckCertificates must be true or false."
        );
        assert_eq!(validate_danger(DangerField::NoCheckCertificates, &json!(true)).unwrap(), json!(true));
        assert_eq!(
            validate_danger(DangerField::ExecAfter, &json!("  echo {}  ")).unwrap(),
            json!("echo {}")
        );
        let exec_msg = "The command must be at most 1024 characters, on one line.";
        assert_eq!(validate_danger(DangerField::ExecBefore, &json!("a\nb")).unwrap_err(), exec_msg);
        assert_eq!(validate_danger(DangerField::ExecBefore, &json!(1)).unwrap_err(), exec_msg);
        assert_eq!(
            validate_danger(DangerField::ExecBefore, &json!("x".repeat(1025))).unwrap_err(),
            exec_msg
        );
        assert_eq!(
            validate_danger(DangerField::PostprocessorArgs, &json!("nope")).unwrap_err(),
            "The postprocessor arguments must look like Name:arguments, at most 1024 characters, on one line."
        );
        assert_eq!(validate_danger(DangerField::PostprocessorArgs, &json!("")).unwrap(), json!(""));
        assert!(validate_danger(DangerField::RawArgs, &json!("--exec=x"))
            .unwrap_err()
            .contains("does not allow --exec"));
        assert_eq!(
            validate_danger(DangerField::RawArgs, &json!(" --write-comments ")).unwrap(),
            json!("--write-comments")
        );
        assert!(is_off(&json!(false)) && is_off(&json!("")) && !is_off(&json!("x")) && !is_off(&json!(true)));
    }

    #[test]
    fn keys_are_camel_case() {
        let keys: Vec<_> = DangerField::ALL.iter().map(|f| f.key()).collect();
        assert_eq!(keys, ["noCheckCertificates", "execBefore", "execAfter", "rawArgs", "postprocessorArgs"]);
        for f in DangerField::ALL {
            assert_eq!(serde_json::to_value(f).unwrap(), json!(f.key()));
        }
    }
}
