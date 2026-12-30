// Leftovers of a cancelled download: yt-dlp's `.part` / `.ytdl` / `.part-FragN` files,
// the per-format intermediates (`name.f137.mp4`) it merges at the end, and the merger's
// `name.temp.ext`.
//
// Only paths yt-dlp itself reported for this job (its `OutputCandidate`s) are considered, and only
// inside the job's output directory. A finished file is never removed: a plain destination
// (`name.mp4`) is only deleted as `.part`/`.ytdl`, and `already_downloaded` hints are skipped.

use crate::download::state::OutputCandidate;
use crate::security::download_policy::{is_inside_root, lexically_normalize};
use once_cell::sync::Lazy;
use regex::Regex;
use std::path::{Path, PathBuf};

/// `name.f137.mp4`, `name.f251.webm`, `name.f140-drc.m4a` — yt-dlp's per-format intermediates.
static FORMAT_INTERMEDIATE_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\.f\d+[\w-]*\.[A-Za-z0-9]+$").unwrap());

/// Deletes what a cancelled job left behind; returns the paths it removed. Best effort: a file
/// that cannot be deleted (still locked by a dying process, say) is skipped.
pub fn remove_partial_files(candidates: &[OutputCandidate], output_dir: &str) -> Vec<PathBuf> {
    if output_dir.trim().is_empty() {
        return Vec::new();
    }
    let root = lexically_normalize(Path::new(output_dir));
    let mut removed = Vec::new();
    for candidate in candidates {
        if candidate.kind != "destination" && candidate.kind != "final_output" {
            continue;
        }
        let path = lexically_normalize(Path::new(&candidate.path));
        if path == root || !is_inside_root(&path, &root) {
            continue;
        }
        for target in leftovers_of(&path, candidate.kind == "final_output") {
            if target.is_file() && std::fs::remove_file(&target).is_ok() {
                removed.push(target);
            }
        }
    }
    removed
}

