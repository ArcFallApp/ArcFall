// The app's JSON store (`store.json`) and output-directory allowlist.
//
// Used by the `store_*`/`get_default_output` commands (`commands/mod.rs`),
// the path commands (`commands/path_commands.rs`) and `select_output`.
//
// Behavior notes:
// - A missing or corrupt store file reads as an empty JSON object rather than
//   an error. `write` surfaces IO failures via `std::io::Result` and logs a
//   warning first.
// - The sensitive output directories: the OS-level part (system root, home,
//   %APPDATA%, temp, and the Windows-only extras) does not depend on any
//   particular instance, so it is memoized once per process. The app data
//   directory itself is folded in once per `StoreService` at construction
//   time (see `StoreService::new`).
// - Trusted output selections (folders the user picked in the dialog): 5 minute
//   TTL, max 64 entries, oldest-first eviction, pruned before every change.
// - `collect_allowed_roots` reads the store file and also needs the OS
//   "downloads" directory, which is not available from `app_data_dir` alone,
//   so the command layer passes it in (`app_handle.path().download_dir()`).

use once_cell::sync::Lazy;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Store keys that may hold a persisted output-directory allowlist.
const OUTPUT_ALLOWLIST_STORE_KEYS: [&str; 5] = [
    "allowedOutputDirs",
    "allowedDirs",
    "allowedPaths",
    "allowedRoots",
    "pathAllowlist",
];

/// How long a folder picked in the dialog stays trusted.
const TRUSTED_OUTPUT_SELECTION_TTL: Duration = Duration::from_secs(5 * 60);
/// Most trusted picks kept at once.
const TRUSTED_OUTPUT_SELECTION_MAX: usize = 64;
/// Most backup files of one kind (`keep_backup`); the store is small, so this stays a few MB.
/// Backup files kept in `<app data>/backups`, all kinds together; past this the oldest go.
const MAX_BACKUPS: usize = 5;

/// Output template part names (any case variant) → their canonical name.
fn template_part_lookup() -> &'static HashMap<&'static str, &'static str> {
    static LOOKUP: Lazy<HashMap<&'static str, &'static str>> = Lazy::new(|| {
        HashMap::from([
            ("title", "title"),
            ("Title", "title"),
            ("Ba\u{015F}l\u{0131}k", "title"),
            ("uploader", "uploader"),
            ("Uploader", "uploader"),
            ("Y\u{00FC}kleyici", "uploader"),
            ("date", "date"),
            ("Date", "date"),
            ("Tarih", "date"),
            ("index", "index"),
            ("Index", "index"),
            ("S\u{0131}ra no", "index"),
            ("quality", "quality"),
            ("Quality", "quality"),
            ("Kalite", "quality"),
            ("id", "id"),
            ("ID", "id"),
            ("Video ID", "id"),
        ])
    });
    &LOOKUP
}

/// OS-level sensitive directories that do not depend on any particular
/// `StoreService` instance, computed once per process.
static ENV_SENSITIVE_OUTPUT_DIRECTORIES: Lazy<Vec<PathBuf>> =
    Lazy::new(compute_env_sensitive_output_directories);

fn home_dir() -> Option<PathBuf> {
    if cfg!(windows) {
        std::env::var_os("USERPROFILE").map(PathBuf::from)
    } else {
        std::env::var_os("HOME").map(PathBuf::from)
    }
}

fn app_data_env_dir() -> Option<PathBuf> {
    if cfg!(windows) {
        std::env::var_os("APPDATA").map(PathBuf::from)
    } else if cfg!(target_os = "macos") {
        home_dir().map(|h| h.join("Library").join("Application Support"))
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(|| home_dir().map(|h| h.join(".config")))
    }
}

fn compute_env_sensitive_output_directories() -> Vec<PathBuf> {
    let home = home_dir();
    let app_data = app_data_env_dir();
    let temp = std::env::temp_dir();
    let system_root = home.as_deref().map(path_root);

    let mut candidates: Vec<String> = Vec::new();
    let mut push_opt = |p: &Option<PathBuf>| {
        if let Some(p) = p {
            candidates.push(p.to_string_lossy().to_string());
        }
    };
    push_opt(&system_root);
    push_opt(&home);
    push_opt(&app_data);
    candidates.push(temp.to_string_lossy().to_string());

    if cfg!(windows) {
        for var in ["WINDIR", "ProgramData", "ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(v) = std::env::var_os(var) {
                candidates.push(PathBuf::from(v).to_string_lossy().to_string());
            }
        }
        if let Some(system_drive) = std::env::var_os("SYSTEMDRIVE") {
            let mut p = PathBuf::from(system_drive);
            p.push("\\");
            candidates.push(p.to_string_lossy().to_string());
        }
        if let Some(windir) = std::env::var_os("WINDIR") {
            let p = PathBuf::from(windir).join("System32");
            candidates.push(p.to_string_lossy().to_string());
        }
    } else {
        for p in ["/", "/etc", "/bin", "/usr", "/var", "/System", "/Library", "/Applications"] {
            candidates.push(p.to_string());
        }
    }

    unique_resolved_paths(&candidates)
}

/// A path's root: the last element yielded by `Path::ancestors()` (the topmost ancestor).
fn path_root(p: &Path) -> PathBuf {
    p.ancestors().last().unwrap_or(p).to_path_buf()
}

/// A path as compared: lowercased on Windows.
fn to_comparable_path(path: &Path) -> String {
    let s = path.to_string_lossy().to_string();
    if cfg!(windows) {
        s.to_lowercase()
    } else {
        s
    }
}

/// A *lexical* (no filesystem access) resolution against `cwd`, normalizing
/// `.`/`..` segments, instead of `fs::canonicalize`, which
/// requires the path to exist.
fn normalize_path_input(value: &str) -> Option<PathBuf> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    let candidate = Path::new(trimmed);
    let base = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        std::env::current_dir().ok()?.join(candidate)
    };
    Some(lexically_normalize(&base))
}

fn lexically_normalize(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut out: Vec<Component> = Vec::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => match out.last() {
                Some(Component::Normal(_)) => {
                    out.pop();
                }
                Some(Component::RootDir) | Some(Component::Prefix(_)) => {}
                _ => out.push(component),
            },
            other => out.push(other),
        }
    }
    out.iter().collect()
}

/// Whether two paths resolve to the same place.
fn is_same_resolved_path(left: &str, right: &str) -> bool {
    let left_resolved = normalize_path_input(left);
    let right_resolved = normalize_path_input(right);
    match (left_resolved, right_resolved) {
        (Some(l), Some(r)) => to_comparable_path(&l) == to_comparable_path(&r),
        _ => false,
    }
}

fn is_same_resolved_pathbuf(left: &Path, right: &Path) -> bool {
    is_same_resolved_path(&left.to_string_lossy(), &right.to_string_lossy())
}

/// Resolves each value, dropping invalid ones and duplicates.
fn unique_resolved_paths(values: &[String]) -> Vec<PathBuf> {
    let mut resolved = Vec::new();
    let mut seen = HashSet::new();
    for value in values {
        let Some(normalized) = normalize_path_input(value) else {
            continue;
        };
        let key = to_comparable_path(&normalized);
        if seen.insert(key) {
            resolved.push(normalized);
        }
    }
    resolved
}

/// Resolves `candidate` and adds it unless it is invalid or already present.
fn push_resolved_path(bucket: &mut Vec<PathBuf>, seen: &mut HashSet<String>, candidate: &str) {
    let Some(resolved) = normalize_path_input(candidate) else {
        return;
    };
    let key = to_comparable_path(&resolved);
    if seen.insert(key) {
        bucket.push(resolved);
    }
}

