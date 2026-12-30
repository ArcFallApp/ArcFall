//! `secrets.json`: the profile secrets (video password, proxy, user name, password, custom
//! headers), kept apart from
//! `store.json` so the settings file, its backups and exports never hold them. On Windows each
//! value is DPAPI-encrypted for the current user (`dpapi1:<hex>`); elsewhere the value is stored as
//! `plain:<text>` in a file only its owner can read (0600).

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::PathBuf;

pub const SECRETS_VERSION: u32 = 1;

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum SecretField {
    VideoPassword,
    Proxy,
    Username,
    Password,
    /// The custom HTTP headers (Ayarlar 3b-2): one `Name: Value` per line.
    Headers,
}

impl SecretField {
    pub const ALL: [SecretField; 5] = [
        SecretField::VideoPassword,
        SecretField::Proxy,
        SecretField::Username,
        SecretField::Password,
        SecretField::Headers,
    ];
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub enum SecretState {
    None,
    Saved,
    Unreadable,
}

/// What the settings window may know about a profile's secrets: never a password, the user name as
/// text, the proxy with its user info hidden.
#[derive(Clone, Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProfileSecretsView {
    pub video_password: SecretState,
    pub password: SecretState,
    pub username: SecretState,
    pub username_text: String,
    pub proxy: SecretState,
    pub proxy_display: String,
    pub headers: SecretState,
}

impl ProfileSecretsView {
    /// Nothing stored for any field.
    pub fn empty() -> Self {
        ProfileSecretsView {
            video_password: SecretState::None,
            password: SecretState::None,
            username: SecretState::None,
            username_text: String::new(),
            proxy: SecretState::None,
            proxy_display: String::new(),
            headers: SecretState::None,
        }
    }
}

#[derive(Clone, Default, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct StoredSecrets {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    video_password: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    proxy: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    username: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    password: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    headers: Option<String>,
}

impl StoredSecrets {
    fn slot(&mut self, field: SecretField) -> &mut Option<String> {
        match field {
            SecretField::VideoPassword => &mut self.video_password,
            SecretField::Proxy => &mut self.proxy,
            SecretField::Username => &mut self.username,
            SecretField::Password => &mut self.password,
            SecretField::Headers => &mut self.headers,
        }
    }
    fn get(&self, field: SecretField) -> Option<&String> {
        match field {
            SecretField::VideoPassword => self.video_password.as_ref(),
            SecretField::Proxy => self.proxy.as_ref(),
            SecretField::Username => self.username.as_ref(),
            SecretField::Password => self.password.as_ref(),
            SecretField::Headers => self.headers.as_ref(),
        }
    }
    fn is_empty(&self) -> bool {
        SecretField::ALL.iter().all(|f| self.get(*f).is_none())
    }
}

#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct SecretsFile {
    version: u32,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    lost: bool,
    #[serde(default)]
    profiles: BTreeMap<String, StoredSecrets>,
}

