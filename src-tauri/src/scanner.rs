//! Track 7C — Native hardware scanner bridge (Linux SANE, macOS Image Capture, Windows WIA).

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
use std::path::PathBuf;
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
use std::process::Command;
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
use std::sync::atomic::{AtomicU64, Ordering};

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
use base64::Engine;
use serde::Serialize;

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
static SCAN_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannerDevice {
    pub id: String,
    pub name: String,
    pub backend: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannerListResult {
    pub backend: String,
    pub available: bool,
    pub devices: Vec<ScannerDevice>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannerAcquireResult {
    pub png_base64: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pages: Option<Vec<String>>,
    pub dpi: u32,
    pub device_id: String,
}

fn validate_device_id(id: &str) -> Result<&str, String> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Err("Scanner device id cannot be empty.".to_string());
    }
    if trimmed.starts_with('-') || trimmed.chars().any(|c| c.is_control()) {
        return Err("Invalid scanner device id.".to_string());
    }
    Ok(trimmed)
}

fn normalize_color_mode(mode: &str) -> &'static str {
    match mode.trim().to_ascii_lowercase().as_str() {
        "gray" | "grayscale" => "Gray",
        "lineart" | "bw" | "monochrome" => "Lineart",
        _ => "Color",
    }
}

fn normalize_source(source: Option<&str>) -> Option<&'static str> {
    let raw = source?.trim().to_ascii_lowercase();
    if raw.is_empty() {
        return None;
    }
    match raw.as_str() {
        "flatbed" => Some("Flatbed"),
        "adf" | "feeder" | "automatic document feeder" => Some("ADF"),
        "adf duplex" | "duplex" => Some("ADF Duplex"),
        _ => None,
    }
}

#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn parse_scanimage_list(stdout: &str) -> Vec<ScannerDevice> {
    let mut devices = Vec::new();
    for line in stdout.lines() {
        let trimmed = line.trim();
        let Some(after_tick) = trimmed.strip_prefix("device `") else {
            continue;
        };
        let Some((id, rest)) = after_tick.split_once("' is a ") else {
            continue;
        };
        let id = id.trim();
        let name = rest.trim();
        if !id.is_empty() {
            devices.push(ScannerDevice {
                id: id.to_string(),
                name: if name.is_empty() { id.to_string() } else { name.to_string() },
                backend: "sane".to_string(),
            });
        }
    }
    devices
}

#[cfg(any(target_os = "macos", test))]
fn parse_macos_usb_scanners(stdout: &str) -> Vec<ScannerDevice> {
    let mut devices = Vec::new();
    for line in stdout.lines() {
        let trimmed = line.trim();
        if let Some(name) = trimmed.strip_suffix(':') {
            let lower = name.to_ascii_lowercase();
            if lower.contains("scanner")
                || lower.contains("scansnap")
                || lower.contains("imagecapture")
                || lower.contains("mfc-")
                || lower.contains("laserjet")
            {
                devices.push(ScannerDevice {
                    id: format!("ica-usb:{}", name.trim()),
                    name: name.trim().to_string(),
                    backend: "ica".to_string(),
                });
            }
        }
    }
    devices
}

#[cfg(target_os = "windows")]
fn temp_scan_png() -> PathBuf {
    let seq = SCAN_SEQ.fetch_add(1, Ordering::Relaxed);
    std::env::temp_dir().join(format!("amalgative-scan-{}-{seq}.png", std::process::id()))
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn temp_scan_dir() -> PathBuf {
    let seq = SCAN_SEQ.fetch_add(1, Ordering::Relaxed);
    std::env::temp_dir().join(format!("amalgative-scan-batch-{}-{seq}", std::process::id()))
}

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
struct FileCleanupGuard(PathBuf);

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
impl Drop for FileCleanupGuard {
    fn drop(&mut self) {
        if self.0.is_dir() {
            let _ = std::fs::remove_dir_all(&self.0);
        } else {
            let _ = std::fs::remove_file(&self.0);
        }
    }
}

#[cfg(target_os = "linux")]
fn platform_scanner_list() -> ScannerListResult {
    match Command::new("scanimage").arg("-L").output() {
        Ok(out) => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let devices = parse_scanimage_list(&stdout);
            let msg = if devices.is_empty() {
                "SANE ready, but no hardware scanner was detected. Check power/USB or use Camera mode.".to_string()
            } else {
                format!("Detected {} SANE scanner(s).", devices.len())
            };
            ScannerListResult {
                backend: "sane".to_string(),
                available: true,
                devices,
                message: msg,
            }
        }
        Err(_) => ScannerListResult {
            backend: "sane".to_string(),
            available: false,
            devices: Vec::new(),
            message: "SANE CLI (`scanimage`) is not installed. Install `sane-utils` or use Camera mode.".to_string(),
        },
    }
}

