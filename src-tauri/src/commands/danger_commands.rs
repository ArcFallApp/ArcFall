//! Ayarlar 3b-2: the only writer of a profile's dangerous fields (settings/danger.rs). Rust checks
//! the value, asks in its own native window, in the app's language, showing the whole value, and
//! saves only after "Yes". The webview can neither skip the question nor choose its text.

use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::commands::settings_commands::{modify_view, SecretsState, SettingsLock, SettingsView};
use crate::services::store_service::StoreService;
use crate::settings::danger::{is_off, validate_danger, DangerField};
use crate::settings::model::{danger_value, set_danger_field};
use crate::settings::store::{self, read_settings};

pub const ANOTHER_OPEN: &str = "Another confirmation is already open.";

/// At most one confirmation window at a time: a second request is refused at once instead of
/// queueing windows the user would click through.
#[derive(Default)]
pub struct ConfirmGate(AtomicBool);

pub struct GateGuard<'a>(&'a AtomicBool);

impl Drop for GateGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl ConfirmGate {
    pub fn try_open(&self) -> Option<GateGuard<'_>> {
        self.0.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).ok().map(|_| GateGuard(&self.0))
    }
}

/// The confirmation window's text, built here in the app's language: never by the webview.
#[derive(Clone, Debug, PartialEq)]
pub struct ConfirmText {
    pub title: String,
    pub body: String,
    pub yes: String,
    pub cancel: String,
}

/// Row name (as the settings window titles it) and the one-sentence effect, TR and EN.
fn row_copy(field: DangerField, turkish: bool) -> (&'static str, &'static str) {
    match (field, turkish) {
        (DangerField::NoCheckCertificates, true) => (
            "Sertifika denetimini kapat",
            "Sitelerin güvenlik sertifikaları denetlenmez; bağlantın izlenebilir ya da değiştirilebilir.",
        ),
        (DangerField::NoCheckCertificates, false) => (
            "Skip certificate checks",
            "Websites' security certificates are not checked; your connection can be watched or changed.",
        ),
        (DangerField::ExecBefore, true) => ("İndirmeden önce komut", "Bu komut her indirme başlamadan önce bilgisayarında çalışır."),
        (DangerField::ExecBefore, false) => ("Command before download", "This command runs on your computer before every download."),
        (DangerField::ExecAfter, true) => ("İndirmeden sonra komut", "Bu komut her indirmeden sonra bilgisayarında çalışır."),
        (DangerField::ExecAfter, false) => ("Command after download", "This command runs on your computer after every download."),
        (DangerField::RawArgs, true) => ("Ham argümanlar", "Bu argümanlar her indirmede yt-dlp'ye olduğu gibi verilir."),
        (DangerField::RawArgs, false) => ("Raw arguments", "These arguments are passed to yt-dlp as they are on every download."),
        (DangerField::PostprocessorArgs, true) => (
            "Son işlem argümanları",
            "Bu argümanlar ffmpeg'e verilir; bilgisayarında istenen yere dosya yazabilir.",
        ),
        (DangerField::PostprocessorArgs, false) => (
            "Postprocessor arguments",
            "These arguments go to ffmpeg; they can write files anywhere on your computer.",
        ),
    }
}

/// Longest run without spaces the native window shows on one line.
const LINE_RUN: usize = 48;

/// Breaks every run of more than `LINE_RUN` characters without whitespace into lines: the native
/// window would cut such a word with "…" and hide its end (a second command, for one).
fn break_long_runs(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut run = 0;
    for c in text.chars() {
        if c.is_whitespace() {
            run = 0;
        } else {
            if run == LINE_RUN {
                out.push('\n');
                run = 0;
            }
            run += 1;
        }
        out.push(c);
    }
    out
}