impl Default for SecretsFile {
    fn default() -> Self {
        SecretsFile { version: SECRETS_VERSION, lost: false, profiles: BTreeMap::new() }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum LoadNote {
    Fine,
    Corrupt,
    Newer,
    /// The file exists but could not be read (locked, no permission): left alone, nothing written.
    Blocked,
}

pub const NEWER_MESSAGE: &str = "The saved secrets come from a newer ArcFall and cannot be changed.";
pub const UNREADABLE_MESSAGE: &str =
    "A saved secret of this profile could not be opened on this computer. Enter it again in Settings.";
pub const BLOCKED_MESSAGE: &str = "The saved secrets could not be read and cannot be changed now. Restart ArcFall.";

pub struct Secrets {
    path: PathBuf,
    file: SecretsFile,
    /// `Some(message)` when the file must not be written (newer version, or it could not be read).
    read_only: Option<&'static str>,
    /// While `read_only`: the profiles whose secrets the file may hold (`None`: any profile).
    /// Downloads with those profiles are refused, so a proxy is never silently left out.
    held_by: Option<Vec<String>>,
}

impl Secrets {
    /// Missing file → empty. Unreadable JSON → replaced by an empty file marked `lost` (shown once
    /// to the user). A newer version → empty and read-only: neither read nor overwritten.
    pub fn load(path: PathBuf) -> (Secrets, LoadNote) {
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return (Secrets { path, file: SecretsFile::default(), read_only: None, held_by: None }, LoadNote::Fine)
            }
            Err(err) => {
                log::warn!("secrets.json could not be read ({}); saved secrets are not used.", err.kind());
                return (
                    Secrets { path, file: SecretsFile::default(), read_only: Some(BLOCKED_MESSAGE), held_by: None },
                    LoadNote::Blocked,
                );
            }
        };
        // Non-UTF-8 bytes fail to parse like any other damage and take the corrupt path below.
        let value: Option<serde_json::Value> = serde_json::from_slice(&bytes).ok();
        // A version this ArcFall cannot read as a whole number ("2", 2.0) is a format it does not
        // know, so the file is left alone as if it were newer rather than deleted as damaged.
        let version = value.as_ref().and_then(|v| v.get("version"));
        if let Some(v) = version {
            if !matches!(v.as_u64(), Some(n) if n <= u64::from(SECRETS_VERSION)) {
                log::warn!("secrets.json comes from a newer ArcFall (version {v}); saved secrets are not used.");
                let held_by = value
                    .as_ref()
                    .and_then(|v| v.get("profiles"))
                    .and_then(serde_json::Value::as_object)
                    .map(|profiles| profiles.keys().cloned().collect());
                let s = Secrets { path, file: SecretsFile::default(), read_only: Some(NEWER_MESSAGE), held_by };
                return (s, LoadNote::Newer);
            }
        }
        match value.and_then(|v| serde_json::from_value::<SecretsFile>(v).ok()) {
            Some(file) => (Secrets { path, file, read_only: None, held_by: None }, LoadNote::Fine),
            None => {
                log::warn!("secrets.json could not be read; saved secrets were cleared.");
                let _ = fs::remove_file(&path);
                let s = Secrets { path, file: SecretsFile { lost: true, ..SecretsFile::default() }, read_only: None, held_by: None };
                if let Err(err) = s.save() {
                    log::warn!("Could not write secrets.json: {err}");
                }
                (s, LoadNote::Corrupt)
            }
        }
    }

    fn writable(&self) -> Result<(), String> {
        match self.read_only {
            Some(message) => Err(message.to_string()),
            None => Ok(()),
        }
    }

    /// Saves a changed copy first and only then keeps it, so a failed write changes nothing.
    fn commit(&mut self, next: SecretsFile) -> Result<(), String> {
        if next == self.file {
            return Ok(());
        }
        let previous = std::mem::replace(&mut self.file, next);
        if let Err(err) = self.save() {
            self.file = previous;
            return Err(err);
        }
        Ok(())
    }

    fn save(&self) -> Result<(), String> {
        let result = (|| -> std::io::Result<()> {
            if let Some(parent) = self.path.parent() {
                fs::create_dir_all(parent)?;
            }
            let serialized = serde_json::to_string_pretty(&self.file)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
            let temp = self.path.with_extension("json.tmp");
            write_owner_only(&temp, serialized.as_bytes())?;
            if let Err(err) = fs::rename(&temp, &self.path) {
                let _ = fs::remove_file(&temp);
                return Err(err);
            }
            set_owner_only(&self.path)
        })();
        result.map_err(|err| {
            log::warn!("Could not write secrets.json: {err}");
            "The secrets could not be saved.".to_string()
        })
    }

    /// Stores `value` (already validated by the caller) for the profile; an empty value clears it.
    pub fn set(&mut self, profile_id: &str, field: SecretField, value: &str) -> Result<(), String> {
        self.writable()?;
        let mut next = self.file.clone();
        let entry = next.profiles.entry(profile_id.to_string()).or_default();
        *entry.slot(field) = if value.is_empty() { None } else { Some(encode(value)?) };
        if entry.is_empty() {
            next.profiles.remove(profile_id);
        }
        self.commit(next)
    }

    /// Stores several already validated values with one save (the startup migration).
    pub fn set_many(&mut self, items: &[(String, SecretField, String)]) -> Result<(), String> {
        self.writable()?;
        let mut next = self.file.clone();
        for (profile_id, field, value) in items {
            let entry = next.profiles.entry(profile_id.clone()).or_default();
            *entry.slot(*field) = if value.is_empty() { None } else { Some(encode(value)?) };
            if entry.is_empty() {
                next.profiles.remove(profile_id);
            }
        }
        self.commit(next)
    }