#[cfg(target_os = "macos")]
fn platform_scanner_list() -> ScannerListResult {
    if let Ok(out) = Command::new("scanimage").arg("-L").output() {
        let devices = parse_scanimage_list(&String::from_utf8_lossy(&out.stdout));
        if !devices.is_empty() {
            return ScannerListResult {
                backend: "sane".to_string(),
                available: true,
                message: format!("Detected {} SANE scanner(s) on macOS.", devices.len()),
                devices,
            };
        }
    }
    if let Ok(out) = Command::new("system_profiler").arg("SPUSBDataType").output() {
        let devices = parse_macos_usb_scanners(&String::from_utf8_lossy(&out.stdout));
        if !devices.is_empty() {
            return ScannerListResult {
                backend: "ica".to_string(),
                available: true,
                message: format!(
                    "Detected {} USB scanner(s). Install sane-backends for direct ADF capture or click Open OS Scan App….",
                    devices.len()
                ),
                devices,
            };
        }
    }
    ScannerListResult {
        backend: "ica".to_string(),
        available: true,
        devices: Vec::new(),
        message: "Use Open OS Scan App… (Image Capture) or install `sane-backends` for direct macOS scanning.".to_string(),
    }
}

#[cfg(target_os = "windows")]
fn platform_scanner_list() -> ScannerListResult {
    let ps = "$dm = New-Object -ComObject WIA.DeviceManager; foreach ($d in $dm.DeviceInfos) { if ($d.Type -eq 1) { Write-Output ($d.DeviceID + '|' + $d.Properties('Name').Value) } }";
    match Command::new("powershell").args(["-NoProfile", "-Command", ps]).output() {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let devices: Vec<ScannerDevice> = stdout
                .lines()
                .filter_map(|line| {
                    let (id, name) = line.split_once('|')?;
                    let id = id.trim();
                    if id.is_empty() {
                        return None;
                    }
                    Some(ScannerDevice {
                        id: id.to_string(),
                        name: name.trim().to_string(),
                        backend: "wia".to_string(),
                    })
                })
                .collect();
            let msg = if devices.is_empty() {
                "WIA ready, but no scanner was detected. Connect your scanner or use Open Windows Scan…".to_string()
            } else {
                format!("Detected {} WIA scanner(s).", devices.len())
            };
            ScannerListResult {
                backend: "wia".to_string(),
                available: true,
                devices,
                message: msg,
            }
        }
        _ => ScannerListResult {
            backend: "wia".to_string(),
            available: false,
            devices: Vec::new(),
            message: "Unable to query Windows Image Acquisition (WIA). Use Camera mode or Open Windows Scan…".to_string(),
        },
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn platform_scanner_list() -> ScannerListResult {
    ScannerListResult {
        backend: "none".to_string(),
        available: false,
        devices: Vec::new(),
        message: "Hardware scanning is unavailable on this platform.".to_string(),
    }
}

#[tauri::command]
pub fn scanner_list() -> ScannerListResult {
    platform_scanner_list()
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn acquire_with_scanimage(
    dev: &str,
    clamped_dpi: u32,
    mode: &str,
    src: Option<&str>,
) -> Result<ScannerAcquireResult, String> {
    let is_batch = matches!(src, Some("ADF" | "ADF Duplex"));
    if is_batch {
        let dir = temp_scan_dir();
        std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create scan temp dir: {e}"))?;
        let _guard = FileCleanupGuard(dir.clone());
        let batch_pattern = dir.join("page-%04d.png");
        let mut cmd = Command::new("scanimage");
        cmd.arg("-d")
            .arg(dev)
            .arg("--resolution")
            .arg(clamped_dpi.to_string())
            .arg("--mode")
            .arg(mode)
            .arg("--format=png")
            .arg(format!("--batch={}", batch_pattern.to_string_lossy()));
        if let Some(s) = src {
            cmd.arg("--source").arg(s);
        }
        let out = cmd.output().map_err(|e| format!("Failed to invoke scanimage: {e}"))?;
        let mut files: Vec<PathBuf> = std::fs::read_dir(&dir)
            .map_err(|e| format!("Failed to read scan output dir: {e}"))?
            .filter_map(|e| e.ok().map(|x| x.path()))
            .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("png"))
            .collect();
        files.sort();
        if files.is_empty() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(format!("scanimage ADF returned no pages: {}", err.trim()));
        }
        let mut encoded_pages = Vec::with_capacity(files.len());
        for f in files {
            let bytes = std::fs::read(&f).map_err(|e| format!("Failed to read scanned page: {e}"))?;
            if bytes.starts_with(b"\x89PNG") {
                encoded_pages.push(base64::engine::general_purpose::STANDARD.encode(&bytes));
            }
        }
        if encoded_pages.is_empty() {
            return Err("scanimage ADF did not produce valid PNG page data.".to_string());
        }
        let first = encoded_pages[0].clone();
        return Ok(ScannerAcquireResult {
            png_base64: first,
            pages: Some(encoded_pages),
            dpi: clamped_dpi,
            device_id: dev.to_string(),
        });
    }

    let mut cmd = Command::new("scanimage");
    cmd.arg("-d")
        .arg(dev)
        .arg("--resolution")
        .arg(clamped_dpi.to_string())
        .arg("--mode")
        .arg(mode)
        .arg("--format=png");
    if let Some(s) = src {
        cmd.arg("--source").arg(s);
    }
    let out = cmd.output().map_err(|e| format!("Failed to invoke scanimage: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("scanimage failed: {}", err.trim()));
    }
    if !out.stdout.starts_with(b"\x89PNG") {
        return Err("scanimage did not return valid PNG image data.".to_string());
    }
    let b64 = base64::engine::general_purpose::STANDARD.encode(&out.stdout);
    Ok(ScannerAcquireResult {
        png_base64: b64,
        pages: None,
        dpi: clamped_dpi,
        device_id: dev.to_string(),
    })
}

#[tauri::command]
pub fn scanner_acquire(
    device_id: String,
    dpi: u32,
    color_mode: String,
    source: Option<String>,
) -> Result<ScannerAcquireResult, String> {
    let dev = validate_device_id(&device_id)?;
    let clamped_dpi = dpi.clamp(75, 1200);
    let mode = normalize_color_mode(&color_mode);
    let src = normalize_source(source.as_deref());

    #[cfg(target_os = "linux")]
    {
        return acquire_with_scanimage(dev, clamped_dpi, mode, src);
    }

    #[cfg(target_os = "windows")]
    {
        let _ = src;
        let tmp = temp_scan_png();
        let _guard = FileCleanupGuard(tmp.clone());
        let ps_path = tmp.to_string_lossy().replace('\'', "''");
        let ps_dev = dev.replace('\'', "''");
        let intent = if mode == "Color" { 1 } else if mode == "Gray" { 2 } else { 4 };
        let script = format!(
            "$dm = New-Object -ComObject WIA.DeviceManager; $info = $dm.DeviceInfos | Where-Object {{ $_.DeviceID -eq '{ps_dev}' }} | Select-Object -First 1; if (-not $info) {{ throw 'Scanner not found' }}; $dev = $info.Connect(); $item = $dev.Items(1); $item.Properties('6146').Value = {intent}; $item.Properties('6147').Value = {clamped_dpi}; $item.Properties('6148').Value = {clamped_dpi}; $img = $item.Transfer('{{B96B3CAF-0728-11D3-9D7B-0000F81EF32E}}'); $img.SaveFile('{ps_path}')"
        );
        let out = Command::new("powershell")
            .args(["-NoProfile", "-Command", &script])
            .output()
            .map_err(|e| format!("Failed to launch WIA scan script: {e}"))?;
        if !out.status.success() || !tmp.is_file() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(format!("WIA scan failed: {}", err.trim()));
        }
        let bytes = std::fs::read(&tmp).map_err(|e| format!("Failed to read scanned PNG: {e}"))?;
        return Ok(ScannerAcquireResult {
            png_base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
            pages: None,
            dpi: clamped_dpi,
            device_id: dev.to_string(),
        });
    }

    #[cfg(target_os = "macos")]
    {
        if !dev.starts_with("ica-usb:") {
            if let Ok(res) = acquire_with_scanimage(dev, clamped_dpi, mode, src) {
                return Ok(res);
            }
        }
        Err("macOS direct capture requires `sane-backends` (`scanimage`). Otherwise click Open OS Scan App… (Image Capture) and import the PDF or image.".to_string())
    }

    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        let _ = (dev, clamped_dpi, mode, src);
        Err("Hardware scanning is unavailable on this platform.".to_string())
    }
}

