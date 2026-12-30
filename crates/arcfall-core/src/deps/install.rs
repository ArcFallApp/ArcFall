//! Download, verify and install a tool into the app's bin folder.
//!
//! The order is the security property: the checksum list (and, for yt-dlp, its signature) is
//! verified before anything is downloaded, the download is hashed before anything is extracted,
//! and existing executables in `bin_dir` are only touched by the final rename.

use super::net::{FetchError, Fetcher, Release, ReleaseAsset};
use super::sources::{release_spec, Archive, ReleaseSpec};
use super::verify::{find_checksum, sha256_file, verify_ytdlp_signature};
use super::Tool;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum InstallPhase {
    Download,
    Verify,
    Extract,
    Done,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallProgress {
    pub tool: Tool,
    pub phase: InstallPhase,
    pub received: u64,
    pub total: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InstallError {
    Unsupported,
    NoChecksum,
    ChecksumMismatch,
    BadSignature,
    Network(String),
    Cancelled,
    Busy,
    Io(String),
}

impl InstallError {
    pub fn code(&self) -> &'static str {
        match self {
            InstallError::Unsupported => "unsupported",
            InstallError::NoChecksum => "noChecksum",
            InstallError::ChecksumMismatch => "checksumMismatch",
            InstallError::BadSignature => "badSignature",
            InstallError::Network(_) => "network",
            InstallError::Cancelled => "cancelled",
            InstallError::Busy => "busy",
            InstallError::Io(_) => "io",
        }
    }
}

impl From<FetchError> for InstallError {
    fn from(e: FetchError) -> Self {
        match e {
            FetchError::Network(m) | FetchError::Refused(m) => InstallError::Network(m),
            FetchError::Cancelled => InstallError::Cancelled,
            FetchError::Io(m) => InstallError::Io(m),
        }
    }
}

fn io_err(e: impl std::fmt::Display) -> InstallError {
    InstallError::Io(e.to_string())
}

/// Size of the tool's release asset, as GitHub reports it.
pub fn asset_size(release: &Release, tool: Tool) -> Option<u64> {
    let spec = release_spec(tool)?;
    release.assets.iter().find(|a| a.name == spec.asset).map(|a| a.size)
}

fn find_asset<'a>(release: &'a Release, name: &str) -> Option<&'a ReleaseAsset> {
    release.assets.iter().find(|a| a.name == name)
}

fn check_cancel(cancel: &AtomicBool) -> Result<(), InstallError> {
    if cancel.load(Ordering::Relaxed) {
        Err(InstallError::Cancelled)
    } else {
        Ok(())
    }
}

/// Files and the folder this install call created under `bin_dir/.download/`; removed on drop.
/// Files already renamed into `bin_dir` are gone from `.download`, so their removal is a no-op.
struct Scratch {
    dir: PathBuf,
    created_dir: bool,
    files: Vec<PathBuf>,
}

impl Scratch {
    fn new(bin_dir: &Path) -> Result<Self, InstallError> {
        let dir = bin_dir.join(".download");
        let created_dir = !dir.exists();
        std::fs::create_dir_all(&dir).map_err(io_err)?;
        Ok(Self { dir, created_dir, files: Vec::new() })
    }

    /// Path for a file named `name` in the scratch folder, recorded for cleanup.
    fn file(&mut self, name: &str) -> PathBuf {
        let path = self.dir.join(name);
        self.files.push(path.clone());
        path
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        for f in &self.files {
            let _ = std::fs::remove_file(f);
        }
        if self.created_dir {
            // Only succeeds when empty, so nothing another install put there is lost.
            let _ = std::fs::remove_dir(&self.dir);
        }
    }
}