pub struct StoreService {
    app_data_dir: PathBuf,
    store_path: PathBuf,
    /// Computed once at construction: `ENV_SENSITIVE_OUTPUT_DIRECTORIES`
    /// (process-wide, memoized) plus this instance's own `app_data_dir`
    /// (the app's own data directory).
    sensitive_output_directories: Vec<PathBuf>,
    trusted_output_selection_map: Arc<Mutex<HashMap<String, Instant>>>,
    /// Held across every read-change-write of store.json (see `write_lock`).
    write_lock: Mutex<()>,
}

impl StoreService {
    /// `app_data_dir` must already be the resolved
    /// `%APPDATA%/.arcfall` directory — the caller is
    /// responsible for computing it via
    /// `app_handle.path().config_dir()?.join(".arcfall")`.
    pub fn new(app_data_dir: PathBuf) -> Self {
        let store_path = app_data_dir.join("store.json");

        let mut sensitive: Vec<String> = ENV_SENSITIVE_OUTPUT_DIRECTORIES
            .iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect();
        sensitive.push(app_data_dir.to_string_lossy().to_string());
        let sensitive_output_directories = unique_resolved_paths(&sensitive);

        Self {
            app_data_dir,
            store_path,
            sensitive_output_directories,
            trusted_output_selection_map: Arc::new(Mutex::new(HashMap::new())),
            write_lock: Mutex::new(()),
        }
    }

    pub fn store_path(&self) -> &Path {
        &self.store_path
    }

    pub fn sensitive_output_directories(&self) -> &[PathBuf] {
        &self.sensitive_output_directories
    }

    /// The default download folder: `<Downloads>/arcfall`.
    pub fn default_output_path(&self, downloads_dir: &Path) -> PathBuf {
        downloads_dir.join("arcfall")
    }

    /// Used when the Downloads folder is unavailable: `<app data>/downloads`.
    pub fn fallback_output_path(&self) -> PathBuf {
        self.app_data_dir.join("downloads")
    }

    /// Missing file or parse error both yield `{}`.
    /// Every caller that reads store.json, changes it and writes it back holds this guard for the
    /// whole sequence. Without it, two writers that both read the old file lose one change
    /// (the settings commands, the old `store_*` commands, the clipboard toggle, the deps check).
    /// Never take it while already holding it: `read`/`write` themselves do not lock.
    pub fn write_lock(&self) -> std::sync::MutexGuard<'_, ()> {
        self.write_lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn read(&self) -> Value {
        match fs::read_to_string(&self.store_path) {
            Ok(raw) => serde_json::from_str(&raw).unwrap_or_else(|err| {
                // The next write replaces the file with `{}` plus one change: keep the old text.
                log::warn!("store.json is not valid JSON ({err}); keeping a copy");
                self.keep_backup("corrupt", &raw);
                serde_json::json!({})
            }),
            Err(_) => serde_json::json!({}),
        }
    }

    /// Keeps `contents`, secrets blanked (`without_secrets`), in
    /// `<app data>/backups/store-<kind>-<time>.json` before something is about to be dropped.
    /// Every distinct text gets its own file; a text already kept is not written again (a corrupt
    /// store is read many times before the next write replaces it). Only the newest `MAX_BACKUPS`
    /// files of all kinds stay: older ones are deleted after the new one is written.
    pub fn keep_backup(&self, kind: &str, contents: &str) {
        let contents = without_secrets(contents);
        let dir = self.app_data_dir.join("backups");
        let mut existing: Vec<(PathBuf, (u128, u32))> = fs::read_dir(&dir)
            .map(|entries| {
                entries
                    .filter_map(|e| e.ok().map(|e| e.path()))
                    .filter_map(|p| backup_order(&p).map(|order| (p, order)))
                    .collect()
            })
            .unwrap_or_default();
        if existing.iter().any(|(p, _)| fs::read_to_string(p).is_ok_and(|kept| kept == contents)) {
            return;
        }
        let millis = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or_default();
        // Zero-padded time first, then a counter for two backups in the same millisecond: the
        // names of one kind sort in the order they were written.
        let (path, n) = (0u32..)
            .map(|n| (dir.join(format!("store-{kind}-{millis:015}-{n:03}.json")), n))
            .find(|(p, _)| !p.exists())
            .expect("an unused name always exists");
        let result = fs::create_dir_all(&dir).and_then(|()| fs::write(&path, &contents));
        match result {
            Ok(()) => log::warn!("Kept a copy of the {kind} store data at {}", path.display()),
            Err(err) => {
                log::warn!("Could not keep a copy of the {kind} store data: {err}");
                return;
            }
        }
        existing.push((path, (millis, n)));
        existing.sort_by_key(|(_, order)| *order);
        let surplus = existing.len().saturating_sub(MAX_BACKUPS);
        for (old, _) in existing.into_iter().take(surplus) {
            if let Err(err) = fs::remove_file(&old) {
                log::warn!("Could not delete the old backup {}: {err}", old.display());
            }
        }
    }

    /// Writes the whole store. Errors are logged as a warning and returned.
    pub fn write(&self, value: &Value) -> std::io::Result<()> {
        let result = (|| -> std::io::Result<()> {
            if let Some(parent) = self.store_path.parent() {
                fs::create_dir_all(parent)?;
            }
            let serialized = serde_json::to_string_pretty(value)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
            // Write a sibling file, then rename it over store.json: a crash mid-write leaves the
            // old file whole instead of a half-written one.
            let temp = self.store_path.with_extension("json.tmp");
            fs::write(&temp, serialized)?;
            if let Err(err) = fs::rename(&temp, &self.store_path) {
                let _ = fs::remove_file(&temp);
                return Err(err);
            }
            Ok(())
        })();

        if let Err(ref err) = result {
            log::warn!("Could not write store: {err}");
        }
        result
    }

    /// Resolves an output directory and refuses sensitive system locations.
    pub fn assert_allowed_output_dir_candidate(&self, target_path: &str) -> Result<PathBuf, String> {
        let resolved =
            normalize_path_input(target_path).ok_or_else(|| "Invalid output directory path.".to_string())?;

        let root = path_root(&resolved);
        if is_same_resolved_pathbuf(&resolved, &root) {
            return Err("System root directories are not allowed as output.".to_string());
        }

        let is_sensitive = self
            .sensitive_output_directories
            .iter()
            .any(|sensitive_dir| is_same_resolved_pathbuf(&resolved, sensitive_dir));
        if is_sensitive {
            return Err("Sensitive directories are not allowed as output.".to_string());
        }

        Ok(resolved)
    }

    /// The output folder to use for `candidate` (a stored value, possibly stale): the candidate when
    /// it passes the output-dir checks and still exists, otherwise the fallback folder, created on
    /// the spot. Either way the result is remembered in `allowedOutputDirs` of `data`. `None` only
    /// when even the fallback is rejected. (Was the body of `store:getOutputDir`.)
    pub fn resolve_output_dir(&self, data: &mut Value, candidate: Option<&str>) -> Option<String> {
        if let Some(raw) = candidate.filter(|c| !c.trim().is_empty()) {
            match self.assert_allowed_output_dir_candidate(raw) {
                Ok(resolved) if std::fs::metadata(&resolved).is_ok() => {
                    let resolved = resolved.to_string_lossy().to_string();
                    self.remember_allowed_output_dir(data, &resolved);
                    return Some(resolved);
                }
                Ok(_) => {}
                Err(reason) => log::warn!("Rejected stored output dir: {reason}"),
            }
        }
        let fallback = match self.assert_allowed_output_dir_candidate(&self.fallback_output_path().to_string_lossy()) {
            Ok(p) => p,
            Err(reason) => {
                log::warn!("Fallback output dir failed validation: {reason}");
                return None;
            }
        };
        if let Err(err) = fs::create_dir_all(&fallback) {
            log::warn!("Could not create fallback downloads dir: {err}");
        }
        let fallback = fallback.to_string_lossy().to_string();
        self.remember_allowed_output_dir(data, &fallback);
        Some(fallback)
    }

