//! Start schedule: when the download queue may start ("Hemen | Bir kez | Her gün").
//!
//! This file holds the pure calendar model. The download manager keeps the gate itself
//! (`download/manager.rs`); it only learns "open/closed" and when the gate opens next.

use chrono::{Datelike, Duration as ChronoDuration, NaiveDateTime, NaiveTime};
use serde::{Deserialize, Serialize};

const MINUTES_PER_DAY: u16 = 1440;
const ALL_DAYS: u8 = 0x7F;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StartMode {
    Now,
    Once,
    Daily,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StartSchedule {
    pub mode: StartMode,
    /// Time shown in the panel for "Bir kez", minutes 0..1439.
    pub once_min: u16,
    /// The exact local moment while `mode == Once`.
    pub once_at: Option<NaiveDateTime>,
    pub start_min: u16,
    pub end_min: u16,
    /// bit0 = Monday … bit6 = Sunday.
    pub days: u8,
    pub pause_at_end: bool,
    pub tray_hint_shown: bool,
}

impl Default for StartSchedule {
    fn default() -> Self {
        Self {
            mode: StartMode::Now,
            once_min: 120,
            once_at: None,
            start_min: 60,
            end_min: 420,
            days: ALL_DAYS,
            pause_at_end: true,
            tray_hint_shown: false,
        }
    }
}

/// `Err` carries the key the panel turns into a message: "same" | "noDays" | "range".
pub fn validate(s: &StartSchedule) -> Result<(), &'static str> {
    if s.once_min >= MINUTES_PER_DAY || s.start_min >= MINUTES_PER_DAY || s.end_min >= MINUTES_PER_DAY {
        return Err("range");
    }
    if s.start_min == s.end_min {
        return Err("same");
    }
    if s.days & ALL_DAYS == 0 {
        return Err("noDays");
    }
    Ok(())
}

fn at_minute(day: chrono::NaiveDate, min: u16) -> NaiveDateTime {
    let t = NaiveTime::from_hms_opt(u32::from(min / 60), u32::from(min % 60), 0).unwrap_or(NaiveTime::MIN);
    day.and_time(t)
}