/// Extracts each of `members` (matched by the last component of the entry name, wherever it sits
/// in the archive) from `zip_path` into the scratch folder. Output paths are built from `members`,
/// never from the archive's entry names, so an entry cannot write outside the scratch folder.
fn extract_members(zip_path: &Path, members: &[(String, PathBuf)]) -> Result<(), InstallError> {
    let file = std::fs::File::open(zip_path).map_err(io_err)?;
    let mut archive = zip::ZipArchive::new(file).map_err(io_err)?;
    let mut found = vec![false; members.len()];
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(io_err)?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().map_err(io_err)?;
        let file_name = name.rsplit(['/', '\\']).next().unwrap_or_default().to_string();
        let Some(idx) = members.iter().position(|(m, _)| *m == file_name) else {
            continue;
        };
        if found[idx] {
            continue;
        }
        let mut out = std::fs::File::create(&members[idx].1).map_err(io_err)?;
        std::io::copy(&mut entry, &mut out).map_err(io_err)?;
        out.sync_all().map_err(io_err)?;
        found[idx] = true;
    }
    match members.iter().zip(&found).find(|(_, f)| !**f) {
        Some(((m, _), _)) => Err(InstallError::Io(format!("member not found: {m}"))),
        None => Ok(()),
    }
}

async fn run_blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, InstallError> + Send + 'static,
) -> Result<T, InstallError> {
    tokio::task::spawn_blocking(f).await.map_err(io_err)?
}

pub async fn install_tool<F: Fetcher>(
    fetcher: &F,
    tool: Tool,
    bin_dir: &Path,
    progress: &(dyn Fn(InstallProgress) + Sync),
    cancel: &AtomicBool,
) -> Result<(), InstallError> {
    let spec = release_spec(tool).ok_or(InstallError::Unsupported)?;
    install_with_spec(fetcher, tool, &spec, bin_dir, progress, cancel).await
}

