//! A file-name template written by hand (Expert mode). Only a safe subset of yt-dlp's
//! output-template language is accepted; anything outside it is refused with a reason.
//! One parser serves both the check and the approximate example name.

use serde::Serialize;

use crate::security::download_policy::{expands_outside, has_control_char};
use crate::settings::file_name::MAX_FOLDER_LEVELS;

pub const MAX_CUSTOM_TEMPLATE_LEN: usize = 1000;
/// A file-name box field's default text or date format.
pub const MAX_FIELD_TEXT_LEN: usize = 100;
/// A file-name box text section ("Sezon ").
pub const MAX_SEP_TEXT_LEN: usize = 40;
/// The strftime codes a date format may use (each gives two digits or more, a name or AM/PM; not
/// %w, one digit, which would let "COM%w" write the device name COM3).
const DATE_CODES: &str = "aAbBdHIjmMpSUWyY";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TemplateError {
    Empty,
    TooLong,
    Control,
    Outside,
    Syntax,
    BadChar,
    ReservedName,
    FolderName,
    TooManyFolders,
    FolderExpr,
    TextTooLong,
    DateCode,
    SepTextTooLong,
}

impl TemplateError {
    pub fn message(&self) -> String {
        match self {
            Self::Empty => "The file name template is empty.".to_string(),
            Self::TooLong => format!("The file name template is longer than {MAX_CUSTOM_TEMPLATE_LEN} characters."),
            Self::Control => "The file name template contains control or invisible (text-direction) characters.".to_string(),
            Self::Outside => "The file name must stay inside the download folder (no \"..\", leading \"/\" or \"~\", drive, backslash, \"$\" or %NAME% variable).".to_string(),
            Self::Syntax => "A field is not written correctly: use %(field)s, and %% for a percent sign.".to_string(),
            Self::BadChar => "These characters can't be used here: < > : \" | ? * (and /, \\ or % inside a default or replacement text).".to_string(),
            Self::ReservedName => "A folder or file name can't be a Windows device name such as CON, NUL, COM1 or LPT1.".to_string(),
            Self::FolderName => "A folder name can't be empty or end with a space or a dot, and the file name can't end with a dot.".to_string(),
            Self::TooManyFolders => format!("At most {MAX_FOLDER_LEVELS} folders."),
            Self::FolderExpr => "Folder names can only use plain fields, with a default or date format.".to_string(),
            Self::TextTooLong => format!("At most {MAX_FIELD_TEXT_LEN} characters."),
            Self::SepTextTooLong => format!("At most {MAX_SEP_TEXT_LEN} characters."),
            Self::DateCode => format!("A date format can only use these codes: %{}.", DATE_CODES.chars().map(String::from).collect::<Vec<_>>().join(" %")),
        }
    }
}

