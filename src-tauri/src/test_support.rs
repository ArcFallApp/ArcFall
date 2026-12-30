//! Helpers shared by unit tests.

use std::ops::Deref;
use std::path::{Path, PathBuf};

/// A fresh folder under the system temp folder, removed with everything in it when dropped
/// (also when the test panics), so test runs leave nothing behind.
pub struct TestDir(PathBuf);

impl TestDir {
    /// Creates `<temp>/<prefix>-<uuid>`.
    pub fn new(prefix: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}

impl Deref for TestDir {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.0
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_folder_exists_while_held_and_is_gone_after_drop() {
        let dir = TestDir::new("arcfall-test-support");
        std::fs::write(dir.join("f.txt"), "x").unwrap();
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        let path = dir.to_path_buf();
        assert!(path.join("f.txt").is_file());
        drop(dir);
        assert!(!path.exists());
    }
}
