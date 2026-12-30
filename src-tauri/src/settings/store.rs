// Profiles + app settings, kept under one `settings` key of store.json. The first run after the
// update moves the old single-value keys (lastQuality, lastOutputDir, …) in once; they are left in
// place so going back to 1.0.0 keeps its settings.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::services::store_service::StoreService;
use crate::settings::model::{
    apply_app_patch, apply_profile_field_lenient, normalize_profile_name, settle_missing_fields, valid_language, AppSettings, Profile,
    ProfileSettings, MAX_CONCURRENT, MAX_PROFILE_NAME_CHARS, MIN_CONCURRENT,
};
use crate::settings::secrets::{SecretField, Secrets};
use crate::settings::url_rules::{parse_rules, repair_rules, UrlRule};

pub const SETTINGS_KEY: &str = "settings";
pub const SETTINGS_VERSION: u64 = 1;
pub const DEFAULT_PROFILE_ID: &str = "default";
pub const DEFAULT_PROFILE_NAME: &str = "Default";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SettingsData {
    pub version: u64,
    pub active_profile_id: String,
    pub profiles: Vec<Profile>,
    pub app: AppSettings,
    #[serde(default)]
    pub url_rules: Vec<UrlRule>,
}

fn default_profile(settings: ProfileSettings) -> Profile {
    Profile { id: DEFAULT_PROFILE_ID.to_string(), name: DEFAULT_PROFILE_NAME.to_string(), settings }
}

/// Truthiness (`0`, `""`, `null`, `false` are false) for the scalars the old store held (`autoClearCompleted`).
fn legacy_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// The settings an install had before profiles carried any: they all become the Default profile's.
pub fn migrate_legacy(root: &Value) -> SettingsData {
    let mut settings = ProfileSettings::default();
    if let Some(dir) = root.get("lastOutputDir").and_then(Value::as_str).filter(|d| !d.trim().is_empty()) {
        settings.output_dir = Some(dir.to_string());
    }
    if let Some(parts) = root.get("templateParts") {
        let mut saved = Map::new();
        saved.insert("templateParts".to_string(), parts.clone());
        settings.file_name = crate::settings::file_name::legacy_file_name(&saved);
    }
    if let Some(quality) = root.get("lastQuality") {
        apply_profile_field_lenient(&mut settings, "quality", quality);
    }
    if let Some(audio_only) = root.get("preferences").and_then(|p| p.get("audioOnly")) {
        apply_profile_field_lenient(&mut settings, "audioOnly", audio_only);
    }

    let mut app = AppSettings::default();
    if let Some(language) = root.get("language").and_then(Value::as_str).filter(|l| valid_language(l)) {
        app.language = language.to_string();
    }
    app.auto_clear_completed = root.get("autoClearCompleted").is_some_and(legacy_truthy);

    SettingsData {
        version: SETTINGS_VERSION,
        active_profile_id: DEFAULT_PROFILE_ID.to_string(),
        profiles: vec![default_profile(settings)],
        app,
        url_rules: Vec::new(),
    }
}

/// Whether `root` holds settings that can be read, so its profile list is the real one (a
/// store.json that is missing, locked or corrupt reads as `{}`, which looks like "only Default").
pub fn has_readable_settings(root: &Value) -> bool {
    root.get(SETTINGS_KEY).is_some_and(|raw| !is_corrupt(raw))
}

/// A stored `settings` value too broken to read at all.
fn is_corrupt(raw: &Value) -> bool {
    !raw.is_object() || !raw.get("profiles").is_some_and(Value::is_array)
}

/// Every field is checked on its own: one bad value falls back to its default instead of losing
/// the profile.
fn parse_profile_settings(raw: Option<&Value>) -> ProfileSettings {
    let mut settings = ProfileSettings::default();
    if let Some(obj) = raw.and_then(Value::as_object) {
        for (key, value) in obj {
            // Paths are written only by the dialog commands, so a patch refuses them; here they
            // are read back as stored.
            let stored_path = || value.as_str().filter(|d| !d.trim().is_empty()).map(str::to_string);
            if key == "outputDir" {
                settings.output_dir = stored_path();
            } else if key == "cookieFile" {
                settings.cookie_file = stored_path();
            } else if key == "archiveFile" {
                settings.archive_file = stored_path();
            } else if let Some(field) = crate::settings::danger::DangerField::from_key(key) {
                // Read back as confirmed, without today's rules: a value a newer rule refuses
                // stops the download with the row's name (args_builder `build_args`) instead of
                // silently vanishing here.
                let typed = if field == crate::settings::danger::DangerField::NoCheckCertificates { value.is_boolean() } else { value.is_string() };
                if typed {
                    crate::settings::model::set_danger_field(&mut settings, field, value);
                }
            } else {
                apply_profile_field_lenient(&mut settings, key, value);
            }
        }
        settle_missing_fields(&mut settings, obj);
        settings.settle_cookies();
    }
    settings
}

