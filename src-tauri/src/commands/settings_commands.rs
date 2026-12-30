// Ayarlar ekranı commands. Every command reads, changes and writes store.json under one
// `SettingsLock`, so two quick changes in a row can never overwrite each other.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use super::ensure_object;
use crate::download::args_builder::DEFAULT_ARCHIVE_FILE_NAME;
use crate::download::manager::DownloadManagerHandle;
use crate::security::download_policy::validate_picked_file;
use crate::services::store_service::StoreService;
use crate::settings::model::{apply_app_patch, apply_profile_patch, validate_secret, AppSettings, Profile, ProfileSettings};
use crate::settings::secrets::{proxy_display, ProfileSecretsView, SecretField, SecretState, Secrets};
use crate::settings::store::{self, load_or_migrate, read_settings, save, SettingsData};
use crate::settings::transfer::{apply_import, export_document, parse_import_counted, plan_import, ImportFile, MAX_IMPORT_BYTES};
use crate::settings::url_rules::{self, RuleKind, UrlRule};
use crate::commands::danger_commands::{ask_native, confirm_text, ConfirmGate, ConfirmText, DangerOutcome, DangerPick, ANOTHER_OPEN};
use crate::settings::danger::DangerField;
use crate::settings::model::set_danger_field;

/// Serializes every read-change-write of the settings.
#[derive(Default)]
pub struct SettingsLock(pub tokio::sync::Mutex<()>);

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SettingsDefaults {
    pub profile: ProfileSettings,
    pub app: AppSettings,
}

/// What the UI gets: the settings plus the default values (for "changed from default" checks),
/// and per profile only the state of its secrets (never a password).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    #[serde(flatten)]
    pub data: SettingsData,
    pub defaults: SettingsDefaults,
    pub secrets: HashMap<String, ProfileSecretsView>,
    pub secrets_lost: bool,
}

/// The profile secrets (secrets.json). Always taken after `SettingsLock` when both are needed, and
/// never held across an `await`.
pub struct SecretsState(pub Mutex<Secrets>);

impl SecretsState {
    pub fn get(&self) -> std::sync::MutexGuard<'_, Secrets> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

pub fn secrets_path(store: &StoreService) -> PathBuf {
    store.store_path().with_file_name("secrets.json")
}

/// Startup: loads secrets.json, moves the plain secrets an older ArcFall kept in store.json, and
/// drops the secrets of profiles that no longer exist. Runs before anything else saves the
/// settings (a settings save would otherwise write the profiles without the plain values).
pub fn open_secrets(store: &StoreService) -> Secrets {
    let (mut secrets, _) = Secrets::load(secrets_path(store));
    let _write = store.write_lock();
    let mut root = ensure_object(store.read());
    match store::migrate_plain_secrets(&mut root, &mut secrets) {
        Ok(true) => {
            if let Err(err) = store.write(&root) {
                log::warn!("Could not save the settings after moving the secrets: {err}");
            }
        }
        Ok(false) => {}
        Err(err) => log::warn!("The stored secrets could not be moved yet: {err}"),
    }
    // Pruning trusts the profile list only when the settings were really read: an unreadable
    // store.json would otherwise take the secrets of every profile but Default with it.
    if store::has_readable_settings(&root) {
        let data = load_or_migrate(&root).0;
        let ids: Vec<&str> = data.profiles.iter().map(|p| p.id.as_str()).collect();
        if let Err(err) = secrets.retain_profiles(&ids) {
            log::warn!("Could not drop the secrets of deleted profiles: {err}");
        }
    } else {
        log::warn!("The settings could not be read; the saved secrets are kept as they are.");
    }
    secrets
}

/// `root` is the stored settings: a video password or proxy still plain there (the move to
/// secrets.json failed) is shown as saved too, since downloads use it.
fn view_of(root: &Value, data: SettingsData, secrets: &SecretsState) -> SettingsView {
    let secrets = secrets.get();
    let mut shown = secrets.view();
    for profile in &data.profiles {
        for field in [SecretField::VideoPassword, SecretField::Proxy] {
            if secrets.has(&profile.id, field) {
                continue;
            }
            let Some(plain) = store::plain_secret(root, &profile.id, field) else { continue };
            let entry = shown.entry(profile.id.clone()).or_insert_with(ProfileSecretsView::empty);
            match field {
                SecretField::Proxy => {
                    entry.proxy = SecretState::Saved;
                    entry.proxy_display = proxy_display(&plain);
                }
                _ => entry.video_password = SecretState::Saved,
            }
        }
    }
    SettingsView {
        data,
        defaults: SettingsDefaults { profile: ProfileSettings::default(), app: AppSettings::default() },
        secrets: shown,
        secrets_lost: secrets.lost(),
    }
}

/// Retries moving plain secrets left in store.json (the startup move failed) into secrets.json;
/// `root` loses them only once secrets.json has them. Returns whether `root` changed.
fn move_plain_secrets(root: &mut Value, secrets: &SecretsState) -> bool {
    match store::migrate_plain_secrets(root, &mut secrets.get()) {
        Ok(changed) => changed,
        Err(err) => {
            log::warn!("The stored secrets could not be moved yet: {err}");
            false
        }
    }
}

/// `save`, plus a backup file of a stored value it is about to replace in a lossy way.
fn save_keeping_old(store: &StoreService, root: &mut Value, data: &SettingsData) {
    if let Some(old) = save(root, data) {
        let text = serde_json::to_string_pretty(&old).unwrap_or_default();
        store.keep_backup("settings", &text);
    }
}

/// Runs `change` on the current settings under the lock and saves the result when it succeeds.
async fn modify<T>(
    store: &StoreService,
    lock: &SettingsLock,
    change: impl FnOnce(&StoreService, &mut Value, &mut SettingsData) -> Result<T, String>,
) -> Result<T, String> {
    modify_then(store, lock, change, |_, _| {}).await
}

/// `modify`, then `after` with the result and the saved settings, still under the lock and only
/// once store.json was written (the secrets of a created or deleted profile follow it).
async fn modify_then<T>(
    store: &StoreService,
    lock: &SettingsLock,
    change: impl FnOnce(&StoreService, &mut Value, &mut SettingsData) -> Result<T, String>,
    after: impl FnOnce(&mut T, &SettingsData),
) -> Result<T, String> {
    let _guard = lock.0.lock().await;
    let _write = store.write_lock();
    let mut root = ensure_object(store.read());
    let (mut data, _) = load_or_migrate(&root);
    let mut result = change(store, &mut root, &mut data)?;
    save_keeping_old(store, &mut root, &data);
    store.write(&root).map_err(|err| format!("Could not save the settings: {err}"))?;
    after(&mut result, &data);
    Ok(result)
}

/// `modify` for a change that only edits the settings data and answers with the new view.
pub(crate) async fn modify_view(
    store: &StoreService,
    lock: &SettingsLock,
    secrets: &SecretsState,
    change: impl FnOnce(&mut SettingsData) -> Result<(), String>,
) -> Result<SettingsView, String> {
    modify(store, lock, |_, root, data| {
        change(data)?;
        Ok(view_of(root, data.clone(), secrets))
    })
    .await
}

pub async fn settings_get_impl(store: &Arc<StoreService>, lock: &SettingsLock, secrets: &SecretsState) -> SettingsView {
    let _guard = lock.0.lock().await;
    let data = resolved_settings(store).await;
    view_of(&store.read(), data, secrets)
}

/// The settings as the screen shows them (`read_settings_view`), read on a blocking thread:
/// waiting for the store lock and checking every profile's folder can block (a folder on a
/// sleeping network drive). The caller holds `SettingsLock`.
async fn resolved_settings(store: &Arc<StoreService>) -> SettingsData {
    let store = Arc::clone(store);
    tokio::task::spawn_blocking(move || read_settings_view(&store))
        .await
        .unwrap_or_else(|err| std::panic::resume_unwind(err.into_panic()))
}

/// `settings_get` under the settings lock: reads, repairs and saves the settings, and resolves
/// each profile's folder for the view.
fn read_settings_view(store: &StoreService) -> SettingsData {
    let _write = store.write_lock();
    let mut root = ensure_object(store.read());
    let before = root.clone();
    let (data, _) = load_or_migrate(&root);
    // The resolved folder (or the fallback) goes only into the view. Stored values stay as they
    // are: a folder on an unplugged drive comes back when the drive does, and `None` keeps
    // meaning "the default folder".
    let mut shown = data.clone();
    for profile in &mut shown.profiles {
        let resolved = store.resolve_output_dir(&mut root, profile.settings.output_dir.as_deref());
        if resolved.is_some() {
            profile.settings.output_dir = resolved;
        }
    }
    save_keeping_old(store, &mut root, &data);
    if root != before {
        if let Err(err) = store.write(&root) {
            log::warn!("Could not save the settings: {err}");
        }
    }
    shown
}

pub async fn update_profile_impl(store: &StoreService, lock: &SettingsLock, id: &str, patch: &Value) -> Result<Profile, String> {
    update_profile_checked_impl(store, lock, id, patch, |_| Ok(())).await
}

/// `update_profile_impl` that saves only when `accept` agrees with the patched settings; the
/// check runs under the same lock as the write, so no other change slips in between.
pub async fn update_profile_checked_impl(
    store: &StoreService,
    lock: &SettingsLock,
    id: &str,
    patch: &Value,
    accept: impl FnOnce(&ProfileSettings) -> Result<(), String>,
) -> Result<Profile, String> {
    modify(store, lock, |_, _, data| {
        let profile = store::profile_mut(data, id)?;
        let next = apply_profile_patch(&profile.settings, patch)?;
        accept(&next)?;
        profile.settings = next;
        Ok(profile.clone())
    })
    .await
}

/// Same rule as `store:setOutputDir`: only a folder just picked in the native dialog, or the
/// profile's current folder, is accepted.
pub async fn set_output_dir_impl(store: &StoreService, lock: &SettingsLock, id: &str, path: &str) -> Result<Profile, String> {
    modify(store, lock, |store, root, data| {
        let resolved = store.assert_allowed_output_dir_candidate(path)?.to_string_lossy().to_string();
        let profile = store::profile_mut(data, id)?;
        let unchanged = profile
            .settings
            .output_dir
            .as_deref()
            .is_some_and(|current| StoreService::is_same_resolved_path(&resolved, current));
        if !unchanged && !store.consume_trusted_output_selection(&resolved) {
            log::warn!("Blocked profile output dir: path_not_from_dialog_selection");
            return Err("path_not_from_dialog_selection".to_string());
        }
        profile.settings.output_dir = Some(resolved.clone());
        let profile = profile.clone();
        store.remember_allowed_output_dir(root, &resolved);
        Ok(profile)
    })
    .await
}

/// A followed channel's own folder: one inside the allowed roots, or one just picked in the
/// native dialog, which is then remembered like a profile folder (so every later start of the
/// channel's videos passes the allowed-roots check).
pub async fn accept_follow_folder_impl(
    store: &StoreService,
    lock: &SettingsLock,
    path: &str,
    downloads_dir: &Path,
    home: Option<&Path>,
) -> Result<(), String> {
    let roots = store.collect_allowed_roots(downloads_dir);
    if crate::security::download_policy::validate_output_dir(path, &roots, store.sensitive_output_directories(), home).is_ok() {
        return Ok(());
    }
    modify(store, lock, |store, root, _| {
        let resolved = store.assert_allowed_output_dir_candidate(path)?.to_string_lossy().to_string();
        if !store.consume_trusted_output_selection(&resolved) {
            log::warn!("Blocked follow folder: path_not_from_dialog_selection");
            return Err("path_not_from_dialog_selection".to_string());
        }
        store.remember_allowed_output_dir(root, &resolved);
        Ok(())
    })
    .await
}

/// The profile settings that hold a file picked in the native dialog.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ProfileFile {
    CookieFile,
    ArchiveFile,
}