pub async fn install_with_spec<F: Fetcher>(
    fetcher: &F,
    tool: Tool,
    spec: &ReleaseSpec,
    bin_dir: &Path,
    progress: &(dyn Fn(InstallProgress) + Sync),
    cancel: &AtomicBool,
) -> Result<(), InstallError> {
    let report = |phase, received, total| progress(InstallProgress { tool, phase, received, total });

    // 1. Release lookup: the asset and its checksum list, by exact name.
    let release = fetcher.latest_release(spec.repo).await?;
    let asset = find_asset(&release, spec.asset)
        .ok_or_else(|| InstallError::Network(format!("release has no asset {}", spec.asset)))?;
    let checksum_asset = find_asset(&release, spec.checksum_asset).ok_or(InstallError::NoChecksum)?;

    // 2. Expected hash, from a checksum list whose signature (yt-dlp) has been verified.
    let sums = fetcher.get_small(&checksum_asset.url).await?;
    if let Some(sig_name) = spec.signature_asset {
        let sig_asset = find_asset(&release, sig_name).ok_or(InstallError::BadSignature)?;
        let sig = fetcher.get_small(&sig_asset.url).await?;
        verify_ytdlp_signature(&sums, &sig).map_err(|_| InstallError::BadSignature)?;
    }
    let expected = find_checksum(&String::from_utf8_lossy(&sums), spec.checksum_format, spec.asset)
        .ok_or(InstallError::NoChecksum)?;
    check_cancel(cancel)?;

    // 3. Download into the scratch folder and compare hashes. `scratch` removes what it recorded
    //    when dropped, on every return path below.
    let mut scratch = Scratch::new(bin_dir)?;
    let part = scratch.file(&format!("{}.part", spec.asset));
    report(InstallPhase::Download, 0, Some(asset.size));
    let on_bytes = |received, total: Option<u64>| report(InstallPhase::Download, received, total.or(Some(asset.size)));
    fetcher.download(&asset.url, &part, &on_bytes, cancel).await?;
    let size = std::fs::metadata(&part).map_err(io_err)?.len();
    check_cancel(cancel)?;

    report(InstallPhase::Verify, size, Some(size));
    let hash_path = part.clone();
    let actual = run_blocking(move || sha256_file(&hash_path).map_err(io_err)).await?;
    if actual != expected {
        return Err(InstallError::ChecksumMismatch);
    }
    check_cancel(cancel)?;

    // 4. Executables ready to move: the download itself, or members extracted from it.
    let ready: Vec<(PathBuf, &str)> = match spec.archive {
        Archive::Raw => vec![(part, tool.exe_name())],
        Archive::Zip { members } => {
            report(InstallPhase::Extract, size, Some(size));
            let targets: Vec<(String, PathBuf)> =
                members.iter().map(|m| (m.to_string(), scratch.file(m))).collect();
            let zip_path = part.clone();
            let outputs = targets.iter().map(|(_, p)| p.clone()).collect::<Vec<_>>();
            run_blocking(move || extract_members(&zip_path, &targets)).await?;
            outputs.into_iter().zip(members.iter().copied()).collect()
        }
    };
    check_cancel(cancel)?;

    // 5. The only step that touches bin_dir: same-volume renames replace each exe atomically.
    for (from, exe) in ready {
        std::fs::rename(&from, bin_dir.join(exe)).map_err(io_err)?;
    }
    report(InstallPhase::Done, size, Some(size));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::verify::ChecksumFormat;
    use super::*;
    use sha2::{Digest, Sha256};
    use std::collections::HashMap;
    use std::io::Write;
    use std::path::PathBuf;
    use std::sync::atomic::Ordering;
    use std::sync::Mutex;

    const SUMS: &[u8] = include_bytes!("../../tests/fixtures/deps/SHA2-256SUMS");
    const SIG: &[u8] = include_bytes!("../../tests/fixtures/deps/SHA2-256SUMS.sig");

    struct FakeFetcher {
        release: Release,
        files: HashMap<String, Vec<u8>>,
        downloads: Mutex<Vec<String>>,
    }

    impl FakeFetcher {
        /// Each file becomes a release asset whose URL is its name.
        fn new(files: &[(&str, Vec<u8>)]) -> Self {
            let assets = files
                .iter()
                .map(|(name, bytes)| ReleaseAsset { name: name.to_string(), size: bytes.len() as u64, url: name.to_string() })
                .collect();
            Self {
                release: Release { tag: "v1".into(), assets },
                files: files.iter().map(|(n, b)| (n.to_string(), b.clone())).collect(),
                downloads: Mutex::new(Vec::new()),
            }
        }

        fn download_count(&self) -> usize {
            self.downloads.lock().unwrap().len()
        }
    }

    impl Fetcher for FakeFetcher {
        async fn latest_release(&self, _repo: &str) -> Result<Release, FetchError> {
            Ok(self.release.clone())
        }

        async fn get_small(&self, url: &str) -> Result<Vec<u8>, FetchError> {
            self.files.get(url).cloned().ok_or_else(|| FetchError::Network(format!("404 {url}")))
        }

        async fn download(
            &self,
            url: &str,
            dest: &Path,
            progress: &(dyn Fn(u64, Option<u64>) + Sync),
            cancel: &AtomicBool,
        ) -> Result<(), FetchError> {
            self.downloads.lock().unwrap().push(url.to_string());
            if cancel.load(Ordering::Relaxed) {
                return Err(FetchError::Cancelled);
            }
            let bytes = self.files.get(url).ok_or_else(|| FetchError::Network(format!("404 {url}")))?;
            std::fs::write(dest, bytes).map_err(|e| FetchError::Io(e.to_string()))?;
            progress(bytes.len() as u64, Some(bytes.len() as u64));
            Ok(())
        }
    }

    /// Removes a test folder, retrying a moment: an antivirus scan can hold a freshly written
    /// .exe open briefly, which used to leave arcfall-install-* folders in %TEMP%.
    fn cleanup(root: &std::path::Path) {
        for _ in 0..20 {
            match std::fs::remove_dir_all(root) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                    std::thread::sleep(std::time::Duration::from_millis(100))
                }
                _ => return,
            }
        }
    }

    fn temp_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("arcfall-install-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("bin")).unwrap();
        root
    }

    fn sha256_hex(bytes: &[u8]) -> String {
        Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
    }

    fn zip_with(members: &[(&str, &[u8])]) -> Vec<u8> {
        let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        for (name, bytes) in members {
            w.start_file(*name, opts).unwrap();
            w.write_all(bytes).unwrap();
        }
        w.finish().unwrap().into_inner()
    }

    fn download_dir_is_empty(bin: &Path) -> bool {
        let dir = bin.join(".download");
        !dir.exists() || std::fs::read_dir(dir).unwrap().next().is_none()
    }

    fn no_progress() -> impl Fn(InstallProgress) + Sync {
        |_| {}
    }

    const RAW_SPEC: ReleaseSpec = ReleaseSpec {
        repo: "test/tool",
        asset: "tool.exe",
        checksum_asset: "SUMS",
        checksum_format: ChecksumFormat::Sums,
        signature_asset: None,
        archive: Archive::Raw,
    };

    const DENO_SPEC: ReleaseSpec = ReleaseSpec {
        repo: "denoland/deno",
        asset: "deno-x86_64-pc-windows-msvc.zip",
        checksum_asset: "deno-x86_64-pc-windows-msvc.zip.sha256sum",
        checksum_format: ChecksumFormat::PowerShellHash,
        signature_asset: None,
        archive: Archive::Zip { members: &["deno.exe"] },
    };

    const FFMPEG_SPEC: ReleaseSpec = ReleaseSpec {
        repo: "yt-dlp/FFmpeg-Builds",
        asset: "ffmpeg-master-latest-win64-gpl.zip",
        checksum_asset: "checksums.sha256",
        checksum_format: ChecksumFormat::Sums,
        signature_asset: None,
        archive: Archive::Zip { members: &["ffmpeg.exe", "ffprobe.exe"] },
    };

    const YTDLP_SPEC: ReleaseSpec = ReleaseSpec {
        repo: "yt-dlp/yt-dlp",
        asset: "yt-dlp.exe",
        checksum_asset: "SHA2-256SUMS",
        checksum_format: ChecksumFormat::Sums,
        signature_asset: Some("SHA2-256SUMS.sig"),
        archive: Archive::Raw,
    };

    fn deno_hash_file(zip: &[u8]) -> Vec<u8> {
        format!(
            "\r\nAlgorithm : SHA256\r\nHash      : {}\r\nPath      : D:\\a\\deno\\deno.zip\r\n",
            sha256_hex(zip).to_ascii_uppercase()
        )
        .into_bytes()
    }

    #[tokio::test]
    async fn installs_a_raw_exe_after_checksum() {
        let root = temp_root("raw");
        let bin = root.join("bin");
        let exe = b"fake yt-dlp".to_vec();
        let sums = format!("{}  tool.exe\n", sha256_hex(&exe)).into_bytes();
        let f = FakeFetcher::new(&[("tool.exe", exe.clone()), ("SUMS", sums)]);
        let seen = Mutex::new(Vec::new());
        let progress = |p: InstallProgress| seen.lock().unwrap().push(p.phase);
        let r = install_with_spec(&f, Tool::Ytdlp, &RAW_SPEC, &bin, &progress, &AtomicBool::new(false)).await;
        assert_eq!(r, Ok(()));
        assert_eq!(std::fs::read(bin.join("yt-dlp.exe")).unwrap(), exe);
        let seen = seen.into_inner().unwrap();
        for phase in [InstallPhase::Download, InstallPhase::Verify, InstallPhase::Done] {
            assert!(seen.contains(&phase), "{phase:?} missing from {seen:?}");
        }
        assert_eq!(seen.last(), Some(&InstallPhase::Done));
        assert!(download_dir_is_empty(&bin));
        cleanup(&root);
    }

    #[tokio::test]
    async fn installs_deno_from_zip() {
        let root = temp_root("deno");
        let bin = root.join("bin");
        let zip = zip_with(&[("deno.exe", b"fake deno")]);
        let f = FakeFetcher::new(&[
            (DENO_SPEC.asset, zip.clone()),
            (DENO_SPEC.checksum_asset, deno_hash_file(&zip)),
        ]);
        let r = install_with_spec(&f, Tool::Deno, &DENO_SPEC, &bin, &no_progress(), &AtomicBool::new(false)).await;
        assert_eq!(r, Ok(()));
        assert_eq!(std::fs::read(bin.join("deno.exe")).unwrap(), b"fake deno");
        assert!(download_dir_is_empty(&bin));
        cleanup(&root);
    }

    #[tokio::test]
    async fn installs_ffmpeg_and_ffprobe_from_nested_zip() {
        let root = temp_root("ffmpeg");
        let bin = root.join("bin");
        let zip = zip_with(&[
            ("ffmpeg-master-latest-win64-gpl/LICENSE.txt", b"gpl"),
            ("ffmpeg-master-latest-win64-gpl/bin/ffmpeg.exe", b"fake ffmpeg"),
            ("ffmpeg-master-latest-win64-gpl/bin/ffplay.exe", b"fake ffplay"),
            ("ffmpeg-master-latest-win64-gpl/bin/ffprobe.exe", b"fake ffprobe"),
        ]);
        let sums = format!("{}  {}\n", sha256_hex(&zip), FFMPEG_SPEC.asset).into_bytes();
        let f = FakeFetcher::new(&[(FFMPEG_SPEC.asset, zip), (FFMPEG_SPEC.checksum_asset, sums)]);
        let r = install_with_spec(&f, Tool::Ffmpeg, &FFMPEG_SPEC, &bin, &no_progress(), &AtomicBool::new(false)).await;
        assert_eq!(r, Ok(()));
        assert_eq!(std::fs::read(bin.join("ffmpeg.exe")).unwrap(), b"fake ffmpeg");
        assert_eq!(std::fs::read(bin.join("ffprobe.exe")).unwrap(), b"fake ffprobe");
        assert!(!bin.join("ffplay.exe").exists());
        assert!(download_dir_is_empty(&bin));
        cleanup(&root);
    }

    #[tokio::test]
    async fn checksum_mismatch_keeps_the_old_exe() {
        let root = temp_root("mismatch");
        let bin = root.join("bin");
        std::fs::write(bin.join("deno.exe"), b"old").unwrap();
        let zip = zip_with(&[("deno.exe", b"new deno")]);
        let other = zip_with(&[("deno.exe", b"something else")]);
        let f = FakeFetcher::new(&[(DENO_SPEC.asset, zip), (DENO_SPEC.checksum_asset, deno_hash_file(&other))]);
        let r = install_with_spec(&f, Tool::Deno, &DENO_SPEC, &bin, &no_progress(), &AtomicBool::new(false)).await;
        assert_eq!(r, Err(InstallError::ChecksumMismatch));
        assert_eq!(std::fs::read(bin.join("deno.exe")).unwrap(), b"old");
        assert!(!bin.join(".download").join(format!("{}.part", DENO_SPEC.asset)).exists());
        assert!(download_dir_is_empty(&bin));
        cleanup(&root);
    }

    #[tokio::test]
    async fn missing_checksum_asset_means_no_install() {
        let root = temp_root("nochecksum");
        let bin = root.join("bin");
        let f = FakeFetcher::new(&[("tool.exe", b"fake".to_vec())]);
        let r = install_with_spec(&f, Tool::Ytdlp, &RAW_SPEC, &bin, &no_progress(), &AtomicBool::new(false)).await;
        assert_eq!(r, Err(InstallError::NoChecksum));
        assert_eq!(f.download_count(), 0);
        assert!(!bin.join("yt-dlp.exe").exists());
        cleanup(&root);
    }

    #[tokio::test]
    async fn bad_ytdlp_signature_stops_before_download() {
        let root = temp_root("badsig");
        let bin = root.join("bin");
        let f = FakeFetcher::new(&[
            ("yt-dlp.exe", b"fake".to_vec()),
            ("SHA2-256SUMS", SUMS.to_vec()),
            ("SHA2-256SUMS.sig", b"not a signature".to_vec()),
        ]);
        let r = install_with_spec(&f, Tool::Ytdlp, &YTDLP_SPEC, &bin, &no_progress(), &AtomicBool::new(false)).await;
        assert_eq!(r, Err(InstallError::BadSignature));
        assert_eq!(f.download_count(), 0);
        assert!(!bin.join("yt-dlp.exe").exists());
        cleanup(&root);
    }

    #[tokio::test]
    async fn ytdlp_hash_mismatch_after_valid_signature() {
        let root = temp_root("sighash");
        let bin = root.join("bin");
        std::fs::write(bin.join("yt-dlp.exe"), b"old").unwrap();
        let f = FakeFetcher::new(&[
            ("yt-dlp.exe", b"not the signed yt-dlp".to_vec()),
            ("SHA2-256SUMS", SUMS.to_vec()),
            ("SHA2-256SUMS.sig", SIG.to_vec()),
        ]);
        let r = install_with_spec(&f, Tool::Ytdlp, &YTDLP_SPEC, &bin, &no_progress(), &AtomicBool::new(false)).await;
        assert_eq!(r, Err(InstallError::ChecksumMismatch));
        assert_eq!(f.download_count(), 1);
        assert_eq!(std::fs::read(bin.join("yt-dlp.exe")).unwrap(), b"old");
        assert!(download_dir_is_empty(&bin));
        cleanup(&root);
    }

    #[tokio::test]
    async fn cancel_keeps_the_old_exe_and_removes_partials() {
        let root = temp_root("cancel");
        let bin = root.join("bin");
        std::fs::write(bin.join("deno.exe"), b"old").unwrap();
        let zip = zip_with(&[("deno.exe", b"new deno")]);
        let f = FakeFetcher::new(&[(DENO_SPEC.asset, zip.clone()), (DENO_SPEC.checksum_asset, deno_hash_file(&zip))]);
        let cancel = AtomicBool::new(true);
        let r = install_with_spec(&f, Tool::Deno, &DENO_SPEC, &bin, &no_progress(), &cancel).await;
        assert_eq!(r, Err(InstallError::Cancelled));
        assert_eq!(std::fs::read(bin.join("deno.exe")).unwrap(), b"old");
        assert!(download_dir_is_empty(&bin));

        // Cancelled once the `.part` is fully written: it must still be removed.
        let cancel = AtomicBool::new(false);
        let part_seen = AtomicBool::new(false);
        let part = bin.join(".download").join(format!("{}.part", DENO_SPEC.asset));
        let progress = |p: InstallProgress| {
            if p.phase == InstallPhase::Download && p.received > 0 {
                part_seen.store(part.exists(), Ordering::Relaxed);
                cancel.store(true, Ordering::Relaxed);
            }
        };
        let r = install_with_spec(&f, Tool::Deno, &DENO_SPEC, &bin, &progress, &cancel).await;
        assert_eq!(r, Err(InstallError::Cancelled));
        assert!(part_seen.load(Ordering::Relaxed));
        assert_eq!(std::fs::read(bin.join("deno.exe")).unwrap(), b"old");
        assert!(download_dir_is_empty(&bin));
        cleanup(&root);
    }

    #[tokio::test]
    async fn zip_member_paths_cannot_escape() {
        let root = temp_root("escape");
        let bin = root.join("bin");
        let zip = zip_with(&[("../evil/deno.exe", b"fake deno")]);
        assert!(zip.windows(16).any(|w| w == b"../evil/deno.exe"), "writer must keep the raw name");
        let f = FakeFetcher::new(&[(DENO_SPEC.asset, zip.clone()), (DENO_SPEC.checksum_asset, deno_hash_file(&zip))]);
        let r = install_with_spec(&f, Tool::Deno, &DENO_SPEC, &bin, &no_progress(), &AtomicBool::new(false)).await;
        assert_eq!(r, Ok(()));
        assert_eq!(std::fs::read(bin.join("deno.exe")).unwrap(), b"fake deno");
        assert!(!root.join("evil").exists());
        assert!(!bin.join("evil").exists());
        let mut top: Vec<_> = std::fs::read_dir(&root).unwrap().map(|e| e.unwrap().file_name()).collect();
        top.sort();
        assert_eq!(top, ["bin"]);
        assert!(download_dir_is_empty(&bin));
        cleanup(&root);
    }

    #[test]
    fn asset_size_reads_the_release() {
        let release = Release {
            tag: "x".into(),
            assets: vec![ReleaseAsset { name: "yt-dlp.exe".into(), size: 42, url: String::new() }],
        };
        if release_spec(Tool::Ytdlp).is_some() {
            assert_eq!(asset_size(&release, Tool::Ytdlp), Some(42));
        }
        assert_eq!(asset_size(&release, Tool::Deno), None);
    }

    #[test]
    fn error_codes() {
        assert_eq!(InstallError::NoChecksum.code(), "noChecksum");
        assert_eq!(InstallError::Network("x".into()).code(), "network");
        let p = InstallProgress { tool: Tool::Ffmpeg, phase: InstallPhase::Extract, received: 1, total: None };
        let v = serde_json::to_value(p).unwrap();
        assert_eq!(v["phase"], "extract");
        assert_eq!(v["tool"], "ffmpeg");
        assert!(v.get("received").is_some() && v.get("total").is_some());
    }
}
