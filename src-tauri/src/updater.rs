// ⚠ VENDORED from amalgative-support/updater/rust/updater.rs - DO NOT EDIT HERE.
//! How this build was installed — `updates.md` U3.
//!
//! ⚠⚠ **THE WHOLE RUST HALF OF THE UPDATER IS THIS ONE QUESTION**, and the
//! answer decides whether the application is allowed to replace itself. Its
//! TypeScript mirror is `selfUpdates` in `core/host.ts`; the two must agree on
//! the four values or a build offers a button that cannot work.
//!
//! ⚠ Vendored so Redline and Sequence get the same answer rather than each
//! deriving one. Before 2026-08-29 it lived inside Draft's own
//! `commands/mod.rs`, where neither peer could reach it.

/// How this build was installed — `updates.md` U3.
///
/// ⚠⚠ **An AppImage may replace itself; a `.deb`/`.rpm` must not.** A packaged
/// install is owned by `dpkg`/`rpm`, and a build that overwrote itself would
/// leave a managed install inconsistent with its own package database. Shipping
/// all three is only acceptable if the app SAYS which it is.
///
/// ⚠⚠ **`$APPIMAGE` is not a guess.** The AppImage runtime sets it to the path
/// of the `.AppImage` file before the payload starts, so its presence is the
/// runtime telling us rather than us sniffing. `$APPDIR` is set with it.
///
/// ⚠ **U3 says "detected at package time, not guessed at runtime", and this
/// deviates deliberately.** `tauri.conf.json` has `bundle.targets: "all"`, so
/// ONE compiled binary becomes the AppImage, the `.deb` and the `.rpm` — a
/// constant baked at compile time cannot differ between them, and honouring the
/// letter would mean three separate builds and a CI change. `$APPIMAGE` gives
/// the same answer without guessing. **If the three-build shape ever arrives,
/// this function is the only thing that changes.**
///
/// ⚠ `deb` and `rpm` are reported as one value: they behave identically and the
/// UI cannot act on the difference. See `InstallSource` in `updater/core/host.ts`.
#[tauri::command]
pub fn install_source() -> String {
    classify_install(
        std::env::consts::OS,
        std::env::var_os("APPIMAGE").is_some(),
        std::env::current_exe().ok().as_deref().map(|p| p.to_string_lossy().into_owned()),
    )
}

/// The decision, split from the reading so a test can reach it.
///
/// ⚠ Same split the TypeScript side makes for the same reason: `install_source`
/// touches the process environment and cannot be exercised, while THIS is the
/// part that can be wrong. `selfUpdates` in `updater/core/host.ts` is its mirror.
///
/// ⚠⚠ **`os` is `std::env::consts::OS`, passed in** so all three platforms'
/// answers are testable on any one machine. Windows and macOS self-update since
/// 2026-09-14 (owner's call); see `InstallSource` in `core/host.ts`.
pub fn classify_install(os: &str, appimage_env_set: bool, exe: Option<String>) -> String {
    // ⚠ Unknown rather than a guess when the path cannot be read at all — the
    // caller withholds the update button for `unknown`, the safe direction.
    match os {
        "windows" => {
            let Some(path) = exe else {
                return "unknown".to_string();
            };
            // ⚠ A dev build runs from the project's `target\` tree; anything else was
            // put there by the NSIS or MSI installer, which the updater re-runs.
            let p = path.replace('/', "\\").to_ascii_lowercase();
            if p.contains("\\target\\debug\\") || p.contains("\\target\\release\\") {
                "dev".to_string()
            } else {
                "windows-installer".to_string()
            }
        }
        "macos" => {
            let Some(path) = exe else {
                return "unknown".to_string();
            };
            if path.contains("/target/") {
                return "dev".to_string();
            }
            if !path.contains(".app/Contents/MacOS/") {
                return "unknown".to_string();
            }
            // ⚠⚠ Read-only places a `.app` cannot be replaced from: a mounted disk
            // image, and macOS's App Translocation (a quarantined app that was never
            // moved runs from a random read-only path). `unknown` withholds the
            // button; the user moves it to Applications.
            if path.starts_with("/Volumes/") || path.contains("/AppTranslocation/") {
                "unknown".to_string()
            } else {
                "macos-app".to_string()
            }
        }
        _ => {
            if appimage_env_set {
                return "appimage".to_string();
            }
            let Some(path) = exe else {
                return "unknown".to_string();
            };
            // A packaged install lands under a system prefix; a dev build lives in the
            // project's own `target/` directory.
            if path.starts_with("/usr/") || path.starts_with("/opt/") {
                "package".to_string()
            } else {
                "dev".to_string()
            }
        }
    }
}

#[cfg(test)]
mod install_source_tests {
    use super::*;