/// The files that may be left behind for one reported path.
fn leftovers_of(path: &Path, is_final_output: bool) -> Vec<PathBuf> {
    let (Some(parent), Some(name)) = (path.parent(), path.file_name().map(|n| n.to_string_lossy().into_owned())) else {
        return Vec::new();
    };
    let mut out = vec![parent.join(format!("{name}.part")), parent.join(format!("{name}.ytdl"))];

    let fragment_prefix = format!("{name}.part-Frag");
    if let Ok(entries) = std::fs::read_dir(parent) {
        for entry in entries.flatten() {
            if entry.file_name().to_string_lossy().starts_with(&fragment_prefix) {
                out.push(entry.path());
            }
        }
    }

    if FORMAT_INTERMEDIATE_RE.is_match(&name) {
        out.push(path.to_path_buf());
    }

    // The merger writes `name.temp.ext` before renaming it to `name.ext`.
    if is_final_output {
        if let (Some(stem), Some(ext)) = (path.file_stem(), path.extension()) {
            out.push(parent.join(format!("{}.temp.{}", stem.to_string_lossy(), ext.to_string_lossy())));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("arcfall_partial_cleanup_{label}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn touch(path: &Path) {
        fs::write(path, b"x").unwrap();
    }

    fn candidate(path: &Path, kind: &str) -> OutputCandidate {
        OutputCandidate { path: path.to_string_lossy().into_owned(), kind: kind.to_string(), seen_at: 0 }
    }

    fn dir_str(dir: &Path) -> String {
        dir.to_string_lossy().into_owned()
    }

    #[test]
    fn removes_part_ytdl_and_fragment_files_of_a_destination() {
        let dir = temp_dir("fragments");
        let dest = dir.join("clip.mp4");
        for name in ["clip.mp4.part", "clip.mp4.ytdl", "clip.mp4.part-Frag1", "clip.mp4.part-Frag12.part", "other.mp4.part"] {
            touch(&dir.join(name));
        }

        remove_partial_files(&[candidate(&dest, "destination")], &dir_str(&dir));

        assert!(!dir.join("clip.mp4.part").exists());
        assert!(!dir.join("clip.mp4.ytdl").exists());
        assert!(!dir.join("clip.mp4.part-Frag1").exists());
        assert!(!dir.join("clip.mp4.part-Frag12.part").exists());
        assert!(dir.join("other.mp4.part").exists(), "another job's leftovers are not touched");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn removes_a_format_intermediate_but_keeps_a_finished_plain_file() {
        let dir = temp_dir("intermediate");
        let video = dir.join("clip.f137.mp4");
        let plain = dir.join("song.mp3");
        touch(&video);
        touch(&plain);

        remove_partial_files(
            &[candidate(&video, "destination"), candidate(&plain, "destination")],
            &dir_str(&dir),
        );

        assert!(!video.exists(), "a per-format intermediate is never a finished download");
        assert!(plain.exists(), "a plain destination that exists is a finished file");
        fs::remove_dir_all(&dir).unwrap();
    }

    // `--no-part` (Ayarlar 3a): a cancelled download's half file carries the final name. It is
    // left in the folder, by design: nothing tells it apart from a finished file.
    #[test]
    fn final_named_file_survives_cancel() {
        let dir = temp_dir("no_part");
        let half = dir.join("v.mp4");
        touch(&half);

        let removed = remove_partial_files(&[candidate(&half, "destination")], &dir_str(&dir));

        assert!(removed.is_empty());
        assert!(half.exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_cancelled_subtitle_part_is_removed() {
        let dir = temp_dir("subtitle_part");
        touch(&dir.join("v.en.vtt.part"));
        let mut candidates = Vec::new();
        crate::download::output_resolver::record_output_candidate(
            &mut candidates,
            &dir_str(&dir),
            &format!("[download] Destination: {}", dir.join("v.en.vtt").display()),
            1,
        );
        remove_partial_files(&candidates, &dir_str(&dir));
        assert!(!dir.join("v.en.vtt.part").exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn removes_the_merger_temp_file_of_a_final_output() {
        let dir = temp_dir("merger");
        let merged = dir.join("clip.mp4");
        let temp = dir.join("clip.temp.mp4");
        touch(&temp);

        remove_partial_files(&[candidate(&merged, "final_output")], &dir_str(&dir));

        assert!(!temp.exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_plain_destination_does_not_claim_a_temp_named_neighbour() {
        let dir = temp_dir("temp_neighbour");
        let neighbour = dir.join("song.temp.mp3");
        touch(&neighbour);

        remove_partial_files(&[candidate(&dir.join("song.mp3"), "destination")], &dir_str(&dir));

        assert!(neighbour.exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn never_touches_already_downloaded_files_or_paths_outside_the_output_dir() {
        let dir = temp_dir("guard");
        let outside_dir = temp_dir("guard_outside");
        let earlier = dir.join("old.f137.mp4");
        let outside = outside_dir.join("x.f137.mp4");
        touch(&earlier);
        touch(&outside);
        touch(&outside_dir.join("x.f137.mp4.part"));

        let removed = remove_partial_files(
            &[candidate(&earlier, "already_downloaded"), candidate(&outside, "destination")],
            &dir_str(&dir),
        );

        assert!(removed.is_empty());
        assert!(earlier.exists());
        assert!(outside.exists());
        assert!(outside_dir.join("x.f137.mp4.part").exists());
        fs::remove_dir_all(&dir).unwrap();
        fs::remove_dir_all(&outside_dir).unwrap();
    }

    #[test]
    fn a_dot_dot_path_cannot_escape_the_output_dir() {
        let dir = temp_dir("dotdot");
        let outside_dir = temp_dir("dotdot_outside");
        let sneaky = dir.join("..").join(outside_dir.file_name().unwrap()).join("y.f137.mp4");
        touch(&outside_dir.join("y.f137.mp4"));

        remove_partial_files(&[candidate(&sneaky, "destination")], &dir_str(&dir));

        assert!(outside_dir.join("y.f137.mp4").exists());
        fs::remove_dir_all(&dir).unwrap();
        fs::remove_dir_all(&outside_dir).unwrap();
    }
}
