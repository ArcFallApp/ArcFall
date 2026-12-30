//! Command line. The updater (`tauri-plugin-updater`) runs us as if we were an NSIS installer:
//! passive `/P /UPDATE /R /ARGS <app args…>`, quiet `/S /UPDATE /R /ARGS …`, basicUi `/UPDATE`.

use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Mode {
    Install {
        silent: bool,
        dir: Option<PathBuf>,
    },
    Update {
        silent: bool,
        relaunch: bool,
        app_args: Vec<String>,
    },
    Uninstall {
        silent: bool,
        relocated_from: Option<PathBuf>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Parsed {
    pub mode: Mode,
    /// Arguments we do not know (logged; the updater may add `installerArgs` later).
    pub ignored: Vec<String>,
}

/// `args` excludes argv[0]; `exe_file_name` is our own file name (`uninstall.exe` = uninstall).
pub fn parse(args: &[String], exe_file_name: &str) -> Parsed {
    let mut silent = false;
    let mut update = false;
    let mut relaunch = false;
    let mut uninstall = exe_file_name.eq_ignore_ascii_case("uninstall.exe");
    let mut dir = None;
    let mut relocated_from = None;
    let mut app_args = Vec::new();
    let mut ignored = Vec::new();

    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "/S" => silent = true,
            "/P" => {}
            "/UPDATE" => update = true,
            "/R" => relaunch = true,
            "/ARGS" => {
                app_args.extend(iter.by_ref().cloned());
            }
            "--uninstall" => uninstall = true,
            "--from-temp" => match iter.next() {
                Some(path) => relocated_from = Some(PathBuf::from(path)),
                None => ignored.push(arg.clone()),
            },
            // As in NSIS, /D= comes last and takes the rest of the line, spaces and all, unquoted.
            other if other.starts_with("/D=") => {
                let rest: Vec<&str> = std::iter::once(&other[3..]).chain(iter.by_ref().map(String::as_str)).collect();
                dir = Some(PathBuf::from(rest.join(" ")));
            }
            _ => ignored.push(arg.clone()),
        }
    }

    let mode = if uninstall {
        Mode::Uninstall {
            silent,
            relocated_from,
        }
    } else if update {
        Mode::Update {
            silent,
            relaunch,
            app_args,
        }
    } else {
        Mode::Install { silent, dir }
    };
    Parsed { mode, ignored }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(args: &[&str]) -> Parsed {
        parse(
            &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
            "ArcFall-Setup-1.0.0.exe",
        )
    }

    #[test]
    fn no_args_is_interactive_install() {
        assert_eq!(
            p(&[]).mode,
            Mode::Install {
                silent: false,
                dir: None
            }
        );
    }

    #[test]
    fn passive_update() {
        assert_eq!(
            p(&["/P", "/UPDATE", "/R", "/ARGS"]).mode,
            Mode::Update {
                silent: false,
                relaunch: true,
                app_args: vec![]
            }
        );
    }

    #[test]
    fn quiet_update() {
        assert_eq!(
            p(&["/S", "/UPDATE", "/R", "/ARGS", "--x"]).mode,
            Mode::Update {
                silent: true,
                relaunch: true,
                app_args: vec!["--x".into()]
            }
        );
    }

    #[test]
    fn basic_ui_update() {
        assert_eq!(
            p(&["/UPDATE"]).mode,
            Mode::Update {
                silent: false,
                relaunch: false,
                app_args: vec![]
            }
        );
    }

    #[test]
    #[allow(non_snake_case)]
    fn args_after_ARGS_are_preserved_verbatim() {
        assert_eq!(
            p(&["/P", "/UPDATE", "/R", "/ARGS", "a b", "\"q\"", "/S"]).mode,
            Mode::Update {
                silent: false,
                relaunch: true,
                app_args: vec!["a b".into(), "\"q\"".into(), "/S".into()]
            }
        );
    }

    #[test]
    fn unquoted_dir_with_spaces_takes_the_rest_of_the_line() {
        assert_eq!(
            p(&["/S", r"/D=C:\Program", r"Files\Arc", "Fall"]).mode,
            Mode::Install { silent: true, dir: Some(PathBuf::from(r"C:\Program Files\Arc Fall")) }
        );
    }

    #[test]
    fn silent_install_with_dir() {
        assert_eq!(
            p(&["/S", r"/D=C:\Apps\Arc Fall"]).mode,
            Mode::Install {
                silent: true,
                dir: Some(PathBuf::from(r"C:\Apps\Arc Fall"))
            }
        );
    }

    #[test]
    fn uninstall_by_flag_and_by_name() {
        assert_eq!(
            p(&["--uninstall", "/S"]).mode,
            Mode::Uninstall {
                silent: true,
                relocated_from: None
            }
        );
        assert_eq!(
            parse(&[], "Uninstall.EXE").mode,
            Mode::Uninstall {
                silent: false,
                relocated_from: None
            }
        );
    }

    #[test]
    fn relocated_uninstall() {
        assert_eq!(
            p(&["--uninstall", "--from-temp", r"C:\A"]).mode,
            Mode::Uninstall {
                silent: false,
                relocated_from: Some(PathBuf::from(r"C:\A"))
            }
        );
    }

    #[test]
    fn unknown_args_are_ignored() {
        let parsed = p(&["/FOO"]);
        assert_eq!(
            parsed.mode,
            Mode::Install {
                silent: false,
                dir: None
            }
        );
        assert_eq!(parsed.ignored, vec!["/FOO".to_string()]);
    }
}
