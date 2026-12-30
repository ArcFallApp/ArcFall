// Download Tauri commands: validate what the page sends, build the job from the profile, and
// hand it to the download manager actor.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};

use crate::deps::gate::DepsGate;
use crate::download::args_builder::{build_args, job_format_and_quality, redact_args};
use crate::download::manager::{DownloadJobResult, DownloadManagerHandle, StartDownloadPayload};
use crate::download::output_template::{effective_output_template, join_output_path, with_part_suffix};
use crate::download::metadata_service::{fetch_formats, valid_container, valid_format_override, FormatsAnswer, Metadata};
use crate::download::state::{DownloadJob, DownloadOptions, FormatOverride, SectionItem, SectionsChoice};
use crate::download::args_builder::network_args;
use crate::security::download_policy::{validate_output_dir, validate_picked_file, validate_relative_template};
use crate::security::url_policy::assert_valid_url;
use crate::services::store_service::StoreService;
use crate::commands::settings_commands::{update_profile_checked_impl, SecretsState, SettingsLock};
use crate::settings::secrets::{fill_secrets, Secrets};
use crate::settings::model::{CookieBrowser, ProfileSettings};
use crate::settings::store::SettingsData;

/// A JSON scalar from the page as text: strings as-is, numbers and `true` written out, anything
/// else (null, false, objects) empty.
fn js_string_or_empty(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(true)) => "true".to_string(),
        _ => String::new(),
    }
}

/// The id of an id-taking command: either `{ id }` or the bare id, plus a non-empty check.
pub fn id_param(value: &Value) -> Option<String> {
    let raw = match value {
        Value::Object(map) => map.get("id"),
        other => Some(other),
    };
    let id = js_string_or_empty(raw);
    (!id.is_empty()).then_some(id)
}

/// Validates a download start request, URL first. Only `id` and
/// `url` come from the renderer; the folder, file name, format, quality and options all come from
/// `profile`. The folder must sit inside an allowed root and not be a sensitive dir, the template
/// Rust built is checked to stay inside it, and the URL must be a plain http(s) URL (no argument-injection via a
/// leading `-`). The renderer's `format`/`quality`/`outputDir`/`outputTemplate`/`title` are ignored.
pub fn validate_download_start_payload(
    payload: &Value,
    profile: &ProfileSettings,
    allowed_roots: &[PathBuf],
    sensitive_dirs: &[PathBuf],
    home_dir: Option<&Path>,
) -> Result<StartDownloadPayload, String> {
    let id = js_string_or_empty(payload.get("id"));
    let url = js_string_or_empty(payload.get("url")).trim().to_string();

    let output_dir_raw = profile.output_dir.as_deref().ok_or_else(|| "The profile has no output folder.".to_string())?;
    let output_dir = validate_output_dir(output_dir_raw, allowed_roots, sensitive_dirs, home_dir)?
        .to_string_lossy()
        .into_owned();
    // Relative to `output_dir`, which the job gets as its working folder.
    // A hand-written template is checked again here: the store may have been edited by hand.
    if let Some(custom) = &profile.custom_template {
        crate::download::custom_template::validate_custom_template(custom).map_err(|e| e.message())?;
    }
    let mut output_template = Some(validate_relative_template(&effective_output_template(profile))?);
    let url = assert_valid_url(&url)?;
    let (mut format, mut quality) = job_format_and_quality(profile);
    let mut options = DownloadOptions::from_profile(profile);
    check_profile_files(&options, sensitive_dirs, home_dir)?;
    // "Try without downloading": only a real `true` turns it on.
    options.dry_run = payload.get("dryRun").and_then(Value::as_bool) == Some(true);
    let mut prefetched = None;
    // A trial tries the profile as it is: a format choice sent with it is ignored.
    if let Some(raw) = payload.get("formatChoice").filter(|v| !v.is_null() && !options.dry_run) {
        let choice = parse_format_choice(raw)?;
        format = choice.over.container.clone();
        quality = choice.label;
        options.format_override = Some(choice.over);
        prefetched = choice.prefetched;
    }
    // A trial ignores the chosen parts too.
    if !options.dry_run {
        if let Some(sections) = parse_sections(payload.get("sections").unwrap_or(&Value::Null))? {
            let named = with_part_suffix(output_template.as_deref().unwrap_or_default());
            output_template = Some(validate_relative_template(&named)?);
            options.sections = Some(sections);
        }
    }

    Ok(StartDownloadPayload {
        id: (!id.is_empty()).then_some(id),
        url,
        format,
        quality,
        output_dir,
        output_template,
        options,
        prefetched,
    })
}

/// A start the follow check makes itself: the same checks as `download:start`, with the channel's
/// folder (read by Rust from follow.json, never sent by the renderer) in place of the profile's,
/// and the details its own look-up already fetched.
pub fn follow_start_payload(
    profile: &ProfileSettings,
    url: &str,
    output_dir: Option<&str>,
    prefetched: Option<Metadata>,
    allowed_roots: &[PathBuf],
    sensitive_dirs: &[PathBuf],
    home_dir: Option<&Path>,
) -> Result<StartDownloadPayload, String> {
    let mut profile = profile.clone();
    if let Some(dir) = output_dir {
        profile.output_dir = Some(dir.to_string());
    }
    let mut safe = validate_download_start_payload(&json!({ "url": url }), &profile, allowed_roots, sensitive_dirs, home_dir)?;
    safe.prefetched = prefetched;
    Ok(safe)
}

const BAD_CHOICE: &str = "The chosen format is not valid.";
const BAD_SECTIONS: &str = "The chosen parts are not valid.";
/// At most this many parts in one job.
const SECTIONS_MAX: usize = 50;
/// Characters in a chapter title sent as a part.
const SECTION_TITLE_MAX: usize = 300;

/// The parts window's choice, checked again: `null`/absent or no items → `None` (the whole video).
/// Times are rounded to the millisecond; an exact duplicate part is kept once.
fn parse_sections(raw: &Value) -> Result<Option<SectionsChoice>, String> {
    if raw.is_null() {
        return Ok(None);
    }
    let obj = raw.as_object().ok_or(BAD_SECTIONS)?;
    let rows = obj.get("items").and_then(Value::as_array).ok_or(BAD_SECTIONS)?;
    if rows.len() > SECTIONS_MAX {
        return Err(BAD_SECTIONS.to_string());
    }
    let exact = match obj.get("exact") {
        None | Some(Value::Null) => false,
        Some(v) => v.as_bool().ok_or(BAD_SECTIONS)?,
    };
    let ms = |x: f64| (x * 1000.0).round() / 1000.0;
    let mut items: Vec<SectionItem> = Vec::new();
    for row in rows {
        let row = row.as_object().ok_or(BAD_SECTIONS)?;
        let start = row.get("start").and_then(Value::as_f64).filter(|s| s.is_finite() && *s >= 0.0).map(ms).ok_or(BAD_SECTIONS)?;
        let end = match row.get("end").ok_or(BAD_SECTIONS)? {
            Value::Null => None,
            v => Some(v.as_f64().filter(|e| e.is_finite()).map(ms).filter(|e| *e > start).ok_or(BAD_SECTIONS)?),
        };
        let title = match row.get("title") {
            None | Some(Value::Null) => None,
            Some(v) => {
                // Not trimmed: the chapter is matched by its exact title (`^…$`).
                let t = v.as_str().ok_or(BAD_SECTIONS)?;
                if t.trim().is_empty() || t.chars().count() > SECTION_TITLE_MAX || t.chars().any(char::is_control) {
                    return Err(BAD_SECTIONS.to_string());
                }
                Some(t.to_string())
            }
        };
        let item = SectionItem { title, start, end };
        if !items.contains(&item) {
            items.push(item);
        }
    }
    Ok((!items.is_empty()).then_some(SectionsChoice { items, exact }))
}
/// Caps on a choice's prefetched title / uploader (characters) and thumbnail link (bytes).
const PREFETCH_TITLE_MAX: usize = 300;
const PREFETCH_UPLOADER_MAX: usize = 200;
const PREFETCH_THUMB_MAX: usize = 2048;

/// A format window choice as `start_download` receives it, checked.
struct ParsedChoice {
    over: FormatOverride,
    label: String,
    prefetched: Option<Metadata>,
}


/// The card's quality text for a choice: control characters removed, trimmed, at most 48 chars.
pub fn clean_choice_label(raw: &str) -> String {
    let kept: String = raw.chars().filter(|c| !c.is_control()).collect();
    kept.trim().chars().take(48).collect::<String>().trim_end().to_string()
}

fn checked_override(format_id: &str, convert: bool, container: &str, audio_only: bool) -> Result<FormatOverride, String> {
    if !valid_format_override(format_id) || !valid_container(container) {
        return Err(BAD_CHOICE.to_string());
    }
    Ok(FormatOverride { format_id: format_id.to_string(), convert, container: container.to_string(), audio_only })
}

