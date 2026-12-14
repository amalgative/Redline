use std::path::PathBuf;

use tauri::{AppHandle, Manager};

fn settings_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("settings.json"))
}

/// Load the persisted settings template JSON, or None if it doesn't exist yet.
#[tauri::command]
pub fn settings_load(app: AppHandle) -> Result<Option<String>, String> {
    let path = settings_file(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    std::fs::read_to_string(&path).map(Some).map_err(|e| e.to_string())
}

/// Persist the settings template JSON to the OS config dir.
#[tauri::command]
pub fn settings_save(app: AppHandle, json: String) -> Result<(), String> {
    let path = settings_file(&app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, json).map_err(|e| e.to_string())
}

fn secrets_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("secrets.json"))
}

// ── Secrets — write-only from TypeScript (spec_hard §H1.6 gate 5) ────────────
//
// ⚠⚠ **There is deliberately NO command that returns a key**, and the pair that
// used to (`secrets_load` handing the whole map to the webview, `secrets_save`
// taking it back) is GONE. §H1.6 gate 5 asks that *"the key string never
// appears in a webview-reachable object"*, and it could not hold while
// TypeScript owned the map: `state/secretsStore` held `provider → key` and
// `App.tsx` round-tripped it on every change.
//
// ⚠ §H1.2 is what made closing it cheap. The webview no longer NEEDS a key for
// anything — `ai/mod.rs` reads `secrets.json` here and attaches the credential
// itself — so TypeScript can write one and never read one back. What it gets
// instead is a list of provider NAMES that have a key, which is all a settings
// panel needs to render "configured" against a provider.
//
// The value still passes through the webview once, in the `<input>` the user
// types into. That is irreducible: something has to accept the keystrokes. What
// changes is that it is never stored, never re-read, and never survives the
// save.

/// The parsed `secrets.json` object, or an empty map when there is none.
fn read_secrets(app: &AppHandle) -> Result<serde_json::Map<String, serde_json::Value>, String> {
    let path = secrets_file(app)?;
    if !path.exists() {
        return Ok(serde_json::Map::new());
    }
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    if text.trim().is_empty() {
        return Ok(serde_json::Map::new());
    }
    match serde_json::from_str::<serde_json::Value>(&text) {
        Ok(serde_json::Value::Object(m)) => Ok(m),
        // ⚠ A corrupt secrets file must not wedge Settings. Treated as empty so
        // the user can set a key again — the alternative is an error they can
        // only fix by finding the file themselves.
        _ => Ok(serde_json::Map::new()),
    }
}

fn write_secrets(
    app: &AppHandle,
    map: &serde_json::Map<String, serde_json::Value>,
) -> Result<(), String> {
    let path = secrets_file(app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(map).map_err(|e| e.to_string())?;
    std::fs::write(&path, json).map_err(|e| e.to_string())
}

/// Set one provider's key, or REMOVE it when the key is blank.
///
/// ⚠ Blank clears rather than storing `""`. An empty string is not a key, and a
/// stored one is indistinguishable from a real entry in any check that only
/// asks whether the field exists.
pub fn upsert_secret(
    map: &mut serde_json::Map<String, serde_json::Value>,
    provider: &str,
    key: &str,
) {
    if key.trim().is_empty() {
        map.remove(provider);
    } else {
        map.insert(provider.to_string(), serde_json::Value::String(key.trim().to_string()));
    }
}

/// The provider names that have a usable key. **Names only, never values.**
pub fn present_providers(map: &serde_json::Map<String, serde_json::Value>) -> Vec<String> {
    let mut out: Vec<String> = map
        .iter()
        .filter(|(_, v)| v.as_str().map(|s| !s.trim().is_empty()).unwrap_or(false))
        .map(|(k, _)| k.clone())
        .collect();
    out.sort();
    out
}

/// Store one provider's API key. A blank key clears it.
#[tauri::command]
pub fn secret_set(app: AppHandle, provider: String, key: String) -> Result<(), String> {
    let mut map = read_secrets(&app)?;
    upsert_secret(&mut map, &provider, &key);
    write_secrets(&app, &map)
}

/// Forget one provider's API key.
#[tauri::command]
pub fn secret_clear(app: AppHandle, provider: String) -> Result<(), String> {
    let mut map = read_secrets(&app)?;
    map.remove(&provider);
    write_secrets(&app, &map)
}

/// Which providers have a key configured. ⚠ Names, never values.
#[tauri::command]
pub fn secret_providers(app: AppHandle) -> Result<Vec<String>, String> {
    Ok(present_providers(&read_secrets(&app)?))
}

fn profiles_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("profiles.json"))
}