/// One alternative of a field: `name` and its optional `>strftime` format (kept as written).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Expr {
    pub name: String,
    pub strf: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Field {
    pub exprs: Vec<Expr>,
    pub replacement: Option<String>,
    pub default: Option<String>,
    /// Flags, width and precision between `)` and the conversion, e.g. `03` or `#.40`.
    pub spec: String,
    pub conv: char,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Segment {
    /// Plain text, with `%%` already read as `%`.
    Lit(String),
    Field(Field),
}

/// Trims the text and drops every trailing `.%(ext)s`: Rust always adds the extension itself.
pub fn normalize_custom_template(text: &str) -> String {
    let mut t = text.trim();
    while let Some(rest) = t.strip_suffix(".%(ext)s") {
        t = rest;
    }
    t.to_string()
}

/// Checks a hand-written template and returns it normalized (without the extension).
pub fn validate_custom_template(text: &str) -> Result<String, TemplateError> {
    let t = normalize_custom_template(text);
    parse(&t)?;
    Ok(t)
}

/// The common checks of a field's own text; `None` when it is empty.
fn check_field_text(text: &str) -> Result<Option<&str>, TemplateError> {
    let t = text.trim();
    if t.is_empty() {
        return Ok(None);
    }
    if t.chars().count() > MAX_FIELD_TEXT_LEN {
        return Err(TemplateError::TextTooLong);
    }
    if has_control_char(t) || has_hidden_char(t) {
        return Err(TemplateError::Control);
    }
    // The extension follows a name that ends with it: "x..mp4".
    if t.ends_with('.') {
        return Err(TemplateError::FolderName);
    }
    Ok(Some(t))
}

/// A field's default text (file-name box), trimmed. It goes after `|` in the field, as it is:
/// no `)` or `(` (one ends the field, Python's `%` formatting counts both) and nothing a default
/// may not hold in a hand-written template. A device name is refused wherever the field stands:
/// the fields before it may all be left out.
pub fn check_default_text(text: &str) -> Result<Option<String>, TemplateError> {
    let Some(t) = check_field_text(text)? else { return Ok(None) };
    if t.contains(DEFAULT_BAD) || t.contains(['(', ')']) {
        return Err(TemplateError::BadChar);
    }
    if is_reserved(t, true) {
        return Err(TemplateError::ReservedName);
    }
    Ok(Some(t.to_string()))
}

/// A file-name box text section ("Sezon "), kept as it is (its spaces belong to the name): the
/// checks of a default text, plus no `{` or `}` (it can go inside a `&` replacement, where yt-dlp
/// reads them as a format). Only spaces is empty: `None`.
pub fn check_sep_text(text: &str) -> Result<Option<String>, TemplateError> {
    if text.trim().is_empty() {
        return Ok(None);
    }
    if text.chars().count() > MAX_SEP_TEXT_LEN {
        return Err(TemplateError::SepTextTooLong);
    }
    // Checked untrimmed: a line break at the end is still in the name.
    if has_control_char(text) || has_hidden_char(text) {
        return Err(TemplateError::Control);
    }
    let t = text.trim();
    if t.ends_with('.') {
        return Err(TemplateError::FolderName);
    }
    if t.contains(DEFAULT_BAD) || t.contains(['(', ')', '{', '}']) {
        return Err(TemplateError::BadChar);
    }
    if is_reserved(t, true) {
        return Err(TemplateError::ReservedName);
    }
    Ok(Some(text.to_string()))
}

/// Whether a text, with a value written right after it, can make a device name: it is (in any
/// case, leading spaces dropped) a device name's start or the whole of one ("CO" + "N" is CON).
pub fn is_device_prefix(text: &str) -> bool {
    let t = text.trim_start().to_ascii_uppercase();
    if t.is_empty() {
        return false;
    }
    let mut names: Vec<String> = RESERVED.iter().map(|s| s.to_ascii_uppercase()).collect();
    for d in 1..=9 {
        names.push(format!("COM{d}"));
        names.push(format!("LPT{d}"));
    }
    names.iter().any(|n| n.starts_with(&t))
}

/// A date field's own strftime text, trimmed (commas are escaped when the template is built).
pub fn check_custom_date(text: &str) -> Result<Option<String>, TemplateError> {
    let Some(t) = check_field_text(text)? else { return Ok(None) };
    if t.contains(['\\', '(', ')', '&', '|', '<', '>', ':', '"', '?', '*']) {
        return Err(TemplateError::BadChar);
    }
    let mut chars = t.chars();
    while let Some(c) = chars.next() {
        if c == '%' && !chars.next().is_some_and(|n| DATE_CODES.contains(n)) {
            return Err(TemplateError::DateCode);
        }
    }
    // The text before the first code is written as it is, perhaps at the start of a name ("CON.%Y");
    // with no code at all the whole text is ("Aux"). "CON%d" gives CON25: not a device.
    // Its codes are never one digit (%w is refused above): "COM%d" is COM05, not COM5.
    let lead = t.split('%').next().unwrap_or("");
    if is_device(lead, !t.contains('%')) {
        return Err(TemplateError::ReservedName);
    }
    Ok(Some(t.to_string()))
}

/// C1 controls, line separators and invisible format characters (zero-width marks, the BOM,
/// text-direction marks: `gpj.exe` shown as `exe.jpg`) — the same rule as a profile's name, so a
/// joiner inside an emoji or a Persian word passes.
fn has_hidden_char(text: &str) -> bool {
    text.chars().any(|c| matches!(c, '\u{80}'..='\u{9f}' | '\u{2028}' | '\u{2029}'))
        || crate::settings::model::has_invisible_char(text)
}

const PLAIN_BAD: &[char] = &['<', '>', ':', '"', '|', '?', '*'];
// A `%` there could pair with another into a `%NAME%` variable (see `expands_outside`).
const DEFAULT_BAD: &[char] = &['/', ':', '<', '>', '"', '|', '?', '*', '\\', '%'];
const REPLACEMENT_BAD: &[char] = &['/', ':', '<', '>', '"', '?', '*', '\\', '%'];
const CONVERSIONS: &[char] = &['s', 'd', 'i', 'f', 'j', 'l', 'q', 'S', 'B', 'U', 'D'];

/// Reads a normalized template into its parts (split on plain `/`), each a list of segments.
pub(crate) fn parse(t: &str) -> Result<Vec<Vec<Segment>>, TemplateError> {
    if t.is_empty() {
        return Err(TemplateError::Empty);
    }
    if t.chars().count() > MAX_CUSTOM_TEMPLATE_LEN {
        return Err(TemplateError::TooLong);
    }
    if has_control_char(t) || has_hidden_char(t) {
        return Err(TemplateError::Control);
    }
    if t.contains("..") || t.starts_with('/') || t.as_bytes().get(1) == Some(&b':') {
        return Err(TemplateError::Outside);
    }
    if expands_outside(&format!("{t}.%(ext)s")) {
        return Err(TemplateError::Outside);
    }
    let chars: Vec<char> = t.chars().collect();
    let mut parts: Vec<Vec<Segment>> = vec![Vec::new()];
    let mut lit = String::new();
    let flush = |lit: &mut String, parts: &mut Vec<Vec<Segment>>| {
        if !lit.is_empty() {
            parts.last_mut().unwrap().push(Segment::Lit(std::mem::take(lit)));
        }
    };
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        match c {
            '%' => match chars.get(i + 1) {
                Some('%') => {
                    lit.push('%');
                    i += 2;
                }
                Some('(') => {
                    flush(&mut lit, &mut parts);
                    let (field, next) = parse_field(&chars, i + 2)?;
                    parts.last_mut().unwrap().push(Segment::Field(field));
                    i = next;
                }
                _ => return Err(TemplateError::Syntax),
            },
            '/' => {
                flush(&mut lit, &mut parts);
                parts.push(Vec::new());
                i += 1;
            }
            '\\' => return Err(TemplateError::Outside),
            c if PLAIN_BAD.contains(&c) => return Err(TemplateError::BadChar),
            c => {
                lit.push(c);
                i += 1;
            }
        }
    }
    flush(&mut lit, &mut parts);
    check_parts(&parts)?;
    Ok(parts)
}

