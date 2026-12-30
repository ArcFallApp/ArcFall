// The output template, built in Rust from the profile's file-name sections, and `join_output_path`.

use crate::download::file_name_fields::{field, FieldDef, FieldKind};
use crate::settings::file_name::{always_written, is_plain, normalize_sections, written_plainly, without_dangling_slashes, DateFormatKey, Mods, Section, SepKey};
use crate::settings::model::ProfileSettings;

/// `%(e>strftime` for a date field (no closing), `%(e` otherwise; a fallback field follows as an
/// alternative with the same date format (`%(a>F,b>F`): yt-dlp reads each one's own format.
fn open(def: &FieldDef, mods: &Mods) -> String {
    let date = match &mods.custom_date {
        Some(text) => text.replace(',', "\\,"),
        None => mods.date_format.unwrap_or(DateFormatKey::YmdDash).strftime().to_string(),
    };
    let one = |d: &FieldDef| match d.kind {
        FieldKind::Date => format!("{}>{date}", d.expr),
        _ => d.expr.clone(),
    };
    match mods.alt_field.as_deref().and_then(field) {
        Some(alt) => format!("%({},{}", one(def), one(alt)),
        None => format!("%({}", one(def)),
    }
}

/// `|text` for a field with a default text (yt-dlp writes it as it is when there is no value).
fn default_slot(mods: &Mods) -> String {
    mods.default_text.as_deref().map(|t| format!("|{t}")).unwrap_or_default()
}

/// The conversion after the closing `)`: `S` / `#S` for a sanitized text, `s` otherwise.
fn conversion(def: &FieldDef, mods: &Mods) -> &'static str {
    match (def.kind, mods.sanitize, mods.ascii_only) {
        (FieldKind::String, true, true) => "#S",
        (FieldKind::String, true, false) => "S",
        _ => "s",
    }
}

/// A field written as it is (yt-dlp writes `NA` when it is missing).
fn plain_text(def: &FieldDef, mods: &Mods) -> String {
    let open = format!("{}{}", open(def, mods), default_slot(mods));
    let prec = mods.max_length.map(|n| format!(".{n}")).unwrap_or_default();
    match def.kind {
        FieldKind::Numeric => match mods.padding {
            Some(n) => format!("{open})0{n}d"),
            None => format!("{open})s"),
        },
        FieldKind::List => format!("{open}){prec}l"),
        FieldKind::String if mods.sanitize => {
            let flag = if mods.ascii_only { "#" } else { "" };
            format!("{open}){flag}{prec}S")
        }
        FieldKind::String => format!("{open}){prec}s"),
        _ => format!("{open})s"),
    }
}

/// The `str.format` text a conditional field's value goes into.
fn value_format(def: &FieldDef, mods: &Mods) -> String {
    match def.kind {
        FieldKind::Quality => "{}p".to_string(),
        FieldKind::Numeric => match mods.padding {
            Some(n) if def.float => format!("{{:0{n}.0f}}"),
            Some(n) => format!("{{:0{n}d}}"),
            None => "{}".to_string(),
        },
        FieldKind::String => mods.max_length.map(|n| format!("{{:.{n}}}")).unwrap_or_else(|| "{}".to_string()),
        _ => "{}".to_string(),
    }
}

/// A field written only when it has a value, with the separators it carries.
fn conditional_text(def: &FieldDef, mods: &Mods, pre: &str, suf: &str) -> String {
    let default = mods.default_text.as_deref().unwrap_or_default();
    format!("{}&{pre}{}{suf}|{default}){}", open(def, mods), value_format(def, mods), conversion(def, mods))
}

/// A field that is always written: as it is when plain (or falling back to a plain field), else
/// formatted, with its default text.
fn written_text(def: &FieldDef, mods: &Mods) -> String {
    if written_plainly(&def.key, mods) {
        plain_text(def, mods)
    } else {
        conditional_text(def, mods, "", "")
    }
}

