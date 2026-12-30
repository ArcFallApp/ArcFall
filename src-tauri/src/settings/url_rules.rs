// Smart Mode's URL rules: "if the link contains this (or matches this regex), use that profile".
// Matching runs only here (the `regex` crate is linear-time), for both the main screen and the
// Settings test field, so what the screen shows and what the download uses cannot differ.

use std::collections::HashMap;
use std::sync::Mutex;

use once_cell::sync::Lazy;
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::settings::model::{normalize_profile_name, AudioFormat, Profile};
use crate::settings::store::{create_profile, fold_name, profile_limit_error, SettingsData, DEFAULT_PROFILE_ID, MAX_PROFILES};

pub const MAX_URL_RULES: usize = 100;
pub const MAX_RULE_PATTERN_CHARS: usize = 300;
pub const MAX_RULE_LABEL_CHARS: usize = 60;
/// Compiled-program limit for one regex rule: big enough for any real pattern, small enough that a
/// huge alternation from an imported file is refused instead of eating memory.
const REGEX_SIZE_LIMIT: usize = 256 * 1024;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RuleKind {
    Contains,
    Regex,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UrlRule {
    pub id: String,
    /// Shown instead of the pattern when not empty.
    pub label: String,
    pub pattern: String,
    pub kind: RuleKind,
    pub profile_id: String,
    pub enabled: bool,
}

/// Compiled rules by pattern (a failed compile is kept too). Room for every rule several
/// times over; when full it starts over, so an import of thousands of patterns cannot grow it.
const REGEX_CACHE_MAX: usize = 4 * MAX_URL_RULES;
static REGEX_CACHE: Lazy<Mutex<HashMap<String, Result<Regex, regex::Error>>>> = Lazy::new(|| Mutex::new(HashMap::new()));

pub fn build_regex(pattern: &str) -> Option<Regex> {
    compile_regex(pattern).ok()
}

/// Compiles a rule's pattern once; loading the settings, saving a rule and matching a link all
/// share the result. A clone of a `Regex` shares its compiled program.
fn compile_regex(pattern: &str) -> Result<Regex, regex::Error> {
    let mut cache = REGEX_CACHE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(hit) = cache.get(pattern) {
        return hit.clone();
    }
    let built = RegexBuilder::new(pattern).case_insensitive(true).size_limit(REGEX_SIZE_LIMIT).build();
    if cache.len() >= REGEX_CACHE_MAX {
        cache.clear();
    }
    cache.insert(pattern.to_string(), built.clone());
    built
}

#[cfg(test)]
fn regex_is_cached(pattern: &str) -> bool {
    REGEX_CACHE.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).contains_key(pattern)
}

#[cfg(test)]
fn regex_cache_len() -> usize {
    REGEX_CACHE.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).len()
}

/// Trims both texts and checks the limits; a regex must compile.
pub fn normalize_rule_text(label: &str, pattern: &str, kind: RuleKind) -> Result<(String, String), String> {
    let (label, pattern) = trim_rule_text(label, pattern)?;
    if kind == RuleKind::Regex {
        match compile_regex(&pattern) {
            Ok(_) => {}
            Err(regex::Error::CompiledTooBig(_)) => return Err("This regular expression is too complex.".to_string()),
            Err(_) => return Err("This is not a valid regular expression.".to_string()),
        }
    }
    Ok((label, pattern))
}

/// Trims both texts and checks the length limits only.
fn trim_rule_text(label: &str, pattern: &str) -> Result<(String, String), String> {
    let label = label.trim();
    let pattern = pattern.trim();
    if pattern.is_empty() {
        return Err("The pattern is empty.".to_string());
    }
    if pattern.chars().count() > MAX_RULE_PATTERN_CHARS {
        return Err("The pattern is too long.".to_string());
    }
    if label.chars().count() > MAX_RULE_LABEL_CHARS {
        return Err("The label is too long.".to_string());
    }
    Ok((label.to_string(), pattern.to_string()))
}

