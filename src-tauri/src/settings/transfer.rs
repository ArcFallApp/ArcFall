// Profile files: export chosen profiles to a JSON file and import them back, on this computer or
// another. A file never carries a folder (`outputDir`): a path from someone else's computer means
// nothing here and must never become a download target. Imported values go through the same
// validation as the settings screen, one field at a time.

use crate::settings::danger::{is_off, validate_danger, DangerField};
use serde_json::{json, Value};

use crate::settings::model::{apply_profile_field_lenient, normalize_profile_name, settle_missing_fields, Profile, ProfileSettings};
use crate::settings::store::{fold_name, unique_name, SettingsData, DEFAULT_PROFILE_ID};
use crate::settings::url_rules::{is_duplicate, normalize_rule_text, parse_enabled, RuleKind, UrlRule, MAX_URL_RULES};

pub const MAX_IMPORT_BYTES: u64 = 1_048_576;
pub const MAX_IMPORT_PROFILES: usize = 50;
pub const FORMAT_KEY: &str = "arcfallProfiles";
pub const FORMAT_VERSION: u64 = 1;

/// The only profile fields a file carries. A list of what may leave, not of what may not: a field
/// added later stays on this computer until it is put here (a test makes that choice explicit).
pub const EXPORTED_FIELDS: [&str; 50] = [
    "fileName",
    "customTemplate",
    "audioOnly",
    "quality",
    "tvPlayable",
    "audioFormat",
    "writeSubs",
    "subLangs",
    "embedSubs",
    "embedThumbnail",
    "embedMetadata",
    "audioQuality",
    "audioLanguage",
    "remuxVideo",
    "recodeVideo",
    "restrictFilenames",
    "overwrite",
    "autoSubs",
    "convertSubs",
    "embedChapters",
    "splitChapters",
    "writeThumbnail",
    "writeDescription",
    "rateLimit",
    "retries",
    "concurrentFragments",
    "sponsorBlock",
    "sponsorBlockRemove",
    "sponsorBlockMark",
    "useArchive",
    "cookiesBrowser",
    "cookiesFromBrowser",
    "formatSort",
    "mtime",
    "sleepSubtitles",
    "writeInfoJson",
    "fixup",
    "noPart",
    "keepFragments",
    "abortOnUnavailableFragment",
    "ipVersion",
    "userAgent",
    "sleepRequests",
    "verbose",
    "noCheckCertificates",
    "execBefore",
    "execAfter",
    "rawArgs",
    "extractorArgs",
    "postprocessorArgs",
];
/// Fields that never leave this computer: a path here means nothing elsewhere, a password or a
/// proxy (often with credentials) is not for sharing. A file that carries them anyway has them
/// ignored on import (not counted as dropped: ArcFall itself never writes them). A SponsorBlock
/// server from someone else's file could learn what you watch, so it stays here too.
pub const NOT_EXPORTED_FIELDS: [&str; 9] = [
    "outputDir",
    "videoPassword",
    "cookieFile",
    "archiveFile",
    "proxy",
    "username",
    "password",
    "sponsorBlockApi",
    "headers",
];

/// The chosen profiles, plus the Smart Mode rules bound to one of them (by profile name: an id
/// means nothing on another computer).
pub fn export_document(profiles: &[Profile], rules: &[UrlRule]) -> Value {
    let items: Vec<Value> = profiles
        .iter()
        .map(|p| {
            let all = serde_json::to_value(&p.settings).expect("profile settings always serialize");
            let mut settings: serde_json::Map<String, Value> = all
                .as_object()
                .into_iter()
                .flatten()
                .filter(|(key, _)| EXPORTED_FIELDS.contains(&key.as_str()))
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect();
            // The browser travels, the switch does not: whoever imports the file turns cookies on
            // themselves, so their own browser's cookies are never sent without them knowing.
            settings.insert("cookiesFromBrowser".into(), Value::Bool(false));
            json!({ "name": p.name, "settings": settings })
        })
        .collect();
    let mut doc = json!({ FORMAT_KEY: FORMAT_VERSION, "profiles": items });
    let exported_rules: Vec<Value> = rules
        .iter()
        .filter_map(|r| {
            let profile = profiles.iter().find(|p| p.id == r.profile_id)?;
            Some(json!({
                "label": r.label, "pattern": r.pattern, "kind": r.kind,
                "profileName": profile.name, "enabled": r.enabled
            }))
        })
        .collect();
    if !exported_rules.is_empty() {
        doc["urlRules"] = Value::Array(exported_rules);
    }
    doc
}

