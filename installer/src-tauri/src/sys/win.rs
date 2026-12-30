// The real `Sys`: HKCU registry, files, shell links and processes on Windows.

use std::fs;
use std::io::{self, Write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use arcfall_core::ids;
use windows::core::{Interface, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE, RPC_E_CHANGED_MODE};
use windows::Win32::Storage::EnhancedStorage::PKEY_AppUserModel_ID;
use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_DELAY_UNTIL_REBOOT};
use windows::Win32::System::Com::StructuredStorage::{PropVariantClear, PROPVARIANT};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IPersistFile,
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READ,
};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Threading::{
    CreateMutexW, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::System::Variant::VT_LPWSTR;
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
use windows::Win32::UI::Shell::{
    FOLDERID_Desktop, FOLDERID_LocalAppData, FOLDERID_Programs, FOLDERID_RoamingAppData,
    IShellLinkW, SHGetKnownFolderPath, SHStrDupW, ShellLink, KF_FLAG_DEFAULT,
};
use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
use winreg::RegKey;

use super::{KnownDirs, RunningApp, Sys};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn win_err(err: windows::core::Error) -> io::Error {
    io::Error::other(err)
}

fn hs(path: &Path) -> HSTRING {
    HSTRING::from(path.as_os_str())
}

/// Initializes COM on this thread for the guard's lifetime. A thread that already runs COM in
/// another mode (RPC_E_CHANGED_MODE) is fine to use as is and is not uninitialized.
struct ComGuard(bool);

impl ComGuard {
    fn new() -> io::Result<ComGuard> {
        let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        if hr == RPC_E_CHANGED_MODE {
            return Ok(ComGuard(false));
        }
        hr.ok().map_err(win_err)?;
        Ok(ComGuard(true))
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() };
        }
    }
}

fn known_folder(id: &windows::core::GUID) -> io::Result<PathBuf> {
    unsafe {
        let p = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).map_err(win_err)?;
        let s = p.to_string();
        CoTaskMemFree(Some(p.0 as *const _));
        Ok(PathBuf::from(s.map_err(io::Error::other)?))
    }
}

fn hkcu() -> RegKey {
    RegKey::predef(HKEY_CURRENT_USER)
}

fn ignore_not_found(res: io::Result<()>) -> io::Result<()> {
    match res {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

struct Handle(HANDLE);

impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

fn exe_name(entry: &PROCESSENTRY32W) -> String {
    let len = entry
        .szExeFile
        .iter()
        .position(|&c| c == 0)
        .unwrap_or(entry.szExeFile.len());
    String::from_utf16_lossy(&entry.szExeFile[..len])
}

fn processes() -> io::Result<Vec<PROCESSENTRY32W>> {
    unsafe {
        let snap = Handle(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).map_err(win_err)?);
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut out = Vec::new();
        if Process32FirstW(snap.0, &mut entry).is_ok() {
            loop {
                out.push(entry);
                if Process32NextW(snap.0, &mut entry).is_err() {
                    break;
                }
            }
        }
        Ok(out)
    }
}

fn image_path(pid: u32) -> Option<PathBuf> {
    unsafe {
        let h = Handle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?);
        let mut buf = vec![0u16; 32768];
        let mut size = buf.len() as u32;
        QueryFullProcessImageNameW(h.0, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut size)
            .ok()?;
        Some(PathBuf::from(String::from_utf16_lossy(
            &buf[..size as usize],
        )))
    }
}

fn same_path(a: &Path, b: &Path) -> bool {
    a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
}

fn size_bytes(path: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return 0;
    };
    if meta.is_file() {
        return meta.len();
    }
    if !meta.is_dir() {
        return 0;
    }
    fs::read_dir(path)
        .map(|entries| {
            entries
                .flatten()
                .map(|e| size_bytes(&e.path()))
                .sum::<u64>()
        })
        .unwrap_or(0)
}

pub struct WinSys {
    known: KnownDirs,
}