fn parse_format_choice(raw: &Value) -> Result<ParsedChoice, String> {
    let obj = raw.as_object().ok_or(BAD_CHOICE)?;
    let text = |key: &str| obj.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
    let over = checked_override(
        obj.get("formatId").and_then(Value::as_str).ok_or(BAD_CHOICE)?,
        obj.get("convert").and_then(Value::as_bool).unwrap_or(false),
        obj.get("container").and_then(Value::as_str).ok_or(BAD_CHOICE)?,
        obj.get("audioOnly").and_then(Value::as_bool).unwrap_or(false),
    )?;
    // The renderer's copy is capped: a crafted call cannot park megabytes on a card. A cut link
    // would be broken, so a too-long thumbnail link is dropped instead.
    let capped = |s: &str, max: usize| s.chars().take(max).collect::<String>().trim_end().to_string();
    let meta = Metadata {
        title: text("title").map(|t| capped(t, PREFETCH_TITLE_MAX)),
        uploader: text("uploader").map(|u| capped(u, PREFETCH_UPLOADER_MAX)),
        thumb: text("thumb")
            .filter(|t| (t.starts_with("https://") || t.starts_with("http://")) && t.len() <= PREFETCH_THUMB_MAX)
            .map(str::to_string),
        live: None,
    };
    let has_meta = meta.title.is_some() || meta.uploader.is_some() || meta.thumb.is_some();
    Ok(ParsedChoice { over, label: clean_choice_label(text("label").unwrap_or_default()), prefetched: has_meta.then_some(meta) })
}

/// How many started downloads keep their frozen settings (for restart and "copy command line").
const FROZEN_MAX: usize = 1000;

#[derive(Default)]
struct FrozenInner {
    by_id: HashMap<String, StartDownloadPayload>,
    order: VecDeque<String>,
}

/// The validated payload of each started download, as it was when it started. A restart uses this
/// copy, so changing the profile later never changes a download that already exists.
#[derive(Default)]
pub struct FrozenDownloads(Mutex<FrozenInner>);

impl FrozenDownloads {
    /// Keeps `payload` under its id (ignored without one). The oldest entry goes past `FROZEN_MAX`.
    pub fn insert(&self, payload: StartDownloadPayload) {
        let Some(id) = payload.id.clone().filter(|id| !id.is_empty()) else { return };
        let mut inner = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if inner.by_id.insert(id.clone(), payload).is_some() {
            inner.order.retain(|known| known != &id);
        }
        inner.order.push_back(id);
        while inner.order.len() > FROZEN_MAX {
            if let Some(oldest) = inner.order.pop_front() {
                inner.by_id.remove(&oldest);
            }
        }
    }

    pub fn get(&self, id: &str) -> Option<StartDownloadPayload> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).by_id.get(id).cloned()
    }

    /// Drops `id`'s copy (its card was removed, so it can never be restarted).
    pub fn remove(&self, id: &str) {
        let mut inner = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if inner.by_id.remove(id).is_some() {
            inner.order.retain(|known| known != id);
        }
    }
}

/// Characters PowerShell gives no meaning to in an unquoted command argument.
fn is_safe_unquoted(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '/' | '\\' | ':' | '=' | '%' | '+' | '-')
}

/// Quotes one argument for a PowerShell prompt (Windows' default shell). Anything with a character
/// outside the safe set goes in single quotes, where PowerShell expands nothing (`$`, `&`, `|`,
/// `;`, backtick, `,` and `@` stay literal); an embedded `'` is doubled. A link or folder name
/// therefore can never run a command when the copied line is pasted.
pub fn quote_arg(arg: &str) -> String {
    // `--%` would make PowerShell pass the rest of the line on unparsed.
    if !arg.is_empty() && !arg.starts_with("--%") && arg.chars().all(is_safe_unquoted) {
        arg.to_string()
    } else {
        format!("'{}'", arg.replace('\'', "''"))
    }
}

/// The yt-dlp command line a frozen download runs, for the "copy command line" action. The real
/// run gets its folder as the working folder; a pasted line has none, so its `--output` carries
/// the full path (as the renderer's old copy did).
pub fn command_line_for(payload: &StartDownloadPayload) -> Option<String> {
    let job = DownloadJob {
        id: payload.id.clone().unwrap_or_default(),
        url: payload.url.clone(),
        quality: payload.quality.clone(),
        format: payload.format.clone(),
        output_dir: payload.output_dir.clone(),
        title: "arcfall-download".to_string(),
        output_template: payload.output_template.clone(),
        options: payload.options.clone(),
    };
    let mut built = build_args(&job, "arcfall-download").ok()?;
    if let Some(at) = built.args.iter().position(|a| a == "--output") {
        if let Some(value) = built.args.get_mut(at + 1) {
            *value = join_output_path(&payload.output_dir, value);
        }
    }
    // The clipboard is open to other apps: the password stays out (pasting user types it in).
    let quoted: Vec<String> = redact_args(&built.args).iter().map(|a| quote_arg(a)).collect();
    Some(format!("yt-dlp {}", quoted.join(" ")))
}

/// The settings of the profile a download starts from. A profile that never had a folder picked,
/// or whose folder no longer exists (deleted, or on an unplugged drive), uses `fallback_dir`: the
/// same default folder the settings screen and main screen show for it. The stored value is left
/// alone, so the folder comes back when the drive does.
pub fn resolve_profile(settings: &SettingsData, profile_id: &str, fallback_dir: &Path) -> Result<ProfileSettings, String> {
    let mut profile = settings
        .profiles
        .iter()
        .find(|p| p.id == profile_id)
        .map(|p| p.settings.clone())
        .ok_or_else(|| "profile not found".to_string())?;
    if !profile.output_dir.as_deref().is_some_and(|dir| Path::new(dir).is_dir()) {
        profile.output_dir = Some(fallback_dir.to_string_lossy().to_string());
    }
    Ok(profile)
}

/// `resolve_profile` on the stored settings, with the profile's secrets filled in from
/// secrets.json (a secret that cannot be opened refuses the download).
pub fn download_profile(store_root: &Value, secrets: &Secrets, profile_id: &str, fallback_dir: &Path) -> Result<ProfileSettings, String> {
    let settings = crate::settings::store::load_or_migrate(store_root).0;
    let mut profile = resolve_profile(&settings, profile_id, fallback_dir)?;
    fill_secrets(&mut profile, profile_id, secrets, store_root)?;
    Ok(profile)
}

/// A restart checks its frozen folder again: it may have left the allowed list (or become a
/// sensitive folder) since the download first started.
pub fn revalidate_frozen(
    copy: &StartDownloadPayload,
    allowed_roots: &[PathBuf],
    sensitive_dirs: &[PathBuf],
    home_dir: Option<&Path>,
) -> Result<(), String> {
    validate_output_dir(&copy.output_dir, allowed_roots, sensitive_dirs, home_dir)?;
    if let Some(template) = &copy.output_template {
        validate_relative_template(template)?;
    }
    check_profile_files(&copy.options, sensitive_dirs, home_dir)
}

/// The picked cookie and archive files are re-checked at every start: their folder must still
/// pass the picked-file rule, and the cookie file must exist — so a moved or deleted cookie file
/// stops the download with a clear message instead of a yt-dlp error halfway through.
/// A cookie file that browser cookies replace is not sent, so it is not checked either.
fn check_profile_files(o: &DownloadOptions, sensitive_dirs: &[PathBuf], home_dir: Option<&Path>) -> Result<(), String> {
    if let (None, Some(cookies)) = (o.browser_cookies, &o.cookie_file) {
        validate_picked_file(cookies, sensitive_dirs, home_dir)?;
        if !Path::new(cookies).is_file() {
            return Err("The cookie file was not found.".to_string());
        }
    }
    if let (true, Some(archive)) = (o.use_archive, &o.archive_file) {
        validate_picked_file(archive, sensitive_dirs, home_dir)?;
    }
    Ok(())
}

/// Freezes `safe` under the id the manager used, but only when the manager really queued a new
/// job. A request for an id that is still running gets the existing job back, whose frozen copy
/// must stay the one it runs with.
pub fn freeze_if_queued(frozen: &FrozenDownloads, safe: StartDownloadPayload, result: &DownloadJobResult) {
    if result.queued {
        frozen.insert(StartDownloadPayload { id: Some(result.id.clone()), ..safe });
    }
}

/// What `download:start` answers: the job, and the browser its cookies come from (null for none),
/// read from the frozen copy the job runs with, so the card names what yt-dlp really gets even
/// when the renderer's profile list is a moment behind.
pub fn start_answer(frozen: &FrozenDownloads, result: &DownloadJobResult) -> Value {
    let browser = frozen.get(&result.id).and_then(|copy| copy.options.browser_cookies);
    json!({ "id": result.id, "title": result.title, "cookiesBrowser": browser })
}

fn downloads_dir(app: &AppHandle) -> PathBuf {
    app.path().download_dir().unwrap_or_else(|_| PathBuf::from("."))
}

/// Creates the output folder: best-effort, never fails the call.
/// Done here rather than in the actor so a slow network path cannot stall other downloads.
async fn ensure_dir(dir: &str) {
    if let Err(err) = tokio::fs::create_dir_all(dir).await {
        log::warn!("ensureDir failed for {dir}: {err}");
    }
}

// ---- download:start -------------------------------------------------------------------------

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn start_download(
    payload: Value,
    app: AppHandle,
    store: State<'_, Arc<StoreService>>,
    manager: State<'_, DownloadManagerHandle>,
    gate: State<'_, DepsGate>,
    frozen: State<'_, FrozenDownloads>,
    secrets: State<'_, SecretsState>,
    year_stats: State<'_, crate::services::year_stats::YearStatsState>,
) -> Result<Value, String> {
    let profile_id = js_string_or_empty(payload.get("profileId"));
    let profile = download_profile(&store.read(), &secrets.get(), &profile_id, &store.fallback_output_path())?;
    let allowed_roots = store.collect_allowed_roots(&downloads_dir(&app));
    let home = app.path().home_dir().ok();
    let safe = validate_download_start_payload(
        &payload,
        &profile,
        &allowed_roots,
        store.sensitive_output_directories(),
        home.as_deref(),
    )
    .map_err(|reason| {
        log::warn!(
            "Blocked download:start payload: reason={reason} allowedRootCount={}",
            allowed_roots.len()
        );
        reason
    })?;
    let result = queue_checked(&manager, &gate, &frozen, &year_stats, safe).await?;
    Ok(start_answer(&frozen, &result))
}