fn parse_profile(raw: &Value) -> Option<Profile> {
    let id = raw.get("id")?.as_str()?.trim();
    if id.is_empty() {
        return None;
    }
    let name = raw
        .get("name")
        .and_then(Value::as_str)
        .and_then(|n| normalize_profile_name(n).ok())
        .unwrap_or_else(|| "Profile".to_string());
    Some(Profile { id: id.to_string(), name, settings: parse_profile_settings(raw.get("settings")) })
}

fn parse_app(raw: Option<&Value>) -> AppSettings {
    let mut app = AppSettings::default();
    if let Some(obj) = raw.and_then(Value::as_object) {
        for (key, value) in obj {
            if key == "maxConcurrent" {
                if let Some(n) = value.as_f64() {
                    app.max_concurrent = n.round().clamp(MIN_CONCURRENT as f64, MAX_CONCURRENT as f64) as u8;
                }
                continue;
            }
            let mut patch = Map::new();
            patch.insert(key.clone(), value.clone());
            if let Ok(next) = apply_app_patch(&app, &Value::Object(patch)) {
                app = next;
            }
        }
    }
    app
}

/// Case-insensitive, Turkish-aware name comparison ("MÜZİK" == "müzik").
pub fn fold_name(name: &str) -> String {
    name.to_lowercase().replace('\u{307}', "").replace('ı', "i")
}

pub fn unique_name(existing: &[&str], wanted: &str) -> String {
    let taken: Vec<String> = existing.iter().map(|n| fold_name(n)).collect();
    let free = |candidate: &str| !taken.contains(&fold_name(candidate));
    if free(wanted) {
        return wanted.to_string();
    }
    // The base is shortened so "name (n)" still fits the name limit; a longer name would be
    // renamed "Profile" the next time the settings are read.
    (2..)
        .map(|n| {
            let suffix = format!(" ({n})");
            let room = MAX_PROFILE_NAME_CHARS.saturating_sub(suffix.chars().count());
            let base: String = wanted.chars().take(room).collect();
            format!("{}{suffix}", base.trim_end())
        })
        .find(|candidate| free(candidate))
        .expect("an unused counter always exists")
}

/// Default first and named "Default", unique ids and names, an active profile that exists.
pub fn repair(mut d: SettingsData) -> SettingsData {
    d.version = SETTINGS_VERSION;
    let default_settings = d
        .profiles
        .iter()
        .find(|p| p.id == DEFAULT_PROFILE_ID)
        .map(|p| p.settings.clone())
        .unwrap_or_default();
    let mut profiles = vec![default_profile(default_settings)];
    for p in d.profiles.drain(..) {
        if profiles.iter().any(|kept| kept.id == p.id) {
            continue;
        }
        let names: Vec<&str> = profiles.iter().map(|kept| kept.name.as_str()).collect();
        let name = unique_name(&names, &p.name);
        profiles.push(Profile { name, ..p });
    }
    d.profiles = profiles;
    if !d.profiles.iter().any(|p| p.id == d.active_profile_id) {
        d.active_profile_id = DEFAULT_PROFILE_ID.to_string();
    }
    d.app.max_concurrent = d.app.max_concurrent.clamp(MIN_CONCURRENT, MAX_CONCURRENT);
    if !valid_language(&d.app.language) {
        d.app.language = AppSettings::default().language;
    }
    d.url_rules = repair_rules(std::mem::take(&mut d.url_rules));
    d
}

/// Reads the settings, migrating or repairing them; `true` when the store should be written back.
pub fn load_or_migrate(root: &Value) -> (SettingsData, bool) {
    let Some(raw) = root.get(SETTINGS_KEY) else {
        return (repair(migrate_legacy(root)), true);
    };
    if is_corrupt(raw) {
        log::warn!("The stored settings could not be read; a copy goes to the backups folder and they are rebuilt.");
        return (repair(migrate_legacy(root)), true);
    }
    let parsed = SettingsData {
        version: raw.get("version").and_then(Value::as_u64).unwrap_or(SETTINGS_VERSION),
        active_profile_id: raw.get("activeProfileId").and_then(Value::as_str).unwrap_or(DEFAULT_PROFILE_ID).to_string(),
        profiles: raw["profiles"].as_array().map(|items| items.iter().filter_map(parse_profile).collect()).unwrap_or_default(),
        app: parse_app(raw.get("app")),
        url_rules: parse_rules(raw.get("urlRules")),
    };
    let data = repair(parsed);
    let changed = serde_json::to_value(&data).ok().as_ref() != Some(raw);
    (data, changed)
}

/// `true` when `old` holds something `kept` does not: a key that is gone, a value that changed, an
/// array item that went. Keys only `kept` has (fields added since `old` was written) lose nothing.
fn drops_something(old: &Value, kept: &Value) -> bool {
    match (old, kept) {
        (Value::Object(o), Value::Object(k)) => {
            o.iter().any(|(key, v)| k.get(key).map_or(true, |kv| drops_something(v, kv)))
        }
        (Value::Array(o), Value::Array(k)) => {
            o.len() != k.len() || o.iter().zip(k).any(|(a, b)| drops_something(a, b))
        }
        _ => old != kept,
    }
}