    /// Whether a value (readable or not) is stored for the field.
    pub fn has(&self, profile_id: &str, field: SecretField) -> bool {
        self.file.profiles.get(profile_id).is_some_and(|p| p.get(field).is_some())
    }

    /// `Err` when downloads with this profile must wait: the file could not be read, or a newer
    /// ArcFall keeps secrets for it.
    fn usable_for(&self, profile_id: &str) -> Result<(), String> {
        match (self.read_only, &self.held_by) {
            (None, _) => Ok(()),
            (Some(_), Some(ids)) if !ids.iter().any(|id| id == profile_id) => Ok(()),
            (Some(message), _) => Err(message.to_string()),
        }
    }

    pub fn reveal(&self, profile_id: &str, field: SecretField) -> Result<Option<String>, String> {
        match self.file.profiles.get(profile_id).and_then(|p| p.get(field)) {
            None => Ok(None),
            Some(stored) => decode(stored).map(Some).map_err(|_| UNREADABLE_MESSAGE.to_string()),
        }
    }

    pub fn copy_profile(&mut self, from: &str, to: &str) -> Result<(), String> {
        // A newer file cannot take the copy's secrets: hold the copy like its source, so it does
        // not download without the proxy or login the source has.
        if let Some(ids) = self.held_by.as_mut() {
            if ids.iter().any(|id| id == from) && !ids.iter().any(|id| id == to) {
                ids.push(to.to_string());
            }
        }
        self.writable()?;
        let mut next = self.file.clone();
        match next.profiles.get(from).cloned() {
            Some(entry) => next.profiles.insert(to.to_string(), entry),
            None => next.profiles.remove(to),
        };
        self.commit(next)
    }

    pub fn remove_profile(&mut self, id: &str) -> Result<(), String> {
        self.writable()?;
        let mut next = self.file.clone();
        next.profiles.remove(id);
        self.commit(next)
    }

    /// Drops the secrets of profiles that no longer exist.
    pub fn retain_profiles(&mut self, ids: &[&str]) -> Result<(), String> {
        self.writable()?;
        let mut next = self.file.clone();
        next.profiles.retain(|id, _| ids.contains(&id.as_str()));
        self.commit(next)
    }

    pub fn view(&self) -> HashMap<String, ProfileSecretsView> {
        self.file
            .profiles
            .iter()
            .map(|(id, entry)| {
                let state = |field: SecretField| -> (SecretState, Option<String>) {
                    match entry.get(field) {
                        None => (SecretState::None, None),
                        Some(stored) => match decode(stored) {
                            Ok(plain) => (SecretState::Saved, Some(plain)),
                            Err(()) => (SecretState::Unreadable, None),
                        },
                    }
                };
                let (video_password, _) = state(SecretField::VideoPassword);
                let (password, _) = state(SecretField::Password);
                let (username, username_text) = state(SecretField::Username);
                let (proxy, proxy_plain) = state(SecretField::Proxy);
                let (headers, _) = state(SecretField::Headers);
                let view = ProfileSecretsView {
                    video_password,
                    password,
                    username,
                    username_text: username_text.unwrap_or_default(),
                    proxy,
                    proxy_display: proxy_plain.map(|p| proxy_display(&p)).unwrap_or_default(),
                    headers,
                };
                (id.clone(), view)
            })
            .collect()
    }

    pub fn lost(&self) -> bool {
        self.file.lost
    }

    pub fn dismiss_lost(&mut self) -> Result<(), String> {
        self.writable()?;
        let mut next = self.file.clone();
        next.lost = false;
        self.commit(next)
    }
}

/// Puts the profile's secrets into `profile` right before a download or format list. A value
/// secrets.json has wins; a video password or proxy still plain in store.json (the startup
/// migration could not move it) is used otherwise. The first secret that cannot be opened stops
/// the download with a message.
pub fn fill_secrets(
    profile: &mut crate::settings::model::ProfileSettings,
    id: &str,
    secrets: &Secrets,
    store_root: &serde_json::Value,
) -> Result<(), String> {
    secrets.usable_for(id)?;
    for field in SecretField::ALL {
        let value = match secrets.reveal(id, field)? {
            Some(value) => value,
            None => crate::settings::store::plain_secret(store_root, id, field).unwrap_or_default(),
        };
        match field {
            SecretField::VideoPassword => profile.video_password = value,
            SecretField::Proxy => profile.proxy = value,
            SecretField::Username => profile.username = value,
            SecretField::Password => profile.password = value,
            SecretField::Headers => profile.headers = value,
        }
    }
    Ok(())
}

