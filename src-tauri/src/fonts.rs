//! `spec.md` §62 — the fonts installed on the computer.
//!
//! Two commands: `font_list` enumerates every face the OS has, and
//! `font_file_bytes` hands one font FILE to the export, which embeds a face of it.
//!
//! ⚠⚠ **`font_file_bytes` READS A FILE THE WEBVIEW NAMES, so it only reads a file
//! the enumeration found.** Without that check this command would read any file on
//! the disk for anything running in the webview.
//!
//! ⚠ **Everything about the font's CONTENTS is decided in TypeScript**
//! (`engine/fonts/sfnt.ts`): the OS/2 embedding permission, and splitting one face
//! out of a `.ttc` collection. The web preview gets font bytes from the browser's
//! Local Font Access API rather than from here, and export must apply ONE rule to
//! both — a second copy in Rust is how the two would come to disagree. It also
//! keeps the rule under `npm test` on every host; Rust tests need a distrobox on
//! the Linux box.

use serde::Serialize;
use std::sync::{Mutex, OnceLock};

/// One face, as the picker needs it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontFace {
    /// The typographic family, English name preferred — what a markup saves.
    pub family: String,
    pub post_script_name: String,
    /// CSS weight, 100-900.
    pub weight: u16,
    pub italic: bool,
    pub monospaced: bool,
    /// The file, and the face's index inside it (a `.ttc` holds several).
    pub path: String,
    pub index: u32,
}

fn cache() -> &'static Mutex<Option<Vec<FontFace>>> {
    static CACHE: OnceLock<Mutex<Option<Vec<FontFace>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

/// A family the OS keeps for itself: a name starting with `.` (§62.1).
///
/// ⚠ macOS ships ~90 of these in `/System/Library/Fonts` (`.SF NS`, `.New York`,
/// `.LastResort`, `.Keyboard`, the `… PUA` and `… UI` variants — measured
/// 2026-09-30). Font Book, TextEdit and CoreText's own family list all hide them,
/// and **WKWebView refuses a `.`-prefixed name in CSS `font-family`**, so picking
/// one drew the canvas in the fallback font while the export embedded the real
/// face — the screen/file mismatch §62 exists to remove. fontdb reads the files
/// directly and lists them, so the filter has to be ours.
fn is_private_family(family: &str) -> bool {
    family.starts_with('.')
}

/// A face is private when ANY of its names is — not only the one we list it by.
///
/// ⚠ macOS's system font (`SFNS.ttf`, `SFNSItalic.ttf`) carries the English
/// family name "System Font" beside `.SF NS` and a `.`-PostScript name, so a check
/// on the chosen name alone listed it (measured 2026-09-30). Draft found this
/// first (`amalgative_draft@3762358f`, `system_fonts.rs` `is_private_face`); this
/// is the same rule.
fn is_private_face(info: &fontdb::FaceInfo) -> bool {
    is_private_family(&info.post_script_name) || info.families.iter().any(|(n, _)| is_private_family(n))
}

/// The faces fontdb could PARSE. ⚠ A file it cannot read is not listed (§62.1):
/// offering a font and failing at export is worse than not offering it.
fn enumerate() -> Vec<FontFace> {
    let mut base = fontdb::Database::new();
    base.load_system_fonts();
    let mut out: Vec<FontFace> = base
        .faces()
        .filter_map(|info| {
            let path = match &info.source {
                fontdb::Source::File(p) | fontdb::Source::SharedFile(p, _) => p.to_string_lossy().into_owned(),
                fontdb::Source::Binary(_) => return None,
            };
            let family = info
                .families
                .iter()
                .find(|(_, l)| *l == fontdb::Language::English_UnitedStates)
                .or_else(|| info.families.first())
                .map(|(f, _)| f.clone())?;
            if is_private_face(info) {
                return None;
            }
            Some(FontFace {
                family,
                post_script_name: info.post_script_name.clone(),
                // ⚠ Some files declare weight 0 (Apple Chancery, measured 2026-09-17).
                // Read as normal: a picker that sorts it below Thin, or a bold match
                // that treats it as lightest, would be reading a typo as a design.
                weight: if (1..=1000).contains(&info.weight.0) { info.weight.0 } else { 400 },
                italic: info.style != fontdb::Style::Normal,
                monospaced: info.monospaced,
                path,
                index: info.index,
            })
        })
        .collect();
    out.sort_by(|a, b| {
        a.family
            .to_lowercase()
            .cmp(&b.family.to_lowercase())
            .then(a.weight.cmp(&b.weight))
            .then(a.italic.cmp(&b.italic))
    });
    out
}