/// `start` is the first character after `%(`. Returns the field and the index after its conversion.
fn parse_field(chars: &[char], start: usize) -> Result<(Field, usize), TemplateError> {
    let close = chars[start..].iter().position(|&c| c == ')').ok_or(TemplateError::Syntax)? + start;
    let body = &chars[start..close];
    // Flags, width, precision, then one conversion.
    let mut j = close + 1;
    let mut spec = String::new();
    while let Some(&c) = chars.get(j) {
        if "#+- 0".contains(c) { spec.push(c); j += 1; } else { break; }
    }
    while let Some(&c) = chars.get(j) {
        if c.is_ascii_digit() { spec.push(c); j += 1; } else { break; }
    }
    if chars.get(j) == Some(&'.') {
        spec.push('.');
        j += 1;
        let digits_start = j;
        while let Some(&c) = chars.get(j) {
            if c.is_ascii_digit() { spec.push(c); j += 1; } else { break; }
        }
        if j == digits_start {
            return Err(TemplateError::Syntax);
        }
    }
    let conv = match chars.get(j) {
        Some(&c) if CONVERSIONS.contains(&c) => c,
        _ => return Err(TemplateError::Syntax),
    };
    let (exprs, replacement, default) = parse_body(body)?;
    Ok((Field { exprs, replacement, default, spec, conv }, j + 1))
}

type Body = (Vec<Expr>, Option<String>, Option<String>);

fn parse_body(body: &[char]) -> Result<Body, TemplateError> {
    let mut exprs = Vec::new();
    let mut k = 0;
    loop {
        let mut name = String::new();
        while let Some(&c) = body.get(k) {
            if c.is_ascii_alphanumeric() || "_.:+-*".contains(c) {
                name.push(c);
                k += 1;
            } else {
                break;
            }
        }
        let mut strf = None;
        if body.get(k) == Some(&'>') {
            k += 1;
            let mut f = String::new();
            while let Some(&c) = body.get(k) {
                match c {
                    ',' | '&' | '|' => break,
                    '\\' if body.get(k + 1) == Some(&',') => {
                        f.push_str("\\,");
                        k += 2;
                    }
                    '\\' => return Err(TemplateError::Outside),
                    c => {
                        f.push(c);
                        k += 1;
                    }
                }
            }
            strf = Some(f);
        }
        exprs.push(Expr { name, strf });
        match body.get(k) {
            Some(',') => k += 1,
            None | Some('&') | Some('|') => break,
            Some(_) => return Err(TemplateError::Syntax),
        }
    }
    // An empty name means the whole video information: a name thousands of characters long.
    if exprs.iter().any(|e| e.name.is_empty()) {
        return Err(TemplateError::Syntax);
    }
    let mut replacement = None;
    if body.get(k) == Some(&'&') {
        k += 1;
        let mut r = String::new();
        let mut in_brace = false;
        while let Some(&c) = body.get(k) {
            if c == '|' && !in_brace {
                break;
            }
            if in_brace {
                if c == '}' {
                    in_brace = false;
                } else if !(c.is_ascii_alphanumeric() || ":<>^=+- #.,_%".contains(c)) {
                    return Err(TemplateError::BadChar);
                }
            } else if c == '{' {
                in_brace = true;
            } else if c == '}' {
                return Err(TemplateError::Syntax);
            } else if REPLACEMENT_BAD.contains(&c) {
                return Err(TemplateError::BadChar);
            }
            r.push(c);
            k += 1;
        }
        if in_brace {
            return Err(TemplateError::Syntax);
        }
        replacement = Some(r);
    }
    let mut default = None;
    if body.get(k) == Some(&'|') {
        let d: String = body[k + 1..].iter().collect();
        if d.contains(DEFAULT_BAD) {
            return Err(TemplateError::BadChar);
        }
        default = Some(d);
    }
    Ok((exprs, replacement, default))
}

const RESERVED: [&str; 4] = ["con", "prn", "aux", "nul"];

/// Whether a name starting with `lead` is a device name. `whole`: nothing follows `lead` in the
/// name, so `lead` alone can be one (`Con` + a field is `Con…`, not `CON`). `COM` or `LPT` with
/// a field after it is one too: the field can start with a digit (COM3).
fn is_reserved(lead: &str, whole: bool) -> bool {
    is_device(lead, whole) || (!whole && is_com_or_lpt(lead))
}

/// `COM` or `LPT`, in any case: a device name once a digit follows.
pub(crate) fn is_com_or_lpt(text: &str) -> bool {
    text.eq_ignore_ascii_case("com") || text.eq_ignore_ascii_case("lpt")
}

fn is_device(lead: &str, whole: bool) -> bool {
    let lower = lead.to_ascii_lowercase();
    let mut names: Vec<String> = RESERVED.iter().map(|s| s.to_string()).collect();
    for d in ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "\u{b9}", "\u{b2}", "\u{b3}"] {
        names.push(format!("com{d}"));
        names.push(format!("lpt{d}"));
    }
    names.iter().any(|n| match lower.strip_prefix(n.as_str()) {
        Some(rest) => (rest.is_empty() && whole) || rest.starts_with('.') || rest.starts_with(' '),
        None => false,
    })
}