/// Writes `d` into the store root. Returns the previous `settings` value when it was not already
/// in this version's shape: unreadable, written by a newer version (unknown keys, a higher
/// version), or holding something the repair dropped. The caller keeps that copy
/// (`StoreService::keep_backup`) before writing, so nothing is lost silently.
#[must_use = "a returned value is about to be lost and must be backed up"]
pub fn save(root: &mut Value, d: &SettingsData) -> Option<Value> {
    if !root.is_object() {
        *root = json!({});
    }
    let lossy = match root.get(SETTINGS_KEY) {
        None => false,
        Some(raw) if is_corrupt(raw) => true,
        Some(raw) => {
            let mut kept = serde_json::to_value(load_or_migrate(root).0).expect("settings always serialize");
            carry_plain_secrets(raw, &mut kept);
            drops_something(raw, &kept)
        }
    };
    let old = if lossy { root.get(SETTINGS_KEY).cloned() } else { None };
    let mut next = serde_json::to_value(d).expect("settings always serialize");
    if let Some(raw) = root.get(SETTINGS_KEY) {
        carry_plain_secrets(raw, &mut next);
    }
    root[SETTINGS_KEY] = next;
    old
}

/// The store.json keys of the secrets an older ArcFall kept there in plain text.
const PLAIN_SECRET_KEYS: [(&str, SecretField); 2] = [("videoPassword", SecretField::VideoPassword), ("proxy", SecretField::Proxy)];

fn stored_profiles_mut(root: &mut Value) -> impl Iterator<Item = &mut Map<String, Value>> {
    root.get_mut(SETTINGS_KEY)
        .and_then(|s| s.get_mut("profiles"))
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
        .filter_map(|p| p.as_object_mut())
}

fn stored_settings_of<'a>(settings_raw: &'a Value, id: &str) -> Option<&'a Map<String, Value>> {
    settings_raw
        .get("profiles")?
        .as_array()?
        .iter()
        .find(|p| p.get("id").and_then(Value::as_str) == Some(id))?
        .get("settings")?
        .as_object()
}

/// A plain secret the startup migration could not move yet stays in store.json: a settings save
/// carries it from the old value into the new one instead of dropping it.
fn carry_plain_secrets(old_settings: &Value, new_settings: &mut Value) {
    let Some(profiles) = new_settings.get_mut("profiles").and_then(Value::as_array_mut) else { return };
    for profile in profiles {
        let Some(id) = profile.get("id").and_then(Value::as_str).map(str::to_string) else { continue };
        let Some(old) = stored_settings_of(old_settings, &id) else { continue };
        let Some(settings) = profile.get_mut("settings").and_then(Value::as_object_mut) else { continue };
        for (key, _) in PLAIN_SECRET_KEYS {
            if let Some(value @ Value::String(_)) = old.get(key) {
                settings.insert(key.to_string(), value.clone());
            }
        }
    }
}

/// A video password or proxy still plain in store.json for the profile (`None` when there is none,
/// or the stored proxy is not a valid one).
pub fn plain_secret(root: &Value, id: &str, field: SecretField) -> Option<String> {
    let key = PLAIN_SECRET_KEYS.iter().find(|(_, f)| *f == field)?.0;
    let value = stored_settings_of(root.get(SETTINGS_KEY)?, id)?.get(key)?.as_str()?;
    crate::settings::model::validate_secret(field, value).ok().filter(|v| !v.is_empty())
}

/// Moves the plain video passwords and proxies of an older ArcFall from store.json into
/// secrets.json. secrets.json is saved first; only then are the keys removed from `root`, so a
/// failed save loses nothing. A value secrets.json already has wins; an invalid one is dropped.
/// Returns whether `root` changed (the caller saves store.json).
pub fn migrate_plain_secrets(root: &mut Value, secrets: &mut Secrets) -> Result<bool, String> {
    let mut moved = Vec::new();
    let mut found = false;
    for profile in stored_profiles_mut(root) {
        let Some(id) = profile.get("id").and_then(Value::as_str).map(str::to_string) else { continue };
        let Some(settings) = profile.get("settings").and_then(Value::as_object) else { continue };
        for (key, field) in PLAIN_SECRET_KEYS {
            let Some(value) = settings.get(key) else { continue };
            found = true;
            let Some(text) = value.as_str().filter(|t| !t.trim().is_empty()) else { continue };
            if secrets.has(&id, field) {
                continue;
            }
            match crate::settings::model::validate_secret(field, text) {
                Ok(valid) if !valid.is_empty() => moved.push((id.clone(), field, valid)),
                Ok(_) => {}
                Err(_) => log::warn!("A stored {key} of a profile was not valid and was dropped."),
            }
        }
    }
    if !found {
        return Ok(false);
    }
    if !moved.is_empty() {
        secrets.set_many(&moved)?;
    }
    for profile in stored_profiles_mut(root) {
        if let Some(settings) = profile.get_mut("settings").and_then(Value::as_object_mut) {
            for (key, _) in PLAIN_SECRET_KEYS {
                settings.remove(key);
            }
        }
    }
    Ok(true)
}

