// Secrets in yt-dlp's own output. `args_builder::redact_args` masks the argv ArcFall logs, but with
// `--verbose` yt-dlp prints its arguments and proxy map itself (`[debug] Command-line config: [...]`),
// and any line may echo a URL with a proxy's credentials. Every line a job prints passes through
// `mask_line` before it goes anywhere (log ring, `download:log`, the card's error, `main.log`).

use crate::download::state::DownloadOptions;

/// What a masked secret reads as.
pub const MASK: &str = "PRIVATE";

/// A user name shorter than this is too likely to be part of ordinary text ("a", "me"), so it is
/// masked only where it is the `--username=` argument. Passwords are masked wherever they appear.
const MIN_FREE_USERNAME: usize = 3;
const USERNAME_FLAG: &str = "--username=";
const HEADERS_FLAG: &str = "--add-headers=";

/// The secrets frozen in a job: the video password, user name, password and a proxy's `user:password` part, each also
/// in the escaped forms Python's `repr` gives it inside `Command-line config: [...]` / `Proxy map`.
pub fn secret_values(o: &DownloadOptions) -> Vec<String> {
    let mut out = with_repr_forms(&[o.video_password.as_str(), o.password.as_str(), proxy_credentials(&o.proxy).unwrap_or("")]);
    out.extend(username_forms(&o.username));
    for line in o.headers.lines() {
        if let Some((name, value)) = line.split_once(':') {
            out.extend(header_forms(name.trim(), value.trim_start()));
        }
    }
    out
}

/// A header value's forms: the value itself, or for a short one only `--add-headers=Name:<value>`.
fn header_forms(name: &str, value: &str) -> Vec<String> {
    let forms = with_repr_forms(&[value]);
    if value.chars().count() >= MIN_FREE_USERNAME {
        forms
    } else {
        forms.into_iter().map(|f| format!("{HEADERS_FLAG}{name}:{f}")).collect()
    }
}

/// A user name's forms for `mask_line`: the name itself, or for a short one only `--username=<name>`.
fn username_forms(name: &str) -> Vec<String> {
    let forms = with_repr_forms(&[name]);
    if name.chars().count() >= MIN_FREE_USERNAME {
        forms
    } else {
        forms.into_iter().map(|f| format!("{USERNAME_FLAG}{f}")).collect()
    }
}

/// The same secrets read back from an argv (`--video-password=…`, `--proxy=…`), for yt-dlp calls
/// made with `args_builder::network_args` only (the format list).
pub fn secret_values_in_args(args: &[String]) -> Vec<String> {
    let mut raw: Vec<&str> = Vec::new();
    let mut names: Vec<String> = Vec::new();
    for a in args {
        if let Some(name) = a.strip_prefix(USERNAME_FLAG) {
            names.extend(username_forms(name));
        } else if let Some((name, value)) = a.strip_prefix(HEADERS_FLAG).and_then(|h| h.split_once(':')) {
            names.extend(header_forms(name, value));
        } else if let Some(v) = ["--video-password=", "--password="].iter().find_map(|f| a.strip_prefix(f)) {
            raw.push(v);
        } else if let Some(creds) = a.strip_prefix("--proxy=").and_then(proxy_credentials) {
            raw.push(creds);
        }
    }
    let mut out = with_repr_forms(&raw);
    out.extend(names);
    out
}

/// The `user:password` between `://` and the last `@`, if any.
fn proxy_credentials(proxy: &str) -> Option<&str> {
    let (_, rest) = proxy.split_once("://")?;
    let at = rest.rfind('@')?;
    (at > 0).then(|| &rest[..at])
}

/// Characters Python's `str.isprintable()` rejects (approximation: control characters, every
/// whitespace but the space, format characters, private use; unassigned code points are not
/// covered); repr writes them escaped.
fn python_unprintable(c: char) -> bool {
    c.is_control()
        || (c.is_whitespace() && c != ' ')
        || matches!(c, '\u{00AD}' | '\u{034F}' | '\u{061C}' | '\u{115F}' | '\u{1160}' | '\u{180E}'
            | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{206F}'
            | '\u{3164}' | '\u{FEFF}' | '\u{FFA0}' | '\u{FFF9}'..='\u{FFFB}' | '\u{E0000}'..='\u{E007F}'
            | '\u{0600}'..='\u{0605}' | '\u{06DD}' | '\u{070F}' | '\u{0890}' | '\u{0891}' | '\u{08E2}'
            | '\u{110BD}' | '\u{110CD}' | '\u{13430}'..='\u{1343F}' | '\u{1BCA0}'..='\u{1BCA3}' | '\u{1D173}'..='\u{1D17A}'
            | '\u{E000}'..='\u{F8FF}' | '\u{FFFE}' | '\u{FFFF}' | '\u{F0000}'..='\u{10FFFF}')
}

