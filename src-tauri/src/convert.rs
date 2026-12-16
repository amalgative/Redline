//! Track 7B — External CLI conversion bridges for Office (`soffice`/`libreoffice`)
//! and CAD (`dwg2pdf`/`qcad`/`ODAFileConverter`) files into PDF.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use base64::Engine;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;

static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConverterAvailability {
    pub office_available: bool,
    pub office_tool: Option<String>,
    pub cad_available: bool,
    pub cad_tool: Option<String>,
}

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn create(prefix: &str) -> Result<Self, String> {
        let id = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("{prefix}-{}-{id}", std::process::id()));
        std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create temp directory: {e}"))?;
        Ok(Self(dir))
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn classify_external_ext(ext: &str) -> Option<&'static str> {
    match ext.trim().to_ascii_lowercase().as_str() {
        "docx" | "doc" | "xlsx" | "xls" | "pptx" | "ppt" | "odt" | "ods" | "odp" | "rtf" => Some("office"),
        "dxf" | "dwg" | "dwt" | "dwf" | "dwfx" => Some("cad"),
        _ => None,
    }
}

fn probe_cmd(candidates: &[&str], arg: &str) -> Option<String> {
    for bin in candidates {
        if let Ok(out) = Command::new(bin).arg(arg).output() {
            if out.status.success() {
                return Some((*bin).to_string());
            }
        }
    }
    None
}

fn find_first_pdf(dir: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.extension()
            .and_then(|s| s.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("pdf"))
        {
            return Some(p);
        }
    }
    None
}

#[tauri::command]
pub fn converter_probe() -> ConverterAvailability {
    let office_tool = probe_cmd(&["soffice", "libreoffice"], "--version");
    let cad_tool = probe_cmd(&["dwg2pdf", "qcad"], "--version")
        .or_else(|| probe_cmd(&["ODAFileConverter"], "--help"));
    ConverterAvailability {
        office_available: office_tool.is_some(),
        office_tool,
        cad_available: cad_tool.is_some(),
        cad_tool,
    }
}