fn listed() -> Vec<FontFace> {
    let mut guard = cache().lock().unwrap_or_else(|e| e.into_inner());
    guard.get_or_insert_with(enumerate).clone()
}

/// ⚠⚠ The gate on `font_file_bytes`: only a path the enumeration returned.
fn is_listed(faces: &[FontFace], path: &str) -> bool {
    faces.iter().any(|f| f.path == path)
}

/// §62.1 — every face on this computer. Enumerated once per launch, off the main
/// thread: the first call reads thousands of files.
#[tauri::command]
pub async fn font_list() -> Result<Vec<FontFace>, String> {
    tauri::async_runtime::spawn_blocking(listed)
        .await
        .map_err(|e| format!("Listing the computer's fonts failed: {e}"))
}

/// §62.3 — a listed font file's bytes, base64, for the export to embed from.
#[tauri::command]
pub async fn font_file_bytes(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use base64::Engine;
        if !is_listed(&listed(), &path) {
            return Err("That font is not one of this computer's installed fonts.".to_string());
        }
        let data = std::fs::read(&path).map_err(|e| format!("Could not read the font file: {e}"))?;
        Ok(base64::engine::general_purpose::STANDARD.encode(data))
    })
    .await
    .map_err(|e| format!("Reading the font failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn face(path: &str) -> FontFace {
        FontFace {
            family: "Test".into(),
            post_script_name: "Test-Regular".into(),
            weight: 400,
            italic: false,
            monospaced: false,
            path: path.into(),
            index: 0,
        }
    }

    #[test]
    fn only_a_listed_path_may_be_read() {
        let faces = [face("/Library/Fonts/Test.ttf")];
        assert!(is_listed(&faces, "/Library/Fonts/Test.ttf"));
        assert!(!is_listed(&faces, "/etc/passwd"), "an arbitrary file is refused");
        assert!(!is_listed(&faces, "/Library/Fonts/Test.ttf/../../../etc/passwd"), "a path built FROM a listed one is refused");
        assert!(!is_listed(&[], "/Library/Fonts/Test.ttf"), "nothing listed, nothing readable");
    }

    #[test]
    fn this_computer_lists_fonts_with_names_and_files() {
        // ⚠ A real enumeration: every desktop OS this ships on has fonts, so an
        // empty list is a broken enumerator, not an empty machine.
        let faces = enumerate();
        assert!(faces.len() > 10, "only {} faces listed", faces.len());
        assert!(faces.iter().all(|f| !f.family.is_empty() && !f.path.is_empty()));
        let odd: Vec<_> = faces.iter().filter(|f| !(1..=1000).contains(&f.weight)).map(|f| (f.family.as_str(), f.weight, f.path.as_str())).collect();
        assert!(odd.is_empty(), "weights outside 1-1000: {odd:?}");
        let private: Vec<_> = faces.iter().filter(|f| f.family.starts_with('.')).map(|f| f.family.as_str()).collect();
        assert!(private.is_empty(), "the OS's hidden families are listed: {private:?}");
        // ⚠ A private face can carry a PUBLIC-looking English name: macOS's system
        // font (SFNS.ttf) is listed as "System Font" while its PostScript name and
        // its other family names start with `.`. Checked against the raw database,
        // so this also fails if the face merely moved under a different label.
        let mut raw = fontdb::Database::new();
        raw.load_system_fonts();
        let leaked: Vec<_> = raw
            .faces()
            .filter(|i| i.post_script_name.starts_with('.') || i.families.iter().any(|(n, _)| n.starts_with('.')))
            .filter_map(|i| match &i.source {
                fontdb::Source::File(p) | fontdb::Source::SharedFile(p, _) => Some((p.to_string_lossy().into_owned(), i.index)),
                fontdb::Source::Binary(_) => None,
            })
            .filter(|(p, idx)| faces.iter().any(|f| &f.path == p && f.index == *idx))
            .collect();
        assert!(leaked.is_empty(), "private faces listed under a public name: {leaked:?}");
    }

    #[test]
    fn a_dot_family_is_the_os_s_own() {
        assert!(is_private_family(".SF NS"));
        assert!(is_private_family(".LastResort"));
        assert!(!is_private_family("Helvetica"));
        assert!(!is_private_family("Arial.Narrow"), "only a LEADING dot marks it");
    }
}