impl WinSys {
    pub fn new() -> io::Result<WinSys> {
        Ok(WinSys {
            known: KnownDirs {
                local_appdata: known_folder(&FOLDERID_LocalAppData)?,
                appdata: known_folder(&FOLDERID_RoamingAppData)?,
                start_menu_programs: known_folder(&FOLDERID_Programs)?,
                desktop: known_folder(&FOLDERID_Desktop)?,
                temp: std::env::temp_dir(),
            },
        })
    }
}

impl Sys for WinSys {
    fn reg_read_str(&self, key: &str, name: &str) -> Option<String> {
        hkcu()
            .open_subkey_with_flags(key, KEY_READ)
            .ok()?
            .get_value::<String, _>(name)
            .ok()
    }

    fn reg_write_str(&self, key: &str, name: &str, value: &str) -> io::Result<()> {
        let (k, _) = hkcu().create_subkey_with_flags(key, KEY_WRITE)?;
        k.set_value(name, &value)
    }

    fn reg_write_dword(&self, key: &str, name: &str, value: u32) -> io::Result<()> {
        let (k, _) = hkcu().create_subkey_with_flags(key, KEY_WRITE)?;
        k.set_value(name, &value)
    }

    fn reg_read_dword(&self, key: &str, name: &str) -> Option<u32> {
        hkcu()
            .open_subkey_with_flags(key, KEY_READ)
            .ok()?
            .get_value::<u32, _>(name)
            .ok()
    }

    fn reg_delete_value(&self, key: &str, name: &str) -> io::Result<()> {
        let k = match hkcu().open_subkey_with_flags(key, KEY_WRITE) {
            Ok(k) => k,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e),
        };
        ignore_not_found(k.delete_value(name))
    }

    fn reg_delete_tree(&self, key: &str) -> io::Result<()> {
        ignore_not_found(hkcu().delete_subkey_all(key))
    }

    fn write_file(&self, path: &Path, bytes: &[u8]) -> io::Result<()> {
        let mut f = fs::File::create(path)?;
        f.write_all(bytes)?;
        f.sync_all()
    }

    fn rename(&self, from: &Path, to: &Path) -> io::Result<()> {
        fs::rename(from, to)
    }

    fn remove_file(&self, path: &Path) -> io::Result<()> {
        ignore_not_found(fs::remove_file(path))
    }

    /// Removes a folder tree, or a single file when `path` is one.
    fn remove_dir_all(&self, path: &Path) -> io::Result<()> {
        match fs::symlink_metadata(path) {
            Ok(m) if !m.is_dir() => ignore_not_found(fs::remove_file(path)),
            _ => ignore_not_found(fs::remove_dir_all(path)),
        }
    }

    fn exists(&self, path: &Path) -> bool {
        path.exists()
    }

    fn dir_size_kb(&self, path: &Path) -> u64 {
        size_bytes(path).div_ceil(1024)
    }

    fn create_dir_all(&self, path: &Path) -> io::Result<()> {
        fs::create_dir_all(path)
    }

    fn list_dir(&self, path: &Path) -> io::Result<Vec<PathBuf>> {
        match fs::read_dir(path) {
            Ok(entries) => entries.map(|e| e.map(|e| e.path())).collect(),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(e) => Err(e),
        }
    }

    fn copy_self_to(&self, dest: &Path) -> io::Result<()> {
        fs::copy(std::env::current_exe()?, dest).map(|_| ())
    }

    /// Needs write access to the machine's pending-rename list; for a non-admin user this can
    /// fail, in which case the caller leaves the file behind in %TEMP%.
    fn delete_on_reboot(&self, path: &Path) -> io::Result<()> {
        unsafe { MoveFileExW(&hs(path), PCWSTR::null(), MOVEFILE_DELAY_UNTIL_REBOOT) }
            .map_err(win_err)
    }

    fn create_shortcut(&self, lnk: &Path, target: &Path, app_id: &str) -> io::Result<()> {
        if let Some(parent) = lnk.parent() {
            fs::create_dir_all(parent)?;
        }
        let _com = ComGuard::new()?;
        unsafe {
            let link: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).map_err(win_err)?;
            link.SetPath(&hs(target)).map_err(win_err)?;
            link.SetIconLocation(&hs(target), 0).map_err(win_err)?;
            if let Some(dir) = target.parent() {
                link.SetWorkingDirectory(&hs(dir)).map_err(win_err)?;
            }
            let store: IPropertyStore = link.cast().map_err(win_err)?;
            // VT_LPWSTR owning a CoTaskMem copy of the id, freed by PropVariantClear.
            let mut value = PROPVARIANT::default();
            let inner = &mut *value.Anonymous.Anonymous;
            inner.vt = VT_LPWSTR;
            inner.Anonymous.pwszVal = SHStrDupW(&HSTRING::from(app_id)).map_err(win_err)?;
            let set = store.SetValue(&PKEY_AppUserModel_ID, &value);
            let _ = PropVariantClear(&mut value);
            set.map_err(win_err)?;
            store.Commit().map_err(win_err)?;
            let file: IPersistFile = link.cast().map_err(win_err)?;
            file.Save(&hs(lnk), true).map_err(win_err)?;
        }
        Ok(())
    }

    fn shortcut_target(&self, lnk: &Path) -> Option<PathBuf> {
        if !lnk.is_file() {
            return None;
        }
        let _com = ComGuard::new().ok()?;
        unsafe {
            let link: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
            let file: IPersistFile = link.cast().ok()?;
            file.Load(&hs(lnk), STGM_READ).ok()?;
            let mut buf = vec![0u16; 32768];
            link.GetPath(&mut buf, std::ptr::null_mut(), 0).ok()?;
            let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            if len == 0 {
                return None;
            }
            Some(PathBuf::from(String::from_utf16_lossy(&buf[..len])))
        }
    }

    fn running_app(&self, install_dir: &Path) -> Option<RunningApp> {
        let exe = install_dir.join(ids::APP_EXE);
        let all = processes().ok()?;
        let app = all.iter().find(|p| {
            exe_name(p).eq_ignore_ascii_case(ids::APP_EXE)
                && image_path(p.th32ProcessID).is_some_and(|img| same_path(&img, &exe))
        })?;
        let pid = app.th32ProcessID;
        let active_downloads = all
            .iter()
            .filter(|p| {
                p.th32ParentProcessID == pid && exe_name(p).eq_ignore_ascii_case("yt-dlp.exe")
            })
            .count();
        Some(RunningApp {
            pid,
            active_downloads,
        })
    }

    fn signal_quit(&self) -> bool {
        arcfall_core::quit::signal_quit(arcfall_core::quit::QUIT_EVENT_NAME).unwrap_or(false)
    }

    fn kill_tree(&self, pid: u32) -> bool {
        Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .is_ok_and(|o| o.status.success())
    }

    fn spawn(&self, exe: &Path, args: &[String]) -> io::Result<()> {
        spawn_command(exe, args).spawn().map(|_| ())
    }

    fn sleep(&self, d: Duration) {
        std::thread::sleep(d);
    }

    fn known(&self) -> &KnownDirs {
        &self.known
    }
}