    /// ⚠⚠ `updates.md` U3. An AppImage may replace itself; a `.deb`/`.rpm` is
    /// owned by the package manager and must not. Getting this backwards ships
    /// a button that corrupts a managed install.
    #[test]
    fn the_appimage_runtime_wins_over_any_path() {
        // ⚠ $APPIMAGE is set by the AppImage runtime to the .AppImage's own
        // path, and the payload runs from an extracted mount — so the exe path
        // looks like nothing in particular and MUST NOT be consulted first.
        assert_eq!(classify_install("linux", true, Some("/tmp/.mount_Amalg7x/usr/bin/app".into())), "appimage");
        assert_eq!(classify_install("linux", true, None), "appimage");
    }

    #[test]
    fn a_system_prefix_is_a_package_install() {
        for exe in ["/usr/bin/amalgative-draft", "/usr/local/bin/amalgative-draft", "/opt/amalgative/draft"] {
            assert_eq!(classify_install("linux", false, Some(exe.into())), "package", "{exe}");
        }
    }

    #[test]
    fn a_build_tree_is_dev() {
        let exe = "/home/me/Dev/Amalgative Draft/src-tauri/target/debug/amalgative-draft";
        assert_eq!(classify_install("linux", false, Some(exe.into())), "dev");
    }

    /// ⚠⚠ The safe default. `unknown` withholds the update button on the
    /// TypeScript side; anything else here would offer one on a machine whose
    /// install we could not identify.
    #[test]
    fn an_unreadable_path_is_unknown_rather_than_a_guess() {
        assert_eq!(classify_install("linux", false, None), "unknown");
    }

    /// ⚠ Every value this returns must be one the TypeScript union accepts.
    /// `ipc/commands.ts` narrows and maps anything else to `unknown`, so a new
    /// value here degrades safely — but it would degrade SILENTLY, so pin them.
    /// ⚠⚠ Windows self-updates since 2026-09-14: an installed build (NSIS per-user
    /// or per-machine, or MSI) is `windows-installer`; only the build tree is `dev`.
    #[test]
    fn windows_installed_builds_self_update_and_the_build_tree_does_not() {
        for exe in [
            r"C:\Users\me\AppData\Local\Amalgative Redline\amalgative-redline.exe",
            r"C:\Program Files\Amalgative Redline\amalgative-redline.exe",
        ] {
            assert_eq!(classify_install("windows", false, Some(exe.into())), "windows-installer", "{exe}");
        }
        assert_eq!(classify_install("windows", false, Some(r"D:\a\repo\src-tauri\target\release\app.exe".into())), "dev");
        assert_eq!(classify_install("windows", false, Some(r"C:\dev\app\src-tauri\target\debug\app.exe".into())), "dev");
        assert_eq!(classify_install("windows", false, None), "unknown");
        // ⚠ $APPIMAGE means nothing on Windows.
        assert_eq!(classify_install("windows", true, Some(r"C:\Program Files\X\x.exe".into())), "windows-installer");
    }

    /// ⚠⚠ macOS self-updates since 2026-09-14 — but only a `.app` it can replace.
    #[test]
    fn macos_a_writable_app_bundle_self_updates_and_read_only_places_do_not() {
        assert_eq!(classify_install("macos", false, Some("/Applications/Amalgative Redline.app/Contents/MacOS/amalgative-redline".into())), "macos-app");
        assert_eq!(classify_install("macos", false, Some("/Users/me/Applications/X.app/Contents/MacOS/x".into())), "macos-app");
        assert_eq!(classify_install("macos", false, Some("/Volumes/Amalgative Redline/X.app/Contents/MacOS/x".into())), "unknown", "a mounted .dmg");
        assert_eq!(classify_install("macos", false, Some("/private/var/folders/ab/T/AppTranslocation/1234/d/X.app/Contents/MacOS/x".into())), "unknown", "translocated");
        assert_eq!(classify_install("macos", false, Some("/Users/me/dev/app/src-tauri/target/debug/app".into())), "dev");
        assert_eq!(classify_install("macos", false, Some("/usr/local/bin/x".into())), "unknown", "not a bundle");
        assert_eq!(classify_install("macos", false, None), "unknown");
    }

    #[test]
    fn every_value_is_one_the_typescript_union_knows() {
        let all = [
            classify_install("linux", true, None),
            classify_install("linux", false, Some("/usr/bin/x".into())),
            classify_install("linux", false, Some("/home/x/target/debug/x".into())),
            classify_install("linux", false, None),
            classify_install("windows", false, Some(r"C:\Program Files\X\x.exe".into())),
            classify_install("macos", false, Some("/Applications/X.app/Contents/MacOS/x".into())),
        ];
        for v in all {
            assert!(
                ["appimage", "windows-installer", "macos-app", "package", "dev", "unknown"].contains(&v.as_str()),
                "{v} is not in InstallSource"
            );
        }
    }
}
