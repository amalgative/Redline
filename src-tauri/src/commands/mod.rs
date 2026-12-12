use std::path::PathBuf;

use rusqlite::params;
use tauri::ipc::Response;
use tauri::{AppHandle, Manager};

/// Read the raw bytes of a file and hand them to the webview (for pdf.js).
/// Returns an `ArrayBuffer` on the JS side (efficient, unlike a JSON number array).
#[tauri::command]
pub fn read_pdf_bytes(path: String) -> Result<Response, String> {
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    Ok(Response::new(bytes))
}

/// Open (or create) an `.amed` SQLite document and ensure the base schema exists.
/// Returns the schema version. Phase 0 stub — real tables land in Phase 1.
#[tauri::command]
pub fn amed_open(path: String) -> Result<i64, String> {
    let conn = rusqlite::Connection::open(&path).map_err(|e| e.to_string())?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT);",
    )
    .map_err(|e| e.to_string())?;

    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM schema_version", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if count == 0 {
        conn.execute("INSERT INTO schema_version (version) VALUES (?1)", params![1i64])
            .map_err(|e| e.to_string())?;
    }

    conn.query_row("SELECT version FROM schema_version LIMIT 1", [], |r| r.get(0))
        .map_err(|e| e.to_string())
}

/// Phase 0 save stub: ensure the document file exists with its schema.
#[tauri::command]
pub fn amed_save(path: String) -> Result<(), String> {
    amed_open(path)?;
    Ok(())
}

/// Save the document's markups (JSON) into the `.amed` SQLite file.
#[tauri::command]
pub fn amed_save_doc(path: String, markups: String) -> Result<(), String> {
    let conn = rusqlite::Connection::open(&path).map_err(|e| e.to_string())?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT);")
        .map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO config (key, value) VALUES ('markups', ?1)
         ON CONFLICT(key) DO UPDATE SET value = ?1",
        params![markups],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Embed the source PDF (base64) into the `.amed` — done once so the project
/// file is self-contained and openable standalone (plan.md persistence rule).
#[tauri::command]
pub fn amed_embed_pdf(path: String, pdf_base64: String) -> Result<(), String> {
    let conn = rusqlite::Connection::open(&path).map_err(|e| e.to_string())?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT);")
        .map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO config (key, value) VALUES ('pdf', ?1)
         ON CONFLICT(key) DO UPDATE SET value = ?1",
        params![pdf_base64],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Load the embedded PDF (base64) from a `.amed`, or None.