/// Whether a name starting with field `f` can come out as a device name through text written as
/// it is: the default, the replacement's text before its first `{`, or a date format without codes.
fn starts_with_reserved_text(f: &Field, after: &[Segment]) -> bool {
    let next = match after.first() {
        Some(Segment::Lit(l)) => l.as_str(),
        _ => "",
    };
    let rest_whole = after.len() <= 1 && (after.is_empty() || !next.is_empty());
    let replacement = f.replacement.as_deref().map(|r| match r.find('{') {
        Some(i) => (&r[..i], false),
        None => (r, true),
    });
    let dates = f.exprs.iter().filter_map(|e| e.strf.as_deref()).filter(|s| !s.contains('%')).map(|s| (s, true));
    f.default.as_deref().map(|d| (d, true)).into_iter().chain(replacement).chain(dates).any(|(text, own_whole)| {
        if own_whole {
            is_reserved(&format!("{text}{next}"), rest_whole)
        } else {
            is_reserved(text, false)
        }
    })
}

/// Whether a name's start is a device name when the fields before some point are all missing:
/// a missing field writes its default (yt-dlp's "NA" without one), so the texts around an empty
/// field meet ("NU" + "" + "L" is NUL; "CO" + "" + "M" + a number is COM3). A field that is
/// written starts with its replacement's own text, then its value, which can start with a digit.
fn lead_over_missing_is_reserved(part: &[Segment]) -> bool {
    let mut lead = String::new();
    for seg in part {
        match seg {
            Segment::Lit(l) => lead.push_str(l),
            Segment::Field(f) => {
                // Written: a replacement's own text comes first, then (with `{}`) the value.
                let pre = f.replacement.as_deref().map_or("", |r| r.find('{').map_or(r, |i| &r[..i]));
                let shown = format!("{lead}{pre}");
                if !shown.is_empty() && is_reserved(&shown, false) {
                    return true;
                }
                lead.push_str(f.default.as_deref().unwrap_or("NA"));
            }
        }
    }
    is_reserved(&lead, true)
}

fn check_parts(parts: &[Vec<Segment>]) -> Result<(), TemplateError> {
    let last = parts.len() - 1;
    for (n, part) in parts.iter().enumerate() {
        if part.is_empty() {
            return Err(TemplateError::FolderName);
        }
        if let Some(Segment::Lit(lead)) = part.first() {
            if is_reserved(lead, part.len() == 1) {
                return Err(TemplateError::ReservedName);
            }
        }
        if let Some(Segment::Field(f)) = part.first() {
            if starts_with_reserved_text(f, &part[1..]) {
                return Err(TemplateError::ReservedName);
            }
        }
        if lead_over_missing_is_reserved(part) {
            return Err(TemplateError::ReservedName);
        }
        if n == last {
            // The extension follows: "x." would become "x..mp4", which the download check refuses.
            if let Some(Segment::Lit(end)) = part.last() {
                if end.ends_with('.') {
                    return Err(TemplateError::FolderName);
                }
            }
            continue;
        }
        if can_be_parent(part) {
            return Err(TemplateError::Outside);
        }
        if let Some(Segment::Lit(end)) = part.last() {
            if end.ends_with(' ') || end.ends_with('.') {
                return Err(TemplateError::FolderName);
            }
        }
        for seg in part {
            if let Segment::Field(f) = seg {
                let plain = |e: &Expr| !e.name.is_empty() && e.name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
                if !f.exprs.iter().all(plain) {
                    return Err(TemplateError::FolderExpr);
                }
                // A list (`l`, `j`) skips args_builder's leading-dot guard (--replace-in-metadata
                // leaves lists alone), so a remote `[".."]` would climb out; only text and numbers.
                if !FOLDER_CONVERSIONS.contains(&f.conv) {
                    return Err(TemplateError::FolderExpr);
                }
                // An aligned brace pads with its fill after that guard: `{:.>2.0}` writes `..`.
                if f.replacement.as_deref().is_some_and(has_aligned_brace) {
                    return Err(TemplateError::Outside);
                }
            }
        }
    }
    if last > MAX_FOLDER_LEVELS {
        return Err(TemplateError::TooManyFolders);
    }
    Ok(())
}

/// Whether a folder part can come out as dots and spaces only, with two dots or more (`..`, the
/// parent folder). A remote value can be empty but never starts with a dot (args_builder replaces
/// leading dots in folder fields); a default, a replacement's own text and a date format without
/// codes are written as they are.
fn can_be_parent(part: &[Segment]) -> bool {
    let dotty = |s: &str| s.chars().all(|c| c == '.' || c.is_whitespace());
    let dots = |s: &str| s.chars().filter(|&c| c == '.').count();
    let mut most = 0;
    for seg in part {
        match seg {
            Segment::Lit(lit) if dotty(lit) => most += dots(lit),
            Segment::Lit(_) => return false,
            Segment::Field(f) => {
                // `{…}` in a replacement may come out empty (`{:.0}`): only its own text counts.
                let replacement = f.replacement.as_deref().map(without_braces);
                let options = [f.default.as_deref(), replacement.as_deref()]
                    .into_iter()
                    .chain(f.exprs.iter().map(|e| e.strf.as_deref()));
                most += options.flatten().filter(|o| dotty(o)).map(dots).max().unwrap_or(0);
            }
        }
    }
    most >= 2
}

