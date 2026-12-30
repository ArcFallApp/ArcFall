// A local count of the year's finished downloads — `%APPDATA%\.arcfall\year-stats.json`.
// Shown only in Türük's New Year bubble; never sent anywhere. The year comes from the
// renderer (local time lives there), so this file knows nothing about clocks.

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Default, Clone, Copy, PartialEq, Eq, Debug)]
pub struct YearTotal {
    pub files: u64,
    pub bytes: u64,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct YearStats {
    pub version: u32,
    #[serde(default)]
    pub years: BTreeMap<String, YearTotal>,
}

impl Default for YearStats {
    fn default() -> Self {
        Self { version: 1, years: BTreeMap::new() }
    }
}

/// Reads the file; a missing one is empty, a broken one is empty too (with a warning).
pub fn load(path: &Path) -> YearStats {
    let Ok(text) = fs::read_to_string(path) else {
        return YearStats::default();
    };
    match serde_json::from_str::<YearStats>(&text) {
        Ok(s) => s,
        Err(err) => {
            log::warn!("year-stats.json is not valid ({err}); starting the count again");
            YearStats::default()
        }
    }
}

/// Writes through a temp file and a rename, so a crash never leaves half a file.
pub fn save(path: &Path, s: &YearStats) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string(s).map_err(std::io::Error::other)?;
    fs::write(&tmp, text)?;
    fs::rename(&tmp, path).inspect_err(|_| {
        let _ = fs::remove_file(&tmp);
    })
}

/// Which finished downloads count, and for how many bytes: one with a meta and a path that
/// was neither skipped (already in the archive) nor a trial run. A path that is not a file
/// (moved, a folder) still counts as a file, with 0 bytes.
pub fn countable_bytes(meta: Option<&crate::download::state::DownloadStatus>) -> Option<u64> {
    let meta = meta?;
    if meta.skipped.is_some() || meta.dry_run == Some(true) {
        return None;
    }
    let path = meta.path.as_deref()?;
    Some(fs::metadata(path).ok().filter(|m| m.is_file()).map_or(0, |m| m.len()))
}

pub fn valid_year(y: i64) -> bool {
    (2000..=9999).contains(&y)
}

struct Inner {
    path: PathBuf,
    seen: HashSet<String>,
}

pub struct YearStatsState(Mutex<Inner>);

impl YearStatsState {
    pub fn new(path: PathBuf) -> Self {
        Self(Mutex::new(Inner { path, seen: HashSet::new() }))
    }

    /// Counts one finished download. False for a bad year, an id already counted in this
    /// run, or a file that could not be written.
    pub fn record(&self, id: &str, year: i64, bytes: u64) -> bool {
        if !valid_year(year) {
            return false;
        }
        let mut inner = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if inner.seen.contains(id) {
            return false;
        }
        let mut stats = load(&inner.path);
        stats.version = 1;
        let total = stats.years.entry(year.to_string()).or_default();
        total.files = total.files.saturating_add(1);
        total.bytes = total.bytes.saturating_add(bytes);
        if let Err(err) = save(&inner.path, &stats) {
            log::warn!("could not write year-stats.json: {err}");
            return false;
        }
        inner.seen.insert(id.to_string());
        true
    }

