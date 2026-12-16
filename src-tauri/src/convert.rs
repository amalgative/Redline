//! Track 7B — External CLI conversion bridges for Office (`soffice`/`libreoffice`)
//! and CAD (`dwg2pdf`/`qcad`/`ODAFileConverter`) files into PDF.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use base64::Engine;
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
        "dxf" | "dwg" => Some("cad"),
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
        assert_eq!(classify_external_ext("png"), None);
        assert_eq!(classify_external_ext("pdf"), None);
    }

    #[test]
    fn convert_file_to_pdf_rejects_missing_and_unsupported_files() {
        let missing = convert_file_to_pdf("/nonexistent/path/test.docx".to_string());
        assert!(missing.is_err());
        assert!(missing.unwrap_err().contains("does not exist"));
    }
}