/// Load saved workspace profiles (named settings snapshots), or None if unset.
#[tauri::command]
pub fn profiles_load(app: AppHandle) -> Result<Option<String>, String> {
    let path = profiles_file(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    std::fs::read_to_string(&path).map(Some).map_err(|e| e.to_string())
}

/// The auto-discovery directory for `.amedprofile` workspace views —
/// `Feature_list.md:18`, *"auto-discovers user-defined config files in
/// `~/.config/`"*.
///
/// ⚠⚠ **`app_config_dir()`, exactly as every other preference file here resolves
/// it.** On Linux that IS `~/.config/<identifier>/`; on macOS and Windows it is
/// that platform's equivalent. Composing `~/.config` in TypeScript would be a
/// second path convention that is wrong on two of the three platforms this
/// ships to, and would put the app's files outside its own directory.
///
/// ⚠ `create` is the caller's decision rather than this function's. Discovery
/// passes **false** — scanning must not create a directory on every launch — and
/// the Creator's export passes **true**, because it is about to write into it.
/// `create_dir_all`, not `make_dir`: the app config dir itself may not exist yet
/// on a first run that has never saved a setting.
#[tauri::command]
pub fn profiles_dir(app: AppHandle, create: bool) -> Result<String, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("profiles");
    if create {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(dir.to_string_lossy().into_owned())
}

/// Persist workspace profiles to the OS config dir.
#[tauri::command]
pub fn profiles_save(app: AppHandle, json: String) -> Result<(), String> {
    let path = profiles_file(&app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, json).map_err(|e| e.to_string())
}

fn recent_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("recent.json"))
}

/// Load the Open Recent list (recently-opened documents), or None if unset.
#[tauri::command]
pub fn recent_load(app: AppHandle) -> Result<Option<String>, String> {
    let path = recent_file(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    std::fs::read_to_string(&path).map(Some).map_err(|e| e.to_string())
}

/// Persist the Open Recent list to the OS config dir.
#[tauri::command]
pub fn recent_save(app: AppHandle, json: String) -> Result<(), String> {
    let path = recent_file(&app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, json).map_err(|e| e.to_string())
}

fn session_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("session.json"))
}

