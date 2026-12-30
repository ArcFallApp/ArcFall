// The profile's file name: an ordered list of sections (fields and separators) the file-name box
// edits. Only the fixed field table (download/file_name_fields.rs), nine preset separators and
// nine preset date formats can appear; Rust builds the yt-dlp template from it
// (download/output_template.rs).

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::download::custom_template::{check_custom_date, check_default_text, check_sep_text, is_com_or_lpt, is_device_prefix, validate_custom_template, TemplateError};
use crate::download::file_name_fields::{field, FieldDef, FieldKind};
use crate::download::output_template::build_from;
use crate::services::store_service::StoreService;

pub const MAX_FOLDER_LEVELS: usize = 5;
pub const MAX_SECTIONS: usize = 40;
pub const MAX_LENGTH_RANGE: std::ops::RangeInclusive<u16> = 1..=500;
pub const PADDING_RANGE: std::ops::RangeInclusive<u8> = 1..=10;

/// The old file-name keys, read only to build `fileName` for a profile saved before it.
pub const LEGACY_KEYS: [&str; 4] = ["templateParts", "templateSeparator", "folderSplit", "partOptions"];

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SepKey {
    Dash,
    Underscore,
    Dot,
    Slash,
    Space,
    BracketOpen,
    BracketClose,
    ParenOpen,
    ParenClose,
}

impl SepKey {
    #[cfg(test)]
    pub const ALL: [SepKey; 9] = [
        SepKey::Dash,
        SepKey::Underscore,
        SepKey::Dot,
        SepKey::Slash,
        SepKey::Space,
        SepKey::BracketOpen,
        SepKey::BracketClose,
        SepKey::ParenOpen,
        SepKey::ParenClose,
    ];

    /// The preset texts.
    pub fn text(self) -> &'static str {
        match self {
            SepKey::Dash => " - ",
            SepKey::Underscore => "_",
            SepKey::Dot => ".",
            SepKey::Slash => "/",
            SepKey::Space => " ",
            SepKey::BracketOpen => " [",
            SepKey::BracketClose => "] ",
            SepKey::ParenOpen => " (",
            SepKey::ParenClose => ") ",
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum DateFormatKey {
    YmdDash,
    Ymd,
    DmySlash,
    MdyDash,
    MonthDY,
    Y,
    YSlashM,
    DmyDot,
    YDashM,
}

impl DateFormatKey {
    #[cfg(test)]
    pub const ALL: [DateFormatKey; 9] = [
        DateFormatKey::YmdDash,
        DateFormatKey::Ymd,
        DateFormatKey::DmySlash,
        DateFormatKey::MdyDash,
        DateFormatKey::MonthDY,
        DateFormatKey::Y,
        DateFormatKey::YSlashM,
        DateFormatKey::DmyDot,
        DateFormatKey::YDashM,
    ];

    /// The strftime text as it goes into the template. The comma is escaped: a bare one would
    /// start an alternative field (`%(upload_date>%B %d, %Y)s` writes only "October 25").
    pub fn strftime(self) -> &'static str {
        match self {
            DateFormatKey::YmdDash => "%Y-%m-%d",
            DateFormatKey::Ymd => "%Y%m%d",
            DateFormatKey::DmySlash => "%d/%m/%Y",
            DateFormatKey::MdyDash => "%m-%d-%Y",
            DateFormatKey::MonthDY => "%B %d\\, %Y",
            DateFormatKey::Y => "%Y",
            DateFormatKey::YSlashM => "%Y/%m",
            DateFormatKey::DmyDot => "%d.%m.%Y",
            DateFormatKey::YDashM => "%Y-%m",
        }
    }
}

/// A field's bubble settings; only those its type has survive `normalize_sections`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Mods {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_length: Option<u16>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub sanitize: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub ascii_only: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub padding: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date_format: Option<DateFormatKey>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub folder: bool,
    /// Written in the field's place, with its separators, when it has no value (and no
    /// `alt_field` value): the field is then always written.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_text: Option<String>,
    /// A field of the same type used when this one has no value.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alt_field: Option<String>,
    /// A date field's own strftime text, in place of `date_format`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_date: Option<String>,
}