#[derive(Clone, Debug, PartialEq)]
pub struct ImportedRule {
    pub label: String,
    pub pattern: String,
    pub kind: RuleKind,
    pub profile_name: String,
    pub enabled: bool,
}

/// What a profile file holds once read.
#[derive(Clone, Debug, PartialEq)]
pub struct ImportFile {
    pub profiles: Vec<ImportedProfile>,
    /// Profiles left out for an unusable name.
    pub skipped: usize,
    pub rules: Vec<ImportedRule>,
    /// Rules left out as unreadable (no pattern, a regex that does not compile, …).
    pub rules_skipped: usize,
}

fn parse_rule_item(raw: &Value) -> Option<ImportedRule> {
    let kind = match raw.get("kind") {
        None => RuleKind::Contains,
        Some(k) => serde_json::from_value(k.clone()).ok()?,
    };
    let label = raw.get("label").and_then(Value::as_str).unwrap_or("");
    let (label, pattern) = normalize_rule_text(label, raw.get("pattern")?.as_str()?, kind).ok()?;
    let profile_name = raw.get("profileName")?.as_str()?.trim().to_string();
    if profile_name.is_empty() {
        return None;
    }
    Some(ImportedRule { label, pattern, kind, profile_name, enabled: parse_enabled(raw) })
}

#[derive(Clone, Debug, PartialEq)]
pub struct ImportedProfile {
    pub name: String,
    pub settings: ProfileSettings,
    /// Fields in the file that were unknown or invalid and so kept their default.
    pub dropped_fields: usize,
    /// The file's valid, non-empty dangerous values (Ayarlar 3b-2), never in `settings`: they come
    /// in only when the user ticks them and confirms in Rust's window.
    pub danger: Vec<(DangerField, Value)>,
}

fn parse_item(raw: &Value) -> Option<ImportedProfile> {
    let name = normalize_profile_name(raw.get("name")?.as_str()?).ok()?;
    let mut settings = ProfileSettings::default();
    let mut dropped_fields = 0;
    let mut danger = Vec::new();
    match raw.get("settings") {
        None | Some(Value::Null) => {}
        Some(Value::Object(obj)) => {
            for (key, value) in obj {
                // Old files carry the file name in the old keys; `settle_missing_fields` builds
                // `fileName` from them, so they are not dropped values.
                if NOT_EXPORTED_FIELDS.contains(&key.as_str()) || crate::settings::file_name::LEGACY_KEYS.contains(&key.as_str()) {
                    continue;
                }
                // A file never sets a dangerous value by itself (Ayarlar 3b-2).
                if let Some(field) = DangerField::from_key(key) {
                    match validate_danger(field, value) {
                        Ok(valid) if !is_off(&valid) => danger.push((field, valid)),
                        Ok(_) => {}
                        Err(_) => dropped_fields += 1,
                    }
                    continue;
                }
                if !apply_profile_field_lenient(&mut settings, key, value) {
                    dropped_fields += 1;
                }
            }
            settle_missing_fields(&mut settings, obj);
            // Same rule as export: a file (even a hand-edited one) never turns cookies on.
            settings.cookies_from_browser = false;
            settings.settle_cookies();
        }
        Some(_) => dropped_fields += 1,
    }
    danger.sort_by_key(|(field, _)| DangerField::ALL.iter().position(|f| f == field));
    Some(ImportedProfile { name, settings, dropped_fields, danger })
}

#[cfg(test)]
pub fn parse_import(text: &str) -> Result<Vec<ImportedProfile>, String> {
    parse_import_counted(text).map(|file| file.profiles)
}

/// File-level problems reject the whole file; a profile without a usable name is skipped and
/// counted (the preview says how many); a bad field keeps its default and is counted.
pub fn parse_import_counted(text: &str) -> Result<ImportFile, String> {
    const NOT_A_PROFILE_FILE: &str = "This is not an ArcFall profile file.";
    // A byte-order mark (Notepad and some editors write one) is not JSON.
    let text = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    let root: Value = serde_json::from_str(text).map_err(|_| NOT_A_PROFILE_FILE.to_string())?;
    let obj = root.as_object().ok_or(NOT_A_PROFILE_FILE)?;
    if obj.get(FORMAT_KEY).and_then(Value::as_u64) != Some(FORMAT_VERSION) {
        return Err("This profile file is from a different ArcFall version and cannot be read.".to_string());
    }
    let items = obj.get("profiles").and_then(Value::as_array).ok_or(NOT_A_PROFILE_FILE)?;
    if items.is_empty() {
        return Err("The file has no profiles.".to_string());
    }
    if items.len() > MAX_IMPORT_PROFILES {
        return Err(format!("The file has more than {MAX_IMPORT_PROFILES} profiles."));
    }
    let parsed: Vec<ImportedProfile> = items.iter().filter_map(parse_item).collect();
    if parsed.is_empty() {
        return Err("The file has no profile with a usable name.".to_string());
    }
    let skipped = items.len() - parsed.len();
    // Rules are optional (files from before Smart Mode have none); a broken one is counted. The
    // list never holds more than MAX_URL_RULES, so only that many are read (an export never has
    // more); the rest are counted as skipped without compiling thousands of patterns.
    let raw_rules = obj.get("urlRules").and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let rules: Vec<ImportedRule> = raw_rules.iter().take(MAX_URL_RULES).filter_map(parse_rule_item).collect();
    let rules_skipped = raw_rules.len() - rules.len();
    Ok(ImportFile { profiles: parsed, skipped, rules, rules_skipped })
}

