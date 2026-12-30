// Output-directory validation (`validate_output_dir`).
//
// Kept a pure function with no hidden global state: `sensitive_dirs` and
// `home_dir` are explicit parameters. This keeps `download_policy` decoupled
// from `StoreService`/`AppHandle` and independently testable.
//
// Return type: `Result<PathBuf, String>` rather than `Result<(), String>` —
// like `services/store_service.rs`'s `assert_allowed_output_dir_candidate`,
// it returns the *resolved* path on success, which callers need (e.g. to
// persist the canonical form) rather than just a pass/fail signal.

use std::path::{Component, Path, PathBuf};

/// C0 control characters (including `\0`) and DEL.
pub(crate) fn has_control_char(value: &str) -> bool {
    value.chars().any(|c| {
        let code = c as u32;
        (0x00..=0x1F).contains(&code) || code == 0x7F
    })
}

/// Uses `Path::components()` instead of a string split so that Windows path-prefix components (e.g.
/// `C:`) and repeated/mixed separators are handled the same way the rest of
/// `std::path` handles them, rather than via ad hoc string splitting.
fn has_traversal_segment(candidate: &Path) -> bool {
    candidate
        .components()
        .any(|c| matches!(c, Component::ParentDir))
}

/// A *lexical* normalization (no filesystem access) that collapses `.`/`..` segments against a base. Since
/// traversal segments are already rejected by `has_traversal_segment` before
/// this runs, the `ParentDir` arm below is defense-in-depth rather than a
/// path actually taken in `validate_output_dir`.
///
/// `pub(crate)`: `download/output_resolver.rs` needs the exact same lexical-collapse behavior,
/// so it reuses this function instead of a second implementation.
pub(crate) fn lexically_normalize(path: &Path) -> PathBuf {
    let mut out: Vec<Component> = Vec::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => match out.last() {
                Some(Component::Normal(_)) => {
                    out.pop();
                }
                Some(Component::RootDir) | Some(Component::Prefix(_)) => {}
                _ => out.push(component),
            },
            other => out.push(other),
        }
    }
    out.iter().collect()
}

/// Windows paths are
/// case-insensitive; every other platform compares case-sensitively.
fn to_comparable(path: &Path) -> String {
    let s = path.to_string_lossy().to_string();
    if cfg!(windows) {
        s.to_lowercase()
    } else {
        s
    }
}

fn paths_equal(a: &Path, b: &Path) -> bool {
    to_comparable(a) == to_comparable(b)
}

/// A path's root: the topmost ancestor yielded by `Path::ancestors()`.
fn path_root(p: &Path) -> PathBuf {
    p.ancestors().last().unwrap_or(p).to_path_buf()
}

/// `target == root` counts as inside; otherwise containment is a normalized `strip_prefix`, which is
/// component-based (not substring-based) and therefore not fooled by a
/// sibling directory that merely shares a string prefix (e.g. `.../test2`
/// vs `.../test`).
/// `target` must already be lexically normalized (callers outside this module: see
/// `download::partial_cleanup`).
pub(crate) fn is_inside_root(target: &Path, root: &Path) -> bool {
    let root_norm = lexically_normalize(root);
    if paths_equal(target, &root_norm) {
        return true;
    }
    if cfg!(windows) {
        let target_lower = PathBuf::from(target.to_string_lossy().to_lowercase());
        let root_lower = PathBuf::from(root_norm.to_string_lossy().to_lowercase());
        target_lower.strip_prefix(&root_lower).is_ok()
    } else {
        target.strip_prefix(&root_norm).is_ok()
    }
}

