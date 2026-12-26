//! Shared helpers for zero-base64 binary Tauri v2 IPC (`InvokeBody::Raw` + `Response`).
//!
//! Avoids the ~33% base64 size blowup and JSON string allocation on large raster
//! payloads across `prepress`, `compare`, `visual_match`, `ocr_preprocess`, and
//! `dynamic_fill`.

use serde::de::DeserializeOwned;
use tauri::ipc::{InvokeBody, Request};

/// Extract raw binary payload bytes from a Tauri `InvokeBody::Raw` request.
pub fn raw_body<'a>(req: &'a Request<'_>) -> Result<&'a [u8], String> {
    match req.body() {
        InvokeBody::Raw(bytes) => Ok(bytes.as_slice()),
        InvokeBody::Json(_) => Err("expected raw binary IPC payload (Uint8Array / ArrayBuffer)".to_string()),
    }
}

/// Read a required UTF-8 request header by lowercase name.
pub fn header_str<'a>(req: &'a Request<'_>, name: &str) -> Result<&'a str, String> {
    req.headers()
        .get(name)
        .ok_or_else(|| format!("missing IPC header: {name}"))?
        .to_str()
        .map_err(|e| format!("invalid UTF-8 IPC header {name}: {e}"))
}

/// Read a required `usize` header.
pub fn header_usize(req: &Request<'_>, name: &str) -> Result<usize, String> {
    header_str(req, name)?
        .parse::<usize>()
        .map_err(|e| format!("invalid usize header {name}: {e}"))
}

/// Read a required `f64` header.
pub fn header_f64(req: &Request<'_>, name: &str) -> Result<f64, String> {
    header_str(req, name)?
        .parse::<f64>()
        .map_err(|e| format!("invalid f64 header {name}: {e}"))
}

/// Read a required JSON-encoded header struct/value.
pub fn header_json<T: DeserializeOwned>(req: &Request<'_>, name: &str) -> Result<T, String> {
    serde_json::from_str(header_str(req, name)?)
        .map_err(|e| format!("invalid JSON header {name}: {e}"))
}

/// Decode a raw little-endian `f32` byte slice with exact length verification.
pub fn decode_f32_le_bytes(raw: &[u8], expected_len: usize) -> Result<Vec<f32>, String> {
    let expected_bytes = expected_len
        .checked_mul(4)
        .ok_or_else(|| "float32 length overflow".to_string())?;
    if raw.len() != expected_bytes {
        return Err(format!("float32 byte length mismatch: got {}, expected {expected_bytes}", raw.len()));
    }
    Ok(raw
        .chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect())
}

/// Deterministic worker thread count capped at 8, returning 1 for small workloads
/// so tiny unit-test rasters never pay thread-spawn overhead.
pub fn thread_count(work_items: usize, min_per_thread: usize) -> usize {
    if work_items < min_per_thread.saturating_mul(2) {
        return 1;
    }
    let avail = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1)
        .clamp(1, 8);
    avail.min((work_items / min_per_thread.max(1)).max(1))
}