/// `contains`: case-insensitive substring of the whole URL. `regex`: a stored pattern that does
/// not compile (a hand-edited file) never matches. `url_lower` is `url.to_lowercase()`, made once
/// by the caller for all rules.
pub fn rule_matches(rule: &UrlRule, url: &str, url_lower: &str) -> bool {
    match rule.kind {
        RuleKind::Contains => url_lower.contains(&rule.pattern.to_lowercase()),
        RuleKind::Regex => build_regex(&rule.pattern).is_some_and(|re| re.is_match(url)),
    }
}

/// The first enabled rule, in list order, that matches and whose profile still exists. `None`
/// while Smart Mode is off, unless `ignore_switch` (the Settings test field).
pub fn find_match<'a>(d: &'a SettingsData, url: &str, ignore_switch: bool) -> Option<(&'a UrlRule, &'a Profile)> {
    if !d.app.smart_mode && !ignore_switch {
        return None;
    }
    let url_lower = url.to_lowercase();
    d.url_rules.iter().filter(|r| r.enabled).find_map(|r| {
        let profile = d.profiles.iter().find(|p| p.id == r.profile_id)?;
        rule_matches(r, url, &url_lower).then_some((r, profile))
    })
}

fn parse_rule(raw: &Value) -> Option<UrlRule> {
    let id = raw.get("id")?.as_str()?.trim();
    if id.is_empty() {
        return None;
    }
    let kind = match raw.get("kind") {
        None => RuleKind::Contains,
        Some(k) => serde_json::from_value(k.clone()).ok()?,
    };
    let label = raw.get("label").and_then(Value::as_str).unwrap_or("");
    // A stored regex that no longer compiles is kept (shown, fixable) and simply never matches.
    let (label, pattern) = trim_rule_text(label, raw.get("pattern")?.as_str()?).ok()?;
    Some(UrlRule {
        id: id.to_string(),
        label,
        pattern,
        kind,
        profile_id: raw.get("profileId")?.as_str()?.to_string(),
        enabled: parse_enabled(raw),
    })
}

/// A rule's `enabled` from a file: missing means on (written before the field existed); anything
/// but true/false means off, so a hand-edited value never switches a rule on by accident.
pub fn parse_enabled(raw: &Value) -> bool {
    raw.get("enabled").map_or(true, |v| v.as_bool().unwrap_or(false))
}

/// Item by item: a broken rule is dropped, the others are kept.
pub fn parse_rules(raw: Option<&Value>) -> Vec<UrlRule> {
    let items = raw.and_then(Value::as_array).map(|items| items.iter().filter_map(parse_rule).collect()).unwrap_or_default();
    repair_rules(items)
}

/// Unique ids (the first one stays), at most `MAX_URL_RULES`.
pub fn repair_rules(rules: Vec<UrlRule>) -> Vec<UrlRule> {
    let mut kept: Vec<UrlRule> = Vec::with_capacity(rules.len().min(MAX_URL_RULES));
    for r in rules {
        if kept.len() == MAX_URL_RULES {
            break;
        }
        if !kept.iter().any(|k| k.id == r.id) {
            kept.push(r);
        }
    }
    kept
}

pub fn rule_limit_error() -> String {
    format!("There can be at most {MAX_URL_RULES} rules; delete one first.")
}

/// `contains` ignores case like its matching does; a regex is compared as written, since its case
/// carries meaning (`\d` and `\D` are different rules).
fn same_pattern(a: &UrlRule, kind: RuleKind, pattern: &str) -> bool {
    a.kind == kind
        && match kind {
            RuleKind::Contains => a.pattern.to_lowercase() == pattern.to_lowercase(),
            RuleKind::Regex => a.pattern == pattern,
        }
}

/// `true` when another rule (not `except_id`) already has this pattern and kind.
pub fn is_duplicate(d: &SettingsData, kind: RuleKind, pattern: &str, except_id: Option<&str>) -> bool {
    d.url_rules.iter().any(|r| Some(r.id.as_str()) != except_id && same_pattern(r, kind, pattern))
}

fn check_profile(d: &SettingsData, profile_id: &str) -> Result<(), String> {
    if d.profiles.iter().any(|p| p.id == profile_id) {
        Ok(())
    } else {
        Err("profile not found".to_string())
    }
}