/// Validates a download folder.
///
/// `allowed_roots`/`sensitive_dirs`/`home_dir` are supplied by the caller
/// (dependency injection) — this function does not
/// compute or know about `StoreService`'s `SENSITIVE_OUTPUT_DIRECTORIES`
/// construction logic, it only consumes whatever list it's given.
///
/// Checks, in order:
/// 1. non-empty string
/// 2. no control characters
/// 3. absolute path required
/// 4. no `..` traversal segment anywhere
/// 5. not the system root
/// 6. not the home directory
/// 7. not an exact match of any `sensitive_dirs` entry — note:
///    only *exact* equality is checked here, not containment,
///    so a subdirectory of a sensitive dir is not rejected by this step
///    alone (it would still need to pass/fail the allowed-roots gate below).
/// 8. must resolve to being inside at least one `allowed_roots` entry
///    — the final gate.
pub fn validate_output_dir(
    dir: &str,
    allowed_roots: &[PathBuf],
    sensitive_dirs: &[PathBuf],
    home_dir: Option<&Path>,
) -> Result<PathBuf, String> {
    let resolved = validate_dir_shape(dir, sensitive_dirs, home_dir)?;

    // 8. must be inside at least one allowed root — final gate
    if allowed_roots.is_empty() {
        return Err("Invalid output directory: no allowed roots configured.".to_string());
    }
    let inside_allowed_root = allowed_roots
        .iter()
        .any(|allowed_root| is_inside_root(&resolved, allowed_root));
    if !inside_allowed_root {
        return Err("Invalid output directory: outside allowed roots.".to_string());
    }

    Ok(resolved)
}

/// A file picked in the native dialog for a profile (cookie file, archive file): its name has no
/// control characters and its folder passes steps 1-7 of `validate_output_dir` — but not the
/// allowed-roots gate (a `cookies.txt` on the Desktop is fine) and nothing is added to the allowed
/// folders. The native dialog is what makes the path trusted.
pub fn validate_picked_file(path: &str, sensitive_dirs: &[PathBuf], home_dir: Option<&Path>) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if has_control_char(trimmed) {
        return Err("Invalid file: contains unsupported control characters.".to_string());
    }
    let file = Path::new(trimmed);
    let has_name = !trimmed.ends_with(['\\', '/']) && file.file_name().is_some_and(|n| !n.to_string_lossy().trim().is_empty());
    if !has_name {
        return Err("Invalid file: no file name.".to_string());
    }
    let parent = file.parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    let folder = validate_dir_shape(&parent, sensitive_dirs, home_dir)
        .map_err(|err| err.replace("Invalid output directory", "Invalid file folder"))?;
    // A file anywhere under a sensitive folder (%APPDATA%, Windows, Program Files...) is refused,
    // not only one directly in it. The drive root and the home folder are in the same list but
    // stay exact-match: everything the user owns lives under them. So does temp: it is listed so
    // downloads never land there, and reading a picked file from a subfolder of it is harmless.
    let home_norm = home_dir.map(lexically_normalize);
    let temp_norm = lexically_normalize(&std::env::temp_dir());
    let under_sensitive = sensitive_dirs.iter().map(|s| lexically_normalize(s)).any(|s| {
        let broad = s.parent().is_none()
            || home_norm.as_deref().is_some_and(|h| paths_equal(&s, h))
            || paths_equal(&s, &temp_norm);
        !broad && is_inside_root(&folder, &s)
    });
    if under_sensitive {
        return Err("Invalid file folder: sensitive directory is blocked.".to_string());
    }
    Ok(folder.join(file.file_name().expect("checked above")))
}

/// Steps 1-7 of `validate_output_dir`: everything but the allowed-roots gate.
pub fn validate_dir_shape(dir: &str, sensitive_dirs: &[PathBuf], home_dir: Option<&Path>) -> Result<PathBuf, String> {
    // 1. non-empty
    let trimmed = dir.trim();
    if trimmed.is_empty() {
        return Err("Invalid output directory: value is empty.".to_string());
    }

    // 2. no control characters
    if has_control_char(trimmed) {
        return Err("Invalid output directory: contains unsupported control characters.".to_string());
    }

    let candidate = Path::new(trimmed);

    // 3. absolute path required
    if !candidate.is_absolute() {
        return Err("Invalid output directory: absolute path required.".to_string());
    }

    // 4. no traversal segments anywhere
    if has_traversal_segment(candidate) {
        return Err("Invalid output directory: traversal segments are not allowed.".to_string());
    }

    let resolved = lexically_normalize(candidate);

    // 5. system root blocked
    let root = path_root(&resolved);
    if paths_equal(&resolved, &root) {
        return Err("Invalid output directory: system root is blocked.".to_string());
    }

    // 6. home directory blocked. `home` is normalized the same
    // way `resolved` and `allowed_roots` entries are, so a `home_dir` value
    // with a trailing separator or a redundant `.\` segment still compares
    // equal to a cleanly-resolved `resolved`.
    if let Some(home) = home_dir {
        if paths_equal(&resolved, &lexically_normalize(home)) {
            return Err("Invalid output directory: home root is blocked.".to_string());
        }
    }

    // 7. sensitive directories blocked. Each entry is
    // normalized before comparison for the same reason as `home_dir` above.
    if sensitive_dirs
        .iter()
        .any(|s| paths_equal(&resolved, &lexically_normalize(s)))
    {
        return Err("Invalid output directory: sensitive directory is blocked.".to_string());
    }

    Ok(resolved)
}