#[tauri::command]
pub fn scanner_open_app() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .args(["-a", "Image Capture"])
            .spawn()
            .map_err(|e| format!("Failed to launch Image Capture: {e}"))?;
        return Ok("Opened Image Capture.".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("wiaacmgr")
            .spawn()
            .map_err(|e| format!("Failed to launch Windows Fax and Scan: {e}"))?;
        return Ok("Opened Windows Fax and Scan.".to_string());
    }
    #[cfg(target_os = "linux")]
    {
        for app in ["simple-scan", "xsane"] {
            if Command::new(app).spawn().is_ok() {
                return Ok(format!("Opened {app}."));
            }
        }
        return Err("No desktop scan utility (`simple-scan` or `xsane`) found on PATH.".to_string());
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    Err("No OS scan application available on this platform.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_scanimage_list_extracts_devices() {
        let sample = "device `epson2:libusb:001:003' is a Epson GT-X820 flatbed scanner\n\
                      device `airscan:e0:Brother MFC' is a Brother MFC eSCL network scanner\n";
        let devs = parse_scanimage_list(sample);
        assert_eq!(devs.len(), 2);
        assert_eq!(devs[0].id, "epson2:libusb:001:003");
        assert_eq!(devs[0].name, "Epson GT-X820 flatbed scanner");
        assert_eq!(devs[0].backend, "sane");
        assert_eq!(devs[1].id, "airscan:e0:Brother MFC");
    }

    #[test]
    fn validate_device_id_and_normalize_color_mode() {
        assert!(validate_device_id("").is_err());
        assert!(validate_device_id("--bad-flag").is_err());
        assert_eq!(validate_device_id("epson2:usb").unwrap(), "epson2:usb");
        assert_eq!(normalize_color_mode("gray"), "Gray");
        assert_eq!(normalize_color_mode("bw"), "Lineart");
        assert_eq!(normalize_color_mode("color"), "Color");
        assert_eq!(normalize_source(Some("ADF")), Some("ADF"));
        assert_eq!(normalize_source(Some("duplex")), Some("ADF Duplex"));
        assert_eq!(normalize_source(Some("flatbed")), Some("Flatbed"));
        assert_eq!(normalize_source(None), None);
    }

    #[test]
    fn parse_macos_usb_scanners_detects_supported_names() {
        let sample = "USB:\n    ScanSnap iX1600:\n      Vendor ID: 0x04c5\n    Keyboard:\n      Vendor ID: 0x05ac\n";
        let devs = parse_macos_usb_scanners(sample);
        assert_eq!(devs.len(), 1);
        assert_eq!(devs[0].name, "ScanSnap iX1600");
        assert_eq!(devs[0].backend, "ica");
    }
}