/// Conversions a folder field may use: text and numbers, never a list or quoting.
const FOLDER_CONVERSIONS: &[char] = &['s', 'd', 'i', 'f', 'S', 'U', 'D'];

/// Whether a replacement has a `{…}` with an alignment (`<`, `>`, `^`, `=`), whose fill character
/// is written as it is.
fn has_aligned_brace(r: &str) -> bool {
    let mut inside = false;
    for c in r.chars() {
        match c {
            '{' => inside = true,
            '}' => inside = false,
            '<' | '>' | '^' | '=' if inside => return true,
            _ => {}
        }
    }
    false
}

fn without_braces(r: &str) -> String {
    let mut out = String::new();
    let mut depth = false;
    for c in r.chars() {
        match c {
            '{' => depth = true,
            '}' => depth = false,
            c if !depth => out.push(c),
            _ => {}
        }
    }
    out
}

/// The approximate example name of a hand-written template (without the extension), filled
/// with the field table's sample values. What it can't work out shows as "…".
pub fn preview_custom_template(text: &str) -> Result<String, TemplateError> {
    let t = normalize_custom_template(text);
    let parts = parse(&t)?;
    let names: Vec<String> = parts
        .iter()
        .map(|part| {
            part.iter()
                .map(|seg| match seg {
                    Segment::Lit(lit) => lit.clone(),
                    Segment::Field(f) => preview_field(f),
                })
                .collect()
        })
        .collect();
    Ok(names.join("/"))
}

fn sample_of(name: &str) -> Option<&'static str> {
    crate::download::file_name_fields::all()
        .iter()
        .find(|f| f.key == name || f.expr.split(',').next() == Some(name))
        .map(|f| f.sample.as_str())
        .filter(|s| !s.is_empty())
}

fn preview_field(f: &Field) -> String {
    let plain = |n: &str| !n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    if !f.exprs.iter().all(|e| plain(&e.name)) {
        return "…".to_string();
    }
    let found = f.exprs.iter().find_map(|e| {
        sample_of(&e.name).map(|v| match &e.strf {
            Some(fmt) => strftime(v, fmt),
            None => v.to_string(),
        })
    });
    let precision: Option<usize> = f.spec.split_once('.').and_then(|(_, n)| n.parse().ok());
    let value = match found {
        Some(v) => {
            let v = v.replace('/', "\u{29f8}");
            match &f.replacement {
                Some(r) => fill_replacement(r, &v),
                None => v,
            }
        }
        None => f.default.clone().unwrap_or_else(|| "NA".to_string()),
    };
    let mut out = match precision {
        Some(n) => value.chars().take(n).collect(),
        None => value,
    };
    if f.conv == 'd' && f.spec.starts_with('0') && !out.is_empty() && out.chars().all(|c| c.is_ascii_digit()) {
        let width: usize = f.spec.trim_start_matches('0').split('.').next().unwrap_or("").parse().unwrap_or(0);
        while out.len() < width {
            out.insert(0, '0');
        }
    }
    out
}

/// `{}` and `{:…}` take the value; only a `.N` precision is applied.
fn fill_replacement(r: &str, value: &str) -> String {
    let mut out = String::new();
    let mut rest = r;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let close = rest[open..].find('}').map(|c| c + open).unwrap_or(rest.len() - 1);
        let inner = &rest[open + 1..close];
        let precision: Option<usize> = inner.split_once('.').and_then(|(_, n)| n.trim_end_matches(|c: char| !c.is_ascii_digit()).parse().ok());
        match precision {
            Some(n) => out.extend(value.chars().take(n)),
            None => out.push_str(value),
        }
        rest = &rest[close + 1..];
    }
    out.push_str(rest);
    out
}

const MONTHS: [&str; 12] = [
    "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December",
];

