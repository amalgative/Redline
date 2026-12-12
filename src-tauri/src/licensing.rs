// ⚠ VENDORED from amalgative-support/licence/rust/licensing.rs - DO NOT EDIT HERE.
//! Consent storage — `license.json` in the OS config directory.
//!
//! Deliberately the same shape as `settings_load` / `settings_save`, which live
//! beside this in `commands/mod.rs`, so the two cannot drift in how they resolve
//! a path or create a directory.
//!
//! ⚠ **A SEPARATE FILE, not a section of `settings.json`.** That file is written
//! as a diff against shipped defaults and re-read on window focus, so an
//! acceptance record kept there would be stripped by the diff and wiped by a
//! reset-to-defaults. See `spec.md` D3.
//!
//! ⚠ **No `license_verify` here.** The beta issues no keys, so the entitlement
//! half of the module — ed25519, the key parser, the tier read-out — is a GA
//! deliverable (`spec.md` §0.1). Nothing in this file depends on it, and adding
//! it later touches nothing that exists here.

use std::path::PathBuf;
use tauri::{AppHandle, Manager};

fn license_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("license.json"))
}

/// Load `license.json`, or None if it does not exist yet.
///
/// ⚠ Returns the raw string; parsing and validation belong in `core/state.ts`,
/// which fails safe to "not accepted" on anything malformed. A Rust-side parse
/// would be a second implementation of that rule.
#[tauri::command]
pub fn license_load(app: AppHandle) -> Result<Option<String>, String> {
    let path = license_file(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    std::fs::read_to_string(&path).map(Some).map_err(|e| e.to_string())
}

/// Persist `license.json` to the OS config dir.
///
/// ⚠ **Written atomically — temp file then rename — which is where this DIVERGES
/// from `settings_save`'s plain write.** The two files have different failure
/// costs: a torn `settings.json` loses preferences a user can re-set, while a
/// torn `license.json` loses the record that somebody agreed to the terms, which
/// is the one thing here worth keeping. Rename within a directory is atomic on
/// every platform this ships to.
///
/// ⚠ If `settings_save` ever gains atomic writes, it should use this shape
/// rather than this one drifting back.
#[tauri::command]
pub fn license_save(app: AppHandle, json: String) -> Result<(), String> {
    let path = license_file(&app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

/// Where `license.json` lives — shown in Settings so a support conversation can
/// say "open this file" instead of "it depends on your operating system".
#[tauri::command]
pub fn license_path(app: AppHandle) -> Result<String, String> {
    Ok(license_file(&app)?.to_string_lossy().into_owned())
}

/// Best-effort OS user name, used only to PRE-FILL the optional name field.
///
/// ⚠ Pre-fill, never a record: what lands in `license.json` is whatever the user
/// leaves in the box, and leaving it blank is one click.
#[tauri::command]
pub fn license_os_user() -> Option<String> {
    std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .ok()
        .filter(|s| !s.trim().is_empty())
}

/// Close the application — Decline, or Quit from the expiry screen.
#[tauri::command]
pub fn license_quit(app: AppHandle) {
    app.exit(0);
}

/// Hand a URL to the desktop's default handler.
///
/// ⚠⚠ **The scheme is checked against an allow-list before the URL goes
/// anywhere near a process.** On Windows this ends at `cmd /C start`, and a URL
/// is a string that arrives from a data file — the agreement's own contact
/// address, a download link, a Ko-fi URL. Restricting to http/https/mailto means
/// no `file:` walk of the disk and nothing that could be read as a command,
/// whatever a future caller passes.
///
/// Deliberately no `tauri-plugin-opener`: three lines of `std::process` avoid
/// adding a dependency and a capability to three applications.
#[tauri::command]
pub fn license_open_external(url: String) -> Result<(), String> {
    let ok = ["https://", "http://", "mailto:"].iter().any(|p| url.starts_with(p));
    if !ok {
        return Err(format!("refusing to open a {} URL", url.split(':').next().unwrap_or("blank")));
    }
    #[cfg(target_os = "linux")]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(&url);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(&url);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("cmd");
        // The empty "" is the window TITLE argument; without it `start` treats a
        // quoted URL as the title and opens nothing.
        c.args(["/C", "start", "", &url]);
        c
    };
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}