pub fn add_rule(d: &mut SettingsData, label: &str, pattern: &str, kind: RuleKind, profile_id: &str) -> Result<UrlRule, String> {
    if d.url_rules.len() >= MAX_URL_RULES {
        return Err(rule_limit_error());
    }
    check_profile(d, profile_id)?;
    let (label, pattern) = normalize_rule_text(label, pattern, kind)?;
    if is_duplicate(d, kind, &pattern, None) {
        return Err("This pattern is already in the list.".to_string());
    }
    let rule = UrlRule {
        id: uuid::Uuid::new_v4().to_string(),
        label,
        pattern,
        kind,
        profile_id: profile_id.to_string(),
        enabled: true,
    };
    d.url_rules.push(rule.clone());
    Ok(rule)
}

fn rule_index(d: &SettingsData, id: &str) -> Result<usize, String> {
    d.url_rules.iter().position(|r| r.id == id).ok_or_else(|| "rule not found".to_string())
}

fn string_field(key: &str, value: &Value) -> Result<String, String> {
    value.as_str().map(str::to_string).ok_or_else(|| format!("{key} must be text."))
}

/// All or nothing: keys `label`, `pattern`, `kind`, `profileId`, `enabled`.
pub fn update_rule(d: &mut SettingsData, id: &str, patch: &Value) -> Result<UrlRule, String> {
    let index = rule_index(d, id)?;
    let patch: &Map<String, Value> = patch.as_object().ok_or("A rule change must be an object.")?;
    let mut next = d.url_rules[index].clone();
    for (key, value) in patch {
        match key.as_str() {
            "label" => next.label = string_field(key, value)?,
            "pattern" => next.pattern = string_field(key, value)?,
            "kind" => next.kind = serde_json::from_value(value.clone()).map_err(|_| "Unknown rule kind.".to_string())?,
            "profileId" => next.profile_id = string_field(key, value)?,
            "enabled" => next.enabled = value.as_bool().ok_or_else(|| format!("{key} must be true or false."))?,
            _ => return Err(format!("Unknown rule field: {key}")),
        }
    }
    // Only a new binding is checked: a rule whose profile was deleted stays editable (switch off,
    // relabel) until the user binds it to another profile.
    if patch.contains_key("profileId") {
        check_profile(d, &next.profile_id)?;
    }
    // Likewise a stored regex that no longer compiles: only a new pattern or kind must compile.
    let (label, pattern) = if patch.contains_key("pattern") || patch.contains_key("kind") {
        normalize_rule_text(&next.label, &next.pattern, next.kind)?
    } else {
        trim_rule_text(&next.label, &next.pattern)?
    };
    if is_duplicate(d, next.kind, &pattern, Some(id)) {
        return Err("This pattern is already in the list.".to_string());
    }
    next.label = label;
    next.pattern = pattern;
    d.url_rules[index] = next.clone();
    Ok(next)
}

pub fn remove_rule(d: &mut SettingsData, id: &str) -> Result<(), String> {
    let index = rule_index(d, id)?;
    d.url_rules.remove(index);
    Ok(())
}

/// One place up or down; nothing happens at the ends.
pub fn move_rule(d: &mut SettingsData, id: &str, up: bool) -> Result<(), String> {
    let index = rule_index(d, id)?;
    let target = if up { index.checked_sub(1) } else { Some(index + 1).filter(|&i| i < d.url_rules.len()) };
    if let Some(target) = target {
        d.url_rules.swap(index, target);
    }
    Ok(())
}

/// "Music sites → audio profile", the one ready-made suggestion.
pub const MUSIC_PRESET_PATTERNS: [&str; 3] = ["music.youtube.com", "soundcloud.com", "bandcamp.com"];

