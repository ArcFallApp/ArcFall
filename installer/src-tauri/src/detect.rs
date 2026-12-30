// Finds an existing ArcFall install (ours or the old NSIS one) and decides what this run does.

use std::path::PathBuf;

use arcfall_core::ids;

use crate::sys::Sys;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Installed {
    pub dir: PathBuf,
    pub version: Option<semver::Version>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Action {
    Fresh,
    Upgrade,
    Repair,
    Downgrade { installed: String },
}

/// Reads the uninstall key. `InstallLocation` is written quoted (as NSIS did); the quotes are
/// stripped. A missing or empty location means there is no install to act on.
pub fn find_installed(sys: &dyn Sys) -> Option<Installed> {
    let raw = sys.reg_read_str(ids::UNINSTALL_KEY, "InstallLocation")?;
    let dir = raw.trim().trim_matches('"').trim();
    if dir.is_empty() {
        return None;
    }
    let version = sys
        .reg_read_str(ids::UNINSTALL_KEY, "DisplayVersion")
        .and_then(|v| semver::Version::parse(v.trim()).ok());
    Some(Installed {
        dir: PathBuf::from(dir),
        version,
    })
}

/// An install whose version cannot be read is treated as older than ours.
pub fn decide(installed: Option<&Installed>, ours: &semver::Version) -> Action {
    let Some(installed) = installed else {
        return Action::Fresh;
    };
    match &installed.version {
        None => Action::Upgrade,
        Some(v) if v < ours => Action::Upgrade,
        Some(v) if v == ours => Action::Repair,
        Some(v) => Action::Downgrade {
            installed: v.to_string(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sys::FakeSys;
    use semver::Version;

    fn installed_with(version: &str) -> FakeSys {
        let sys = FakeSys::new();
        sys.reg_write_str(ids::UNINSTALL_KEY, "InstallLocation", "\"C:\\U\\ArcFall\"")
            .unwrap();
        sys.reg_write_str(ids::UNINSTALL_KEY, "DisplayVersion", version)
            .unwrap();
        sys
    }

    #[test]
    fn no_key_is_fresh() {
        let sys = FakeSys::new();
        let found = find_installed(&sys);
        assert_eq!(found, None);
        assert_eq!(
            decide(found.as_ref(), &Version::new(1, 0, 0)),
            Action::Fresh
        );
    }

    #[test]
    fn strips_quotes_from_install_location() {
        let sys = installed_with("1.0.0");
        let found = find_installed(&sys).unwrap();
        assert_eq!(found.dir, PathBuf::from("C:\\U\\ArcFall"));
        assert_eq!(found.version, Some(Version::new(1, 0, 0)));
    }

    #[test]
    fn empty_install_location_is_not_an_install() {
        let sys = FakeSys::new();
        sys.reg_write_str(ids::UNINSTALL_KEY, "InstallLocation", "\"\"")
            .unwrap();
        assert_eq!(find_installed(&sys), None);
    }

    #[test]
    fn older_is_upgrade_same_is_repair_newer_is_downgrade() {
        let ours = Version::new(1, 0, 0);
        let older = find_installed(&installed_with("0.9.0")).unwrap();
        let same = find_installed(&installed_with("1.0.0")).unwrap();
        let newer = find_installed(&installed_with("1.1.0")).unwrap();
        assert_eq!(decide(Some(&older), &ours), Action::Upgrade);
        assert_eq!(decide(Some(&same), &ours), Action::Repair);
        assert_eq!(
            decide(Some(&newer), &ours),
            Action::Downgrade {
                installed: "1.1.0".into()
            }
        );
    }

    #[test]
    fn unparsable_version_is_upgrade() {
        let found = find_installed(&installed_with("not-a-version")).unwrap();
        assert_eq!(found.version, None);
        assert_eq!(
            decide(Some(&found), &Version::new(1, 0, 0)),
            Action::Upgrade
        );
        let sys = FakeSys::new();
        sys.reg_write_str(ids::UNINSTALL_KEY, "InstallLocation", "C:\\U\\ArcFall")
            .unwrap();
        let no_version = find_installed(&sys).unwrap();
        assert_eq!(no_version.version, None);
        assert_eq!(
            decide(Some(&no_version), &Version::new(1, 0, 0)),
            Action::Upgrade
        );
    }
}