/// A folder level: a plain field as it is, a conditional one as its default text, else "." (the
/// same folder), when it has no value. A `/` cannot sit inside a `&` replacement (yt-dlp writes
/// it as "⧸").
/// `label` is the user's text before the field: it starts the folder name, and for a conditional
/// field it goes with the value (the default text is written without it).
fn folder_text(def: &FieldDef, mods: &Mods, label: &str) -> String {
    let label = label.trim_start();
    if is_plain(&def.key) {
        return format!("{label}{}/", plain_text(def, mods));
    }
    let default = mods.default_text.as_deref().unwrap_or(".");
    let fmt = value_format(def, mods);
    if label.is_empty() && fmt == "{}" && def.kind != FieldKind::Date && conversion(def, mods) == "s" {
        return format!("{}|{default})s/", open(def, mods));
    }
    format!("{}&{label}{fmt}|{default}){}/", open(def, mods), conversion(def, mods))
}

/// `%(a,b&text|)s`: `text` written when any of the fields has a value (separators a group of
/// side-by-side fields shares). Each field's alternatives count too.
fn shared_text(members: &[(&FieldDef, &Mods, &str)], text: &str) -> String {
    let mut names: Vec<&str> = Vec::new();
    for (def, mods, _) in members {
        let alt = mods.alt_field.as_deref().and_then(field).map(|a| a.expr.as_str());
        for name in def.expr.split(',').chain(alt.into_iter().flat_map(|e| e.split(','))) {
            if !names.contains(&name) {
                names.push(name);
            }
        }
    }
    format!("%({}&{text}|)s", names.join(","))
}

/// yt-dlp cannot read `(` or `)` inside a `&` replacement, so those separators stay outside.
fn fits_in_replacement(sep: SepKey) -> bool {
    !matches!(sep, SepKey::ParenOpen | SepKey::ParenClose)
}

/// Separator text written as it is; spaces at the start of a name or folder name are dropped
/// (a preset like " [" has a space for the part before it).
fn push_literal(out: &mut String, text: &str) {
    if out.is_empty() || out.ends_with('/') {
        out.push_str(text.trim_start());
    } else {
        out.push_str(text);
    }
}

/// The separators right after `name[i]` that fit in a replacement, as one text, and the index of
/// the last one (`i` when there is none, or when the run holds a slash or a paren).
fn run_after(name: &[Item], i: usize) -> (String, usize) {
    let mut j = i + 1;
    let mut run = String::new();
    while let Some(Item::Sep(sep)) = name.get(j) {
        if *sep == SepKey::Slash || !fits_in_replacement(*sep) {
            return (String::new(), i);
        }
        run.push_str(sep.text());
        j += 1;
    }
    (run, j - 1)
}

/// A section with its text bound: a text right before a field is that field's label.
enum Sec<'a> {
    Field(&'static FieldDef, &'a Mods, &'a str),
    Sep(SepKey),
    Text(&'a str),
}

fn is_folder(s: &Sec) -> bool {
    matches!(s, Sec::Field(_, mods, _) if mods.folder)
}

/// A text right before a field goes with it (its label); any other text is written as it is.
fn bind_texts(sections: &[Section]) -> Vec<Sec<'_>> {
    let mut out = Vec::with_capacity(sections.len());
    let mut k = 0;
    while k < sections.len() {
        match &sections[k] {
            Section::Text { text } => match sections.get(k + 1) {
                Some(Section::Field { field: key, mods }) => {
                    if let Some(def) = field(key) {
                        out.push(Sec::Field(def, mods, text.as_str()));
                    }
                    k += 1;
                }
                _ => out.push(Sec::Text(text)),
            },
            Section::Field { field: key, mods } => {
                if let Some(def) = field(key) {
                    out.push(Sec::Field(def, mods, ""));
                }
            }
            Section::Sep { sep } => out.push(Sec::Sep(*sep)),
        }
        k += 1;
    }
    out
}

