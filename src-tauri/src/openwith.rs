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
}