/// Binds the music sites to the profile named `profile_name` (the UI language's "Müzik"/"Music"):
/// an existing profile with that name is used as it is; otherwise one is made from Default with
/// audio only, mp3. Patterns already in the list are skipped, except that a music-site rule whose
/// profile was deleted is bound to the music profile again. All or nothing: when a limit would be
/// passed, nothing is added.
pub fn add_music_preset(d: &mut SettingsData, profile_name: &str) -> Result<(), String> {
    let name = normalize_profile_name(profile_name)?;
    let wanted: Vec<&str> =
        MUSIC_PRESET_PATTERNS.into_iter().filter(|p| !is_duplicate(d, RuleKind::Contains, p, None)).collect();
    let orphans: Vec<String> = d
        .url_rules
        .iter()
        .filter(|r| MUSIC_PRESET_PATTERNS.iter().any(|p| same_pattern(r, RuleKind::Contains, p)))
        .filter(|r| !d.profiles.iter().any(|p| p.id == r.profile_id))
        .map(|r| r.id.clone())
        .collect();
    if wanted.is_empty() && orphans.is_empty() {
        return Ok(());
    }
    if d.url_rules.len() + wanted.len() > MAX_URL_RULES {
        return Err(rule_limit_error());
    }
    let existing = d.profiles.iter().find(|p| fold_name(&p.name) == fold_name(&name)).map(|p| p.id.clone());
    let profile_id = match existing {
        Some(id) => id,
        None => {
            if d.profiles.len() >= MAX_PROFILES {
                return Err(profile_limit_error());
            }
            let made = create_profile(d, &name, Some(DEFAULT_PROFILE_ID))?;
            let profile = d.profiles.iter_mut().find(|p| p.id == made.id).expect("just created");
            profile.settings.audio_only = true;
            profile.settings.audio_format = AudioFormat::Mp3;
            made.id
        }
    };
    for rule in d.url_rules.iter_mut().filter(|r| orphans.contains(&r.id)) {
        rule.profile_id = profile_id.clone();
    }
    for pattern in wanted {
        add_rule(d, pattern, pattern, RuleKind::Contains, &profile_id)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::store::{create_profile, migrate_legacy, repair, DEFAULT_PROFILE_ID};
    use serde_json::json;

    fn data() -> SettingsData {
        let mut d = repair(migrate_legacy(&json!({})));
        d.app.smart_mode = true;
        d
    }

    fn rule(id: &str, pattern: &str, kind: RuleKind, profile_id: &str, enabled: bool) -> UrlRule {
        UrlRule {
            id: id.to_string(),
            label: String::new(),
            pattern: pattern.to_string(),
            kind,
            profile_id: profile_id.to_string(),
            enabled,
        }
    }

    #[test]
    fn contains_is_case_insensitive_substring() {
        let r = rule("a", "MUSIC.youtube.com", RuleKind::Contains, DEFAULT_PROFILE_ID, true);
        assert!(rule_matches(&r, "https://music.youtube.com/watch?v=x", &"https://music.youtube.com/watch?v=x".to_lowercase()));
        assert!(!rule_matches(&r, "https://youtube.com/watch", &"https://youtube.com/watch".to_lowercase()));
    }

    #[test]
    fn regex_rule_matches_case_insensitively() {
        let r = rule("a", r"^https://(www\.)?soundcloud\.com/", RuleKind::Regex, DEFAULT_PROFILE_ID, true);
        assert!(rule_matches(&r, "HTTPS://SoundCloud.com/a", &"HTTPS://SoundCloud.com/a".to_lowercase()));
        assert!(!rule_matches(&r, "https://example.com/soundcloud.com/", &"https://example.com/soundcloud.com/".to_lowercase()));
    }

    #[test]
    fn first_enabled_rule_wins_and_disabled_is_ignored() {
        let mut d = data();
        let p1 = create_profile(&mut d, "P1", None).unwrap().id;
        let p2 = create_profile(&mut d, "P2", None).unwrap().id;
        let p3 = create_profile(&mut d, "P3", None).unwrap().id;
        d.url_rules = vec![
            rule("A", "example", RuleKind::Contains, &p1, false),
            rule("B", "example.com", RuleKind::Contains, &p2, true),
            rule("C", "example", RuleKind::Contains, &p3, true),
        ];
        let (r, p) = find_match(&d, "https://example.com/x", false).unwrap();
        assert_eq!((r.id.as_str(), p.id.as_str()), ("B", p2.as_str()));
    }

    #[test]
    fn rule_with_missing_profile_is_skipped() {
        let mut d = data();
        d.url_rules = vec![
            rule("gone", "example", RuleKind::Contains, "gone", true),
            rule("ok", "example", RuleKind::Contains, DEFAULT_PROFILE_ID, true),
        ];
        let (r, p) = find_match(&d, "https://example.com", false).unwrap();
        assert_eq!((r.id.as_str(), p.id.as_str()), ("ok", DEFAULT_PROFILE_ID));
    }

    #[test]
    fn a_stored_regex_that_does_not_compile_is_kept_and_never_matches() {
        let raw = json!([{"id": "c", "label": "Old", "pattern": "(", "kind": "regex", "profileId": "default", "enabled": true}]);
        let rules = parse_rules(Some(&raw));
        assert_eq!(rules.len(), 1, "kept, so the user can see, fix or delete it");
        let mut d = data();
        d.url_rules = rules;
        d.app.smart_mode = true;
        assert!(find_match(&d, "https://example.com/(", false).is_none());
    }

    #[test]
    fn a_stored_regex_that_does_not_compile_can_still_be_switched_off_and_relabeled() {
        let mut d = data();
        d.url_rules = vec![rule("bad", "(", RuleKind::Regex, DEFAULT_PROFILE_ID, true)];
        let off = update_rule(&mut d, "bad", &json!({"enabled": false, "label": "Old"})).unwrap();
        assert!(!off.enabled);
        assert_eq!(off.label, "Old");
        // A new pattern must still compile.
        assert_eq!(
            update_rule(&mut d, "bad", &json!({"pattern": "(("})),
            Err("This is not a valid regular expression.".to_string())
        );
    }

    #[test]
    fn a_stored_rule_with_a_non_bool_enabled_is_kept_off() {
        let raw = json!([
            {"id": "a", "pattern": "a.com", "profileId": "default", "enabled": "yes"},
            {"id": "b", "pattern": "b.com", "profileId": "default", "enabled": 1},
            {"id": "c", "pattern": "c.com", "profileId": "default"}
        ]);
        let enabled: Vec<bool> = parse_rules(Some(&raw)).iter().map(|r| r.enabled).collect();
        assert_eq!(enabled, vec![false, false, true], "missing = on (older files); anything but true/false = off");
    }

    #[test]
    fn stored_bad_regex_is_skipped() {
        let mut d = data();
        d.url_rules = vec![rule("bad", "(", RuleKind::Regex, DEFAULT_PROFILE_ID, true)];
        assert!(find_match(&d, "https://example.com/(", false).is_none());
    }

    #[test]
    fn switch_off_returns_none_unless_ignored() {
        let mut d = data();
        d.app.smart_mode = false;
        d.url_rules = vec![rule("a", "example", RuleKind::Contains, DEFAULT_PROFILE_ID, true)];
        assert!(find_match(&d, "https://example.com", false).is_none());
        assert!(find_match(&d, "https://example.com", true).is_some());
    }

    #[test]
    fn pathological_regex_matches_quickly() {
        let started = std::time::Instant::now();
        let r = rule("a", "(a+)+$", RuleKind::Regex, DEFAULT_PROFILE_ID, true);
        let text = "a".repeat(5000) + "!";
        assert!(!rule_matches(&r, &text, &text.to_lowercase()));
        assert!(started.elapsed() < std::time::Duration::from_secs(1), "{:?}", started.elapsed());
    }

    #[test]
    fn normalize_rule_text_limits() {
        assert_eq!(normalize_rule_text("", "   ", RuleKind::Contains), Err("The pattern is empty.".to_string()));
        assert_eq!(
            normalize_rule_text("", &"x".repeat(301), RuleKind::Contains),
            Err("The pattern is too long.".to_string())
        );
        assert!(normalize_rule_text("", &"x".repeat(300), RuleKind::Contains).is_ok());
        assert_eq!(normalize_rule_text(&"l".repeat(61), "x", RuleKind::Contains), Err("The label is too long.".to_string()));
        assert_eq!(
            normalize_rule_text("", "[", RuleKind::Regex),
            Err("This is not a valid regular expression.".to_string())
        );
        assert_eq!(
            normalize_rule_text("  Müzik ", "  [ ", RuleKind::Contains),
            Ok(("Müzik".to_string(), "[".to_string()))
        );
    }

    #[test]
    fn add_rule_limits_and_duplicates() {
        let mut d = data();
        assert_eq!(
            add_rule(&mut d, "", "x", RuleKind::Contains, "nope"),
            Err("profile not found".to_string())
        );
        let first = add_rule(&mut d, "Ses", "SoundCloud.com", RuleKind::Contains, DEFAULT_PROFILE_ID).unwrap();
        assert!(first.enabled && !first.id.is_empty());
        assert_eq!(
            add_rule(&mut d, "", "soundcloud.COM", RuleKind::Contains, DEFAULT_PROFILE_ID),
            Err("This pattern is already in the list.".to_string())
        );
        // Same text as a regex is a different rule.
        assert!(add_rule(&mut d, "", "soundcloud.com", RuleKind::Regex, DEFAULT_PROFILE_ID).is_ok());
        // Regex case is meaningful (\d is a digit, \D is not); only the exact text is a duplicate.
        assert!(add_rule(&mut d, "", r"/track/\d+", RuleKind::Regex, DEFAULT_PROFILE_ID).is_ok());
        assert!(add_rule(&mut d, "", r"/track/\D+", RuleKind::Regex, DEFAULT_PROFILE_ID).is_ok());
        assert_eq!(
            add_rule(&mut d, "", r"/track/\d+", RuleKind::Regex, DEFAULT_PROFILE_ID),
            Err("This pattern is already in the list.".to_string())
        );
        while d.url_rules.len() < MAX_URL_RULES {
            let n = d.url_rules.len();
            add_rule(&mut d, "", &format!("site{n}.com"), RuleKind::Contains, DEFAULT_PROFILE_ID).unwrap();
        }
        assert_eq!(
            add_rule(&mut d, "", "one-more.com", RuleKind::Contains, DEFAULT_PROFILE_ID),
            Err("There can be at most 100 rules; delete one first.".to_string())
        );
    }

    #[test]
    fn update_move_remove() {
        let mut d = data();
        let p = create_profile(&mut d, "P", None).unwrap().id;
        let a = add_rule(&mut d, "", "a.com", RuleKind::Contains, &p).unwrap();
        let b = add_rule(&mut d, "", "b.com", RuleKind::Contains, &p).unwrap();

        let updated = update_rule(&mut d, &a.id, &json!({"enabled": false, "profileId": "default"})).unwrap();
        assert_eq!((updated.enabled, updated.profile_id.as_str()), (false, DEFAULT_PROFILE_ID));
        assert_eq!(update_rule(&mut d, &a.id, &json!({"foo": 1})), Err("Unknown rule field: foo".to_string()));
        assert_eq!(update_rule(&mut d, "missing", &json!({"enabled": true})), Err("rule not found".to_string()));
        assert_eq!(
            update_rule(&mut d, &a.id, &json!({"profileId": "nope"})),
            Err("profile not found".to_string())
        );
        assert_eq!(
            update_rule(&mut d, &a.id, &json!({"pattern": "B.COM"})),
            Err("This pattern is already in the list.".to_string())
        );
        // A refused patch changes nothing (all or nothing).
        assert_eq!(
            update_rule(&mut d, &a.id, &json!({"label": "x", "kind": "regex", "pattern": "["})),
            Err("This is not a valid regular expression.".to_string())
        );
        assert_eq!(d.url_rules[0].label, "");

        move_rule(&mut d, &a.id, true).unwrap();
        assert_eq!(d.url_rules[0].id, a.id, "moving the first rule up is a no-op");
        move_rule(&mut d, &a.id, false).unwrap();
        assert_eq!((d.url_rules[0].id.as_str(), d.url_rules[1].id.as_str()), (b.id.as_str(), a.id.as_str()));
        move_rule(&mut d, &a.id, false).unwrap();
        assert_eq!(d.url_rules[1].id, a.id, "moving the last rule down is a no-op");

        remove_rule(&mut d, &a.id).unwrap();
        assert_eq!(d.url_rules.len(), 1);
        assert_eq!(remove_rule(&mut d, &a.id), Err("rule not found".to_string()));
        assert_eq!(move_rule(&mut d, "missing", true), Err("rule not found".to_string()));
    }

    fn profile_named<'a>(d: &'a SettingsData, name: &str) -> Option<&'a Profile> {
        d.profiles.iter().find(|p| p.name == name)
    }

    #[test]
    fn music_preset_creates_profile_and_three_rules() {
        use crate::settings::model::AudioFormat;
        let mut d = data();
        let before = d.profiles.len();
        add_music_preset(&mut d, "Müzik").unwrap();
        assert_eq!(d.profiles.len(), before + 1);
        let music = profile_named(&d, "Müzik").expect("a Müzik profile");
        assert!(music.settings.audio_only);
        assert_eq!(music.settings.audio_format, AudioFormat::Mp3);
        assert_eq!(d.url_rules.len(), 3);
        for (r, p) in d.url_rules.iter().zip(MUSIC_PRESET_PATTERNS) {
            assert_eq!((r.pattern.as_str(), r.label.as_str(), r.kind, r.enabled), (p, p, RuleKind::Contains, true));
            assert_eq!(r.profile_id, music.id);
        }
    }

    #[test]
    fn music_preset_reuses_existing_profile_by_name() {
        let mut d = data();
        let mine = create_profile(&mut d, "müzik", None).unwrap();
        let count = d.profiles.len();
        add_music_preset(&mut d, "Müzik").unwrap();
        assert_eq!(d.profiles.len(), count);
        let kept = d.profiles.iter().find(|p| p.id == mine.id).unwrap();
        assert_eq!(kept, &mine, "the user's profile is not touched");
        assert!(d.url_rules.iter().all(|r| r.profile_id == mine.id));
        assert_eq!(d.url_rules.len(), 3);
    }

    #[test]
    fn music_preset_skips_existing_patterns() {
        let mut d = data();
        add_rule(&mut d, "", "SoundCloud.com", RuleKind::Contains, DEFAULT_PROFILE_ID).unwrap();
        add_music_preset(&mut d, "Müzik").unwrap();
        assert_eq!(d.url_rules.len(), 3);
        let profiles = d.profiles.len();
        add_music_preset(&mut d, "Müzik").unwrap();
        assert_eq!((d.url_rules.len(), d.profiles.len()), (3, profiles));
    }

    #[test]
    fn music_preset_rebinds_its_rules_whose_profile_is_gone() {
        use crate::settings::store::delete_profile;
        let mut d = data();
        add_rule(&mut d, "", "example.com", RuleKind::Contains, DEFAULT_PROFILE_ID).unwrap();
        add_music_preset(&mut d, "Müzik").unwrap();
        let old = profile_named(&d, "Müzik").unwrap().id.clone();
        delete_profile(&mut d, &old).unwrap();
        // Someone else's orphan rule is not the preset's to take.
        let mine = add_rule(&mut d, "", "other.com", RuleKind::Contains, DEFAULT_PROFILE_ID).unwrap();
        d.url_rules.iter_mut().find(|r| r.id == mine.id).unwrap().profile_id = "gone".to_string();
        add_music_preset(&mut d, "Müzik").unwrap();
        let music = profile_named(&d, "Müzik").expect("the Müzik profile is made again");
        assert_eq!(d.url_rules.len(), 5);
        for r in d.url_rules.iter().filter(|r| MUSIC_PRESET_PATTERNS.contains(&r.pattern.as_str())) {
            assert_eq!(r.profile_id, music.id);
        }
        assert_eq!(d.url_rules.iter().find(|r| r.pattern == "example.com").unwrap().profile_id, DEFAULT_PROFILE_ID);
        assert_eq!(d.url_rules.iter().find(|r| r.id == mine.id).unwrap().profile_id, "gone");
    }

    #[test]
    fn music_preset_is_all_or_nothing() {
        use crate::settings::store::{profile_limit_error, MAX_PROFILES};
        let mut d = data();
        for n in 0..99 {
            add_rule(&mut d, "", &format!("site{n}.com"), RuleKind::Contains, DEFAULT_PROFILE_ID).unwrap();
        }
        let before = d.clone();
        assert_eq!(add_music_preset(&mut d, "Müzik"), Err("There can be at most 100 rules; delete one first.".to_string()));
        assert_eq!(d, before);

        let mut d = data();
        while d.profiles.len() < MAX_PROFILES {
            let n = d.profiles.len();
            create_profile(&mut d, &format!("P{n}"), None).unwrap();
        }
        let before = d.clone();
        assert_eq!(add_music_preset(&mut d, "Müzik"), Err(profile_limit_error()));
        assert_eq!(d, before);
    }

    #[test]
    fn a_rule_whose_profile_is_gone_can_still_be_switched_off_and_edited() {
        let mut d = data();
        let p = create_profile(&mut d, "P", None).unwrap().id;
        let r = add_rule(&mut d, "", "a.com", RuleKind::Contains, &p).unwrap();
        crate::settings::store::delete_profile(&mut d, &p).unwrap();
        assert!(!update_rule(&mut d, &r.id, &json!({"enabled": false})).unwrap().enabled);
        assert_eq!(update_rule(&mut d, &r.id, &json!({"label": "x"})).unwrap().label, "x");
        // Binding it to a profile that does not exist is still refused.
        assert_eq!(update_rule(&mut d, &r.id, &json!({"profileId": "nope"})), Err("profile not found".to_string()));
        assert_eq!(update_rule(&mut d, &r.id, &json!({"profileId": DEFAULT_PROFILE_ID})).unwrap().profile_id, DEFAULT_PROFILE_ID);
    }

    #[test]
    fn a_regex_over_the_size_limit_is_refused() {
        // Valid syntax that compiles with a larger limit, but Unicode \w repeated this often is
        // far past the 256 KiB limit.
        let pattern = r"\w{50}";
        assert!(RegexBuilder::new(pattern).size_limit(64 << 20).build().is_ok(), "the pattern itself is valid");
        assert_eq!(
            normalize_rule_text("", pattern, RuleKind::Regex),
            Err("This regular expression is too complex.".to_string())
        );
    }

    /// The bound test empties the shared cache; the two cache tests must not interleave.
    static CACHE_TEST_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn a_regex_is_compiled_once_per_pattern_for_load_and_match() {
        let _serial = CACHE_TEST_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let pattern = r"^https://cache-test-once\.example/";
        assert!(!regex_is_cached(pattern));
        // Loading (normalize) compiles it; matching reuses the same compiled program.
        assert!(normalize_rule_text("", pattern, RuleKind::Regex).is_ok());
        assert!(regex_is_cached(pattern));
        let r = rule("a", pattern, RuleKind::Regex, DEFAULT_PROFILE_ID, true);
        assert!(rule_matches(&r, "https://cache-test-once.example/x", "https://cache-test-once.example/x"));
        // A pattern that does not compile is remembered too (no retry on every match).
        assert!(build_regex("(cache-test-bad").is_none());
        assert!(regex_is_cached("(cache-test-bad"));
    }

    #[test]
    fn the_regex_cache_stays_bounded() {
        let _serial = CACHE_TEST_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        for i in 0..REGEX_CACHE_MAX + 20 {
            build_regex(&format!("cache-test-bound-{i}"));
        }
        assert!(regex_cache_len() <= REGEX_CACHE_MAX);
    }

    #[test]
    fn parse_rules_keeps_valid_items_only() {
        let raw = json!([
            {"id": "a", "label": "", "pattern": " x ", "kind": "contains", "profileId": "default", "enabled": true},
            5,
            {"id": "b"},
            {"id": "a", "pattern": "dup", "kind": "contains", "profileId": "default", "enabled": true},
            {"id": "d", "pattern": "y", "kind": "weird", "profileId": "default", "enabled": true}
        ]);
        let rules = parse_rules(Some(&raw));
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].pattern, "x");
        assert!(parse_rules(None).is_empty());
        assert!(parse_rules(Some(&json!("nope"))).is_empty());

        let many: Vec<_> = (0..120)
            .map(|n| json!({"id": format!("r{n}"), "pattern": format!("s{n}"), "kind": "contains", "profileId": "default", "enabled": true}))
            .collect();
        assert_eq!(parse_rules(Some(&json!(many))).len(), MAX_URL_RULES);
    }
}