/// Sets (`Some`) or clears (`None`) a profile's cookie or archive file. Only `profile_pick_file`
/// passes a path, straight from the native dialog; it must pass the picked-file rule
/// (`validate_picked_file`) and is never added to the allowed output folders.
pub async fn set_profile_file_impl(
    store: &StoreService,
    lock: &SettingsLock,
    id: &str,
    which: ProfileFile,
    path: Option<&str>,
    home_dir: Option<&Path>,
) -> Result<Profile, String> {
    let value = match path {
        Some(p) => Some(validate_picked_file(p, store.sensitive_output_directories(), home_dir)?.to_string_lossy().into_owned()),
        None => None,
    };
    modify(store, lock, |_, _, data| {
        let profile = store::profile_mut(data, id)?;
        match which {
            ProfileFile::CookieFile => profile.settings.cookie_file = value,
            ProfileFile::ArchiveFile => profile.settings.archive_file = value,
        }
        Ok(profile.clone())
    })
    .await
}

/// A new profile copied from `copy_from` or else the active profile, with that profile's secrets.
pub async fn create_profile_impl(
    store: &StoreService,
    lock: &SettingsLock,
    secrets: &SecretsState,
    name: &str,
    copy_from: Option<&str>,
) -> Result<Profile, String> {
    let (profile, _) = modify_then(
        store,
        lock,
        |_, root, data| {
            // A plain value left in store.json moves first, so the copy gets it too.
            move_plain_secrets(root, secrets);
            let source = copy_from.unwrap_or(&data.active_profile_id).to_string();
            store::create_profile(data, name, copy_from).map(|p| (p, source))
        },
        |(profile, source), _| {
            // The profile stands without them; the user enters them again.
            if let Err(err) = secrets.get().copy_profile(source, &profile.id) {
                log::warn!("Could not copy the secrets to the new profile: {err}");
            }
        },
    )
    .await?;
    Ok(profile)
}

pub async fn rename_profile_impl(store: &StoreService, lock: &SettingsLock, id: &str, name: &str) -> Result<Profile, String> {
    modify(store, lock, |_, _, data| store::rename_profile(data, id, name)).await
}

pub async fn delete_profile_impl(store: &StoreService, lock: &SettingsLock, secrets: &SecretsState, id: &str) -> Result<SettingsView, String> {
    let data = modify_then(
        store,
        lock,
        |_, _, data| {
            store::delete_profile(data, id)?;
            Ok(data.clone())
        },
        // Once the settings were saved, under the same lock as the write; a failure leaves an
        // orphan the next start drops.
        |_, _| {
            if let Err(err) = secrets.get().remove_profile(id) {
                log::warn!("Could not remove the secrets of the deleted profile: {err}");
            }
        },
    )
    .await?;
    Ok(view_of(&store.read(), data, secrets))
}

/// Stores (an empty value clears) one secret of a profile. The webview writes secrets only here.
pub async fn set_secret_impl(
    store: &StoreService,
    lock: &SettingsLock,
    secrets: &SecretsState,
    id: &str,
    field: SecretField,
    value: &str,
) -> Result<SettingsView, String> {
    let _guard = lock.0.lock().await;
    let data = read_settings(store);
    if !data.profiles.iter().any(|p| p.id == id) {
        return Err("Unknown profile.".to_string());
    }
    let valid = validate_secret(field, value)?;
    {
        // A plain value left in store.json moves first, so Change replaces it and Clear clears it
        // instead of downloads falling back on it.
        let _write = store.write_lock();
        let mut root = ensure_object(store.read());
        if move_plain_secrets(&mut root, secrets) {
            store.write(&root).map_err(|err| format!("Could not save the settings: {err}"))?;
        }
    }
    secrets.get().set(id, field, &valid)?;
    Ok(view_of(&store.read(), data, secrets))
}

pub async fn dismiss_secrets_lost_impl(store: &StoreService, lock: &SettingsLock, secrets: &SecretsState) -> Result<SettingsView, String> {
    let _guard = lock.0.lock().await;
    secrets.get().dismiss_lost()?;
    Ok(view_of(&store.read(), read_settings(store), secrets))
}

pub async fn set_active_impl(store: &StoreService, lock: &SettingsLock, id: &str) -> Result<(), String> {
    modify(store, lock, |_, _, data| store::set_active(data, id)).await
}

pub async fn update_app_impl(store: &StoreService, lock: &SettingsLock, patch: &Value) -> Result<AppSettings, String> {
    modify(store, lock, |_, _, data| {
        data.app = apply_app_patch(&data.app, patch)?;
        Ok(data.app.clone())
    })
    .await
}

// ---- Smart Mode URL rules -------------------------------------------------------------------

/// What the main screen chip and the Settings test field show for a link.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UrlRuleMatch {
    pub rule_id: String,
    pub label: String,
    /// Shown when the label is empty.
    pub pattern: String,
    pub profile_id: String,
    pub profile_name: String,
}

/// Read-only (no lock): the answer for one link with the stored rules. While Smart Mode is off it
/// is `None` unless `ignore_switch`.
pub fn url_rule_match_impl(store: &StoreService, url: &str, ignore_switch: bool) -> Option<UrlRuleMatch> {
    let d = read_settings(store);
    url_rules::find_match(&d, url, ignore_switch).map(|(rule, profile)| UrlRuleMatch {
        rule_id: rule.id.clone(),
        label: rule.label.clone(),
        pattern: rule.pattern.clone(),
        profile_id: profile.id.clone(),
        profile_name: profile.name.clone(),
    })
}

pub async fn url_rule_add_impl(
    store: &StoreService,
    lock: &SettingsLock,
    label: &str,
    pattern: &str,
    kind: RuleKind,
    profile_id: &str,
) -> Result<UrlRule, String> {
    modify(store, lock, |_, _, data| url_rules::add_rule(data, label, pattern, kind, profile_id)).await
}

pub async fn url_rule_update_impl(store: &StoreService, lock: &SettingsLock, id: &str, patch: &Value) -> Result<UrlRule, String> {
    modify(store, lock, |_, _, data| url_rules::update_rule(data, id, patch)).await
}

pub async fn url_rule_remove_impl(store: &StoreService, lock: &SettingsLock, secrets: &SecretsState, id: &str) -> Result<SettingsView, String> {
    modify(store, lock, |_, root, data| {
        url_rules::remove_rule(data, id)?;
        Ok(view_of(root, data.clone(), secrets))
    })
    .await
}

pub async fn url_rule_move_impl(store: &StoreService, lock: &SettingsLock, secrets: &SecretsState, id: &str, up: bool) -> Result<SettingsView, String> {
    modify(store, lock, |_, root, data| {
        url_rules::move_rule(data, id, up)?;
        Ok(view_of(root, data.clone(), secrets))
    })
    .await
}

pub async fn add_music_preset_impl(store: &StoreService, lock: &SettingsLock, secrets: &SecretsState, profile_name: &str) -> Result<SettingsView, String> {
    modify(store, lock, |_, root, data| {
        url_rules::add_music_preset(data, profile_name)?;
        Ok(view_of(root, data.clone(), secrets))
    })
    .await
}

// ---- Export / import ------------------------------------------------------------------------

/// How long a picked import file waits for the user's confirmation.
pub const IMPORT_TTL: Duration = Duration::from_secs(600);
pub const EXPORT_FILE_NAME: &str = "arcfall-profilleri.json";

struct PendingImport {
    token: String,
    file: ImportFile,
    created: Instant,
}

/// The one import waiting for confirmation; a newer pick replaces it.
#[derive(Default)]
pub struct PendingImports(Mutex<Option<PendingImport>>);

impl PendingImports {
    fn put(&self, file: ImportFile, now: Instant) -> String {
        let token = uuid::Uuid::new_v4().to_string();
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(PendingImport { token: token.clone(), file, created: now });
        token
    }

    /// Single use: the matching import is taken out whether or not it has expired. A wrong token
    /// leaves the waiting import alone.
    fn take_pending(&self, token: &str, now: Instant) -> Result<PendingImport, String> {
        let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if slot.as_ref().map(|p| p.token.as_str()) != Some(token) {
            return Err("This import is no longer waiting; pick the file again.".to_string());
        }
        let pending = slot.take().expect("checked above");
        if now.saturating_duration_since(pending.created) > IMPORT_TTL {
            return Err("This import waited too long; pick the file again.".to_string());
        }
        Ok(pending)
    }