/// Today at `min`, or tomorrow when that moment is not ahead of `now`.
pub fn once_at_for(min: u16, now: NaiveDateTime) -> NaiveDateTime {
    let today = at_minute(now.date(), min);
    if today > now {
        today
    } else {
        today + ChronoDuration::days(1)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GateCalc {
    pub open: bool,
    pub opens_at: Option<NaiveDateTime>,
}

const OPEN: GateCalc = GateCalc { open: true, opens_at: None };

fn day_selected(days: u8, day: chrono::NaiveDate) -> bool {
    days & (1 << day.weekday().num_days_from_monday()) != 0
}

/// The window that starts on `day`: [day+start, day+end), end on the next day when end ≤ start.
fn window_of(s: &StartSchedule, day: chrono::NaiveDate) -> (NaiveDateTime, NaiveDateTime) {
    let start = at_minute(day, s.start_min);
    let mut end = at_minute(day, s.end_min);
    if s.end_min <= s.start_min {
        end += ChronoDuration::days(1);
    }
    (start, end)
}

pub fn gate_at(s: &StartSchedule, now: NaiveDateTime) -> GateCalc {
    match s.mode {
        StartMode::Now => OPEN,
        StartMode::Once => match s.once_at {
            Some(at) if now < at => GateCalc { open: false, opens_at: Some(at) },
            _ => OPEN,
        },
        StartMode::Daily => {
            let today = now.date();
            for day in [today - ChronoDuration::days(1), today] {
                if day_selected(s.days, day) {
                    let (start, end) = window_of(s, day);
                    if start <= now && now < end {
                        return OPEN;
                    }
                }
            }
            let opens_at = (0..=8)
                .map(|i| today + ChronoDuration::days(i))
                .filter(|d| day_selected(s.days, *d))
                .map(|d| window_of(s, d).0)
                .find(|start| *start > now);
            GateCalc { open: false, opens_at }
        }
    }
}

// ---- Saved setting and the wall-clock loop ------------------------------------------------

use std::sync::Arc;
use std::time::Duration;

use chrono::{Local, TimeZone};
use tauri::{AppHandle, Emitter, Manager};

use crate::download::manager::DownloadManagerHandle;
use crate::services::store_service::StoreService;

/// store.json key.
pub const STORE_KEY: &str = "startSchedule";
/// Sent with the whole `StartSchedule` when Rust changed it ("Bir kez" became "Hemen").
pub const CHANGED_EVENT: &str = "schedule:changed";
/// How often the wall clock is read: a sleep, a resume or a clock change is noticed within this.
pub const CHECK_EVERY: Duration = Duration::from_secs(20);

/// The setting as the app runs with it.
pub struct ScheduleState(pub std::sync::Mutex<StartSchedule>);

impl ScheduleState {
    pub fn get(&self) -> StartSchedule {
        self.0.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }
}

/// A missing or unreadable key reads as the defaults.
pub fn load(store: &StoreService) -> StartSchedule {
    let data = store.read();
    data.get(STORE_KEY)
        .and_then(|v| serde_json::from_value::<StartSchedule>(v.clone()).ok())
        .unwrap_or_default()
}

pub fn save(store: &StoreService, s: &StartSchedule) -> std::io::Result<()> {
    let _guard = store.write_lock();
    let mut data = store.read();
    if !data.is_object() {
        data = serde_json::json!({});
    }
    data[STORE_KEY] = serde_json::to_value(s).map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    store.write(&data)
}

#[derive(Debug, PartialEq)]
pub struct Tick {
    pub gate: GateCalc,
    /// "Bir kez" reached its moment and is now "Hemen" (save it, tell the renderer).
    pub flipped_to_now: bool,
}

pub fn tick(s: &mut StartSchedule, now: NaiveDateTime) -> Tick {
    let gate = gate_at(s, now);
    let flipped_to_now = s.mode == StartMode::Once && gate.open;
    if flipped_to_now {
        s.mode = StartMode::Now;
        s.once_at = None;
    }
    Tick { gate, flipped_to_now }
}

/// Epoch milliseconds of a local wall-clock moment (the earlier one in a DST fold).
pub fn to_ms(t: NaiveDateTime) -> Option<i64> {
    Local.from_local_datetime(&t).earliest().map(|d| d.timestamp_millis())
}

pub fn local_now() -> NaiveDateTime {
    Local::now().naive_local()
}

/// The body of `start_schedule_set`: checks, fixes the "Bir kez" moment, saves. An invalid one
/// is refused with its key ("same" | "noDays" | "range") and nothing changes.
pub fn apply_set(store: &StoreService, current: &StartSchedule, mut incoming: StartSchedule, now: NaiveDateTime) -> Result<StartSchedule, String> {
    validate(&incoming).map_err(str::to_string)?;
    incoming.once_at = (incoming.mode == StartMode::Once).then(|| once_at_for(incoming.once_min, now));
    incoming.tray_hint_shown |= current.tray_hint_shown;
    save(store, &incoming).map_err(|e| e.to_string())?;
    Ok(incoming)
}

/// Reads the clock once; saves and announces a "Bir kez" that came due. Returns the setting and
/// the gate to hand to the download manager.
fn read_clock(app: &AppHandle) -> (StartSchedule, Tick) {
    let state = app.state::<ScheduleState>();
    let (t, s) = {
        let mut s = state.0.lock().unwrap_or_else(|p| p.into_inner());
        let t = tick(&mut s, local_now());
        (t, s.clone())
    };
    if t.flipped_to_now {
        if let Err(err) = save(&app.state::<Arc<StoreService>>(), &s) {
            log::warn!("start schedule: could not save: {err}");
        }
        if let Err(err) = app.emit(CHANGED_EVENT, &s) {
            log::warn!("broadcast failed for {CHANGED_EVENT}: {err}");
        }
    }
    (s, t)
}

/// Whether a gate that closes now may pause running downloads. Only the clock reaching a daily
/// window's end does: saving the setting (`by_clock` false) never stops what is downloading, and
/// "Bir kez" has no end time (its pause box is not even shown).
pub fn pauses_at_close(s: &StartSchedule, by_clock: bool) -> bool {
    by_clock && s.mode == StartMode::Daily && s.pause_at_end
}

/// Reads the clock and hands the gate to the download manager (which ignores an unchanged one).
/// `by_clock`: called by the loop, not by a settings change (see `pauses_at_close`).
pub async fn check(app: &AppHandle, by_clock: bool) {
    let (s, t) = read_clock(app);
    let opens_at_ms = t.gate.opens_at.and_then(to_ms);
    let pause = pauses_at_close(&s, by_clock);
    if let Err(err) = app.state::<DownloadManagerHandle>().set_gate(t.gate.open, opens_at_ms, pause).await {
        log::warn!("start schedule: download manager unavailable: {err}");
    }
}

/// At startup, before anything can queue a download: loads the setting and closes the gate if
/// it should be closed. A "Bir kez" that came due while ArcFall was closed starts at once.
pub fn init(app: &AppHandle) {
    let s = load(&app.state::<Arc<StoreService>>());
    app.manage(ScheduleState(std::sync::Mutex::new(s)));
    let (s, t) = read_clock(app);
    app.state::<DownloadManagerHandle>().set_gate_now(t.gate.open, t.gate.opens_at.and_then(to_ms), pauses_at_close(&s, true));
}

/// Every `CHECK_EVERY`: read the wall clock again (never "sleep until the next boundary": a
/// sleeping PC or a clock change would make that late).
pub fn spawn_loop(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(CHECK_EVERY).await;
            check(&app, true).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDateTime;

    /// 2026-12-28 is a Monday.
    fn dt(s: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M").unwrap()
    }

    fn daily(start: u16, end: u16, days: u8) -> StartSchedule {
        StartSchedule {
            mode: StartMode::Daily,
            start_min: start,
            end_min: end,
            days,
            ..StartSchedule::default()
        }
    }

    #[test]
    fn only_the_clock_ending_a_daily_window_pauses_downloads() {
        let daily = StartSchedule { mode: StartMode::Daily, pause_at_end: true, ..StartSchedule::default() };
        assert!(pauses_at_close(&daily, true));
        assert!(!pauses_at_close(&daily, false), "saving the setting never pauses");
        let once = StartSchedule { mode: StartMode::Once, pause_at_end: true, ..StartSchedule::default() };
        assert!(!pauses_at_close(&once, true), "Bir kez has no end time");
        let unticked = StartSchedule { pause_at_end: false, ..daily };
        assert!(!pauses_at_close(&unticked, true));
    }

    #[test]
    fn defaults_match_the_spec() {
        let d = StartSchedule::default();
        assert_eq!(
            (d.mode, d.once_min, d.start_min, d.end_min, d.days, d.pause_at_end, d.tray_hint_shown),
            (StartMode::Now, 120, 60, 420, 0x7F, true, false)
        );
        assert_eq!(d.once_at, None);
    }

    #[test]
    fn validate_rejects_same_start_and_end() {
        assert_eq!(validate(&daily(60, 60, 0x7F)), Err("same"));
    }

    #[test]
    fn validate_rejects_no_days() {
        assert_eq!(validate(&daily(60, 420, 0)), Err("noDays"));
    }

    #[test]
    fn validate_rejects_out_of_range() {
        assert_eq!(validate(&daily(1440, 420, 0x7F)), Err("range"));
        let s = StartSchedule { once_min: 1440, ..StartSchedule::default() };
        assert_eq!(validate(&s), Err("range"));
        assert_eq!(validate(&StartSchedule::default()), Ok(()));
    }

    #[test]
    fn once_at_for_is_today_when_still_ahead() {
        assert_eq!(once_at_for(120, dt("2026-12-28 01:00")), dt("2026-12-28 02:00"));
    }

    #[test]
    fn once_at_for_is_tomorrow_when_past_or_equal() {
        assert_eq!(once_at_for(120, dt("2026-12-28 02:00")), dt("2026-12-29 02:00"));
        assert_eq!(once_at_for(120, dt("2026-12-28 13:00")), dt("2026-12-29 02:00"));
    }

    #[test]
    fn once_opens_at_its_time() {
        let s = StartSchedule {
            mode: StartMode::Once,
            once_at: Some(dt("2026-12-28 02:00")),
            ..StartSchedule::default()
        };
        assert_eq!(
            gate_at(&s, dt("2026-12-28 01:59")),
            GateCalc { open: false, opens_at: Some(dt("2026-12-28 02:00")) }
        );
        assert_eq!(gate_at(&s, dt("2026-12-28 02:00")), GateCalc { open: true, opens_at: None });
    }

    #[test]
    fn now_is_always_open() {
        assert_eq!(
            gate_at(&StartSchedule::default(), dt("2026-12-28 13:00")),
            GateCalc { open: true, opens_at: None }
        );
    }

    #[test]
    fn daily_inside_and_outside() {
        let s = daily(60, 420, 0x7F);
        assert_eq!(gate_at(&s, dt("2026-12-28 03:00")), GateCalc { open: true, opens_at: None });
        assert_eq!(
            gate_at(&s, dt("2026-12-28 07:00")),
            GateCalc { open: false, opens_at: Some(dt("2026-12-29 01:00")) }
        );
        assert_eq!(
            gate_at(&s, dt("2026-12-28 00:59")),
            GateCalc { open: false, opens_at: Some(dt("2026-12-28 01:00")) }
        );
    }

    #[test]
    fn overnight_window_belongs_to_its_start_day() {
        // 23:00–07:00, Saturday only (bit5). 2027-01-02 is Saturday, 01-03 Sunday.
        let s = daily(1380, 420, 1 << 5);
        assert_eq!(gate_at(&s, dt("2027-01-03 03:00")), GateCalc { open: true, opens_at: None });
        assert_eq!(
            gate_at(&s, dt("2027-01-03 23:30")),
            GateCalc { open: false, opens_at: Some(dt("2027-01-09 23:00")) }
        );
        // Friday 23:30: Friday is not selected.
        assert_eq!(
            gate_at(&s, dt("2027-01-01 23:30")),
            GateCalc { open: false, opens_at: Some(dt("2027-01-02 23:00")) }
        );
    }

    #[test]
    fn unselected_day_is_skipped() {
        // Monday only; Tuesday 01:30 → next Monday 01:00.
        let s = daily(60, 420, 1);
        assert_eq!(
            gate_at(&s, dt("2026-12-29 01:30")),
            GateCalc { open: false, opens_at: Some(dt("2027-01-04 01:00")) }
        );
    }

    struct TempDir(std::path::PathBuf);
    impl TempDir {
        fn new(label: &str) -> Self {
            static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
            let n = N.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let dir = std::env::temp_dir().join(format!("arcfall_start_schedule_{label}_{}_{n}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn load_defaults_on_missing_or_broken_key() {
        let dir = TempDir::new("missing");
        let store = StoreService::new(dir.0.clone());
        assert_eq!(load(&store), StartSchedule::default());
        store.write(&serde_json::json!({ STORE_KEY: "nonsense" })).unwrap();
        assert_eq!(load(&store), StartSchedule::default());
    }

    #[test]
    fn save_then_load_round_trips() {
        let dir = TempDir::new("round_trip");
        let store = StoreService::new(dir.0.clone());
        store.write(&serde_json::json!({ "other": 7 })).unwrap();
        let s = daily(1380, 420, 1 << 5);
        save(&store, &s).unwrap();
        assert_eq!(load(&store), s);
        assert_eq!(store.read()["other"], 7, "other keys stay");
    }

    #[test]
    fn tick_flips_a_past_once_to_now() {
        let mut s = StartSchedule { mode: StartMode::Once, once_at: Some(dt("2026-12-28 02:00")), ..StartSchedule::default() };
        let t = tick(&mut s, dt("2026-12-28 02:00") + ChronoDuration::seconds(10));
        assert!(t.flipped_to_now);
        assert!(t.gate.open);
        assert_eq!(s.mode, StartMode::Now);
        assert_eq!(s.once_at, None);
    }

    #[test]
    fn tick_keeps_a_future_once() {
        let mut s = StartSchedule { mode: StartMode::Once, once_at: Some(dt("2026-12-29 02:00")), ..StartSchedule::default() };
        let before = s.clone();
        let t = tick(&mut s, dt("2026-12-28 13:00"));
        assert_eq!(t, Tick { gate: GateCalc { open: false, opens_at: Some(dt("2026-12-29 02:00")) }, flipped_to_now: false });
        assert_eq!(s, before);
    }

    #[test]
    fn tick_after_a_long_gap_opens_the_gate() {
        let mut s = daily(60, 420, 0x7F);
        assert!(!tick(&mut s, dt("2026-12-28 23:00")).gate.open);
        // Asleep for hours; the next check lands inside the window.
        assert!(tick(&mut s, dt("2026-12-29 02:00")).gate.open);
    }

    #[test]
    fn set_rejects_invalid_and_keeps_the_old() {
        let dir = TempDir::new("set_invalid");
        let store = StoreService::new(dir.0.clone());
        let current = StartSchedule::default();
        save(&store, &current).unwrap();
        let bad = daily(60, 60, 0x7F);
        assert_eq!(apply_set(&store, &current, bad, dt("2026-12-28 13:00")), Err("same".to_string()));
        assert_eq!(load(&store), current);
    }

    #[test]
    fn set_once_fixes_the_moment_and_saves() {
        let dir = TempDir::new("set_once");
        let store = StoreService::new(dir.0.clone());
        let incoming = StartSchedule { mode: StartMode::Once, once_min: 120, ..StartSchedule::default() };
        let saved = apply_set(&store, &StartSchedule::default(), incoming, dt("2026-12-28 13:00")).unwrap();
        assert_eq!(saved.once_at, Some(dt("2026-12-29 02:00")));
        assert_eq!(load(&store), saved);
        let back = apply_set(&store, &saved, StartSchedule { mode: StartMode::Daily, ..saved.clone() }, dt("2026-12-28 13:00")).unwrap();
        assert_eq!(back.once_at, None, "only Once keeps a moment");
    }

    #[test]
    fn set_keeps_the_tray_hint_mark() {
        let dir = TempDir::new("set_hint");
        let store = StoreService::new(dir.0.clone());
        let current = StartSchedule { tray_hint_shown: true, ..StartSchedule::default() };
        let saved = apply_set(&store, &current, StartSchedule::default(), dt("2026-12-28 13:00")).unwrap();
        assert!(saved.tray_hint_shown);
    }

    #[test]
    fn to_ms_is_the_local_moment() {
        let t = dt("2026-12-28 02:00");
        let expected = chrono::Local.from_local_datetime(&t).earliest().unwrap().timestamp_millis();
        assert_eq!(to_ms(t), Some(expected));
    }

    #[test]
    fn serde_round_trip_camel_case() {
        let v = serde_json::to_value(StartSchedule::default()).unwrap();
        assert_eq!(v["startMin"], 60);
        assert_eq!(v["pauseAtEnd"], true);
        assert_eq!(v["mode"], "now");
        let back: StartSchedule = serde_json::from_value(v).unwrap();
        assert_eq!(back, StartSchedule::default());
        let partial: StartSchedule = serde_json::from_str(r#"{"mode":"daily"}"#).unwrap();
        assert_eq!(partial, StartSchedule { mode: StartMode::Daily, ..StartSchedule::default() });
    }
}