enum Item<'a> {
    Sep(SepKey),
    Text(&'a str),
    Field(&'static FieldDef, &'a Mods, &'a str),
}

/// The profile's `-o` template, relative to the output folder: the folder fields first (in list
/// order, one level each), then the name, then `.%(ext)s`. In the name a conditional field
/// carries the separators before it when something always-written stands before it (since the
/// last slash), else the ones after it, so a missing value leaves no stray separator.
/// The template a download uses: the hand-written one (plus the extension) when the profile has
/// one, otherwise the one built from the file-name box.
/// Added to a part job's file name: the chapter title (when the part is a chapter) and the part's
/// start-end, so every part gets its own file (`Title [Intro 00.00.00-00.01.15].mp4`).
pub const PART_SUFFIX: &str = " [%(section_title&{} |)s%(section_start>%H.%M.%S)s-%(section_end>%H.%M.%S)s]";

/// `template` with `PART_SUFFIX` at the end of the file name, before `.%(ext)s` (never in a folder).
pub fn with_part_suffix(template: &str) -> String {
    match template.strip_suffix(".%(ext)s") {
        Some(name) => format!("{name}{PART_SUFFIX}.%(ext)s"),
        None => format!("{template}{PART_SUFFIX}"),
    }
}

pub fn effective_output_template(s: &ProfileSettings) -> String {
    match &s.custom_template {
        Some(t) => format!("{}.%(ext)s", crate::download::custom_template::normalize_custom_template(t)),
        None => build_output_template(s),
    }
}

pub fn build_output_template(s: &ProfileSettings) -> String {
    build_from(&without_dangling_slashes(&normalize_sections(&s.file_name)), s.audio_only)
}

/// The template of a list already repaired (`normalize_sections`, `without_dangling_slashes`).
pub(crate) fn build_from(sections: &[Section], audio_only: bool) -> String {
    let skip = |def: &FieldDef| def.kind == FieldKind::Quality && audio_only;

    // Folders out of the list; each run of them takes one neighbouring separator with it (the
    // one after it, else the one before when nothing or a bracket follows), so the name keeps one
    // separator where it had two. A
    // bracket or paren is never taken alone: a folder right inside a pair takes the pair.
    let opens = |sep: &SepKey| matches!(sep, SepKey::BracketOpen | SepKey::ParenOpen);
    let closes = |sep: &SepKey| matches!(sep, SepKey::BracketClose | SepKey::ParenClose);
    let loose = |sep: &SepKey| *sep != SepKey::Slash && !opens(sep) && !closes(sep);
    let mut folders = String::new();
    let mut name: Vec<Item> = Vec::new();
    let mut skip_sep: Option<usize> = None;
    let sections = bind_texts(sections);
    for (idx, sec) in sections.iter().enumerate() {
        match sec {
            Sec::Field(def, mods, label) => {
                if !mods.folder {
                    name.push(Item::Field(def, mods, label));
                    continue;
                }
                if !skip(def) {
                    folders.push_str(&folder_text(def, mods, label));
                }
                if idx > 0 && is_folder(&sections[idx - 1]) {
                    continue;
                }
                let next_at = (idx + 1..sections.len()).find(|&j| !is_folder(&sections[j]));
                let next = next_at.and_then(|j| match &sections[j] {
                    Sec::Sep(sep) => Some((j, *sep)),
                    _ => None,
                });
                // A field right after it keeps both neighbours apart: nothing is taken.
                let field_next = next_at.is_some() && next.is_none();
                let prev = match name.last() {
                    Some(Item::Sep(sep)) => Some(*sep),
                    _ => None,
                };
                // Right after a field, the separator after it is the only one between two parts
                // of the name: it stays. (A closing bracket already ends in a space.)
                let after_field = !name.is_empty() && prev.is_none();
                match (prev, next) {
                    (Some(p), Some((j, n))) if opens(&p) && closes(&n) => {
                        name.pop();
                        skip_sep = Some(j);
                    }
                    (_, Some((j, n))) if loose(&n) && !after_field => skip_sep = Some(j),
                    (Some(p), _) if loose(&p) && !field_next => {
                        name.pop();
                    }
                    _ => {}
                }
            }
            Sec::Sep(_) if skip_sep == Some(idx) => {}
            Sec::Sep(sep) => name.push(Item::Sep(*sep)),
            Sec::Text(text) => name.push(Item::Text(text)),
        }
    }

    let mut out = String::new();
    let mut pending = String::new();
    let mut pending_fits = true;
    let mut plain_before = false;
    let mut i = 0;
    while i < name.len() {
        match &name[i] {
            Item::Sep(SepKey::Slash) => {
                // A folder name never ends in a space or a dot (Windows; yt-dlp writes "#" there).
                let kept = pending.trim_end_matches(|c: char| c.is_whitespace() || c == '.').len();
                pending.truncate(kept);
                push_literal(&mut out, &std::mem::take(&mut pending));
                pending_fits = true;
                out.push('/');
                plain_before = false;
            }
            Item::Text(text) => {
                // Always written, like a plain field; its trailing spaces wait with the separators
                // (dropped at the end or before a slash, carried by a conditional field after it).
                let body = text.trim_end();
                pending.push_str(body);
                push_literal(&mut out, &std::mem::take(&mut pending));
                pending.push_str(&text[body.len()..]);
                pending_fits = true;
                plain_before = true;
            }
            Item::Sep(sep) => {
                pending.push_str(sep.text());
                pending_fits &= fits_in_replacement(*sep);
            }
            Item::Field(def, mods, label) if always_written(&def.key, mods) && !skip(def) => {
                pending.push_str(label);
                push_literal(&mut out, &std::mem::take(&mut pending));
                pending_fits = true;
                out.push_str(&written_text(def, mods));
                plain_before = true;
            }
            Item::Field(..) => {
                // Conditional fields side by side are one group: the separators around them are
                // written once, when any of them has a value.
                let member = |it: &Item| matches!(it, Item::Field(def, mods, _) if !always_written(&def.key, mods) || skip(def));
                let mut j = i;
                while name.get(j).is_some_and(member) {
                    j += 1;
                }
                let last = j - 1;
                let group = j - i >= 2;
                let kept: Vec<(&FieldDef, &Mods, &str)> = name[i..j]
                    .iter()
                    .filter_map(|it| match it {
                        Item::Field(def, mods, label) if !skip(def) => Some((*def, *mods, *label)),
                        _ => None,
                    })
                    .collect();
                // An opening bracket right before binds the field to it even at the start, and
                // the closing one right after goes with it, so "[]" never stays behind.
                let opener = i > 0 && matches!(name[i - 1], Item::Sep(SepKey::BracketOpen | SepKey::ParenOpen));
                let carries_before = plain_before || opener;
                let closer = name.get(last + 1).and_then(|n| match n {
                    Item::Sep(sep @ (SepKey::BracketClose | SepKey::ParenClose)) => Some(*sep),
                    _ => None,
                });
                i = last;
                if kept.is_empty() {
                    // Never written (Quality in an audio download): its separators go with it.
                    if carries_before {
                        pending.clear();
                        if closer.is_some() {
                            i += 1;
                            if plain_before {
                                pending.push(' ');
                            }
                        }
                    } else {
                        push_literal(&mut out, &std::mem::take(&mut pending));
                        i = run_after(&name, last).1;
                    }
                    pending_fits = true;
                    i += 1;
                    continue;
                }
                let (mut pre, mut suf) = (String::new(), String::new());
                if carries_before && pending_fits {
                    pre = std::mem::take(&mut pending);
                    if closer == Some(SepKey::BracketClose) {
                        suf = if plain_before { "]".to_string() } else { "] ".to_string() };
                        i += 1;
                        if plain_before {
                            pending.push(' ');
                        }
                    }
                } else {
                    push_literal(&mut out, &std::mem::take(&mut pending));
                    if !plain_before {
                        let (run, l) = run_after(&name, last);
                        suf = run;
                        i = l;
                    }
                }
                pending_fits = true;
                let at_start = out.is_empty() || out.ends_with('/');
                if group {
                    let pre = if at_start { pre.trim_start() } else { pre.as_str() };
                    if !pre.is_empty() {
                        out.push_str(&shared_text(&kept, pre));
                    }
                    for (n, (def, mods, label)) in kept.iter().enumerate() {
                        let mut label = *label;
                        if at_start && pre.is_empty() {
                            let rest = label.trim_start();
                            // At the start a later member's spaces are written only after an
                            // earlier member's value, so a missing first value starts no space.
                            if n > 0 && rest.len() < label.len() {
                                out.push_str(&shared_text(&kept[..n], &label[..label.len() - rest.len()]));
                            }
                            label = rest;
                        }
                        out.push_str(&conditional_text(def, mods, label, ""));
                    }
                    if !suf.is_empty() {
                        out.push_str(&shared_text(&kept, &suf));
                    }
                } else {
                    let (def, mods, label) = kept[0];
                    let mut pre = pre + label;
                    if at_start {
                        pre = pre.trim_start().to_string();
                    }
                    out.push_str(&conditional_text(def, mods, &pre, &suf));
                }
            }
        }
        i += 1;
    }
    if plain_before {
        // A dot at the end would meet the extension's: "..".
        push_literal(&mut out, pending.trim_end_matches(|c: char| c.is_whitespace() || c == '.'));
    } else {
        push_literal(&mut out, &pending);
        out.push_str("%(title)s");
    }
    format!("{folders}{out}.%(ext)s")
}

/// The yt-dlp fields a template uses as folder names (those before its last top-level `/`), in
/// order, without repeats. A `/` inside `%(...)` (a date format) is not a folder, and `%%` opens
/// no field. Every alternative counts: in `%(a>%Y,b)s` both `a` and `b` can name the folder.
pub fn folder_fields(template: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut segment: Vec<String> = Vec::new();
    let mut field: Option<String> = None;
    let mut prev = '\0';
    for c in template.chars() {
        match &mut field {
            Some(text) if c == ')' => {
                // `&` and `|` end the alternatives; a date format ends at an unescaped `,`.
                let head = text.split(['&', '|']).next().unwrap_or_default();
                let mut alternatives = vec![String::new()];
                let mut escaped = false;
                for h in head.chars() {
                    match h {
                        ',' if !escaped => alternatives.push(String::new()),
                        h => alternatives.last_mut().unwrap().push(h),
                    }
                    escaped = h == '\\' && !escaped;
                }
                segment.extend(
                    alternatives
                        .iter()
                        .map(|a| a.split('>').next().unwrap_or_default().trim())
                        .filter(|n| !n.is_empty())
                        .map(String::from),
                );
                field = None;
            }
            Some(text) => text.push(c),
            None if prev == '%' && c == '%' => {
                prev = '\0';
                continue;
            }
            None if prev == '%' && c == '(' => field = Some(String::new()),
            None if c == '/' => {
                for name in segment.drain(..) {
                    if !out.contains(&name) {
                        out.push(name);
                    }
                }
            }
            None => {}
        }
        prev = c;
    }
    out
}

/// Joins folder and template with the folder's own separator (a backslash if it has one), no doubled ones.
/// Text inside a `%(...)s` field is copied as it is: a `\` there is yt-dlp's escape character.
pub fn join_output_path(dir: &str, template: &str) -> String {
    let sep = if dir.contains('\\') { "\\" } else { "/" };
    let clean_dir = dir.trim_end_matches(['\\', '/']);
    let mut clean_template = String::with_capacity(template.len());
    let mut in_separator_run = false;
    let mut in_field = false;
    let mut prev = '\0';
    for c in template.chars() {
        if in_field {
            clean_template.push(c);
            in_field = c != ')';
        } else if prev == '%' && c == '(' {
            clean_template.push(c);
            in_field = true;
            in_separator_run = false;
        } else if c == '\\' || c == '/' {
            if !in_separator_run {
                clean_template.push_str(sep);
            }
            in_separator_run = true;
        } else {
            clean_template.push(c);
            in_separator_run = false;
        }
        prev = c;
    }
    format!("{clean_dir}{sep}{clean_template}")
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::settings::model::ProfileSettings;

    /// Shared with the renderer's example name (src/features/fileName/exampleName.test.ts).
    const FIXTURES: &str = include_str!("../../../src/features/fileName/naming-fixtures.json");

    #[test]
    fn every_shared_fixture_builds_its_template() {
        let items: Vec<serde_json::Value> = serde_json::from_str(FIXTURES).unwrap();
        assert!(items.len() >= 15);
        for item in items {
            let mut fields = serde_json::Map::new();
            for key in ["fileName", "audioOnly", "audioFormat"] {
                if let Some(v) = item.get(key) {
                    fields.insert(key.to_string(), v.clone());
                }
            }
            let settings: ProfileSettings = serde_json::from_value(serde_json::Value::Object(fields)).unwrap();
            assert_eq!(build_output_template(&settings), item["template"].as_str().unwrap(), "{}", item["name"]);
            let template = build_output_template(&settings);
            assert!(crate::security::download_policy::validate_relative_template(&template).is_ok(), "{} refused: {template}", item["name"]);
        }
    }

    #[test]
    fn folder_fields_are_read_from_the_template() {
        assert_eq!(folder_fields("%(title)s.%(ext)s"), Vec::<String>::new());
        assert_eq!(
            folder_fields("%(uploader,channel)s/%(upload_date>%Y)s/%(title)s - %(tags)l.%(ext)s"),
            vec!["uploader", "channel", "upload_date"]
        );
        assert_eq!(folder_fields("%(upload_date>%d/%m/%Y)s.%(ext)s"), Vec::<String>::new());
        assert_eq!(folder_fields("%(album&{:.20}|.)S/%(album)s/x.%(ext)s"), vec!["album"]);
        assert_eq!(folder_fields("%(uploader>%Y,channel)s/%(title)s.%(ext)s"), vec!["uploader", "channel"]);
        assert_eq!(folder_fields("%(upload_date>%B %d\\, %Y,channel)s/%(title)s.%(ext)s"), vec!["upload_date", "channel"]);
        assert_eq!(folder_fields("%%(a/%(uploader)s/%(title)s.%(ext)s"), vec!["uploader"]);
    }

    #[test]
    fn effective_template_prefers_the_custom_one() {
        let mut s = ProfileSettings::default();
        assert_eq!(effective_output_template(&s), "%(title)s.%(ext)s");
        s.custom_template = Some("%(id)s".into());
        assert_eq!(effective_output_template(&s), "%(id)s.%(ext)s");
    }

    #[test]
    fn a_default_profile_names_files_by_title_alone() {
        assert_eq!(build_output_template(&ProfileSettings::default()), "%(title)s.%(ext)s");
    }

    #[test]
    fn join_leaves_template_fields_alone() {
        // A `\` inside `%(...)s` would be yt-dlp's escape character.
        assert_eq!(join_output_path("C:\\a", "%(playlist_title&{}/|)s%(title)s"), "C:\\a\\%(playlist_title&{}/|)s%(title)s");
        assert_eq!(join_output_path("C:\\a", "%(uploader,channel)s/%(title)s.%(ext)s"), "C:\\a\\%(uploader,channel)s\\%(title)s.%(ext)s");
    }

    #[test]
    fn join_uses_the_directory_separator_and_trims_trailing_ones() {
        assert_eq!(join_output_path("C:\\a\\", "x/y.%(ext)s"), "C:\\a\\x\\y.%(ext)s");
        assert_eq!(join_output_path("/a", "b"), "/a/b");
        assert_eq!(join_output_path("/a//", "b\\c"), "/a/b/c");
    }

    fn built(list: serde_json::Value, audio_only: bool) -> String {
        let s = ProfileSettings { file_name: serde_json::from_value(list).unwrap(), audio_only, ..ProfileSettings::default() };
        let t = build_output_template(&s);
        assert!(crate::download::custom_template::validate_custom_template(&t).is_ok(), "refused: {t}");
        assert!(crate::security::download_policy::validate_relative_template(&t).is_ok(), "refused: {t}");
        t
    }

    #[test]
    fn fallback_options_build_their_template() {
        use serde_json::json;
        let title = json!({"kind": "field", "field": "title"});
        let dash = json!({"kind": "sep", "sep": "dash"});
        let field = |key: &str, mods: serde_json::Value| json!({"kind": "field", "field": key, "mods": mods});
        let cases = [
            // A fallback field alone: still left out (with its separators) when both are empty.
            (json!([title, dash, field("album", json!({"altField": "genre"}))]), "%(title)s%(album,genre& - {}|)s.%(ext)s"),
            // A default text: always written, with its separators.
            (json!([title, dash, field("album", json!({"defaultText": "Tekler"}))]), "%(title)s - %(album&{}|Tekler)s.%(ext)s"),
            (json!([title, dash, field("album", json!({"defaultText": "Tekler", "altField": "genre"}))]), "%(title)s - %(album,genre&{}|Tekler)s.%(ext)s"),
            (json!([field("album", json!({"defaultText": "Tekler"})), dash, title]), "%(album&{}|Tekler)s - %(title)s.%(ext)s"),
            // Always written, so a field after it carries the separator before it, and no title is added.
            (json!([field("album", json!({"defaultText": "X"})), dash, field("playlist_title", json!({}))]), "%(album&{}|X)s%(playlist_title& - {}|)s.%(ext)s"),
            // Folders: the default names the folder; without one, "." (the same folder).
            (json!([field("album", json!({"folder": true, "defaultText": "Tekler"})), title]), "%(album|Tekler)s/%(title)s.%(ext)s"),
            (json!([field("album", json!({"folder": true, "altField": "genre"})), title]), "%(album,genre|.)s/%(title)s.%(ext)s"),
            // Dates: each alternative has the format; a custom one replaces the preset, its comma escaped.
            (
                json!([title, dash, field("release_date", json!({"altField": "upload_date", "customDate": "%d %B, %Y"}))]),
                "%(title)s - %(release_date>%d %B\\, %Y,upload_date>%d %B\\, %Y)s.%(ext)s",
            ),
            (json!([field("upload_date", json!({"customDate": "%Y"})), dash, title]), "%(upload_date>%Y)s - %(title)s.%(ext)s"),
            (json!([title, dash, field("view_count", json!({"padding": 3, "altField": "like_count"}))]), "%(title)s%(view_count,like_count& - {:03d}|)s.%(ext)s"),
            // A plain field with a default.
            (json!([field("title", json!({"maxLength": 80, "defaultText": "Adsız"}))]), "%(title|Adsız).80s.%(ext)s"),
            (json!([title, dash, field("quality", json!({"defaultText": "ses"}))]), "%(title)s - %(height&{}p|ses)s.%(ext)s"),
        ];
        for (list, want) in cases {
            assert_eq!(built(list, false), want);
        }
        // An audio download leaves the quality out, default or not.
        assert_eq!(built(json!([title, dash, field("quality", json!({"defaultText": "ses"}))]), true), "%(title)s.%(ext)s");
    }

    #[test]
    fn part_suffix_goes_into_the_file_name_not_a_folder() {
        assert_eq!(with_part_suffix("%(uploader)s/%(title)s.%(ext)s"), format!("%(uploader)s/%(title)s{PART_SUFFIX}.%(ext)s"));
        assert_eq!(with_part_suffix("%(title)s"), format!("%(title)s{PART_SUFFIX}"));
    }

    #[test]
    fn part_suffix_with_custom_template_passes_validation() {
        let s = ProfileSettings {
            custom_template: Some("%(uploader)s/%(upload_date)s - %(title)s".to_string()),
            ..ProfileSettings::default()
        };
        let suffixed = with_part_suffix(&effective_output_template(&s));
        assert!(suffixed.ends_with(&format!("{PART_SUFFIX}.%(ext)s")), "{suffixed}");
        assert!(crate::security::download_policy::validate_relative_template(&suffixed).is_ok(), "{suffixed}");
        let plain = with_part_suffix(&effective_output_template(&ProfileSettings::default()));
        assert!(crate::security::download_policy::validate_relative_template(&plain).is_ok(), "{plain}");
    }

}