/// Load the restored-on-launch session (open documents, layout), or None.
///
/// ⚠⚠ **These two did not exist until 2026-08-18, and `ipc/commands.ts` had been
/// invoking them all along.** Session restore was silently dead on the desktop:
/// the wrappers call `.catch(() => null)` and `.catch(() => undefined)`, so the
/// "command not found" error was swallowed, `sessionLoad` always resolved to
/// null, and `sessionSave` always no-oped. It worked in `npm run dev` because
/// the browser path uses localStorage, which is why nobody saw it.
///
/// ⚠ Found by porting Manage's `ipcSeam.test.ts` — nothing else can see this
/// seam, because the command name is a string on one side and an identifier on
/// the other, so tsc, cargo and vite build are all happy while it is broken.
///
/// ⚠ Its own file rather than a key inside `recent.json`, which is what
/// `ipc/commands.ts` said it would do: `recent_load`/`recent_save` take no key
/// parameter, so that plan was never achievable. A session rotates per launch
/// and a recents list does not — one file holding both would have to be written
/// on two different schedules, which is the reason `ipc/commands.ts` gives for
/// keeping them apart in the first place.
#[tauri::command]
pub fn session_load(app: AppHandle) -> Result<Option<String>, String> {
    let path = session_file(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    std::fs::read_to_string(&path).map(Some).map_err(|e| e.to_string())
}

/// Persist the session to the OS config dir.
#[tauri::command]
pub fn session_save(app: AppHandle, json: String) -> Result<(), String> {
    let path = session_file(&app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, json).map_err(|e| e.to_string())
}

#[cfg(test)]
mod secret_tests {
    use super::{present_providers, upsert_secret};

    fn map(pairs: &[(&str, &str)]) -> serde_json::Map<String, serde_json::Value> {
        let mut m = serde_json::Map::new();
        for (k, v) in pairs {
            m.insert(k.to_string(), serde_json::Value::String(v.to_string()));
        }
        m
    }

    #[test]
    fn a_key_is_stored_under_its_provider_and_trimmed() {
        let mut m = serde_json::Map::new();
        upsert_secret(&mut m, "anthropic", "  sk-abc  ");
        assert_eq!(m.get("anthropic").and_then(|v| v.as_str()), Some("sk-abc"));
    }

    #[test]
    fn setting_a_key_replaces_rather_than_duplicates() {
        let mut m = map(&[("anthropic", "sk-old")]);
        upsert_secret(&mut m, "anthropic", "sk-new");
        assert_eq!(m.len(), 1);
        assert_eq!(m.get("anthropic").and_then(|v| v.as_str()), Some("sk-new"));
    }

    #[test]
    fn a_blank_key_clears_rather_than_storing_an_empty_string() {
        // ⚠ An empty string is not a key, and a stored one is indistinguishable
        // from a real entry to any check that only asks whether the field
        // exists. Clearing is the only reading that cannot mislead.
        let mut m = map(&[("anthropic", "sk-abc")]);
        upsert_secret(&mut m, "anthropic", "   ");
        assert!(!m.contains_key("anthropic"));
        upsert_secret(&mut m, "openai", "");
        assert!(!m.contains_key("openai"));
    }

    #[test]
    fn setting_one_provider_leaves_the_others_alone() {
        // The whole map used to be rewritten from TypeScript; a per-provider
        // write that dropped its neighbours would lose keys silently.
        let mut m = map(&[("anthropic", "sk-a"), ("openai", "sk-o")]);
        upsert_secret(&mut m, "gemini", "sk-g");
        assert_eq!(present_providers(&m), vec!["anthropic", "gemini", "openai"]);
    }

    #[test]
    fn present_providers_returns_names_and_never_a_value() {
        // ⚠ §H1.6 gate 5. This is the only secrets read TypeScript has, so if a
        // value could reach it the whole change is undone.
        let m = map(&[("anthropic", "sk-SECRET-abc"), ("openai", "sk-SECRET-xyz")]);
        let names = present_providers(&m);
        assert_eq!(names, vec!["anthropic", "openai"]);
        for n in &names {
            assert!(!n.contains("SECRET"), "a key value leaked into the presence list: {n}");
        }
    }

    #[test]
    fn an_empty_or_non_string_entry_does_not_count_as_present() {
        let mut m = map(&[("anthropic", ""), ("openai", "   ")]);
        m.insert("gemini".into(), serde_json::Value::Null);
        m.insert("custom".into(), serde_json::json!({ "nested": "sk-x" }));
        assert!(present_providers(&m).is_empty(), "a blank or malformed entry read as configured");
    }

    #[test]
    fn presence_is_sorted_so_the_ui_does_not_reorder_between_reads() {
        let m = map(&[("openai", "k"), ("anthropic", "k"), ("gemini", "k")]);
        assert_eq!(present_providers(&m), vec!["anthropic", "gemini", "openai"]);
    }
}