    /// Puts a taken import back after its save failed, unless a newer pick has taken the slot.
    fn put_back(&self, pending: PendingImport) {
        let mut slot = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_none() {
            *slot = Some(pending);
        }
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreviewProfile {
    pub name: String,
    pub final_name: String,
    pub dropped_fields: usize,
    /// The file's dangerous values (Ayarlar 3b-2): shown whole, imported only when ticked and
    /// confirmed in Rust's own window.
    pub danger: Vec<DangerItem>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DangerItem {
    pub field: DangerField,
    pub value: Value,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview {
    pub token: String,
    pub profiles: Vec<ImportPreviewProfile>,
    /// Profiles in the file left out for an unusable name.
    pub skipped: usize,
    /// Smart Mode rules that will be added.
    pub rules: usize,
    /// Of those, rules whose profile exists neither in the file nor here: they come in switched off.
    pub rules_without_profile: usize,
    /// Rules left out: unreadable, already in the list, or over the rule limit.
    pub rules_skipped: usize,
}

/// The file text for the chosen profiles, in their stored order.
pub fn export_text(d: &SettingsData, ids: &[String]) -> Result<String, String> {
    if ids.is_empty() {
        return Err("Choose at least one profile to export.".to_string());
    }
    if let Some(unknown) = ids.iter().find(|id| !d.profiles.iter().any(|p| &p.id == *id)) {
        log::warn!("profiles_export: unknown profile id {unknown}");
        return Err("profile not found".to_string());
    }
    let chosen: Vec<Profile> = d.profiles.iter().filter(|p| ids.contains(&p.id)).cloned().collect();
    Ok(serde_json::to_string_pretty(&export_document(&chosen, &d.url_rules)).expect("a JSON value always serializes"))
}

/// Reads at most one byte past the limit, so a huge file never reaches memory, also one that
/// grows between a size check and the read.
pub fn read_import_file(path: &Path) -> Result<String, String> {
    use std::io::Read;
    let file = std::fs::File::open(path).map_err(|err| format!("Could not open the file: {err}"))?;
    let mut bytes = Vec::new();
    file.take(MAX_IMPORT_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|err| format!("Could not read the file: {err}"))?;
    if bytes.len() as u64 > MAX_IMPORT_BYTES {
        return Err("The file is too large to be an ArcFall profile file.".to_string());
    }
    String::from_utf8(bytes).map_err(|_| "This is not an ArcFall profile file.".to_string())
}

pub fn preview_import_impl(store: &StoreService, pending: &PendingImports, text: &str, now: Instant) -> Result<ImportPreview, String> {
    let file = parse_import_counted(text)?;
    let current = read_settings(store);
    if current.profiles.len() + file.profiles.len() > store::MAX_PROFILES {
        return Err(store::profile_limit_error());
    }
    let profiles = plan_import(&current, &file.profiles)
        .into_iter()
        .zip(&file.profiles)
        .map(|((name, final_name), item)| ImportPreviewProfile {
            name,
            final_name,
            dropped_fields: item.dropped_fields,
            danger: item.danger.iter().map(|(field, value)| DangerItem { field: *field, value: value.clone() }).collect(),
        })
        .collect();
    // The rule counts come from a dry run of the real import on a copy.
    let counts = apply_import(&mut current.clone(), &file);
    let (skipped, rules_skipped) = (file.skipped, file.rules_skipped + counts.skipped);
    Ok(ImportPreview {
        token: pending.put(file, now),
        profiles,
        skipped,
        rules: counts.added,
        rules_without_profile: counts.without_profile,
        rules_skipped,
    })
}

/// Adds the waiting profiles. They download to the Default profile's folder, and their names are
/// made unique again against the profiles as they are now. Dangerous values come in only when
/// ticked (`picks`) and confirmed once in Rust's window; Cancel keeps the import waiting.
#[allow(clippy::too_many_arguments)]
pub async fn confirm_import_impl<F, Fut>(
    store: &StoreService,
    lock: &SettingsLock,
    secrets: &SecretsState,
    gate: &ConfirmGate,
    pending: &PendingImports,
    token: &str,
    picks: &[DangerPick],
    now: Instant,
    ask: F,
) -> Result<DangerOutcome, String>
where
    F: FnOnce(ConfirmText) -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    let taken = pending.take_pending(token, now)?;
    let mut file = taken.file.clone();
    // The dialog names each profile as it will be called: two of one name in a file differ.
    let final_names: Vec<String> = plan_import(&read_settings(store), &file.profiles).into_iter().map(|(_, n)| n).collect();
    let mut chosen = Vec::with_capacity(picks.len());
    for pick in picks {
        let found = file.profiles.get(pick.profile).and_then(|p| {
            p.danger.iter().find(|(field, _)| *field == pick.field).map(|(_, value)| (final_names[pick.profile].clone(), value.clone()))
        });
        let Some((name, value)) = found else {
            pending.put_back(taken);
            return Err("This import does not have that setting.".to_string());
        };
        if !chosen.iter().any(|(_, (n, f, _))| *n == pick.profile && *f == pick.field) {
            chosen.push((name, (pick.profile, pick.field, value)));
        }
    }
    if !chosen.is_empty() {
        let Some(_guard) = gate.try_open() else {
            pending.put_back(taken);
            return Err(ANOTHER_OPEN.to_string());
        };
        let items: Vec<_> = chosen.iter().map(|(name, (_, field, value))| (name.clone(), *field, value.clone())).collect();
        let opened = Instant::now();
        if !ask(confirm_text(&read_settings(store).app.language, &items)).await {
            // The preview stays on screen: its time starts again when the dialog closes, so a
            // dialog left open does not make the retry "wait too long".
            let mut taken = taken;
            taken.created = now + opened.elapsed();
            pending.put_back(taken);
            return Ok(DangerOutcome::Cancelled);
        }
    }
    for (_, (index, field, value)) in &chosen {
        set_danger_field(&mut file.profiles[*index].settings, *field, value);
    }
    let result = modify(store, lock, |_, root, data| {
        // Profiles may have been added since the preview.
        if data.profiles.len() + file.profiles.len() > store::MAX_PROFILES {
            return Err(store::profile_limit_error());
        }
        apply_import(data, &file);
        Ok(view_of(root, data.clone(), secrets))
    })
    .await;
    // P12: a failed save keeps the import waiting, so "Import" can simply be pressed again.
    if result.is_err() {
        pending.put_back(taken);
    }
    result.map(|view| DangerOutcome::Saved { view: Box::new(view) })
}

// ---- Tauri commands -------------------------------------------------------------------------

#[tauri::command]
pub async fn url_rule_add(
    label: String,
    pattern: String,
    kind: RuleKind,
    profile_id: String,
    store: State<'_, Arc<StoreService>>,
    lock: State<'_, SettingsLock>,
) -> Result<UrlRule, String> {
    url_rule_add_impl(&store, &lock, &label, &pattern, kind, &profile_id).await
}

#[tauri::command]
pub async fn url_rule_update(
    id: String,
    patch: Value,
    store: State<'_, Arc<StoreService>>,
    lock: State<'_, SettingsLock>,
) -> Result<UrlRule, String> {
    url_rule_update_impl(&store, &lock, &id, &patch).await
}

#[tauri::command]
pub async fn url_rule_remove(id: String, store: State<'_, Arc<StoreService>>, lock: State<'_, SettingsLock>,
    secrets: State<'_, SecretsState>) -> Result<SettingsView, String> {
    url_rule_remove_impl(&store, &lock, &secrets, &id).await
}

#[tauri::command]
pub async fn url_rule_move(
    id: String,
    up: bool,
    store: State<'_, Arc<StoreService>>,
    lock: State<'_, SettingsLock>,
    secrets: State<'_, SecretsState>,
) -> Result<SettingsView, String> {
    url_rule_move_impl(&store, &lock, &secrets, &id, up).await
}

#[tauri::command]
pub async fn url_rules_add_music_preset(
    profile_name: String,
    store: State<'_, Arc<StoreService>>,
    lock: State<'_, SettingsLock>,
    secrets: State<'_, SecretsState>,
) -> Result<SettingsView, String> {
    add_music_preset_impl(&store, &lock, &secrets, &profile_name).await
}

/// Reading the store file (and compiling regex rules the first time) touches the disk and the CPU,
/// so this runs off the async workers. It takes no lock: a write replaces the file in one step.
#[tauri::command]
pub async fn url_rule_match(url: String, ignore_switch: bool, store: State<'_, Arc<StoreService>>) -> Result<Option<UrlRuleMatch>, String> {
    let store = Arc::clone(&store);
    tokio::task::spawn_blocking(move || url_rule_match_impl(&store, &url, ignore_switch))
        .await
        .map_err(|err| format!("Could not check the link: {err}"))
}

#[tauri::command]
pub async fn settings_get(store: State<'_, Arc<StoreService>>, lock: State<'_, SettingsLock>,
    secrets: State<'_, SecretsState>) -> Result<SettingsView, String> {
    Ok(settings_get_impl(&store, &lock, &secrets).await)
}

#[tauri::command]
pub async fn profile_update(
    id: String,
    patch: Value,
    store: State<'_, Arc<StoreService>>,
    lock: State<'_, SettingsLock>,
) -> Result<Profile, String> {
    update_profile_impl(&store, &lock, &id, &patch).await
}

/// The `-o` template a profile's file name builds (the file-name box's `</>` view).
pub async fn output_template_impl(store: &StoreService, lock: &SettingsLock, id: &str) -> Result<String, String> {
    let _guard = lock.0.lock().await;
    let data = crate::settings::store::read_settings(store);
    let profile = data.profiles.iter().find(|p| p.id == id).ok_or("Unknown profile.")?;
    Ok(crate::download::output_template::effective_output_template(&profile.settings))
}

#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CustomTemplatePreview {
    pub example: Option<String>,
    pub error: Option<crate::download::custom_template::TemplateError>,
    pub normalized: Option<String>,
}

pub fn custom_template_preview_impl(text: &str) -> CustomTemplatePreview {
    use crate::download::custom_template::{normalize_custom_template, preview_custom_template};
    match preview_custom_template(text) {
        Ok(example) => CustomTemplatePreview { example: Some(example), error: None, normalized: Some(normalize_custom_template(text)) },
        Err(e) => CustomTemplatePreview { example: None, error: Some(e), normalized: None },
    }
}

/// Checks a hand-written template and gives its approximate example name; saves nothing.
#[tauri::command]
pub fn custom_template_preview(text: String) -> CustomTemplatePreview {
    custom_template_preview_impl(&text)
}

/// Why a file-name list from the box would be refused (a field's default text or date format),
/// or `None`; saves nothing.
pub fn file_name_check_impl(file_name: &serde_json::Value) -> Option<crate::download::custom_template::TemplateError> {
    crate::settings::file_name::parse_sections_strict(file_name).err()
}

#[tauri::command]
pub fn file_name_check(file_name: serde_json::Value) -> Option<crate::download::custom_template::TemplateError> {
    file_name_check_impl(&file_name)
}

#[tauri::command]
pub async fn profile_output_template(
    id: String,
    store: State<'_, Arc<StoreService>>,
    lock: State<'_, SettingsLock>,
) -> Result<String, String> {
    output_template_impl(&store, &lock, &id).await
}

#[tauri::command]
pub async fn profile_set_output_dir(
    id: String,
    path: String,
    store: State<'_, Arc<StoreService>>,
    lock: State<'_, SettingsLock>,
) -> Result<Profile, String> {
    set_output_dir_impl(&store, &lock, &id, &path).await
}

#[tauri::command]
pub async fn profile_create(
    name: String,
    copy_from: Option<String>,
    store: State<'_, Arc<StoreService>>,
    lock: State<'_, SettingsLock>,
    secrets: State<'_, SecretsState>,
) -> Result<Profile, String> {
    create_profile_impl(&store, &lock, &secrets, &name, copy_from.as_deref()).await
}

#[tauri::command]
pub async fn profile_rename(
    id: String,
    name: String,
    store: State<'_, Arc<StoreService>>,
    lock: State<'_, SettingsLock>,
) -> Result<Profile, String> {
    rename_profile_impl(&store, &lock, &id, &name).await
}

#[tauri::command]
pub async fn profile_delete(id: String, store: State<'_, Arc<StoreService>>, lock: State<'_, SettingsLock>,
    secrets: State<'_, SecretsState>) -> Result<SettingsView, String> {
    delete_profile_impl(&store, &lock, &secrets, &id).await
}

#[tauri::command]
pub async fn profile_set_secret(
    id: String,
    field: SecretField,
    value: String,
    store: State<'_, Arc<StoreService>>,
    lock: State<'_, SettingsLock>,
    secrets: State<'_, SecretsState>,
) -> Result<SettingsView, String> {
    set_secret_impl(&store, &lock, &secrets, &id, field, &value).await
}

#[tauri::command]
pub async fn secrets_dismiss_lost(
    store: State<'_, Arc<StoreService>>,
    lock: State<'_, SettingsLock>,
    secrets: State<'_, SecretsState>,
) -> Result<SettingsView, String> {
    dismiss_secrets_lost_impl(&store, &lock, &secrets).await
}

#[tauri::command]
pub async fn profile_set_active(id: String, store: State<'_, Arc<StoreService>>, lock: State<'_, SettingsLock>) -> Result<(), String> {
    set_active_impl(&store, &lock, &id).await
}

#[tauri::command]
pub async fn app_settings_update(
    patch: Value,
    store: State<'_, Arc<StoreService>>,
    lock: State<'_, SettingsLock>,
    manager: State<'_, DownloadManagerHandle>,
) -> Result<AppSettings, String> {
    let app = update_app_impl(&store, &lock, &patch).await?;
    if let Err(err) = manager.set_max_concurrent(app.max_concurrent as usize).await {
        log::warn!("Could not apply simultaneous downloads: {err:?}");
    }
    Ok(app)
}

/// Where the archive "save" dialog opens: the profile's folder as the settings screen shows it
/// (the default folder when none is stored), the same folder `args_builder::archive_path` uses.
async fn archive_dialog_start(store: &Arc<StoreService>, lock: &SettingsLock, id: &str) -> Option<String> {
    let _guard = lock.0.lock().await;
    let data = resolved_settings(store).await;
    data.profiles.into_iter().find(|p| p.id == id).and_then(|p| p.settings.output_dir)
}

/// Texts of the file dialogs, in the app language: the "all files" filter name and the archive
/// dialog's title. The archive dialog is a save dialog (the file may not exist yet), so Windows
/// asks "Replace?" for an existing file and the plugin cannot turn that off; the title says an
/// existing file is kept.
fn file_dialog_texts(language: &str) -> (&'static str, &'static str) {
    if language == "turkish" {
        ("Tüm dosyalar", "Arşiv dosyasını seç ya da oluştur — var olan dosya silinmez, ona eklenir")
    } else {
        ("All files", "Choose or create the archive file — an existing file is kept and added to")
    }
}

/// Opens the native dialog for a profile's cookie file (open) or archive file (save: the file may
/// not exist yet; it starts in the profile's output folder). Cancel → `Ok(None)`.
#[tauri::command]
pub async fn profile_pick_file(
    window: WebviewWindow,
    id: String,
    which: ProfileFile,
    store: State<'_, Arc<StoreService>>,
    lock: State<'_, SettingsLock>,
) -> Result<Option<Profile>, String> {
    let archive_start = archive_dialog_start(&store, &lock, &id).await;
    if !read_settings(&store).profiles.iter().any(|p| p.id == id) {
        return Err("Unknown profile.".to_string());
    }
    let (all_files, archive_title) = file_dialog_texts(&read_settings(&store).app.language);
    let (tx, rx) = tokio::sync::oneshot::channel();
    let dialog = window.dialog().file().set_parent(&window);
    match which {
        // Some browser add-ons save the Netscape file under another extension.
        ProfileFile::CookieFile => {
            dialog.add_filter("Cookies (Netscape)", &["txt"]).add_filter(all_files, &["*"]).pick_file(move |picked| {
                let _ = tx.send(picked);
            })
        }
        ProfileFile::ArchiveFile => {
            let mut dialog = dialog
                .set_title(archive_title)
                .add_filter("Text", &["txt"])
                .add_filter(all_files, &["*"])
                .set_file_name(DEFAULT_ARCHIVE_FILE_NAME);
            if let Some(dir) = archive_start.filter(|d| Path::new(d).is_dir()) {
                dialog = dialog.set_directory(dir);
            }
            dialog.save_file(move |picked| {
                let _ = tx.send(picked);
            })
        }
    }
    let Some(picked) = rx.await.ok().flatten() else { return Ok(None) };
    let path = picked.into_path().map_err(|err| format!("Could not use the chosen file: {err}"))?;
    let home = window.path().home_dir().ok();
    set_profile_file_impl(&store, &lock, &id, which, Some(&path.to_string_lossy()), home.as_deref()).await.map(Some)
}

#[tauri::command]
pub async fn profile_clear_file(
    id: String,
    which: ProfileFile,
    store: State<'_, Arc<StoreService>>,
    lock: State<'_, SettingsLock>,
) -> Result<Profile, String> {
    set_profile_file_impl(&store, &lock, &id, which, None, None).await
}

#[tauri::command]
pub async fn profiles_export(window: WebviewWindow, ids: Vec<String>, store: State<'_, Arc<StoreService>>) -> Result<bool, String> {
    let text = export_text(&read_settings(&store), &ids)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter("JSON", &["json"])
        .set_file_name(EXPORT_FILE_NAME)
        .save_file(move |picked| {
            let _ = tx.send(picked);
        });
    let Some(picked) = rx.await.ok().flatten() else { return Ok(false) };
    let path = picked.into_path().map_err(|err| format!("Could not use the chosen file: {err}"))?;
    std::fs::write(&path, text).map_err(|err| format!("Could not save the file: {err}"))?;
    Ok(true)
}

#[tauri::command]
pub async fn profiles_import_pick(
    window: WebviewWindow,
    store: State<'_, Arc<StoreService>>,
    pending: State<'_, PendingImports>,
) -> Result<Option<ImportPreview>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter("JSON", &["json"])
        .pick_file(move |picked| {
            let _ = tx.send(picked);
        });
    let Some(picked) = rx.await.ok().flatten() else { return Ok(None) };
    let path = picked.into_path().map_err(|err| format!("Could not use the chosen file: {err}"))?;
    let text = read_import_file(&path)?;
    preview_import_impl(&store, &pending, &text, Instant::now()).map(Some)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn profiles_import_confirm(
    window: WebviewWindow,
    token: String,
    picks: Vec<DangerPick>,
    store: State<'_, Arc<StoreService>>,
    lock: State<'_, SettingsLock>,
    secrets: State<'_, SecretsState>,
    pending: State<'_, PendingImports>,
    gate: State<'_, ConfirmGate>,
) -> Result<DangerOutcome, String> {
    confirm_import_impl(&store, &lock, &secrets, &gate, &pending, &token, &picks, Instant::now(), |text| ask_native(&window, text)).await
}

#[cfg(test)]
mod tests {
    #[test]
    fn file_name_check_gives_the_reason_or_nothing() {
        let ok = serde_json::json!([{"kind": "field", "field": "title"}, {"kind": "sep", "sep": "dash"}, {"kind": "field", "field": "album", "mods": {"defaultText": "Tekler"}}]);
        assert_eq!(file_name_check_impl(&ok), None);
        let bad = serde_json::json!([{"kind": "field", "field": "album", "mods": {"defaultText": "a?b"}}]);
        assert_eq!(serde_json::to_value(file_name_check_impl(&bad)).unwrap(), serde_json::json!("badChar"));
    }

    #[test]
    fn custom_template_preview_answers_with_the_example_or_the_reason() {
        let ok = custom_template_preview_impl(" %(id)s.%(ext)s ");
        assert_eq!((ok.example.as_deref(), ok.error, ok.normalized.as_deref()), (Some("dQw4w9WgXcQ"), None, Some("%(id)s")));
        let bad = custom_template_preview_impl("a?b");
        assert_eq!(bad, CustomTemplatePreview { example: None, error: Some(crate::download::custom_template::TemplateError::BadChar), normalized: None });
        assert_eq!(serde_json::to_value(&bad).unwrap(), serde_json::json!({"example": null, "error": "badChar", "normalized": null}));
    }

    #[test]
    fn file_dialog_texts_follow_the_app_language() {
        assert_eq!(super::file_dialog_texts("turkish").0, "Tüm dosyalar");
        assert_eq!(super::file_dialog_texts("english").0, "All files");
        assert!(super::file_dialog_texts("english").1.contains("kept"));
        assert_eq!(super::file_dialog_texts("turkish").1, "Arşiv dosyasını seç ya da oluştur — var olan dosya silinmez, ona eklenir");
    }

    use super::*;
    use crate::settings::store::{read_settings, DEFAULT_PROFILE_ID};
    use serde_json::json;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(label: &str) -> Self {
            let n = COUNTER.fetch_add(1, Ordering::SeqCst);
            let dir = std::env::temp_dir().join(format!("arcfall_settings_cmd_{label}_{}_{n}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// The home folder the real command passes (`app.path().home_dir()`): test files live in temp,
    /// which is under it.
    fn real_home() -> Option<PathBuf> {
        std::env::var_os("USERPROFILE").map(PathBuf::from)
    }

    fn setup(label: &str) -> (TempDir, Arc<StoreService>, Arc<SettingsLock>) {
        let dir = TempDir::new(label);
        let store = Arc::new(StoreService::new(dir.0.join("appdata")));
        (dir, store, Arc::new(SettingsLock::default()))
    }

    #[tokio::test]
    async fn a_refused_checked_update_saves_nothing() {
        let (_dir, store, lock) = setup("checked");
        let before = read_settings(&store);
        let err = update_profile_checked_impl(&store, &lock, DEFAULT_PROFILE_ID, &json!({"audioOnly": true}), |next| {
            assert!(next.audio_only, "the check sees the patched settings");
            Err("no".to_string())
        })
        .await
        .unwrap_err();
        assert_eq!(err, "no");
        assert_eq!(read_settings(&store), before);
        let ok = update_profile_checked_impl(&store, &lock, DEFAULT_PROFILE_ID, &json!({"audioOnly": true}), |_| Ok(())).await;
        assert!(ok.unwrap().settings.audio_only);
    }

    #[tokio::test]
    async fn output_template_command_returns_the_profiles_template() {
        let (_dir, store, lock) = setup("output-template");
        let patch = json!({"fileName": [{"kind": "field", "field": "uploader", "mods": {"folder": true}}, {"kind": "field", "field": "id"}]});
        update_profile_impl(&store, &lock, DEFAULT_PROFILE_ID, &patch).await.unwrap();
        assert_eq!(output_template_impl(&store, &lock, DEFAULT_PROFILE_ID).await.unwrap(), "%(uploader,channel)s/%(id)s.%(ext)s");
        assert!(output_template_impl(&store, &lock, "nope").await.is_err());
    }

    #[tokio::test]
    async fn concurrent_profile_updates_both_survive() {
        let (_dir, store, lock) = setup("concurrent");
        let mut tasks = Vec::new();
        for patch in [json!({"audioOnly": true}), json!({"embedSubs": true}), json!({"writeSubs": true})] {
            let (store, lock) = (store.clone(), lock.clone());
            tasks.push(tokio::spawn(async move {
                update_profile_impl(&store, &lock, DEFAULT_PROFILE_ID, &patch).await.unwrap();
            }));
        }
        for t in tasks {
            t.await.unwrap();
        }
        let s = &read_settings(&store).profiles[0].settings;
        assert!(s.audio_only && s.embed_subs && s.write_subs);
    }

    #[tokio::test]
    async fn settings_get_lets_other_tasks_run_while_it_waits_for_the_store() {
        let (_dir, store, lock) = setup("blocking");
        let held = store.clone();
        let (locked, wait_locked) = std::sync::mpsc::channel();
        let holder = std::thread::spawn(move || {
            let _write = held.write_lock();
            locked.send(()).unwrap();
            std::thread::sleep(Duration::from_millis(300));
        });
        wait_locked.recv().unwrap();
        let ticks = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let counter = ticks.clone();
        let ticker = tokio::spawn(async move {
            for _ in 0..5 {
                tokio::time::sleep(Duration::from_millis(20)).await;
                counter.fetch_add(1, Ordering::SeqCst);
            }
        });
        settings_get_impl(&store, &lock, &secrets_of(&store)).await;
        let seen = ticks.load(Ordering::SeqCst);
        holder.join().unwrap();
        ticker.await.unwrap();
        // The test runtime has one thread: a blocking wait on it would let the ticker run 0 times.
        assert!(seen >= 3, "other tasks ran {seen} times while settings_get waited");
    }

    #[tokio::test]
    async fn opening_settings_from_a_newer_version_keeps_a_backup_file() {
        let (dir, store, lock) = setup("downgrade");
        let newer = json!({"version": 2, "activeProfileId": "default", "futureKey": "kept", "profiles": [
            {"id": "default", "name": "Default", "settings": {}}
        ], "app": {}});
        store.write(&json!({"settings": newer})).unwrap();
        settings_get_impl(&store, &lock, &secrets_of(&store)).await;
        settings_get_impl(&store, &lock, &secrets_of(&store)).await;
        let backups: Vec<String> = std::fs::read_dir(dir.0.join("appdata").join("backups"))
            .unwrap()
            .map(|e| std::fs::read_to_string(e.unwrap().path()).unwrap())
            .collect();
        assert_eq!(backups.len(), 1);
        assert!(backups[0].contains("futureKey"));
        assert!(store.read()["settings"].get("futureKey").is_none());
    }

    #[tokio::test]
    async fn a_rejected_patch_changes_nothing() {
        let (_dir, store, lock) = setup("rejected");
        assert!(update_profile_impl(&store, &lock, DEFAULT_PROFILE_ID, &json!({"audioOnly": true, "quality": "x"})).await.is_err());
        assert!(update_profile_impl(&store, &lock, "missing", &json!({"audioOnly": true})).await.is_err());
        assert!(!read_settings(&store).profiles[0].settings.audio_only);
    }

    #[tokio::test]
    async fn output_dir_change_needs_dialog_trust() {
        let (dir, store, lock) = setup("trust");
        let picked = dir.0.join("picked");
        std::fs::create_dir_all(&picked).unwrap();
        let picked_str = picked.to_string_lossy().to_string();

        assert!(set_output_dir_impl(&store, &lock, DEFAULT_PROFILE_ID, &picked_str).await.is_err());
        store.mark_trusted_output_selection(&picked_str).unwrap();
        let p = set_output_dir_impl(&store, &lock, DEFAULT_PROFILE_ID, &picked_str).await.unwrap();
        assert_eq!(p.settings.output_dir.as_deref(), Some(picked_str.as_str()));
        let allowed = store.read()["allowedOutputDirs"].clone();
        assert!(allowed.as_array().unwrap().iter().any(|v| v.as_str() == Some(picked_str.as_str())));
        // The same path again needs no new dialog pick (nothing changes).
        assert!(set_output_dir_impl(&store, &lock, DEFAULT_PROFILE_ID, &picked_str).await.is_ok());
    }

    #[tokio::test]
    async fn a_follow_folder_picked_in_the_dialog_is_accepted_and_remembered() {
        let (dir, store, lock) = setup("follow-folder");
        let picked = dir.0.join("elsewhere").join("channel");
        std::fs::create_dir_all(&picked).unwrap();
        let picked_str = picked.to_string_lossy().to_string();
        let downloads = dir.0.join("Downloads");

        assert!(accept_follow_folder_impl(&store, &lock, &picked_str, &downloads, None).await.is_err(), "not picked: refused");
        store.mark_trusted_output_selection(&picked_str).unwrap();
        accept_follow_folder_impl(&store, &lock, &picked_str, &downloads, None).await.unwrap();
        let allowed = store.read()["allowedOutputDirs"].clone();
        assert!(allowed.as_array().unwrap().iter().any(|v| v.as_str() == Some(picked_str.as_str())));
        // Remembered: later starts and a second save need no new pick.
        accept_follow_folder_impl(&store, &lock, &picked_str, &downloads, None).await.unwrap();
    }

    #[tokio::test]
    async fn set_profile_file_does_not_touch_allowed_output_dirs() {
        let (dir, store, lock) = setup("cookie");
        let file = dir.0.join("Desktop").join("cookies.txt");
        let file_str = file.to_string_lossy().to_string();
        let before = store.read()["allowedOutputDirs"].clone();
        let p = set_profile_file_impl(&store, &lock, DEFAULT_PROFILE_ID, ProfileFile::CookieFile, Some(&file_str), real_home().as_deref()).await.unwrap();
        assert_eq!(p.settings.cookie_file.as_deref(), Some(file_str.as_str()));
        let a = set_profile_file_impl(&store, &lock, DEFAULT_PROFILE_ID, ProfileFile::ArchiveFile, Some(&file_str), real_home().as_deref()).await.unwrap();
        assert_eq!(a.settings.archive_file.as_deref(), Some(file_str.as_str()));
        assert_eq!(store.read()["allowedOutputDirs"], before);
        assert_eq!(read_settings(&store).profiles[0].settings.cookie_file.as_deref(), Some(file_str.as_str()));
    }

    #[tokio::test]
    async fn set_profile_file_rejects_a_bad_path() {
        let (_dir, store, lock) = setup("cookie_bad");
        let sensitive = store.sensitive_output_directories()[0].join("c.txt").to_string_lossy().to_string();
        assert!(set_profile_file_impl(&store, &lock, DEFAULT_PROFILE_ID, ProfileFile::CookieFile, Some("rel\\c.txt"), None).await.is_err());
        let parent_is_sensitive = store.sensitive_output_directories()[0].clone();
        assert!(
            set_profile_file_impl(&store, &lock, DEFAULT_PROFILE_ID, ProfileFile::CookieFile, Some(&sensitive), None).await.is_err(),
            "{parent_is_sensitive:?}"
        );
        assert_eq!(read_settings(&store).profiles[0].settings.cookie_file, None);
    }

    #[tokio::test]
    async fn the_archive_dialog_starts_in_the_folder_the_download_uses() {
        // A profile on the default folder stores None; the archive goes to the resolved folder.
        let (_dir, store, lock) = setup("archive_start");
        let start = archive_dialog_start(&store, &lock, DEFAULT_PROFILE_ID).await;
        assert_eq!(start.map(PathBuf::from), Some(store.fallback_output_path()));
        assert_eq!(archive_dialog_start(&store, &lock, "nope").await, None);
    }

    #[tokio::test]
    async fn clear_sets_none() {
        let (dir, store, lock) = setup("cookie_clear");
        let file_str = dir.0.join("c.txt").to_string_lossy().to_string();
        set_profile_file_impl(&store, &lock, DEFAULT_PROFILE_ID, ProfileFile::CookieFile, Some(&file_str), real_home().as_deref()).await.unwrap();
        let p = set_profile_file_impl(&store, &lock, DEFAULT_PROFILE_ID, ProfileFile::CookieFile, None, None).await.unwrap();
        assert_eq!(p.settings.cookie_file, None);
        assert_eq!(read_settings(&store).profiles[0].settings.cookie_file, None);
    }

    #[test]
    fn profile_file_names_match_the_ui() {
        assert_eq!(serde_json::from_value::<ProfileFile>(json!("cookieFile")).unwrap(), ProfileFile::CookieFile);
        assert_eq!(serde_json::from_value::<ProfileFile>(json!("archiveFile")).unwrap(), ProfileFile::ArchiveFile);
        assert!(serde_json::from_value::<ProfileFile>(json!("outputDir")).is_err());
    }

    #[tokio::test]
    async fn settings_get_resolves_a_missing_output_dir_to_the_fallback() {
        let (_dir, store, lock) = setup("fallback");
        let view = settings_get_impl(&store, &lock, &secrets_of(&store)).await;
        let dir = view.data.profiles[0].settings.output_dir.clone().unwrap();
        assert_eq!(PathBuf::from(&dir), store.fallback_output_path());
        assert!(PathBuf::from(&dir).is_dir());
        assert_eq!(view.defaults.profile.quality, "1080p");
        // Only the view gets the fallback: the stored profile still means "the default folder".
        assert_eq!(read_settings(&store).profiles[0].settings.output_dir, None);
    }

    #[tokio::test]
    async fn a_temporarily_missing_output_dir_is_not_overwritten() {
        let (dir, store, lock) = setup("unplugged");
        let picked = dir.0.join("usb");
        std::fs::create_dir_all(&picked).unwrap();
        let picked_str = picked.to_string_lossy().to_string();
        store.mark_trusted_output_selection(&picked_str).unwrap();
        set_output_dir_impl(&store, &lock, DEFAULT_PROFILE_ID, &picked_str).await.unwrap();
        std::fs::remove_dir_all(&picked).unwrap(); // the drive is unplugged

        let view = settings_get_impl(&store, &lock, &secrets_of(&store)).await;
        assert_eq!(PathBuf::from(view.data.profiles[0].settings.output_dir.clone().unwrap()), store.fallback_output_path());
        // Plugging the drive back in brings the user's own folder back.
        assert_eq!(read_settings(&store).profiles[0].settings.output_dir.as_deref(), Some(picked_str.as_str()));
    }

    fn secrets_of(store: &StoreService) -> SecretsState {
        SecretsState(Mutex::new(Secrets::load(secrets_path(store)).0))
    }

    #[tokio::test]
    async fn set_secret_then_view_shows_saved_not_value() {
        let (_dir, store, lock) = setup("setsecret");
        let secrets = secrets_of(&store);
        set_secret_impl(&store, &lock, &secrets, DEFAULT_PROFILE_ID, SecretField::Password, "çokgizli").await.unwrap();
        set_secret_impl(&store, &lock, &secrets, DEFAULT_PROFILE_ID, SecretField::Username, "ali").await.unwrap();
        let view = set_secret_impl(&store, &lock, &secrets, DEFAULT_PROFILE_ID, SecretField::Proxy, "http://u:pgizli@h:1").await.unwrap();
        let shown = &view.secrets[DEFAULT_PROFILE_ID];
        assert_eq!((shown.password, shown.username, shown.proxy), (SecretState::Saved, SecretState::Saved, SecretState::Saved));
        assert_eq!((shown.username_text.as_str(), shown.proxy_display.as_str()), ("ali", "http://●●●@h:1"));
        let text = serde_json::to_string(&view).unwrap();
        assert!(!text.contains("çokgizli") && !text.contains("pgizli"), "{text}");
        assert!(!std::fs::read_to_string(store.store_path()).unwrap_or_default().contains("ali"));
        assert_eq!(settings_get_impl(&store, &lock, &secrets).await.secrets, view.secrets);
        // An empty value clears.
        let view = set_secret_impl(&store, &lock, &secrets, DEFAULT_PROFILE_ID, SecretField::Password, "").await.unwrap();
        assert_eq!(view.secrets[DEFAULT_PROFILE_ID].password, SecretState::None);
    }

    #[tokio::test]
    async fn set_secret_refuses_an_unknown_profile_and_a_bad_value() {
        let (_dir, store, lock) = setup("setsecretbad");
        let secrets = secrets_of(&store);
        let err = set_secret_impl(&store, &lock, &secrets, "nope", SecretField::Password, "x").await.unwrap_err();
        assert_eq!(err, "Unknown profile.");
        assert!(set_secret_impl(&store, &lock, &secrets, DEFAULT_PROFILE_ID, SecretField::Proxy, "--exec x").await.is_err());
        assert!(set_secret_impl(&store, &lock, &secrets, DEFAULT_PROFILE_ID, SecretField::Username, "a\nb").await.is_err());
        assert!(secrets.0.lock().unwrap().view().is_empty());
    }

    #[tokio::test]
    async fn copy_profile_copies_secrets_and_delete_removes_them() {
        let (_dir, store, lock) = setup("copysecret");
        let secrets = secrets_of(&store);
        set_secret_impl(&store, &lock, &secrets, DEFAULT_PROFILE_ID, SecretField::VideoPassword, "v").await.unwrap();
        // No source named: the active profile (Default) is copied, secrets too.
        let copy = create_profile_impl(&store, &lock, &secrets, "Kopya", None).await.unwrap();
        assert_eq!(secrets.0.lock().unwrap().reveal(&copy.id, SecretField::VideoPassword).unwrap().as_deref(), Some("v"));
        let view = delete_profile_impl(&store, &lock, &secrets, &copy.id).await.unwrap();
        assert!(!view.secrets.contains_key(&copy.id));
        assert_eq!(secrets.0.lock().unwrap().reveal(&copy.id, SecretField::VideoPassword).unwrap(), None);
        assert!(view.secrets.contains_key(DEFAULT_PROFILE_ID));
    }

    #[tokio::test]
    async fn startup_moves_plain_values_and_prunes_secrets_of_missing_profiles() {
        let (_dir, store, _lock) = setup("startup");
        store
            .write(&json!({"settings": {"version": 1, "activeProfileId": "default", "profiles": [
                {"id": "default", "name": "Default", "settings": {"videoPassword": "gizli"}}
            ]}}))
            .unwrap();
        {
            let (mut orphan, _) = Secrets::load(secrets_path(&store));
            orphan.set("gone", SecretField::Password, "x").unwrap();
        }
        let secrets = open_secrets(&store);
        assert_eq!(secrets.reveal(DEFAULT_PROFILE_ID, SecretField::VideoPassword).unwrap().as_deref(), Some("gizli"));
        assert_eq!(secrets.reveal("gone", SecretField::Password).unwrap(), None);
        assert!(!std::fs::read_to_string(store.store_path()).unwrap().contains("gizli"));
    }

    #[tokio::test]
    async fn startup_keeps_secrets_when_the_settings_cannot_be_read() {
        let (_dir, store, _lock) = setup("unreadable_store");
        {
            let (mut kept, _) = Secrets::load(secrets_path(&store));
            kept.set("music", SecretField::Proxy, "http://u:p@h:1").unwrap();
        }
        // A corrupt store.json and one whose settings are not readable both look like "only Default".
        for broken in ["{ not json", r#"{"settings": {"profiles": "x"}}"#] {
            std::fs::write(store.store_path(), broken).unwrap();
            let secrets = open_secrets(&store);
            assert_eq!(secrets.reveal("music", SecretField::Proxy).unwrap().as_deref(), Some("http://u:p@h:1"), "{broken}");
        }
    }

    fn store_with_plain_secrets(store: &StoreService) {
        store
            .write(&json!({"settings": {"version": 1, "activeProfileId": "default", "profiles": [
                {"id": "default", "name": "Default", "settings": {"videoPassword": "plainvp", "proxy": "http://u:plainpw@h:1"}}
            ]}}))
            .unwrap();
    }

    #[tokio::test]
    async fn a_plain_value_the_startup_could_not_move_is_moved_later_copied_and_cleared() {
        let (_dir, store, lock) = setup("plainlater");
        // secrets.json was loaded, but the startup move did not happen (it failed then).
        let secrets = secrets_of(&store);
        store_with_plain_secrets(&store);
        let copy = create_profile_impl(&store, &lock, &secrets, "Kopya", None).await.unwrap();
        assert_eq!(secrets.get().reveal(&copy.id, SecretField::Proxy).unwrap().as_deref(), Some("http://u:plainpw@h:1"));
        let view = settings_get_impl(&store, &lock, &secrets).await;
        let shown = &view.secrets[DEFAULT_PROFILE_ID];
        assert_eq!((shown.video_password, shown.proxy), (SecretState::Saved, SecretState::Saved));
        assert_eq!(shown.proxy_display, "http://●●●@h:1");
        let text = std::fs::read_to_string(store.store_path()).unwrap();
        assert!(!text.contains("plainpw") && !text.contains("plainvp"), "{text}");
        // Clear really clears: nothing is left in either file for downloads to fall back on.
        let view = set_secret_impl(&store, &lock, &secrets, DEFAULT_PROFILE_ID, SecretField::VideoPassword, "").await.unwrap();
        assert_eq!(view.secrets[DEFAULT_PROFILE_ID].video_password, SecretState::None);
        assert_eq!(store::plain_secret(&store.read(), DEFAULT_PROFILE_ID, SecretField::VideoPassword), None);
        assert_eq!(secrets.get().reveal(DEFAULT_PROFILE_ID, SecretField::VideoPassword).unwrap(), None);
    }

    #[tokio::test]
    async fn a_plain_value_that_still_cannot_be_moved_shows_as_saved() {
        let (_dir, store, lock) = setup("plainstuck");
        // A folder where secrets.json should be: it can be neither read nor written.
        std::fs::create_dir_all(secrets_path(&store)).unwrap();
        let secrets = secrets_of(&store);
        store_with_plain_secrets(&store);
        let view = settings_get_impl(&store, &lock, &secrets).await;
        let shown = &view.secrets[DEFAULT_PROFILE_ID];
        assert_eq!((shown.video_password, shown.proxy), (SecretState::Saved, SecretState::Saved));
        assert_eq!(shown.proxy_display, "http://●●●@h:1");
        assert!(!serde_json::to_string(&view).unwrap().contains("plainpw"));
        // Kept where it is, since secrets.json cannot take it.
        assert!(std::fs::read_to_string(store.store_path()).unwrap().contains("plainpw"));
    }

    #[tokio::test]
    async fn the_lost_banner_can_be_dismissed() {
        let (_dir, store, lock) = setup("lost");
        std::fs::create_dir_all(secrets_path(&store).parent().unwrap()).unwrap();
        std::fs::write(secrets_path(&store), "{ broken").unwrap();
        let secrets = secrets_of(&store);
        assert!(settings_get_impl(&store, &lock, &secrets).await.secrets_lost);
        assert!(!dismiss_secrets_lost_impl(&store, &lock, &secrets).await.unwrap().secrets_lost);
    }

    #[tokio::test]
    async fn create_rename_delete_and_activate_round_trip() {
        let (_dir, store, lock) = setup("crud");
        let p = create_profile_impl(&store, &lock, &secrets_of(&store), "Müzik", None).await.unwrap();
        set_active_impl(&store, &lock, &p.id).await.unwrap();
        assert_eq!(read_settings(&store).active_profile_id, p.id);
        assert_eq!(rename_profile_impl(&store, &lock, &p.id, "Podcast").await.unwrap().name, "Podcast");
        let view = delete_profile_impl(&store, &lock, &secrets_of(&store), &p.id).await.unwrap();
        assert_eq!(view.data.active_profile_id, DEFAULT_PROFILE_ID);
        assert_eq!(view.data.profiles.len(), 1);
    }

    #[tokio::test]
    async fn match_command_returns_profile_name() {
        let (_dir, store, lock) = setup("match");
        add_music_preset_impl(&store, &lock, &secrets_of(&store), "Müzik").await.unwrap();
        let url = "https://soundcloud.com/a/b";
        // Smart Mode is off: only the Settings test field (ignore_switch) gets an answer.
        assert_eq!(url_rule_match_impl(&store, url, false), None);
        let hit = url_rule_match_impl(&store, url, true).unwrap();
        assert_eq!((hit.profile_name.as_str(), hit.label.as_str()), ("Müzik", "soundcloud.com"));
        assert_eq!(hit.pattern, "soundcloud.com");
        update_app_impl(&store, &lock, &json!({"smartMode": true})).await.unwrap();
        assert_eq!(url_rule_match_impl(&store, url, false).unwrap().rule_id, hit.rule_id);
        assert_eq!(url_rule_match_impl(&store, "https://example.com", false), None);
    }

    #[tokio::test]
    async fn rule_commands_round_trip() {
        let (_dir, store, lock) = setup("rules");
        let a = url_rule_add_impl(&store, &lock, "", "a.com", RuleKind::Contains, DEFAULT_PROFILE_ID).await.unwrap();
        let b = url_rule_add_impl(&store, &lock, "B", "b.com", RuleKind::Contains, DEFAULT_PROFILE_ID).await.unwrap();
        assert!(url_rule_add_impl(&store, &lock, "", "(", RuleKind::Regex, DEFAULT_PROFILE_ID).await.is_err());
        let updated = url_rule_update_impl(&store, &lock, &a.id, &json!({"enabled": false})).await.unwrap();
        assert!(!updated.enabled);
        let view = url_rule_move_impl(&store, &lock, &secrets_of(&store), &b.id, true).await.unwrap();
        assert_eq!(view.data.url_rules[0].id, b.id);
        let view = url_rule_remove_impl(&store, &lock, &secrets_of(&store), &a.id).await.unwrap();
        assert_eq!(view.data.url_rules.len(), 1);
        assert_eq!(read_settings(&store).url_rules, view.data.url_rules);
    }

    #[tokio::test]
    async fn app_settings_update_is_validated_and_saved() {
        let (_dir, store, lock) = setup("app");
        assert!(update_app_impl(&store, &lock, &json!({"maxConcurrent": 9})).await.is_err());
        let app = update_app_impl(&store, &lock, &json!({"maxConcurrent": 1, "closeToTray": true})).await.unwrap();
        assert_eq!((app.max_concurrent, app.close_to_tray), (1, true));
        assert_eq!(read_settings(&store).app.max_concurrent, 1);
    }

    const TWO_PROFILES: &str = r#"{"arcfallProfiles":1,"profiles":[{"name":"Müzik","settings":{"audioOnly":true,"future":1}},{"name":"Podcast"}]}"#;

    #[tokio::test]
    async fn export_needs_known_ids_and_leaves_folders_out() {
        let (dir, store, lock) = setup("export");
        let picked = dir.0.join("secret-folder");
        std::fs::create_dir_all(&picked).unwrap();
        let picked_str = picked.to_string_lossy().to_string();
        store.mark_trusted_output_selection(&picked_str).unwrap();
        set_output_dir_impl(&store, &lock, DEFAULT_PROFILE_ID, &picked_str).await.unwrap();
        let d = read_settings(&store);

        assert!(export_text(&d, &[]).is_err());
        assert!(export_text(&d, &["default".to_string(), "missing".to_string()]).is_err());
        let text = export_text(&d, &["default".to_string(), "default".to_string()]).unwrap();
        assert!(!text.contains("secret-folder"));
        let doc: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(doc["profiles"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn an_oversized_import_file_is_refused_unread() {
        let dir = TempDir::new("oversized");
        let path = dir.0.join("big.json");
        std::fs::write(&path, vec![b' '; MAX_IMPORT_BYTES as usize + 1]).unwrap();
        assert!(read_import_file(&path).is_err());
        let ok = dir.0.join("ok.json");
        std::fs::write(&ok, TWO_PROFILES).unwrap();
        assert_eq!(read_import_file(&ok).unwrap(), TWO_PROFILES);
        // P10: exactly at the limit is still read.
        let edge = dir.0.join("edge.json");
        std::fs::write(&edge, vec![b' '; MAX_IMPORT_BYTES as usize]).unwrap();
        assert_eq!(read_import_file(&edge).unwrap().len(), MAX_IMPORT_BYTES as usize);
    }

    #[test]
    fn an_import_file_saved_with_a_bom_is_read() {
        // P11: Notepad and some editors start UTF-8 files with a byte-order mark.
        let items = crate::settings::transfer::parse_import(&format!("\u{FEFF}{TWO_PROFILES}")).unwrap();
        assert_eq!(items.len(), 2);
    }

    #[tokio::test]
    async fn import_preview_lists_final_names_and_dropped_fields() {
        let (_dir, store, lock) = setup("preview");
        create_profile_impl(&store, &lock, &secrets_of(&store), "Müzik", None).await.unwrap();
        let pending = PendingImports::default();
        let preview = preview_import_impl(&store, &pending, TWO_PROFILES, Instant::now()).unwrap();
        assert!(!preview.token.is_empty());
        let rows: Vec<(&str, &str, usize)> =
            preview.profiles.iter().map(|p| (p.name.as_str(), p.final_name.as_str(), p.dropped_fields)).collect();
        assert_eq!(rows, vec![("Müzik", "Müzik (2)", 1), ("Podcast", "Podcast", 0)]);
        assert_eq!(preview.skipped, 0);
        // A preview changes nothing.
        assert_eq!(read_settings(&store).profiles.len(), 2);
    }

    #[tokio::test]
    async fn import_preview_and_confirm_carry_rules() {
        let (_dir, store, lock) = setup("import_rules");
        let music = create_profile_impl(&store, &lock, &secrets_of(&store), "Müzik", None).await.unwrap();
        url_rule_add_impl(&store, &lock, "", "soundcloud.com", RuleKind::Contains, &music.id).await.unwrap();
        let text = export_text(&read_settings(&store), std::slice::from_ref(&music.id)).unwrap();
        assert!(text.contains("urlRules"));
        let text = text.replacen("soundcloud.com", "bandcamp.com", 1);
        let text = text.replacen(
            "\"urlRules\": [",
            "\"urlRules\": [{\"pattern\":\"x.com\",\"profileName\":\"Nowhere\"},{\"pattern\":\"(\",\"kind\":\"regex\",\"profileName\":\"Müzik\"},",
            1,
        );
        let pending = PendingImports::default();
        let preview = preview_import_impl(&store, &pending, &text, Instant::now()).unwrap();
        assert_eq!((preview.rules, preview.rules_without_profile, preview.rules_skipped), (2, 1, 1));
        assert_eq!(read_settings(&store).url_rules.len(), 1, "a preview changes nothing");

        let view = confirm_plain(&store, &lock, &secrets_of(&store), &pending, &preview.token, Instant::now()).await.unwrap();
        let renamed = view.data.profiles.iter().find(|p| p.name == "Müzik (2)").unwrap();
        let bandcamp = view.data.url_rules.iter().find(|r| r.pattern == "bandcamp.com").unwrap();
        assert_eq!(bandcamp.profile_id, renamed.id);
        assert_eq!(view.data.url_rules.len(), 3);
    }

    #[tokio::test]
    async fn import_preview_counts_profiles_skipped_for_their_name() {
        // P9
        let (_dir, store, _lock) = setup("preview_skipped");
        let text = r#"{"arcfallProfiles":1,"profiles":[{"name":"Ok"},{"name":"   "},{"settings":{}}]}"#;
        let preview = preview_import_impl(&store, &PendingImports::default(), text, Instant::now()).unwrap();
        assert_eq!((preview.profiles.len(), preview.skipped), (1, 2));
    }

    #[tokio::test]
    async fn the_profile_count_has_a_cap() {
        // P20: creating, copying and importing all stop at MAX_PROFILES.
        let (_dir, store, lock) = setup("cap");
        for i in 1..store::MAX_PROFILES - 1 {
            create_profile_impl(&store, &lock, &secrets_of(&store), &format!("P{i}"), None).await.unwrap();
        }
        assert_eq!(read_settings(&store).profiles.len(), store::MAX_PROFILES - 1);
        let pending = PendingImports::default();
        assert!(preview_import_impl(&store, &pending, TWO_PROFILES, Instant::now()).is_err(), "99 + 2 is over");
        create_profile_impl(&store, &lock, &secrets_of(&store), "Last", None).await.unwrap();
        assert!(create_profile_impl(&store, &lock, &secrets_of(&store), "One more", None).await.is_err());
        assert_eq!(read_settings(&store).profiles.len(), store::MAX_PROFILES);
    }

    #[tokio::test]
    async fn confirmed_import_adds_profiles_with_the_default_folder_and_fresh_unique_names() {
        let (dir, store, lock) = setup("confirm");
        let picked = dir.0.join("downloads");
        std::fs::create_dir_all(&picked).unwrap();
        let picked_str = picked.to_string_lossy().to_string();
        store.mark_trusted_output_selection(&picked_str).unwrap();
        set_output_dir_impl(&store, &lock, DEFAULT_PROFILE_ID, &picked_str).await.unwrap();

        let pending = PendingImports::default();
        let now = Instant::now();
        let preview = preview_import_impl(&store, &pending, TWO_PROFILES, now).unwrap();
        // A profile named like an imported one appears between preview and confirm.
        create_profile_impl(&store, &lock, &secrets_of(&store), "Podcast", None).await.unwrap();

        let view = confirm_plain(&store, &lock, &secrets_of(&store), &pending, &preview.token, now).await.unwrap();
        let names: Vec<&str> = view.data.profiles.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, vec!["Default", "Podcast", "Müzik", "Podcast (2)"]);
        let stored = read_settings(&store);
        let muzik = stored.profiles.iter().find(|p| p.name == "Müzik").unwrap();
        assert!(muzik.settings.audio_only);
        assert_eq!(muzik.settings.output_dir.as_deref(), Some(picked_str.as_str()));
        assert_ne!(muzik.id, stored.profiles[1].id);
        assert!(!muzik.id.is_empty());
    }

    #[tokio::test]
    async fn an_import_token_works_once_and_expires() {
        let (_dir, store, lock) = setup("token");
        let pending = PendingImports::default();
        let now = Instant::now();

        let first = preview_import_impl(&store, &pending, TWO_PROFILES, now).unwrap();
        assert!(confirm_plain(&store, &lock, &secrets_of(&store), &pending, "wrong", now).await.is_err());
        assert!(confirm_plain(&store, &lock, &secrets_of(&store), &pending, &first.token, now).await.is_ok());
        assert!(confirm_plain(&store, &lock, &secrets_of(&store), &pending, &first.token, now).await.is_err());

        let old = preview_import_impl(&store, &pending, TWO_PROFILES, now).unwrap();
        let new = preview_import_impl(&store, &pending, TWO_PROFILES, now).unwrap();
        assert!(confirm_plain(&store, &lock, &secrets_of(&store), &pending, &old.token, now).await.is_err(), "a new pick replaces the old one");

        let late = now + IMPORT_TTL + Duration::from_secs(1);
        assert!(confirm_plain(&store, &lock, &secrets_of(&store), &pending, &new.token, late).await.is_err());
        // P13: an expired matching token is used up, not left waiting.
        assert!(confirm_plain(&store, &lock, &secrets_of(&store), &pending, &new.token, now).await.is_err());
        assert_eq!(read_settings(&store).profiles.len(), 3, "only the first confirm added profiles");
    }

    #[tokio::test]
    async fn the_replacing_token_confirms() {
        // P13
        let (_dir, store, lock) = setup("replacing");
        let pending = PendingImports::default();
        let now = Instant::now();
        let _old = preview_import_impl(&store, &pending, TWO_PROFILES, now).unwrap();
        let new = preview_import_impl(&store, &pending, TWO_PROFILES, now).unwrap();
        assert!(confirm_plain(&store, &lock, &secrets_of(&store), &pending, &new.token, now).await.is_ok());
        assert_eq!(read_settings(&store).profiles.len(), 3);
    }

    #[tokio::test]
    async fn a_failed_save_keeps_the_import_waiting() {
        // P12: the store write fails (its temp file name is taken by a folder); the same token
        // confirms once the write works again.
        let (dir, store, lock) = setup("failed_save");
        let pending = PendingImports::default();
        let now = Instant::now();
        let preview = preview_import_impl(&store, &pending, TWO_PROFILES, now).unwrap();
        let blocker = dir.0.join("appdata").join("store.json.tmp");
        std::fs::create_dir_all(&blocker).unwrap();
        assert!(confirm_plain(&store, &lock, &secrets_of(&store), &pending, &preview.token, now).await.is_err());
        std::fs::remove_dir_all(&blocker).unwrap();
        assert!(confirm_plain(&store, &lock, &secrets_of(&store), &pending, &preview.token, now).await.is_ok());
        assert_eq!(read_settings(&store).profiles.len(), 3);
    }

    // ---- dangerous values in an import (Ayarlar 3b-2) ------------------------------------------

    /// The import as before 3b-2: nothing ticked, so nothing is asked.
    async fn confirm_plain(
        store: &StoreService,
        lock: &SettingsLock,
        secrets: &SecretsState,
        pending: &PendingImports,
        token: &str,
        now: Instant,
    ) -> Result<SettingsView, String> {
        let gate = ConfirmGate::default();
        match confirm_import_impl(store, lock, secrets, &gate, pending, token, &[], now, |_| async { unreachable!("nothing was ticked") }).await? {
            DangerOutcome::Saved { view } => Ok(*view),
            DangerOutcome::Cancelled => unreachable!("nothing was asked"),
        }
    }

    const DANGER_FILE: &str = r#"{"arcfallProfiles":1,"profiles":[
        {"name":"A","settings":{"execAfter":"calc","noCheckCertificates":true,"audioOnly":true,"rawArgs":"--exec=x"}},
        {"name":"B","settings":{"rawArgs":"--write-comments","execBefore":""}}]}"#;

    fn pick(profile: usize, field: DangerField) -> DangerPick {
        serde_json::from_value(json!({"profile": profile, "field": field})).unwrap()
    }

    fn imported<'a>(view: &'a SettingsView, name: &str) -> &'a ProfileSettings {
        &view.data.profiles.iter().find(|p| p.name == name).unwrap().settings
    }

    #[tokio::test]
    async fn import_preview_lists_danger_per_profile() {
        let (_dir, store, _lock) = setup("dangerpreview");
        let preview = preview_import_impl(&store, &PendingImports::default(), DANGER_FILE, Instant::now()).unwrap();
        assert_eq!(
            serde_json::to_value(&preview.profiles[0].danger).unwrap(),
            json!([{"field": "noCheckCertificates", "value": true}, {"field": "execAfter", "value": "calc"}])
        );
        assert_eq!(serde_json::to_value(&preview.profiles[1].danger).unwrap(), json!([{"field": "rawArgs", "value": "--write-comments"}]));
        // The refused raw arguments of A count as dropped, like any invalid field.
        assert_eq!(preview.profiles[0].dropped_fields, 1);
    }

    #[tokio::test]
    async fn import_without_picks_leaves_danger_empty() {
        let (_dir, store, lock) = setup("dangernopick");
        let pending = PendingImports::default();
        let preview = preview_import_impl(&store, &pending, DANGER_FILE, Instant::now()).unwrap();
        let view = confirm_plain(&store, &lock, &secrets_of(&store), &pending, &preview.token, Instant::now()).await.unwrap();
        let a = imported(&view, "A");
        assert!(a.audio_only && !a.no_check_certificates && a.exec_after.is_empty() && a.raw_args.is_empty());
        assert!(imported(&view, "B").raw_args.is_empty());
    }

    #[tokio::test]
    async fn import_with_picks_asks_once_and_applies_only_picked() {
        let (_dir, store, lock) = setup("dangerpick");
        let pending = PendingImports::default();
        let preview = preview_import_impl(&store, &pending, DANGER_FILE, Instant::now()).unwrap();
        let asked = std::sync::Mutex::new(Vec::new());
        let gate = ConfirmGate::default();
        let picks = [pick(0, DangerField::ExecAfter), pick(1, DangerField::RawArgs)];
        let out = confirm_import_impl(&store, &lock, &secrets_of(&store), &gate, &pending, &preview.token, &picks, Instant::now(), |text| {
            asked.lock().unwrap().push(text.body);
            async { true }
        })
        .await
        .unwrap();
        let DangerOutcome::Saved { view } = out else { panic!("cancelled") };
        let asked = asked.into_inner().unwrap();
        assert_eq!(asked.len(), 1);
        for part in ["calc", "--write-comments", "A", "B"] {
            assert!(asked[0].contains(part), "{part} in {}", asked[0]);
        }
        let a = imported(&view, "A");
        assert_eq!(a.exec_after, "calc");
        assert!(!a.no_check_certificates, "not ticked");
        assert_eq!(imported(&view, "B").raw_args, "--write-comments");
    }

    #[tokio::test]
    async fn import_confirmation_names_profiles_by_the_name_they_get() {
        let (_dir, store, lock) = setup("dangersamename");
        let pending = PendingImports::default();
        let file = r#"{"arcfallProfiles":1,"profiles":[
            {"name":"A","settings":{"execAfter":"one"}},
            {"name":"A","settings":{"execAfter":"two"}}]}"#;
        let preview = preview_import_impl(&store, &pending, file, Instant::now()).unwrap();
        let asked = std::sync::Mutex::new(String::new());
        let gate = ConfirmGate::default();
        let picks = [pick(0, DangerField::ExecAfter), pick(1, DangerField::ExecAfter)];
        confirm_import_impl(&store, &lock, &secrets_of(&store), &gate, &pending, &preview.token, &picks, Instant::now(), |text| {
            *asked.lock().unwrap() = text.body;
            async { true }
        })
        .await
        .unwrap();
        let asked = asked.into_inner().unwrap();
        assert!(asked.contains("Profile: A\n") && asked.contains("Profile: A (2)\n"), "{asked}");
    }

    #[tokio::test]
    async fn import_cancelled_in_the_dialog_waits_a_full_time_again() {
        let (_dir, store, lock) = setup("dangerrenew");
        let pending = PendingImports::default();
        let start = Instant::now();
        let preview = preview_import_impl(&store, &pending, DANGER_FILE, start).unwrap();
        // Import pressed just before the time ran out; the dialog is cancelled.
        let asked = start + IMPORT_TTL - Duration::from_secs(1);
        let gate = ConfirmGate::default();
        let out = confirm_import_impl(&store, &lock, &secrets_of(&store), &gate, &pending, &preview.token, &[pick(0, DangerField::ExecAfter)], asked, |_| async { false })
            .await
            .unwrap();
        assert!(matches!(out, DangerOutcome::Cancelled));
        // The preview is still on screen: a retry soon after is not "waited too long".
        let retry = asked + Duration::from_secs(60);
        let view = confirm_plain(&store, &lock, &secrets_of(&store), &pending, &preview.token, retry).await.unwrap();
        assert!(view.data.profiles.iter().any(|p| p.name == "A"));
    }

    #[tokio::test]
    async fn import_cancel_keeps_pending() {
        let (_dir, store, lock) = setup("dangercancel");
        let pending = PendingImports::default();
        let preview = preview_import_impl(&store, &pending, DANGER_FILE, Instant::now()).unwrap();
        let before = read_settings(&store).profiles.len();
        let gate = ConfirmGate::default();
        let out = confirm_import_impl(&store, &lock, &secrets_of(&store), &gate, &pending, &preview.token, &[pick(0, DangerField::ExecAfter)], Instant::now(), |_| async { false })
            .await
            .unwrap();
        assert!(matches!(out, DangerOutcome::Cancelled));
        assert_eq!(read_settings(&store).profiles.len(), before);
        let view = confirm_plain(&store, &lock, &secrets_of(&store), &pending, &preview.token, Instant::now()).await.unwrap();
        assert_eq!(view.data.profiles.len(), before + 2);
    }

    #[tokio::test]
    async fn import_refuses_unknown_pick_and_keeps_pending() {
        let (_dir, store, lock) = setup("dangerbadpick");
        let pending = PendingImports::default();
        let preview = preview_import_impl(&store, &pending, DANGER_FILE, Instant::now()).unwrap();
        let gate = ConfirmGate::default();
        for bad in [pick(0, DangerField::RawArgs), pick(1, DangerField::ExecBefore), pick(5, DangerField::ExecAfter)] {
            let err = confirm_import_impl(&store, &lock, &secrets_of(&store), &gate, &pending, &preview.token, &[bad], Instant::now(), |_| async {
                unreachable!("a bad pick is refused before asking")
            })
            .await
            .unwrap_err();
            assert_eq!(err, "This import does not have that setting.");
        }
        assert!(confirm_plain(&store, &lock, &secrets_of(&store), &pending, &preview.token, Instant::now()).await.is_ok());
    }
}