/// `s` as it appears inside Python's repr of a longer string: `\` doubled, unprintable characters
/// as `\xNN` / `\uNNNN` / `\UNNNNNNNN`, and `'` as `\'` when the repr uses single quotes.
fn python_repr_body(s: &str, single_quoted: bool) -> String {
    let mut out = String::new();
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '\'' if single_quoted => out.push_str("\\'"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            c if python_unprintable(c) => {
                let n = c as u32;
                if n < 0x100 {
                    out.push_str(&format!("\\x{n:02x}"));
                } else if n < 0x10000 {
                    out.push_str(&format!("\\u{n:04x}"));
                } else {
                    out.push_str(&format!("\\U{n:08x}"));
                }
            }
            c => out.push(c),
        }
    }
    out
}

/// Each non-empty secret, plus its repr forms (Python picks the quote by the whole string, so both).
fn with_repr_forms(raw: &[&str]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for secret in raw.iter().filter(|s| !s.is_empty()) {
        for value in [secret.to_string(), python_repr_body(secret, true), python_repr_body(secret, false)] {
            if !out.contains(&value) {
                out.push(value);
            }
        }
    }
    out
}

/// `line` with every occurrence of each secret replaced by `PRIVATE`, longest secret first (so a
/// secret that contains another is masked whole).
pub fn mask_line(line: &str, secrets: &[String]) -> String {
    let mut sorted: Vec<&String> = secrets.iter().filter(|s| !s.is_empty()).collect();
    sorted.sort_by_key(|s| std::cmp::Reverse(s.len()));
    let mut out = line.to_string();
    for secret in sorted {
        if out.contains(secret.as_str()) {
            // A short secret is masked only after its flag; the flag (and a header's name) stays.
            let kept = if secret.starts_with(USERNAME_FLAG) {
                USERNAME_FLAG
            } else if secret.starts_with(HEADERS_FLAG) {
                secret.split_once(':').map_or("", |(flag_and_name, _)| flag_and_name)
            } else {
                ""
            };
            let mask = if kept.is_empty() || kept == USERNAME_FLAG { format!("{kept}{MASK}") } else { format!("{kept}:{MASK}") };
            out = out.replace(secret.as_str(), &mask);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::model::ProfileSettings;

    fn options(password: &str, proxy: &str) -> DownloadOptions {
        DownloadOptions::from_profile(&ProfileSettings {
            video_password: password.to_string(),
            proxy: proxy.to_string(),
            ..ProfileSettings::default()
        })
    }

    #[test]
    fn masks_password_and_proxy_credentials() {
        let secrets = secret_values(&options("hunter2", "socks5h://bob:s3cret@host:1080"));
        let line = "[debug] Command-line config: ['--video-password=hunter2', '--proxy=socks5h://bob:s3cret@host:1080']";
        assert_eq!(
            mask_line(line, &secrets),
            "[debug] Command-line config: ['--video-password=PRIVATE', '--proxy=socks5h://PRIVATE@host:1080']"
        );
        assert_eq!(
            mask_line("[debug] Proxy map: {'all': 'socks5h://bob:s3cret@host:1080'}", &secrets),
            "[debug] Proxy map: {'all': 'socks5h://PRIVATE@host:1080'}"
        );
        // A proxy without credentials has nothing to hide.
        assert!(secret_values(&options("", "http://127.0.0.1:8080")).is_empty());
    }

    #[test]
    fn masks_python_repr_escaped_secret() {
        let secrets = secret_values(&options("a'b\\c", ""));
        let line = r"[debug] Command-line config: ['--video-password=a\'b\\c', '--']";
        assert_eq!(mask_line(line, &secrets), "[debug] Command-line config: ['--video-password=PRIVATE', '--']");
        // The raw form is masked too (an error line may quote it as is).
        assert_eq!(mask_line("bad password a'b\\c", &secrets), "bad password PRIVATE");
    }

    // Python's repr picks double quotes for a string with `'` and no `"`: then only `\` is doubled.
    #[test]
    fn masks_python_repr_in_double_quotes() {
        let secrets = secret_values(&options("", "http://bob:a'b\\c@h:1"));
        let line = r#"[debug] Command-line config: ["--proxy=http://bob:a'b\\c@h:1"]"#;
        assert_eq!(mask_line(line, &secrets), r#"[debug] Command-line config: ["--proxy=http://PRIVATE@h:1"]"#);
        let map = r#"[debug] Proxy map: {'all': "http://bob:a'b\\c@h:1"}"#;
        assert_eq!(mask_line(map, &secrets), r#"[debug] Proxy map: {'all': "http://PRIVATE@h:1"}"#);
    }

    // repr writes characters Python does not print as \xNN / \uNNNN.
    #[test]
    fn masks_python_repr_of_unprintable_characters() {
        let secrets = secret_values(&options("", "http://bob:p\u{200B}w\u{A0}x@h:1"));
        let line = r"[debug] Command-line config: ['--proxy=http://bob:p\u200bw\xa0x@h:1']";
        assert_eq!(mask_line(line, &secrets), "[debug] Command-line config: ['--proxy=http://PRIVATE@h:1']");
    }

    #[test]
    fn masks_python_repr_of_private_use_and_format_characters() {
        let secrets = secret_values(&options("v\u{E000}w\u{0600}x\u{1D173}", ""));
        let line = r"[debug] Command-line config: ['--video-password=v\ue000w\u0600x\U0001d173']";
        assert_eq!(mask_line(line, &secrets), "[debug] Command-line config: ['--video-password=PRIVATE']");
    }

    #[test]
    fn secrets_are_found_in_an_argv_too() {
        let args = vec!["--encoding".to_string(), "utf-8".to_string(), "--video-password=pw1".to_string(), "--proxy=socks5://u:p2@h:1".to_string()];
        let secrets = secret_values_in_args(&args);
        assert_eq!(mask_line("ERROR: pw1 u:p2", &secrets), "ERROR: PRIVATE PRIVATE");
        assert!(secret_values_in_args(&["--proxy=http://h:1".to_string()]).is_empty());
    }

    #[test]
    fn masks_username_and_password() {
        let o = DownloadOptions::from_profile(&ProfileSettings {
            username: "aliveli".to_string(),
            password: "it's\\pw".to_string(),
            ..ProfileSettings::default()
        });
        let secrets = secret_values(&o);
        let line = r"[debug] Command-line config: ['--username=aliveli', '--password=it\'s\\pw']";
        assert_eq!(mask_line(line, &secrets), "[debug] Command-line config: ['--username=PRIVATE', '--password=PRIVATE']");
        assert_eq!(mask_line("ERROR: login failed for aliveli", &secrets), "ERROR: login failed for PRIVATE");
        let args = vec!["--username=aliveli".to_string(), "--password=sifre9".to_string()];
        assert_eq!(mask_line("aliveli sifre9", &secret_values_in_args(&args)), "PRIVATE PRIVATE");
    }

    #[test]
    fn a_short_user_name_is_masked_only_as_the_argument() {
        let o = DownloadOptions::from_profile(&ProfileSettings {
            username: "me".to_string(),
            password: "pw9".to_string(),
            ..ProfileSettings::default()
        });
        let secrets = secret_values(&o);
        let line = "[debug] Command-line config: ['--username=me', '--password=pw9']";
        assert_eq!(mask_line(line, &secrets), "[debug] Command-line config: ['--username=PRIVATE', '--password=PRIVATE']");
        assert_eq!(mask_line("[download] Destination: Welcome home.mp4", &secrets), "[download] Destination: Welcome home.mp4");
        let args = vec!["--username=a".to_string(), "--password=pw9".to_string()];
        assert_eq!(mask_line("a video, --username=a", &secret_values_in_args(&args)), "a video, --username=PRIVATE");
    }

    #[test]
    fn empty_secrets_mask_nothing() {
        let secrets = secret_values(&options("", ""));
        assert!(secrets.is_empty());
        assert_eq!(mask_line("[download] 10% of 5MiB", &secrets), "[download] 10% of 5MiB");
        assert_eq!(mask_line("x", &[String::new()]), "x");
    }

    #[test]
    fn longest_secret_first() {
        let secrets = vec!["ab".to_string(), "abcd".to_string()];
        assert_eq!(mask_line("xabcdx ab", &secrets), "xPRIVATEx PRIVATE");
    }

    #[test]
    fn proxy_credentials_end_at_the_last_at_sign() {
        // `@` in a password is written %40 (Settings says so), but take the last `@` anyway.
        let secrets = secret_values(&options("", "http://u:p%40ss@h:1"));
        assert_eq!(mask_line("http://u:p%40ss@h:1", &secrets), "http://PRIVATE@h:1");
    }

    #[test]
    fn masks_header_values_in_argv_and_repr() {
        let o = DownloadOptions::from_profile(&ProfileSettings {
            headers: "Authorization: tok3n'x\nX-A: k".to_string(),
            ..ProfileSettings::default()
        });
        let line = r#"[debug] Command-line config: ["--add-headers=Authorization:tok3n'x", '--add-headers=X-A:k']"#;
        let masked = r#"[debug] Command-line config: ["--add-headers=Authorization:PRIVATE", '--add-headers=X-A:PRIVATE']"#;
        let single = r#"['--add-headers=Authorization:tok3n\'x']"#;
        for secrets in [
            secret_values(&o),
            secret_values_in_args(&["--add-headers=Authorization:tok3n'x".to_string(), "--add-headers=X-A:k".to_string()]),
        ] {
            assert_eq!(mask_line(line, &secrets), masked);
            assert_eq!(mask_line(single, &secrets), "['--add-headers=Authorization:PRIVATE']");
            assert_eq!(mask_line("sent tok3n'x again", &secrets), "sent PRIVATE again");
            // A one-letter value is masked only as the argument.
            assert_eq!(mask_line("ok, keep it", &secrets), "ok, keep it");
        }
    }
}
