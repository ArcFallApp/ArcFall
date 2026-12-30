// The installer's window needs Microsoft WebView2 (Windows 10 may lack it). Before the window
// opens: detect it; if it is missing, ask, download Microsoft's bootstrapper, check its
// Authenticode signature (Microsoft Corporation) and run it silently.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::path::{Path, PathBuf};

use windows::core::{HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{HANDLE, HWND};
use windows::Win32::Security::Cryptography::CertGetNameStringW;
use windows::Win32::Security::WinTrust::{
    WTHelperGetProvSignerFromChain, WTHelperProvDataFromStateData, WinVerifyTrust, WINTRUST_ACTION_GENERIC_VERIFY_V2,
    WINTRUST_DATA, WINTRUST_DATA_0, WINTRUST_FILE_INFO, WTD_CHOICE_FILE, WTD_REVOKE_NONE, WTD_STATEACTION_CLOSE,
    WTD_STATEACTION_VERIFY, WTD_UI_NONE,
};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::UI::WindowsAndMessaging::{
    MessageBoxW, IDYES, MB_ICONERROR, MB_ICONINFORMATION, MB_ICONQUESTION, MB_OK, MB_YESNO, MESSAGEBOX_STYLE,
};

const BOOTSTRAPPER_URL: &str = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";
const MAX_BOOTSTRAPPER_BYTES: usize = 20 * 1024 * 1024;
const SIGNER: &str = "Microsoft Corporation";
const CERT_NAME_SIMPLE_DISPLAY_TYPE: u32 = 4;

fn tr() -> bool {
    crate::commands::system_lang() == "tr"
}

fn text(tr_text: &str, en_text: &str) -> String {
    if tr() { tr_text } else { en_text }.to_string()
}

/// An OK message box in the Windows UI language.
pub fn tell(tr_text: &str, en_text: &str) {
    message(&text(tr_text, en_text), MB_OK | MB_ICONINFORMATION);
}

fn message(body: &str, style: MESSAGEBOX_STYLE) -> bool {
    let result = unsafe { MessageBoxW(None, &HSTRING::from(body), &HSTRING::from("ArcFall"), style) };
    result == IDYES
}

/// The installed WebView2 runtime version, if any.
pub fn installed_version() -> Option<String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::GetAvailableCoreWebView2BrowserVersionString;
    let mut out = PWSTR::null();
    let ok = unsafe { GetAvailableCoreWebView2BrowserVersionString(PCWSTR::null(), &mut out) }.is_ok();
    if out.is_null() {
        return None;
    }
    let version = unsafe { out.to_string() }.ok();
    unsafe { CoTaskMemFree(Some(out.as_ptr() as *const _)) };
    version.filter(|v| ok && !v.trim().is_empty())
}

/// Whether a signer name is Microsoft's.
pub fn is_microsoft_signer(subject: &str) -> bool {
    subject == SIGNER
}

/// Verifies the Authenticode signature of `path` and returns the signer's display name.
pub fn verify_signature(path: &Path) -> Result<String, String> {
    let wide = HSTRING::from(path.as_os_str());
    let mut file = WINTRUST_FILE_INFO {
        cbStruct: std::mem::size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: PCWSTR(wide.as_ptr()),
        hFile: HANDLE::default(),
        pgKnownSubject: std::ptr::null_mut(),
    };
    let mut data = WINTRUST_DATA {
        cbStruct: std::mem::size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        fdwRevocationChecks: WTD_REVOKE_NONE,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 { pFile: &mut file },
        dwStateAction: WTD_STATEACTION_VERIFY,
        ..Default::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    let status = unsafe { WinVerifyTrust(HWND(-1isize as _), &mut action, &mut data as *mut _ as *mut _) };
    let signer = if status == 0 {
        unsafe { signer_name(data.hWVTStateData) }
    } else {
        Err(format!("signature check failed (0x{:08x})", status as u32))
    };
    data.dwStateAction = WTD_STATEACTION_CLOSE;
    unsafe { WinVerifyTrust(HWND(-1isize as _), &mut action, &mut data as *mut _ as *mut _) };
    signer
}

unsafe fn signer_name(state: HANDLE) -> Result<String, String> {
    let prov = WTHelperProvDataFromStateData(state);
    if prov.is_null() {
        return Err("no signature data".into());
    }
    let sgnr = WTHelperGetProvSignerFromChain(prov, 0, false, 0);
    if sgnr.is_null() || (*sgnr).csCertChain == 0 || (*sgnr).pasCertChain.is_null() {
        return Err("no signer".into());
    }
    let cert = (*(*sgnr).pasCertChain).pCert;
    if cert.is_null() {
        return Err("no signer certificate".into());
    }
    let mut buf = [0u16; 512];
    let n = CertGetNameStringW(cert, CERT_NAME_SIMPLE_DISPLAY_TYPE, 0, None, Some(&mut buf));
    let len = (n as usize).saturating_sub(1).min(buf.len());
    Ok(String::from_utf16_lossy(&buf[..len]))
}

fn random_temp_dir() -> std::io::Result<PathBuf> {
    let mut h = RandomState::new().build_hasher();
    h.write_u32(std::process::id());
    let dir = std::env::temp_dir().join(format!("arcfall-wv2-{:016x}", h.finish()));
    std::fs::create_dir(&dir)?;
    Ok(dir)
}

fn download(dest: &Path) -> Result<(), String> {
    tauri::async_runtime::block_on(async {
        let response = reqwest::get(BOOTSTRAPPER_URL).await.map_err(|e| e.to_string())?;
        if !response.status().is_success() {
            return Err(format!("HTTP {}", response.status()));
        }
        let too_large = || "the download is too large".to_string();
        if response.content_length().is_some_and(|n| n > MAX_BOOTSTRAPPER_BYTES as u64) {
            return Err(too_large());
        }
        // Read in chunks so a server that sends more than it announced is cut off at the cap.
        let mut response = response;
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
            if bytes.len() + chunk.len() > MAX_BOOTSTRAPPER_BYTES {
                return Err(too_large());
            }
            bytes.extend_from_slice(&chunk);
        }
        std::fs::write(dest, &bytes).map_err(|e| e.to_string())
    })
}