// ======================================================================
// validate_relative_template — the `-o` template Rust built (download/output_template.rs)
// ======================================================================

use crate::settings::file_name::MAX_FOLDER_LEVELS;

/// The template is built only from Rust's fixed table (fields, preset separators and formats),
/// and the job runs with the output folder as its working folder, so a relative template stays
/// inside it. This refuses anything that could leave it anyway: control characters, `..`, a
/// backslash (but `\,` inside a field), a leading `/` or a drive (`C:`), and more than five folder levels.
/// Field values are cleaned for file names by yt-dlp itself; a folder value made of dots ("..")
/// is replaced before the name is built (`--replace-in-metadata` in download/args_builder.rs).
/// yt-dlp runs the raw `-o` template through Python's `expanduser` and `expandvars` before it
/// fills the fields, so a leading `~`, any `$` or a `%NAME%` pair naming a set variable would turn
/// the relative template into another folder (or paste a variable's backslashes into the name).
pub(crate) fn expands_outside(template: &str) -> bool {
    template.starts_with('~')
        || template.contains('$')
        || names_a_set_variable(template, |name| std::env::var_os(name).is_some())
}

/// Python's `ntpath.expandvars` pairing of `%`, after yt-dlp hides each `%%` as
/// `%<random letters>%` (a pair naming no variable); text in single quotes is not expanded.
fn names_a_set_variable(template: &str, is_set: impl Fn(&str) -> bool) -> bool {
    let hidden = template.replace("%%", "%\u{1}%");
    let chars: Vec<char> = hidden.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '\'' => match chars[i + 1..].iter().position(|&c| c == '\'') {
                Some(p) => i += p + 1,
                None => return false,
            },
            '%' if chars.get(i + 1) == Some(&'%') => i += 1,
            '%' => match chars[i + 1..].iter().position(|&c| c == '%') {
                Some(p) => {
                    let name: String = chars[i + 1..i + 1 + p].iter().collect();
                    let can_name = !name.is_empty() && !name.contains(['=', '\0', '\u{1}']);
                    if can_name && is_set(&name) {
                        return true;
                    }
                    i += p + 1;
                }
                None => return false,
            },
            _ => {}
        }
        i += 1;
    }
    false
}

