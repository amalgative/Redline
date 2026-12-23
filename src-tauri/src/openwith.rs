//! Files the OS asks us to open — "Open With", a double-click, a drag onto the
//! dock icon.
//!
//! ## ⚠⚠⚠ THERE WAS NO PATH FOR THIS AT ALL
//!
//! Reported by the owner on macOS, 2026-09-08: right-click ▸ Open With ▸ Redline and
//! **the file does not open**. Measured in the source rather than guessed:
//! `src-tauri/` contained no `RunEvent`, no `env::args`, and no deep-link
//! handling of any kind. The app launched and ignored whatever it was given —
//! on **every** platform, not just macOS. Nobody had noticed because the app is
//! normally started from a launcher and files are opened through its own dialog.
//!
//! ## ⚠⚠ THE TWO PLATFORMS DO NOT AGREE, AND THAT IS THE WHOLE DIFFICULTY
//!
//! Linux and Windows hand the path over as a **command-line argument**. macOS
//! does not: it sends an Apple Event, which Tauri surfaces as
//! `RunEvent::Opened { urls }` — and that variant is compiled only on macOS,
//! iOS and Android. **An implementation that reads `env::args()` alone works
//! everywhere except the platform the report came from.**
//!
//! ⚠ Both feed ONE queue, so the webview has one thing to ask and cannot handle
//! a double-click differently from a launch argument by accident.

use std::sync::Mutex;

/// Paths the OS has handed us that the webview has not collected yet.
#[derive(Default)]
pub struct PendingOpens(pub Mutex<Vec<String>>);

/// The openable paths in a command line.
///
/// ⚠ `args[0]` is the executable and is always dropped. Anything beginning with
/// `-` is a flag, not a document — a launcher may add its own, and Tauri's dev
/// runner passes several.
///
/// ⚠⚠ It does NOT check that the file exists. Existence is the caller's
/// question and a path that has since moved deserves the app's own "could not
/// read" message, not silence here — the whole family of defect this repo spent
/// 2026-09-08 on is a failure turned into an empty answer somebody else reads as
/// "there was nothing".
pub fn paths_from_args<S: AsRef<str>>(args: &[S]) -> Vec<String> {
    args.iter()
        .skip(1)
        .map(|a| a.as_ref())
        .filter(|a| !a.is_empty() && !a.starts_with('-'))
        .map(|a| a.to_string())
        .collect()
}

/// A `file://` URL as a local path, or `None` for anything else.
///
/// ⚠ macOS sends URLs, and percent-encoding is the reason this is not a string
/// slice: a document called `Transcript Cs copy.pdf` arrives as
/// `Transcript%20Cs%20copy.pdf`, and handing that to `fs::read` fails with a
/// "no such file" naming a file the user can see. ⚠ Non-`file:` schemes are
/// dropped rather than guessed at — this app has no URL handler.
// ⚠ Its only production caller is inside `#[cfg(target_os = "macos")]`, so a
// Linux or Windows build sees it as dead. That is the shape of the function, not
// a mistake: the tests exercise it on every platform, which is the point —
// nobody developing on Linux can break the macOS path silently.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn path_from_file_url(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    if parsed.scheme() != "file" {
        return None;
    }
    parsed.to_file_path().ok()?.to_str().map(|s| s.to_string())
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn is_allowed_collab_path(rest: &str) -> bool {
    let mut parts = rest.split('/');
    let Some(kind) = parts.next() else {
        return false;
    };
    if !matches!(kind, "planroom" | "huddle" | "sign" | "punch" | "resource") {
        return false;
    }
    match (parts.next(), parts.next()) {
        (None, _) => true,
        (Some(code), None) => !code.is_empty(),
        _ => false,
    }
}

/// Accept `amalgative-redline://` and `amalgative.com` universal-link collaboration handoffs on macOS `RunEvent::Opened`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn collab_handoff_from_url(url: &str) -> Option<String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("amalgative-redline://")
        || lower.starts_with("amalgative://connect")
        || lower.starts_with("amalgative://open")
    {
        return Some(trimmed.to_string());
    }
    let parsed = url::Url::parse(trimmed).ok()?;
    if parsed.scheme() != "https" {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    let path = parsed.path().trim_matches('/').to_ascii_lowercase();
    let allowed_path = match host.as_str() {
        "redline.amalgative.com" => {
            let rel = path.strip_prefix("open/").unwrap_or(path.as_str());
            is_allowed_collab_path(rel)
        }
        "open.amalgative.com" => {
            if let Some(after_redline) = path.strip_prefix("redline/") {
                let rel = after_redline.strip_prefix("open/").unwrap_or(after_redline);
                is_allowed_collab_path(rel)
            } else {
                path == "open/resource"
            }
        }
        "cloud.amalgative.com" => path == "open/resource",
        _ => false,
    };
    if allowed_path {
        Some(trimmed.to_string())
    } else {
        None
    }
}

fn is_allowed_suite_url(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    [
        "amalgative-draft://",
        "amalgative-sequence://",
        "amalgative-record://",
        "amalgative-build://",
        "amalgative-mail://",
        "amalgative-redline://",
        "amalgative://",
        "https://",
    ]
    .iter()
    .any(|prefix| lower.starts_with(prefix))
}