    /// Drops expired trusted picks, then the oldest past the limit.
    fn prune_trusted_output_selections(&self) {
        let mut map = self.trusted_output_selection_map.lock().unwrap();
        let now = Instant::now();
        map.retain(|_, seen_at| now.duration_since(*seen_at) <= TRUSTED_OUTPUT_SELECTION_TTL);

        if map.len() <= TRUSTED_OUTPUT_SELECTION_MAX {
            return;
        }

        let mut entries: Vec<(String, Instant)> = map.iter().map(|(k, v)| (k.clone(), *v)).collect();
        entries.sort_by_key(|(_, seen_at)| *seen_at);
        let overflow = map.len() - TRUSTED_OUTPUT_SELECTION_MAX;
        for (key, _) in entries.into_iter().take(overflow) {
            map.remove(&key);
        }
    }

    /// Remembers a folder the user picked in the dialog as trusted for a while.
    pub fn mark_trusted_output_selection(&self, selected_path: &str) -> Result<PathBuf, String> {
        let resolved = self.assert_allowed_output_dir_candidate(selected_path)?;
        self.prune_trusted_output_selections();
        let mut map = self.trusted_output_selection_map.lock().unwrap();
        map.insert(to_comparable_path(&resolved), Instant::now());
        Ok(resolved)
    }

    /// `dialog:selectOutput` after the picker closes: `None` when cancelled;
    /// otherwise the pick is marked as a trusted output selection — a rejected (sensitive) pick is
    /// only logged — and the path is returned to the UI either way.
    pub fn accept_dialog_selection(&self, selected: Option<String>) -> Option<String> {
        let selected = selected.filter(|path| !path.is_empty())?;
        if let Err(reason) = self.mark_trusted_output_selection(&selected) {
            log::warn!("Rejected output directory selected from dialog: {reason}");
        }
        Some(selected)
    }

    /// Whether `candidate_path` was a trusted pick; a match is used up.
    pub fn consume_trusted_output_selection(&self, candidate_path: &str) -> bool {
        let Some(resolved) = normalize_path_input(candidate_path) else {
            return false;
        };

        self.prune_trusted_output_selections();
        let key = to_comparable_path(&resolved);
        let mut map = self.trusted_output_selection_map.lock().unwrap();
        map.remove(&key).is_some()
    }

    /// Adds an output root unless it is invalid, sensitive or already present.
    fn push_allowed_output_root(
        &self,
        bucket: &mut Vec<PathBuf>,
        seen: &mut HashSet<String>,
        candidate: Option<&str>,
        source: &str,
    ) {
        let Some(raw) = candidate else { return };
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return;
        }

        match self.assert_allowed_output_dir_candidate(trimmed) {
            Ok(safe_candidate) => {
                push_resolved_path(bucket, seen, &safe_candidate.to_string_lossy());
            }
            Err(reason) => {
                log::warn!("Rejected output root candidate: source={source} reason={reason}");
            }
        }
    }

    /// Every folder downloads may go to. `downloads_dir` is the OS Downloads
    /// folder, which this module cannot find on its own.
    pub fn collect_allowed_roots(&self, downloads_dir: &Path) -> Vec<PathBuf> {
        let store_data = self.read();
        let mut roots = Vec::new();
        let mut seen = HashSet::new();

        let default_output = self.default_output_path(downloads_dir);
        self.push_allowed_output_root(
            &mut roots,
            &mut seen,
            Some(&default_output.to_string_lossy()),
            "defaultOutput",
        );

        let fallback_output = self.fallback_output_path();
        self.push_allowed_output_root(
            &mut roots,
            &mut seen,
            Some(&fallback_output.to_string_lossy()),
            "fallbackOutput",
        );

        if let Some(last) = store_data.get("lastOutputDir").and_then(Value::as_str) {
            self.push_allowed_output_root(&mut roots, &mut seen, Some(last), "store.lastOutputDir");
        }

        for key in OUTPUT_ALLOWLIST_STORE_KEYS {
            match store_data.get(key) {
                Some(Value::Array(items)) => {
                    for candidate in items {
                        if let Some(s) = candidate.as_str() {
                            self.push_allowed_output_root(
                                &mut roots,
                                &mut seen,
                                Some(s),
                                &format!("store.{key}"),
                            );
                        }
                    }
                }
                Some(Value::String(s)) => {
                    self.push_allowed_output_root(&mut roots, &mut seen, Some(s.as_str()), &format!("store.{key}"));
                }
                _ => {}
            }
        }

        roots
    }

    /// Both sides lexically resolved and
    /// compared case-insensitively on Windows; a path equal to the root counts as inside.
    /// Component-wise `starts_with` rejects sibling prefixes (`arcfall-evil` vs `arcfall`).
    fn is_inside_allowed_root(target: &Path, root: &Path) -> bool {
        let target = PathBuf::from(to_comparable_path(&lexically_normalize(target)));
        let root = PathBuf::from(to_comparable_path(&lexically_normalize(root)));
        target.starts_with(&root)
    }

    /// Refuses a path outside every allowed root; used by the `path:*` commands.
    /// `downloads_dir` is the OS Downloads folder (see `collect_allowed_roots`).
    pub fn assert_path_allowed(&self, target_path: &str, downloads_dir: &Path) -> Result<PathBuf, String> {
        let resolved = normalize_path_input(target_path)
            .ok_or_else(|| "Invalid path: expected a non-empty string.".to_string())?;
        let roots = self.collect_allowed_roots(downloads_dir);
        if roots.is_empty() {
            return Err("No allowed roots are configured.".to_string());
        }
        if roots.iter().any(|root| Self::is_inside_allowed_root(&resolved, root)) {
            Ok(resolved)
        } else {
            Err(format!("Path is outside allowed roots: {}", resolved.display()))
        }
    }

    /// Exposed for the command layer.
    pub fn is_same_resolved_path(left: &str, right: &str) -> bool {
        is_same_resolved_path(left, right)
    }

    /// Filters a persisted allowlist-style array
    /// (e.g. `allowedOutputDirs`) down to resolved, deduped, non-sensitive
    /// entries. Rejections are logged.
    fn normalize_persisted_allowlist(&self, input: Option<&Value>, source: &str) -> Vec<PathBuf> {
        let mut normalized = Vec::new();
        let mut seen = HashSet::new();
        if let Some(Value::Array(items)) = input {
            for candidate in items {
                let raw = match candidate.as_str() {
                    Some(s) if !s.trim().is_empty() => s.trim(),
                    _ => continue,
                };
                match self.assert_allowed_output_dir_candidate(raw) {
                    Ok(safe_candidate) => {
                        push_resolved_path(&mut normalized, &mut seen, &safe_candidate.to_string_lossy());
                    }
                    Err(reason) => {
                        log::warn!("Rejected persisted output allowlist entry: source={source} reason={reason}");
                    }
                }
            }
        }
        normalized
    }

    /// Mutates `data`'s `allowedOutputDirs` field in
    /// place to include `dir_path` (resolved), preserving existing valid
    /// entries. No-ops if `dir_path` fails the sensitive-directory check or
    /// `data` is not a JSON object.
    pub fn remember_allowed_output_dir(&self, data: &mut Value, dir_path: &str) {
        if !data.is_object() {
            return;
        }
        let resolved = match self.assert_allowed_output_dir_candidate(dir_path) {
            Ok(p) => p,
            Err(_) => return,
        };

        let mut normalized = self.normalize_persisted_allowlist(data.get("allowedOutputDirs"), "store.allowedOutputDirs");
        let mut seen: HashSet<String> = normalized.iter().map(|p| to_comparable_path(p)).collect();
        let resolved_key = to_comparable_path(&resolved);
        if !seen.contains(&resolved_key) {
            seen.insert(resolved_key);
            normalized.push(resolved);
        }

        let arr: Vec<Value> = normalized
            .iter()
            .map(|p| Value::String(p.to_string_lossy().to_string()))
            .collect();
        data["allowedOutputDirs"] = Value::Array(arr);
    }

    /// Accepts `serde_json::Value` elements since the real caller is
    /// JSON-sourced store/settings data; scalars are turned into strings
    /// only where they can plausibly match a lookup key.
    pub fn normalize_template_parts(input: &[Value]) -> Vec<String> {
        let lookup = template_part_lookup();
        let mut seen = HashSet::new();
        let mut normalized = Vec::new();
        for raw in input {
            let as_str = match raw {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                Value::Bool(b) => b.to_string(),
                Value::Null => "null".to_string(),
                _ => continue,
            };
            if let Some(&key) = lookup.get(as_str.as_str()) {
                if seen.insert(key) {
                    normalized.push(key.to_string());
                }
            }
        }
        normalized
    }
}