/// The proxy address with everything between `://` and the last `@` replaced by `●●●`.
pub fn proxy_display(url: &str) -> String {
    let (scheme, rest) = match url.split_once("://") {
        Some((scheme, rest)) => (format!("{scheme}://"), rest),
        None => (String::new(), url),
    };
    match rest.rfind('@') {
        Some(at) => format!("{scheme}●●●{}", &rest[at..]),
        None => url.to_string(),
    }
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn from_hex(s: &str) -> Option<Vec<u8>> {
    if !s.len().is_multiple_of(2) || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect()
}

#[cfg(windows)]
fn encode(plain: &str) -> Result<String, String> {
    dpapi::protect(plain.as_bytes()).map(|bytes| format!("dpapi1:{}", to_hex(&bytes)))
}

#[cfg(windows)]
fn decode(stored: &str) -> Result<String, ()> {
    let hex = stored.strip_prefix("dpapi1:").ok_or(())?;
    let bytes = from_hex(hex).ok_or(())?;
    let plain = dpapi::unprotect(&bytes).map_err(|_| ())?;
    String::from_utf8(plain).map_err(|_| ())
}

#[cfg(not(windows))]
fn encode(plain: &str) -> Result<String, String> {
    Ok(format!("plain:{plain}"))
}

#[cfg(not(windows))]
fn decode(stored: &str) -> Result<String, ()> {
    let _ = from_hex;
    let _ = to_hex;
    stored.strip_prefix("plain:").map(str::to_string).ok_or(())
}

#[cfg(windows)]
mod dpapi {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    fn take(blob: CRYPT_INTEGER_BLOB) -> Vec<u8> {
        if blob.pbData.is_null() {
            return Vec::new();
        }
        // SAFETY: DPAPI returned `cbData` bytes at `pbData`, allocated with LocalAlloc; they are
        // copied out once, overwritten (a decrypted secret should not linger in freed memory) and
        // then freed. The copy itself becomes a yt-dlp argument, so it is not wiped.
        let bytes = unsafe { std::slice::from_raw_parts(blob.pbData, blob.cbData as usize) }.to_vec();
        unsafe {
            std::ptr::write_bytes(blob.pbData, 0, blob.cbData as usize);
            LocalFree(Some(HLOCAL(blob.pbData as _)));
        }
        bytes
    }

    pub fn protect(data: &[u8]) -> Result<Vec<u8>, String> {
        let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
        let mut out = CRYPT_INTEGER_BLOB::default();
        // SAFETY: `input` points at `data`, alive for the call; DPAPI only reads it.
        unsafe { CryptProtectData(&input, PCWSTR::null(), None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out) }
            .map_err(|err| {
                log::warn!("DPAPI could not protect a secret: {err}");
                "The secret could not be protected on this computer.".to_string()
            })?;
        Ok(take(out))
    }

    pub fn unprotect(data: &[u8]) -> Result<Vec<u8>, ()> {
        let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
        let mut out = CRYPT_INTEGER_BLOB::default();
        // SAFETY: as in `protect`.
        unsafe { CryptUnprotectData(&input, None, None, None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut out) }
            .map_err(|_| ())?;
        Ok(take(out))
    }
}

#[cfg(not(windows))]
fn write_owner_only(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    set_owner_only(path)
}

#[cfg(not(windows))]
fn set_owner_only(path: &std::path::Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))
}

#[cfg(windows)]
fn write_owner_only(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    // Flushed to disk before the rename, so a power cut cannot leave an empty secrets.json
    // (which would load as corrupt and clear every secret).
    let mut f = fs::File::create(path)?;
    f.write_all(bytes)?;
    f.sync_all()
}

