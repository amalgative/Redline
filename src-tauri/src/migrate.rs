//! One-time config-directory migration for the Editor → Redline rename.
//!
//! ## Why this exists
//!
//! Tauri derives `app_config_dir()` from `tauri.conf.json`'s `identifier`.
//! Renaming `com.amalgative.editor` → `com.amalgative.redline` therefore points
//! the app at a **fresh, empty directory** and orphans everything the old one
//! held. Six call sites read that directory:
//!
//! - `licensing.rs` — the beta licence acceptance record
//! - `ai/mod.rs` — `settings.json` **and `secrets.json`, the tester's own API keys**
//! - `commands/mod.rs` — settings, sessions, profiles, recent files
//!
//! ⚠⚠ Testers are already re-accepting the agreement because the EULA hash
//! moved, so that disruption is paid for. **Settings, profiles and API keys are
//! not**, and nothing about a rename makes their loss visible — the app would
//! simply start up looking factory-fresh with no explanation and no way back.
//! That is the failure this module exists to prevent.
//!
//! ## The rules, and why each one is the safe direction
//!
//! 1. **COPY, never move.** If this migration is wrong, or the user goes back to
//!    an older build, the old directory is still there. Moving would make the
//!    new copy the only copy, and a bug would then be unrecoverable.
//! 2. **Only when the destination does not exist.** If the user has already run
//!    a Redline build, their new data is NEWER than anything in the old
//!    directory. Copying over it would silently restore stale settings.
//! 3. **Never overwrite an existing file**, even inside a destination that this
//!    function created. Belt and braces for (2).
//! 4. **A failure must not block startup.** The app is still usable without its
//!    old settings; refusing to launch over a failed copy would turn a
//!    recoverable annoyance into a dead application.
//! 5. **Idempotent.** Running twice is a no-op, because of (2).
//!
//! ⚠ The old directory is found as a SIBLING of the new one rather than by
//! rebuilding a platform path: the identifier is the last path component on
//! every platform Tauri supports (`~/.config/<id>`, `~/Library/Application
//! Support/<id>`, `%APPDATA%\<id>`), so `parent().join(OLD)` is correct
//! everywhere and hard-coding three platform layouts would not be.

use std::fs;
use std::path::{Path, PathBuf};

/// The identifier this app shipped under before the Redline rename.
pub const OLD_IDENTIFIER: &str = "com.amalgative.editor";

/// What a migration attempt did, so the caller can log something true.
#[derive(Debug, PartialEq, Eq)]
pub enum Migration {
    /// The destination already existed — the user has run this build before.
    AlreadyMigrated,
    /// Nothing to migrate: no directory under the old identifier.
    NothingToMigrate,
    /// Copied `files` files (recursively) from the old directory.
    Migrated { files: usize },
}

/// Sibling directory under {OLD_IDENTIFIER}, or None if `new` has no parent.
pub fn old_dir_beside(new: &Path) -> Option<PathBuf> {
    new.parent().map(|p| p.join(OLD_IDENTIFIER))
}

/// Copy `old` → `new` once, under the rules in the module docs.
pub fn migrate_config_dir(old: &Path, new: &Path) -> Result<Migration, String> {
    // Rule 2 — the destination wins if it exists at all.
    if new.exists() {
        return Ok(Migration::AlreadyMigrated);
    }
    if !old.is_dir() {
        return Ok(Migration::NothingToMigrate);
    }
    let mut files = 0usize;
    copy_tree(old, new, &mut files)?;
    Ok(Migration::Migrated { files })
}