pub fn validate_relative_template(template: &str) -> Result<String, String> {
    if template.trim().is_empty() {
        return Err("Invalid output template: it is empty.".to_string());
    }
    if has_control_char(template) {
        return Err("Invalid output template: contains unsupported control characters.".to_string());
    }
    if template.contains("..") {
        return Err("Invalid output template: traversal segments are not allowed.".to_string());
    }
    let drive = template.as_bytes().get(1) == Some(&b':');
    if template.starts_with('/') || drive {
        return Err("Invalid output template: it must stay inside the output folder.".to_string());
    }
    if expands_outside(template) {
        return Err("Invalid output template: \"~\", \"$\" and environment variables (%NAME%) are not allowed.".to_string());
    }
    // Outside `%(...)` a `/` is a folder level and a backslash is never allowed; inside, a `/`
    // is part of a date format (yt-dlp writes it as "⧸") and a backslash may only escape a comma.
    let mut levels = 0;
    let mut in_field = false;
    let mut prev = '\0';
    let chars: Vec<char> = template.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        if in_field {
            if c == '\\' && chars.get(i + 1) != Some(&',') {
                return Err("Invalid output template: it must stay inside the output folder.".to_string());
            }
            in_field = c != ')';
        } else if prev == '%' && c == '%' {
            // "%%" is a literal "%": the next character opens nothing.
            prev = '\0';
            continue;
        } else if prev == '%' && c == '(' {
            in_field = true;
        } else if c == '\\' {
            return Err("Invalid output template: it must stay inside the output folder.".to_string());
        } else if c == '/' {
            levels += 1;
        }
        prev = c;
    }
    if levels > MAX_FOLDER_LEVELS {
        return Err(format!("Invalid output template: at most {MAX_FOLDER_LEVELS} folder levels are allowed."));
    }
    Ok(template.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn home_and_environment_variables_are_refused() {
        for t in ["~/%(title)s.%(ext)s", "~Public/%(title)s.%(ext)s", "$APPDATA/%(title)s.%(ext)s",
                  "${TEMP}/%(title)s.%(ext)s", "$$HOME/%(title)s.%(ext)s", "%(nosuch&|)s%%PATH%%/%(title)s.%(ext)s"] {
            assert!(validate_relative_template(t).is_err(), "{t}");
        }
        assert!(validate_relative_template("a ~ b %(title)s.%(ext)s").is_ok());
    }

    #[test]
    fn percent_pairs_follow_python_expandvars() {
        let set = |n: &str| n.eq_ignore_ascii_case("APPDATA");
        assert!(names_a_set_variable("%(nosuch&|)s%%APPDATA%%/%(title)s", set));
        assert!(names_a_set_variable("%(upload_date>%Y%APPDATA%)s", set));
        assert!(!names_a_set_variable("%%APPDATA%%/%(title)s", set));
        assert!(!names_a_set_variable("'%APPDATA%'%(title)s", set));
        assert!(!names_a_set_variable("%(upload_date>%Y%m%d)s - %(title)s.%(ext)s", set));
    }

    #[test]
    fn an_escaped_percent_does_not_hide_folder_levels() {
        // "%%" is a literal "%": the "(" after it opens no field, so its slashes are folders.
        assert!(validate_relative_template("%%(a/b/c/d/e/f/g)s.%(ext)s").is_err());
        assert!(validate_relative_template("%%(a\\b)s.%(ext)s").is_err());
        assert!(validate_relative_template("100%%/%(title)s.%(ext)s").is_ok());
    }

    // ---- validate_picked_file (cookie / archive file, Ayarlar 2. aşama) ----

    #[test]
    fn picked_file_accepts_desktop_file_outside_allowed_roots() {
        let home = PathBuf::from("C:\\Users\\test");
        let ok = validate_picked_file("C:\\Users\\test\\Desktop\\cookies.txt", &[], Some(&home)).unwrap();
        assert_eq!(ok, PathBuf::from("C:\\Users\\test\\Desktop\\cookies.txt"));
    }

    #[test]
    fn picked_file_rejects_sensitive_parent() {
        let sensitive = vec![PathBuf::from("C:\\Users\\test\\AppData\\Roaming")];
        assert!(validate_picked_file("C:\\Users\\test\\AppData\\Roaming\\cookies.txt", &sensitive, None).is_err());
    }

    #[test]
    fn picked_file_rejects_a_subfolder_of_a_sensitive_folder() {
        let home = PathBuf::from("C:\\Users\\test");
        let sensitive = vec![
            PathBuf::from("C:\\"),
            home.clone(),
            PathBuf::from("C:\\Users\\test\\AppData\\Roaming"),
            PathBuf::from("C:\\Windows"),
        ];
        for bad in [
            "C:\\Users\\test\\AppData\\Roaming\\Mozilla\\cookies.txt",
            "c:\\windows\\system32\\cookies.txt",
        ] {
            assert!(validate_picked_file(bad, &sensitive, Some(&home)).is_err(), "{bad}");
        }
        // The drive root and the home folder stay exact-match only: Desktop and D:\ are fine.
        assert!(validate_picked_file("C:\\Users\\test\\Desktop\\cookies.txt", &sensitive, Some(&home)).is_ok());
        assert!(validate_picked_file("C:\\dl\\cookies.txt", &sensitive, Some(&home)).is_ok());
        // Temp is listed so downloads never land there; reading a file from a subfolder is harmless.
        let temp = std::env::temp_dir();
        let in_temp = temp.join("export").join("cookies.txt");
        assert!(validate_picked_file(&in_temp.to_string_lossy(), &[temp], Some(&home)).is_ok());
    }

    #[test]
    fn picked_file_rejects_system_root_and_home_root() {
        let home = PathBuf::from("C:\\Users\\test");
        assert!(validate_picked_file("C:\\cookies.txt", &[], None).is_err());
        assert!(validate_picked_file("C:\\Users\\test\\cookies.txt", &[], Some(&home)).is_err());
    }

    #[test]
    fn picked_file_rejects_control_chars_traversal_and_relative() {
        assert!(validate_picked_file("C:\\dl\\coo\u{7}kies.txt", &[], None).is_err());
        assert!(validate_picked_file("C:\\dl\\..\\x\\cookies.txt", &[], None).is_err());
        assert!(validate_picked_file("dl\\cookies.txt", &[], None).is_err());
    }

    #[test]
    fn picked_file_rejects_empty_file_name() {
        assert!(validate_picked_file("", &[], None).is_err());
        assert!(validate_picked_file("C:\\dl\\", &[], None).is_err());
    }

    // ---- basic cases ----

    #[test]
    fn rejects_path_traversal() {
        let allowed_roots = vec![PathBuf::from("C:\\Users\\test\\Downloads\\arcfall")];
        let result = validate_output_dir(
            "C:\\Users\\test\\Downloads\\arcfall\\..\\..\\Windows",
            &allowed_roots,
            &[],
            None,
        );
        assert!(result.is_err());
    }

    #[test]
    fn accepts_path_inside_allowed_root() {
        let allowed_roots = vec![PathBuf::from("C:\\Users\\test\\Downloads\\arcfall")];
        let result = validate_output_dir(
            "C:\\Users\\test\\Downloads\\arcfall\\subfolder",
            &allowed_roots,
            &[],
            None,
        );
        assert!(result.is_ok());
    }

    #[test]
    fn rejects_system_root() {
        let allowed_roots = vec![PathBuf::from("C:\\")];
        let result = validate_output_dir("C:\\", &allowed_roots, &[], None);
        assert!(result.is_err());
    }

    // ---- additional coverage for the rest of validateOutputDir's behavior ----

    #[test]
    fn rejects_empty_string() {
        let allowed_roots = vec![PathBuf::from("C:\\Users\\test\\Downloads\\arcfall")];
        let result = validate_output_dir("", &allowed_roots, &[], None);
        assert!(result.is_err());
    }

    #[test]
    fn rejects_blank_string() {
        let allowed_roots = vec![PathBuf::from("C:\\Users\\test\\Downloads\\arcfall")];
        let result = validate_output_dir("   ", &allowed_roots, &[], None);
        assert!(result.is_err());
    }

    #[test]
    fn rejects_control_character() {
        let allowed_roots = vec![PathBuf::from("C:\\Users\\test\\Downloads\\arcfall")];
        let dir = "C:\\Users\\test\\Downloads\\arcfall\\evil\0name";
        let result = validate_output_dir(dir, &allowed_roots, &[], None);
        assert!(result.is_err());
    }

    #[test]
    fn rejects_relative_path() {
        let allowed_roots = vec![PathBuf::from("C:\\Users\\test\\Downloads\\arcfall")];
        let result = validate_output_dir("Downloads\\arcfall", &allowed_roots, &[], None);
        assert!(result.is_err());
    }

    #[test]
    fn rejects_path_inside_sensitive_dirs() {
        let allowed_roots = vec![PathBuf::from("C:\\Users\\test\\AppData")];
        let sensitive_dirs = vec![PathBuf::from("C:\\Users\\test\\AppData")];
        let result = validate_output_dir(
            "C:\\Users\\test\\AppData",
            &allowed_roots,
            &sensitive_dirs,
            None,
        );
        assert!(result.is_err());
    }

    #[test]
    fn rejects_path_inside_sensitive_dirs_with_unnormalized_entry() {
        // Regression test: a sensitive_dirs entry with a trailing separator
        // and a redundant ".\" segment must still be recognized as equal to
        // a cleanly-resolved `dir` — sensitive_dirs entries must go through
        // the same lexical normalization as allowed_roots/home_dir before
        // comparison (previously they were compared raw, so this case was
        // silently accepted instead of rejected).
        let allowed_roots = vec![PathBuf::from("C:\\Windows\\System32")];
        let sensitive_dirs = vec![PathBuf::from("C:\\Windows\\.\\System32\\")];
        let result = validate_output_dir(
            "C:\\Windows\\System32",
            &allowed_roots,
            &sensitive_dirs,
            None,
        );
        assert!(result.is_err());
    }

    #[test]
    fn rejects_home_directory_itself() {
        let allowed_roots = vec![PathBuf::from("C:\\Users\\test")];
        let home_dir = PathBuf::from("C:\\Users\\test");
        let result = validate_output_dir(
            "C:\\Users\\test",
            &allowed_roots,
            &[],
            Some(home_dir.as_path()),
        );
        assert!(result.is_err());
    }

    #[test]
    fn rejects_home_directory_with_unnormalized_home_dir_value() {
        // Same regression as the sensitive_dirs case above, but for
        // `home_dir`: a trailing separator/".\" segment in the supplied
        // `home_dir` must not prevent the match against a cleanly-resolved
        // `dir`.
        let allowed_roots = vec![PathBuf::from("C:\\Users\\test")];
        let home_dir = PathBuf::from("C:\\Users\\.\\test\\");
        let result = validate_output_dir(
            "C:\\Users\\test",
            &allowed_roots,
            &[],
            Some(home_dir.as_path()),
        );
        assert!(result.is_err());
    }

    #[test]
    fn rejects_path_outside_allowed_roots() {
        // Absolute, traversal-free, non-sensitive — but not inside any
        // allowed root, so the final gate must reject it.
        let allowed_roots = vec![PathBuf::from("C:\\Users\\test\\Downloads\\arcfall")];
        let result = validate_output_dir(
            "C:\\Users\\test\\Documents",
            &allowed_roots,
            &[],
            None,
        );
        assert!(result.is_err());
    }

    #[test]
    fn rejects_when_no_allowed_roots_configured() {
        let allowed_roots: Vec<PathBuf> = vec![];
        let result = validate_output_dir(
            "C:\\Users\\test\\Downloads\\arcfall",
            &allowed_roots,
            &[],
            None,
        );
        assert!(result.is_err());
    }

    #[test]
    fn accepts_path_exactly_equal_to_allowed_root() {
        let allowed_roots = vec![PathBuf::from("C:\\Users\\test\\Downloads\\arcfall")];
        let result = validate_output_dir(
            "C:\\Users\\test\\Downloads\\arcfall",
            &allowed_roots,
            &[],
            None,
        );
        assert!(result.is_ok());
    }

    #[test]
    fn does_not_reject_sibling_that_shares_string_prefix_with_allowed_root() {
        // is_inside_root must be component-based: "...\\arcfall2" is not
        // inside "...\\arcfall" even though it shares a string prefix.
        let allowed_roots = vec![PathBuf::from("C:\\Users\\test\\Downloads\\arcfall")];
        let result = validate_output_dir(
            "C:\\Users\\test\\Downloads\\arcfall2",
            &allowed_roots,
            &[],
            None,
        );
        assert!(result.is_err());
    }

    // ---- validate_relative_template (file naming, 2026-12-25) ----

    #[test]
    fn five_folder_levels_pass_six_fail() {
        assert!(validate_relative_template("a/b/c/d/e/%(title)s.%(ext)s").is_ok());
        assert!(validate_relative_template("a/b/c/d/e/f/%(title)s.%(ext)s").is_err());
    }

    #[test]
    fn slash_inside_a_field_is_not_a_folder_level() {
        let t = "a/b/c/d/e/%(upload_date>%d/%m/%Y)s.%(ext)s";
        assert_eq!(validate_relative_template(t), Ok(t.to_string()));
    }

    #[test]
    fn relative_template_refuses_traversal_absolute_backslash_and_too_many_folders() {
        for bad in ["", "   ", "../a", "a/../b", "/a", "C:x", "c:/x", "a\\b", "a/b/c/d/e/f/g", "a\u{0}b", "a\nb", "%(title\\)s", "a\\,b", "%(x)s\\,"] {
            assert!(validate_relative_template(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn relative_template_keeps_a_built_template_as_it_is() {
        for ok in [
            "%(title)s.%(ext)s",
            "%(uploader,channel)s/%(title)s - %(id)s.%(ext)s",
            "%(playlist_title|.)s/%(playlist_index&{:03d} - |)s%(title).80s.%(ext)s",
            "%(upload_date>%Y)s/%(upload_date>%d.%m.%Y)s_%(title)s.%(ext)s",
            "%(upload_date>%B %d\\, %Y)s.%(ext)s",
        ] {
            assert_eq!(validate_relative_template(ok), Ok(ok.to_string()));
        }
    }
}