/// The tail every checked start shares: make the folder, wait out a dependency install, queue,
/// freeze the copy a restart uses.
async fn queue_checked(
    manager: &DownloadManagerHandle,
    gate: &DepsGate,
    frozen: &FrozenDownloads,
    year_stats: &crate::services::year_stats::YearStatsState,
    safe: StartDownloadPayload,
) -> Result<DownloadJobResult, String> {
    ensure_dir(&safe.output_dir).await;
    // A dependency install may be replacing yt-dlp/ffmpeg: hold the start until it ends.
    gate.wait_until_idle().await;
    let result = manager.queue_download(safe.clone()).await.map_err(|e| e.to_string())?;
    // A finished card started again under its own id (a restart's fallback) counts again.
    year_stats.forget(&result.id);
    freeze_if_queued(frozen, safe, &result);
    Ok(result)
}

/// A folder picked for a followed channel: inside the allowed roots, not a sensitive folder.
pub async fn check_follow_folder(app: &AppHandle, dir: &str) -> Result<(), String> {
    let store = app.state::<Arc<StoreService>>();
    let lock = app.state::<crate::commands::settings_commands::SettingsLock>();
    let home = app.path().home_dir().ok();
    crate::commands::settings_commands::accept_follow_folder_impl(&store, &lock, dir, &downloads_dir(app), home.as_deref()).await
}

/// A followed channel's profile (secrets filled in) and its login / network arguments for the
/// channel lists and video look-ups, after the picked-file check a start does.
pub fn follow_profile(app: &AppHandle, profile_id: &str) -> Result<(ProfileSettings, Vec<String>), String> {
    let store = app.state::<Arc<StoreService>>();
    let secrets = app.state::<SecretsState>();
    let profile = download_profile(&store.read(), &secrets.get(), profile_id, &store.fallback_output_path())?;
    let home = app.path().home_dir().ok();
    let net = list_formats_args(&profile, store.sensitive_output_directories(), home.as_deref())?;
    Ok((profile, net))
}

/// Starts a download from Rust (the channel follow check): `profile_id`'s settings, the channel's
/// folder when given (checked against the allowed roots like any start), and the details already
/// fetched. Returns the job id; its card appears through the usual download events.
pub async fn start_download_from_rust(
    app: &AppHandle,
    profile_id: &str,
    url: &str,
    output_dir: Option<&str>,
    prefetched: Option<Metadata>,
) -> Result<String, String> {
    let store = app.state::<Arc<StoreService>>();
    let secrets = app.state::<SecretsState>();
    let profile = download_profile(&store.read(), &secrets.get(), profile_id, &store.fallback_output_path())?;
    let allowed_roots = store.collect_allowed_roots(&downloads_dir(app));
    let home = app.path().home_dir().ok();
    let safe = follow_start_payload(&profile, url, output_dir, prefetched, &allowed_roots, store.sensitive_output_directories(), home.as_deref())
        .inspect_err(|reason| log::warn!("Blocked follow start: reason={reason}"))?;
    let result = queue_checked(
        &app.state::<DownloadManagerHandle>(),
        &app.state::<DepsGate>(),
        &app.state::<FrozenDownloads>(),
        &app.state::<crate::services::year_stats::YearStatsState>(),
        safe,
    )
    .await?;
    Ok(result.id)
}

// ---- download:restart / download:commandLine ------------------------------------------------

/// Starts a download again with the settings it was started with, not the profile's current ones.
/// Returns null when nothing is frozen for the id (its start failed, or the app was restarted
/// since): the renderer then starts it fresh with the active profile.
#[tauri::command]
pub async fn restart_download(
    id: Value,
    app: AppHandle,
    store: State<'_, Arc<StoreService>>,
    manager: State<'_, DownloadManagerHandle>,
    gate: State<'_, DepsGate>,
    frozen: State<'_, FrozenDownloads>,
    year_stats: State<'_, crate::services::year_stats::YearStatsState>,
) -> Result<Value, String> {
    let Some(copy) = id_param(&id).and_then(|id| frozen.get(&id)) else { return Ok(Value::Null) };
    // The folder may have been removed from the allowed list (or become sensitive) since.
    let allowed_roots = store.collect_allowed_roots(&downloads_dir(&app));
    let home = app.path().home_dir().ok();
    revalidate_frozen(&copy, &allowed_roots, store.sensitive_output_directories(), home.as_deref())?;
    ensure_dir(&copy.output_dir).await;
    gate.wait_until_idle().await;
    let result = manager.queue_download(copy).await.map_err(|e| e.to_string())?;
    // A restarted finished card is a new download: its next finish counts again.
    year_stats.forget(&result.id);
    Ok(json!({ "id": result.id, "title": result.title }))
}

/// "Retry with cookies": turns browser cookies on in the job's own profile (with `browser` when
/// given), then gives back the browser it now sends and the job's frozen copy with only its
/// cookie value updated, or `None` when nothing is frozen for `id`. Nothing is stored when no browser would be chosen. The copy is
/// not re-frozen here: the command does that only once the job is queued again.
pub async fn retry_with_browser_cookies_impl(
    store: &StoreService,
    lock: &SettingsLock,
    frozen: &FrozenDownloads,
    id: &str,
    profile_id: &str,
    browser: Option<&str>,
) -> Result<(CookieBrowser, Option<StartDownloadPayload>), String> {
    const NO_BROWSER: &str = "Choose a browser for cookies first.";
    let mut patch = json!({ "cookiesFromBrowser": true });
    if let Some(browser) = browser {
        if browser == CookieBrowser::None.as_arg() {
            return Err(NO_BROWSER.to_string());
        }
        patch["cookiesBrowser"] = json!(browser);
    }
    // Checked under the settings lock, with the write: a refused retry leaves the profile as it was.
    let profile = update_profile_checked_impl(store, lock, profile_id, &patch, |next| {
        next.browser_cookies().map(|_| ()).ok_or_else(|| NO_BROWSER.to_string())
    })
    .await?;
    let cookies = profile.settings.browser_cookies().ok_or(NO_BROWSER)?;
    let Some(mut copy) = frozen.get(id) else { return Ok((cookies, None)) };
    copy.options.browser_cookies = Some(cookies);
    Ok((cookies, Some(copy)))
}

/// Like `restart_download`, but with browser cookies turned on first (see the `_impl`). Returns
/// `{ browser, job }`: the browser now sent (the card names it), and the queued job, or null when
/// nothing is frozen: the renderer then starts the URL fresh with that profile.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn restart_with_browser_cookies(
    id: String,
    profile_id: String,
    browser: Option<String>,
    app: AppHandle,
    store: State<'_, Arc<StoreService>>,
    lock: State<'_, SettingsLock>,
    manager: State<'_, DownloadManagerHandle>,
    gate: State<'_, DepsGate>,
    frozen: State<'_, FrozenDownloads>,
) -> Result<Value, String> {
    let (used, copy) = retry_with_browser_cookies_impl(&store, &lock, &frozen, &id, &profile_id, browser.as_deref()).await?;
    let Some(copy) = copy else { return Ok(json!({ "browser": used, "job": null })) };
    let allowed_roots = store.collect_allowed_roots(&downloads_dir(&app));
    let home = app.path().home_dir().ok();
    revalidate_frozen(&copy, &allowed_roots, store.sensitive_output_directories(), home.as_deref())?;
    ensure_dir(&copy.output_dir).await;
    gate.wait_until_idle().await;
    let result = manager.queue_download(copy.clone()).await.map_err(|e| e.to_string())?;
    // Frozen only now: a refused retry leaves the old copy, so a plain Restart stays cookie-free.
    freeze_if_queued(&frozen, copy, &result);
    Ok(json!({ "browser": used, "job": { "id": result.id, "title": result.title } }))
}

/// The job's frozen copy with only its chosen format replaced, or `None` when nothing is frozen
/// for `id`. Not re-frozen here: the command does that once the job is queued again.
pub fn restart_with_format_impl(
    frozen: &FrozenDownloads,
    id: &str,
    format_id: &str,
    convert: bool,
    container: &str,
    audio_only: bool,
    label: &str,
) -> Result<Option<StartDownloadPayload>, String> {
    let over = checked_override(format_id, convert, container, audio_only)?;
    let Some(mut copy) = frozen.get(id) else { return Ok(None) };
    copy.format = over.container.clone();
    copy.quality = clean_choice_label(label);
    copy.options.format_override = Some(over);
    Ok(Some(copy))
}

/// "Pick a format" on a failed card: restarts it with the settings it was started with and the
/// newly chosen format. Null when nothing is frozen (the renderer then starts the URL fresh).
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn restart_with_format(
    id: String,
    format_id: String,
    convert: bool,
    container: String,
    audio_only: Option<bool>,
    label: String,
    app: AppHandle,
    store: State<'_, Arc<StoreService>>,
    manager: State<'_, DownloadManagerHandle>,
    gate: State<'_, DepsGate>,
    frozen: State<'_, FrozenDownloads>,
) -> Result<Value, String> {
    let Some(copy) = restart_with_format_impl(&frozen, &id, &format_id, convert, &container, audio_only.unwrap_or(false), &label)? else {
        return Ok(Value::Null);
    };
    let allowed_roots = store.collect_allowed_roots(&downloads_dir(&app));
    let home = app.path().home_dir().ok();
    revalidate_frozen(&copy, &allowed_roots, store.sensitive_output_directories(), home.as_deref())?;
    ensure_dir(&copy.output_dir).await;
    gate.wait_until_idle().await;
    let result = manager.queue_download(copy.clone()).await.map_err(|e| e.to_string())?;
    freeze_if_queued(&frozen, copy, &result);
    Ok(json!({ "id": result.id, "title": result.title }))
}