// ---- UI preferences -------------------------------------------------------------------------- These
// choices survive a restart. Stored under the `preferences` key of the same store file as every other
// setting. `clipboardDecision` is the answer to the "download copied links automatically?" prompt: "allow" /
// "deny", absent = ask again. `whatsNewSeen` is the last version whose release notes were shown ("1.2.3"),
// absent = first run.

pub const PREFERENCES_KEY: &str = "preferences";
/// Top-level store key for whether the background clipboard watcher is on (kept by the backend, so
/// both the UI toggle and the tray checkbox persist it).
pub const CLIPBOARD_WATCH_KEY: &str = "clipboardWatch";

const BOOL_PREFERENCES: [&str; 1] = ["sortAscending"];
/// `audioOnly` moved into the profiles (settings::store migration). The UI no longer reads or sets
/// it, but a stored value is kept: 1.0.0 reads it, and a store that has not been migrated yet still
/// needs it for the Default profile. `smartMode` became `settings.app.smartMode`; its old value
/// meant nothing (the UI wrote its default `true` along with every sort change), so it is kept for
/// older versions but never read.
const LEGACY_BOOL_PREFERENCES: [&str; 2] = ["audioOnly", "smartMode"];
const CLIPBOARD_DECISION: &str = "clipboardDecision";
/// Dependency problems the user chose "not now" for, as `tool:state` entries.
const DEPENDENCY_DISMISSED: &str = "dependencyDismissed";
/// Last version whose "What's new" notes were shown, as plain `major.minor.patch`.
const WHATS_NEW_SEEN: &str = "whatsNewSeen";
/// Preferences a `null` patch removes.
const NULLABLE_PREFERENCES: [&str; 2] = [CLIPBOARD_DECISION, DEPENDENCY_DISMISSED];

/// Top-level store key (backend-only): when the yt-dlp update check last succeeded, in ms since
/// the epoch.
pub const DEPENDENCY_UPDATE_CHECKED_AT_KEY: &str = "dependencyUpdateCheckedAt";
/// Top-level store key (backend-only): the newer yt-dlp release tag the last successful check
/// found, kept so the footer keeps offering it until the app's copy catches up.
pub const DEPENDENCY_YTDLP_LATEST_KEY: &str = "dependencyYtdlpLatest";
/// Top-level store key (backend-only): when the ArcFall update check last succeeded, in ms since
/// the epoch.
pub const APP_UPDATE_CHECKED_AT_KEY: &str = "appUpdateCheckedAt";
const UPDATE_CHECK_INTERVAL_MS: u64 = 30 * 86_400_000;

/// `^(ytdlp|deno|ffmpeg):(missing|outdated)$`
fn valid_dismissal(entry: &str) -> bool {
    entry.split_once(':').is_some_and(|(tool, state)| {
        matches!(tool, "ytdlp" | "deno" | "ffmpeg") && matches!(state, "missing" | "outdated")
    })
}

/// `^\d+\.\d+\.\d+$`
fn valid_plain_version(version: &str) -> bool {
    let parts: Vec<&str> = version.split('.').collect();
    parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}

fn valid_preference(key: &str, value: &Value) -> bool {
    if BOOL_PREFERENCES.contains(&key) {
        return value.is_boolean();
    }
    match key {
        CLIPBOARD_DECISION => matches!(value.as_str(), Some("allow" | "deny")),
        DEPENDENCY_DISMISSED => value
            .as_array()
            .is_some_and(|entries| entries.iter().all(|e| e.as_str().is_some_and(valid_dismissal))),
        WHATS_NEW_SEEN => value.as_str().is_some_and(valid_plain_version),
        _ => false,
    }
}

/// Whether the yt-dlp update check should run: never checked, or the last success is at least 30
/// days old.
pub fn update_check_due(last_ms: Option<u64>, now_ms: u64) -> bool {
    last_ms.map_or(true, |last| now_ms.saturating_sub(last) >= UPDATE_CHECK_INTERVAL_MS)
}

/// The `dependencyUpdateCheckedAt` to keep after a check: only a successful lookup moves it.
pub fn next_checked_at(previous: Option<u64>, now: u64, lookup_ok: bool) -> Option<u64> {
    if lookup_ok {
        Some(now)
    } else {
        previous
    }
}

/// Only known keys with valid values survive — a hand-edited or older store can never feed the UI
/// something it does not expect.
pub fn normalize_preferences(raw: Option<&Value>) -> Value {
    let mut out = serde_json::Map::new();
    if let Some(obj) = raw.and_then(Value::as_object) {
        for (key, value) in obj {
            if valid_preference(key, value) {
                out.insert(key.clone(), value.clone());
            }
        }
    }
    Value::Object(out)
}

/// Applies `patch` on top of `current`: valid keys overwrite, `clipboardDecision: null` removes the
/// decision (ask again), `dependencyDismissed: null` forgets every dismissal, anything else is
/// ignored.
pub fn merge_preferences(current: Option<&Value>, patch: &Value) -> Value {
    let mut merged = normalize_preferences(current);
    let (Some(target), Some(patch)) = (merged.as_object_mut(), patch.as_object()) else {
        return merged;
    };
    for (key, value) in patch {
        if NULLABLE_PREFERENCES.contains(&key.as_str()) && value.is_null() {
            target.remove(key);
        } else if valid_preference(key, value) {
            target.insert(key.clone(), value.clone());
        }
    }
    merged
}

/// What to store after `merge_preferences`: the merged value plus the legacy keys `current` held.
pub fn with_legacy_preferences(current: Option<&Value>, merged: &Value) -> Value {
    let mut stored = merged.clone();
    if let (Some(target), Some(current)) = (stored.as_object_mut(), current.and_then(Value::as_object)) {
        for key in LEGACY_BOOL_PREFERENCES {
            if let Some(value) = current.get(key).filter(|v| v.is_boolean()) {
                target.insert(key.to_string(), value.clone());
            }
        }
    }
    stored
}

/// Write order of a backup file named `store-<kind>-<millis>-<n>.json`; `None` for any other file.
fn backup_order(path: &Path) -> Option<(u128, u32)> {
    let stem = path.file_name()?.to_str()?.strip_prefix("store-")?.strip_suffix(".json")?;
    let mut parts = stem.rsplitn(3, '-');
    let n = parts.next()?.parse().ok()?;
    let millis = parts.next()?.parse().ok()?;
    parts.next().filter(|kind| !kind.is_empty())?;
    Some((millis, n))
}