/// Launch a validated companion suite deep-link or HTTPS URL outside Redline.
#[tauri::command]
pub fn open_suite_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !is_allowed_suite_url(trimmed) {
        return Err(format!(
            "Refusing to launch unsupported URL scheme: {}",
            trimmed.split(':').next().unwrap_or("blank")
        ));
    }
    #[cfg(target_os = "linux")]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(trimmed);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(trimmed);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "start", "", trimmed]);
        c
    };
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        return Err("External suite launch is unsupported on this platform.".to_string());
    }
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_executable_is_never_a_document() {
        // ⚠ argv[0] is the binary. Opening it would hand the PDF reader an ELF.
        assert_eq!(paths_from_args(&["/usr/bin/redline"]), Vec::<String>::new());
    }

    #[test]
    fn documents_come_through_and_flags_do_not() {
        let got = paths_from_args(&["redline", "--flag", "/tmp/a.pdf", "-x", "/tmp/b b.pdf"]);
        assert_eq!(got, vec!["/tmp/a.pdf".to_string(), "/tmp/b b.pdf".to_string()]);
    }

    #[test]
    fn a_percent_encoded_url_becomes_the_real_path() {
        // ⚠⚠ The case from the report: macOS sends a URL, and the file the owner was
        // opening has spaces in its name.
        assert_eq!(
            path_from_file_url("file:///Users/l/Transcript%20Cs%20copy.pdf").as_deref(),
            Some("/Users/l/Transcript Cs copy.pdf"),
        );
    }

    #[test]
    fn a_non_file_scheme_is_refused_rather_than_guessed_at() {
        assert_eq!(path_from_file_url("https://example.invalid/x.pdf"), None);
        assert_eq!(path_from_file_url("not a url"), None);
    }

    #[test]
    fn collab_handoff_url_accepts_redline_protocol_and_amalgative_universal_links() {
        assert_eq!(
            collab_handoff_from_url("  amalgative-redline://planroom?code=ABC-123  ").as_deref(),
            Some("amalgative-redline://planroom?code=ABC-123")
        );
        assert_eq!(
            collab_handoff_from_url("amalgative://connect?url=https%3A%2F%2Fserver.example.com&pki=%2Fpki").as_deref(),
            Some("amalgative://connect?url=https%3A%2F%2Fserver.example.com&pki=%2Fpki")
        );
        assert_eq!(
            collab_handoff_from_url("amalgative://open?kind=planroom&id=pr-1&code=ABC-123").as_deref(),
            Some("amalgative://open?kind=planroom&id=pr-1&code=ABC-123")
        );
        assert_eq!(
            collab_handoff_from_url("amalgative-redline://open?kind=huddle&id=h-1&code=HUD-9").as_deref(),
            Some("amalgative-redline://open?kind=huddle&id=h-1&code=HUD-9")
        );
        assert_eq!(
            collab_handoff_from_url("https://cloud.amalgative.com/open/resource?kind=planroom&id=pr-1&code=ABC-123").as_deref(),
            Some("https://cloud.amalgative.com/open/resource?kind=planroom&id=pr-1&code=ABC-123")
        );
        assert_eq!(
            collab_handoff_from_url("https://redline.amalgative.com/open/planroom?code=ABC-123").as_deref(),
            Some("https://redline.amalgative.com/open/planroom?code=ABC-123")
        );
        assert_eq!(
            collab_handoff_from_url("https://open.amalgative.com/redline/open/huddle?code=HUD-1").as_deref(),
            Some("https://open.amalgative.com/redline/open/huddle?code=HUD-1")
        );
        assert_eq!(
            collab_handoff_from_url("https://redline.amalgative.com/open/sign?reqId=sr-1").as_deref(),
            Some("https://redline.amalgative.com/open/sign?reqId=sr-1")
        );
        assert_eq!(
            collab_handoff_from_url("https://redline.amalgative.com/open/huddle/ABC-123").as_deref(),
            Some("https://redline.amalgative.com/open/huddle/ABC-123")
        );
        assert_eq!(
            collab_handoff_from_url("https://open.amalgative.com/redline/open/sign/REQ-42").as_deref(),
            Some("https://open.amalgative.com/redline/open/sign/REQ-42")
        );
        assert_eq!(
            collab_handoff_from_url("https://redline.amalgative.com/open/punch/P-12").as_deref(),
            Some("https://redline.amalgative.com/open/punch/P-12")
        );
        assert_eq!(
            collab_handoff_from_url("https://redline.amalgative.com/open/huddle/extra/segment"),
            None
        );
        assert_eq!(collab_handoff_from_url("https://example.invalid/open/planroom"), None);
        assert_eq!(collab_handoff_from_url("https://redline.amalgative.com/other"), None);
        assert_eq!(collab_handoff_from_url("file:///tmp/a.pdf"), None);
    }

    #[test]
    fn allowed_suite_url_restricts_to_companion_schemes_and_https() {
        assert!(is_allowed_suite_url("amalgative-draft://redline?page=2"));
        assert!(is_allowed_suite_url("amalgative-sequence://room?sheet=1"));
        assert!(is_allowed_suite_url("amalgative-record://open?roomId=r1"));
        assert!(is_allowed_suite_url("amalgative-build://open?roomId=b1"));
        assert!(is_allowed_suite_url("amalgative-mail://open?kind=mail_thread&id=t1"));
        assert!(is_allowed_suite_url("amalgative-redline://planroom?code=ABC"));
        assert!(is_allowed_suite_url("amalgative://connect?url=https%3A%2F%2Fexample.com"));
        assert!(is_allowed_suite_url("https://draft.amalgative.com/?redline=1"));
        assert!(!is_allowed_suite_url("http://draft.amalgative.com"));
        assert!(!is_allowed_suite_url("file:///etc/passwd"));
        assert!(!is_allowed_suite_url("javascript:alert(1)"));
    }
}