/// The mutex that keeps two setups (install, update or uninstall) from running at once.
pub const SETUP_MUTEX: &str = r"Local\ArcFall-Setup";

/// Takes the named mutex for the rest of the process's life. Retries for up to `wait`: an
/// uninstall relaunched from %TEMP% starts while its parent is still exiting. True also when
/// the mutex cannot be created at all, so a broken API never blocks the setup.
pub fn acquire_single_instance(name: &str, wait: Duration) -> bool {
    let deadline = Instant::now() + wait;
    let name = HSTRING::from(name);
    loop {
        match unsafe { CreateMutexW(None, false, &name) } {
            Ok(handle) => {
                if unsafe { GetLastError() } != ERROR_ALREADY_EXISTS {
                    // Kept open on purpose; Windows releases it when the process exits.
                    return true;
                }
                unsafe {
                    let _ = CloseHandle(handle);
                }
            }
            Err(e) => {
                log::warn!("could not create the setup mutex: {e}");
                return true;
            }
        }
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

/// Deletes `dir` a few seconds after this process has exited, from a hidden `cmd` (for folders
/// we cannot delete while running: our own exe, or WebView2 data still held by its processes).
pub fn delete_after_exit(dir: &Path) -> io::Result<()> {
    delete_after_exit_command(dir).spawn().map(|_| ())
}

/// `cmd` and `ping` by their full System32 paths: with a broken PATH a missing `ping` would let
/// `rmdir` run at once, while the folder is still in use.
fn delete_after_exit_command(dir: &Path) -> Command {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    let root = std::env::var_os("SystemRoot").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    let system32 = root.join("System32");
    let script = format!(
        "\"{}\" -n 6 127.0.0.1 >nul & rmdir /s /q \"{}\"",
        system32.join("PING.EXE").display(),
        dir.display()
    );
    let mut cmd = Command::new(system32.join("cmd.exe"));
    // /s: cmd strips exactly the outer pair of quotes and keeps the inner ones.
    cmd.args(["/s", "/c"]).raw_arg(format!("\"{script}\"")).creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS);
    // Not our working directory: a relocated uninstaller runs from inside `dir`, and Windows
    // will not remove a folder that is some process's working directory.
    cmd.current_dir(&system32);
    cmd
}

/// A program started by the setup: from its own folder, not the setup's (often Downloads, where a
/// stray yt-dlp.conf would be read), and without the setup's own WebView2 folder (the installer
/// points its WebView2 at a throwaway folder; the app must use its own).
fn spawn_command(exe: &Path, args: &[String]) -> Command {
    let mut command = Command::new(exe);
    command.args(args).env_remove("WEBVIEW2_USER_DATA_FOLDER");
    if let Some(dir) = exe.parent().filter(|d| !d.as_os_str().is_empty()) {
        command.current_dir(dir);
    }
    command
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_started_program_runs_from_its_own_folder() {
        // Not from the setup's folder (Downloads): yt-dlp would read a yt-dlp.conf lying there.
        let cmd = spawn_command(Path::new(r"C:\Apps\ArcFall\ArcFall.exe"), &["--x".to_string()]);
        assert_eq!(cmd.get_current_dir(), Some(Path::new(r"C:\Apps\ArcFall")));
        assert_eq!(cmd.get_args().collect::<Vec<_>>(), ["--x"]);
    }

    #[test]
    fn delete_after_exit_does_not_depend_on_path() {
        let system32 = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32");
        let cmd = delete_after_exit_command(Path::new(r"C:\T\x y"));
        assert_eq!(Path::new(cmd.get_program()), system32.join("cmd.exe"));
        let script: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        let script = script.join(" ");
        assert!(script.contains(&format!("\"{}\" -n 6 127.0.0.1", system32.join("PING.EXE").display())), "{script}");
        assert!(script.ends_with(r#"rmdir /s /q "C:\T\x y"""#), "{script}");
    }

    #[test]
    fn delete_after_exit_does_not_run_inside_the_folder() {
        // A relocated uninstaller runs from the folder it deletes; a cmd that inherited that
        // working directory would empty the folder but could not remove it.
        let system32 = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32");
        let cmd = delete_after_exit_command(Path::new(r"C:\T\x y"));
        assert_eq!(cmd.get_current_dir(), Some(system32.as_path()));
    }

    #[test]
    #[ignore = "waits ~6 s for the hidden cmd"]
    fn delete_after_exit_really_deletes() {
        let dir = std::env::temp_dir().join(format!("arcfall-dae-test {}", std::process::id()));
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::write(dir.join("sub").join("f.txt"), b"x").unwrap();
        delete_after_exit(&dir).unwrap();
        std::thread::sleep(Duration::from_secs(4));
        assert!(dir.exists(), "deleted before the delay");
        std::thread::sleep(Duration::from_secs(5));
        assert!(!dir.exists(), "not deleted");
    }

    #[test]
    fn a_second_setup_cannot_take_the_mutex() {
        let name = format!(r"Local\ArcFall-Setup-test-{}", std::process::id());
        assert!(acquire_single_instance(&name, Duration::ZERO));
        assert!(!acquire_single_instance(&name, Duration::from_millis(300)));
    }
    use windows::Win32::System::Com::StructuredStorage::PropVariantToStringAlloc;

    fn read_app_id(lnk: &Path) -> String {
        let _com = ComGuard::new().unwrap();
        unsafe {
            let link: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
            let file: IPersistFile = link.cast().unwrap();
            file.Load(&hs(lnk), STGM_READ).unwrap();
            let store: IPropertyStore = link.cast().unwrap();
            let mut value = store.GetValue(&PKEY_AppUserModel_ID).unwrap();
            let p = PropVariantToStringAlloc(&value).unwrap();
            let s = p.to_string().unwrap();
            CoTaskMemFree(Some(p.0 as *const _));
            PropVariantClear(&mut value).unwrap();
            s
        }
    }

    #[test]
    fn registry_roundtrip_in_temp_subtree() {
        let sys = WinSys::new().unwrap();
        let root = format!(r"Software\ArcFallTest-{}", uuid::Uuid::new_v4());
        let key = format!(r"{root}\Uninstall\ArcFall");
        sys.reg_write_str(&key, "InstallLocation", "\"C:\\U\\ArcFall\"")
            .unwrap();
        sys.reg_write_dword(&key, "NoModify", 1).unwrap();
        assert_eq!(
            sys.reg_read_str(&key, "InstallLocation").as_deref(),
            Some("\"C:\\U\\ArcFall\"")
        );
        assert_eq!(sys.reg_read_dword(&key, "NoModify"), Some(1));
        sys.reg_delete_value(&key, "NoModify").unwrap();
        assert_eq!(sys.reg_read_dword(&key, "NoModify"), None);
        sys.reg_delete_value(&key, "NoModify").unwrap();
        sys.reg_delete_tree(&root).unwrap();
        assert_eq!(sys.reg_read_str(&key, "InstallLocation"), None);
        sys.reg_delete_tree(&root).unwrap();
    }

    #[test]
    fn shortcut_is_created_with_app_id() {
        let sys = WinSys::new().unwrap();
        let dir = std::env::temp_dir().join(format!("ArcFallTest-{}", uuid::Uuid::new_v4()));
        let lnk = dir.join("Programs").join("ArcFall.lnk");
        let target = std::env::current_exe().unwrap();
        sys.create_shortcut(&lnk, &target, ids::APP_ID).unwrap();
        let read_back = sys.shortcut_target(&lnk);
        let app_id = read_app_id(&lnk);
        fs::remove_dir_all(&dir).unwrap();
        assert!(same_path(&read_back.unwrap(), &target));
        assert_eq!(app_id, ids::APP_ID);
    }

    #[test]
    fn files_and_sizes_in_temp_dir() {
        let sys = WinSys::new().unwrap();
        let dir = std::env::temp_dir().join(format!("ArcFallTest-{}", uuid::Uuid::new_v4()));
        sys.create_dir_all(&dir.join("sub")).unwrap();
        sys.write_file(&dir.join("sub").join("a.bin"), &[0u8; 2048])
            .unwrap();
        sys.write_file(&dir.join("b.bin"), &[0u8; 1]).unwrap();
        assert_eq!(sys.dir_size_kb(&dir), 3);
        sys.rename(&dir.join("b.bin"), &dir.join("c.bin")).unwrap();
        assert!(sys.exists(&dir.join("c.bin")) && !sys.exists(&dir.join("b.bin")));
        assert!(sys.shortcut_target(&dir.join("c.bin")).is_none());
        let mut listed = sys.list_dir(&dir).unwrap();
        listed.sort();
        assert_eq!(listed, vec![dir.join("c.bin"), dir.join("sub")]);
        sys.remove_dir_all(&dir.join("c.bin")).unwrap();
        assert!(!sys.exists(&dir.join("c.bin")));
        sys.remove_dir_all(&dir).unwrap();
        assert!(sys.list_dir(&dir).unwrap().is_empty());
        assert!(!sys.exists(&dir));
        sys.remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn known_folders_resolve() {
        let sys = WinSys::new().unwrap();
        assert!(sys.known().local_appdata.is_absolute());
        assert!(sys.known().start_menu_programs.ends_with("Programs"));
    }

    #[test]
    fn app_from_another_folder_is_not_running() {
        let sys = WinSys::new().unwrap();
        let dir = std::env::temp_dir().join(format!("ArcFallTest-{}", uuid::Uuid::new_v4()));
        assert_eq!(sys.running_app(&dir), None);
    }
}