/// Runs `work` once no dependency install/update is running (yt-dlp may be swapped mid-update).
async fn after_deps_idle<T>(gate: &DepsGate, work: impl std::future::Future<Output = T>) -> T {
    gate.wait_until_idle().await;
    work.await
}

/// The formats of `url` for the format window, asked with the profile's login/network options.
#[tauri::command]
pub async fn list_formats(
    app: AppHandle,
    url: String,
    profile_id: String,
    store: State<'_, Arc<StoreService>>,
    gate: State<'_, DepsGate>,
    secrets: State<'_, SecretsState>,
) -> Result<FormatsAnswer, String> {
    let profile = download_profile(&store.read(), &secrets.get(), &profile_id, &store.fallback_output_path())?;
    let home = app.path().home_dir().ok();
    let net = list_formats_args(&profile, store.sensitive_output_directories(), home.as_deref())?;
    after_deps_idle(&gate, fetch_formats(url.trim(), &net, 30_000)).await
}

/// The profile's login/network arguments for the format list, after the same picked-file check a
/// start does (cookie file still allowed and present).
fn list_formats_args(profile: &ProfileSettings, sensitive_dirs: &[PathBuf], home_dir: Option<&Path>) -> Result<Vec<String>, String> {
    let options = DownloadOptions::from_profile(profile);
    check_profile_files(&options, sensitive_dirs, home_dir)?;
    Ok(network_args(&options))
}

#[tauri::command]
pub fn download_command_line(id: Value, frozen: State<'_, FrozenDownloads>) -> Option<String> {
    let copy = frozen.get(&id_param(&id)?)?;
    command_line_for(&copy)
}

// ---- download:cancel / pause / resume -------------------------------------------------------