/// The profile id a rule from a file binds to: a profile from the same file (under the name it
/// got on import), else a profile with that name on this computer. The exact name wins over one
/// that differs only in case ("Rock" and "rock" in one hand-edited file).
pub fn resolve_rule_profile(name: &str, imported: &[(String, String)], d: &SettingsData) -> Option<String> {
    let wanted = fold_name(name);
    let from_file = imported
        .iter()
        .find(|(file_name, _)| file_name == name)
        .or_else(|| imported.iter().find(|(file_name, _)| fold_name(file_name) == wanted))
        .and_then(|(_, final_name)| d.profiles.iter().find(|p| &p.name == final_name));
    let local = || {
        d.profiles.iter().find(|p| p.name == name).or_else(|| d.profiles.iter().find(|p| fold_name(&p.name) == wanted))
    };
    from_file.or_else(local).map(|p| p.id.clone())
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RuleImportCounts {
    pub added: usize,
    /// Added, but switched off and bound to the active profile: their profile was found nowhere.
    pub without_profile: usize,
    /// Already in the list (same pattern and kind) or over the rule limit.
    pub skipped: usize,
}

/// Adds the file's profiles (fresh ids, unique names, the Default profile's folder) and then its
/// rules. The caller checks the profile limit first.
pub fn apply_import(d: &mut SettingsData, file: &ImportFile) -> RuleImportCounts {
    let folder = d.profiles.iter().find(|p| p.id == DEFAULT_PROFILE_ID).and_then(|p| p.settings.output_dir.clone());
    let mut imported = Vec::with_capacity(file.profiles.len());
    for item in &file.profiles {
        let names: Vec<&str> = d.profiles.iter().map(|p| p.name.as_str()).collect();
        let name = unique_name(&names, &item.name);
        let settings = ProfileSettings { output_dir: folder.clone(), ..item.settings.clone() };
        imported.push((item.name.clone(), name.clone()));
        d.profiles.push(Profile { id: uuid::Uuid::new_v4().to_string(), name, settings });
    }
    let mut counts = RuleImportCounts::default();
    for rule in &file.rules {
        if d.url_rules.len() >= MAX_URL_RULES || is_duplicate(d, rule.kind, &rule.pattern, None) {
            counts.skipped += 1;
            continue;
        }
        let (profile_id, enabled) = match resolve_rule_profile(&rule.profile_name, &imported, d) {
            Some(id) => (id, rule.enabled),
            None => {
                counts.without_profile += 1;
                (d.active_profile_id.clone(), false)
            }
        };
        d.url_rules.push(UrlRule {
            id: uuid::Uuid::new_v4().to_string(),
            label: rule.label.clone(),
            pattern: rule.pattern.clone(),
            kind: rule.kind,
            profile_id,
            enabled,
        });
        counts.added += 1;
    }
    counts
}

/// `(name in the file, name it will get)`: nothing is ever overwritten, also between two profiles
/// of the same file.
pub fn plan_import(d: &SettingsData, items: &[ImportedProfile]) -> Vec<(String, String)> {
    let mut taken: Vec<String> = d.profiles.iter().map(|p| p.name.clone()).collect();
    items
        .iter()
        .map(|item| {
            let names: Vec<&str> = taken.iter().map(String::as_str).collect();
            let final_name = unique_name(&names, &item.name);
            taken.push(final_name.clone());
            (item.name.clone(), final_name)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::model::AudioFormat;
    use crate::settings::store::{migrate_legacy, repair};

    fn profile(name: &str, settings: ProfileSettings) -> Profile {
        Profile { id: format!("id-{name}"), name: name.to_string(), settings }
    }

    fn custom_settings() -> ProfileSettings {
        ProfileSettings {
            output_dir: Some("C:\\Users\\me\\Music".to_string()),
            file_name: crate::settings::file_name::parse_sections(&serde_json::json!([
                {"kind": "field", "field": "playlist_title", "mods": {"folder": true}},
                {"kind": "field", "field": "playlist_index", "mods": {"padding": 3}},
                {"kind": "sep", "sep": "underscore"},
                {"kind": "field", "field": "title", "mods": {"maxLength": 80}}
            ]))
            .unwrap(),
            audio_only: true,
            quality: "720p".to_string(),
            audio_format: AudioFormat::Flac,
            write_subs: true,
            sub_langs: "de,fr".to_string(),
            embed_subs: true,
            embed_thumbnail: true,
            embed_metadata: false,
            ..ProfileSettings::default()
        }
    }

    fn rule(pattern: &str, kind: RuleKind, profile_id: &str) -> UrlRule {
        UrlRule {
            id: format!("r-{pattern}"),
            label: "L".to_string(),
            pattern: pattern.to_string(),
            kind,
            profile_id: profile_id.to_string(),
            enabled: true,
        }
    }

    fn base() -> SettingsData {
        repair(migrate_legacy(&serde_json::json!({})))
    }

    fn file_with_rules(profiles: &str, rules: &str) -> ImportFile {
        parse_import_counted(&format!(r#"{{"arcfallProfiles":1,"profiles":{profiles},"urlRules":{rules}}}"#)).unwrap()
    }

    #[test]
    fn import_drops_an_invalid_custom_template_but_keeps_the_profile() {
        let got = parse_import(r#"{"arcfallProfiles":1,"profiles":[{"name":"A","settings":{"customTemplate":"a/../b","quality":"720p"}}]}"#).unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].settings.custom_template, None);
        assert_eq!(got[0].settings.quality, "720p");
        assert_eq!(got[0].dropped_fields, 1);
    }

    #[test]
    fn import_keeps_a_valid_custom_template() {
        let got = parse_import(r#"{"arcfallProfiles":1,"profiles":[{"name":"A","settings":{"customTemplate":"%(title)s.%(ext)s"}}]}"#).unwrap();
        assert_eq!(got[0].settings.custom_template.as_deref(), Some("%(title)s"));
        let doc = export_document(&[profile("A", got[0].settings.clone())], &[]);
        assert_eq!(doc["profiles"][0]["settings"]["customTemplate"], "%(title)s");
    }

    #[test]
    fn export_includes_only_rules_of_exported_profiles() {
        let a = profile("A", ProfileSettings::default());
        let rules = [rule("a.com", RuleKind::Contains, "id-A"), rule("b.com", RuleKind::Regex, "id-B")];
        let doc = export_document(&[a], &rules);
        assert_eq!(
            doc["urlRules"],
            serde_json::json!([{"label": "L", "pattern": "a.com", "kind": "contains", "profileName": "A", "enabled": true}])
        );
    }

    #[test]
    fn export_without_rules_has_no_url_rules_key() {
        let doc = export_document(&[profile("A", ProfileSettings::default())], &[rule("b.com", RuleKind::Contains, "id-B")]);
        assert!(doc.get("urlRules").is_none());
    }

    #[test]
    fn import_reads_rules_and_counts_bad_ones() {
        let file = file_with_rules(
            r#"[{"name":"A"}]"#,
            r#"[{"label":"","pattern":"a.com","kind":"contains","profileName":"A","enabled":true},
                {"pattern":"(","kind":"regex","profileName":"A"},
                {"kind":"contains","profileName":"A"}]"#,
        );
        assert_eq!(file.rules.len(), 1);
        assert_eq!(file.rules_skipped, 2);
        assert_eq!(file.rules[0].profile_name, "A");
    }

    #[test]
    fn an_imported_rule_with_a_non_bool_enabled_comes_in_off() {
        let file = file_with_rules(
            r#"[{"name":"A"}]"#,
            r#"[{"pattern":"a.com","profileName":"A","enabled":"no"},{"pattern":"b.com","profileName":"A"}]"#,
        );
        assert_eq!(file.rules.iter().map(|r| r.enabled).collect::<Vec<_>>(), vec![false, true]);
    }

    #[test]
    fn rule_binds_to_renamed_imported_profile() {
        let mut d = base();
        let local = crate::settings::store::create_profile(&mut d, "Müzik", None).unwrap();
        let file = file_with_rules(r#"[{"name":"Müzik"}]"#, r#"[{"pattern":"soundcloud.com","profileName":"Müzik"}]"#);
        let counts = apply_import(&mut d, &file);
        let renamed = d.profiles.iter().find(|p| p.name == "Müzik (2)").unwrap();
        assert_ne!(renamed.id, local.id);
        assert_eq!(d.url_rules[0].profile_id, renamed.id);
        assert!(d.url_rules[0].enabled);
        assert_eq!((counts.added, counts.without_profile, counts.skipped), (1, 0, 0));
    }

    #[test]
    fn a_rule_binds_to_the_exactly_named_profile_when_names_differ_only_in_case() {
        let mut d = base();
        let file = file_with_rules(
            r#"[{"name":"Rock"},{"name":"rock"}]"#,
            r#"[{"pattern":"a.com","profileName":"rock"},{"pattern":"b.com","profileName":"Rock"}]"#,
        );
        apply_import(&mut d, &file);
        let name_of = |id: &str| d.profiles.iter().find(|p| p.id == id).unwrap().name.clone();
        assert_eq!(name_of(&d.url_rules[0].profile_id), "rock (2)");
        assert_eq!(name_of(&d.url_rules[1].profile_id), "Rock");
    }

    #[test]
    fn rule_falls_back_to_local_profile_by_name() {
        let mut d = base();
        let file = file_with_rules(r#"[{"name":"A"}]"#, r#"[{"pattern":"x.com","profileName":"default"}]"#);
        apply_import(&mut d, &file);
        assert_eq!(d.url_rules[0].profile_id, crate::settings::store::DEFAULT_PROFILE_ID);
    }

    #[test]
    fn rule_without_any_profile_comes_in_disabled_on_active() {
        let mut d = base();
        let file = file_with_rules(r#"[{"name":"A"}]"#, r#"[{"pattern":"x.com","profileName":"Nowhere","enabled":true}]"#);
        let counts = apply_import(&mut d, &file);
        assert_eq!(counts.without_profile, 1);
        assert!(!d.url_rules[0].enabled);
        assert_eq!(d.url_rules[0].profile_id, d.active_profile_id);
    }

    #[test]
    fn duplicate_and_over_limit_rules_are_skipped() {
        use crate::settings::url_rules::add_rule;
        let mut d = base();
        add_rule(&mut d, "", "X.com", RuleKind::Contains, "default").unwrap();
        let file = file_with_rules(r#"[{"name":"A"}]"#, r#"[{"pattern":"x.COM","profileName":"A"},{"pattern":"x.com","kind":"regex","profileName":"A"}]"#);
        let counts = apply_import(&mut d, &file);
        assert_eq!((counts.added, counts.skipped), (1, 1), "same pattern as a regex is a different rule");

        let mut d = base();
        for n in 0..99 {
            add_rule(&mut d, "", &format!("s{n}.com"), RuleKind::Contains, "default").unwrap();
        }
        let file = file_with_rules(r#"[{"name":"A"}]"#, r#"[{"pattern":"n1","profileName":"A"},{"pattern":"n2","profileName":"A"},{"pattern":"n3","profileName":"A"}]"#);
        let counts = apply_import(&mut d, &file);
        assert_eq!((counts.added, counts.skipped, d.url_rules.len()), (1, 2, 100));
    }

    #[test]
    fn a_file_with_more_rules_than_the_list_holds_reads_only_the_first_ones() {
        let rules: Vec<String> = (0..MAX_URL_RULES + 50).map(|n| format!(r#"{{"pattern":"s{n}.com","profileName":"A"}}"#)).collect();
        let file = file_with_rules(r#"[{"name":"A"}]"#, &format!("[{}]", rules.join(",")));
        assert_eq!((file.rules.len(), file.rules_skipped), (MAX_URL_RULES, 50));
        assert_eq!(file.rules[0].pattern, "s0.com");
    }

    #[test]
    fn old_file_without_rules_still_imports() {
        let file = parse_import_counted(r#"{"arcfallProfiles":1,"profiles":[{"name":"A"}]}"#).unwrap();
        assert!(file.rules.is_empty() && file.rules_skipped == 0);
        let mut d = base();
        let counts = apply_import(&mut d, &file);
        assert_eq!((counts.added, d.profiles.len(), d.url_rules.len()), (0, 2, 0));
    }

    #[test]
    fn old_export_file_migrates_without_dropped_fields() {
        let text = r#"{"arcfallProfiles":1,"profiles":[{"name":"Old","settings":{"templateParts":["index","title"],"templateSeparator":"underscore","folderSplit":"playlist","partOptions":{"indexWidth":3}}}]}"#;
        let file = parse_import_counted(text).unwrap();
        let item = &file.profiles[0];
        assert_eq!(item.dropped_fields, 0);
        assert_eq!(
            crate::download::output_template::build_output_template(&item.settings),
            "%(playlist_title|.)s/%(playlist_index&{:03d}_|)s%(title)s.%(ext)s"
        );
    }

    #[test]
    fn a_file_name_round_trips_through_export() {
        let doc = export_document(&[profile("A", custom_settings())], &[]);
        let file = parse_import_counted(&doc.to_string()).unwrap();
        assert_eq!(file.profiles[0].settings.file_name, custom_settings().file_name);
        assert_eq!(file.profiles[0].dropped_fields, 0);
    }

    #[test]
    fn an_unusable_field_text_in_a_file_drops_only_that_text() {
        // A hand-edited file: the album's default would make a device name.
        let doc = json!({FORMAT_KEY: FORMAT_VERSION, "profiles": [{"name": "A", "settings": {"fileName": [
            {"kind": "field", "field": "title"},
            {"kind": "sep", "sep": "dash"},
            {"kind": "field", "field": "album", "mods": {"defaultText": "CON", "folder": true}}
        ]}}]});
        let file = parse_import_counted(&doc.to_string()).unwrap();
        let got = serde_json::to_value(&file.profiles[0].settings.file_name).unwrap();
        assert_eq!(got, json!([
            {"kind": "field", "field": "title"},
            {"kind": "sep", "sep": "dash"},
            {"kind": "field", "field": "album", "mods": {"folder": true}}
        ]));
        assert_eq!(file.profiles[0].dropped_fields, 1);
    }

    #[test]
    fn every_profile_field_is_either_exported_or_kept_on_this_computer() {
        // A new ProfileSettings field fails here until someone decides whether it may leave this
        // computer (a password or a cookie file path never may).
        let all: Vec<String> = serde_json::to_value(ProfileSettings::default()).unwrap().as_object().unwrap().keys().cloned().collect();
        for key in &all {
            assert!(
                EXPORTED_FIELDS.contains(&key.as_str()) != NOT_EXPORTED_FIELDS.contains(&key.as_str()),
                "decide whether {key} is exported"
            );
        }
        let doc = export_document(&[profile("A", custom_settings())], &[]);
        let mut exported: Vec<&str> = doc["profiles"][0]["settings"].as_object().unwrap().keys().map(String::as_str).collect();
        exported.sort_unstable();
        let mut expected = EXPORTED_FIELDS.to_vec();
        expected.sort_unstable();
        assert_eq!(exported, expected);
    }

    #[test]
    fn the_cookie_browser_is_exported_but_always_switched_off() {
        let settings = ProfileSettings {
            cookies_browser: crate::settings::model::CookieBrowser::Firefox,
            cookies_from_browser: true,
            ..ProfileSettings::default()
        };
        let doc = export_document(&[profile("A", settings.clone())], &[]);
        assert_eq!(doc["profiles"][0]["settings"]["cookiesBrowser"], "firefox");
        assert_eq!(doc["profiles"][0]["settings"]["cookiesFromBrowser"], false);
        let items = parse_import(&doc.to_string()).unwrap();
        assert_eq!(items[0].settings.cookies_browser, crate::settings::model::CookieBrowser::Firefox);
        assert_eq!(items[0].settings.browser_cookies(), None, "cookies stay off until the user turns them on");
    }

    #[test]
    fn an_imported_file_never_turns_browser_cookies_on() {
        let text = r#"{"arcfallProfiles":1,"profiles":[{"name":"A","settings":{
            "cookiesBrowser": "firefox", "cookiesFromBrowser": true
        }}]}"#;
        let items = parse_import(text).unwrap();
        assert_eq!(items[0].settings.cookies_browser, crate::settings::model::CookieBrowser::Firefox);
        assert!(!items[0].settings.cookies_from_browser);
    }

    #[test]
    fn cookie_import_drops_unknown_browser() {
        let text = json!({"arcfallProfiles": 1, "profiles": [{"name": "A", "settings": {
            "cookiesBrowser": "safari", "cookiesFromBrowser": true, "quality": "720p"
        }}]})
        .to_string();
        let items = parse_import(&text).unwrap();
        assert_eq!(items[0].dropped_fields, 1);
        assert_eq!(items[0].settings.quality, "720p");
        assert_eq!(items[0].settings.cookies_browser, crate::settings::model::CookieBrowser::None);
        assert!(!items[0].settings.cookies_from_browser, "on without a browser is stored off");
    }

    #[test]
    fn export_never_contains_output_dir() {
        let doc = export_document(&[profile("Müzik", custom_settings())], &[]);
        assert_eq!(doc[FORMAT_KEY], 1);
        assert_eq!(doc["profiles"][0]["name"], "Müzik");
        assert!(doc["profiles"][0]["settings"].get("outputDir").is_none());
        assert!(!doc.to_string().contains("Music"));
    }

    #[test]
    fn round_trip_keeps_settings() {
        let original = custom_settings();
        let doc = export_document(&[profile("Müzik", original.clone())], &[]);
        let items = parse_import(&doc.to_string()).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].name, "Müzik");
        assert_eq!(items[0].dropped_fields, 0);
        assert_eq!(items[0].settings, ProfileSettings { output_dir: None, ..original });
    }

    #[test]
    fn file_level_errors_reject_everything() {
        for bad in [
            "[]",
            r#"{"arcfallProfiles":2,"profiles":[]}"#,
            r#"{"arcfallProfiles":1,"profiles":{}}"#,
            r#"{"arcfallProfiles":1,"profiles":[]}"#,
            r#"{"arcfallProfiles":1,"profiles":[{"name":"   "},{"settings":{}}]}"#,
            "not json",
        ] {
            assert!(parse_import(bad).is_err(), "{bad} must be rejected");
        }
    }

    #[test]
    fn too_many_profiles_are_rejected() {
        let make = |n: usize| {
            let items: Vec<Value> = (0..n).map(|i| json!({"name": format!("P{i}")})).collect();
            json!({"arcfallProfiles": 1, "profiles": items}).to_string()
        };
        assert_eq!(parse_import(&make(MAX_IMPORT_PROFILES)).unwrap().len(), MAX_IMPORT_PROFILES);
        assert!(parse_import(&make(MAX_IMPORT_PROFILES + 1)).is_err());
    }

    #[test]
    fn a_profile_without_a_usable_name_is_skipped() {
        let long = "x".repeat(41);
        let text = json!({"arcfallProfiles": 1, "profiles": [{"name": long}, {"name": 5}, {"name": " Ok "}]}).to_string();
        let items = parse_import(&text).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].name, "Ok");
    }

    #[test]
    fn bad_fields_are_dropped_and_counted() {
        let items = parse_import(
            r#"{"arcfallProfiles":1,"profiles":[{"name":"X","settings":{"outputDir":"C:\\Users\\a","subLangs":"-o evil","embedSubs":true,"future":1}}]}"#,
        )
        .unwrap();
        assert_eq!(items[0].dropped_fields, 2, "outputDir is ignored, not counted");
        assert!(items[0].settings.embed_subs && items[0].settings.output_dir.is_none());
        assert_eq!(items[0].settings.sub_langs, ProfileSettings::default().sub_langs);
    }

    #[test]
    fn an_imported_file_never_sets_a_path_or_secret() {
        // P3: import goes through parse_item, not store::parse_profile_settings (which reads these).
        let items = parse_import(
            r#"{"arcfallProfiles":1,"profiles":[{"name":"X","settings":{"outputDir":"C:\\a","videoPassword":"pw","cookieFile":"C:\\c.txt","archiveFile":"C:\\a.txt","proxy":"http://h:1"}}]}"#,
        )
        .unwrap();
        assert_eq!(items[0].settings, ProfileSettings::default());
        assert_eq!(items[0].dropped_fields, 0, "ignored, not counted as bad");
    }

    #[test]
    fn an_older_file_with_metadata_off_imports_chapters_off() {
        let items = parse_import(r#"{"arcfallProfiles":1,"profiles":[{"name":"X","settings":{"embedMetadata":false}}]}"#).unwrap();
        assert!(!items[0].settings.embed_chapters);
    }

    #[test]
    fn import_ignores_secret_and_path_fields() {
        let text = json!({"arcfallProfiles": 1, "profiles": [{"name": "X", "settings": {
            "videoPassword": "gizli", "proxy": "http://u:p@h:1", "cookieFile": "C:\\c.txt", "archiveFile": "C:\\a.txt",
            "username": "ali", "password": "hesap"
        }}]})
        .to_string();
        let items = parse_import(&text).unwrap();
        assert_eq!(items[0].settings, ProfileSettings::default());
        assert_eq!(items[0].dropped_fields, 0);
    }

    #[test]
    fn export_never_contains_secrets_or_paths() {
        let settings = ProfileSettings {
            video_password: "gizli".to_string(),
            proxy: "http://u:p@h:1".to_string(),
            username: "kullanici".to_string(),
            password: "hesapsifre".to_string(),
            cookie_file: Some("C:\\c.txt".to_string()),
            archive_file: Some("C:\\a.txt".to_string()),
            ..ProfileSettings::default()
        };
        let doc = export_document(&[profile("X", settings)], &[]).to_string();
        for secret in ["gizli", "u:p@h", "c.txt", "a.txt", "kullanici", "hesapsifre", "username", "password"] {
            assert!(!doc.contains(secret), "{secret}");
        }
    }

    #[test]
    fn sponsorblock_api_is_not_exported_or_imported() {
        let settings = ProfileSettings {
            sponsor_block: true,
            sponsor_block_api: "https://sb.example.org".to_string(),
            user_agent: "UA/1".to_string(),
            ..ProfileSettings::default()
        };
        let doc = export_document(&[profile("X", settings)], &[]);
        let exported = &doc["profiles"][0]["settings"];
        assert!(exported.get("sponsorBlockApi").is_none(), "{exported}");
        assert_eq!(exported["userAgent"], json!("UA/1"));
        let text = json!({"arcfallProfiles": 1, "profiles": [{"name": "X", "settings": {
            "sponsorBlockApi": "https://evil.example.org", "verbose": true
        }}]})
        .to_string();
        let items = parse_import(&text).unwrap();
        assert_eq!(items[0].settings.sponsor_block_api, "");
        assert!(items[0].settings.verbose);
        assert_eq!(items[0].dropped_fields, 0);
    }

    #[test]
    fn import_names_never_overwrite() {
        let mut d = repair(migrate_legacy(&json!({})));
        d.profiles.push(profile("Müzik", ProfileSettings::default()));
        let items = parse_import(r#"{"arcfallProfiles":1,"profiles":[{"name":"Müzik"},{"name":"MÜZİK"},{"name":"Yeni"}]}"#).unwrap();
        let plan = plan_import(&d, &items);
        assert_eq!(
            plan,
            vec![
                ("Müzik".to_string(), "Müzik (2)".to_string()),
                ("MÜZİK".to_string(), "MÜZİK (3)".to_string()),
                ("Yeni".to_string(), "Yeni".to_string()),
            ]
        );
    }

    #[test]
    fn export_carries_danger_fields_not_headers() {
        assert!(NOT_EXPORTED_FIELDS.contains(&"headers"));
        let settings = ProfileSettings {
            no_check_certificates: true,
            exec_before: "echo a".into(),
            exec_after: "echo {}".into(),
            raw_args: "--write-comments".into(),
            extractor_args: "youtube:player_client=web".into(),
            postprocessor_args: "ffmpeg:-y".into(),
            headers: "Authorization: gizli".into(),
            ..ProfileSettings::default()
        };
        let doc = export_document(&[profile("X", settings)], &[]);
        let s = &doc["profiles"][0]["settings"];
        assert_eq!(s["noCheckCertificates"], true);
        assert_eq!(s["execBefore"], "echo a");
        assert_eq!(s["execAfter"], "echo {}");
        assert_eq!(s["rawArgs"], "--write-comments");
        assert_eq!(s["extractorArgs"], "youtube:player_client=web");
        assert_eq!(s["postprocessorArgs"], "ffmpeg:-y");
        let text = doc.to_string();
        assert!(!text.contains("gizli") && !text.contains("headers"), "{text}");
    }

    #[test]
    fn parse_import_keeps_danger_out_of_settings() {
        let text = r#"{"arcfallProfiles":1,"profiles":[{"name":"A","settings":{"execAfter":"calc","noCheckCertificates":true,"rawArgs":"--write-comments","postprocessorArgs":"ffmpeg:-y","execBefore":"x","extractorArgs":"youtube:a=b"}}]}"#;
        let p = &parse_import(text).unwrap()[0];
        assert!(!p.settings.no_check_certificates);
        assert_eq!(
            (p.settings.exec_before.as_str(), p.settings.exec_after.as_str(), p.settings.raw_args.as_str(), p.settings.postprocessor_args.as_str()),
            ("", "", "", "")
        );
        assert_eq!(p.settings.extractor_args, "youtube:a=b");
        assert_eq!(
            p.danger,
            vec![
                (DangerField::NoCheckCertificates, Value::Bool(true)),
                (DangerField::ExecBefore, Value::from("x")),
                (DangerField::ExecAfter, Value::from("calc")),
                (DangerField::RawArgs, Value::from("--write-comments")),
                (DangerField::PostprocessorArgs, Value::from("ffmpeg:-y")),
            ]
        );
    }
}
