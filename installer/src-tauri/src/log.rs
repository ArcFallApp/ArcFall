// The setup log: %TEMP%\ArcFall-Setup.log while running; after a successful install it moves to
// %APPDATA%\.arcfall\logs\setup.log (if the data folder exists).

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use arcfall_core::ids;

pub const LOG_FILE_NAME: &str = "ArcFall-Setup.log";

static LOG_PATH: Mutex<Option<PathBuf>> = Mutex::new(None);

struct FileLogger;

static LOGGER: FileLogger = FileLogger;

impl log::Log for FileLogger {
    fn enabled(&self, metadata: &log::Metadata) -> bool {
        metadata.level() <= log::Level::Info
    }

    fn log(&self, record: &log::Record) {
        if !self.enabled(record.metadata()) {
            return;
        }
        let secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let line = format!("{} {:<5} {}\n", stamp(secs), record.level(), record.args());
        if cfg!(debug_assertions) {
            eprint!("{line}");
        }
        let guard = LOG_PATH.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(path) = guard.as_ref() {
            if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
                let _ = f.write_all(line.as_bytes());
            }
        }
    }

    fn flush(&self) {}
}

/// Starts logging to `<temp>\ArcFall-Setup.log` and returns that path. A new run starts the file
/// afresh; an uninstall relaunched from %TEMP% (`continue_previous`) keeps its parent's lines.
pub fn init(temp: &Path, continue_previous: bool) -> PathBuf {
    let path = temp.join(LOG_FILE_NAME);
    if !continue_previous {
        start_afresh(&path);
    }
    *LOG_PATH.lock().unwrap_or_else(|e| e.into_inner()) = Some(path.clone());
    if log::set_logger(&LOGGER).is_ok() {
        log::set_max_level(log::LevelFilter::Info);
    }
    path
}

fn start_afresh(path: &Path) {
    if let Err(e) = fs::write(path, b"") {
        if e.kind() != io::ErrorKind::NotFound {
            eprintln!("could not reset {}: {e}", path.display());
        }
    }
}

/// Moves the log next to the app's own logs; later lines follow it there. `Ok(None)`: the data
/// folder does not exist (it was removed), so the log stays in %TEMP%.
pub fn finalize(appdata: &Path) -> io::Result<Option<PathBuf>> {
    let mut guard = LOG_PATH.lock().unwrap_or_else(|e| e.into_inner());
    let Some(current) = guard.clone() else {
        return Ok(None);
    };
    let moved = move_log(&current, appdata)?;
    if let Some(dest) = &moved {
        *guard = Some(dest.clone());
    }
    Ok(moved)
}

fn move_log(from: &Path, appdata: &Path) -> io::Result<Option<PathBuf>> {
    let data = appdata.join(ids::DATA_DIR_NAME);
    if !data.is_dir() || !from.is_file() {
        return Ok(None);
    }
    let logs = data.join("logs");
    fs::create_dir_all(&logs)?;
    let dest = logs.join("setup.log");
    // %TEMP% and %APPDATA% can be on different volumes, where a rename fails.
    fs::copy(from, &dest)?;
    let _ = fs::remove_file(from);
    Ok(Some(dest))
}

/// `YYYY-MM-DD HH:MM:SSZ` (UTC) without a date library.
fn stamp(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    // Howard Hinnant's days-to-civil.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ArcFallTest-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn stamp_formats_utc() {
        assert_eq!(stamp(0), "1970-01-01 00:00:00Z");
        assert_eq!(stamp(951_782_400), "2000-02-29 00:00:00Z");
        assert_eq!(stamp(951_782_400 + 3_661), "2000-02-29 01:01:01Z");
    }

    #[test]
    fn a_new_run_starts_the_log_afresh() {
        let root = temp();
        let path = root.join(LOG_FILE_NAME);
        fs::write(&path, "old run\n").unwrap();
        start_afresh(&path);
        assert_eq!(fs::read_to_string(&path).unwrap(), "");
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn log_moves_into_existing_data_folder() {
        let root = temp();
        let from = root.join(LOG_FILE_NAME);
        fs::write(&from, "line\n").unwrap();
        fs::create_dir_all(root.join(ids::DATA_DIR_NAME)).unwrap();
        let dest = move_log(&from, &root).unwrap().unwrap();
        assert_eq!(
            dest,
            root.join(ids::DATA_DIR_NAME).join("logs").join("setup.log")
        );
        assert_eq!(fs::read_to_string(&dest).unwrap(), "line\n");
        assert!(!from.exists());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn log_stays_when_data_folder_was_removed() {
        let root = temp();
        let from = root.join(LOG_FILE_NAME);
        fs::write(&from, "line\n").unwrap();
        assert_eq!(move_log(&from, &root).unwrap(), None);
        assert!(from.exists());
        fs::remove_dir_all(&root).unwrap();
    }
}
