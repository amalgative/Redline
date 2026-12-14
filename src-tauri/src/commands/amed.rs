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
