//! Checksum parsing and yt-dlp signature verification for downloaded tools.

use pgp::composed::{Deserializable, SignedPublicKey, DetachedSignature};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChecksumFormat {
    /// Lines of `<hex>  <name>` or `<hex> *<name>` (yt-dlp `SHA2-256SUMS`, ffmpeg `checksums.sha256`).
    Sums,
    /// Deno's `.zip.sha256sum`: CRLF lines with `Hash      : <UPPER HEX>`.
    PowerShellHash,
}

pub fn find_checksum(text: &str, format: ChecksumFormat, file_name: &str) -> Option<String> {
    let candidate = match format {
        ChecksumFormat::Sums => text.lines().find_map(|line| {
            let (hash, name) = line.trim_end().split_once(char::is_whitespace)?;
            let name = name.trim_start().trim_start_matches('*');
            (name == file_name).then_some(hash)
        }),
        // The `Path` line names the publisher's build machine, so only the `Hash` line is read.
        ChecksumFormat::PowerShellHash => text.lines().find_map(|line| {
            let (key, value) = line.split_once(':')?;
            (key.trim() == "Hash").then(|| value.trim())
        }),
    }?;
    is_sha256_hex(candidate).then(|| candidate.to_ascii_lowercase())
}

fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn sha256_file(path: &Path) -> std::io::Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

// yt-dlp release signing key.
// Source: https://raw.githubusercontent.com/yt-dlp/yt-dlp/master/public.key
// Fingerprint: AC0CBBE6848D6A873464AF4E57CF65933B5A7581
// Fetched: 2026-12-11
const YTDLP_PUBLIC_KEY: &str = include_str!("../../keys/yt-dlp-public.key");

pub fn verify_ytdlp_signature(sums: &[u8], sig: &[u8]) -> Result<(), String> {
    let (key, _) = SignedPublicKey::from_string(YTDLP_PUBLIC_KEY)
        .map_err(|e| format!("bundled yt-dlp key is unreadable: {e}"))?;
    let sig = DetachedSignature::from_bytes(sig)
        .map_err(|e| format!("yt-dlp signature is unreadable: {e}"))?;
    sig.verify(&key, sums)
        .map_err(|e| format!("yt-dlp signature does not match: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const SUMS: &str = include_str!("../../tests/fixtures/deps/SHA2-256SUMS");
    const SUMS_BYTES: &[u8] = include_bytes!("../../tests/fixtures/deps/SHA2-256SUMS");
    const SIG: &[u8] = include_bytes!("../../tests/fixtures/deps/SHA2-256SUMS.sig");
    const DENO: &str = include_str!("../../tests/fixtures/deps/deno.zip.sha256sum");
    const FFMPEG: &str = include_str!("../../tests/fixtures/deps/ffmpeg-checksums.sha256");

    #[test]
    fn finds_ytdlp_exe_in_sha2_256sums() {
        assert_eq!(
            find_checksum(SUMS, ChecksumFormat::Sums, "yt-dlp.exe").as_deref(),
            Some("ac8abef21e2c2a6a341cff7969b05497aad40390b22beb5ab1bd1cdcf8792df5")
        );
        // Exact names only: a prefix of a listed name must not match.
        assert_eq!(find_checksum(SUMS, ChecksumFormat::Sums, "yt-dlp.ex"), None);
    }

    #[test]
    fn finds_the_win64_gpl_zip_in_ffmpeg_checksums() {
        let h = find_checksum(FFMPEG, ChecksumFormat::Sums, "ffmpeg-master-latest-win64-gpl.zip");
        assert_eq!(h.map(|h| h.len()), Some(64));
        assert_eq!(
            find_checksum(FFMPEG, ChecksumFormat::Sums, "ffmpeg-master-latest-win64-gpl-shared.zip.nope"),
            None
        );
    }

    #[test]
    fn reads_deno_powershell_hash_as_lowercase() {
        assert_eq!(
            find_checksum(DENO, ChecksumFormat::PowerShellHash, "deno.zip").as_deref(),
            Some("efdeb5d780faba02b4af2dddaaae6b360c188f97f0e43774df56e0240b7aeade")
        );
    }

    #[test]
    fn rejects_a_hash_that_is_not_64_hex_chars() {
        assert_eq!(find_checksum("abc  yt-dlp.exe", ChecksumFormat::Sums, "yt-dlp.exe"), None);
        let non_hex = format!("{}  yt-dlp.exe", "z".repeat(64));
        assert_eq!(find_checksum(&non_hex, ChecksumFormat::Sums, "yt-dlp.exe"), None);
        assert_eq!(find_checksum("Hash : abc\r\n", ChecksumFormat::PowerShellHash, "x"), None);
    }

    #[test]
    fn sha256_file_matches_a_known_value() {
        let dir = std::env::temp_dir().join(format!("arcfall-verify-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("abc.bin");
        std::fs::File::create(&path).unwrap().write_all(b"abc").unwrap();
        let got = sha256_file(&path).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(got, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn real_ytdlp_signature_verifies() {
        assert_eq!(verify_ytdlp_signature(SUMS_BYTES, SIG), Ok(()));
    }

    #[test]
    fn tampered_sums_fail_signature() {
        let mut bad = SUMS_BYTES.to_vec();
        bad[0] = if bad[0] == b'a' { b'b' } else { b'a' };
        assert!(verify_ytdlp_signature(&bad, SIG).is_err());
        assert!(verify_ytdlp_signature(SUMS_BYTES, b"x").is_err());
    }
}