pub fn profile_mut<'a>(d: &'a mut SettingsData, id: &str) -> Result<&'a mut Profile, String> {
    d.profiles.iter_mut().find(|p| p.id == id).ok_or_else(|| "profile not found".to_string())
}

fn other_names<'a>(d: &'a SettingsData, except_id: Option<&str>) -> Vec<&'a str> {
    d.profiles.iter().filter(|p| Some(p.id.as_str()) != except_id).map(|p| p.name.as_str()).collect()
}

/// Most profiles one installation keeps (each one is a row in the list and in the top bar).
pub const MAX_PROFILES: usize = 100;

pub fn profile_limit_error() -> String {
    format!("There can be at most {MAX_PROFILES} profiles; delete one first.")
}

/// A new profile, copied from `copy_from` or else from the active profile.
pub fn create_profile(d: &mut SettingsData, name: &str, copy_from: Option<&str>) -> Result<Profile, String> {
    if d.profiles.len() >= MAX_PROFILES {
        return Err(profile_limit_error());
    }
    let name = normalize_profile_name(name)?;
    let source = copy_from.unwrap_or(&d.active_profile_id).to_string();
    let settings = d
        .profiles
        .iter()
        .find(|p| p.id == source)
        .map(|p| p.settings.clone())
        .ok_or_else(|| "profile not found".to_string())?;
    let profile = Profile { id: uuid::Uuid::new_v4().to_string(), name: unique_name(&other_names(d, None), &name), settings };
    d.profiles.push(profile.clone());
    Ok(profile)
}

pub fn rename_profile(d: &mut SettingsData, id: &str, name: &str) -> Result<Profile, String> {
    if id == DEFAULT_PROFILE_ID {
        return Err("The Default profile cannot be renamed.".to_string());
    }
    let name = normalize_profile_name(name)?;
    let unique = unique_name(&other_names(d, Some(id)), &name);
    let profile = profile_mut(d, id)?;
    profile.name = unique;
    Ok(profile.clone())
}

pub fn delete_profile(d: &mut SettingsData, id: &str) -> Result<(), String> {
    if id == DEFAULT_PROFILE_ID {
        return Err("The Default profile cannot be deleted.".to_string());
    }
    let before = d.profiles.len();
    d.profiles.retain(|p| p.id != id);
    if d.profiles.len() == before {
        return Err("profile not found".to_string());
    }
    if d.active_profile_id == id {
        d.active_profile_id = DEFAULT_PROFILE_ID.to_string();
    }
    Ok(())
}

pub fn set_active(d: &mut SettingsData, id: &str) -> Result<(), String> {
    profile_mut(d, id)?;
    d.active_profile_id = id.to_string();
    Ok(())
}

