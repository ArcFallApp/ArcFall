//! Where each tool comes from: GitHub release asset names, checksum/signature assets and archive layout.

use super::verify::ChecksumFormat;
use super::Tool;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Archive {
    Raw,
    /// Zip archive; `members` are extracted by file name wherever they sit in the archive.
    Zip { members: &'static [&'static str] },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReleaseSpec {
    pub repo: &'static str,
    pub asset: &'static str,
    pub checksum_asset: &'static str,
    pub checksum_format: ChecksumFormat,
    pub signature_asset: Option<&'static str>,
    pub archive: Archive,
}

#[cfg(all(windows, target_arch = "x86_64"))]
pub fn release_spec(tool: Tool) -> Option<ReleaseSpec> {
    Some(match tool {
        Tool::Ytdlp => ReleaseSpec {
            repo: "yt-dlp/yt-dlp",
            asset: "yt-dlp.exe",
            checksum_asset: "SHA2-256SUMS",
            checksum_format: ChecksumFormat::Sums,
            signature_asset: Some("SHA2-256SUMS.sig"),
            archive: Archive::Raw,
        },
        Tool::Deno => ReleaseSpec {
            repo: "denoland/deno",
            asset: "deno-x86_64-pc-windows-msvc.zip",
            checksum_asset: "deno-x86_64-pc-windows-msvc.zip.sha256sum",
            checksum_format: ChecksumFormat::PowerShellHash,
            signature_asset: None,
            archive: Archive::Zip { members: &["deno.exe"] },
        },
        Tool::Ffmpeg => ReleaseSpec {
            repo: "yt-dlp/FFmpeg-Builds",
            asset: "ffmpeg-master-latest-win64-gpl.zip",
            checksum_asset: "checksums.sha256",
            checksum_format: ChecksumFormat::Sums,
            signature_asset: None,
            archive: Archive::Zip { members: &["ffmpeg.exe", "ffprobe.exe"] },
        },
    })
}

#[cfg(not(all(windows, target_arch = "x86_64")))]
pub fn release_spec(_tool: Tool) -> Option<ReleaseSpec> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(all(windows, target_arch = "x86_64"))]
    #[test]
    fn asset_table_has_a_row_per_tool_on_windows_x64() {
        for t in Tool::ALL {
            assert!(release_spec(t).is_some(), "{t:?}");
        }
        assert_eq!(release_spec(Tool::Ytdlp).unwrap().signature_asset, Some("SHA2-256SUMS.sig"));
    }
}