#[tauri::command]
pub fn convert_file_to_pdf(path: String) -> Result<String, String> {
    let src = Path::new(&path);
    if !src.is_file() {
        return Err(format!("Source file does not exist: {path}"));
    }
    let ext = src.extension().and_then(|s| s.to_str()).unwrap_or("");
    let kind = classify_external_ext(ext)
        .ok_or_else(|| format!("Unsupported external conversion extension '.{ext}'."))?;

    let tmp = TempDirGuard::create("amalgative-convert")?;
    let produced: PathBuf = match kind {
        "office" => {
            let bin = probe_cmd(&["soffice", "libreoffice"], "--version").ok_or_else(|| {
                "Office conversion requires LibreOffice (`soffice` or `libreoffice`) installed on PATH.".to_string()
            })?;
            let status = Command::new(&bin)
                .arg("--headless")
                .arg("--norestore")
                .arg("--convert-to")
                .arg("pdf")
                .arg("--outdir")
                .arg(&tmp.0)
                .arg(src)
                .status()
                .map_err(|e| format!("Failed to run {bin}: {e}"))?;
            if !status.success() {
                return Err(format!("{bin} exited with status {status} while converting '{path}'."));
            }
            find_first_pdf(&tmp.0)
                .ok_or_else(|| format!("{bin} finished without producing a PDF for '{path}'."))?
        }
        "cad" => {
            let out_pdf = tmp.0.join("converted.pdf");
            if let Some(bin) = probe_cmd(&["dwg2pdf"], "--version") {
                let status = Command::new(&bin)
                    .arg("-f")
                    .arg("-o")
                    .arg(&out_pdf)
                    .arg(src)
                    .status()
                    .map_err(|e| format!("Failed to run {bin}: {e}"))?;
                if !status.success() || !out_pdf.is_file() {
                    return Err(format!("{bin} failed converting CAD drawing '{path}'."));
                }
                out_pdf
            } else {
                return Err(
                    "CAD conversion requires QCAD CLI (`dwg2pdf`) installed on PATH. Export DXF/DWG to PDF in your CAD application or install `dwg2pdf`."
                        .to_string(),
                );
            }
        }
        _ => unreachable!(),
    };

    let bytes = std::fs::read(&produced).map_err(|e| format!("Failed to read converted PDF bytes: {e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

const SQLITE_HEADER: &[u8; 16] = b"SQLite format 3\0";

fn has_table(conn: &Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1 LIMIT 1",
        [name],
        |_r| Ok(true),
    )
    .unwrap_or(false)
}

fn try_parse_json(raw: &str) -> serde_json::Value {
    serde_json::from_str::<serde_json::Value>(raw).unwrap_or_else(|_| serde_json::Value::String(raw.to_string()))
}

#[tauri::command]
pub fn extract_draft_document(path: String) -> Result<String, String> {
    let src = Path::new(&path);
    if !src.is_file() {
        return Err(format!("Draft file does not exist: {path}"));
    }
    let bytes = std::fs::read(src).map_err(|e| format!("Failed to read Draft file: {e}"))?;
    if bytes.len() < 16 || &bytes[..16] != SQLITE_HEADER {
        let text = std::str::from_utf8(&bytes)
            .map_err(|_| "Draft file is neither a SQLite container nor valid UTF-8 JSON.".to_string())?;
        let parsed: serde_json::Value = serde_json::from_str(text)
            .map_err(|e| format!("Failed to parse JSON Draft document: {e}"))?;
        return serde_json::to_string(&parsed).map_err(|e| e.to_string());
    }

    let conn = Connection::open_with_flags(
        src,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| format!("Failed to open Draft SQLite container: {e}"))?;

    let mut document = serde_json::Map::new();
    if has_table(&conn, "document") {
        let mut stmt = conn
            .prepare("SELECT key, value FROM document")
            .map_err(|e| format!("Failed to query Draft document table: {e}"))?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))
            .map_err(|e| e.to_string())?;
        for row in rows.flatten() {
            let val = match row.1 {
                Some(s) => try_parse_json(&s),
                None => serde_json::Value::Null,
            };
            document.insert(row.0, val);
        }
    }

    let mut layers: Vec<serde_json::Value> = Vec::new();
    if has_table(&conn, "layer") {
        let mut stmt = conn
            .prepare("SELECT id, name, color, lineweight, linetype, on_, frozen, locked, plot FROM layer")
            .map_err(|e| format!("Failed to query Draft layer table: {e}"))?;
        let rows = stmt
            .query_map([], |r| {
                Ok(serde_json::json!({
                    "id": r.get::<_, String>(0)?,
                    "name": r.get::<_, String>(1)?,
                    "color": r.get::<_, String>(2)?,
                    "lineweight": r.get::<_, f64>(3)?,
                    "linetype": r.get::<_, String>(4)?,
                    "on": r.get::<_, i64>(5)? != 0,
                    "frozen": r.get::<_, i64>(6)? != 0,
                    "locked": r.get::<_, i64>(7)? != 0,
                    "plot": r.get::<_, i64>(8)? != 0,
                }))
            })
            .map_err(|e| e.to_string())?;
        for row in rows.flatten() {
            layers.push(row);
        }
    }

    let mut entities: Vec<serde_json::Value> = Vec::new();
    if has_table(&conn, "entity") {
        let mut stmt = conn
            .prepare("SELECT id, type, layer_id, data FROM entity")
            .map_err(|e| format!("Failed to query Draft entity table: {e}"))?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for (id, etype, layer_id, data_raw) in rows.flatten() {
            let mut obj = match serde_json::from_str::<serde_json::Value>(&data_raw) {
                Ok(serde_json::Value::Object(m)) => m,
                _ => serde_json::Map::new(),
            };
            obj.entry("id".to_string()).or_insert(serde_json::Value::String(id));
            obj.entry("type".to_string()).or_insert(serde_json::Value::String(etype));
            obj.entry("layerId".to_string()).or_insert(serde_json::Value::String(layer_id));
            entities.push(serde_json::Value::Object(obj));
        }
    }

    let file_name = src
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("drawing.amdr")
        .to_string();
    let payload = serde_json::json!({
        "format": "amdr-sqlite",
        "name": file_name,
        "document": document,
        "layers": layers,
        "entities": entities,
    });
    serde_json::to_string(&payload).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn extract_sequence_document(path: String) -> Result<String, String> {
    let src = Path::new(&path);
    if !src.is_file() {
        return Err(format!("Sequence file does not exist: {path}"));
    }
    let bytes = std::fs::read(src).map_err(|e| format!("Failed to read Sequence file: {e}"))?;
    if bytes.len() < 16 || &bytes[..16] != SQLITE_HEADER {
        let text = std::str::from_utf8(&bytes)
            .map_err(|_| "Sequence file is neither a SQLite container nor valid UTF-8 JSON.".to_string())?;
        let parsed: serde_json::Value = serde_json::from_str(text)
            .map_err(|e| format!("Failed to parse JSON Sequence document: {e}"))?;
        return serde_json::to_string(&parsed).map_err(|e| e.to_string());
    }

    let conn = Connection::open_with_flags(
        src,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| format!("Failed to open Sequence SQLite container: {e}"))?;

    let mut document = serde_json::Map::new();
    if has_table(&conn, "document") {
        let mut stmt = conn
            .prepare("SELECT key, value FROM document")
            .map_err(|e| format!("Failed to query Sequence document table: {e}"))?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))
            .map_err(|e| e.to_string())?;
        for row in rows.flatten() {
            let val = match row.1 {
                Some(s) => try_parse_json(&s),
                None => serde_json::Value::Null,
            };
            document.insert(row.0, val);
        }
    }

    let mut columns: Vec<serde_json::Value> = Vec::new();
    if has_table(&conn, "sheet_column") {
        let mut stmt = conn
            .prepare("SELECT data FROM sheet_column ORDER BY ord")
            .map_err(|e| format!("Failed to query Sequence columns: {e}"))?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?;
        for raw in rows.flatten() {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                columns.push(val);
            }
        }
    }

    let mut rows_out: Vec<serde_json::Value> = Vec::new();
    if has_table(&conn, "sheet_row") {
        let mut stmt = conn
            .prepare("SELECT id, parent_id, cells FROM sheet_row ORDER BY ord")
            .map_err(|e| format!("Failed to query Sequence rows: {e}"))?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        for (id, parent_id, cells_raw) in rows.flatten() {
            let cells = try_parse_json(&cells_raw);
            rows_out.push(serde_json::json!({
                "id": id,
                "parentId": parent_id,
                "cells": cells,
            }));
        }
    }

    let file_name = src
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("schedule.amsq")
        .to_string();
    let payload = serde_json::json!({
        "format": "amsq-sqlite",
        "name": file_name,
        "meta": document.get("sheetMeta").cloned().unwrap_or(serde_json::Value::Null),
        "columns": columns,
        "rows": rows_out,
    });
    serde_json::to_string(&payload).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_external_ext_recognizes_office_and_cad() {
        assert_eq!(classify_external_ext("docx"), Some("office"));
        assert_eq!(classify_external_ext("XLSX"), Some("office"));
        assert_eq!(classify_external_ext("pptx"), Some("office"));
        assert_eq!(classify_external_ext("dxf"), Some("cad"));
        assert_eq!(classify_external_ext("DWG"), Some("cad"));
        assert_eq!(classify_external_ext("dwt"), Some("cad"));
        assert_eq!(classify_external_ext("dwfx"), Some("cad"));
        assert_eq!(classify_external_ext("png"), None);
        assert_eq!(classify_external_ext("pdf"), None);
    }

    #[test]
    fn convert_file_to_pdf_rejects_missing_and_unsupported_files() {
        let missing = convert_file_to_pdf("/nonexistent/path/test.docx".to_string());
        assert!(missing.is_err());
        assert!(missing.unwrap_err().contains("does not exist"));
    }

    #[test]
    fn extract_draft_document_reads_sqlite_amdr_schema() {
        let tmp = TempDirGuard::create("draft-extract-test").unwrap();
        let file = tmp.0.join("site-plan.amdr");
        let conn = Connection::open(&file).unwrap();
        conn.execute_batch(
            "CREATE TABLE schema_version (version INTEGER NOT NULL);
             INSERT INTO schema_version VALUES (1);
             CREATE TABLE document (key TEXT PRIMARY KEY, value TEXT);
             INSERT INTO document VALUES ('units', '\"imperial\"');
             CREATE TABLE layer (id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL, lineweight REAL NOT NULL, linetype TEXT NOT NULL, on_ INTEGER NOT NULL, frozen INTEGER NOT NULL, locked INTEGER NOT NULL, plot INTEGER NOT NULL);
             INSERT INTO layer VALUES ('l-0', 'Walls', '#e11d48', 0.25, 'continuous', 1, 0, 0, 1);
             CREATE TABLE entity (id TEXT PRIMARY KEY, type TEXT NOT NULL, layer_id TEXT NOT NULL, data TEXT NOT NULL);
             INSERT INTO entity VALUES ('e-1', 'line', 'l-0', '{\"a\":{\"x\":0,\"y\":0},\"b\":{\"x\":120,\"y\":80}}');",
        )
        .unwrap();
        drop(conn);

        let raw = extract_draft_document(file.to_string_lossy().to_string()).unwrap();
        let v: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["format"], "amdr-sqlite");
        assert_eq!(v["layers"].as_array().unwrap().len(), 1);
        assert_eq!(v["entities"].as_array().unwrap().len(), 1);
        assert_eq!(v["entities"][0]["type"], "line");
    }

    #[test]
    fn extract_sequence_document_reads_sqlite_amsq_schema() {
        let tmp = TempDirGuard::create("sequence-extract-test").unwrap();
        let file = tmp.0.join("master.amsq");
        let conn = Connection::open(&file).unwrap();
        conn.execute_batch(
            "CREATE TABLE schema_version (version INTEGER NOT NULL);
             INSERT INTO schema_version VALUES (9);
             CREATE TABLE document (key TEXT PRIMARY KEY, value TEXT);
             INSERT INTO document VALUES ('sheetMeta', '{\"name\":\"Bridge Replacement\"}');
             CREATE TABLE sheet_column (id TEXT PRIMARY KEY, ord INTEGER NOT NULL, data TEXT NOT NULL);
             INSERT INTO sheet_column VALUES ('c1', 0, '{\"id\":\"c1\",\"system\":\"taskName\",\"name\":\"Task Name\",\"type\":\"text\"}');
             CREATE TABLE sheet_row (id TEXT PRIMARY KEY, ord INTEGER NOT NULL, parent_id TEXT, order_key TEXT, cells TEXT NOT NULL);
             INSERT INTO sheet_row VALUES ('r1', 0, NULL, 'b', '{\"c1\":\"Pour footings\"}');",
        )
        .unwrap();
        drop(conn);

        let raw = extract_sequence_document(file.to_string_lossy().to_string()).unwrap();
        let v: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(v["format"], "amsq-sqlite");
        assert_eq!(v["meta"]["name"], "Bridge Replacement");
        assert_eq!(v["columns"].as_array().unwrap().len(), 1);
        assert_eq!(v["rows"].as_array().unwrap().len(), 1);
        assert_eq!(v["rows"][0]["cells"]["c1"], "Pour footings");
    }
}
