//! Zero-new-crate PKCS#11 / smart-card hardware token discovery bridge (`Track G2`).
//!
//! Probes standard OpenSC / YubiKey PIV / SafeNet / SoftHSM module paths and
//! invokes `pkcs11-tool` when installed, without adding any native Cargo crate
//! dependencies or altering pinned crypto versions.

use serde::Serialize;
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pkcs11TokenInfo {
    pub slot: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pkcs11ProbeResult {
    pub available: bool,
    pub tool_path: Option<String>,
    pub discovered_modules: Vec<String>,
    pub tokens: Vec<Pkcs11TokenInfo>,
    pub reason: Option<String>,
}

fn discover_pkcs11_modules() -> Vec<String> {
    let candidates: &[&str] = &[
        #[cfg(target_os = "linux")]
        "/usr/lib/x86_64-linux-gnu/opensc-pkcs11.so",
        #[cfg(target_os = "linux")]
        "/usr/lib64/opensc-pkcs11.so",
        #[cfg(target_os = "linux")]
        "/usr/lib/opensc-pkcs11.so",
        #[cfg(target_os = "linux")]
        "/usr/lib64/libykcs11.so",
        #[cfg(target_os = "linux")]
        "/usr/lib/x86_64-linux-gnu/softhsm/libsofthsm2.so",
        #[cfg(target_os = "macos")]
        "/Library/OpenSC/lib/opensc-pkcs11.so",
        #[cfg(target_os = "macos")]
        "/opt/homebrew/lib/opensc-pkcs11.so",
        #[cfg(target_os = "macos")]
        "/opt/homebrew/lib/libykcs11.dylib",
        #[cfg(target_os = "windows")]
        r"C:\Program Files\OpenSC Project\OpenSC\pkcs11\opensc-pkcs11.dll",
        #[cfg(target_os = "windows")]
        r"C:\Program Files\Yubico\Yubico PIV Tool\bin\libykcs11.dll",
    ];
    candidates
        .iter()
        .filter(|p| Path::new(p).exists())
        .map(|s| (*s).to_string())
        .collect()
}

fn find_pkcs11_tool() -> Option<String> {
    let candidates = ["pkcs11-tool", "/usr/bin/pkcs11-tool", "/opt/homebrew/bin/pkcs11-tool"];
    for c in candidates {
        if Command::new(c).arg("--version").output().is_ok() {
            return Some(c.to_string());
        }
    }
    None
}

fn parse_slots_output(text: &str) -> Vec<Pkcs11TokenInfo> {
    let mut out = Vec::new();
    let mut current_slot: Option<String> = None;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("Slot ") {
            current_slot = Some(trimmed.to_string());
        } else if let Some(rest) = trimmed.strip_prefix("token label") {
            let label = rest.trim().trim_start_matches(':').trim_start_matches('=').trim();
            if !label.is_empty() {
                out.push(Pkcs11TokenInfo {
                    slot: current_slot.take().unwrap_or_else(|| "Slot 0".to_string()),
                    label: label.to_string(),
                });
            }
        }
    }
    out
}

#[cfg(test)]
fn scrub_pin(message: &str, pin: &str) -> String {
    if pin.is_empty() {
        return message.to_string();
    }
    message.replace(pin, "[REDACTED]")
}

/// Probe installed PKCS#11 modules and connected smart-card/USB tokens without failing.
pub fn probe_pkcs11(module_path: Option<&str>) -> Pkcs11ProbeResult {
    let discovered_modules = discover_pkcs11_modules();
    let tool_path = find_pkcs11_tool();

    let Some(tool) = tool_path.clone() else {
        return Pkcs11ProbeResult {
            available: false,
            tool_path: None,
            discovered_modules,
            tokens: vec![],
            reason: Some("OpenSC pkcs11-tool was not found on PATH.".to_string()),
        };
    };

    let selected_module = module_path
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| discovered_modules.first().map(String::as_str));

    let mut cmd = Command::new(&tool);
    if let Some(m) = selected_module {
        cmd.args(["--module", m]);
    }
    cmd.arg("--list-slots");

    match cmd.output() {
        Ok(out) => {
            let combined = format!(
                "{}\n{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            );
            let tokens = parse_slots_output(&combined);
            Pkcs11ProbeResult {
                available: !tokens.is_empty() || out.status.success(),
                tool_path,
                discovered_modules,
                tokens,
                reason: if out.status.success() {
                    None
                } else {
                    Some("pkcs11-tool exited with a non-zero status.".to_string())
                },
            }
        }
        Err(e) => Pkcs11ProbeResult {
            available: false,
            tool_path,
            discovered_modules,
            tokens: vec![],
            reason: Some(format!("Could not invoke pkcs11-tool: {e}")),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_pkcs11_tool_slots_and_scrubs_pin() {
        let sample = "\
Available slots:
Slot 0 (0x0): Yubico YubiKey OTP+FIDO+CCID
  token label        : PIV_II
  token manufacturer : piv_II
Slot 1 (0x1): Empty Reader
";
        let tokens = parse_slots_output(sample);
        assert_eq!(tokens.len(), 1);
        assert_eq!(tokens[0].label, "PIV_II");
        assert!(tokens[0].slot.starts_with("Slot 0"));
        assert_eq!(scrub_pin("bad pin 123456 rejected", "123456"), "bad pin [REDACTED] rejected");
    }
}