/// One block per item: profile, row, effect and the whole new value.
pub fn confirm_text(language: &str, items: &[(String, DangerField, Value)]) -> ConfirmText {
    let turkish = language == "turkish";
    let (profile_label, value_label, question) = if turkish {
        ("Profil", "Yeni değer", "Kaydedilsin mi?")
    } else {
        ("Profile", "New value", "Save it?")
    };
    let blocks: Vec<String> = items
        .iter()
        .map(|(profile, field, value)| {
            let (row, effect) = row_copy(*field, turkish);
            let shown = match value {
                Value::Bool(true) => (if turkish { "açık" } else { "on" }).to_string(),
                Value::Bool(false) => (if turkish { "kapalı" } else { "off" }).to_string(),
                Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            let (profile, shown) = (break_long_runs(profile), break_long_runs(&shown));
            format!("{profile_label}: {profile}\n{row}\n{effect}\n\n{value_label}:\n{shown}")
        })
        .collect();
    ConfirmText {
        title: (if turkish { "ArcFall — onay gerekiyor" } else { "ArcFall — confirmation needed" }).to_string(),
        body: format!("{}\n\n{question}", blocks.join("\n\n———\n\n")),
        yes: (if turkish { "Evet, kaydet" } else { "Yes, save" }).to_string(),
        cancel: (if turkish { "İptal" } else { "Cancel" }).to_string(),
    }
}

#[derive(Serialize, Debug)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub enum DangerOutcome {
    // Boxed: the settings view is large and the other outcome is empty.
    Saved { view: Box<SettingsView> },
    Cancelled,
}

/// Validate → unknown profile refused → off or unchanged saved at once → otherwise ask (without
/// the settings lock: the window may stay open for minutes) → save under the lock after "Yes".
#[allow(clippy::too_many_arguments)]
pub async fn set_danger_impl<F, Fut>(
    store: &StoreService,
    lock: &SettingsLock,
    secrets: &SecretsState,
    gate: &ConfirmGate,
    id: &str,
    field: DangerField,
    value: &Value,
    ask: F,
) -> Result<DangerOutcome, String>
where
    F: FnOnce(ConfirmText) -> Fut,
    Fut: Future<Output = bool>,
{
    let valid = validate_danger(field, value)?;
    let data = read_settings(store);
    let profile = data.profiles.iter().find(|p| p.id == id).ok_or("Unknown profile.")?;
    let quiet = is_off(&valid) || danger_value(&profile.settings, field) == valid;
    let _guard;
    if !quiet {
        _guard = gate.try_open().ok_or(ANOTHER_OPEN)?;
        let text = confirm_text(&data.app.language, &[(profile.name.clone(), field, valid.clone())]);
        if !ask(text).await {
            return Ok(DangerOutcome::Cancelled);
        }
    }
    let view = modify_view(store, lock, secrets, |data| {
        let profile = store::profile_mut(data, id).map_err(|_| "Unknown profile.".to_string())?;
        set_danger_field(&mut profile.settings, field, &valid);
        Ok(())
    })
    .await?;
    Ok(DangerOutcome::Saved { view: Box::new(view) })
}

