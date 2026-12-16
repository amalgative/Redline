//! ⚠⚠⚠ **THE SIGNING WINDOW RENDERS A THIRD PARTY'S PAGE AND MUST NOT BE ABLE
//! TO CALL THIS APPLICATION** — `spec_hard.md` §H6b.5.
//!
//! An embedded signing view loads `docusign.net` inside a window this app owns.
//! Whatever is on that page — DocuSign's own code, anything injected into it,
//! anything a redirect leads to — runs in a webview belonging to a desktop
//! application that can read the user's drawings, write files, and hold a
//! credential for their signing account.
//!
//! ## THE PROPERTY, AND WHERE IT ACTUALLY COMES FROM
//!
//! Tauri 2 grants commands through **capabilities**, and a capability names the
//! WINDOWS it applies to. `capabilities/default.json` names exactly `"main"`.
//! **A window with any other label therefore has no permissions at all** — no
//! `core:` commands, no plugin commands, and none of this app's
//! `#[tauri::command]`s. The isolation is structural: it does not depend on the
//! signing window being created carefully, only on it not being called `main`.
//!
//! ⚠⚠ **That is a property of a JSON file three directories away, and nothing
//! in Rust would notice it changing.** Adding `"*"` to that `windows` array — or
//! a second capability with a wildcard — would silently hand a DocuSign page the
//! whole command surface, and every test in this repo would still pass. Hence
//! this module: the guard is the only thing standing between that edit and a
//! third-party page with IPC.
//!
//! ▶ Same shape as `crypto_pins.rs`, which exists because a version pin in
//! `Cargo.toml` is invisible to the type system.

/// The label the signing window is created with.
///
/// ⚠ It must not be `main`, and `capabilities/default.json` must not name it.
/// Both are asserted below.
pub const SIGNING_WINDOW_LABEL: &str = "docusign-signing";

#[cfg(test)]
mod tests {
    use super::*;

    fn capability_json() -> String {
        let p = concat!(env!("CARGO_MANIFEST_DIR"), "/capabilities/default.json");
        std::fs::read_to_string(p).unwrap_or_else(|e| panic!("{p}: {e}"))
    }

    /**
     * ⚠⚠⚠ **THE GUARD. A capability that reached the signing window would give
     * a third party's page this application's commands.**
     *
     * It checks three separable ways that could happen, because each is a
     * different edit somebody might make believing it harmless.
     */
    #[test]
    fn no_capability_reaches_the_signing_window() {
        let json = capability_json();
        let v: serde_json::Value = serde_json::from_str(&json).expect("the capability file must be JSON");
        let windows = v
            .get("windows")
            .and_then(|w| w.as_array())
            .expect("the capability must NAME its windows — an absent list applies to ALL of them")
            .iter()
            .filter_map(|w| w.as_str())
            .collect::<Vec<_>>();

        // 1. No wildcard. `"*"` is the edit that looks like tidying up.
        assert!(
            !windows.iter().any(|w| w.contains('*')),
            "a wildcard window pattern gives every window this app's commands, including the DocuSign one: {windows:?}",
        );
        // 2. Not the signing label, however it got there.
        assert!(
            !windows.contains(&SIGNING_WINDOW_LABEL),
            "the signing window must have NO permissions — it renders a third party's page",
        );
        // 3. And the label is not `main`, which would collapse (2) into nothing.
        assert_ne!(
            SIGNING_WINDOW_LABEL, "main",
            "if the signing window were called `main` it would inherit the whole capability",
        );
    }

    /**
     * ⚠ The guard has to be able to SEE the thing it is guarding. A file that
     * stopped naming windows, or a check reading the wrong file, would pass
     * every assertion above while checking nothing — the vacuous-guard shape
     * this repo found three times on 2026-09-09.
     */
    #[test]
    fn the_guard_is_reading_the_real_capability_and_it_names_main() {
        let json = capability_json();
        assert!(json.contains("\"identifier\""), "this is not a capability file: {json}");
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        let windows = v.get("windows").and_then(|w| w.as_array()).unwrap();
        assert!(
            windows.iter().any(|w| w.as_str() == Some("main")),
            "the app's own window must still be granted, or this guard is passing because nothing is",
        );
    }

    fn window_pattern_matches(pattern: &str, label: &str) -> bool {
        if let Some(prefix) = pattern.strip_suffix('*') {
            label.starts_with(prefix)
        } else {
            pattern == label
        }
    }

    #[test]
    fn no_capability_file_reaches_the_signing_window() {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/capabilities");
        let entries = std::fs::read_dir(dir).unwrap_or_else(|e| panic!("{dir}: {e}"));
        let mut checked = Vec::new();
        for entry in entries {
            let path = entry.expect("dir entry").path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let file_name = path.file_name().unwrap().to_string_lossy().to_string();
            let raw = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path:?}: {e}"));
            let v: serde_json::Value = serde_json::from_str(&raw).expect("capability file must be valid JSON");
            let windows = v
                .get("windows")
                .and_then(|w| w.as_array())
                .unwrap_or_else(|| panic!("{file_name} must declare a `windows` array"));
            assert!(!windows.is_empty(), "{file_name} must name at least one window");
            for w in windows {
                let pat = w.as_str().unwrap_or_else(|| panic!("{file_name} has non-string window entry"));
                assert_ne!(pat, "*", "{file_name} must not grant `*` to all windows");
                assert!(
                    !window_pattern_matches(pat, SIGNING_WINDOW_LABEL),
                    "{file_name} window pattern `{pat}` matches `{SIGNING_WINDOW_LABEL}`",
                );
            }
            checked.push(file_name);
        }
        assert!(checked.contains(&"default.json".to_string()));
        assert!(checked.contains(&"popout.json".to_string()));
        assert!(window_pattern_matches("popout-*", "popout-1"));
        assert!(!window_pattern_matches("popout-*", SIGNING_WINDOW_LABEL));
        assert!(!window_pattern_matches("popout-*", "main"));
    }
}