#[tauri::command]
pub fn amed_load_pdf(path: String) -> Result<Option<String>, String> {
    if !std::path::Path::new(&path).exists() {
        return Ok(None);
    }
    let conn = rusqlite::Connection::open(&path).map_err(|e| e.to_string())?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT);")
        .map_err(|e| e.to_string())?;
    match conn.query_row("SELECT value FROM config WHERE key = 'pdf'", [], |r| r.get(0)) {
        Ok(v) => Ok(Some(v)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Load the document's markups JSON, or None if the file/row doesn't exist.
#[tauri::command]
pub fn amed_load_doc(path: String) -> Result<Option<String>, String> {
    if !std::path::Path::new(&path).exists() {
        return Ok(None);
    }
    let conn = rusqlite::Connection::open(&path).map_err(|e| e.to_string())?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT);")
        .map_err(|e| e.to_string())?;
    match conn.query_row("SELECT value FROM config WHERE key = 'markups'", [], |r| r.get(0)) {
        Ok(v) => Ok(Some(v)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Save this copy's Huddle links (JSON) under the `.amed`'s `huddle` key —
/// `spec.md` §63.10's carry-back base: what this copy last agreed with each
/// Huddle on.
///
/// ⚠⚠ A key of its OWN, not a field of the markups envelope. The envelope is
/// what the unsaved and PDF-stale comparisons measure and what a saved PDF
/// embeds; a base inside it would make a carry-back look like unsaved markup
/// work, and would be ignored whenever the PDF's embedded payload wins at open.
/// ⚠ Writing it may CREATE the sidecar. That is safe: `amed_load_doc` reads
/// only the `markups` row, so a sidecar holding only this key opens as "no
/// sidecar markups" and the PDF's own payload still wins.
#[tauri::command]
pub fn amed_save_huddle(path: String, links: String) -> Result<(), String> {
    let conn = rusqlite::Connection::open(&path).map_err(|e| e.to_string())?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT);")
        .map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO config (key, value) VALUES ('huddle', ?1)
         ON CONFLICT(key) DO UPDATE SET value = ?1",
        params![links],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Load this copy's Huddle links JSON, or None if the file/row doesn't exist.
#[tauri::command]
pub fn amed_load_huddle(path: String) -> Result<Option<String>, String> {
    if !std::path::Path::new(&path).exists() {
        return Ok(None);
    }
    let conn = rusqlite::Connection::open(&path).map_err(|e| e.to_string())?;
    conn.execute_batch("CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT);")
        .map_err(|e| e.to_string())?;
    match conn.query_row("SELECT value FROM config WHERE key = 'huddle'", [], |r| r.get(0)) {
        Ok(v) => Ok(Some(v)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// A stable, filesystem-safe key for a document path.
///
/// ⚠⚠ **Both halves matter.** The basename keeps a sidecar recognisable to a
/// human poking around the data dir; the hash of the FULL path keeps two files
/// with the same name in different folders apart. Either alone is wrong: a bare
/// basename collides (`Drawings/A-101.pdf` and `Revised/A-101.pdf` would share a
/// sidecar and silently swap markups), and a bare hash makes the directory
/// unreadable.
///
/// ⚠ FNV-1a, not a cryptographic hash. This is a filename, not a security
/// boundary, and it must be reproducible from TypeScript for tests without
/// pulling a hashing dependency into the webview.
pub fn sidecar_key(pdf_path: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in pdf_path.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x1000_0000_01b3);
    }
    let stem = std::path::Path::new(pdf_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("document");
    let safe: String = stem
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .take(48)
        .collect();
    format!("{safe}-{hash:016x}")
}

/// Where a PDF's editable sidecar lives.
///
/// ## ⚠⚠⚠ IT USED TO SIT BESIDE THE PDF, AND THAT IS THE BUG
///
/// Opening `plan.pdf` created `plan.amed` next to it, and so did every Save As.
/// A user who saved once got **two files in their folder**, one of which is ours
/// and means nothing to anybody else. Reported by the owner on 2026-09-08: Save As should produce only the PDF, with its markups in it.
///
/// ▶ New sidecars go under the app data dir. The PDF stays the only thing in the
/// user's folder, and the markups are inside it anyway — `exportAnnotatedPdf`
/// embeds the editable payload, which is what `getEmbeddedMarkups` reads back.
///
/// ⚠⚠ **AN EXISTING SIBLING WINS, ALWAYS.** Anybody who has used this build has
/// `plan.amed` next to `plan.pdf` holding real work. Ignoring it would move
/// their markups out from under them on the next open — silently, because a
/// missing sidecar looks exactly like a document that never had one. So the
/// sibling is returned when it EXISTS, and only a document with no sibling gets
/// the new location. ⚠ There is no migration and deliberately so: moving a
/// user's file is not something a version bump should do behind them.
#[tauri::command]
pub fn sidecar_path(app: AppHandle, pdf_path: String) -> Result<String, String> {
    let legacy = PathBuf::from(&pdf_path).with_extension("amed");
    if legacy.exists() {
        return Ok(legacy.to_string_lossy().into_owned());
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("sidecars");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir
        .join(format!("{}.amed", sidecar_key(&pdf_path)))
        .to_string_lossy()
        .into_owned())
}

/// Hand the webview every path the OS has asked us to open, and clear the queue.
///
/// ⚠ **Taking, not reading.** Two collections of the same launch would open the
/// document twice; the webview asks once at startup and then listens for the
/// `open-with` event.
///
/// ⚠⚠ **`AppHandle`, not `tauri::State`, and the seam guard is why.**
/// `invokeArgs.test.ts` compares each Rust signature against the keys the
/// TypeScript wrapper passes, and a `State` parameter reads as an argument the
/// call is failing to supply — Tauri injects it, but the guard cannot know that
/// and reported `MISSING state`. Every other command in this file already takes
/// `AppHandle` for exactly this reason, so the convention was there to follow.
#[tauri::command]
pub fn take_pending_opens(app: AppHandle) -> Vec<String> {
    match app.try_state::<crate::openwith::PendingOpens>() {
        Some(state) => state.0.lock().map(|mut q| std::mem::take(&mut *q)).unwrap_or_default(),
        None => Vec::new(),
    }
}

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

/// Read a UTF-8 text file (used by settings import).
#[tauri::command]
pub fn read_text_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// Write a UTF-8 text file (used by settings export).
#[tauri::command]
pub fn write_text_file(path: String, contents: String) -> Result<(), String> {
    std::fs::write(&path, contents).map_err(|e| e.to_string())
}

/// APPEND to a UTF-8 text file, creating it when absent (spec §55 — the hot
/// folder's audit log).
///
/// ⚠⚠ **A real append, not read-modify-write, and the difference is the whole
/// reason this command exists beside `write_text_file`.** A daemon's audit log
/// grows for as long as the daemon runs. Rewriting the whole of it once per
/// processed file is O(n²), and — far worse — it puts every record already
/// written at risk of a crash mid-write: `fs::write` truncates first, so an
/// interruption leaves a log shorter than it was. The one thing a record of
/// unattended work must not do is lose the part that is already true.
///
/// ⚠ `create(true).append(true)` also means two writers interleave at line
/// granularity on POSIX rather than overwriting each other, which is what makes
/// the JSONL format safe if a second hot folder is ever pointed at one log.
#[tauri::command]
pub fn append_text_file(path: String, contents: String) -> Result<(), String> {
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("{path}: {e}"))?;
    f.write_all(contents.as_bytes()).map_err(|e| format!("{path}: {e}"))
}

/// Write raw bytes (base64-encoded) to a file (used by PDF save/export).
#[tauri::command]
pub fn write_file_bytes(path: String, base64_data: String) -> Result<(), String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_data.as_bytes())
        .map_err(|e| e.to_string())?;
    std::fs::write(&path, bytes).map_err(|e| e.to_string())
}

/* ── Folder panel: Explorer mode (Feature_list.md §1652-1662) ─────────────── */

/// One entry in a browsed directory.
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct DirEntryInfo {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    /// Bytes; 0 for directories.
    pub size: u64,
}

/// The metadata to describe a directory entry BY — following symlinks, with the
/// link itself as a fallback.
///
/// ⚠⚠ **`DirEntry::metadata()` does NOT follow symlinks — it is `lstat`**, and
/// the comment at the `list_dir` call site claimed the exact opposite from the
/// day it was ported (`4c30716`, 2026-08-12) until 2026-08-27.
/// What it reports for a link is the LINK: `is_dir` **false** even when the
/// target is a directory, and a `len()` that is the length of the target PATH
/// rather than the size of anything. Measured: a link to a 41-byte file reports
/// 8, and a link to a directory reports `is_dir=false`.
///
/// ⚠ Three failures came out of that one word, and only the first is cosmetic:
/// a symlinked file shows a nonsense size in the chooser; a symlinked FOLDER is
/// not navigable there; and in `list_directory` it disappears from the Explorer
/// altogether, because `is_listable` sends a non-directory through the
/// `.pdf`/`.amed` extension test, which a folder name fails. ⚠⚠ It also cost
/// this project two weeks: four symlinked fixtures listed as "32 B", read as
/// empty placeholders, and written into the handoff as a PHYSICAL block on D9 —
/// while the 185 tests they gate had been passing the whole time.
///
/// ⚠ **A BROKEN link must still list.** `fs::metadata` fails on one, so falling
/// back to the link's own metadata is deliberate rather than tidy: a dead entry
/// the user can see and delete beats one that silently is not there. Same
/// reasoning as `delete_path`'s `symlink_metadata` — report the link as itself
/// rather than as a missing target.
fn entry_metadata(entry: &std::fs::DirEntry) -> std::io::Result<std::fs::Metadata> {
    std::fs::metadata(entry.path()).or_else(|_| entry.metadata())
}

/// Is this a file the Explorer should offer to open?
///
/// Deliberately narrow: the panel exists to open DOCUMENTS, and listing every
/// file in a project folder buries three drawings under two hundred CAD
/// backups. Directories always pass, so the user can still navigate through a
/// folder that holds nothing openable.
fn is_listable(name: &str, is_dir: bool) -> bool {
    if is_dir {
        // A dot-directory is navigable but never useful here, and hiding them
        // keeps `.git` out of a repo folder the user is browsing.
        return !name.starts_with('.');
    }
    let lower = name.to_ascii_lowercase();
    (lower.ends_with(".pdf") || lower.ends_with(".amed")) && !name.starts_with('.')
}

/// Sort a listing the way a file browser does: directories first, then by name,
/// case-insensitively.
///
/// ⚠ Case-insensitive on purpose. The OS hands entries back in an order that is
/// filesystem-dependent (and on APFS, effectively arbitrary), so without this a
/// drawing set lists differently on two machines.
fn sort_entries(entries: &mut [DirEntryInfo]) {
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
}

/// List a directory's sub-folders and openable documents.
///
/// Not recursive: the panel navigates one level at a time, so a folder holding a
/// large tree costs one cheap read rather than a full walk the user never asked
/// for.
#[tauri::command]
pub fn list_directory(path: String) -> Result<Vec<DirEntryInfo>, String> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(&path).map_err(|e| e.to_string())? {
        // One unreadable entry (a permission-denied mount point, a broken
        // symlink) must not fail the whole listing.
        let Ok(entry) = entry else { continue };
        let name = entry.file_name().to_string_lossy().to_string();
        let Ok(meta) = entry_metadata(&entry) else { continue };
        let is_dir = meta.is_dir();
        if !is_listable(&name, is_dir) {
            continue;
        }
        out.push(DirEntryInfo {
            name,
            path: entry.path().to_string_lossy().to_string(),
            is_dir,
            size: if is_dir { 0 } else { meta.len() },
        });
    }
    sort_entries(&mut out);
    Ok(out)
}

/// The parent of `path`, or None at the filesystem root — so the panel can offer
/// "up" without the frontend doing path arithmetic per platform.
#[tauri::command]
pub fn parent_directory(path: String) -> Option<String> {
    std::path::Path::new(&path)
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .filter(|p| !p.is_empty())
}

/* ── The file chooser's filesystem (§13) ──────────────────────────────────────
 *
 * Ported from `amalgative_draft`, whose `FileChooser.tsx` is deliberately
 * host-agnostic: "an adapter, so this component belongs to no application".
 * What Rust owns here is the LISTING; every decision about what to SHOW is the
 * frontend's, which is what keeps those decisions testable without a window.
 *
 * ⚠⚠ **Separate from `list_directory` above, and it must stay separate.** That
 * one applies `is_listable`, which is "deliberately narrow: the panel exists to
 * open DOCUMENTS" — correct for the Explorer panel and WRONG for a chooser. A
 * chooser that hid files would hide the one the user is looking for, and in a
 * SAVE prompt it would hide the very file about to be overwritten.
 */

/// One entry in a chooser listing.
///
/// ⚠⚠ **`camelCase` ON THE WIRE, and Draft paid for this note.** serde
/// serialises a Rust field as it is spelled, so `is_dir` reached a TypeScript
/// reader expecting `isDir` as `undefined`, every entry was judged a FILE, and
/// the extension filter removed them all — a dialog listing nothing at all in a
/// directory full of folders, with no error anywhere. Tauri renames command
/// ARGUMENTS and does not touch return values, which is what hides this.
///
/// ⚠ `DirEntryInfo` above solves the same problem the other way, mapping
/// `is_dir` → `isDir` by hand in `commands.ts`. Both are fine; what is not fine
/// is assuming one convention while the other end uses the other.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryDto {
    name: String,
    path: String,
    is_dir: bool,
    /// Bytes. Meaningless for a directory, and 0 there rather than absent so the
    /// frontend never has to branch on the shape.
    size: u64,
    /// Modified time, epoch milliseconds. 0 when the platform will not say.
    modified: i64,
    /// Hidden by convention — a leading dot. Reported rather than filtered, so
    /// "show hidden files" is the frontend's choice and not a second round trip.
    hidden: bool,
}

/// List a directory, unfiltered.
///
/// ⚠ **Unreadable ENTRIES are skipped, an unreadable DIRECTORY is an error.**
/// They are different things: one file they cannot see is not worth a message,
/// and a folder they cannot open is exactly what they need told.
#[tauri::command]
pub fn list_dir(path: String) -> Result<Vec<DirEntryDto>, String> {
    let read = std::fs::read_dir(&path).map_err(|e| format!("{path}: {e}"))?;
    let mut out = Vec::new();
    for entry in read.flatten() {
        // ⚠ `entry_metadata`, NOT `entry.metadata()`. The latter is `lstat` and
        // reports the LINK — see that helper for what it cost.
        let Ok(meta) = entry_metadata(&entry) else { continue };
        let name = entry.file_name().to_string_lossy().to_string();
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        out.push(DirEntryDto {
            hidden: name.starts_with('.'),
            path: entry.path().to_string_lossy().to_string(),
            name,
            is_dir: meta.is_dir(),
            size: if meta.is_dir() { 0 } else { meta.len() },
            modified,
        });
    }
    Ok(out)
}

/// The places the chooser offers down its left-hand side.
///
/// ⚠ **Only the ones that EXIST are returned.** A sidebar offering "Pictures" to
/// somebody who has no such folder is a dead link in the one surface whose whole
/// job is getting them somewhere.
#[tauri::command]
pub fn user_places() -> Vec<(String, String)> {
    let Some(home) = std::env::var("HOME").ok().map(PathBuf::from) else {
        return Vec::new();
    };
    let mut out = vec![("Home".to_string(), home.to_string_lossy().to_string())];
    for name in ["Desktop", "Documents", "Downloads", "Pictures"] {
        let p = home.join(name);
        if p.is_dir() {
            out.push((name.to_string(), p.to_string_lossy().to_string()));
        }
    }
    out
}

/// Does this path already exist? Asked before a Save overwrites something.
#[tauri::command]
pub fn path_exists(path: String) -> bool {
    std::path::Path::new(&path).exists()
}

/// Create a directory, for the chooser's New Folder.
///
/// ⚠ **`create_dir`, not `create_dir_all`.** The chooser only ever makes ONE
/// folder inside a directory the user is looking at; the recursive form would
/// silently succeed on a typed path with a typo in the middle and leave them a
/// tree they did not ask for.
#[tauri::command]
pub fn make_dir(path: String) -> Result<(), String> {
    std::fs::create_dir(&path).map_err(|e| format!("{path}: {e}"))
}

/// Is this an existing directory? Asked before a typed path is navigated to.
#[tauri::command]
pub fn is_dir(path: String) -> bool {
    std::path::Path::new(&path).is_dir()
}

/// Rename or move a path.
///
/// ⚠ **REFUSES to overwrite.** `fs::rename` replaces the destination silently on
/// Unix, so renaming one file onto an existing one would destroy it with no
/// message at all. Overwriting is a decision the user makes at a Save prompt,
/// where they are asked.
#[tauri::command]
pub fn rename_path(from: String, to: String) -> Result<(), String> {
    if std::path::Path::new(&to).exists() {
        return Err(format!("{to} already exists"));
    }
    std::fs::rename(&from, &to).map_err(|e| format!("{from}: {e}"))
}

/// Move a path to the system TRASH.
///
/// ⚠⚠ **Recoverable, not a delete.** A mis-aimed click in a file chooser is
/// easy, and there is no undo here; the user's own file manager can put a
/// trashed file back.
///
/// ⚠ **A FAILURE IS REPORTED, never quietly downgraded to a real delete.** The
/// trash can be unavailable — a different filesystem, a stripped container, no
/// `$HOME` — and "could not trash it, so I destroyed it instead" is the single
/// worst thing this command could do. The caller says so and the file stays.
#[tauri::command]
pub fn delete_path(path: String) -> Result<(), String> {
    // `symlink_metadata` first, so a broken link reports as itself rather than
    // as a missing target.
    std::fs::symlink_metadata(&path).map_err(|e| format!("{path}: {e}"))?;
    trash::delete(&path).map_err(|e| format!("{path}: {e}"))
}

/// Create an empty file.
///
/// ⚠ **Fails if it exists**, rather than truncating: `File::create` would empty
/// a document that happened to share the name, which is the one outcome nobody
/// asking for "new file" wants.
#[tauri::command]
pub fn create_file(path: String) -> Result<(), String> {
    if std::path::Path::new(&path).exists() {
        return Err(format!("{path} already exists"));
    }
    std::fs::File::create(&path).map(|_| ()).map_err(|e| format!("{path}: {e}"))
}

#[cfg(test)]
mod chooser_fs_tests {
    use super::{append_text_file, create_file, delete_path, is_dir, make_dir, path_exists, rename_path};

    fn scratch(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("amed-chooser-{name}"));
        let _ = std::fs::remove_dir_all(&d);
        // ⚠⚠ A scratch directory that SURVIVED the removal is not a fresh one,
        // and `create_dir_all` succeeds on it anyway — so without this the tests
        // run against somebody else's leftovers and fail on their WRITES, which
        // reads as a defect in `create_file` / `make_dir` / `rename_path`.
        // Measured 2026-08-28: a `cargo test` run as root inside `editor-build`
        // left `/tmp/amed-chooser-*` owned by root, and the next ordinary run
        // failed three tests with `PermissionDenied` from inside the assertions.
        // ⚠ The removal itself stays best-effort — the dir legitimately may not
        // exist. It is the RESULT that has to be checked, not the call.
        assert!(
            !d.exists(),
            "{} survived remove_dir_all — it is probably owned by another user \
             (a root `cargo test` leaves these behind). Remove it and re-run; the \
             failures you would otherwise see are not this crate's.",
            d.display()
        );
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn rename_refuses_to_overwrite_an_existing_file() {
        // ⚠⚠ The whole reason `rename_path` is not `fs::rename`: on Unix that
        // replaces the destination SILENTLY, so this would destroy `b`.
        let d = scratch("rename");
        let a = d.join("a.pdf");
        let b = d.join("b.pdf");
        std::fs::write(&a, b"a").unwrap();
        std::fs::write(&b, b"b").unwrap();
        let err = rename_path(a.to_string_lossy().into(), b.to_string_lossy().into())
            .expect_err("renaming onto an existing file must be refused");
        assert!(err.contains("already exists"), "unhelpful refusal: {err}");
        assert_eq!(std::fs::read(&b).unwrap(), b"b", "the destination was destroyed");
        assert!(a.exists(), "the source was consumed by a refused rename");
    }

    /// §55 — the hot folder's audit log.
    #[test]
    fn append_text_file_appends_and_never_truncates() {
        let d = scratch("append");
        let f = d.join("audit.jsonl");
        // Creates when absent — a daemon's first line has no file to open.
        append_text_file(f.to_string_lossy().into(), "{\"a\":1}\n".into()).unwrap();
        append_text_file(f.to_string_lossy().into(), "{\"a\":2}\n".into()).unwrap();
        let got = std::fs::read_to_string(&f).unwrap();
        // ⚠⚠ THE ORACLE: the FIRST line must still be there. `fs::write`
        // truncates, so a read-modify-write implementation that lost its read
        // — or a crash between the two — leaves only the second, and a log
        // that quietly forgets what it already recorded is worse than none.
        assert_eq!(got, "{\"a\":1}\n{\"a\":2}\n", "the earlier record was lost");
        assert_eq!(got.lines().count(), 2);
    }

    #[test]
    fn create_file_refuses_to_truncate() {
        // `File::create` truncates; that would empty a document sharing the name.
        let d = scratch("create");
        let f = d.join("keep.pdf");
        std::fs::write(&f, b"contents").unwrap();
        assert!(create_file(f.to_string_lossy().into()).is_err());
        assert_eq!(std::fs::read(&f).unwrap(), b"contents", "an existing file was truncated");
    }

    #[test]
    fn make_dir_is_not_recursive() {
        // A typo in the middle of a typed path must fail, not build a tree.
        let d = scratch("mkdir");
        let deep = d.join("one").join("two");
        assert!(make_dir(deep.to_string_lossy().into()).is_err());
        assert!(!d.join("one").exists(), "create_dir_all semantics leaked in");
        let ok = d.join("one");
        assert!(make_dir(ok.to_string_lossy().into()).is_ok());
        assert!(is_dir(ok.to_string_lossy().into()));
    }

    #[test]
    fn delete_reports_a_missing_path_rather_than_succeeding() {
        // ⚠ A delete that quietly "succeeds" on nothing hides a wrong path.
        let d = scratch("delete");
        let gone = d.join("nope.pdf");
        assert!(!path_exists(gone.to_string_lossy().into()));
        assert!(delete_path(gone.to_string_lossy().into()).is_err());
    }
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
    fn a_blank_key_CLEARS_rather_than_storing_an_empty_string() {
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
    fn present_providers_returns_NAMES_and_never_a_value() {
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

#[cfg(test)]
mod tests {
    use super::*;

    fn e(name: &str, is_dir: bool) -> DirEntryInfo {
        DirEntryInfo { name: name.into(), path: name.into(), is_dir, size: 0 }
    }

    #[test]
    fn lists_only_documents_and_directories() {
        assert!(is_listable("A-101.pdf", false));
        assert!(is_listable("job.amed", false));
        assert!(is_listable("Drawings", true));
        // A project folder is full of these; listing them buries the drawings.
        assert!(!is_listable("notes.txt", false));
        assert!(!is_listable("plan.dwg", false));
        assert!(!is_listable(".DS_Store", false));
        assert!(!is_listable(".git", true));
    }

    #[test]
    fn extension_match_is_case_insensitive() {
        // Windows and scanner output routinely produce upper-case extensions.
        assert!(is_listable("A-101.PDF", false));
        assert!(is_listable("Job.AMED", false));
    }

    #[test]
    fn directories_sort_first_then_name_case_insensitively() {
        let mut v = vec![e("beta.pdf", false), e("Alpha", true), e("alpha.pdf", false), e("Zeta", true)];
        sort_entries(&mut v);
        let names: Vec<&str> = v.iter().map(|x| x.name.as_str()).collect();
        // ⚠ Case-insensitive: the OS order is filesystem-dependent, so without
        // this a set lists differently on two machines.
        assert_eq!(names, vec!["Alpha", "Zeta", "alpha.pdf", "beta.pdf"]);
    }

    #[test]
    fn parent_of_root_is_none() {
        assert_eq!(parent_directory("/".into()), None);
        assert_eq!(parent_directory("/Users/x/docs".into()), Some("/Users/x".into()));
    }

    #[test]
    fn listing_a_real_directory_finds_its_pdfs_and_skips_the_rest() {
        let dir = std::env::temp_dir().join("amalgative_list_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("A-101.pdf"), b"%PDF-1.4").unwrap();
        std::fs::write(dir.join("notes.txt"), b"x").unwrap();
        let got = list_directory(dir.to_string_lossy().to_string()).unwrap();
        let names: Vec<&str> = got.iter().map(|x| x.name.as_str()).collect();
        assert_eq!(names, vec!["sub", "A-101.pdf"]);
        assert_eq!(got[1].size, 8, "a file reports its real size");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ⚠⚠ **A SYMLINKED FOLDER USED TO VANISH FROM THE EXPLORER ENTIRELY.**
    /// `DirEntry::metadata()` is `lstat`, so it reported `is_dir=false`, which
    /// sent the name through `is_listable`'s `.pdf`/`.amed` test — and "drawings"
    /// is not a PDF. Not mis-sorted, not unnavigable: absent, with no error.
    /// A link to a folder of drawings is how people actually organise a job.
    #[cfg(unix)]
    #[test]
    fn a_symlinked_folder_lists_as_a_folder_and_a_symlinked_pdf_reports_its_targets_size() {
        let dir = std::env::temp_dir().join("amalgative_symlink_explorer_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("real_folder")).unwrap();
        // ⚠ DERIVED, not a literal. The first draft of this test hardcoded the
        // length and got it wrong by one — in a suite whose standing rule is
        // that a number nothing derives is a number nobody checks.
        const BODY: &[u8] = b"%PDF-1.4 and then some more bytes";
        std::fs::write(dir.join("real.pdf"), BODY).unwrap();
        std::os::unix::fs::symlink(dir.join("real_folder"), dir.join("linked_folder")).unwrap();
        std::os::unix::fs::symlink(dir.join("real.pdf"), dir.join("linked.pdf")).unwrap();

        let got = list_directory(dir.to_string_lossy().to_string()).unwrap();
        let names: Vec<&str> = got.iter().map(|x| x.name.as_str()).collect();
        // Directories first, then case-insensitive by name.
        assert_eq!(names, vec!["linked_folder", "real_folder", "linked.pdf", "real.pdf"]);

        let linked_dir = got.iter().find(|x| x.name == "linked_folder").unwrap();
        assert!(linked_dir.is_dir, "a link to a folder IS a folder to a user");

        let linked_pdf = got.iter().find(|x| x.name == "linked.pdf").unwrap();
        let real_pdf = got.iter().find(|x| x.name == "real.pdf").unwrap();
        assert_eq!(real_pdf.size, BODY.len() as u64);
        // ⚠ The assertion that catches the real defect. Under `lstat` this was
        // the LENGTH OF THE TARGET PATH — a number that varies with where the
        // temp dir happens to be, and never the size of the document.
        assert_eq!(
            linked_pdf.size, real_pdf.size,
            "a link must report the size of the DOCUMENT, not of its own path"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The chooser's listing, which is a separate command with the same trap.
    ///
    /// ⚠ `list_dir` applies no `is_listable`, so a symlinked folder was visible
    /// here — just typed as a FILE, so double-clicking it could not navigate in.
    #[cfg(unix)]
    #[test]
    fn the_choosers_listing_follows_symlinks_for_both_kind_and_size() {
        let dir = std::env::temp_dir().join("amalgative_symlink_chooser_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("real_folder")).unwrap();
        // ⚠ DERIVED, not a literal. The first draft of this test hardcoded the
        // length and got it wrong by one — in a suite whose standing rule is
        // that a number nothing derives is a number nobody checks.
        const BODY: &[u8] = b"%PDF-1.4 and then some more bytes";
        std::fs::write(dir.join("real.pdf"), BODY).unwrap();
        std::os::unix::fs::symlink(dir.join("real_folder"), dir.join("linked_folder")).unwrap();
        std::os::unix::fs::symlink(dir.join("real.pdf"), dir.join("linked.pdf")).unwrap();

        let got = list_dir(dir.to_string_lossy().to_string()).unwrap();
        let linked_dir = got.iter().find(|x| x.name == "linked_folder").unwrap();
        assert!(linked_dir.is_dir, "a link to a folder must be navigable");
        assert_eq!(linked_dir.size, 0, "a directory reports 0, link or not");

        let linked_pdf = got.iter().find(|x| x.name == "linked.pdf").unwrap();
        assert!(!linked_pdf.is_dir);
        assert_eq!(
            linked_pdf.size,
            BODY.len() as u64,
            "the DOCUMENT's size — this read as the target path's length"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ⚠⚠ **The fallback, and it is not tidiness.** `fs::metadata` FAILS on a
    /// broken link, so following symlinks without falling back would delete
    /// these from the listing — swapping a wrong size for a missing row. A dead
    /// entry the user can see and clear beats one that silently is not there.
    #[cfg(unix)]
    #[test]
    fn a_broken_symlink_still_lists_rather_than_disappearing() {
        let dir = std::env::temp_dir().join("amalgative_symlink_broken_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::os::unix::fs::symlink(dir.join("gone.pdf"), dir.join("dangling.pdf")).unwrap();

        let chooser = list_dir(dir.to_string_lossy().to_string()).unwrap();
        assert!(
            chooser.iter().any(|x| x.name == "dangling.pdf"),
            "a broken link must be visible so it can be dealt with"
        );

        let explorer = list_directory(dir.to_string_lossy().to_string()).unwrap();
        assert!(explorer.iter().any(|x| x.name == "dangling.pdf"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}


#[cfg(test)]
mod sidecar_tests {
    use super::sidecar_key;

    #[test]
    fn same_name_in_different_folders_does_not_collide() {
        // ⚠⚠ The failure this shape exists to prevent: two sheets called A-101
        // sharing one sidecar and silently swapping each other's markups.
        let a = sidecar_key("/home/u/Drawings/A-101.pdf");
        let b = sidecar_key("/home/u/Revised/A-101.pdf");
        assert_ne!(a, b, "two different documents share a sidecar");
        assert!(a.starts_with("A-101-"), "{a} is not recognisable to a human");
        assert!(b.starts_with("A-101-"), "{b} is not recognisable to a human");
    }

    #[test]
    fn it_is_stable_across_calls() {
        // ⚠ The whole scheme rests on this: reopening a document must resolve to
        // the same sidecar, or every reopen looks like a document with no markups.
        assert_eq!(sidecar_key("/x/y/plan.pdf"), sidecar_key("/x/y/plan.pdf"));
    }

    #[test]
    fn awkward_names_stay_filesystem_safe() {
        let k = sidecar_key("/tmp/A 101 (rev 2)/../weird:name?.pdf");
        assert!(
            k.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'),
            "{k} contains a character a filesystem may refuse"
        );
    }

    #[test]
    fn a_path_with_no_stem_still_yields_a_key() {
        // ⚠ Never an empty filename: that would make every such document share
        // one sidecar named ".amed".
        assert!(sidecar_key("/").len() > 4);
    }
}

#[cfg(test)]
mod huddle_key_tests {
    use super::{amed_load_doc, amed_load_huddle, amed_save_doc, amed_save_huddle};

    fn tmp(name: &str) -> String {
        let d = std::env::temp_dir().join(format!("amed-huddle-{}-{}", std::process::id(), name));
        let _ = std::fs::remove_file(&d);
        d.to_string_lossy().into()
    }

    #[test]
    fn the_huddle_key_round_trips_and_leaves_the_markups_row_alone() {
        let p = tmp("roundtrip.amed");
        amed_save_doc(p.clone(), "{\"markups\":[1]}".into()).unwrap();
        amed_save_huddle(p.clone(), "[{\"huddleId\":\"h\"}]".into()).unwrap();
        amed_save_huddle(p.clone(), "[]".into()).unwrap();
        assert_eq!(amed_load_huddle(p.clone()).unwrap().as_deref(), Some("[]"));
        assert_eq!(amed_load_doc(p.clone()).unwrap().as_deref(), Some("{\"markups\":[1]}"));
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn a_sidecar_holding_only_the_huddle_key_reads_as_no_markups() {
        // ⚠ The property that makes writing it for an unopened file safe: the
        // open path must still fall through to the PDF's own payload.
        let p = tmp("only-huddle.amed");
        amed_save_huddle(p.clone(), "[]".into()).unwrap();
        assert_eq!(amed_load_doc(p.clone()).unwrap(), None);
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn no_file_is_no_links() {
        assert_eq!(amed_load_huddle(tmp("absent.amed")).unwrap(), None);
    }
}