/// Blanks `videoPassword`, `username` and `password`, and drops the user name and password from
/// `proxy`, wherever they sit.
/// Valid JSON is changed through its values; any other text (a corrupt store) by pattern.
fn without_secrets(contents: &str) -> String {
    fn walk(value: &mut Value) {
        match value {
            Value::Object(map) => {
                for (key, item) in map.iter_mut() {
                    match (key.as_str(), &*item) {
                        ("videoPassword" | "username" | "password", Value::String(_)) => *item = Value::String(String::new()),
                        ("proxy", Value::String(url)) => *item = Value::String(proxy_without_credentials(url)),
                        _ => walk(item),
                    }
                }
            }
            Value::Array(items) => items.iter_mut().for_each(walk),
            _ => {}
        }
    }
    if let Ok(mut value) = serde_json::from_str::<Value>(contents) {
        walk(&mut value);
        return serde_json::to_string_pretty(&value).unwrap_or_default();
    }
    static PASSWORD: Lazy<regex::Regex> =
        Lazy::new(|| regex::Regex::new(r#"("videoPassword"\s*:\s*)"(?:[^"\\]|\\.)*""#).unwrap());
    static PROXY: Lazy<regex::Regex> =
        Lazy::new(|| regex::Regex::new(r#"("proxy"\s*:\s*"[A-Za-z][A-Za-z0-9+.-]*://)[^"/@]*@"#).unwrap());
    let text = PASSWORD.replace_all(contents, r#"$1"""#);
    PROXY.replace_all(&text, "$1").into_owned()
}

/// `scheme://user:pass@host:port` → `scheme://host:port`; anything else unchanged.
fn proxy_without_credentials(url: &str) -> String {
    match url.split_once("://") {
        Some((scheme, rest)) => match rest.split_once('@') {
            Some((userinfo, host)) if !userinfo.contains('/') => format!("{scheme}://{host}"),
            _ => url.to_string(),
        },
        None => url.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    #[test]
    fn write_lock_serializes_read_change_write_across_threads() {
        let dir = TempAppDataDir::new("write_lock");
        let store = Arc::new(StoreService::new(dir.0.clone()));
        let threads: Vec<_> = (0..4)
            .map(|_| {
                let store = store.clone();
                std::thread::spawn(move || {
                    for _ in 0..25 {
                        let _write = store.write_lock();
                        let mut data = store.read();
                        let n = data.get("n").and_then(Value::as_u64).unwrap_or(0);
                        data = serde_json::json!({ "n": n + 1 });
                        store.write(&data).unwrap();
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        assert_eq!(store.read()["n"], 100);
    }

    #[test]
    fn a_corrupt_store_is_backed_up_before_it_reads_as_empty() {
        let dir = TempAppDataDir::new("corrupt_backup");
        let store = StoreService::new(dir.0.clone());
        std::fs::create_dir_all(&dir.0).unwrap();
        std::fs::write(dir.0.join("store.json"), "{ \"language\": \"tr\", oops").unwrap();
        assert_eq!(store.read(), serde_json::json!({}));
        let backups = backup_texts(&dir.0);
        assert_eq!(backups.len(), 1);
        assert!(backups[0].contains("oops"));
    }

    fn backup_texts(app_data: &Path) -> Vec<String> {
        let Ok(entries) = std::fs::read_dir(app_data.join("backups")) else {
            return Vec::new();
        };
        let mut names: Vec<PathBuf> = entries.map(|e| e.unwrap().path()).collect();
        names.sort();
        names.iter().map(|p| std::fs::read_to_string(p).unwrap()).collect()
    }

    #[test]
    fn reading_the_same_corrupt_store_again_keeps_one_backup() {
        let dir = TempAppDataDir::new("corrupt_twice");
        let store = StoreService::new(dir.0.clone());
        std::fs::write(dir.0.join("store.json"), "not json").unwrap();
        store.read();
        store.read();
        assert_eq!(backup_texts(&dir.0), vec!["not json".to_string()]);
    }

    #[test]
    fn a_later_corruption_does_not_replace_the_first_backup() {
        let dir = TempAppDataDir::new("corrupt_later");
        let store = StoreService::new(dir.0.clone());
        std::fs::write(dir.0.join("store.json"), "first broken").unwrap();
        store.read();
        std::fs::write(dir.0.join("store.json"), "second broken").unwrap();
        store.read();
        assert_eq!(backup_texts(&dir.0), vec!["first broken".to_string(), "second broken".to_string()]);
    }

    /// Backup texts ordered by when they were written, whatever their kind.
    fn backup_texts_by_time(app_data: &Path) -> Vec<String> {
        let mut paths: Vec<PathBuf> =
            std::fs::read_dir(app_data.join("backups")).unwrap().map(|e| e.unwrap().path()).collect();
        paths.sort_by_key(|p| backup_order(p).unwrap());
        paths.iter().map(|p| std::fs::read_to_string(p).unwrap()).collect()
    }

    #[test]
    fn past_the_cap_the_oldest_backups_of_any_kind_are_deleted() {
        let dir = TempAppDataDir::new("backup_cap");
        let store = StoreService::new(dir.0.clone());
        store.keep_backup("settings", "copy 0");
        store.keep_backup("corrupt", "copy 1");
        for n in 2..MAX_BACKUPS + 3 {
            store.keep_backup("settings", &format!("copy {n}"));
        }
        let expected: Vec<String> = (3..MAX_BACKUPS + 3).map(|n| format!("copy {n}")).collect();
        assert_eq!(backup_texts_by_time(&dir.0), expected);
    }

    #[test]
    fn files_in_the_backups_folder_that_are_not_backups_are_left_alone() {
        let dir = TempAppDataDir::new("backup_foreign");
        let store = StoreService::new(dir.0.clone());
        std::fs::create_dir_all(dir.0.join("backups")).unwrap();
        std::fs::write(dir.0.join("backups").join("notes.txt"), "mine").unwrap();
        for n in 0..MAX_BACKUPS + 2 {
            store.keep_backup("settings", &format!("copy {n}"));
        }
        assert!(dir.0.join("backups").join("notes.txt").exists());
    }

    #[test]
    fn a_settings_backup_has_no_video_password_or_proxy_credentials() {
        let dir = TempAppDataDir::new("backup_secrets");
        let store = StoreService::new(dir.0.clone());
        let old = serde_json::json!({
            "profiles": [
                { "name": "A", "settings": { "videoPassword": "gizli", "proxy": "http://ali:p%40ss@host:8080", "format": "mp4", "username": "veli", "password": "sır" } },
                { "name": "B", "settings": { "videoPassword": "", "proxy": "socks5://127.0.0.1:9050" } }
            ]
        });
        store.keep_backup("settings", &serde_json::to_string_pretty(&old).unwrap());
        let kept: Value = serde_json::from_str(&backup_texts(&dir.0)[0]).unwrap();
        assert_eq!(kept["profiles"][0]["settings"]["videoPassword"], "");
        assert_eq!(kept["profiles"][0]["settings"]["proxy"], "http://host:8080");
        assert_eq!(kept["profiles"][0]["settings"]["format"], "mp4");
        assert_eq!((kept["profiles"][0]["settings"]["username"].as_str(), kept["profiles"][0]["settings"]["password"].as_str()), (Some(""), Some("")));
        assert_eq!(kept["profiles"][1]["settings"]["proxy"], "socks5://127.0.0.1:9050");
    }

    #[test]
    fn a_corrupt_store_backup_has_its_secrets_blanked_too() {
        let dir = TempAppDataDir::new("corrupt_secrets");
        let store = StoreService::new(dir.0.clone());
        std::fs::write(
            dir.0.join("store.json"),
            r#"{ "videoPassword" : "a \"quoted\" pw", "proxy": "HTTPS://u:p@h:1", oops"#,
        )
        .unwrap();
        store.read();
        let kept = &backup_texts(&dir.0)[0];
        assert!(!kept.contains("quoted") && !kept.contains("u:p@"), "{kept}");
        assert!(kept.contains(r#""videoPassword" : """#) && kept.contains("HTTPS://h:1") && kept.contains("oops"), "{kept}");
    }

    #[test]
    fn write_replaces_the_file_whole_and_leaves_no_temp_file() {
        let dir = TempAppDataDir::new("atomic_write");
        let store = StoreService::new(dir.0.clone());
        store.write(&serde_json::json!({ "a": 1 })).unwrap();
        store.write(&serde_json::json!({ "b": 2 })).unwrap();
        assert_eq!(store.read(), serde_json::json!({ "b": 2 }));
        let leftovers: Vec<_> = std::fs::read_dir(&dir.0)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n != "store.json")
            .collect();
        assert!(leftovers.is_empty(), "unexpected files: {leftovers:?}");
    }

    static TEST_DIR_COUNTER: AtomicU64 = AtomicU64::new(0);

    /// Creates a fresh, real temp directory to act as `app_data_dir` for a
    /// test. Not cleaned up automatically (best-effort `remove_dir_all` on
    /// drop) — acceptable for a short-lived test run.
    struct TempAppDataDir(PathBuf);

    impl TempAppDataDir {
        fn new(label: &str) -> Self {
            let n = TEST_DIR_COUNTER.fetch_add(1, Ordering::SeqCst);
            let dir = std::env::temp_dir().join(format!(
                "arcfall_store_service_test_{label}_{}_{n}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).expect("create temp app data dir");
            TempAppDataDir(dir)
        }

        fn path(&self) -> PathBuf {
            self.0.clone()
        }
    }

    impl Drop for TempAppDataDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    // ---- read/write ----------------------------------------------------

    #[test]
    fn read_missing_store_file_returns_empty_object() {
        let dir = TempAppDataDir::new("read_missing");
        let svc = StoreService::new(dir.path());
        assert_eq!(svc.read(), serde_json::json!({}));
    }

    #[test]
    fn read_corrupt_store_file_returns_empty_object_not_panic() {
        let dir = TempAppDataDir::new("read_corrupt");
        let svc = StoreService::new(dir.path());
        fs::write(svc.store_path(), b"{ not valid json ").unwrap();
        assert_eq!(svc.read(), serde_json::json!({}));
    }

    #[test]
    fn write_then_read_round_trips() {
        let dir = TempAppDataDir::new("roundtrip");
        let svc = StoreService::new(dir.path());
        let value = serde_json::json!({"lastOutputDir": "C:\\Users\\test\\Downloads\\arcfall", "n": 5});
        svc.write(&value).expect("write should succeed");
        assert_eq!(svc.read(), value);
    }

    #[test]
    fn write_creates_parent_directory() {
        let dir = TempAppDataDir::new("mkdir_parent");
        let nested = dir.path().join("nested").join("deeper");
        let svc = StoreService::new(nested.clone());
        assert!(!nested.exists());
        svc.write(&serde_json::json!({"a": 1})).expect("write should succeed");
        assert!(nested.exists());
        assert_eq!(svc.read(), serde_json::json!({"a": 1}));
    }

    // ---- sensitive directory checks -------------------------------------

    #[test]
    fn rejects_system_root_as_output_dir() {
        let dir = TempAppDataDir::new("root_reject");
        let svc = StoreService::new(dir.path());
        let root = path_root(&dir.path());
        let err = svc
            .assert_allowed_output_dir_candidate(&root.to_string_lossy())
            .expect_err("root should be rejected");
        assert_eq!(err, "System root directories are not allowed as output.");
    }

    #[test]
    fn rejects_own_app_data_dir_as_output_dir() {
        // The userData directory itself is folded into the sensitive list
        // at construction time, so nominating it directly as an output dir must fail.
        let dir = TempAppDataDir::new("userdata_reject");
        let svc = StoreService::new(dir.path());
        let err = svc
            .assert_allowed_output_dir_candidate(&dir.path().to_string_lossy())
            .expect_err("app data dir should be rejected as sensitive");
        assert_eq!(err, "Sensitive directories are not allowed as output.");
    }

    #[test]
    fn rejects_windows_temp_dir_as_output_dir() {
        let dir = TempAppDataDir::new("temp_reject");
        let svc = StoreService::new(dir.path());
        let temp = std::env::temp_dir();
        let err = svc
            .assert_allowed_output_dir_candidate(&temp.to_string_lossy())
            .expect_err("OS temp dir should be rejected as sensitive");
        assert_eq!(err, "Sensitive directories are not allowed as output.");
    }

    #[test]
    fn accepts_ordinary_subdirectory_as_output_dir() {
        let dir = TempAppDataDir::new("ordinary_ok");
        let svc = StoreService::new(dir.path());
        let candidate = dir.path().join("downloads").join("arcfall");
        let resolved = svc
            .assert_allowed_output_dir_candidate(&candidate.to_string_lossy())
            .expect("ordinary nested dir should be accepted");
        assert_eq!(resolved, candidate);
    }

    #[test]
    fn rejects_empty_or_blank_candidate() {
        let dir = TempAppDataDir::new("blank_reject");
        let svc = StoreService::new(dir.path());
        let err = svc
            .assert_allowed_output_dir_candidate("   ")
            .expect_err("blank input should be rejected");
        assert_eq!(err, "Invalid output directory path.");
    }

    // ---- trusted output selection TTL/eviction --------------------------

    #[test]
    fn mark_then_consume_trusted_selection_succeeds_once() {
        let dir = TempAppDataDir::new("mark_consume");
        let svc = StoreService::new(dir.path());
        let candidate = dir.path().join("out");
        let marked = svc
            .mark_trusted_output_selection(&candidate.to_string_lossy())
            .expect("mark should succeed for an allowed candidate");
        assert_eq!(marked, candidate);

        assert!(svc.consume_trusted_output_selection(&candidate.to_string_lossy()));
        // Second consume must fail: the entry was removed by the first call.
        assert!(!svc.consume_trusted_output_selection(&candidate.to_string_lossy()));
    }

    #[test]
    fn consume_unknown_selection_returns_false() {
        let dir = TempAppDataDir::new("consume_unknown");
        let svc = StoreService::new(dir.path());
        let candidate = dir.path().join("never_marked");
        assert!(!svc.consume_trusted_output_selection(&candidate.to_string_lossy()));
    }

    #[test]
    fn consume_invalid_candidate_returns_false() {
        let dir = TempAppDataDir::new("consume_invalid");
        let svc = StoreService::new(dir.path());
        assert!(!svc.consume_trusted_output_selection(""));
    }

    // ---- dialog:selectOutput post-pick handling --------------------------

    #[test]
    fn dialog_selection_is_returned_and_trusted_once() {
        let dir = TempAppDataDir::new("dialog_pick_ok");
        let svc = StoreService::new(dir.path());
        let picked = dir.path().join("picked").to_string_lossy().to_string();
        assert_eq!(svc.accept_dialog_selection(Some(picked.clone())), Some(picked.clone()));
        assert!(svc.consume_trusted_output_selection(&picked));
    }

    #[test]
    fn cancelled_dialog_returns_none() {
        let dir = TempAppDataDir::new("dialog_cancel");
        let svc = StoreService::new(dir.path());
        assert_eq!(svc.accept_dialog_selection(None), None);
    }

    #[test]
    fn rejected_dialog_selection_is_still_returned_but_not_trusted() {
        // A sensitive pick is only logged; the path still goes back to the UI.
        let dir = TempAppDataDir::new("dialog_pick_sensitive");
        let svc = StoreService::new(dir.path());
        let temp = std::env::temp_dir().to_string_lossy().to_string();
        assert_eq!(svc.accept_dialog_selection(Some(temp.clone())), Some(temp.clone()));
        assert!(!svc.consume_trusted_output_selection(&temp));
    }

    #[test]
    fn mark_rejects_sensitive_candidate() {
        let dir = TempAppDataDir::new("mark_sensitive_reject");
        let svc = StoreService::new(dir.path());
        let temp = std::env::temp_dir();
        assert!(svc.mark_trusted_output_selection(&temp.to_string_lossy()).is_err());
    }

    #[test]
    fn prune_expires_entries_past_ttl() {
        let dir = TempAppDataDir::new("ttl_expiry");
        let svc = StoreService::new(dir.path());
        let candidate = dir.path().join("expiring");
        let key = to_comparable_path(&candidate);

        // Directly seed an expired entry (older than the 5 minute TTL),
        // bypassing mark_trusted_output_selection so we don't have to sleep.
        {
            let mut map = svc.trusted_output_selection_map.lock().unwrap();
            let expired_at = Instant::now()
                .checked_sub(TRUSTED_OUTPUT_SELECTION_TTL + Duration::from_secs(1))
                .expect("instant arithmetic should not underflow in test");
            map.insert(key, expired_at);
        }

        // consume_trusted_output_selection prunes before checking, so an
        // expired entry must not be found even though it was inserted.
        assert!(!svc.consume_trusted_output_selection(&candidate.to_string_lossy()));
    }

    #[test]
    fn prune_keeps_entries_within_ttl() {
        let dir = TempAppDataDir::new("ttl_keep");
        let svc = StoreService::new(dir.path());
        let candidate = dir.path().join("fresh");
        let key = to_comparable_path(&candidate);

        {
            let mut map = svc.trusted_output_selection_map.lock().unwrap();
            map.insert(key, Instant::now());
        }

        assert!(svc.consume_trusted_output_selection(&candidate.to_string_lossy()));
    }

    #[test]
    fn prune_evicts_oldest_entries_beyond_capacity() {
        let dir = TempAppDataDir::new("capacity_evict");
        let svc = StoreService::new(dir.path());

        // Seed 70 entries (> the 64 cap) directly, with strictly increasing
        // timestamps so ordering is deterministic. Entry 0 is oldest.
        let base = Instant::now();
        let mut candidates = Vec::new();
        {
            let mut map = svc.trusted_output_selection_map.lock().unwrap();
            for i in 0..70u32 {
                let candidate = dir.path().join(format!("slot_{i}"));
                let key = to_comparable_path(&candidate);
                // Strictly increasing "seenAt" ordering; avoid relying on
                // sub-microsecond Instant resolution being distinct.
                map.insert(key, base + Duration::from_millis(i as u64));
                candidates.push(candidate);
            }
        }

        svc.prune_trusted_output_selections();

        let map = svc.trusted_output_selection_map.lock().unwrap();
        assert_eq!(map.len(), TRUSTED_OUTPUT_SELECTION_MAX);
        drop(map);

        // The 6 oldest (indices 0..6) must have been evicted...
        for candidate in &candidates[0..6] {
            assert!(
                !svc.consume_trusted_output_selection(&candidate.to_string_lossy()),
                "oldest entries should have been evicted"
            );
        }
        // ...while the newest ones must have survived.
        for candidate in &candidates[6..70] {
            assert!(
                svc.consume_trusted_output_selection(&candidate.to_string_lossy()),
                "newest entries should survive capacity eviction"
            );
        }
    }

    // ---- assert_path_allowed ----------------------

    #[test]
    fn assert_path_allowed_accepts_root_itself_and_descendants() {
        let dir = TempAppDataDir::new("allowed_inside");
        let svc = StoreService::new(dir.path());
        let downloads = dir.path().join("Downloads");
        let root = downloads.join("arcfall");
        let file = root.join("sub").join("video.mp4");

        assert_eq!(svc.assert_path_allowed(&root.to_string_lossy(), &downloads), Ok(root.clone()));
        assert_eq!(svc.assert_path_allowed(&file.to_string_lossy(), &downloads), Ok(file));
    }

    #[test]
    fn assert_path_allowed_rejects_outside_and_traversal_and_sibling_prefix() {
        let dir = TempAppDataDir::new("allowed_outside");
        let svc = StoreService::new(dir.path());
        // Not "Downloads": on Windows that folds onto the fallback root `<app_data>/downloads`.
        let downloads = dir.path().join("UserDownloads");
        let root = downloads.join("arcfall");

        let outside = dir.path().join("elsewhere").join("a.mp4");
        let traversal = format!("{}\\..\\..\\secret.txt", root.to_string_lossy());
        let sibling_prefix = downloads.join("arcfall-evil").join("a.mp4");

        assert!(svc.assert_path_allowed(&outside.to_string_lossy(), &downloads).is_err());
        assert!(svc.assert_path_allowed(&traversal, &downloads).is_err());
        assert!(svc.assert_path_allowed(&sibling_prefix.to_string_lossy(), &downloads).is_err());
    }

    #[test]
    fn assert_path_allowed_rejects_blank_input() {
        let dir = TempAppDataDir::new("allowed_blank");
        let svc = StoreService::new(dir.path());
        assert!(svc.assert_path_allowed("   ", &dir.path().join("Downloads")).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn assert_path_allowed_is_case_insensitive_on_windows() {
        let dir = TempAppDataDir::new("allowed_case");
        let svc = StoreService::new(dir.path());
        let downloads = dir.path().join("Downloads");
        let upper = downloads.join("ARCFALL").join("x.mp4");
        assert!(svc.assert_path_allowed(&upper.to_string_lossy(), &downloads).is_ok());
    }

    // ---- collect_allowed_roots -------------------------------------------

    #[test]
    fn collect_allowed_roots_includes_default_and_fallback_when_store_empty() {
        let dir = TempAppDataDir::new("roots_default");
        let svc = StoreService::new(dir.path());
        let downloads = dir.path().join("Downloads");
        let roots = svc.collect_allowed_roots(&downloads);

        assert!(roots.contains(&downloads.join("arcfall")));
        assert!(roots.contains(&dir.path().join("downloads")));
    }

    #[test]
    fn collect_allowed_roots_includes_store_last_output_dir() {
        let dir = TempAppDataDir::new("roots_last_output");
        let svc = StoreService::new(dir.path());
        let last = dir.path().join("chosen_output");
        svc.write(&serde_json::json!({ "lastOutputDir": last.to_string_lossy() }))
            .unwrap();

        let downloads = dir.path().join("Downloads");
        let roots = svc.collect_allowed_roots(&downloads);
        assert!(roots.contains(&last));
    }

    #[test]
    fn collect_allowed_roots_includes_allowlist_arrays_and_rejects_sensitive_entries() {
        let dir = TempAppDataDir::new("roots_allowlist");
        let svc = StoreService::new(dir.path());
        let good = dir.path().join("extra_allowed");
        let temp = std::env::temp_dir();
        svc.write(&serde_json::json!({
            "allowedOutputDirs": [good.to_string_lossy(), temp.to_string_lossy()]
        }))
        .unwrap();

        let downloads = dir.path().join("Downloads");
        let roots = svc.collect_allowed_roots(&downloads);
        assert!(roots.contains(&good));
        assert!(!roots.contains(&temp), "sensitive temp dir must be filtered out");
    }

    #[test]
    fn collect_allowed_roots_dedupes_equivalent_paths() {
        let dir = TempAppDataDir::new("roots_dedupe");
        let svc = StoreService::new(dir.path());
        let fallback = svc.fallback_output_path();
        svc.write(&serde_json::json!({ "lastOutputDir": fallback.to_string_lossy() }))
            .unwrap();

        let downloads = dir.path().join("Downloads");
        let roots = svc.collect_allowed_roots(&downloads);
        let count = roots.iter().filter(|p| **p == fallback).count();
        assert_eq!(count, 1, "duplicate root should only be listed once");
    }

    // ---- normalize_template_parts ----------------------------------------

    #[test]
    fn normalize_template_parts_maps_known_variants_to_canonical_keys() {
        let input = vec![
            Value::String("Ba\u{015F}l\u{0131}k".to_string()),
            Value::String("Uploader".to_string()),
            Value::String("Tarih".to_string()),
        ];
        assert_eq!(
            StoreService::normalize_template_parts(&input),
            vec!["title", "uploader", "date"]
        );
    }

    #[test]
    fn normalize_template_parts_drops_unknown_and_dedupes() {
        let input = vec![
            Value::String("title".to_string()),
            Value::String("bogus".to_string()),
            Value::String("Title".to_string()), // duplicate canonical key
            Value::Null,
        ];
        assert_eq!(StoreService::normalize_template_parts(&input), vec!["title"]);
    }

    #[test]
    fn normalize_template_parts_empty_input_returns_empty() {
        assert_eq!(StoreService::normalize_template_parts(&[]), Vec::<String>::new());
    }

    #[test]
    fn normalize_template_parts_preserves_first_seen_order() {
        let input = vec![
            Value::String("date".to_string()),
            Value::String("title".to_string()),
            Value::String("uploader".to_string()),
        ];
        assert_eq!(
            StoreService::normalize_template_parts(&input),
            vec!["date", "title", "uploader"]
        );
    }

    // ---- path normalization helpers --------------------------------------

    #[test]
    fn to_comparable_path_case_folds_on_windows_only() {
        let a = to_comparable_path(Path::new("C:\\Users\\Foo"));
        let b = to_comparable_path(Path::new("C:\\USERS\\FOO"));
        if cfg!(windows) {
            assert_eq!(a, b);
        } else {
            assert_ne!(a, b);
        }
    }

    #[test]
    fn normalize_path_input_rejects_blank() {
        assert_eq!(normalize_path_input(""), None);
        assert_eq!(normalize_path_input("   "), None);
    }

    #[test]
    fn normalize_path_input_resolves_parent_segments_lexically() {
        let resolved = normalize_path_input("C:\\Users\\foo\\..\\bar").unwrap();
        assert_eq!(resolved, PathBuf::from("C:\\Users\\bar"));
    }

    use serde_json::json;

    // ---- preferences (user request 2026-12-09: keep UI choices across restarts) -------------

    fn prefs(value: Value) -> Value {
        normalize_preferences(Some(&value))
    }

    #[test]
    fn whats_new_seen_keeps_only_plain_versions() {
        assert_eq!(normalize_preferences(Some(&json!({ "whatsNewSeen": "1.2.10" }))), json!({ "whatsNewSeen": "1.2.10" }));
        assert_eq!(normalize_preferences(Some(&json!({ "whatsNewSeen": "abc" }))), json!({}));
        assert_eq!(normalize_preferences(Some(&json!({ "whatsNewSeen": 3 }))), json!({}));
        assert_eq!(normalize_preferences(Some(&json!({ "whatsNewSeen": "1.2" }))), json!({}));
        assert_eq!(merge_preferences(None, &json!({ "whatsNewSeen": "1.0.0" })), json!({ "whatsNewSeen": "1.0.0" }));
    }

    #[test]
    fn preferences_keep_only_known_keys_with_valid_types() {
        assert_eq!(normalize_preferences(None), json!({}));
        assert_eq!(normalize_preferences(Some(&json!("garbage"))), json!({}));
        assert_eq!(
            prefs(json!({
                "sortAscending": false, "audioOnly": true, "smartMode": true,
                "clipboardDecision": "allow", "viewMode": "list", "evil": 1
            })),
            // audioOnly moved into the profiles and smartMode into the app settings: the UI never
            // sees the old values again.
            json!({ "sortAscending": false, "clipboardDecision": "allow" })
        );
        assert_eq!(prefs(json!({ "smartMode": "yes", "clipboardDecision": "maybe" })), json!({}));
    }

    #[test]
    fn merging_applies_valid_patch_keys_and_ignores_the_rest() {
        let current = json!({ "sortAscending": true, "clipboardDecision": "deny" });
        let merged = merge_preferences(Some(&current), &json!({ "smartMode": true, "sortAscending": "x", "audioOnly": true, "viewMode": "grid" }));
        assert_eq!(merged, json!({ "sortAscending": true, "clipboardDecision": "deny" }));
    }

    #[test]
    fn a_null_clipboard_decision_resets_it_to_ask_again() {
        let current = json!({ "clipboardDecision": "allow", "sortAscending": false });
        assert_eq!(merge_preferences(Some(&current), &json!({ "clipboardDecision": null })), json!({ "sortAscending": false }));
        // A patch that does not mention it leaves it alone.
        assert_eq!(
            merge_preferences(Some(&current), &json!({ "sortAscending": true })),
            json!({ "clipboardDecision": "allow", "sortAscending": true })
        );
    }

    #[test]
    fn dependency_dismissed_preference_is_validated() {
        assert_eq!(
            merge_preferences(None, &json!({ "dependencyDismissed": ["ffmpeg:missing"] })),
            json!({ "dependencyDismissed": ["ffmpeg:missing"] })
        );
        assert_eq!(
            merge_preferences(None, &json!({ "dependencyDismissed": ["ytdlp:outdated", "deno:missing"] })),
            json!({ "dependencyDismissed": ["ytdlp:outdated", "deno:missing"] })
        );
        assert_eq!(merge_preferences(None, &json!({ "dependencyDismissed": ["node:missing"] })), json!({}));
        assert_eq!(merge_preferences(None, &json!({ "dependencyDismissed": ["ffmpeg:missing", "ffmpeg:broken"] })), json!({}));
        assert_eq!(merge_preferences(None, &json!({ "dependencyDismissed": "ffmpeg:missing" })), json!({}));
        assert_eq!(prefs(json!({ "dependencyDismissed": [1] })), json!({}));

        let current = json!({ "dependencyDismissed": ["deno:outdated"], "sortAscending": true });
        assert_eq!(merge_preferences(Some(&current), &json!({ "dependencyDismissed": null })), json!({ "sortAscending": true }));
    }

    #[test]
    fn a_preferences_write_keeps_the_old_audio_only_and_smart_mode_values_stored() {
        // 1.0.0 reads audioOnly, and a store not yet migrated still needs it for the Default
        // profile. smartMode is kept for older versions but never read again (Smart Mode lives in
        // the app settings now and starts off).
        let current = json!({ "audioOnly": true, "smartMode": false });
        let merged = merge_preferences(Some(&current), &json!({ "sortAscending": true, "smartMode": true, "audioOnly": false }));
        assert_eq!(merged, json!({ "sortAscending": true }));
        assert_eq!(
            with_legacy_preferences(Some(&current), &merged),
            json!({ "sortAscending": true, "audioOnly": true, "smartMode": false })
        );
        assert_eq!(with_legacy_preferences(None, &merged), json!({ "sortAscending": true }));
        assert_eq!(with_legacy_preferences(Some(&json!({ "audioOnly": "x" })), &merged), json!({ "sortAscending": true }));
    }

    #[test]
    fn update_check_is_due_after_30_days() {
        const DAY: u64 = 86_400_000;
        let now = 1_000 * DAY;
        assert!(update_check_due(None, now));
        assert!(!update_check_due(Some(now - 29 * DAY), now));
        assert!(update_check_due(Some(now - 31 * DAY), now));
    }

    #[test]
    fn update_check_failure_keeps_the_previous_timestamp() {
        assert_eq!(next_checked_at(Some(5), 100, false), Some(5));
        assert_eq!(next_checked_at(None, 100, false), None);
        assert_eq!(next_checked_at(Some(5), 100, true), Some(100));
        assert_eq!(next_checked_at(None, 100, true), Some(100));
    }

    #[test]
    fn a_non_object_patch_changes_nothing() {
        let current = json!({ "sortAscending": true });
        assert_eq!(merge_preferences(Some(&current), &json!(5)), json!({ "sortAscending": true }));
    }
}