#[cfg(windows)]
fn set_owner_only(_path: &std::path::Path) -> std::io::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::model::ProfileSettings;
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(label: &str) -> Self {
            let n = COUNTER.fetch_add(1, Ordering::SeqCst);
            let dir = std::env::temp_dir().join(format!("arcfall_secrets_{label}_{}_{n}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
        fn file(&self) -> PathBuf {
            self.0.join("secrets.json")
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn profile_root(id: &str, settings: serde_json::Value) -> serde_json::Value {
        serde_json::json!({"settings": {"version": 1, "profiles": [{"id": id, "name": "P", "settings": settings}]}})
    }

    #[test]
    fn fill_secrets_fills_all_four() {
        let dir = TempDir::new("fill");
        let (mut s, _) = Secrets::load(dir.file());
        s.set("p", SecretField::VideoPassword, "v").unwrap();
        s.set("p", SecretField::Proxy, "http://u:x@h:1").unwrap();
        s.set("p", SecretField::Username, "ali").unwrap();
        s.set("p", SecretField::Password, "-gizli").unwrap();
        let mut profile = ProfileSettings::default();
        fill_secrets(&mut profile, "p", &s, &serde_json::json!({})).unwrap();
        assert_eq!(
            (profile.video_password.as_str(), profile.proxy.as_str(), profile.username.as_str(), profile.password.as_str()),
            ("v", "http://u:x@h:1", "ali", "-gizli")
        );
        let mut other = ProfileSettings::default();
        fill_secrets(&mut other, "q", &s, &serde_json::json!({})).unwrap();
        assert_eq!(other, ProfileSettings::default());
    }

    #[test]
    fn fill_secrets_refuses_unreadable() {
        let dir = TempDir::new("fillbad");
        fs::write(dir.file(), r#"{"version":1,"profiles":{"p":{"password":"dpapi1:00ff","username":"plain:x"}}}"#).unwrap();
        let (s, _) = Secrets::load(dir.file());
        let mut profile = ProfileSettings::default();
        assert_eq!(fill_secrets(&mut profile, "p", &s, &serde_json::json!({})), Err(UNREADABLE_MESSAGE.to_string()));
    }

    #[test]
    fn fill_secrets_uses_a_plain_value_the_migration_could_not_move() {
        let dir = TempDir::new("fillplain");
        let (mut s, _) = Secrets::load(dir.file());
        let root = profile_root("p", serde_json::json!({"videoPassword": "eski", "proxy": "http://h:1"}));
        let mut profile = ProfileSettings::default();
        fill_secrets(&mut profile, "p", &s, &root).unwrap();
        assert_eq!((profile.video_password.as_str(), profile.proxy.as_str()), ("eski", "http://h:1"));
        // A value in secrets.json wins over the plain one.
        s.set("p", SecretField::VideoPassword, "yeni").unwrap();
        let mut profile = ProfileSettings::default();
        fill_secrets(&mut profile, "p", &s, &root).unwrap();
        assert_eq!(profile.video_password, "yeni");
        // A plain proxy that is not a valid proxy is not sent.
        let bad = profile_root("p", serde_json::json!({"proxy": "--exec x"}));
        let mut profile = ProfileSettings::default();
        fill_secrets(&mut profile, "p", &s, &bad).unwrap();
        assert_eq!(profile.proxy, "");
    }

    #[test]
    fn newer_file_blocks_only_its_own_profiles() {
        let dir = TempDir::new("newerfill");
        fs::write(dir.file(), r#"{"version":2,"profiles":{"p":{"proxy":"dpapi2:ab"}}}"#).unwrap();
        let (s, _) = Secrets::load(dir.file());
        let mut profile = ProfileSettings::default();
        assert_eq!(fill_secrets(&mut profile, "p", &s, &serde_json::json!({})), Err(NEWER_MESSAGE.to_string()));
        assert!(fill_secrets(&mut profile, "q", &s, &serde_json::json!({})).is_ok());
    }

    #[test]
    fn a_copy_of_a_profile_a_newer_file_holds_is_held_too() {
        let dir = TempDir::new("newercopy");
        fs::write(dir.file(), r#"{"version":2,"profiles":{"p":{"proxy":"dpapi2:ab"}}}"#).unwrap();
        let (mut s, _) = Secrets::load(dir.file());
        assert_eq!(s.copy_profile("p", "copy"), Err(NEWER_MESSAGE.to_string()));
        assert!(s.copy_profile("q", "other").is_err());
        let mut profile = ProfileSettings::default();
        // The copy would otherwise download without the proxy its source has.
        assert_eq!(fill_secrets(&mut profile, "copy", &s, &serde_json::json!({})), Err(NEWER_MESSAGE.to_string()));
        assert!(fill_secrets(&mut profile, "other", &s, &serde_json::json!({})).is_ok());
    }

    #[test]
    fn blocked_file_blocks_every_profile() {
        let dir = TempDir::new("blockedfill");
        fs::create_dir_all(dir.file()).unwrap();
        let (s, _) = Secrets::load(dir.file());
        let mut profile = ProfileSettings::default();
        assert_eq!(fill_secrets(&mut profile, "any", &s, &serde_json::json!({})), Err(BLOCKED_MESSAGE.to_string()));
    }

    #[test]
    fn set_many_saves_all_at_once() {
        let dir = TempDir::new("many");
        let (mut s, _) = Secrets::load(dir.file());
        s.set_many(&[("p".into(), SecretField::VideoPassword, "v".into()), ("q".into(), SecretField::Proxy, "http://h:1".into())])
            .unwrap();
        assert!(s.has("p", SecretField::VideoPassword) && s.has("q", SecretField::Proxy));
        assert!(!s.has("p", SecretField::Proxy));
        let (again, _) = Secrets::load(dir.file());
        assert_eq!(again.reveal("q", SecretField::Proxy).unwrap().as_deref(), Some("http://h:1"));
    }

    #[test]
    fn unreadable_file_is_blocked_not_overwritten() {
        // A path that exists but cannot be read as a file (here a folder) stands in for a locked
        // or permission-denied secrets.json: nothing may be written over it.
        let dir = TempDir::new("blocked");
        fs::create_dir_all(dir.file()).unwrap();
        let (mut s, note) = Secrets::load(dir.file());
        assert_eq!(note, LoadNote::Blocked);
        assert_eq!(s.set("p", SecretField::Password, "x"), Err(BLOCKED_MESSAGE.to_string()));
        assert!(dir.file().is_dir());
        assert!(!s.lost());
    }

    #[test]
    fn non_utf8_file_is_treated_as_corrupt() {
        let dir = TempDir::new("nonutf8");
        fs::write(dir.file(), [0xff, 0xfe, 0x00, 0x7b]).unwrap();
        let (s, note) = Secrets::load(dir.file());
        assert_eq!(note, LoadNote::Corrupt);
        assert!(s.lost());
    }

    #[test]
    fn missing_file_is_empty() {
        let dir = TempDir::new("missing");
        let (s, note) = Secrets::load(dir.file());
        assert_eq!(note, LoadNote::Fine);
        assert!(s.view().is_empty());
        assert!(!s.lost());
        assert_eq!(s.reveal("p", SecretField::Password).unwrap(), None);
        assert!(!dir.file().exists());
    }

    #[test]
    fn set_reveal_roundtrip_and_empty_clears() {
        let dir = TempDir::new("roundtrip");
        let (mut s, _) = Secrets::load(dir.file());
        s.set("p", SecretField::Password, "gizli şifre").unwrap();
        s.set("p", SecretField::Username, "ali").unwrap();
        // A fresh load reads what was saved.
        let (s2, note) = Secrets::load(dir.file());
        assert_eq!(note, LoadNote::Fine);
        assert_eq!(s2.reveal("p", SecretField::Password).unwrap().as_deref(), Some("gizli şifre"));
        assert_eq!(s2.reveal("p", SecretField::Username).unwrap().as_deref(), Some("ali"));
        s.set("p", SecretField::Password, "").unwrap();
        assert_eq!(s.reveal("p", SecretField::Password).unwrap(), None);
        s.set("p", SecretField::Username, "").unwrap();
        let raw = fs::read_to_string(dir.file()).unwrap();
        let json: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(json["profiles"], serde_json::json!({}), "{raw}");
    }

    #[cfg(windows)]
    #[test]
    fn file_never_holds_plain_text_on_windows() {
        let dir = TempDir::new("dpapi");
        let (mut s, _) = Secrets::load(dir.file());
        s.set("p", SecretField::Password, "cokgizlideger").unwrap();
        let raw = fs::read_to_string(dir.file()).unwrap();
        assert!(!raw.contains("cokgizlideger"), "{raw}");
        let json: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert!(json["profiles"]["p"]["password"].as_str().unwrap().starts_with("dpapi1:"), "{raw}");
    }

    #[cfg(not(windows))]
    #[test]
    fn file_is_owner_only_elsewhere() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new("mode");
        let (mut s, _) = Secrets::load(dir.file());
        s.set("p", SecretField::Password, "x").unwrap();
        assert_eq!(fs::metadata(dir.file()).unwrap().permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn foreign_value_is_unreadable_and_kept() {
        let dir = TempDir::new("foreign");
        let foreign = "dpapi1:00ff";
        fs::write(dir.file(), format!(r#"{{"version":1,"profiles":{{"p":{{"password":"{foreign}"}}}}}}"#)).unwrap();
        let (mut s, note) = Secrets::load(dir.file());
        assert_eq!(note, LoadNote::Fine);
        assert_eq!(s.view()["p"].password, SecretState::Unreadable);
        assert_eq!(s.reveal("p", SecretField::Password), Err(UNREADABLE_MESSAGE.to_string()));
        s.set("q", SecretField::Username, "veli").unwrap();
        let json: serde_json::Value = serde_json::from_str(&fs::read_to_string(dir.file()).unwrap()).unwrap();
        assert_eq!(json["profiles"]["p"]["password"], foreign);
        // A garbled prefix is unreadable too.
        fs::write(dir.file(), r#"{"version":1,"profiles":{"p":{"password":"what"}}}"#).unwrap();
        let (s, _) = Secrets::load(dir.file());
        assert_eq!(s.view()["p"].password, SecretState::Unreadable);
    }

    #[test]
    fn corrupt_file_is_deleted_and_marked_lost() {
        let dir = TempDir::new("corrupt");
        fs::write(dir.file(), "{ not json gizli").unwrap();
        let (mut s, note) = Secrets::load(dir.file());
        assert_eq!(note, LoadNote::Corrupt);
        assert!(s.lost());
        assert!(!fs::read_to_string(dir.file()).unwrap_or_default().contains("gizli"));
        // The mark survives a restart until it is dismissed.
        let (s2, _) = Secrets::load(dir.file());
        assert!(s2.lost());
        s.dismiss_lost().unwrap();
        assert!(!s.lost());
        let (s3, note) = Secrets::load(dir.file());
        assert_eq!(note, LoadNote::Fine);
        assert!(!s3.lost());
    }

    #[test]
    fn newer_version_is_not_overwritten() {
        let dir = TempDir::new("newer");
        let raw = r#"{"version":2,"profiles":{"p":{"password":"dpapi2:abcd"}}}"#;
        fs::write(dir.file(), raw).unwrap();
        let (mut s, note) = Secrets::load(dir.file());
        assert_eq!(note, LoadNote::Newer);
        assert!(s.view().is_empty());
        assert_eq!(s.set("p", SecretField::Password, "x"), Err(NEWER_MESSAGE.to_string()));
        assert!(s.remove_profile("p").is_err());
        assert!(s.retain_profiles(&[]).is_err());
        assert!(s.copy_profile("p", "q").is_err());
        assert_eq!(fs::read_to_string(dir.file()).unwrap(), raw);
    }

    #[test]
    fn a_version_that_is_not_a_whole_number_is_treated_as_newer() {
        for version in [r#""2""#, "2.0", "-1", "null"] {
            let dir = TempDir::new("odd-version");
            let raw = format!(r#"{{"version":{version},"profiles":{{"p":{{"password":"dpapi2:abcd"}}}}}}"#);
            fs::write(dir.file(), &raw).unwrap();
            let (s, note) = Secrets::load(dir.file());
            assert_eq!(note, LoadNote::Newer, "version {version}");
            assert!(s.view().is_empty());
            assert_eq!(fs::read_to_string(dir.file()).unwrap(), raw, "version {version}");
        }
    }

    #[test]
    fn copy_and_remove_profile() {
        let dir = TempDir::new("copy");
        let (mut s, _) = Secrets::load(dir.file());
        s.set("a", SecretField::VideoPassword, "vp").unwrap();
        s.set("a", SecretField::Proxy, "http://u:p@h:1").unwrap();
        s.copy_profile("a", "b").unwrap();
        assert_eq!(s.reveal("b", SecretField::VideoPassword).unwrap().as_deref(), Some("vp"));
        assert_eq!(s.reveal("b", SecretField::Proxy).unwrap().as_deref(), Some("http://u:p@h:1"));
        // Copying a profile with no secrets leaves the target empty.
        s.copy_profile("none", "c").unwrap();
        assert!(!s.view().contains_key("c"));
        s.remove_profile("a").unwrap();
        assert!(!s.view().contains_key("a"));
        let (s2, _) = Secrets::load(dir.file());
        assert!(!s2.view().contains_key("a"));
        assert!(s2.view().contains_key("b"));
    }

    #[test]
    fn retain_profiles_drops_orphans() {
        let dir = TempDir::new("retain");
        let (mut s, _) = Secrets::load(dir.file());
        s.set("a", SecretField::Password, "1").unwrap();
        s.set("gone", SecretField::Password, "2").unwrap();
        s.retain_profiles(&["a", "default"]).unwrap();
        let (s2, _) = Secrets::load(dir.file());
        assert!(s2.view().contains_key("a"));
        assert!(!s2.view().contains_key("gone"));
    }

    #[test]
    fn retain_without_change_does_not_write() {
        let dir = TempDir::new("retain_nowrite");
        let (mut s, _) = Secrets::load(dir.file());
        s.retain_profiles(&["a"]).unwrap();
        assert!(!dir.file().exists());
    }

    #[test]
    fn proxy_display_hides_percent_encoded_user_info() {
        let shown = proxy_display("http://ali:p%40ss@host:8080");
        assert_eq!(shown, "http://●●●@host:8080");
        assert!(!shown.contains("ali") && !shown.contains("p%40ss"));
        assert_eq!(proxy_display("socks5://127.0.0.1:9050"), "socks5://127.0.0.1:9050");
        let raw_at = proxy_display("http://ali:p@ss@host:1");
        assert_eq!(raw_at, "http://●●●@host:1");
    }

    #[test]
    fn view_never_contains_passwords() {
        let dir = TempDir::new("view");
        let (mut s, _) = Secrets::load(dir.file());
        s.set("p", SecretField::VideoPassword, "videogizli").unwrap();
        s.set("p", SecretField::Password, "hesapgizli").unwrap();
        s.set("p", SecretField::Username, "ali").unwrap();
        s.set("p", SecretField::Proxy, "http://u:proxygizli@h:1").unwrap();
        let v = s.view();
        let json = serde_json::to_string(&v).unwrap();
        for secret in ["videogizli", "hesapgizli", "proxygizli"] {
            assert!(!json.contains(secret), "{json}");
        }
        let p = &v["p"];
        assert_eq!(p.video_password, SecretState::Saved);
        assert_eq!(p.password, SecretState::Saved);
        assert_eq!(p.username_text, "ali");
        assert_eq!(p.proxy_display, "http://●●●@h:1");
        assert!(json.contains("\"videoPassword\":\"saved\""), "{json}");
    }

    #[test]
    fn headers_secret_roundtrip_and_view_state() {
        let dir = TempDir::new("headers");
        let (mut s, _) = Secrets::load(dir.file());
        s.set("p", SecretField::Headers, "Authorization: Bearer gizli").unwrap();
        let view = s.view();
        assert_eq!(view["p"].headers, SecretState::Saved);
        assert_eq!(view["p"].password, SecretState::None);
        let json = serde_json::to_string(&view["p"]).unwrap();
        assert!(!json.contains("gizli") && json.contains("\"headers\":\"saved\""), "{json}");
        let mut profile = ProfileSettings::default();
        fill_secrets(&mut profile, "p", &s, &serde_json::json!({})).unwrap();
        assert_eq!(profile.headers, "Authorization: Bearer gizli");
        let (again, _) = Secrets::load(dir.file());
        assert_eq!(again.reveal("p", SecretField::Headers).unwrap().as_deref(), Some("Authorization: Bearer gizli"));
        assert!(!fs::read_to_string(dir.file()).unwrap().contains("gizli"));
        assert_eq!(ProfileSecretsView::empty().headers, SecretState::None);
        assert!(SecretField::ALL.contains(&SecretField::Headers));
    }
}