impl Mods {
    fn is_default(&self) -> bool {
        *self == Mods::default()
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Section {
    Field {
        field: String,
        #[serde(default, skip_serializing_if = "Mods::is_default")]
        mods: Mods,
    },
    Sep {
        sep: SepKey,
    },
    /// The user's own text ("Sezon "): it goes with the field right after it (left out with it),
    /// else it is always written.
    Text {
        text: String,
    },
}

impl Section {
    fn field(key: &str, mods: Mods) -> Section {
        Section::Field { field: key.to_string(), mods }
    }
    fn sep(sep: SepKey) -> Section {
        Section::Sep { sep }
    }
}

pub fn default_file_name() -> Vec<Section> {
    vec![Section::field("title", Mods::default())]
}

/// Written plainly, so it is never empty in a name (yt-dlp writes `NA` when it is missing). A
/// list is too: yt-dlp cannot join a list inside a `&` replacement.
pub fn is_plain(key: &str) -> bool {
    field(key).is_some_and(|f| f.required || f.kind == FieldKind::List)
}

/// Never left out of a name: written plainly, with a default text, or falling back to a field
/// written plainly (`%(track,title)s` always has the title; yt-dlp writes `NA` if all are missing).
/// Written as a plain field: one itself, or one with no default text falling back to a plain
/// field (`%(track,title)s`). A replacement (`&{}|`) would leave it empty, not `NA`, when all are
/// missing, so the name could be only the extension.
pub fn written_plainly(key: &str, mods: &Mods) -> bool {
    is_plain(key) || (mods.default_text.is_none() && mods.alt_field.as_deref().is_some_and(is_plain))
}

pub fn always_written(key: &str, mods: &Mods) -> bool {
    is_plain(key) || mods.default_text.is_some() || mods.alt_field.as_deref().is_some_and(is_plain)
}

/// The mods a field of this type can carry, the rest dropped. A default text or date format that
/// fails its check goes quietly; a fallback field must be another field of the same type (and,
/// for numbers, the same int/float, or the padding format would fail on it).
fn settle_mods(def: &FieldDef, m: &Mods) -> Mods {
    let max_length = m.max_length.filter(|n| MAX_LENGTH_RANGE.contains(n));
    let default_text = m.default_text.as_deref().and_then(|t| check_default_text(t).ok().flatten());
    let alt_field = m
        .alt_field
        .as_deref()
        .and_then(field)
        .filter(|a| a.kind == def.kind && a.key != def.key && a.float == def.float)
        .map(|a| a.key.clone());
    let base = Mods { folder: m.folder, default_text, alt_field, ..Mods::default() };
    match def.kind {
        FieldKind::Date => Mods {
            date_format: m.date_format,
            custom_date: m.custom_date.as_deref().and_then(|t| check_custom_date(t).ok().flatten()),
            ..base
        },
        FieldKind::Numeric => Mods { padding: m.padding.filter(|n| PADDING_RANGE.contains(n)), ..base },
        FieldKind::String => Mods { max_length, sanitize: m.sanitize, ascii_only: m.sanitize && m.ascii_only, ..base },
        // Never a folder: yt-dlp's --replace-in-metadata leaves lists alone, so the ".." guard
        // could not reach a list value.
        FieldKind::List => Mods { max_length, folder: false, ..base },
        FieldKind::Boolean | FieldKind::Quality => base,
    }
}

fn is_folder(s: &Section) -> bool {
    matches!(s, Section::Field { mods, .. } if mods.folder)
}

fn is_name_field(s: &Section) -> bool {
    matches!(s, Section::Field { .. }) && !is_folder(s)
}

/// Repairs a list quietly (store, import and patches all go through here): unknown fields and
/// out-of-type or out-of-range mods go, a slash that could leave an empty folder name (nothing
/// always-written before it since the last one) goes, folder levels stop at
/// five, the list at forty; with no field left the name is the title. Separators the user placed
/// are otherwise kept as they are.
pub fn normalize_sections(raw: &[Section]) -> Vec<Section> {
    let mut list = settle_sections(raw);
    // A text that makes the whole name unsafe (a device name, "..") goes, with every other text.
    if template_error(&list).is_some() {
        list.retain(|s| !matches!(s, Section::Text { .. }));
        for s in &mut list {
            if let Section::Field { mods, .. } = s {
                mods.default_text = None;
                mods.custom_date = None;
            }
        }
        list = settle_sections(&list);
    }
    list
}

/// A list from the renderer, checked strictly: a default text or date format it cannot use is
/// refused with the reason (the rest is repaired as `normalize_sections` does).
pub fn check_sections(raw: &[Section]) -> Result<Vec<Section>, TemplateError> {
    for s in raw {
        if let Section::Text { text } = s {
            check_sep_text(text)?;
        }
        if let Section::Field { mods, .. } = s {
            if let Some(t) = &mods.default_text {
                check_default_text(t)?;
            }
            if let Some(t) = &mods.custom_date {
                check_custom_date(t)?;
            }
        }
    }
    let list = settle_sections(raw);
    match template_error(&list) {
        Some(e) => Err(e),
        None => Ok(list),
    }
}

/// Whether the texts the list carries make a template the hand-written check refuses (with and
/// without the quality part, which an audio download leaves out).
fn template_error(list: &[Section]) -> Option<TemplateError> {
    let has_texts = list.iter().any(|s| match s {
        Section::Field { mods, .. } => mods.default_text.is_some() || mods.custom_date.is_some(),
        Section::Text { .. } => true,
        Section::Sep { .. } => false,
    });
    if !has_texts {
        return None;
    }
    // A default "COM" right before a field, wherever it stands (the fields before it may all be
    // left out): the next value can start with a digit (COM3).
    let device_by_next = list.windows(2).any(|w| {
        matches!(&w[0], Section::Field { mods, .. } if mods.default_text.as_deref().is_some_and(is_com_or_lpt))
            && !is_folder(&w[0])
            && is_name_field(&w[1])
    });
    // Checked on the list the template is built from: a waiting slash is left out there.
    let used = without_dangling_slashes(list);
    if device_by_next || [false, true].into_iter().any(|audio| text_makes_device(&used, audio)) {
        return Some(TemplateError::ReservedName);
    }
    [false, true].into_iter().find_map(|audio| validate_custom_template(&build_from(&used, audio)).err())
}

/// Whether the texts right before a field, together, can make a device name with its value, in a
/// name or a folder name ("CO" + "N", "C" "O" + "N"). In an audio download Quality is left out
/// with its text, so the texts before that meet the next field. Only a name's start counts: after
/// a text or an always-written field ("Title - C" + album) the name is no device, until a slash.
fn text_makes_device(list: &[Section], audio: bool) -> bool {
    let mut run = String::new();
    let mut last_text = 0;
    let mut at_start = true;
    for s in list {
        match s {
            Section::Text { text } => {
                run.push_str(text);
                last_text = text.len();
            }
            Section::Field { field: key, .. } if audio && field(key).is_some_and(|d| d.kind == FieldKind::Quality) => {
                run.truncate(run.len() - last_text);
                last_text = 0;
            }
            Section::Field { field: key, mods } => {
                if (at_start || mods.folder) && is_device_prefix(&run) {
                    return true;
                }
                // Texts before a field are always written; so is a plain field (not a list, whose
                // value can be empty, nor Quality, which an audio download leaves out).
                let written = always_written(key, mods) && field(key).is_some_and(|d| d.kind != FieldKind::List && d.kind != FieldKind::Quality);
                if !mods.folder && (!run.is_empty() || written) {
                    at_start = false;
                }
                run.clear();
                last_text = 0;
            }
            Section::Sep { sep } => {
                if *sep == SepKey::Slash {
                    at_start = true;
                } else if !run.is_empty() {
                    at_start = false;
                }
                run.clear();
                last_text = 0;
            }
        }
    }
    false
}

fn settle_sections(raw: &[Section]) -> Vec<Section> {
    let mut list: Vec<Section> = raw
        .iter()
        .filter_map(|s| match s {
            Section::Field { field: key, mods } => field(key).map(|def| Section::field(&def.key, settle_mods(def, mods))),
            Section::Text { text } => check_sep_text(text).ok().flatten().map(|text| Section::Text { text }),
            sep => Some(sep.clone()),
        })
        .take(MAX_SECTIONS)
        .collect();

    // Slashes: one is kept only with an always-written name part before it (since the last kept
    // one). One with no name part after it stays (the menu adds at the end) and is skipped by
    // `without_dangling_slashes` until a name part follows.
    let mut kept = Vec::with_capacity(list.len());
    let mut plain_before = false;
    for s in &list {
        if *s == Section::sep(SepKey::Slash) {
            if plain_before {
                kept.push(s.clone());
                plain_before = false;
            }
            continue;
        }
        if let Section::Field { field: key, mods } = s {
            // A list does not count: `--replace-in-metadata` cannot guard a list value (".."). Nor
            // does Quality: an audio download never writes it, default text or not.
            if !is_folder(s) && always_written(key, mods) && field(key).is_some_and(|f| f.kind != FieldKind::List && f.kind != FieldKind::Quality) {
                plain_before = true;
            }
        }
        kept.push(s.clone());
    }
    list = kept;

    let mut levels = 0;
    list.retain_mut(|s| {
        let slash = *s == Section::sep(SepKey::Slash);
        if let Section::Field { mods, .. } = s {
            if mods.folder {
                if levels < MAX_FOLDER_LEVELS {
                    levels += 1;
                } else {
                    mods.folder = false;
                }
            }
        }
        if slash {
            if levels >= MAX_FOLDER_LEVELS {
                return false;
            }
            levels += 1;
        }
        true
    });
    // Two dots in a row would write ".." (yt-dlp's traversal check refuses the template).
    list.dedup_by(|b, a| *a == Section::sep(SepKey::Dot) && *b == Section::sep(SepKey::Dot));

    if !list.iter().any(|s| matches!(s, Section::Field { .. })) {
        return default_file_name();
    }
    list
}

/// A `fileName` patch from the renderer: each item that parses is kept, then checked strictly.
pub fn parse_sections_strict(value: &Value) -> Result<Vec<Section>, TemplateError> {
    let items = value.as_array().ok_or(TemplateError::Syntax)?;
    let list: Vec<Section> = items.iter().filter_map(|v| serde_json::from_value(v.clone()).ok()).collect();
    check_sections(&list)
}

/// The list a template is built from: a slash with no name part after it is left out, so the
/// name never ends in an empty folder.
pub fn without_dangling_slashes(list: &[Section]) -> Vec<Section> {
    list.iter()
        .enumerate()
        .filter(|(i, s)| **s != Section::sep(SepKey::Slash) || list[i + 1..].iter().any(is_name_field))
        .map(|(_, s)| s.clone())
        .collect()
}

/// A `fileName` value: each item that parses is kept, then repaired quietly (imported files and
/// tests; a patch goes through `parse_sections_strict`).
pub fn parse_sections(value: &Value) -> Result<Vec<Section>, String> {
    let items = value.as_array().ok_or("fileName must be a list.")?;
    let list: Vec<Section> = items.iter().filter_map(|v| serde_json::from_value(v.clone()).ok()).collect();
    Ok(normalize_sections(&list))
}

/// The section list that writes exactly what the old settings (parts, one separator, part
/// options, folder split) wrote.
pub fn legacy_file_name(saved: &Map<String, Value>) -> Vec<Section> {
    let parts = match saved.get("templateParts") {
        Some(Value::Array(items)) => StoreService::normalize_template_parts(items),
        _ => vec!["title".to_string()],
    };
    let sep = match saved.get("templateSeparator").and_then(Value::as_str) {
        Some("space") => SepKey::Space,
        Some("underscore") => SepKey::Underscore,
        _ => SepKey::Dash,
    };
    let opts = saved.get("partOptions").and_then(Value::as_object);
    let opt_u64 = |k: &str| opts.and_then(|o| o.get(k)).and_then(Value::as_u64);
    let title_max = opt_u64("titleMax").filter(|n| [60, 80, 120].contains(n)).map(|n| n as u16);
    let index_width = opt_u64("indexWidth").filter(|n| [2, 3, 4].contains(n)).map(|n| n as u8);
    let date_format = match opts.and_then(|o| o.get("dateFormat")).and_then(Value::as_str) {
        Some("dmy-dot") => DateFormatKey::DmyDot,
        Some("ymd") => DateFormatKey::Ymd,
        Some("ym") => DateFormatKey::YDashM,
        Some("y") => DateFormatKey::Y,
        _ => DateFormatKey::YmdDash,
    };
    let folder = Mods { folder: true, ..Mods::default() };

    let mut out = Vec::new();
    match saved.get("folderSplit").and_then(Value::as_str) {
        Some("channel") => out.push(Section::field("uploader", folder)),
        Some("year") => out.push(Section::field("upload_date", Mods { date_format: Some(DateFormatKey::Y), ..folder })),
        Some("playlist") => out.push(Section::field("playlist_title", folder)),
        _ => {}
    }
    let mut name: Vec<Section> = Vec::new();
    let mut required = false;
    for part in &parts {
        let (key, mods) = match part.as_str() {
            "title" => ("title", Mods { max_length: title_max, ..Mods::default() }),
            "uploader" => ("uploader", Mods::default()),
            "date" => ("upload_date", Mods { date_format: Some(date_format), ..Mods::default() }),
            "index" => ("playlist_index", Mods { padding: index_width, ..Mods::default() }),
            "quality" => ("quality", Mods::default()),
            "id" => ("id", Mods::default()),
            _ => continue,
        };
        required |= matches!(key, "title" | "uploader" | "upload_date" | "id");
        if !name.is_empty() {
            name.push(Section::sep(sep));
        }
        name.push(Section::field(key, mods));
    }
    if !required {
        if !name.is_empty() {
            name.push(Section::sep(sep));
        }
        name.push(Section::field("title", Mods::default()));
    }
    out.extend(name);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn f(key: &str) -> Section {
        Section::Field { field: key.to_string(), mods: Mods::default() }
    }
    fn fm(key: &str, mods: Mods) -> Section {
        Section::Field { field: key.to_string(), mods }
    }
    fn s(sep: SepKey) -> Section {
        Section::Sep { sep }
    }
    fn folder() -> Mods {
        Mods { folder: true, ..Mods::default() }
    }

    const FIXTURES: &str = include_str!("../../../src/features/fileName/naming-fixtures.json");

    #[test]
    fn sections_read_and_write_the_renderer_shape() {
        let v = json!([{"kind": "field", "field": "title", "mods": {"maxLength": 80}}, {"kind": "sep", "sep": "bracketOpen"}]);
        let list: Vec<Section> = serde_json::from_value(v.clone()).unwrap();
        assert_eq!(list, vec![fm("title", Mods { max_length: Some(80), ..Mods::default() }), s(SepKey::BracketOpen)]);
        assert_eq!(serde_json::to_value(&list).unwrap(), v);
        assert_eq!(serde_json::to_value(f("id")).unwrap(), json!({"kind": "field", "field": "id"}));
        assert_eq!(serde_json::to_value(DateFormatKey::MonthDY).unwrap(), json!("month-d-y"));
    }

    #[test]
    fn separators_and_date_formats_have_their_fixed_text() {
        let texts: Vec<&str> = SepKey::ALL.iter().map(|k| k.text()).collect();
        assert_eq!(texts, [" - ", "_", ".", "/", " ", " [", "] ", " (", ") "]);
        let formats: Vec<&str> = DateFormatKey::ALL.iter().map(|k| k.strftime()).collect();
        assert_eq!(formats, ["%Y-%m-%d", "%Y%m%d", "%d/%m/%Y", "%m-%d-%Y", "%B %d\\, %Y", "%Y", "%Y/%m", "%d.%m.%Y", "%Y-%m"]);
    }

    #[test]
    fn file_name_defaults_to_title() {
        assert_eq!(default_file_name(), vec![f("title")]);
        assert_eq!(normalize_sections(&[]), vec![f("title")]);
    }

    #[test]
    fn unknown_fields_and_wrong_mods_are_dropped() {
        let raw = vec![
            f("junk"),
            fm("title", Mods { padding: Some(3), max_length: Some(501), ascii_only: true, ..Mods::default() }),
            fm("view_count", Mods { padding: Some(11), date_format: Some(DateFormatKey::Y), ..Mods::default() }),
            fm("upload_date", Mods { max_length: Some(5), date_format: Some(DateFormatKey::Y), ..Mods::default() }),
            fm("tags", Mods { sanitize: true, max_length: Some(20), ..Mods::default() }),
            fm("is_live", Mods { sanitize: true, folder: true, ..Mods::default() }),
        ];
        assert_eq!(
            normalize_sections(&raw),
            vec![
                f("title"),
                f("view_count"),
                fm("upload_date", Mods { date_format: Some(DateFormatKey::Y), ..Mods::default() }),
                fm("tags", Mods { max_length: Some(20), ..Mods::default() }),
                fm("is_live", folder()),
            ]
        );
        let ok = fm("title", Mods { max_length: Some(500), sanitize: true, ascii_only: true, ..Mods::default() });
        assert_eq!(normalize_sections(std::slice::from_ref(&ok)), vec![ok]);
        let pad = fm("view_count", Mods { padding: Some(10), ..Mods::default() });
        assert_eq!(normalize_sections(&[pad.clone(), f("title")]), vec![pad, f("title")]);
    }

    #[test]
    fn a_list_is_never_a_folder() {
        // yt-dlp's --replace-in-metadata leaves lists alone, so a list of ".." could name the parent folder.
        assert_eq!(normalize_sections(&[fm("genres", folder()), f("title")]), vec![f("genres"), f("title")]);
    }

    #[test]
    fn more_than_five_folder_levels_keep_five() {
        let mut raw: Vec<Section> = ["uploader", "channel", "album", "artist", "genre", "series"].iter().map(|k| fm(k, folder())).collect();
        raw.push(f("title"));
        let out = normalize_sections(&raw);
        assert_eq!(out.iter().filter(|x| matches!(x, Section::Field { mods, .. } if mods.folder)).count(), 5);
        assert_eq!(out[5], f("series"));
        // A slash counts as a level too.
        let raw = vec![fm("uploader", folder()), fm("album", folder()), fm("artist", folder()), fm("genre", folder()), f("title"), s(SepKey::Slash), f("id"), s(SepKey::Slash), f("display_id")];
        let out = normalize_sections(&raw);
        assert_eq!(out.iter().filter(|x| **x == s(SepKey::Slash)).count(), 1);
    }

    #[test]
    fn slash_after_only_optional_fields_is_dropped() {
        assert_eq!(normalize_sections(&[f("playlist_index"), s(SepKey::Slash), f("title")]), vec![f("playlist_index"), f("title")]);
        // A folder field does not count: it leaves the name.
        assert_eq!(normalize_sections(&[fm("uploader", folder()), s(SepKey::Slash), f("title")]), vec![fm("uploader", folder()), f("title")]);
        let kept = vec![f("uploader"), s(SepKey::Slash), f("title")];
        assert_eq!(normalize_sections(&kept), kept);
        // A list cannot hold a slash: yt-dlp's ".." guard skips lists.
        assert_eq!(normalize_sections(&[f("tags"), s(SepKey::Slash), f("title")]), vec![f("tags"), f("title")]);
    }

    #[test]
    fn a_leading_slash_is_dropped_a_trailing_one_waits() {
        assert_eq!(normalize_sections(&[s(SepKey::Slash), f("title")]), vec![f("title")]);
        // The menu adds at the end: a slash there waits for the name part added after it (the
        // template and the example skip it until then).
        let waiting = vec![f("title"), s(SepKey::Slash)];
        assert_eq!(normalize_sections(&waiting), waiting);
        let waiting = vec![f("title"), s(SepKey::Slash), s(SepKey::Dash)];
        assert_eq!(normalize_sections(&waiting), waiting);
        assert_eq!(without_dangling_slashes(&waiting), vec![f("title"), s(SepKey::Dash)]);
        let used = vec![f("title"), s(SepKey::Slash), f("id")];
        assert_eq!(without_dangling_slashes(&used), used);
    }

    #[test]
    fn separator_only_list_becomes_title() {
        assert_eq!(normalize_sections(&[s(SepKey::Dash), s(SepKey::Dot)]), vec![f("title")]);
        // Separators the user placed are kept as they are.
        let kept = vec![s(SepKey::Dash), f("title"), s(SepKey::Dash), s(SepKey::Dash)];
        assert_eq!(normalize_sections(&kept), kept);
    }

    #[test]
    fn a_long_list_is_cut() {
        let raw: Vec<Section> = (0..60).map(|_| f("id")).collect();
        assert_eq!(normalize_sections(&raw).len(), MAX_SECTIONS);
    }

    #[test]
    fn parsing_a_patch_keeps_the_good_items() {
        let v = json!([{"kind": "field", "field": "title"}, {"kind": "nope"}, 5, {"kind": "sep", "sep": "tab"}, {"kind": "sep", "sep": "dot"}]);
        assert_eq!(parse_sections(&v).unwrap(), vec![f("title"), s(SepKey::Dot)]);
        assert!(parse_sections(&json!("title")).is_err());
    }

    #[test]
    fn legacy_fields_migrate_to_sections() {
        let items: Vec<serde_json::Value> = serde_json::from_str(FIXTURES).unwrap();
        let mut n = 0;
        for item in &items {
            if let Some(legacy) = item.get("legacy") {
                let want: Vec<Section> = serde_json::from_value(item["fileName"].clone()).unwrap();
                assert_eq!(legacy_file_name(legacy.as_object().unwrap()), want, "{}", item["name"]);
                n += 1;
            }
        }
        assert!(n >= 19);
        assert_eq!(legacy_file_name(&serde_json::Map::new()), vec![f("title")]);
    }

    fn dflt(text: &str) -> Mods {
        Mods { default_text: Some(text.to_string()), ..Mods::default() }
    }
    fn alt(key: &str) -> Mods {
        Mods { alt_field: Some(key.to_string()), ..Mods::default() }
    }

    #[test]
    fn fallback_options_read_and_write_the_renderer_shape() {
        let v = json!([{"kind": "field", "field": "upload_date", "mods": {"defaultText": "Bilinmiyor", "altField": "release_date", "customDate": "%d %B"}}]);
        let list: Vec<Section> = serde_json::from_value(v.clone()).unwrap();
        assert_eq!(serde_json::to_value(&list).unwrap(), v);
        assert_eq!(normalize_sections(&list), list);
    }

    #[test]
    fn fallback_options_are_repaired_quietly() {
        let raw = vec![
            // Not the same type, itself, unknown: the fallback field goes.
            fm("channel", alt("upload_date")),
            fm("album", alt("album")),
            fm("genre", alt("junk")),
            // Numbers need the same int/float (a padding format would fail on the other).
            fm("view_count", alt("duration")),
            // A date format only on a date; a bad one goes.
            fm("title", Mods { custom_date: Some("%Y".into()), ..Mods::default() }),
            fm("release_date", Mods { custom_date: Some("%Q".into()), ..Mods::default() }),
            // Trimmed; empty or refused texts go.
            fm("playlist_title", dflt("  Tekler  ")),
            fm("album_artist", dflt("   ")),
            fm("composer", dflt("a/b")),
        ];
        assert_eq!(
            normalize_sections(&raw),
            vec![f("channel"), f("album"), f("genre"), f("view_count"), f("title"), f("release_date"), fm("playlist_title", dflt("Tekler")), f("album_artist"), f("composer")]
        );
        let ok = vec![fm("channel", alt("uploader")), fm("view_count", alt("like_count")), fm("release_date", alt("upload_date"))];
        assert_eq!(normalize_sections(&ok), ok);
    }

    #[test]
    fn a_text_that_makes_a_device_name_goes_quietly_and_is_refused_strictly() {
        let raw = vec![fm("playlist_title", dflt("CON")), s(SepKey::Dash), f("title")];
        assert_eq!(normalize_sections(&raw), vec![f("playlist_title"), s(SepKey::Dash), f("title")]);
        assert_eq!(check_sections(&raw), Err(TemplateError::ReservedName));
        // A device name as a default is refused anywhere: the fields before it may all be left out.
        let after_optional = vec![f("album"), s(SepKey::Dash), fm("playlist_title", dflt("CON"))];
        assert_eq!(check_sections(&after_optional), Err(TemplateError::ReservedName));
        let fine = vec![f("title"), s(SepKey::Dash), fm("playlist_title", dflt("CONCERT"))];
        assert_eq!(check_sections(&fine), Ok(fine.clone()));
        // %w is one digit: "COM%w" would be COM0…COM6.
        let date = Mods { folder: true, custom_date: Some("COM%w".into()), ..Mods::default() };
        assert_eq!(check_sections(&[fm("upload_date", date), f("title")]), Err(TemplateError::DateCode));
        // A custom date's text before its first code is written as it is: "CON.2009" is a device name.
        for t in ["CON.%Y", "nul %d", "Aux", "COM1.%m"] {
            let date = Mods { custom_date: Some(t.into()), ..Mods::default() };
            assert_eq!(check_sections(&[f("album"), s(SepKey::Dash), fm("upload_date", date)]), Err(TemplateError::ReservedName), "{t}");
        }
        let date = Mods { custom_date: Some("CON%d".into()), ..Mods::default() };
        assert!(check_sections(&[fm("upload_date", date), f("title")]).is_ok());
    }

    #[test]
    fn com_or_lpt_text_right_before_a_field_is_refused_anywhere() {
        // The fields before may all be left out, and the next one can start with a digit (COM3).
        let raw = vec![f("album"), s(SepKey::Dash), fm("playlist_title", dflt("COM")), f("track_number")];
        assert_eq!(check_sections(&raw), Err(TemplateError::ReservedName));
        assert_eq!(normalize_sections(&raw), vec![f("album"), s(SepKey::Dash), f("playlist_title"), f("track_number")]);
        let apart = vec![f("album"), s(SepKey::Dash), fm("playlist_title", dflt("COM")), s(SepKey::Dash), f("track_number")];
        assert_eq!(check_sections(&apart), Ok(apart.clone()));
        // A custom date's codes are never one digit (%w is refused): "COM%d" is COM05.
        let date = Mods { custom_date: Some("COM%d".into()), ..Mods::default() };
        assert!(check_sections(&[fm("upload_date", date), f("title")]).is_ok());
    }

    #[test]
    fn quality_with_a_default_does_not_carry_a_slash() {
        // Quality is never written in an audio download: "/%(title)s" would leave the folder.
        let raw = vec![fm("quality", dflt("ses")), s(SepKey::Slash), f("title")];
        assert_eq!(normalize_sections(&raw), vec![fm("quality", dflt("ses")), f("title")]);
        assert!(check_sections(&raw).is_ok());
    }

    #[test]
    fn strict_check_gives_the_reason() {
        let one = |m: Mods| check_sections(&[fm("album", m), s(SepKey::Dash), f("title")]);
        assert_eq!(one(dflt("a/b")), Err(TemplateError::BadChar));
        assert_eq!(one(dflt("a)b")), Err(TemplateError::BadChar));
        // Python's % formatting counts brackets: "(" would break every download.
        assert_eq!(one(dflt("a(b")), Err(TemplateError::BadChar));
        assert_eq!(one(dflt("%APPDATA%")), Err(TemplateError::BadChar));
        assert_eq!(one(dflt("a\u{202e}b")), Err(TemplateError::Control));
        assert_eq!(one(dflt("a..b")), Err(TemplateError::Outside));
        assert_eq!(one(dflt("$HOME")), Err(TemplateError::Outside));
        assert_eq!(one(dflt(&"x".repeat(101))), Err(TemplateError::TextTooLong));
        assert_eq!(one(dflt("x.")), Err(TemplateError::FolderName));
        assert!(one(dflt("Bilinmiyor albüm")).is_ok());
        let date = |t: &str| check_sections(&[f("title"), s(SepKey::Dash), fm("upload_date", Mods { custom_date: Some(t.into()), ..Mods::default() })]);
        assert_eq!(date("%Q"), Err(TemplateError::DateCode));
        assert_eq!(date("%Y%"), Err(TemplateError::DateCode));
        assert_eq!(date("%Y\\%m"), Err(TemplateError::BadChar));
        assert_eq!(date("%H:%M"), Err(TemplateError::BadChar));
        assert_eq!(date("%Y)"), Err(TemplateError::BadChar));
        assert_eq!(date("%Y (x"), Err(TemplateError::BadChar));
        assert!(date("%d %B, %Y").is_ok());
        // A folder default that climbs out.
        let folder = Mods { folder: true, ..dflt(". .") };
        assert_eq!(check_sections(&[fm("album", folder), f("title")]), Err(TemplateError::FolderName));
    }

    #[test]
    fn a_field_with_a_default_text_holds_a_slash() {
        let kept = vec![fm("album", dflt("Tekler")), s(SepKey::Slash), f("title")];
        assert_eq!(normalize_sections(&kept), kept);
    }

    fn text(t: &str) -> Section {
        Section::Text { text: t.to_string() }
    }

    #[test]
    fn text_sections_read_and_write_the_renderer_shape() {
        let v = json!([{"kind": "text", "text": "Sezon "}, {"kind": "field", "field": "season_number"}, {"kind": "field", "field": "title"}]);
        let list: Vec<Section> = serde_json::from_value(v.clone()).unwrap();
        assert_eq!(list[0], text("Sezon "));
        assert_eq!(serde_json::to_value(&list).unwrap(), v);
        // Kept with its spaces.
        assert_eq!(normalize_sections(&list), list);
    }

    #[test]
    fn a_text_is_checked_strictly_and_dropped_quietly() {
        let cases = [
            ("a/b", TemplateError::BadChar),
            ("a{b", TemplateError::BadChar),
            ("a}b", TemplateError::BadChar),
            ("a(b", TemplateError::BadChar),
            ("50%", TemplateError::BadChar),
            ("S\n", TemplateError::Control),
            ("S\u{202e}", TemplateError::Control),
            ("x.", TemplateError::FolderName),
            ("CON", TemplateError::ReservedName),
        ];
        let long = "x".repeat(41);
        for (t, e) in cases.iter().copied().chain([(long.as_str(), TemplateError::SepTextTooLong)]) {
            let raw = vec![text(t), f("season_number"), s(SepKey::Dash), f("title")];
            assert_eq!(check_sections(&raw), Err(e), "{t:?}");
            assert_eq!(normalize_sections(&raw), vec![f("season_number"), s(SepKey::Dash), f("title")], "{t:?}");
        }
        let blank = vec![text("  "), f("title")];
        assert_eq!(normalize_sections(&blank), vec![f("title")]);
        let forty = vec![text(&"x".repeat(40)), f("title")];
        assert_eq!(check_sections(&forty), Ok(forty.clone()));
    }

    #[test]
    fn a_text_that_makes_a_device_name_with_its_field_is_refused() {
        let co = vec![text("CO"), f("album"), s(SepKey::Dash), f("title")];
        assert_eq!(check_sections(&co), Err(TemplateError::ReservedName));
        assert_eq!(normalize_sections(&co), vec![f("album"), s(SepKey::Dash), f("title")]);
        let lpt = vec![text("lpt"), f("track_number"), f("title")];
        assert_eq!(check_sections(&lpt), Err(TemplateError::ReservedName));
        // A folder name starts with its text too.
        let folder_co = vec![text("CO"), fm("album", folder()), f("title")];
        assert_eq!(check_sections(&folder_co), Err(TemplateError::ReservedName));
        let fine = vec![text("S"), f("season_number"), f("title")];
        assert_eq!(check_sections(&fine), Ok(fine.clone()));
        assert!(is_device_prefix(" co"));
        assert!(is_device_prefix("COM"));
        assert!(!is_device_prefix("CO "));
        assert!(!is_device_prefix("Sezon "));
    }

    #[test]
    fn a_text_whose_slash_is_left_out_still_cannot_make_a_device_name() {
        // The trailing slash waits (dropped from the template), so "CO" becomes album's folder label.
        let raw = vec![f("title"), text("CO"), s(SepKey::Slash), fm("album", folder())];
        assert_eq!(check_sections(&raw), Err(TemplateError::ReservedName));
        assert!(!normalize_sections(&raw).iter().any(|x| matches!(x, Section::Text { .. })));
    }

    #[test]
    fn texts_side_by_side_are_checked_together() {
        let raw = vec![text("C"), text("O"), f("album"), f("title")];
        assert_eq!(check_sections(&raw), Err(TemplateError::ReservedName));
        // An audio download leaves Quality and its text out: "C" meets the album.
        let audio = vec![text("C"), text("X"), f("quality"), f("album"), f("title")];
        assert_eq!(check_sections(&audio), Err(TemplateError::ReservedName));
        let fine = vec![text("S"), text("E"), f("album"), f("title")];
        assert_eq!(check_sections(&fine), Ok(fine.clone()));
    }

    #[test]
    fn a_text_after_a_written_part_of_the_name_can_be_one_letter() {
        // "Title - Calbum" is never a device name: only a name's (or folder name's) start is.
        for list in [
            vec![f("title"), s(SepKey::Dash), text("C"), f("album")],
            vec![f("title"), text(" P"), f("track_number")],
            vec![text("Ep"), s(SepKey::Dash), text("N"), f("episode_number")],
        ] {
            assert_eq!(check_sections(&list), Ok(list.clone()), "{list:?}");
        }
        // An optional field before it can be missing: the text can still start the name.
        let after_optional = vec![f("album"), text("C"), f("artist")];
        assert_eq!(check_sections(&after_optional), Err(TemplateError::ReservedName));
        // After a slash a new name starts.
        let after_slash = vec![f("title"), s(SepKey::Slash), text("C"), f("album")];
        assert_eq!(check_sections(&after_slash), Err(TemplateError::ReservedName));
        // A folder name always starts with its text.
        let folder_after = vec![f("title"), text("CO"), fm("album", folder()), f("id")];
        assert_eq!(check_sections(&folder_after), Err(TemplateError::ReservedName));
    }

    #[test]
    fn a_spaced_text_in_a_group_at_the_start_is_kept() {
        let raw = vec![text("S"), f("season_number"), text(" E"), f("episode_number"), s(SepKey::Dash), f("title")];
        assert_eq!(check_sections(&raw), Ok(raw.clone()));
    }

    #[test]
    fn texts_meeting_over_an_empty_field_are_checked_together() {
        // No album: "NU" meets "L" (NUL.mp3).
        let raw = vec![text("NU"), s(SepKey::Dash), f("album"), text("L")];
        assert_eq!(check_sections(&raw), Err(TemplateError::ReservedName));
        let dotted = vec![text("CO"), s(SepKey::Dash), f("album"), text("N"), s(SepKey::Dot), f("title")];
        assert_eq!(check_sections(&dotted), Err(TemplateError::ReservedName));
        let by_default = vec![text("CO"), s(SepKey::Dash), f("album"), fm("artist", dflt("N"))];
        assert_eq!(check_sections(&by_default), Err(TemplateError::ReservedName));
        let com = vec![text("CO"), s(SepKey::Dash), f("album"), text("M"), f("track_number")];
        assert_eq!(check_sections(&com), Err(TemplateError::ReservedName));
        let fine = vec![text("S"), s(SepKey::Dash), f("album"), text("E"), f("title")];
        assert_eq!(check_sections(&fine), Ok(fine.clone()));
    }

    #[test]
    fn a_dot_text_next_to_a_dot_is_refused() {
        let raw = vec![f("title"), s(SepKey::Dot), text(".x"), f("id"), text(" x"), f("album")];
        assert_eq!(check_sections(&raw), Err(TemplateError::Outside));
        assert_eq!(normalize_sections(&raw), vec![f("title"), s(SepKey::Dot), f("id"), f("album")]);
    }

    const PRESETS: &str = include_str!("../../../src/features/fileName/presets.json");

    /// The file-name box's presets (src/features/fileName/presets.json): each one passes the
    /// renderer patch's strict check unchanged, builds the agreed template, and that template
    /// passes the hand-written template check too.
    #[test]
    fn every_preset_is_a_settled_list_with_its_template() {
        let items: Vec<Value> = serde_json::from_str(PRESETS).unwrap();
        let expected = [
            ("simple", "%(title)s.%(ext)s"),
            ("titleId", "%(title)s [%(id)s].%(ext)s"),
            ("byChannel", "%(uploader,channel)s/%(upload_date>%Y-%m-%d)s - %(title)s.%(ext)s"),
            ("playlist", "%(playlist_title|.)s/%(playlist_index&{:02d} - |)s%(title)s.%(ext)s"),
            ("music", "%(artist,uploader,channel|.)s/%(album|.)s/%(track_number&{:02d} - |)s%(track,title)s.%(ext)s"),
            ("series", "%(series,uploader,channel|.)s/%(season_number&Season {:02d}|.)s/%(season_number&S{:02d}|)s%(episode_number&E{:02d}|)s%(season_number,episode_number& - |)s%(title)s.%(ext)s"),
        ];
        assert_eq!(items.len(), expected.len());
        for (item, (key, template)) in items.iter().zip(expected) {
            assert_eq!(item["key"], key);
            let raw = &item["fileName"];
            let strict = parse_sections_strict(raw).unwrap_or_else(|e| panic!("{key} refused: {e:?}"));
            let parsed: Vec<Section> = serde_json::from_value(raw.clone()).unwrap();
            assert_eq!(strict, parsed, "{key} is changed by the check");
            assert_eq!(normalize_sections(&parsed), parsed, "{key} is not settled");
            let settings = crate::settings::model::ProfileSettings { file_name: parsed, ..Default::default() };
            let built = crate::download::output_template::build_output_template(&settings);
            assert_eq!(built, template, "{key}");
            assert!(crate::download::custom_template::validate_custom_template(&built).is_ok(), "{key} template refused");
            assert!(crate::security::download_policy::validate_relative_template(&built).is_ok(), "{key} path refused");
        }
        let first: Vec<Section> = serde_json::from_value(items[0]["fileName"].clone()).unwrap();
        assert_eq!(first, default_file_name(), "the first preset is the default list");
    }
}
