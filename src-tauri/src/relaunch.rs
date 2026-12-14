//! Clean macOS post-update relaunch via LaunchServices (`open -n`).
//!
//! `tauri-plugin-process`'s `relaunch()` spawns `Contents/MacOS/<exe>` directly
//! via `Command::new` and exits immediately. On macOS that bypasses LaunchServices
//! while the exiting instance's WebKit XPC helpers are still shutting down, which
//! can leave a newly replaced `.app` bundle on a blank white window until the app
//! is manually quit and reopened.
//!
//! Spawning `/bin/sh` with positional args to wait briefly for the exiting PID
//! and then `exec open -n <bundle.app>` launches the updated bundle cleanly
//! through LaunchServices as a detached session after the old process is gone.

#[cfg(any(target_os = "macos", test))]
use std::ffi::OsString;
#[cfg(any(target_os = "macos", test))]
use std::path::{Path, PathBuf};
use tauri::AppHandle;
#[cfg(target_os = "macos")]
use tauri::Manager;

/// Shell snippet passed to `/bin/sh -c` with `$1 = <pid>` and `$2 = <bundle.app>`.
#[cfg(any(target_os = "macos", test))]
const MACOS_RELAUNCH_SH: &str =
    "pid=\"$1\"; app=\"$2\"; i=0; while kill -0 \"$pid\" 2>/dev/null && [ \"$i\" -lt 100 ]; do sleep 0.05; i=$((i+1)); done; exec open -n \"$app\"";

/// Locate `<App>.app` from an executable path `<App>.app/Contents/MacOS/<bin>`.
///
/// Returns `None` outside an `.app` bundle (for example dev builds under `target/`).
#[cfg(any(target_os = "macos", test))]
pub fn app_bundle_path(exe: &Path) -> Option<PathBuf> {
    let macos_dir = exe.parent()?;
    if macos_dir.file_name().and_then(|s| s.to_str()) != Some("MacOS") {
        return None;
    }
    let contents_dir = macos_dir.parent()?;
    if contents_dir.file_name().and_then(|s| s.to_str()) != Some("Contents") {
        return None;
    }
    let bundle_dir = contents_dir.parent()?;
    let is_app = bundle_dir
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("app"));
    if is_app {
        Some(bundle_dir.to_path_buf())
    } else {
        None
    }
}

/// Build the `/bin/sh` argument vector for waiting on `pid` then running `open -n <bundle>`.
#[cfg(any(target_os = "macos", test))]
pub fn macos_relaunch_sh_args(pid: u32, bundle: &Path) -> Vec<OsString> {
    vec![
        OsString::from("-c"),
        OsString::from(MACOS_RELAUNCH_SH),
        OsString::from("--"),
        OsString::from(pid.to_string()),
        bundle.as_os_str().to_os_string(),
    ]
}

/// Relaunch the running bundle after an in-app update.
///
/// On macOS inside an `.app` bundle, waits for this process to exit and reopens
/// via LaunchServices (`open -n`); everywhere else falls back to Tauri's standard
/// `request_restart()`.
#[tauri::command]
pub fn relaunch_macos_app(app: AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        // Use Tauri's startup-captured path because `pending.install()` already
        // moved the old `.app` bundle aside and put the updated `.app` here.
        if let Ok(exe) = tauri::process::current_binary(&app.env()) {
            if let Some(bundle) = app_bundle_path(&exe) {
                let args = macos_relaunch_sh_args(std::process::id(), &bundle);
                std::process::Command::new("/bin/sh")
                    .args(args)
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .spawn()
                    .map_err(|e| format!("failed to spawn macOS relaunch helper: {e}"))?;
                app.exit(0);
                return Ok(());
            }
        }
    }
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_app_bundle_for_applications_install() {
        let exe = Path::new("/Applications/Amalgative Redline.app/Contents/MacOS/amalgative-redline");
        assert_eq!(
            app_bundle_path(exe),
            Some(PathBuf::from("/Applications/Amalgative Redline.app"))
        );
    }

    #[test]
    fn finds_app_bundle_for_user_applications_install() {
        let exe =
            Path::new("/Users/me/Applications/Amalgative Redline.app/Contents/MacOS/amalgative-redline");
        assert_eq!(
            app_bundle_path(exe),
            Some(PathBuf::from("/Users/me/Applications/Amalgative Redline.app"))
        );
    }

    #[test]
    fn returns_none_for_dev_and_non_bundle_binaries() {
        assert_eq!(
            app_bundle_path(Path::new("/Users/me/Dev/src-tauri/target/debug/amalgative-redline")),
            None
        );
        assert_eq!(app_bundle_path(Path::new("/usr/local/bin/amalgative-redline")), None);
        assert_eq!(
            app_bundle_path(Path::new("/Applications/Folder/Contents/MacOS/amalgative-redline")),
            None
        );
    }

    #[test]
    fn sh_args_pass_pid_and_spaced_bundle_positionally() {
        let bundle = Path::new("/Applications/Amalgative Redline.app");
        let args = macos_relaunch_sh_args(4242, bundle);
        assert_eq!(args.len(), 5);
        assert_eq!(args[0], OsString::from("-c"));
        assert!(args[1].to_string_lossy().contains("open -n \"$app\""));
        assert_eq!(args[2], OsString::from("--"));
        assert_eq!(args[3], OsString::from("4242"));
        assert_eq!(args[4], OsString::from("/Applications/Amalgative Redline.app"));
    }
}