/// The common strftime codes on a `YYYYMMDD` sample; other codes stay as written.
fn strftime(value: &str, fmt: &str) -> String {
    let fmt = fmt.replace("\\,", ",");
    if value.len() != 8 || !value.chars().all(|c| c.is_ascii_digit()) {
        return value.to_string();
    }
    let (y, m, d) = (&value[0..4], &value[4..6], &value[6..8]);
    let (year, month, day): (u32, usize, u32) = (y.parse().unwrap(), m.parse().unwrap(), d.parse().unwrap());
    if !(1..=12).contains(&month) {
        return value.to_string();
    }
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let lengths = [31, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let yday: u32 = lengths[..month - 1].iter().sum::<u32>() + day;
    let mut out = String::new();
    let mut chars = fmt.chars();
    while let Some(c) = chars.next() {
        if c != '%' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('Y') => out.push_str(y),
            Some('m') => out.push_str(m),
            Some('d') => out.push_str(d),
            Some('y') => out.push_str(&y[2..]),
            Some('B') => out.push_str(MONTHS[month - 1]),
            Some('b') => out.push_str(&MONTHS[month - 1][..3]),
            Some('j') => out.push_str(&format!("{yday:03}")),
            Some(other) => {
                out.push('%');
                out.push(other);
            }
            None => out.push('%'),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::security::download_policy::validate_relative_template;

    const FIXTURES: &str = include_str!("../../../src/features/fileName/naming-fixtures.json");

    const FULL_CONTROL: [&str; 8] = [
        "%(uploader|Unknown)s/%(upload_date>%Y.%m.%d)s - %(title).80s",
        "%(release_date>%Y,upload_date>%Y|Unknown)s/%(title)s",
        "%(playlist_index+10)03d - %(title)s",
        "%(tags.0)s %(id.3:7)s",
        "%(chapters&has chapters|no chapters)s",
        "%(title&TITLE={:>20}|NO TITLE)s",
        "100%% %(title)s",
        "%(title)#S",
    ];

    fn fixture_templates() -> Vec<String> {
        let items: Vec<serde_json::Value> = serde_json::from_str(FIXTURES).unwrap();
        items
            .iter()
            .map(|i| i["template"].as_str().unwrap().strip_suffix(".%(ext)s").unwrap().to_string())
            .collect()
    }

    #[test]
    fn every_pill_template_is_accepted() {
        let all = fixture_templates();
        assert!(all.len() >= 15);
        for t in all {
            assert_eq!(validate_custom_template(&t), Ok(t.clone()), "{t}");
        }
    }

    #[test]
    fn full_control_examples_are_accepted() {
        for t in FULL_CONTROL {
            assert!(validate_custom_template(t).is_ok(), "{t}: {:?}", validate_custom_template(t));
        }
    }

    #[test]
    fn default_and_replacement_text_cannot_escape() {
        assert_eq!(validate_custom_template("%(x|a/b)s"), Err(TemplateError::BadChar));
        assert_eq!(validate_custom_template("%(x&C:{})s"), Err(TemplateError::BadChar));
        assert_eq!(validate_custom_template("%(x|..)s"), Err(TemplateError::Outside));
        assert_eq!(validate_custom_template("%(x|a)b)s"), Err(TemplateError::Syntax));
        assert_eq!(validate_custom_template("%(x&{}/|)s"), Err(TemplateError::BadChar));
        assert_eq!(validate_custom_template("%(x|a\\b)s"), Err(TemplateError::BadChar));
        assert_eq!(validate_custom_template("%(x>%Y\\b)s"), Err(TemplateError::Outside));
    }

    #[test]
    fn home_and_environment_variables_are_refused() {
        for t in ["~/%(title)s", "~Public/%(title)s", "$APPDATA/%(title)s", "${TEMP}/%(title)s", "$$HOME/%(title)s",
                  "%(title|$HOME)s", "%(upload_date>$Y)s", "%(nosuch&|)s%%PATH%%/%(title)s", "%(upload_date>%Y%PATH%)s"] {
            assert_eq!(validate_custom_template(t), Err(TemplateError::Outside), "{t}");
        }
        assert_eq!(validate_custom_template("%(x|50%)s"), Err(TemplateError::BadChar));
        assert_eq!(validate_custom_template("%(x&{} %|)s"), Err(TemplateError::BadChar));
        assert!(validate_custom_template("a ~ b %(title)s").is_ok());
    }

    #[test]
    fn defaults_cannot_add_up_to_the_parent_folder() {
        for t in ["%(a|.)s%(b|.)s/%(title)s", "%(id&.|)s%(id&.|)s/%(a|.)s%(b|.)s/%(title)s", ".%(a|.)s/%(title)s",
                  "%(a&{:.0}.|)s%(b|.)s/%(title)s", "%(upload_date>.)s%(a|.)s/%(title)s", "%(a|. .)s/%(title)s"] {
            assert_eq!(validate_custom_template(t), Err(TemplateError::Outside), "{t}");
        }
        assert!(validate_custom_template("%(album&{:.20}|.)S/%(title)s").is_ok());
        assert!(validate_custom_template("%(a)s.%(b)s/%(title)s").is_ok());
        assert!(validate_custom_template("%(a|x.)s%(b|.)s/%(title)s").is_ok());
    }

    #[test]
    fn a_replacement_fill_cannot_make_the_parent_folder() {
        for t in ["%(title&{:.>2.0})s/%(title)s", ".%(t&{:.<1.0})s/x", "%(t&{:x^3})s/x", "%(t&a{:=>2}|)s/x"] {
            assert_eq!(validate_custom_template(t), Err(TemplateError::Outside), "{t}");
        }
        // In the file name itself a fill is harmless, and a plain precision stays allowed in folders.
        assert!(validate_custom_template("%(title&{:.>2.0})s").is_ok());
        assert!(validate_custom_template("%(album&{:.20}|x)s/%(title)s").is_ok());
    }

    #[test]
    fn a_folder_field_is_written_as_text_not_as_a_list() {
        for t in ["%(tags)l/%(title)s", "%(genres)#l/%(title)s", "%(tags)j/%(title)s", "%(title)q/x", "%(filesize)B/x"] {
            assert_eq!(validate_custom_template(t), Err(TemplateError::FolderExpr), "{t}");
        }
        assert!(validate_custom_template("%(tags)l - %(title)s").is_ok());
        assert!(validate_custom_template("%(playlist_index)03d/%(title)S/%(n)i/x").is_ok());
        assert!(validate_custom_template("%(m)f/%(o)U/%(p)D/x").is_ok());
    }

    #[test]
    fn the_file_name_cannot_end_with_a_dot() {
        assert_eq!(validate_custom_template("%(title)s."), Err(TemplateError::FolderName));
        assert_eq!(validate_custom_template("abc."), Err(TemplateError::FolderName));
        assert!(validate_custom_template("%(title)s.x").is_ok());
    }

    #[test]
    fn superscript_device_names_are_reserved() {
        assert_eq!(validate_custom_template("COM\u{b9}/%(title)s"), Err(TemplateError::ReservedName));
        // A field that is missing writes its default (or NA): the texts around it meet.
        for t in ["NU%(album&-{}|)sL", "CO%(album|)sN.%(title)s", "%(album|)sCON", "CO%(album&{}|)sM%(track_number)02d"] {
            assert_eq!(validate_custom_template(t), Err(TemplateError::ReservedName), "{t}");
        }
        assert!(validate_custom_template("NU%(album)sL").is_ok());
        assert_eq!(validate_custom_template("lpt\u{b3}.%(title)s"), Err(TemplateError::ReservedName));
    }

    #[test]
    fn a_default_or_replacement_text_cannot_be_a_device_name() {
        for t in ["%(x|CON)s", "%(x|nul)s/%(title)s", "%(x&aux|y)s", "%(x|CO)sN", "%(upload_date>CON)s", "%(x|com1)s.%(id)s",
                  "%(x|prn)s/%(title)s", "%(x&LPT1 {}|y)s"] {
            assert_eq!(validate_custom_template(t), Err(TemplateError::ReservedName), "{t}");
        }
        for t in ["%(x|Console)s", "%(x&CON{}|y)s", "%(x|CON)s%(title)s", "%(title)s - %(x|CON)s", "%(upload_date>%Y)s"] {
            assert!(validate_custom_template(t).is_ok(), "{t}");
        }
    }

    #[test]
    fn a_device_name_followed_by_a_field_is_only_its_start() {
        for t in ["Con%(title)s", "nul%(id)s/%(title)s", "%(title)s/Aux%(id)s"] {
            assert!(validate_custom_template(t).is_ok(), "{t}");
        }
        for t in ["Con/%(title)s", "%(title)s/con", "con .%(title)s", "COM1.%(id)s"] {
            assert_eq!(validate_custom_template(t), Err(TemplateError::ReservedName), "{t}");
        }
    }

    #[test]
    fn com_or_lpt_right_before_a_field_is_refused() {
        // The field can start with a digit: "COM" + 3 = COM3.
        for t in ["COM%(track_number)s", "lpt%(id)s/%(title)s", "%(x|Com)s%(track_number)s", "%(x&LPT{}|y)s"] {
            assert_eq!(validate_custom_template(t), Err(TemplateError::ReservedName), "{t}");
        }
        for t in ["Comedy%(id)s", "COM - %(track_number)s", "%(x|COMA)s%(id)s", "%(title)s COM%(id)s"] {
            assert!(validate_custom_template(t).is_ok(), "{t}");
        }
    }

    #[test]
    fn literal_colon_is_refused() {
        assert_eq!(validate_custom_template("thumbnail:%(title)s"), Err(TemplateError::BadChar));
    }

    #[test]
    fn trailing_extension_is_stripped() {
        assert_eq!(validate_custom_template(" %(title)s.%(ext)s ").unwrap(), "%(title)s");
        assert_eq!(normalize_custom_template("%(title)s.%(ext)s.%(ext)s"), "%(title)s");
        assert_eq!(validate_custom_template("%(title)s.%(ext)s.%(ext)s.%(ext)s").unwrap(), "%(title)s");
    }

    #[test]
    fn paths_cannot_leave_the_folder() {
        for t in ["/%(title)s", "C:%(title)s", "a\\b", "../%(title)s", "%(title)s/.."] {
            assert_eq!(validate_custom_template(t), Err(TemplateError::Outside), "{t}");
        }
    }

    #[test]
    fn folder_rules() {
        assert_eq!(validate_custom_template("a//%(title)s"), Err(TemplateError::FolderName));
        assert_eq!(validate_custom_template("a/"), Err(TemplateError::FolderName));
        assert_eq!(validate_custom_template("a. /%(title)s"), Err(TemplateError::FolderName));
        assert_eq!(validate_custom_template("CON/%(title)s"), Err(TemplateError::ReservedName));
        assert_eq!(validate_custom_template("nul.%(title)s"), Err(TemplateError::ReservedName));
        assert_eq!(validate_custom_template("com1 %(title)s"), Err(TemplateError::ReservedName));
        assert!(validate_custom_template("Console/%(title)s").is_ok());
        assert_eq!(validate_custom_template("%(playlist_index+1)s/%(title)s"), Err(TemplateError::FolderExpr));
        assert_eq!(validate_custom_template("%(tags.0)s/%(title)s"), Err(TemplateError::FolderExpr));
        assert_eq!(validate_custom_template("%()s/%(title)s"), Err(TemplateError::Syntax));
        assert!(validate_custom_template("%(album&{:.20}|.)S/%(title)s").is_ok());
        assert_eq!(validate_custom_template("a/b/c/d/e/f/%(title)s"), Err(TemplateError::TooManyFolders));
        assert!(validate_custom_template("a/b/c/d/e/%(title)s").is_ok());
    }

    #[test]
    fn syntax_and_limits() {
        assert_eq!(validate_custom_template("   "), Err(TemplateError::Empty));
        assert_eq!(validate_custom_template(".%(ext)s"), Err(TemplateError::Empty));
        assert_eq!(validate_custom_template(&"a".repeat(1001)), Err(TemplateError::TooLong));
        assert!(validate_custom_template(&"a".repeat(1000)).is_ok());
        assert_eq!(validate_custom_template("%(title"), Err(TemplateError::Syntax));
        assert_eq!(validate_custom_template("%(title)x"), Err(TemplateError::Syntax));
        assert_eq!(validate_custom_template("%(title)"), Err(TemplateError::Syntax));
        assert_eq!(validate_custom_template("50% off"), Err(TemplateError::Syntax));
        assert_eq!(validate_custom_template("%(a,)s"), Err(TemplateError::Syntax));
        for t in ["%()j", "%()s", "%(&x|y)s", "%(|x)s", "%(>%Y)s"] {
            assert_eq!(validate_custom_template(t), Err(TemplateError::Syntax), "{t}");
        }
        assert_eq!(validate_custom_template("%(x&{)s"), Err(TemplateError::Syntax));
        assert_eq!(validate_custom_template("a\u{7}b"), Err(TemplateError::Control));
        for t in ["a\u{85}b", "a\u{9f}b", "%(title)s\u{202e}4pm", "\u{200f}%(title)s", "%(x|\u{2066})s", "a\u{61c}b"] {
            assert_eq!(validate_custom_template(t), Err(TemplateError::Control), "{t:?}");
        }
        // Zero-width marks, the BOM and line separators: unseen, yet in the name.
        for t in ["a\u{200b}b", "\u{feff}%(title)s", "a\u{2028}b", "a\u{2029}b", "a\u{200d}b", "%(title)s\u{2060}", "a\u{ad}b"] {
            assert_eq!(validate_custom_template(t), Err(TemplateError::Control), "{t:?}");
        }
        assert_eq!(check_default_text("a\u{200b}b"), Err(TemplateError::Control));
        assert_eq!(check_sep_text(" \u{feff}- "), Err(TemplateError::Control));
        assert_eq!(check_custom_date("%Y\u{200b}"), Err(TemplateError::Control));
        // A joiner inside an emoji stays.
        assert!(validate_custom_template("👨\u{200d}👩 %(title)s").is_ok());
        assert!(validate_custom_template("Şarkı – %(title)s").is_ok());
        assert_eq!(validate_custom_template("a?b"), Err(TemplateError::BadChar));
    }

    #[test]
    fn accepted_templates_pass_the_download_check() {
        let mut all = fixture_templates();
        all.extend(FULL_CONTROL.iter().map(|s| s.to_string()));
        for t in all {
            let ok = validate_custom_template(&t).unwrap();
            assert!(validate_relative_template(&format!("{ok}.%(ext)s")).is_ok(), "{ok}");
        }
    }

    #[test]
    fn preview_fills_samples() {
        assert_eq!(
            preview_custom_template("%(uploader|Unknown)s/%(upload_date>%Y.%m.%d)s - %(title).5s").unwrap(),
            "Rick Astley/2009.10.25 - Never"
        );
        assert_eq!(preview_custom_template("%(nosuch|Unknown)s").unwrap(), "Unknown");
        assert_eq!(preview_custom_template("%(nosuch)s").unwrap(), "NA");
        assert_eq!(preview_custom_template("%(playlist_index)03d").unwrap(), "003");
        assert_eq!(preview_custom_template("%(tags.0)s").unwrap(), "…");
        assert_eq!(preview_custom_template("../x"), Err(TemplateError::Outside));
    }

    #[test]
    fn preview_reads_alternatives_replacements_and_dates() {
        assert_eq!(preview_custom_template("%(nosuch>%Y,release_date>%Y|Unknown)s").unwrap(), "2009");
        assert_eq!(preview_custom_template("%(playlist_index&{} - |)s%(title)s").unwrap(), "3 - Never Gonna Give You Up");
        assert_eq!(preview_custom_template("%(nosuch&{} - |)s%(id)s").unwrap(), "dQw4w9WgXcQ");
        assert_eq!(preview_custom_template("%(album&{:.5}|.)S").unwrap(), "Whene");
        assert_eq!(preview_custom_template("%(upload_date>%B %d\\, %Y)s").unwrap(), "October 25, 2009");
        assert_eq!(preview_custom_template("%(upload_date>%b %j %y)s").unwrap(), "Oct 298 09");
        assert_eq!(preview_custom_template("100%% %(uploader_url)s").unwrap(), "100% https:⧸⧸www.youtube.com⧸@RickAstleyYT");
        assert_eq!(preview_custom_template("%(title).80s.%(ext)s").unwrap(), "Never Gonna Give You Up");
    }

    #[test]
    fn every_error_has_a_message() {
        for e in [TemplateError::Empty, TemplateError::TooLong, TemplateError::Control, TemplateError::Outside,
                  TemplateError::Syntax, TemplateError::BadChar, TemplateError::ReservedName,
                  TemplateError::FolderName, TemplateError::TooManyFolders, TemplateError::FolderExpr] {
            assert!(!e.message().is_empty());
        }
    }
}