/// Shows the native Yes/Cancel window parented to `window` and waits for the answer; closing the
/// window counts as Cancel.
pub async fn ask_native(window: &WebviewWindow, text: ConfirmText) -> bool {
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .message(text.body)
        .title(text.title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(text.yes, text.cancel))
        .parent(window)
        .show(move |ok| {
            let _ = tx.send(ok);
        });
    rx.await.unwrap_or(false)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn profile_set_danger(
    window: WebviewWindow,
    id: String,
    field: DangerField,
    value: Value,
    store: State<'_, Arc<StoreService>>,
    lock: State<'_, SettingsLock>,
    secrets: State<'_, SecretsState>,
    gate: State<'_, ConfirmGate>,
) -> Result<DangerOutcome, String> {
    set_danger_impl(&store, &lock, &secrets, &gate, &id, field, &value, |text| ask_native(&window, text)).await
}

/// One ticked dangerous value of an import: the profile's index in the preview and the field. The
/// value itself comes from the file Rust keeps, never from the webview.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct DangerPick {
    pub profile: usize,
    pub field: DangerField,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::settings_commands::{create_profile_impl, delete_profile_impl, secrets_path, SecretsState, SettingsLock};
    use crate::services::store_service::StoreService;
    use crate::settings::danger::DangerField;
    use crate::settings::secrets::Secrets;
    use crate::settings::store::{read_settings, DEFAULT_PROFILE_ID};
    use serde_json::json;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    struct Env {
        dir: PathBuf,
        store: Arc<StoreService>,
        lock: SettingsLock,
        secrets: SecretsState,
        gate: ConfirmGate,
    }
    impl Drop for Env {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    fn env(label: &str) -> Env {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!("arcfall_danger_cmd_{label}_{}_{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = Arc::new(StoreService::new(dir.join("appdata")));
        let secrets = SecretsState(Mutex::new(Secrets::load(secrets_path(&store)).0));
        Env { dir, store, lock: SettingsLock::default(), secrets, gate: ConfirmGate::default() }
    }

    fn stored(e: &Env, id: &str) -> crate::settings::model::ProfileSettings {
        read_settings(&e.store).profiles.into_iter().find(|p| p.id == id).unwrap().settings
    }

    async fn set(e: &Env, field: DangerField, value: serde_json::Value, answer: bool, asked: &AtomicUsize) -> Result<DangerOutcome, String> {
        set_danger_impl(&e.store, &e.lock, &e.secrets, &e.gate, DEFAULT_PROFILE_ID, field, &value, |_text| async move {
            asked.fetch_add(1, Ordering::SeqCst);
            answer
        })
        .await
    }

    #[tokio::test]
    async fn set_danger_asks_then_saves() {
        let e = env("asks");
        let seen = Mutex::new(None::<ConfirmText>);
        let out = set_danger_impl(&e.store, &e.lock, &e.secrets, &e.gate, DEFAULT_PROFILE_ID, DangerField::ExecAfter, &json!("  echo {} done "), |text| {
            *seen.lock().unwrap() = Some(text);
            async { true }
        })
        .await
        .unwrap();
        assert!(matches!(out, DangerOutcome::Saved { .. }));
        let text = seen.lock().unwrap().clone().unwrap();
        assert!(text.body.contains("echo {} done"), "{}", text.body);
        let name = read_settings(&e.store).profiles[0].name.clone();
        assert!(text.body.contains(&name), "{}", text.body);
        assert_eq!(stored(&e, DEFAULT_PROFILE_ID).exec_after, "echo {} done");
    }

    #[tokio::test]
    async fn set_danger_cancel_changes_nothing() {
        let e = env("cancel");
        let before = std::fs::read(e.store.store_path()).ok();
        let asked = AtomicUsize::new(0);
        let out = set(&e, DangerField::NoCheckCertificates, json!(true), false, &asked).await.unwrap();
        assert!(matches!(out, DangerOutcome::Cancelled));
        assert_eq!(asked.load(Ordering::SeqCst), 1);
        assert!(!stored(&e, DEFAULT_PROFILE_ID).no_check_certificates);
        assert_eq!(std::fs::read(e.store.store_path()).ok(), before);
        assert_eq!(serde_json::to_value(&out).unwrap(), json!({"outcome": "cancelled"}));
    }

    #[tokio::test]
    async fn set_danger_off_or_unchanged_saves_without_asking() {
        let e = env("off");
        let asked = AtomicUsize::new(0);
        set(&e, DangerField::RawArgs, json!("--write-comments"), true, &asked).await.unwrap();
        assert_eq!(asked.load(Ordering::SeqCst), 1);
        // The same value again (also with spaces around it): no question.
        let out = set(&e, DangerField::RawArgs, json!(" --write-comments "), false, &asked).await.unwrap();
        assert!(matches!(out, DangerOutcome::Saved { .. }));
        // Clearing: no question either.
        set(&e, DangerField::RawArgs, json!(""), false, &asked).await.unwrap();
        set(&e, DangerField::NoCheckCertificates, json!(false), false, &asked).await.unwrap();
        assert_eq!(asked.load(Ordering::SeqCst), 1);
        assert_eq!(stored(&e, DEFAULT_PROFILE_ID).raw_args, "");
    }

    #[tokio::test]
    async fn set_danger_invalid_never_asks() {
        let e = env("invalid");
        let asked = AtomicUsize::new(0);
        let err = set(&e, DangerField::RawArgs, json!("--exec=calc"), true, &asked).await.unwrap_err();
        assert_eq!(err, "ArcFall does not allow --exec in the raw arguments.");
        assert!(set(&e, DangerField::NoCheckCertificates, json!("yes"), true, &asked).await.is_err());
        let err = set_danger_impl(&e.store, &e.lock, &e.secrets, &e.gate, "nope", DangerField::ExecAfter, &json!("x"), |_| async { true })
            .await
            .unwrap_err();
        assert_eq!(err, "Unknown profile.");
        assert_eq!(asked.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn set_danger_does_not_hold_the_settings_lock_while_asking() {
        let e = env("lock");
        let free = AtomicUsize::new(0);
        set_danger_impl(&e.store, &e.lock, &e.secrets, &e.gate, DEFAULT_PROFILE_ID, DangerField::ExecBefore, &json!("x"), |_| {
            if e.lock.0.try_lock().is_ok() {
                free.fetch_add(1, Ordering::SeqCst);
            }
            async { true }
        })
        .await
        .unwrap();
        assert_eq!(free.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn set_danger_after_profile_deleted_during_dialog() {
        let e = env("deleted");
        let other = create_profile_impl(&e.store, &e.lock, &e.secrets, "Öteki", None).await.unwrap();
        let err = set_danger_impl(&e.store, &e.lock, &e.secrets, &e.gate, &other.id, DangerField::ExecAfter, &json!("calc"), |_| async {
            delete_profile_impl(&e.store, &e.lock, &e.secrets, &other.id).await.unwrap();
            true
        })
        .await
        .unwrap_err();
        assert_eq!(err, "Unknown profile.");
        assert!(read_settings(&e.store).profiles.iter().all(|p| p.id != other.id));
        // Changed meanwhile: the confirmed value wins.
        let out = set_danger_impl(&e.store, &e.lock, &e.secrets, &e.gate, DEFAULT_PROFILE_ID, DangerField::ExecAfter, &json!("b"), |_| async {
            crate::commands::settings_commands::update_profile_impl(&e.store, &e.lock, DEFAULT_PROFILE_ID, &json!({"audioOnly": true}))
                .await
                .unwrap();
            true
        })
        .await
        .unwrap();
        assert!(matches!(out, DangerOutcome::Saved { .. }));
        let s = stored(&e, DEFAULT_PROFILE_ID);
        assert!(s.audio_only && s.exec_after == "b");
    }

    #[tokio::test]
    async fn second_confirmation_is_refused_while_one_is_open() {
        let e = env("second");
        let inner = Mutex::new(None::<Result<DangerOutcome, String>>);
        set_danger_impl(&e.store, &e.lock, &e.secrets, &e.gate, DEFAULT_PROFILE_ID, DangerField::ExecBefore, &json!("a"), |_| async {
            let second = set_danger_impl(&e.store, &e.lock, &e.secrets, &e.gate, DEFAULT_PROFILE_ID, DangerField::ExecAfter, &json!("b"), |_| async { true }).await;
            *inner.lock().unwrap() = Some(second);
            true
        })
        .await
        .unwrap();
        assert_eq!(inner.lock().unwrap().take().unwrap().unwrap_err(), "Another confirmation is already open.");
        // Closed again once the first one ended.
        let asked = AtomicUsize::new(0);
        assert!(set(&e, DangerField::ExecAfter, json!("c"), true, &asked).await.is_ok());
        assert_eq!(stored(&e, DEFAULT_PROFILE_ID).exec_after, "c");
    }

    #[test]
    fn confirm_text_language_and_full_value() {
        let long = format!("cmd /c {} end", "x".repeat(900));
        let items = vec![
            ("Müzik".to_string(), DangerField::ExecAfter, json!(long.clone())),
            ("Müzik".to_string(), DangerField::NoCheckCertificates, json!(true)),
        ];
        let tr = confirm_text("turkish", &items);
        assert_eq!(tr.title, "ArcFall — onay gerekiyor");
        assert_eq!((tr.yes.as_str(), tr.cancel.as_str()), ("Evet, kaydet", "İptal"));
        // The long value is broken into lines (long_runs_without_spaces_are_shown_in_full_lines).
        let tr_joined = tr.body.replace("x\nx", "xx");
        for part in ["Müzik", "İndirmeden sonra komut", "Bu komut her indirmeden sonra bilgisayarında çalışır.", long.as_str(), "Sertifika denetimini kapat", "açık"] {
            assert!(tr_joined.contains(part), "{part} missing in {}", tr.body);
        }
        let en = confirm_text("english", &items);
        assert_eq!(en.title, "ArcFall — confirmation needed");
        assert_eq!((en.yes.as_str(), en.cancel.as_str()), ("Yes, save", "Cancel"));
        let en_joined = en.body.replace("x\nx", "xx");
        for part in ["Command after download", "This command runs on your computer after every download.", long.as_str(), "Skip certificate checks"] {
            assert!(en_joined.contains(part), "{part} missing in {}", en.body);
        }
        let other = confirm_text("german", &items[..1]);
        assert_eq!(other.title, "ArcFall — confirmation needed");
        for (field, tr_row, en_row) in [
            (DangerField::ExecBefore, "İndirmeden önce komut", "Command before download"),
            (DangerField::RawArgs, "Ham argümanlar", "Raw arguments"),
            (DangerField::PostprocessorArgs, "Son işlem argümanları", "Postprocessor arguments"),
        ] {
            let item = vec![("P".to_string(), field, json!("v"))];
            assert!(confirm_text("turkish", &item).body.contains(tr_row));
            assert!(confirm_text("english", &item).body.contains(en_row));
        }
    }

    #[test]
    fn long_runs_without_spaces_are_shown_in_full_lines() {
        // The native window cuts a word wider than itself with "…": a long value (or profile
        // name) without spaces is shown in lines of at most 48 characters, nothing left out.
        let value = format!("cmd{}&evil", "a".repeat(1021));
        let name = "P".repeat(100);
        let text = confirm_text("english", &[(name.clone(), DangerField::ExecBefore, json!(value.clone()))]);
        assert!(text.body.lines().all(|l| l.chars().count() <= 48 || l.contains(' ')), "{}", text.body);
        let joined: String = text.body.split('\n').collect();
        assert!(joined.contains(&value) && joined.contains(&name), "{}", text.body);
        assert!(text.body.lines().any(|l| l.ends_with("&evil")));
        // Short words and Turkish letters stay as they are.
        let plain = confirm_text("turkish", &[("Müzik".into(), DangerField::ExecAfter, json!("cmd /c echo {} ğüşıöç"))]);
        assert!(plain.body.contains("Profil: Müzik") && plain.body.contains("\ncmd /c echo {} ğüşıöç\n"));
    }

    #[test]
    fn gate_reopens_when_the_guard_drops() {
        let gate = ConfirmGate::default();
        let guard = gate.try_open().unwrap();
        assert!(gate.try_open().is_none());
        drop(guard);
        assert!(gate.try_open().is_some());
    }

    #[tokio::test]
    async fn copy_profile_copies_danger_without_asking() {
        let e = env("copy");
        let asked = AtomicUsize::new(0);
        set(&e, DangerField::ExecAfter, json!("echo {}"), true, &asked).await.unwrap();
        let copy = create_profile_impl(&e.store, &e.lock, &e.secrets, "Kopya", Some(DEFAULT_PROFILE_ID)).await.unwrap();
        assert_eq!(copy.settings.exec_after, "echo {}");
        assert_eq!(asked.load(Ordering::SeqCst), 1);
    }
}