/// Recursive copy that refuses to clobber. Symlinks are followed only as far as
/// `fs::copy` does — a link to a file copies its contents, a link to a
/// directory is not walked, which keeps a cycle from hanging startup.
fn copy_tree(from: &Path, to: &Path, files: &mut usize) -> Result<(), String> {
    fs::create_dir_all(to).map_err(|e| format!("create {}: {e}", to.display()))?;
    for entry in fs::read_dir(from).map_err(|e| format!("read {}: {e}", from.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let src = entry.path();
        let dst = to.join(entry.file_name());
        // Rule 3 — never overwrite.
        if dst.exists() {
            continue;
        }
        let ty = entry.file_type().map_err(|e| e.to_string())?;
        if ty.is_dir() {
            copy_tree(&src, &dst, files)?;
        } else if ty.is_file() {
            fs::copy(&src, &dst).map_err(|e| format!("copy {}: {e}", src.display()))?;
            *files += 1;
        }
        // Anything else (symlink, socket, device) is skipped deliberately: a
        // config directory has no business containing one, and following it
        // blindly is how a copy escapes the tree it was told to copy.
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static N: AtomicUsize = AtomicUsize::new(0);

    /// A scratch directory unique to this test run. Deliberately not a crate
    /// dependency — `tempfile` is not in Cargo.toml and adding one for six
    /// tests is a worse trade than four lines here.
    fn scratch(tag: &str) -> PathBuf {
        let n = N.fetch_add(1, Ordering::SeqCst);
        let p = std::env::temp_dir().join(format!("amed-migrate-{tag}-{}-{n}", std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    fn write(p: &Path, rel: &str, body: &str) {
        let f = p.join(rel);
        fs::create_dir_all(f.parent().unwrap()).unwrap();
        fs::write(f, body).unwrap();
    }

    #[test]
    fn copies_settings_secrets_and_nested_files() {
        let root = scratch("copy");
        let old = root.join(OLD_IDENTIFIER);
        let new = root.join("com.amalgative.redline");
        write(&old, "settings.json", "{\"a\":1}");
        write(&old, "secrets.json", "{\"key\":\"sk-test\"}");
        write(&old, "profiles/one.json", "{}");

        assert_eq!(migrate_config_dir(&old, &new).unwrap(), Migration::Migrated { files: 3 });
        assert_eq!(fs::read_to_string(new.join("settings.json")).unwrap(), "{\"a\":1}");
        // ⚠ The one that matters most: a tester's own API keys.
        assert_eq!(fs::read_to_string(new.join("secrets.json")).unwrap(), "{\"key\":\"sk-test\"}");
        assert!(new.join("profiles/one.json").is_file(), "nested directories must come across");
    }

    #[test]
    fn the_old_directory_is_left_intact() {
        // COPY, not move. A downgrade, or a bug in this function, must still
        // leave the user's real data where it was.
        let root = scratch("intact");
        let old = root.join(OLD_IDENTIFIER);
        let new = root.join("com.amalgative.redline");
        write(&old, "settings.json", "original");

        migrate_config_dir(&old, &new).unwrap();
        assert_eq!(fs::read_to_string(old.join("settings.json")).unwrap(), "original");
    }

    #[test]
    fn an_existing_destination_is_never_touched() {
        // The user has already run a Redline build; their data is NEWER than
        // anything under the old identifier. Copying over it would silently
        // restore stale settings.
        let root = scratch("exists");
        let old = root.join(OLD_IDENTIFIER);
        let new = root.join("com.amalgative.redline");
        write(&old, "settings.json", "stale");
        write(&new, "settings.json", "current");

        assert_eq!(migrate_config_dir(&old, &new).unwrap(), Migration::AlreadyMigrated);
        assert_eq!(fs::read_to_string(new.join("settings.json")).unwrap(), "current");
    }

    #[test]
    fn a_fresh_install_migrates_nothing_and_does_not_error() {
        let root = scratch("fresh");
        let old = root.join(OLD_IDENTIFIER);
        let new = root.join("com.amalgative.redline");
        assert_eq!(migrate_config_dir(&old, &new).unwrap(), Migration::NothingToMigrate);
        assert!(!new.exists(), "a fresh install must not have a directory conjured for it");
    }

    #[test]
    fn running_it_twice_changes_nothing() {
        let root = scratch("twice");
        let old = root.join(OLD_IDENTIFIER);
        let new = root.join("com.amalgative.redline");
        write(&old, "settings.json", "v1");

        assert_eq!(migrate_config_dir(&old, &new).unwrap(), Migration::Migrated { files: 1 });
        // Simulate the user editing settings in the new build, then relaunching.
        fs::write(new.join("settings.json"), "v2").unwrap();
        assert_eq!(migrate_config_dir(&old, &new).unwrap(), Migration::AlreadyMigrated);
        assert_eq!(
            fs::read_to_string(new.join("settings.json")).unwrap(),
            "v2",
            "a second run must not restore the old file over the user's edit",
        );
    }

    #[test]
    fn the_old_directory_is_found_as_a_sibling() {
        // The identifier is the last path component on every platform Tauri
        // supports, so this one rule replaces three platform layouts.
        let new = Path::new("/home/u/.config/com.amalgative.redline");
        assert_eq!(
            old_dir_beside(new).unwrap(),
            PathBuf::from("/home/u/.config/com.amalgative.editor"),
        );
        let mac = Path::new("/Users/u/Library/Application Support/com.amalgative.redline");
        assert_eq!(
            old_dir_beside(mac).unwrap(),
            PathBuf::from("/Users/u/Library/Application Support/com.amalgative.editor"),
        );
    }
}