fn install() -> Result<(), String> {
    let dir = random_temp_dir().map_err(|e| e.to_string())?;
    let exe = dir.join("MicrosoftEdgeWebview2Setup.exe");
    let result = (|| {
        download(&exe)?;
        let signer = verify_signature(&exe)?;
        if !is_microsoft_signer(&signer) {
            return Err(format!("unexpected signer: {signer}"));
        }
        log::info!("WebView2 bootstrapper signed by {signer}; running it");
        let status = std::process::Command::new(&exe)
            .args(["/silent", "/install"])
            .status()
            .map_err(|e| e.to_string())?;
        if !status.success() {
            return Err(format!("the WebView2 installer exited with {status}"));
        }
        if installed_version().is_none() {
            return Err("WebView2 is still missing after its installer ran".into());
        }
        Ok(())
    })();
    let _ = std::fs::remove_dir_all(&dir);
    result
}

/// Ok when WebView2 is present or was installed now. On Err the user has already been told.
pub fn ensure_webview2(silent: bool) -> Result<(), String> {
    if let Some(v) = installed_version() {
        log::info!("WebView2 {v}");
        return Ok(());
    }
    log::warn!("WebView2 is missing");
    if !silent {
        let ask = text(
            "ArcFall'ın çalışması için Microsoft WebView2 gerekiyor. İndirilip kurulsun mu?",
            "ArcFall needs Microsoft WebView2. Download and install it now?",
        );
        if !message(&ask, MB_YESNO | MB_ICONQUESTION) {
            log::info!("the user declined the WebView2 install");
            return Err("declined".into());
        }
    }
    install().map_err(|e| {
        log::error!("WebView2 install failed: {e}");
        if !silent {
            let body = text(
                "Microsoft WebView2 kurulamadı. İnternet bağlantını denetleyip yeniden dene.",
                "Microsoft WebView2 could not be installed. Check your internet connection and try again.",
            );
            message(&body, MB_OK | MB_ICONERROR);
        }
        e
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_microsoft_is_accepted_as_signer() {
        assert!(is_microsoft_signer("Microsoft Corporation"));
        assert!(!is_microsoft_signer("Microsoft Corp"));
        assert!(!is_microsoft_signer("Evil Ltd"));
        assert!(!is_microsoft_signer("XYZ Microsoft Corporation Ltd"));
    }

    #[test]
    fn unsigned_file_is_rejected() {
        let dir = random_temp_dir().unwrap();
        let f = dir.join("unsigned.exe");
        std::fs::write(&f, b"MZ not really").unwrap();
        assert!(verify_signature(&f).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn signed_windows_binary_reports_its_signer() {
        // explorer.exe carries an embedded signature by "Microsoft Windows": the name is read,
        // and it is not the WebView2 bootstrapper's signer.
        let windir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".into());
        let name = verify_signature(&Path::new(&windir).join("explorer.exe")).unwrap();
        assert!(name.starts_with("Microsoft"), "{name}");
    }

    #[test]
    #[ignore = "downloads the WebView2 bootstrapper"]
    fn real_bootstrapper_is_signed_by_microsoft() {
        let dir = random_temp_dir().unwrap();
        let exe = dir.join("MicrosoftEdgeWebview2Setup.exe");
        download(&exe).unwrap();
        let name = verify_signature(&exe).unwrap();
        std::fs::remove_dir_all(dir).unwrap();
        assert!(is_microsoft_signer(&name), "{name}");
    }
}