#[tauri::command]
pub async fn cancel_download(id: Value, manager: State<'_, DownloadManagerHandle>) -> Result<bool, String> {
    let Some(id) = id_param(&id) else { return Ok(false) };
    manager.cancel_download(id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn pause_download(id: Value, manager: State<'_, DownloadManagerHandle>) -> Result<bool, String> {
    let Some(id) = id_param(&id) else { return Ok(false) };
    manager.pause_download(id).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn resume_download(
    id: Value,
    manager: State<'_, DownloadManagerHandle>,
    gate: State<'_, DepsGate>,
) -> Result<bool, String> {
    let Some(id) = id_param(&id) else { return Ok(false) };
    gate.wait_until_idle().await;
    manager.resume_download(id).await.map_err(|e| e.to_string())
}

/// The renderer removed this job's card. Rust drops its status, log and frozen copy; a job still
/// running, paused, queued or resolving is refused (`false`) and keeps everything.
#[tauri::command]
pub async fn forget_download(
    id: Value,
    manager: State<'_, DownloadManagerHandle>,
    frozen: State<'_, FrozenDownloads>,
    year_stats: State<'_, crate::services::year_stats::YearStatsState>,
) -> Result<bool, String> {
    let Some(id) = id_param(&id) else { return Ok(false) };
    let forgotten = manager.forget_download(id.clone()).await.map_err(|e| e.to_string())?;
    if forgotten {
        frozen.remove(&id);
        year_stats.forget(&id);
    }
    Ok(forgotten)
}

// ---- yearStats:record / yearStats:get ------------------------------------------------------

/// Counts a finished card for the year (Türük's New Year summary). Which cards count is
/// `year_stats::countable_bytes`; the year is the renderer's local one.
#[tauri::command]
pub async fn year_stats_record(
    id: String,
    year: i64,
    manager: State<'_, DownloadManagerHandle>,
    state: State<'_, crate::services::year_stats::YearStatsState>,
) -> Result<bool, String> {
    if id.is_empty() {
        return Ok(false);
    }
    let meta = manager.get_meta(id.clone()).await.map_err(|e| e.to_string())?;
    let Some(bytes) = crate::services::year_stats::countable_bytes(meta.as_ref()) else {
        return Ok(false);
    };
    Ok(state.record(&id, year, bytes))
}

#[tauri::command]
pub fn year_stats_get(
    year: i64,
    state: State<'_, crate::services::year_stats::YearStatsState>,
) -> crate::services::year_stats::YearTotal {
    state.get(year)
}

// ---- log:get / download:getMeta -------------------------------------------------------------

#[tauri::command]
pub async fn get_logs(id: Value, manager: State<'_, DownloadManagerHandle>) -> Result<Value, String> {
    let Some(id) = id_param(&id) else { return Ok(json!({ "lines": [], "meta": null })) };
    let lines = manager.get_logs(id.clone()).await.map_err(|e| e.to_string())?.lines;
    let meta = manager.get_meta(id).await.map_err(|e| e.to_string())?;
    Ok(json!({ "lines": lines, "meta": meta }))
}

#[tauri::command]
pub async fn get_download_meta(id: Value, manager: State<'_, DownloadManagerHandle>) -> Result<Value, String> {
    let Some(id) = id_param(&id) else { return Ok(Value::Null) };
    let meta = manager.get_meta(id).await.map_err(|e| e.to_string())?;
    Ok(json!(meta))
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    async fn the_format_list_waits_for_a_running_yt_dlp_update() {
        let gate = crate::deps::gate::DepsGate::default();
        let guard = gate.try_begin_install().unwrap();
        let asked = std::sync::atomic::AtomicBool::new(false);
        let list = super::after_deps_idle(&gate, async { asked.store(true, std::sync::atomic::Ordering::SeqCst) });
        tokio::pin!(list);
        let early = tokio::time::timeout(std::time::Duration::from_millis(100), &mut list).await;
        assert!(early.is_err() && !asked.load(std::sync::atomic::Ordering::SeqCst), "asked yt-dlp during an update");
        drop(guard);
        tokio::time::timeout(std::time::Duration::from_secs(2), list).await.unwrap();
        assert!(asked.load(std::sync::atomic::Ordering::SeqCst));
    }

    use super::*;
    use crate::settings::model::{AudioFormat, CookieBrowser, Profile, ProfileSettings};
    use crate::settings::store::{read_settings, DEFAULT_PROFILE_ID};
    use serde_json::json;

    fn secrets_at(label: &str) -> (PathBuf, crate::settings::secrets::Secrets) {
        let dir = std::env::temp_dir().join(format!("arcfall-dl-secrets-{label}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (secrets, _) = crate::settings::secrets::Secrets::load(dir.join("secrets.json"));
        (dir, secrets)
    }

    fn store_root_with_p() -> Value {
        json!({"settings": {"version": 1, "activeProfileId": "default", "profiles": [
            {"id": "default", "name": "Default", "settings": {}},
            {"id": "p", "name": "P", "settings": {}}
        ]}})
    }

    #[test]
    fn format_list_args_include_username() {
        use crate::settings::secrets::SecretField;
        let (dir, mut secrets) = secrets_at("user");
        secrets.set("p", SecretField::Username, "ali").unwrap();
        secrets.set("p", SecretField::Password, "-gizli").unwrap();
        let profile = download_profile(&store_root_with_p(), &secrets, "p", Path::new("C:/fallback")).unwrap();
        let net = list_formats_args(&profile, &[], None).unwrap();
        assert!(net.contains(&"--username=ali".to_string()) && net.contains(&"--password=-gizli".to_string()), "{net:?}");
        let plain = download_profile(&store_root_with_p(), &secrets, "default", Path::new("C:/fallback")).unwrap();
        assert!(!list_formats_args(&plain, &[], None).unwrap().iter().any(|a| a.starts_with("--username")));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_start_with_an_unreadable_secret_is_refused() {
        let (dir, _) = secrets_at("unreadable");
        std::fs::write(dir.join("secrets.json"), r#"{"version":1,"profiles":{"p":{"proxy":"dpapi1:00ff"}}}"#).unwrap();
        let (secrets, _) = crate::settings::secrets::Secrets::load(dir.join("secrets.json"));
        let err = download_profile(&store_root_with_p(), &secrets, "p", Path::new("C:/fallback")).unwrap_err();
        assert_eq!(err, crate::settings::secrets::UNREADABLE_MESSAGE);
        let _ = std::fs::remove_dir_all(dir);
    }

    fn root() -> PathBuf {
        let dir = std::env::temp_dir().join("arcfall-47c-root");
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn profile_in(dir: &Path) -> ProfileSettings {
        ProfileSettings { output_dir: Some(dir.to_string_lossy().to_string()), ..ProfileSettings::default() }
    }

    fn validate_with(payload: Value, profile: &ProfileSettings) -> Result<StartDownloadPayload, String> {
        validate_download_start_payload(&payload, profile, &[root()], &[], None)
    }

    fn validate(payload: Value) -> Result<StartDownloadPayload, String> {
        validate_with(payload, &profile_in(&root()))
    }

    #[test]
    fn the_profile_decides_dir_template_and_options_not_the_renderer() {
        let dir = root().join("videos");
        let elsewhere = root().join("elsewhere");
        let profile = ProfileSettings {
            output_dir: Some(dir.to_string_lossy().to_string()),
            file_name: crate::settings::file_name::parse_sections(&json!([{"kind": "field", "field": "uploader"}, {"kind": "sep", "sep": "dash"}, {"kind": "field", "field": "title"}])).unwrap(),
            quality: "720p".into(),
            embed_subs: true,
            ..ProfileSettings::default()
        };
        let safe = validate_with(
            json!({
                "id": "job-1",
                "url": "  https://www.youtube.com/watch?v=abc  ",
                "format": "mp3",
                "quality": "1080p",
                "outputDir": elsewhere.to_string_lossy(),
                "outputTemplate": "x",
                "title": "renderer titles are ignored",
            }),
            &profile,
        )
        .unwrap();
        assert_eq!(safe.id.as_deref(), Some("job-1"));
        assert_eq!(safe.url, "https://www.youtube.com/watch?v=abc");
        assert_eq!((safe.format.as_str(), safe.quality.as_str()), ("mp4", "720p"));
        assert_eq!(PathBuf::from(&safe.output_dir), dir);
        // The folder travels as the process's working folder; the template is relative to it and
        // keeps the chosen separator as it is (no more "_-_").
        assert_eq!(safe.output_template.as_deref(), Some("%(uploader,channel)s - %(title)s.%(ext)s"));
        assert!(safe.options.embed_subs);
    }

    #[test]
    fn download_uses_the_custom_template_and_guards_its_folders() {
        let profile = ProfileSettings { custom_template: Some("%(album|Unknown)s/%(title)s".into()), ..profile_in(&root()) };
        let safe = validate_with(json!({ "id": "c1", "url": "https://example.com/v" }), &profile).unwrap();
        assert_eq!(safe.output_template.as_deref(), Some("%(album|Unknown)s/%(title)s.%(ext)s"));
        assert_eq!(crate::download::output_template::folder_fields(safe.output_template.as_deref().unwrap()), vec!["album"]);
    }

    #[test]
    fn a_stored_custom_template_is_checked_again_at_download() {
        // A hand-edited store: the stricter check runs again, not only the folder rule.
        let profile = ProfileSettings { custom_template: Some("thumbnail:%(title)s".into()), ..profile_in(&root()) };
        assert!(validate_with(json!({ "id": "c2", "url": "https://example.com/v" }), &profile).is_err());
    }

    #[test]
    fn a_channel_folder_reaches_the_job_as_a_relative_template() {
        let dir = root().join("videos");
        let profile = ProfileSettings {
            file_name: crate::settings::file_name::parse_sections(&json!([{"kind": "field", "field": "uploader", "mods": {"folder": true}}, {"kind": "field", "field": "title"}])).unwrap(),
            ..profile_in(&dir)
        };
        let safe = validate_with(json!({ "id": "f1", "url": "https://example.com/v" }), &profile).unwrap();
        assert_eq!(safe.output_template.as_deref(), Some("%(uploader,channel)s/%(title)s.%(ext)s"));
        assert_eq!(PathBuf::from(&safe.output_dir), dir);
    }

    #[test]
    fn a_restart_keeps_the_folder_split_template_and_refuses_a_bad_one() {
        let profile = ProfileSettings {
            file_name: crate::settings::file_name::parse_sections(&json!([{"kind": "field", "field": "playlist_title", "mods": {"folder": true}}, {"kind": "field", "field": "title"}])).unwrap(),
            ..profile_in(&root())
        };
        let frozen = validate_with(json!({ "id": "f2", "url": "https://example.com/v" }), &profile).unwrap();
        assert!(revalidate_frozen(&frozen, &[root()], &[], None).is_ok());
        let tampered = StartDownloadPayload { output_template: Some("../x.%(ext)s".into()), ..frozen };
        assert!(revalidate_frozen(&tampered, &[root()], &[], None).is_err());
    }

    #[test]
    fn start_payload_dry_run_is_frozen() {
        let dry = validate(json!({ "url": "https://example.com/v", "dryRun": true })).unwrap();
        assert!(dry.options.dry_run);
        // A trial uses the profile, never a card's format choice.
        let with_choice = validate(json!({ "url": "https://example.com/v", "dryRun": true, "formatChoice": choice(json!({})) })).unwrap();
        assert!(with_choice.options.dry_run && with_choice.options.format_override.is_none() && with_choice.prefetched.is_none());
        for payload in [json!({ "url": "https://example.com/v" }), json!({ "url": "https://example.com/v", "dryRun": "yes" }), json!({ "url": "https://example.com/v", "dryRun": 1 })] {
            assert!(!validate(payload.clone()).unwrap().options.dry_run, "{payload}");
        }
    }

    #[test]
    fn an_audio_profile_downloads_audio_in_its_format() {
        let profile = ProfileSettings { audio_only: true, audio_format: AudioFormat::Opus, ..profile_in(&root()) };
        let safe = validate_with(json!({ "url": "https://example.com/v" }), &profile).unwrap();
        assert_eq!((safe.format.as_str(), safe.quality.as_str()), ("opus", "bestaudio/best"));
        assert!(safe.options.audio_only);
    }

    #[test]
    fn a_profile_without_output_dir_is_rejected() {
        let profile = ProfileSettings { output_dir: None, ..ProfileSettings::default() };
        assert!(validate_with(json!({ "url": "https://example.com/v" }), &profile).is_err());
    }

    #[test]
    fn a_profile_dir_outside_the_allowed_roots_is_rejected() {
        let outside = std::env::temp_dir().join("arcfall-47c-elsewhere");
        let err = validate_with(json!({ "url": "https://example.com/v" }), &profile_in(&outside)).unwrap_err();
        assert!(!err.is_empty());
    }

    #[test]
    fn a_numeric_id_is_stringified_and_a_missing_id_stays_absent() {
        let numeric = validate(json!({ "id": 42, "url": "https://example.com/v" })).unwrap();
        assert_eq!(numeric.id.as_deref(), Some("42"));
        let missing = validate(json!({ "url": "https://example.com/v" })).unwrap();
        assert_eq!(missing.id, None);
    }

    #[test]
    fn rejects_urls_that_are_not_plain_http_or_https() {
        for bad in ["", "-o evil", "file:///C:/Windows/win.ini", "ftp://example.com/x"] {
            assert!(validate(json!({ "url": bad })).is_err(), "url {bad:?} must be rejected");
        }
    }

    #[test]
    fn frozen_copy_survives_later_profile_changes() {
        let frozen = FrozenDownloads::default();
        let mut profile = ProfileSettings { quality: "720p".into(), ..profile_in(&root()) };
        frozen.insert(validate_with(json!({ "id": "f1", "url": "https://example.com/v" }), &profile).unwrap());
        profile.quality = "1080p".into();
        assert_eq!(frozen.get("f1").unwrap().quality, "720p");
        assert!(frozen.get("missing").is_none());
    }

    #[test]
    fn follow_start_uses_the_channel_folder_inside_an_allowed_root() {
        let profile = profile_in(&root());
        let sub = root().join("Chan");
        let meta = Metadata { title: Some("T".into()), ..Metadata::default() };
        let safe = follow_start_payload(&profile, "https://www.youtube.com/watch?v=a", Some(&sub.to_string_lossy()), Some(meta.clone()), &[root()], &[], None).unwrap();
        assert_eq!(Path::new(&safe.output_dir), sub.as_path());
        assert_eq!(safe.prefetched, Some(meta));
        assert_eq!(safe.id, None);
        let plain = follow_start_payload(&profile, "https://www.youtube.com/watch?v=a", None, None, &[root()], &[], None).unwrap();
        assert_eq!(Path::new(&plain.output_dir), root().as_path());
    }

    #[test]
    fn folder_outside_allowed_roots_is_refused() {
        let profile = profile_in(&root());
        let outside = std::env::temp_dir().join("arcfall-follow-not-allowed");
        let err = follow_start_payload(&profile, "https://www.youtube.com/watch?v=a", Some(&outside.to_string_lossy()), None, &[root()], &[], None).unwrap_err();
        assert!(err.contains("outside allowed roots"), "{err}");
        assert!(follow_start_payload(&profile, "-o evil", None, None, &[root()], &[], None).is_err());
    }

    #[test]
    fn frozen_remove_drops_the_copy() {
        let frozen = FrozenDownloads::default();
        let base = validate(json!({ "url": "https://example.com/v" })).unwrap();
        frozen.insert(StartDownloadPayload { id: Some("r1".into()), ..base.clone() });
        frozen.insert(StartDownloadPayload { id: Some("r2".into()), ..base });
        frozen.remove("r1");
        assert!(frozen.get("r1").is_none());
        assert!(frozen.get("r2").is_some());
        assert_eq!(frozen.0.lock().unwrap().order.len(), 1);
    }

    #[test]
    fn frozen_downloads_keep_at_most_1000() {
        let frozen = FrozenDownloads::default();
        let base = validate(json!({ "url": "https://example.com/v" })).unwrap();
        for n in 0..1001 {
            frozen.insert(StartDownloadPayload { id: Some(format!("j{n}")), ..base.clone() });
        }
        assert!(frozen.get("j0").is_none());
        assert!(frozen.get("j1").is_some());
        assert!(frozen.get("j1000").is_some());
        // Inserting an id again replaces it without pushing anything else out.
        frozen.insert(StartDownloadPayload { id: Some("j1".into()), ..base.clone() });
        assert!(frozen.get("j2").is_some());
    }

    #[test]
    fn a_request_that_queued_nothing_keeps_the_frozen_copy() {
        let frozen = FrozenDownloads::default();
        let first = validate_with(json!({ "id": "f1", "url": "https://example.com/v" }), &ProfileSettings { quality: "720p".into(), ..profile_in(&root()) }).unwrap();
        freeze_if_queued(&frozen, first, &DownloadJobResult { id: "f1".into(), title: "~".into(), queued: true });
        let second = validate_with(json!({ "id": "f1", "url": "https://example.com/v" }), &ProfileSettings { quality: "1080p".into(), ..profile_in(&root()) }).unwrap();
        freeze_if_queued(&frozen, second, &DownloadJobResult { id: "f1".into(), title: "~".into(), queued: false });
        assert_eq!(frozen.get("f1").unwrap().quality, "720p");
    }

    #[test]
    fn the_start_answer_names_the_browser_the_job_really_sends() {
        let frozen = FrozenDownloads::default();
        let on = ProfileSettings {
            cookies_browser: CookieBrowser::Brave,
            cookies_from_browser: true,
            ..profile_in(&root())
        };
        let first = validate_with(json!({ "id": "s1", "url": "https://example.com/v" }), &on).unwrap();
        let queued = DownloadJobResult { id: "s1".into(), title: "~".into(), queued: true };
        freeze_if_queued(&frozen, first, &queued);
        assert_eq!(start_answer(&frozen, &queued), json!({ "id": "s1", "title": "~", "cookiesBrowser": "brave" }));
        // A second start of the live id gets the running job back: its browser, not the new one.
        let off = validate_with(json!({ "id": "s1", "url": "https://example.com/v" }), &profile_in(&root())).unwrap();
        let again = DownloadJobResult { queued: false, ..queued.clone() };
        freeze_if_queued(&frozen, off, &again);
        assert_eq!(start_answer(&frozen, &again)["cookiesBrowser"], "brave");
        let none = DownloadJobResult { id: "x".into(), title: "~".into(), queued: true };
        assert_eq!(start_answer(&frozen, &none)["cookiesBrowser"], Value::Null);
    }

    #[test]
    fn the_frozen_copy_is_stored_under_the_id_the_manager_chose() {
        let frozen = FrozenDownloads::default();
        let safe = validate(json!({ "url": "https://example.com/v" })).unwrap();
        freeze_if_queued(&frozen, safe, &DownloadJobResult { id: "generated".into(), title: "~".into(), queued: true });
        assert_eq!(frozen.get("generated").unwrap().id.as_deref(), Some("generated"));
    }

    fn settings_with(profiles: Vec<Profile>) -> SettingsData {
        SettingsData { profiles, ..crate::settings::store::migrate_legacy(&json!({})) }
    }

    #[test]
    fn a_deleted_profile_id_is_not_found() {
        let data = settings_with(vec![Profile { id: "default".into(), name: "Default".into(), settings: ProfileSettings::default() }]);
        assert_eq!(resolve_profile(&data, "gone", Path::new("C:/fallback")).unwrap_err(), "profile not found");
    }

    #[test]
    fn a_profile_without_a_folder_uses_the_fallback_folder() {
        let data = settings_with(vec![Profile { id: "p".into(), name: "P".into(), settings: ProfileSettings::default() }]);
        let fallback = root().join("fallback");
        let profile = resolve_profile(&data, "p", &fallback).unwrap();
        assert_eq!(profile.output_dir.map(PathBuf::from), Some(fallback));
        std::fs::create_dir_all(root().join("own")).unwrap();
        let own = settings_with(vec![Profile { id: "p".into(), name: "P".into(), settings: profile_in(&root().join("own")) }]);
        assert_eq!(resolve_profile(&own, "p", Path::new("C:/fallback")).unwrap().output_dir.map(PathBuf::from), Some(root().join("own")));
    }

    #[test]
    fn a_profile_whose_folder_is_missing_downloads_to_the_folder_the_screen_shows() {
        // settings_get shows the fallback for a folder that no longer exists (deleted, or on an
        // unplugged drive); the download must go there too, not re-create or fail on the old path.
        let missing = root().join("arcfall-folder-that-does-not-exist");
        let data = settings_with(vec![Profile { id: "p".into(), name: "P".into(), settings: profile_in(&missing) }]);
        let fallback = root().join("fallback");
        let profile = resolve_profile(&data, "p", &fallback).unwrap();
        assert_eq!(profile.output_dir.map(PathBuf::from), Some(fallback));
    }

    #[test]
    fn a_restart_is_refused_when_its_folder_is_no_longer_allowed() {
        let frozen = validate(json!({ "id": "r1", "url": "https://example.com/v" })).unwrap();
        assert!(revalidate_frozen(&frozen, &[root()], &[], None).is_ok());
        let other_root = std::env::temp_dir().join("arcfall-47c-other-root");
        assert!(revalidate_frozen(&frozen, &[other_root], &[], None).is_err());
        assert!(revalidate_frozen(&frozen, &[root()], &[root()], None).is_err());
    }

    #[test]
    fn command_line_quotes_and_matches_build_args() {
        let dir = root().join("my videos");
        let safe = validate_with(json!({ "id": "c1", "url": "https://example.com/v" }), &profile_in(&dir)).unwrap();
        let line = command_line_for(&safe).unwrap();
        assert!(line.starts_with("yt-dlp "), "{line}");
        assert!(line.ends_with(" -- https://example.com/v"), "{line}");
        let full = join_output_path(&safe.output_dir, safe.output_template.as_deref().unwrap());
        let expected_output = format!("--output '{full}'");
        assert!(line.contains(&expected_output), "{line}");
    }

    #[test]
    fn command_line_masks_password() {
        let profile = ProfileSettings { video_password: "çok-gizli".into(), ..profile_in(&root()) };
        let safe = validate_with(json!({ "id": "c3", "url": "https://example.com/v" }), &profile).unwrap();
        let line = command_line_for(&safe).unwrap();
        assert!(line.contains("--video-password=***"), "{line}");
        assert!(!line.contains("çok-gizli"), "{line}");
    }

    #[test]
    fn start_rejects_missing_cookie_file() {
        let missing = root().join("no-such-cookies.txt");
        let _ = std::fs::remove_file(&missing);
        let profile = ProfileSettings { cookie_file: Some(missing.to_string_lossy().to_string()), ..profile_in(&root()) };
        let err = validate_with(json!({ "id": "k1", "url": "https://example.com/v" }), &profile).unwrap_err();
        assert!(err.contains("cookie file"), "{err}");
        // The path is private (user name, folders) and this text reaches main.log.
        assert!(!err.contains("no-such-cookies"), "{err}");
        std::fs::write(&missing, "# Netscape HTTP Cookie File\n").unwrap();
        assert!(validate_with(json!({ "id": "k2", "url": "https://example.com/v" }), &profile).is_ok());
        let _ = std::fs::remove_file(&missing);
    }

    #[test]
    fn start_rejects_cookie_file_in_sensitive_folder() {
        let sensitive = root().join("secret-place");
        std::fs::create_dir_all(&sensitive).unwrap();
        let file = sensitive.join("cookies.txt");
        std::fs::write(&file, "x").unwrap();
        let profile = ProfileSettings { cookie_file: Some(file.to_string_lossy().to_string()), ..profile_in(&root()) };
        let payload = json!({ "id": "k3", "url": "https://example.com/v" });
        assert!(validate_download_start_payload(&payload, &profile, &[root()], std::slice::from_ref(&sensitive), None).is_err());
        assert!(validate_download_start_payload(&payload, &profile, &[root()], &[], None).is_ok());
    }

    #[test]
    fn list_formats_checks_the_cookie_file() {
        let sensitive = root().join("secret-list");
        std::fs::create_dir_all(&sensitive).unwrap();
        let file = sensitive.join("cookies.txt");
        std::fs::write(&file, "x").unwrap();
        let profile = ProfileSettings { cookie_file: Some(file.to_string_lossy().to_string()), ..profile_in(&root()) };
        assert!(list_formats_args(&profile, std::slice::from_ref(&sensitive), None).is_err());
        let net = list_formats_args(&profile, &[], None).unwrap();
        assert!(net.iter().any(|a| a.starts_with("--cookies")), "{net:?}");
        std::fs::remove_file(&file).unwrap();
        let err = list_formats_args(&profile, &[], None).unwrap_err();
        assert_eq!(err, "The cookie file was not found.");
    }

    #[test]
    fn restart_rejects_a_cookie_file_removed_since_the_start() {
        let file = root().join("restart-cookies.txt");
        std::fs::write(&file, "x").unwrap();
        let profile = ProfileSettings { cookie_file: Some(file.to_string_lossy().to_string()), ..profile_in(&root()) };
        let frozen = validate_with(json!({ "id": "k4", "url": "https://example.com/v" }), &profile).unwrap();
        assert!(revalidate_frozen(&frozen, &[root()], &[], None).is_ok());
        std::fs::remove_file(&file).unwrap();
        let err = revalidate_frozen(&frozen, &[root()], &[], None).unwrap_err();
        assert!(err.contains("cookie file"), "{err}");
        assert!(!err.contains("restart-cookies"), "{err}");
    }

    #[test]
    fn browser_cookies_skip_cookie_file_check() {
        let missing = root().join("gone-cookies.txt");
        let _ = std::fs::remove_file(&missing);
        let profile = ProfileSettings {
            cookie_file: Some(missing.to_string_lossy().to_string()),
            cookies_browser: CookieBrowser::Firefox,
            cookies_from_browser: true,
            ..profile_in(&root())
        };
        assert!(validate_with(json!({ "id": "kb", "url": "https://example.com/v" }), &profile).is_ok());
    }

    struct TempStore(PathBuf);
    impl Drop for TempStore {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn temp_store(label: &str) -> (TempStore, StoreService, SettingsLock) {
        let dir = std::env::temp_dir().join(format!("arcfall-retry-cookies-{label}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let store = StoreService::new(dir.join("appdata"));
        (TempStore(dir), store, SettingsLock::default())
    }

    fn cookies_of(store: &StoreService, id: &str) -> (CookieBrowser, bool) {
        let s = read_settings(store).profiles.into_iter().find(|p| p.id == id).unwrap().settings;
        (s.cookies_browser, s.cookies_from_browser)
    }

    #[tokio::test]
    async fn retry_with_cookies_updates_frozen_copy() {
        let (_dir, store, lock) = temp_store("frozen");
        let frozen = FrozenDownloads::default();
        let first = validate(json!({ "id": "rc1", "url": "https://example.com/v" })).unwrap();
        frozen.insert(first.clone());
        let (browser, copy) = retry_with_browser_cookies_impl(&store, &lock, &frozen, "rc1", DEFAULT_PROFILE_ID, Some("firefox"))
            .await
            .unwrap();
        let copy = copy.expect("a frozen copy");
        assert_eq!(browser, CookieBrowser::Firefox);
        assert_eq!(copy.options.browser_cookies, Some(CookieBrowser::Firefox));
        // Only the cookie value changed; the rest is the frozen start.
        let same_rest = StartDownloadPayload { options: first.options.clone(), ..copy.clone() };
        assert_eq!(format!("{same_rest:?}"), format!("{first:?}"));
        assert_eq!(DownloadOptions { browser_cookies: None, ..copy.options.clone() }, first.options);
        // The frozen copy changes only once the job is really queued again (see the command): a
        // refused retry must not leave a later plain Restart sending cookies.
        assert_eq!(frozen.get("rc1").unwrap().options.browser_cookies, None);
        assert_eq!(cookies_of(&store, DEFAULT_PROFILE_ID), (CookieBrowser::Firefox, true));
    }

    #[tokio::test]
    async fn retry_with_cookies_keeps_the_chosen_browser_when_none_given() {
        let (_dir, store, lock) = temp_store("keep");
        crate::commands::settings_commands::update_profile_impl(&store, &lock, DEFAULT_PROFILE_ID, &json!({"cookiesBrowser": "edge"}))
            .await
            .unwrap();
        let frozen = FrozenDownloads::default();
        let (browser, out) = retry_with_browser_cookies_impl(&store, &lock, &frozen, "nothing", DEFAULT_PROFILE_ID, None).await.unwrap();
        assert!(out.is_none());
        assert_eq!(browser, CookieBrowser::Edge, "the browser Rust used, not one the renderer guessed");
        assert_eq!(cookies_of(&store, DEFAULT_PROFILE_ID), (CookieBrowser::Edge, true));
    }

    #[tokio::test]
    async fn retry_with_cookies_unfrozen_returns_none() {
        let (_dir, store, lock) = temp_store("unfrozen");
        let frozen = FrozenDownloads::default();
        let (browser, out) = retry_with_browser_cookies_impl(&store, &lock, &frozen, "never", DEFAULT_PROFILE_ID, Some("brave")).await.unwrap();
        assert!(out.is_none());
        assert_eq!(browser, CookieBrowser::Brave);
        assert_eq!(cookies_of(&store, DEFAULT_PROFILE_ID), (CookieBrowser::Brave, true));
    }

    #[tokio::test]
    async fn retry_with_cookies_changes_only_the_cards_own_profile() {
        let (_dir, store, lock) = temp_store("own");
        let music = crate::commands::settings_commands::create_profile_impl(&store, &lock, &crate::commands::settings_commands::SecretsState(std::sync::Mutex::new(crate::settings::secrets::Secrets::load(crate::commands::settings_commands::secrets_path(&store)).0)), "Music", None).await.unwrap();
        let before = cookies_of(&store, DEFAULT_PROFILE_ID);
        let frozen = FrozenDownloads::default();
        let (browser, _) = retry_with_browser_cookies_impl(&store, &lock, &frozen, "m1", &music.id, Some("firefox")).await.unwrap();
        assert_eq!(browser, CookieBrowser::Firefox);
        assert_eq!(cookies_of(&store, &music.id), (CookieBrowser::Firefox, true));
        assert_eq!(cookies_of(&store, DEFAULT_PROFILE_ID), before);
    }

    #[tokio::test]
    async fn retry_with_cookies_without_browser_errors() {
        let (_dir, store, lock) = temp_store("nobrowser");
        let frozen = FrozenDownloads::default();
        let before = read_settings(&store);
        for browser in [None, Some("none"), Some("safari")] {
            let err = retry_with_browser_cookies_impl(&store, &lock, &frozen, "x", DEFAULT_PROFILE_ID, browser).await.unwrap_err();
            assert!(!err.is_empty());
        }
        let err = retry_with_browser_cookies_impl(&store, &lock, &frozen, "x", DEFAULT_PROFILE_ID, None).await.unwrap_err();
        assert_eq!(err, "Choose a browser for cookies first.");
        assert_eq!(read_settings(&store), before);
    }

    #[test]
    fn quote_arg_quotes_for_powershell() {
        assert_eq!(quote_arg("plain"), "plain");
        assert_eq!(quote_arg("--output"), "--output");
        assert_eq!(quote_arg("C:\\Users\\me\\Videos/x.mp4"), "C:\\Users\\me\\Videos/x.mp4");
        assert_eq!(quote_arg("a b"), "'a b'");
        assert_eq!(quote_arg("say \"hi\""), "'say \"hi\"'");
        assert_eq!(quote_arg("it's"), "'it''s'");
        assert_eq!(quote_arg("tr,en"), "'tr,en'");
        assert_eq!(quote_arg("bestvideo[ext=mp4]"), "'bestvideo[ext=mp4]'");
        assert_eq!(quote_arg(""), "''");
        // P4: every other shell character is outside the safe set.
        assert_eq!(quote_arg("a<b>c|d&e^f"), "'a<b>c|d&e^f'");
        // PowerShell's stop-parsing token is made only of safe characters.
        assert_eq!(quote_arg("--%"), "'--%'");
    }

    #[test]
    fn a_pasted_command_line_cannot_run_anything_from_the_url_or_folder() {
        let dir = root().join("a$b & c");
        let safe = validate_with(json!({ "id": "c2", "url": "https://e.com/?a=$(calc)&b|c;d`e" }), &profile_in(&dir)).unwrap();
        let line = command_line_for(&safe).unwrap();
        assert!(line.ends_with(" -- 'https://e.com/?a=$(calc)&b|c;d`e'"), "{line}");
        // Outside single quotes only safe characters remain.
        let mut inside = false;
        for c in line.chars() {
            if c == '\'' {
                inside = !inside;
            } else if !inside {
                assert!(c == ' ' || is_safe_unquoted(c), "unquoted {c:?} in {line}");
            }
        }
    }

    #[test]
    fn id_param_accepts_a_bare_string_or_an_object_with_an_id() {
        assert_eq!(id_param(&json!("abc")), Some("abc".to_string()));
        assert_eq!(id_param(&json!({ "id": "abc" })), Some("abc".to_string()));
        assert_eq!(id_param(&json!(7)), Some("7".to_string()));
        assert_eq!(id_param(&json!(null)), None);
        assert_eq!(id_param(&json!("")), None);
    }

    // ---- a chosen format (Format sor) --------------------------------------------------------

    fn choice(extra: Value) -> Value {
        let mut c = json!({ "formatId": "399+140", "convert": false, "container": "mp4", "label": "1080p60 · AV1 + AAC" });
        if let (Some(c), Some(extra)) = (c.as_object_mut(), extra.as_object()) {
            for (k, v) in extra {
                c.insert(k.clone(), v.clone());
            }
        }
        c
    }

    #[test]
    fn start_payload_with_choice() {
        let safe = validate(json!({
            "id": "j1",
            "url": "https://www.youtube.com/watch?v=abc",
            "formatChoice": choice(json!({ "title": "Big Buck Bunny", "uploader": "Blender", "thumb": "https://i.ytimg.com/x.jpg" })),
        }))
        .unwrap();
        let chosen = safe.options.format_override.clone().unwrap();
        assert_eq!((chosen.format_id.as_str(), chosen.convert, chosen.container.as_str()), ("399+140", false, "mp4"));
        assert_eq!((safe.format.as_str(), safe.quality.as_str()), ("mp4", "1080p60 · AV1 + AAC"));
        let pre = safe.prefetched.clone().unwrap();
        assert_eq!(pre.title.as_deref(), Some("Big Buck Bunny"));
        assert_eq!(pre.uploader.as_deref(), Some("Blender"));
        assert_eq!(pre.thumb.as_deref(), Some("https://i.ytimg.com/x.jpg"));
        // Without a choice nothing is overridden or prefetched.
        let plain = validate(json!({ "url": "https://www.youtube.com/watch?v=abc" })).unwrap();
        assert!(plain.options.format_override.is_none() && plain.prefetched.is_none());
    }

    #[test]
    fn start_payload_rejects_bad_choice() {
        for bad in [
            choice(json!({ "formatId": "best/worst" })),
            choice(json!({ "formatId": "-x" })),
            choice(json!({ "container": "../x" })),
            choice(json!({ "container": "" })),
            choice(json!({ "formatId": 5 })),
            json!("399"),
        ] {
            let err = validate(json!({ "url": "https://example.com/v", "formatChoice": bad })).unwrap_err();
            assert_eq!(err, "The chosen format is not valid.");
        }
    }

    #[test]
    fn choice_without_convert_or_null() {
        let mut no_convert = choice(json!({}));
        no_convert.as_object_mut().unwrap().remove("convert");
        let safe = validate(json!({ "url": "https://example.com/v", "formatChoice": no_convert })).unwrap();
        assert!(!safe.options.format_override.unwrap().convert);
        // No title/uploader/thumb: nothing is prefetched, the job fetches its metadata.
        assert!(safe.prefetched.is_none());
        let null = validate(json!({ "url": "https://example.com/v", "formatChoice": null })).unwrap();
        assert!(null.options.format_override.is_none() && null.prefetched.is_none());
    }

    #[test]
    fn prefetched_text_is_capped() {
        let long = "é".repeat(5000);
        let long_thumb = format!("https://i.ytimg.com/{}", "x".repeat(5000));
        let safe = validate(json!({
            "url": "https://example.com/v",
            "formatChoice": choice(json!({ "title": long, "uploader": long, "thumb": long_thumb })),
        }))
        .unwrap();
        let pre = safe.prefetched.unwrap();
        assert_eq!(pre.title.as_deref().map(|t| t.chars().count()), Some(300));
        assert_eq!(pre.uploader.as_deref().map(|u| u.chars().count()), Some(200));
        // A cut link would be broken: a too-long thumbnail link is dropped.
        assert_eq!(pre.thumb, None);
    }

    #[test]
    fn prefetched_thumb_must_be_http() {
        let safe = validate(json!({
            "url": "https://example.com/v",
            "formatChoice": choice(json!({ "title": "T", "thumb": "file:///C:/secret.png" })),
        }))
        .unwrap();
        let pre = safe.prefetched.unwrap();
        assert_eq!(pre.title.as_deref(), Some("T"));
        assert_eq!(pre.thumb, None);
    }

    #[test]
    fn label_is_cleaned() {
        assert_eq!(clean_choice_label("  1080p\u{0007}\n60  "), "1080p60");
        assert_eq!(clean_choice_label(&"x".repeat(60)).chars().count(), 48);
        assert_eq!(clean_choice_label(&"ğ".repeat(60)).chars().count(), 48);
    }

    fn frozen_with_choice() -> (FrozenDownloads, StartDownloadPayload) {
        let frozen = FrozenDownloads::default();
        let mut safe = validate(json!({ "id": "j1", "url": "https://example.com/v", "formatChoice": choice(json!({ "title": "T" })) })).unwrap();
        safe.options.proxy = "http://127.0.0.1:8080".to_string();
        frozen.insert(safe.clone());
        (frozen, safe)
    }

    #[test]
    fn restart_of_a_trial_is_a_trial_again() {
        let frozen = FrozenDownloads::default();
        frozen.insert(validate(json!({ "id": "t1", "url": "https://example.com/v", "dryRun": true })).unwrap());
        assert!(frozen.get("t1").unwrap().options.dry_run, "restart_download queues the frozen copy as is");
        let with_cookies = restart_with_format_impl(&frozen, "t1", "18", false, "mp4", false, "360p").unwrap().unwrap();
        assert!(with_cookies.options.dry_run);
    }

    #[test]
    fn restart_keeps_format_override() {
        let (frozen, _) = frozen_with_choice();
        let copy = frozen.get("j1").unwrap();
        assert!(copy.prefetched.is_some(), "a restart needs no metadata request");
        let job = DownloadJob {
            id: "j1".into(),
            url: copy.url.clone(),
            quality: copy.quality.clone(),
            format: copy.format.clone(),
            output_dir: copy.output_dir.clone(),
            title: "T".into(),
            output_template: copy.output_template.clone(),
            options: copy.options.clone(),
        };
        let args = build_args(&job, "T").unwrap().args;
        let at = args.iter().position(|a| a == "--format").unwrap();
        assert_eq!(args[at + 1], "399+140");
        assert!(command_line_for(&copy).unwrap().contains("--format 399+140"));
    }

    #[test]
    fn restart_with_format_replaces_only_choice() {
        let (frozen, before) = frozen_with_choice();
        let copy = restart_with_format_impl(&frozen, "j1", "248+251", true, "webm", false, "1080p · VP9 + Opus").unwrap().unwrap();
        let chosen = copy.options.format_override.clone().unwrap();
        assert_eq!((chosen.format_id.as_str(), chosen.convert, chosen.container.as_str()), ("248+251", true, "webm"));
        assert_eq!((copy.format.as_str(), copy.quality.as_str()), ("webm", "1080p · VP9 + Opus"));
        assert_eq!(copy.options.proxy, before.options.proxy);
        assert_eq!(copy.output_dir, before.output_dir);
        assert_eq!(copy.url, before.url);
        // The stored copy changes only once the job is queued again.
        assert_eq!(frozen.get("j1").unwrap().options.format_override, before.options.format_override);
        assert_eq!(
            restart_with_format_impl(&frozen, "j1", "a/b", false, "mp4", false, "x").unwrap_err(),
            "The chosen format is not valid."
        );
    }

    #[test]
    fn restart_with_format_unfrozen_is_none() {
        let frozen = FrozenDownloads::default();
        assert!(restart_with_format_impl(&frozen, "nope", "18", false, "mp4", false, "360p").unwrap().is_none());
    }

    #[test]
    fn a_choice_says_whether_it_is_audio_only() {
        let audio = validate(json!({ "url": "https://example.com/v", "formatChoice": choice(json!({ "formatId": "251", "container": "webm", "audioOnly": true })) })).unwrap();
        assert!(audio.options.format_override.unwrap().audio_only);
        // Missing or not a boolean: a choice with video (the profile's subtitle rule applies).
        let unsaid = validate(json!({ "url": "https://example.com/v", "formatChoice": choice(json!({})) })).unwrap();
        assert!(!unsaid.options.format_override.unwrap().audio_only);
        let (frozen, _) = frozen_with_choice();
        let copy = restart_with_format_impl(&frozen, "j1", "251", false, "webm", true, "Opus").unwrap().unwrap();
        assert!(copy.options.format_override.unwrap().audio_only);
    }


    fn sections_payload(sections: Value) -> Value {
        json!({ "id": "s1", "url": "https://example.com/v", "sections": sections })
    }

    #[test]
    fn sections_are_parsed_deduped_and_frozen() {
        let safe = validate(sections_payload(json!({ "exact": true, "items": [
            { "title": " Intro ", "start": 0, "end": 10 },
            { "start": 75, "end": 220 },
            { "start": 75, "end": 220 },
            { "start": 300.00049, "end": null }
        ]})))
        .unwrap();
        let item = |title: Option<&str>, start: f64, end: Option<f64>| crate::download::state::SectionItem { title: title.map(str::to_string), start, end };
        assert_eq!(
            safe.options.sections,
            Some(crate::download::state::SectionsChoice {
                items: vec![item(Some(" Intro "), 0.0, Some(10.0)), item(None, 75.0, Some(220.0)), item(None, 300.0, None)],
                exact: true,
            })
        );
        let tpl = safe.output_template.unwrap();
        assert!(tpl.ends_with(&format!("{}.%(ext)s", crate::download::output_template::PART_SUFFIX)), "{tpl}");
    }

    #[test]
    fn bad_sections_are_refused() {
        let many: Vec<Value> = (0..51).map(|i| json!({ "start": i, "end": i + 1 })).collect();
        let long = "x".repeat(301);
        for bad in [
            json!({ "items": many }),
            json!({ "items": [{ "start": -1, "end": 5 }] }),
            json!({ "items": [{ "start": "x", "end": 5 }] }),
            json!({ "items": [{ "start": 5, "end": 5 }] }),
            json!({ "items": [{ "start": 5, "end": 1 }] }),
            json!({ "items": [{ "start": 5 }] }),
            json!({ "items": [{ "title": "", "start": 0, "end": 5 }] }),
            json!({ "items": [{ "title": "   ", "start": 0, "end": 5 }] }),
            json!({ "items": [{ "title": "a\nb", "start": 0, "end": 5 }] }),
            json!({ "items": [{ "title": long, "start": 0, "end": 5 }] }),
            json!({ "items": [{ "title": 3, "start": 0, "end": 5 }] }),
            json!({ "items": "x" }),
            json!({ "items": [], "exact": "yes" }),
            json!("all"),
        ] {
            assert_eq!(validate(sections_payload(bad.clone())).unwrap_err(), BAD_SECTIONS, "{bad}");
        }
    }

    #[test]
    fn empty_or_null_sections_mean_the_whole_video() {
        let plain = validate(json!({ "id": "s0", "url": "https://example.com/v" })).unwrap();
        for none in [json!({ "items": [] }), Value::Null] {
            let safe = validate(sections_payload(none)).unwrap();
            assert_eq!(safe.options.sections, None);
            assert_eq!(safe.output_template, plain.output_template);
        }
    }

    #[test]
    fn a_trial_ignores_sections() {
        let plain = validate(json!({ "id": "s0", "url": "https://example.com/v" })).unwrap();
        let safe = validate(json!({ "id": "t", "url": "https://example.com/v", "dryRun": true,
            "sections": { "items": [{ "start": 1, "end": 2 }] } }))
        .unwrap();
        assert_eq!(safe.options.sections, None);
        assert_eq!(safe.output_template, plain.output_template);
    }

    #[test]
    fn restart_with_format_keeps_sections() {
        let frozen = FrozenDownloads::default();
        let safe = validate(sections_payload(json!({ "items": [{ "start": 1, "end": 2 }] }))).unwrap();
        frozen.insert(safe.clone());
        let copy = restart_with_format_impl(&frozen, "s1", "18", false, "mp4", false, "360p").unwrap().unwrap();
        assert_eq!(copy.options.sections, safe.options.sections);
        assert_eq!(copy.output_template, safe.output_template);
    }

}