    /// A job queued again under its id (a restart of a finished card) is a new download: its
    /// next finish counts again.
    pub fn forget(&self, id: &str) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).seen.remove(id);
    }

    pub fn get(&self, year: i64) -> YearTotal {
        let inner = self.0.lock().unwrap_or_else(|e| e.into_inner());
        load(&inner.path).years.get(&year.to_string()).copied().unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn dir(name: &str) -> crate::test_support::TestDir {
        crate::test_support::TestDir::new(&format!("arcfall-year-stats-{name}"))
    }

    #[test]
    fn year_stats_meta_rule_decides_what_counts() {
        use crate::download::state::DownloadStatus;
        let d = dir("meta");
        let f = d.join("x.mp4");
        fs::write(&f, [0u8; 42]).unwrap();
        let with = |path: Option<String>| DownloadStatus { path, ..Default::default() };
        assert_eq!(countable_bytes(None), None);
        assert_eq!(countable_bytes(Some(&with(None))), None);
        assert_eq!(countable_bytes(Some(&with(Some(f.display().to_string())))), Some(42));
        assert_eq!(countable_bytes(Some(&with(Some(d.join("gone.mp4").display().to_string())))), Some(0));
        assert_eq!(countable_bytes(Some(&with(Some(d.display().to_string())))), Some(0));
        let skipped = DownloadStatus { skipped: Some("archive".into()), ..with(Some(f.display().to_string())) };
        assert_eq!(countable_bytes(Some(&skipped)), None);
        let trial = DownloadStatus { dry_run: Some(true), ..with(Some(f.display().to_string())) };
        assert_eq!(countable_bytes(Some(&trial)), None);
    }

    #[test]
    fn year_stats_missing_file_reads_as_zero() {
        let d = dir("missing");
        let s = YearStatsState::new(d.join("year-stats.json"));
        assert_eq!(s.get(2026), YearTotal::default());
    }

    #[test]
    fn year_stats_records_add_up_and_survive_a_restart() {
        let d = dir("add");
        let p = d.join("year-stats.json");
        let s = YearStatsState::new(p.clone());
        assert!(s.record("a", 2026, 100));
        assert!(s.record("b", 2026, 50));
        assert_eq!(s.get(2026), YearTotal { files: 2, bytes: 150 });
        assert_eq!(YearStatsState::new(p).get(2026), YearTotal { files: 2, bytes: 150 });
    }

    #[test]
    fn year_stats_counts_an_id_once() {
        let d = dir("once");
        let s = YearStatsState::new(d.join("year-stats.json"));
        assert!(s.record("a", 2026, 100));
        assert!(!s.record("a", 2026, 100));
        assert_eq!(s.get(2026), YearTotal { files: 1, bytes: 100 });
    }

    #[test]
    fn year_stats_a_restarted_id_counts_again() {
        let d = dir("again");
        let s = YearStatsState::new(d.join("year-stats.json"));
        assert!(s.record("a", 2026, 100));
        s.forget("a");
        assert!(s.record("a", 2026, 100));
        assert_eq!(s.get(2026), YearTotal { files: 2, bytes: 200 });
    }

    #[test]
    fn year_stats_rejects_years_out_of_range() {
        let d = dir("range");
        let s = YearStatsState::new(d.join("year-stats.json"));
        assert!(!s.record("c", 1999, 1));
        assert!(!s.record("d", 10000, 1));
        assert!(valid_year(2000) && valid_year(9999));
        assert_eq!(s.get(1999), YearTotal::default());
    }

    #[test]
    fn year_stats_broken_file_reads_as_empty_and_is_rewritten() {
        let d = dir("broken");
        let p = d.join("year-stats.json");
        fs::write(&p, "{oops").unwrap();
        let s = YearStatsState::new(p.clone());
        assert_eq!(s.get(2026), YearTotal::default());
        assert!(s.record("a", 2026, 7));
        let v: serde_json::Value = serde_json::from_str(&fs::read_to_string(&p).unwrap()).unwrap();
        assert_eq!(v["version"], 1);
        assert_eq!(v["years"]["2026"]["files"], 1);
        assert_eq!(v["years"]["2026"]["bytes"], 7);
    }

    #[test]
    fn year_stats_keeps_years_apart() {
        let d = dir("years");
        let s = YearStatsState::new(d.join("year-stats.json"));
        assert!(s.record("a", 2026, 1));
        assert!(s.record("b", 2027, 2));
        assert_eq!(s.get(2026), YearTotal { files: 1, bytes: 1 });
        assert_eq!(s.get(2027), YearTotal { files: 1, bytes: 2 });
    }

    #[test]
    fn year_stats_unwritable_path_fails_the_record() {
        let d = dir("unwritable");
        let p = d.join("year-stats.json");
        fs::create_dir_all(&p).unwrap(); // a folder where the file should be
        let s = YearStatsState::new(p);
        assert!(!s.record("a", 2026, 1));
    }
}