/// Read-only view for code that only needs the current values (downloads, tray, deps).
pub fn read_settings(store: &StoreService) -> SettingsData {
    load_or_migrate(&store.read()).0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::secrets::{SecretField, Secrets};
    use std::path::PathBuf;
    use crate::settings::model::{ProfileSettings, SettingsLevel};
    use serde_json::json;

    #[test]
    fn cookie_stored_on_without_browser_loads_off() {
        let raw = serde_json::json!({"cookiesBrowser": "none", "cookiesFromBrowser": true});
        assert!(!parse_profile_settings(Some(&raw)).cookies_from_browser);
    }

    #[test]
    fn a_name_made_unique_stays_within_the_length_limit_and_survives_a_reload() {
        let long = "Ç".repeat(crate::settings::model::MAX_PROFILE_NAME_CHARS);
        let made = unique_name(&[long.as_str()], &long);
        assert!(made.chars().count() <= crate::settings::model::MAX_PROFILE_NAME_CHARS, "{made}");
        assert!(made.ends_with(" (2)"));
        let third = unique_name(&[long.as_str(), made.as_str()], &long);
        assert!(third.ends_with(" (3)") && third.chars().count() <= crate::settings::model::MAX_PROFILE_NAME_CHARS);

        let mut d = repair(migrate_legacy(&json!({})));
        create_profile(&mut d, &long, None).unwrap();
        let second = create_profile(&mut d, &long, None).unwrap();
        let mut root = json!({});
        let _ = save(&mut root, &d);
        let (reloaded, _) = load_or_migrate(&root);
        assert!(reloaded.profiles.iter().any(|p| p.name == second.name), "the name must not become \"Profile\"");
    }

    fn names(d: &SettingsData) -> Vec<&str> {
        d.profiles.iter().map(|p| p.name.as_str()).collect()
    }

    #[test]
    fn first_run_has_only_default() {
        let (d, changed) = load_or_migrate(&json!({}));
        assert!(changed);
        assert_eq!(names(&d), vec!["Default"]);
        assert_eq!(d.profiles[0].id, DEFAULT_PROFILE_ID);
        assert_eq!(d.active_profile_id, DEFAULT_PROFILE_ID);
        assert_eq!(d.version, SETTINGS_VERSION);
    }

    #[test]
    fn legacy_keys_move_into_default_and_app() {
        let root = json!({
            "lastOutputDir": "D:\\Video", "lastQuality": "720p", "templateParts": ["uploader", "title"],
            "preferences": {"audioOnly": true}, "language": "turkish", "autoClearCompleted": true,
            "lastProfile": "remux-video"
        });
        let d = migrate_legacy(&root);
        let s = &d.profiles[0].settings;
        assert_eq!((s.output_dir.as_deref(), s.quality.as_str(), s.audio_only), (Some("D:\\Video"), "720p", true));
        assert_eq!(
            serde_json::to_value(&s.file_name).unwrap(),
            json!([{"kind": "field", "field": "uploader"}, {"kind": "sep", "sep": "dash"}, {"kind": "field", "field": "title"}])
        );
        assert_eq!((d.app.language.as_str(), d.app.auto_clear_completed), ("turkish", true));
        assert_eq!(d.profiles.len(), 1);
        assert_eq!(d.active_profile_id, DEFAULT_PROFILE_ID);
    }

    #[test]
    fn unknown_legacy_values_fall_back_to_defaults() {
        let d = migrate_legacy(&json!({"lastQuality": "8k; rm", "language": "klingon", "templateParts": "x", "preferences": {"audioOnly": "yes"}}));
        let s = &d.profiles[0].settings;
        assert_eq!((s.quality.as_str(), s.audio_only), ("1080p", false));
        assert_eq!(s.file_name, crate::settings::file_name::default_file_name());
        assert_eq!(d.app.language, "english");
    }

    #[test]
    fn a_store_without_file_name_migrates() {
        let raw = json!({"templateParts": ["date", "title"], "templateSeparator": "underscore", "folderSplit": "year", "partOptions": {"dateFormat": "dmy-dot"}});
        let s = parse_profile_settings(Some(&raw));
        assert_eq!(
            crate::download::output_template::build_output_template(&s),
            "%(upload_date>%Y)s/%(upload_date>%d.%m.%Y)s_%(title)s.%(ext)s"
        );
        let raw = json!({"fileName": [{"kind": "field", "field": "id"}], "templateParts": ["uploader"]});
        assert_eq!(crate::download::output_template::build_output_template(&parse_profile_settings(Some(&raw))), "%(id)s.%(ext)s");
    }

    #[test]
    fn migration_keeps_legacy_keys() {
        let mut root = json!({"lastQuality": "720p"});
        let (d, _) = load_or_migrate(&root);
        let _ = save(&mut root, &d);
        assert_eq!(root["lastQuality"], "720p");
        assert_eq!(root[SETTINGS_KEY]["version"], 1);
        let (again, changed) = load_or_migrate(&root);
        assert!(!changed);
        assert_eq!(again, d);
    }

    #[test]
    fn advanced_values_and_picked_files_survive_a_reload() {
        let mut root = json!({});
        let (mut d, _) = load_or_migrate(&root);
        d.profiles[0].settings = ProfileSettings {
            cookie_file: Some("C:\\Users\\me\\Desktop\\cookies.txt".to_string()),
            archive_file: Some("C:\\Users\\me\\Videos\\arsiv.txt".to_string()),
            sponsor_block: true,
            embed_chapters: false,
            ..ProfileSettings::default()
        };
        let _ = save(&mut root, &d);
        let (again, _) = load_or_migrate(&root);
        assert_eq!(again.profiles[0].settings, d.profiles[0].settings);
    }

    #[test]
    fn secrets_never_reach_store_json() {
        let mut root = json!({});
        let (mut d, _) = load_or_migrate(&root);
        d.profiles[0].settings.video_password = "vgizli".to_string();
        d.profiles[0].settings.proxy = "http://u:pgizli@h:1".to_string();
        d.profiles[0].settings.password = "sgizli".to_string();
        let _ = save(&mut root, &d);
        let text = root.to_string();
        for secret in ["vgizli", "pgizli", "sgizli"] {
            assert!(!text.contains(secret), "{text}");
        }
    }

    #[test]
    fn an_older_profile_with_metadata_off_keeps_chapters_off() {
        // Before embedChapters existed, chapters came only with --embed-metadata.
        let root = json!({"settings": {"version": 1, "activeProfileId": "default", "profiles": [
            {"id": "default", "name": "Default", "settings": {"embedMetadata": false}},
            {"id": "b", "name": "B", "settings": {"embedMetadata": true}}
        ]}});
        let (d, _) = load_or_migrate(&root);
        assert!(!d.profiles[0].settings.embed_chapters);
        assert!(d.profiles[1].settings.embed_chapters);
        let explicit = json!({"settings": {"version": 1, "activeProfileId": "default", "profiles": [
            {"id": "default", "name": "Default", "settings": {"embedMetadata": false, "embedChapters": true}}
        ]}});
        assert!(load_or_migrate(&explicit).0.profiles[0].settings.embed_chapters);
    }

    #[test]
    fn corrupt_settings_are_backed_up_and_rebuilt() {
        let mut root = json!({"settings": "garbage", "lastQuality": "480p"});
        let (d, changed) = load_or_migrate(&root);
        assert!(changed);
        assert_eq!(d.profiles[0].settings.quality, "480p");
        assert_eq!(save(&mut root, &d), Some(json!("garbage")));
    }

    #[test]
    fn settings_from_a_newer_version_are_handed_back_before_they_are_replaced() {
        let newer = json!({"version": 2, "activeProfileId": "default", "futureKey": true, "profiles": [
            {"id": "default", "name": "Default", "settings": {"futureField": 1}}
        ], "app": {}});
        let mut root = json!({"settings": newer.clone()});
        let (d, _) = load_or_migrate(&root);
        assert_eq!(save(&mut root, &d), Some(newer));
        // Once written back in this version's shape, nothing more is handed back.
        let (d, changed) = load_or_migrate(&root);
        assert!(!changed);
        assert_eq!(save(&mut root, &d), None);
    }

    #[test]
    fn a_repair_that_drops_a_profile_hands_back_the_old_value() {
        let old = json!({"version": 1, "activeProfileId": "default", "profiles": [
            {"id": "default", "name": "Default", "settings": {}},
            {"name": "no id", "settings": {"quality": "720p"}}
        ], "app": {}});
        let mut root = json!({"settings": old.clone()});
        let (d, _) = load_or_migrate(&root);
        assert_eq!(save(&mut root, &d), Some(old));
    }

    #[test]
    fn settings_that_only_lack_newer_fields_hand_back_nothing() {
        // Written by an older build: the fields added since then are filled with defaults, nothing
        // the user had is lost, so an update does not use up a backup slot.
        let mut root = json!({"settings": {"version": 1, "activeProfileId": "default", "profiles": [
            {"id": "default", "name": "Default", "settings": {"quality": "720p"}}
        ], "app": {}}});
        let (d, changed) = load_or_migrate(&root);
        assert!(changed);
        assert_eq!(save(&mut root, &d), None);
    }

    #[test]
    fn a_first_run_or_a_plain_change_hands_back_nothing() {
        let mut root = json!({"lastQuality": "720p"});
        let (mut d, _) = load_or_migrate(&root);
        assert_eq!(save(&mut root, &d), None);
        d.app.auto_clear_completed = true;
        assert_eq!(save(&mut root, &d), None);
    }

    #[test]
    fn repair_restores_default_first_dedupes_and_fixes_active() {
        let root = json!({"settings": {"version": 1, "activeProfileId": "zz", "profiles": [
            {"id": "a", "name": "X", "settings": {}},
            {"id": "a", "name": "Y", "settings": {}},
            {"id": "b", "name": "x", "settings": {"quality": "bogus", "subLangs": "-o"}},
            {"id": "default", "name": "Renamed", "settings": {"quality": "720p"}},
            "not a profile"
        ], "app": {"maxConcurrent": 99, "language": "x"}}});
        let (d, changed) = load_or_migrate(&root);
        assert!(changed);
        assert_eq!(d.profiles.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), vec!["default", "a", "b"]);
        assert_eq!(names(&d), vec!["Default", "X", "x (2)"]);
        assert_eq!(d.profiles[0].settings.quality, "720p");
        assert_eq!(d.profiles[2].settings, ProfileSettings::default());
        assert_eq!(d.active_profile_id, DEFAULT_PROFILE_ID);
        assert_eq!((d.app.max_concurrent, d.app.language.as_str()), (5, "english"));
    }

    #[test]
    fn a_wrong_typed_app_field_keeps_the_profiles() {
        let root = json!({"settings": {"version": 1, "activeProfileId": "p", "profiles": [
            {"id": "default", "name": "Default", "settings": {}}, {"id": "p", "name": "P", "settings": {}}
        ], "app": {"closeToTray": "yes", "settingsLevel": "expert"}}});
        let (d, _) = load_or_migrate(&root);
        assert_eq!(d.profiles.len(), 2);
        assert_eq!(d.active_profile_id, "p");
        assert_eq!(d.app.settings_level, SettingsLevel::Expert);
        assert!(!d.app.close_to_tray);
    }

    #[test]
    fn unique_name_appends_counter_case_insensitively() {
        assert_eq!(unique_name(&["Müzik", "müzik (2)"], "MÜZİK"), "MÜZİK (3)");
        assert_eq!(unique_name(&[], "A"), "A");
        assert_eq!(unique_name(&["a"], "A"), "A (2)");
    }

    #[test]
    fn create_copies_active_by_default() {
        let (mut d, _) = load_or_migrate(&json!({"lastQuality": "720p"}));
        let p = create_profile(&mut d, " Müzik ", None).unwrap();
        assert_eq!(p.name, "Müzik");
        assert_ne!(p.id, DEFAULT_PROFILE_ID);
        assert_eq!(p.settings.quality, "720p");
        let copy = create_profile(&mut d, "müzik", Some(&p.id)).unwrap();
        assert_eq!(copy.name, "müzik (2)");
        assert!(create_profile(&mut d, "Z", Some("missing")).is_err());
        assert!(create_profile(&mut d, "  ", None).is_err());
        assert_eq!(d.profiles.len(), 3);
    }

    #[test]
    fn default_cannot_be_deleted_or_renamed() {
        let (mut d, _) = load_or_migrate(&json!({}));
        assert!(delete_profile(&mut d, DEFAULT_PROFILE_ID).is_err());
        assert!(rename_profile(&mut d, DEFAULT_PROFILE_ID, "X").is_err());
    }

    #[test]
    fn rename_keeps_names_unique() {
        let (mut d, _) = load_or_migrate(&json!({}));
        let a = create_profile(&mut d, "A", None).unwrap();
        let b = create_profile(&mut d, "B", None).unwrap();
        assert_eq!(rename_profile(&mut d, &b.id, "a").unwrap().name, "a (2)");
        assert_eq!(rename_profile(&mut d, &a.id, "A").unwrap().name, "A");
        assert!(rename_profile(&mut d, "missing", "Q").is_err());
    }

    #[test]
    fn deleting_the_active_profile_activates_default() {
        let (mut d, _) = load_or_migrate(&json!({}));
        let p = create_profile(&mut d, "P", None).unwrap();
        set_active(&mut d, &p.id).unwrap();
        delete_profile(&mut d, &p.id).unwrap();
        assert_eq!(d.active_profile_id, DEFAULT_PROFILE_ID);
        assert!(set_active(&mut d, &p.id).is_err());
        assert!(delete_profile(&mut d, &p.id).is_err());
    }
    #[test]
    fn url_rules_and_smart_mode_survive_a_reload() {
        use crate::settings::url_rules::{add_rule, RuleKind};
        let mut d = repair(migrate_legacy(&json!({})));
        add_rule(&mut d, "Ses", "soundcloud.com", RuleKind::Contains, DEFAULT_PROFILE_ID).unwrap();
        d.app.smart_mode = true;
        let mut root = json!({});
        assert!(save(&mut root, &d).is_none());
        let (reloaded, changed) = load_or_migrate(&root);
        assert_eq!(reloaded, d);
        assert!(!changed);
        assert!(save(&mut root, &d).is_none(), "a second save must not be lossy");
    }

    #[test]
    fn bad_rule_items_are_dropped_and_the_rest_kept() {
        let root = json!({"settings": {
            "version": 1, "activeProfileId": "default",
            "profiles": [{"id": "default", "name": "Default", "settings": {}}],
            "app": {},
            "urlRules": [
                {"id": "a", "pattern": "x", "kind": "contains", "profileId": "default", "enabled": true, "label": ""},
                5,
                {"id": "b"}
            ]
        }});
        let (d, _) = load_or_migrate(&root);
        assert_eq!(d.url_rules.len(), 1);
        assert_eq!(d.url_rules[0].id, "a");
    }

    #[test]
    fn settings_from_before_smart_mode_upgrade_without_a_backup() {
        let mut root = json!({"settings": {
            "version": 1, "activeProfileId": "default",
            "profiles": [{"id": "default", "name": "Default", "settings": {}}],
            "app": {"language": "turkish"}
        }});
        let (d, changed) = load_or_migrate(&root);
        assert!(changed, "the new keys are written back");
        assert!(d.url_rules.is_empty() && !d.app.smart_mode);
        assert!(save(&mut root, &d).is_none(), "adding keys loses nothing");
    }

    #[test]
    fn smart_mode_preference_is_not_migrated() {
        let (d, _) = load_or_migrate(&json!({"preferences": {"smartMode": true}}));
        assert!(!d.app.smart_mode);
        assert!(d.url_rules.is_empty());
    }

    #[test]
    fn deleting_a_profile_keeps_its_rules() {
        use crate::settings::url_rules::{add_rule, find_match, RuleKind};
        let mut d = repair(migrate_legacy(&json!({})));
        d.app.smart_mode = true;
        let p = create_profile(&mut d, "Müzik", None).unwrap().id;
        add_rule(&mut d, "", "soundcloud.com", RuleKind::Contains, &p).unwrap();
        delete_profile(&mut d, &p).unwrap();
        assert_eq!(d.url_rules.len(), 1);
        assert!(find_match(&d, "https://soundcloud.com/a", false).is_none());
    }

    // ---- plain secrets → secrets.json (3b-1) ----

    fn secrets_dir(label: &str) -> PathBuf {
        use std::sync::atomic::{AtomicU64, Ordering};
        static N: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "arcfall_store_secrets_{label}_{}_{}",
            std::process::id(),
            N.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn root_with(profiles: Value) -> Value {
        json!({"settings": {"version": 1, "activeProfileId": "default", "profiles": profiles}})
    }

    #[test]
    fn migration_moves_plain_values() {
        let dir = secrets_dir("move");
        let (mut secrets, _) = Secrets::load(dir.join("secrets.json"));
        let mut root = root_with(json!([
            {"id": "default", "name": "Default", "settings": {"videoPassword": "gizli", "proxy": "http://u:p@h:1", "format": "mp4"}},
            {"id": "b", "name": "B", "settings": {"videoPassword": "", "proxy": ""}}
        ]));
        assert_eq!(migrate_plain_secrets(&mut root, &mut secrets), Ok(true));
        assert_eq!(secrets.reveal("default", SecretField::VideoPassword).unwrap().as_deref(), Some("gizli"));
        assert_eq!(secrets.reveal("default", SecretField::Proxy).unwrap().as_deref(), Some("http://u:p@h:1"));
        assert_eq!(secrets.reveal("b", SecretField::Proxy).unwrap(), None);
        let text = root.to_string();
        assert!(!text.contains("videoPassword") && !text.contains("\"proxy\""), "{text}");
        assert_eq!(root["settings"]["profiles"][0]["settings"]["format"], "mp4");
        assert_eq!(migrate_plain_secrets(&mut root, &mut secrets), Ok(false));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn migration_keeps_plain_values_when_secrets_cannot_be_saved() {
        let dir = secrets_dir("cannot");
        // The secrets file's folder is a file: nothing can be written there.
        std::fs::write(dir.join("not-a-folder"), "x").unwrap();
        let (mut secrets, _) = Secrets::load(dir.join("not-a-folder").join("secrets.json"));
        let mut root = root_with(json!([
            {"id": "default", "name": "Default", "settings": {"videoPassword": "gizli", "proxy": "http://u:p@h:1"}}
        ]));
        let before = root.clone();
        assert!(migrate_plain_secrets(&mut root, &mut secrets).is_err());
        assert_eq!(root, before);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn migration_prefers_existing_secret_and_drops_an_invalid_proxy() {
        let dir = secrets_dir("prefer");
        let (mut secrets, _) = Secrets::load(dir.join("secrets.json"));
        secrets.set("default", SecretField::VideoPassword, "yeni").unwrap();
        let mut root = root_with(json!([
            {"id": "default", "name": "Default", "settings": {"videoPassword": "eski", "proxy": "--exec x"}}
        ]));
        assert_eq!(migrate_plain_secrets(&mut root, &mut secrets), Ok(true));
        assert_eq!(secrets.reveal("default", SecretField::VideoPassword).unwrap().as_deref(), Some("yeni"));
        assert_eq!(secrets.reveal("default", SecretField::Proxy).unwrap(), None);
        assert!(!root.to_string().contains("--exec"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_settings_save_keeps_plain_secrets_the_migration_could_not_move() {
        let mut root = root_with(json!([
            {"id": "default", "name": "Default", "settings": {"videoPassword": "gizli", "proxy": "http://u:p@h:1"}}
        ]));
        let (mut d, _) = load_or_migrate(&root);
        d.profiles[0].settings.audio_only = true;
        assert_eq!(save(&mut root, &d), None, "no backup: nothing is lost");
        let settings = &root["settings"]["profiles"][0]["settings"];
        assert_eq!((settings["videoPassword"].as_str(), settings["proxy"].as_str()), (Some("gizli"), Some("http://u:p@h:1")));
        assert_eq!(settings["audioOnly"], true);
        assert_eq!(plain_secret(&root, "default", SecretField::VideoPassword).as_deref(), Some("gizli"));
        assert_eq!(plain_secret(&root, "default", SecretField::Username), None);
        assert_eq!(plain_secret(&root, "other", SecretField::Proxy), None);
    }

    #[test]
    fn danger_fields_load_as_stored() {
        // A value valid when it was confirmed but refused by a newer rule is kept, so the download
        // stops with the row's name instead of running without it (args_builder `build_args`).
        let raw = serde_json::json!({"rawArgs": "--write-comments --exec=x", "execAfter": "echo {}", "noCheckCertificates": true, "postprocessorArgs": "nope"});
        let s = parse_profile_settings(Some(&raw));
        assert_eq!(s.raw_args, "--write-comments --exec=x");
        assert_eq!(s.exec_after, "echo {}");
        assert_eq!(s.postprocessor_args, "nope");
        assert!(s.no_check_certificates);
        // Wrong types still fall back to the default.
        let bad = parse_profile_settings(Some(&serde_json::json!({"rawArgs": 5, "noCheckCertificates": "yes"})));
        assert_eq!((bad.raw_args.as_str(), bad.no_check_certificates), ("", false));
    }
}
