//! §H4b's packaging spike — is a bundled Tesseract reachable from Rust?
//!
//! ## ⚠⚠⚠ WHY THIS IS A VERSION STRING AND NOT RECOGNITION CODE
//!
//! `spec_hard.md` §H4b: *"the packaging risk is real and must be resolved before
//! writing recognition code … a Rust command that returns a version string from
//! a bundled build on all three targets. If that cannot be made to work,
//! everything after it is wasted, so it is first."* This is that command, and
//! nothing more. `ocr_page` is not here on purpose.
//!
//! ## ⚠⚠ A SIDECAR, NOT A LINKED LIBRARY — AND THAT CHANGED THE RISK
//!
//! §H4b assumed linking `libtesseract` + `leptonica` into the Rust binary, and
//! named that as the failure mode. **Shipping the `tesseract` EXECUTABLE as a
//! Tauri `externalBin` removes it**: no build-time headers, no `-sys` crate, no
//! version skew between what a developer has installed and what CI has, and no
//! C++ ABI in this process at all. What is left is an ordinary
//! `std::process::Command`.
//!
//! ⚠ It is not free. The cost moved from *linking* to *acquiring a relocatable
//! binary per target*, which `tools/ocr-sidecar.mjs` does for macOS and
//! documents for the other two. ⚠⚠ And it is a real cost: measured, Homebrew's
//! `tesseract` loads **fifteen** non-system dylibs by absolute path, so a
//! sidecar copied without relocation runs perfectly on the developer's machine
//! and on no other one.
//!
//! ## ⚠⚠ AND THE SHAPE FITS WHAT §H4c ASKED FOR
//!
//! §H4c wants `OcrWord { text, confidence, bounds }`. The CLI's `tsv` output is
//! literally those columns — `level page block par line word left top width
//! height conf text` — so the process boundary costs no fidelity. It was the
//! *library* route that would have needed the iterator API.
//!
//! ## ⚠ WHAT THIS FILE REFUSES TO DO
//!
//! **Absence is reported, never inferred and never fatal.** A checkout with no
//! staged sidecar still compiles, still runs, and answers *"OCR is unavailable
//! on this build"* with the reason.
//!
//! ⚠⚠ **THAT IS ONLY TRUE BECAUSE THE SIDECAR IS DECLARED IN A SEPARATE CONFIG,
//! AND IT WAS MEASURED RATHER THAN ASSUMED.** `externalBin` in
//! `tauri.conf.json` makes `src-tauri/binaries/` a **hard build prerequisite**:
//! `tauri-build`'s script exits 1 with *"resource path
//! `binaries/tesseract-<triple>` doesn't exist"* and **the crate does not
//! compile at all** — not a warning, not a skipped test, no Rust. So the
//! declaration lives in `src-tauri/tauri.ocr.conf.json`, merged with
//! `--config` at packaging time only.
//!
//! ▶ This paragraph asserted the opposite for about an hour, because it was
//! written from the design rather than from a run. The control that caught it:
//! move `binaries/` away and run `cargo test`.

pub mod tsv;

use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::{AppHandle, Manager};

/// What this build can tell the user about OCR.
#[derive(serde::Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OcrEngine {
    /// True only when a binary was found AND answered.
    pub available: bool,
    /// e.g. `"5.5.3"`. `None` when unavailable.
    pub version: Option<String>,
    /// Language codes the bundled `tessdata` actually contains.
    ///
    /// ⚠⚠ Read from the engine, not from a constant. A staged sidecar whose
    /// `tessdata` was trimmed to save 18 MB would otherwise advertise languages
    /// it cannot load, and the failure would arrive on a user's 86-sheet set.
    pub languages: Vec<String>,
    /// Why it is unavailable. `None` when it is available.
    ///
    /// ⚠ A sentence, not a code. This reaches a dialog, and *"OCR is not
    /// available in this build"* with no reason is the shape that gets filed as
    /// "OCR is broken".
    pub reason: Option<String>,
}

impl OcrEngine {
    fn missing(reason: impl Into<String>) -> Self {
        Self { available: false, version: None, languages: Vec::new(), reason: Some(reason.into()) }
    }
}

/// The version, from `tesseract --version`'s first line.
///
/// ⚠ The command prints its dependencies underneath — `leptonica-1.87.0`, the
/// codec list, `Found NEON` — so a naive "find a number" over the whole output
/// reports leptonica's version as Tesseract's.
pub fn parse_version(stdout: &str) -> Option<String> {
    let first = stdout.lines().next()?.trim();
    let rest = first.strip_prefix("tesseract")?.trim();
    if rest.is_empty() { None } else { Some(rest.to_string()) }
}

/// The language codes from `tesseract --list-langs`.
///
/// ⚠ The first line is a HEADER naming the tessdata directory, and it ends in a
/// count in parentheses — `List of available languages in "…" (1):`. Taking
/// every line would offer the user a language called `List`.
pub fn parse_langs(stdout: &str) -> Vec<String> {
    stdout
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("List of available languages"))
        .map(str::to_string)
        .collect()
}

/// Where a PACKAGED build keeps the engine and its language data.
///
/// ⚠⚠ **Tauri strips the target triple when it bundles an `externalBin`**, so
/// the file staged as `tesseract-aarch64-apple-darwin` is `tesseract` beside the
/// app executable at run time. Looking for the staged name in a shipped bundle
/// finds nothing and reports OCR as unavailable on a build that has it.
///
/// ## ⚠⚠⚠ THE DATA IS WHEREVER TAURI PUT THE RESOURCES — AND ON LINUX THIS NEVER LOOKED THERE
///
/// The binary is always beside the executable. The `tessdata` resource is not:
///
/// | platform | where Tauri installs resources |
/// |---|---|
/// | Windows | the executable's own directory |
/// | macOS   | `Contents/Resources/`, one directory ACROSS from `Contents/MacOS/` |
/// | Linux   | `<exe_dir>/../lib/<productName>/` — `/usr/lib/Amalgative Redline/`, or `$APPDIR/usr/lib/…` in an AppImage |
///
/// This looked only beside the executable and in `../Resources`, so **a Linux
/// package would have reported OCR unavailable** — "no language data" — over a
/// correctly bundled `tessdata`. Measured 2026-09-13 from Tauri's own source at
/// the versions this app locks: `tauri-utils` 2.9.3 `resource_dir_from` resolves
/// `../lib/{package_info.name}`, and `tauri-codegen` 2.6.3 sets that name to
/// `productName`. ⚠ Never run on Linux: the OCR sidecar postdates the last
/// Linux package (2026-08-31).
///
/// ▶ So `resource_dir` is **Tauri's own answer**, handed in by the command from
/// its `AppHandle`, rather than a second copy of the product name spelled here.
/// Pure over its inputs, so every layout is tested on any host.
fn packaged(exe: &Path, resource_dir: Option<&Path>) -> Option<(PathBuf, PathBuf)> {
    let dir = exe.parent()?.to_path_buf();
    let bin = dir.join(if cfg!(windows) { "tesseract.exe" } else { "tesseract" });
    let mut candidates = vec![dir.join("tessdata")];
    if let Some(r) = resource_dir {
        candidates.push(r.join("tessdata"));
    }
    /* macOS when no resource dir was handed in: `Contents/MacOS/../Resources`. */
    candidates.push(dir.join("../Resources/tessdata"));
    /* ⚠ First that EXISTS; otherwise the last candidate, so `probe` reports
       "no language data" with a real path in it rather than nothing at all. */
    let td = candidates.iter().find(|c| c.exists()).cloned().or_else(|| candidates.last().cloned())?;
    Some((bin, td))
}

fn beside_exe(resource_dir: Option<&Path>) -> Option<(PathBuf, PathBuf)> {
    packaged(&std::env::current_exe().ok()?, resource_dir)
}

/// The staged tree in a working copy — **debug builds only**.
///
/// ⚠⚠ `CARGO_MANIFEST_DIR` is baked in at COMPILE time. In a release build it
/// would put the building machine's home directory into a shipped binary, where
/// it is at best dead weight and at worst a path that exists on the user's
/// machine and holds something else.
#[cfg(debug_assertions)]
fn in_workspace() -> Option<(PathBuf, PathBuf)> {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
    let triple = std::env::var("TARGET").unwrap_or_else(|_| current_triple().to_string());
    Some((dir.join(format!("tesseract-{triple}")), dir.join("tessdata")))
}
#[cfg(not(debug_assertions))]
fn in_workspace() -> Option<(PathBuf, PathBuf)> {
    None
}

/// This build's Tauri target triple, for the debug lookup above.
///
/// ⚠ Assembled from `cfg!` rather than read from a crate: it only has to match
/// what `tools/ocr-sidecar.mjs` wrote, and that script asks `rustc -vV`.
#[cfg(any(debug_assertions, test))]
fn current_triple() -> &'static str {
    match (std::env::consts::ARCH, std::env::consts::OS) {
        ("aarch64", "macos") => "aarch64-apple-darwin",
        ("x86_64", "macos") => "x86_64-apple-darwin",
        ("x86_64", "linux") => "x86_64-unknown-linux-gnu",
        ("aarch64", "linux") => "aarch64-unknown-linux-gnu",
        ("x86_64", "windows") => "x86_64-pc-windows-msvc",
        _ => "unknown",
    }
}

/// Ask a specific binary what it is.
///
/// ⚠ Separated from the lookup so a test can point it at a real Tesseract
/// without a Tauri app, and so the failure of the LOOKUP and the failure of the
/// BINARY are different sentences. "We could not find it" and "we found it and
/// it would not run" send somebody to different places.
pub fn probe(bin: &Path, tessdata: Option<&Path>) -> OcrEngine {
    if !bin.exists() {
        return OcrEngine::missing(format!("no OCR engine at {}", bin.display()));
    }
    let run = |args: &[&str]| {
        let mut c = Command::new(bin);
        c.args(args);
        /* ⚠ Set only when we HAVE a directory. Overwriting `TESSDATA_PREFIX`
           with an empty value on a system install makes a working engine stop
           finding its own data — a regression caused by the code that was
           trying to make it work. */
        if let Some(td) = tessdata {
            if td.exists() {
                c.env("TESSDATA_PREFIX", td);
            }
        }
        c.output()
    };

    let out = match run(&["--version"]) {
        Ok(o) => o,
        Err(e) => return OcrEngine::missing(format!("the OCR engine at {} would not start: {e}", bin.display())),
    };
    /* ⚠ `tesseract --version` writes to STDOUT on 5.x and to STDERR on some 4.x
       builds. Both are read, because a version probe that is wrong about where
       the answer goes reports a working engine as missing. */
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    let Some(version) = parse_version(&text) else {
        return OcrEngine::missing(format!(
            "the binary at {} answered, but not like Tesseract: {:?}",
            bin.display(),
            text.lines().next().unwrap_or("").chars().take(80).collect::<String>()
        ));
    };

    /*
     * ⚠⚠⚠ **THE CONFIG FILES ARE PART OF `tessdata`, AND WITHOUT THEM THE
     * ENGINE SILENTLY PRODUCES THE WRONG FORMAT.** Measured 2026-09-09 against
     * a real `.app` bundle: `tesseract page.png - tsv` with no `configs/tsv`
     * present wrote `read_params_file: Can't open tsv` to stderr, **exited 0**,
     * and printed PLAIN TEXT on stdout. Every word box and every confidence —
     * §H4c's whole `OcrWord` — gone, wearing a success code.
     *
     * ▶ The cause was a bundler glob — a star under `binaries/tessdata/` copies
     * the two `.traineddata` FILES and not the `configs/` DIRECTORY beside
     * them. It would have surfaced during recognition work as "the boxes are
     * missing", a long way from the line that caused it.
     *
     * ⚠⚠ The star is spelled out in prose above because **Rust block comments
     * NEST**: writing the glob literally opens an inner comment that the
     * closing `*` `/` then terminates, and the rest of the function silently
     * becomes a comment. That is this repo's fourth time — see
     * `reachability.rs`. The error names the OUTER comment as unterminated,
     * which points at the wrong line.
     *
     * ⚠ Checked only when we supplied the directory. A system install finds its
     * own configs, and demanding this of one would refuse a working engine.
     */
    if let Some(td) = tessdata {
        if td.exists() && !td.join("configs").join("tsv").exists() {
            return OcrEngine::missing(format!(
                "Tesseract {version} is present but its tessdata at {} has no configs/tsv — it would \
                 return plain text instead of word boxes, and exit 0 doing it. Re-run `npm run ocr:sidecar`.",
                td.display()
            ));
        }
    }

    let languages = match run(&["--list-langs"]) {
        Ok(o) => parse_langs(&format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))),
        Err(_) => Vec::new(),
    };
    /* ⚠⚠ An engine with no language data is NOT available. It answers
       `--version` perfectly and cannot recognise a single word, which is the
       most expensive way for this to fail: it fails at the end of a long run. */
    if languages.is_empty() {
        return OcrEngine::missing(format!(
            "Tesseract {version} is present but has no language data — the bundled tessdata is missing or empty"
        ));
    }
    OcrEngine { available: true, version: Some(version), languages, reason: None }
}

/// The bundled engine and its language data, or a sentence saying why not.
///
/// Split out so `ocr_page` and `engine` look in the SAME places. Two lookups
/// would eventually disagree, and the failure would be a version probe that
/// reports OCR as available over a binary the recognition path cannot find.
fn locate(resource_dir: Option<&Path>) -> Result<(PathBuf, PathBuf), String> {
    let mut tried: Vec<String> = Vec::new();
    for (bin, td) in [beside_exe(resource_dir), in_workspace()].into_iter().flatten() {
        if bin.exists() {
            return Ok((bin, td));
        }
        tried.push(bin.display().to_string());
    }
    Err(format!(
        "no OCR engine is bundled with this build. Run `npm run ocr:sidecar` to stage one. Looked in: {}",
        tried.join(", ")
    ))
}

/// Find the engine this build ships with, and ask it what it is.
pub fn engine(resource_dir: Option<&Path>) -> OcrEngine {
    match locate(resource_dir) {
        Ok((bin, td)) => probe(&bin, Some(&td)),
        Err(why) => OcrEngine::missing(why),
    }
}

/// A language code Tesseract will accept, and nothing else.
///
/// ⚠⚠ **THIS IS AN ARGUMENT-INJECTION GUARD, NOT A TYPO CHECK.** `lang` reaches
/// `-l <lang>` on a command line. A value of `--tessdata-dir` or a path would
/// become a FLAG rather than a language, pointing the engine wherever the
/// caller liked. Tesseract's own codes are lowercase ASCII with `+` joining
/// several (`eng+deu`) and a `_` in the script variants (`chi_sim`), so the
/// permitted set is exactly that and a leading `-` cannot occur.
fn valid_lang(lang: &str) -> bool {
    !lang.is_empty()
        && lang.len() <= 64
        && lang.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '+')
}

/// A temp file that removes itself, whatever happens.
///
/// ⚠ Tesseract reads an image from a PATH, so the raster has to land on disk.
/// A leaked one is a page of somebody's drawing left in the system temp
/// directory — on a 21-sheet run, twenty-one of them.
struct TempImage(PathBuf);

impl Drop for TempImage {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// §H4b's `ocr_page(image, lang) -> OcrPage`.
///
/// ⚠ `image_base64` follows this repo's existing convention for byte payloads
/// (`pdf_verify`, `pdf_sign`). A `Vec<u8>` over the IPC boundary is serialised
/// as a JSON ARRAY OF NUMBERS — roughly four bytes of transport per byte of
/// image, against base64's 1.33.
///
/// ⚠⚠ `dpi` and `page_rotation` are the CALLER's, carried straight through to
/// the result and **never given to the engine** — see the note at the `tsv`
/// argument, which is a measurement, not a preference. The CLI reports neither,
/// and a guessed DPI puts every word at twice its distance from the origin on a
/// 150-DPI scan.
#[tauri::command]
pub fn ocr_page(
    app: AppHandle,
    image_base64: String,
    lang: String,
    dpi: u32,
    page_rotation: u16,
) -> Result<tsv::OcrPage, String> {
    /* ⚠ `AppHandle` is injected by Tauri, so the JavaScript call is unchanged.
       The work is in `recognise`, which takes the resource dir as data so tests
       can drive it without a running app. */
    let resource_dir = app.path().resource_dir().ok();
    recognise(resource_dir.as_deref(), image_base64, lang, dpi, page_rotation)
}

/// The body of [`ocr_page`], over an explicit resource dir.
fn recognise(
    resource_dir: Option<&Path>,
    image_base64: String,
    lang: String,
    dpi: u32,
    page_rotation: u16,
) -> Result<tsv::OcrPage, String> {
    use base64::Engine as _;
    if !valid_lang(&lang) {
        return Err(format!("{lang:?} is not a language code"));
    }
    /* ⚠ The payload is checked BEFORE the engine is looked for. It was the other
       way round from 71300d8 until 2026-09-14, so on a machine with no staged
       sidecar a bad payload was reported as "no OCR engine is bundled" — and
       `a_bad_base64_payload_is_refused_before_anything_runs` passed only where a
       sidecar happened to be staged. CI, which has none, is what showed it. */
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(image_base64.as_bytes())
        .map_err(|e| format!("the page image is not valid base64: {e}"))?;
    let (bin, td) = locate(resource_dir)?;

    /*
     * ⚠⚠⚠ **UNIQUE PER CALL, NOT PER PROCESS.** The first version named it
     * `amed-ocr-<pid>.png`, and cargo runs tests in THREADS: two calls in one
     * process wrote the same path, so one test read the other's image and both
     * results were somebody else's. It failed as *"the sheet number must be
     * recognised, got: [gm, es, NYY]"* — which reads as a recognition problem
     * and is a filename problem. The same shape as this session's
     * `docusign::commands` flake, one module over.
     */
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let path = std::env::temp_dir().join(format!("amed-ocr-{}-{n}.png", std::process::id()));
    let tmp = TempImage(path.clone());
    std::fs::write(&tmp.0, &bytes).map_err(|e| format!("could not stage the page image: {e}"))?;

    let mut cmd = Command::new(&bin);
    /* ⚠ `-` is the OUTPUT base, meaning stdout; `tsv` is the config name, which
       is why `tessdata/configs/tsv` has to be bundled. Without it Tesseract
       prints PLAIN TEXT and exits 0 — see `docs/OCR_SIDECAR.md`. */
    cmd.arg(&tmp.0).arg("-").arg("-l").arg(&lang);
    /*
     * ⚠⚠⚠ **`--dpi` IS DELIBERATELY NOT PASSED, AND THE OBVIOUS THING IS THE
     * WRONG THING.** Telling Tesseract the render DPI is intuitive, documented
     * and makes recognition **worse** — measured on
     * `fixtures/BB_TEST_P1.png`, 2026-09-09:
     *
     * | argument | level-5 rows with alphanumeric text |
     * |---|---|
     * | none | **9** |
     * | `--dpi 96` | **0** |
     * | `--dpi 300` | **0** |
     *
     * Setting a user-defined DPI suppresses Tesseract's own resolution
     * estimate, and with it the upscaling that estimate drives. A sheet whose
     * glyphs are twelve pixels tall is then processed at twelve pixels and
     * nothing is recognised at all. ⚠ It does not error, it returns an empty
     * page — a clean run that found nothing, which is indistinguishable from a
     * blank sheet.
     *
     * ⚠ `dpi` is still a parameter and still carried into the result: the
     * px-to-pt conversion in `src/engine/ocr/textLayer.ts` needs it. What it
     * must not do is reach the engine.
     */
    cmd.arg("tsv");
    if td.exists() {
        cmd.env("TESSDATA_PREFIX", &td);
    }

    let out = cmd.output().map_err(|e| format!("the OCR engine would not start: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "the OCR engine refused this page: {}",
            String::from_utf8_lossy(&out.stderr).trim().chars().take(200).collect::<String>()
        ));
    }
    tsv::parse_tsv(&String::from_utf8_lossy(&out.stdout), &lang, dpi, page_rotation)
}

/// §H4b's spike command. ⚠ Returns a REPORT, never an error: "OCR is not
/// available" is an answer the dialog has to render, not an exception.
#[tauri::command]
pub fn ocr_engine(app: AppHandle) -> OcrEngine {
    /* ⚠ `AppHandle` is injected by Tauri, so the JavaScript call is unchanged. */
    let resource_dir = app.path().resource_dir().ok();
    engine(resource_dir.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A throwaway tree for one layout, removed on drop. No `tempfile` crate —
    /// this module has no dev-dependencies and a layout test does not need one.
    struct Tree(PathBuf);
    impl Tree {
        fn new(tag: &str) -> Self {
            let root = std::env::temp_dir().join(format!("amed-ocr-layout-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            std::fs::create_dir_all(&root).unwrap();
            Tree(root)
        }
        /// Create a file (and its parents) under the tree, return its path.
        fn file(&self, rel: &str) -> PathBuf {
            let p = self.0.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, b"x").unwrap();
            p
        }
    }
    impl Drop for Tree {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Same file, compared through canonicalisation — `..` in a candidate path
    /// must not make two routes to one directory read as different.
    fn same(a: &Path, b: &Path) -> bool {
        a.canonicalize().ok() == b.canonicalize().ok() && a.canonicalize().is_ok()
    }

    /// ⚠⚠⚠ THE LAYOUT THIS FUNCTION NEVER LOOKED AT. A Linux package installs the
    /// binary in `usr/bin` and the resources in `usr/lib/<productName>` — with a
    /// SPACE, because the product name has one.
    #[test]
    fn linux_package_finds_tessdata_in_taurus_resource_dir() {
        let t = Tree::new("linux");
        let exe = t.file("usr/bin/amalgative-redline");
        let td = t.file("usr/lib/Amalgative Redline/tessdata/eng.traineddata");
        let res = t.0.join("usr/lib/Amalgative Redline");
        let (bin, found) = packaged(&exe, Some(&res)).unwrap();
        assert!(same(&found, td.parent().unwrap()), "found {found:?}, wanted {:?}", td.parent());
        assert_eq!(bin, t.0.join("usr/bin").join(if cfg!(windows) { "tesseract.exe" } else { "tesseract" }));
    }

    /// ⚠⚠ THE DEFECT, PINNED: the same Linux tree WITHOUT Tauri's resource dir —
    /// which is what the old lookup had — must NOT find the data. If this ever
    /// passes, the test above is no longer about the resource dir at all.
    #[test]
    fn linux_package_without_the_resource_dir_does_not_find_it() {
        let t = Tree::new("linux-old");
        let exe = t.file("usr/bin/amalgative-redline");
        let td = t.file("usr/lib/Amalgative Redline/tessdata/eng.traineddata");
        let (_, found) = packaged(&exe, None).unwrap();
        assert!(!same(&found, td.parent().unwrap()), "the old candidates reached the Linux resource dir: {found:?}");
        assert!(!found.join("eng.traineddata").exists(), "{found:?}");
    }

    /// An AppImage is the same shape under `$APPDIR` — Tauri hands in
    /// `$APPDIR/usr/lib/<productName>`, which this receives, not derives.
    #[test]
    fn appimage_finds_tessdata_under_appdir() {
        let t = Tree::new("appimage");
        let exe = t.file("squashfs-root/usr/bin/amalgative-redline");
        let td = t.file("squashfs-root/usr/lib/Amalgative Redline/tessdata/eng.traineddata");
        let res = t.0.join("squashfs-root/usr/lib/Amalgative Redline");
        let (_, found) = packaged(&exe, Some(&res)).unwrap();
        assert!(same(&found, td.parent().unwrap()), "{found:?}");
    }

    /// macOS, both ways: with Tauri's resource dir, and WITHOUT one (the old path,
    /// `Contents/MacOS/../Resources`), which must keep working.
    #[test]
    fn macos_bundle_finds_tessdata_across_in_resources() {
        let t = Tree::new("macos");
        let exe = t.file("Redline.app/Contents/MacOS/amalgative-redline");
        let td = t.file("Redline.app/Contents/Resources/tessdata/eng.traineddata");
        let res = t.0.join("Redline.app/Contents/Resources");
        let (_, with) = packaged(&exe, Some(&res)).unwrap();
        let (_, without) = packaged(&exe, None).unwrap();
        assert!(same(&with, td.parent().unwrap()), "{with:?}");
        assert!(same(&without, td.parent().unwrap()), "the no-handle macOS route regressed: {without:?}");
    }

    /// Windows: resources ARE the executable's directory, so flat wins first.
    #[test]
    fn windows_flat_finds_tessdata_beside_the_exe() {
        let t = Tree::new("windows");
        let exe = t.file("Amalgative Redline/amalgative-redline.exe");
        let td = t.file("Amalgative Redline/tessdata/eng.traineddata");
        let res = t.0.join("Amalgative Redline");
        let (_, found) = packaged(&exe, Some(&res)).unwrap();
        assert!(same(&found, td.parent().unwrap()), "{found:?}");
    }

    /// The real thing, on 2026-09-09, so the parser is pinned to output nobody
    /// paraphrased.
    const REAL_VERSION: &str = "tesseract 5.5.3\n leptonica-1.87.0\n  libgif 5.2.2 : libjpeg 8d (libjpeg-turbo 3.1.3) : libpng 1.6.58 : libtiff 4.7.2 : zlib 1.2.12 : libwebp 1.6.0 : libopenjp2 2.5.4\n Found NEON\n";

    /// ⚠⚠ The dependency lines carry version numbers too, and leptonica's comes
    /// SECOND — a parser that scanned for the first `x.y.z` in the whole output
    /// would be right, and one that scanned for the last would report
    /// `2.5.4`, which is openjpeg's.
    #[test]
    fn the_version_is_tesseracts_and_not_a_dependencys() {
        assert_eq!(parse_version(REAL_VERSION).as_deref(), Some("5.5.3"));
        assert!(!REAL_VERSION.contains("5.5.3\n leptonica-5.5.3"), "the fixture must contain OTHER versions or this proves nothing");
        assert!(REAL_VERSION.contains("1.87.0") && REAL_VERSION.contains("2.5.4"));
    }

    #[test]
    fn something_that_is_not_tesseract_is_not_read_as_tesseract() {
        assert_eq!(parse_version("GNU bash, version 5.2.37\n"), None);
        assert_eq!(parse_version(""), None);
        // ⚠ The word alone, with no version after it, is not a version.
        assert_eq!(parse_version("tesseract\n"), None);
    }

    /// ⚠⚠ The header names the tessdata PATH, so it is the longest line in the
    /// output and the one most likely to be mistaken for data.
    #[test]
    fn the_language_list_drops_its_header() {
        let out = "List of available languages in \"/opt/x/tessdata/\" (2):\neng\nosd\n";
        assert_eq!(parse_langs(out), vec!["eng".to_string(), "osd".to_string()]);
    }

    #[test]
    fn a_missing_binary_is_a_sentence_naming_the_path_it_looked_at() {
        let e = probe(Path::new("/nonexistent/tesseract"), None);
        assert!(!e.available);
        assert!(e.reason.as_deref().unwrap_or("").contains("/nonexistent/tesseract"), "{e:?}");
        assert!(e.version.is_none());
    }

    /**
     * ⚠⚠⚠ **A BINARY THAT ANSWERS AND IS NOT TESSERACT MUST BE REFUSED.** The
     * lookup ends at `tesseract` on `PATH` in a dev build, and `PATH` is not
     * ours. Something else of that name that exits 0 would otherwise be
     * reported as a working OCR engine.
     */
    #[test]
    fn a_binary_that_is_not_tesseract_is_refused_by_its_output() {
        let sh = Path::new("/bin/echo");
        if !sh.exists() {
            return;
        }
        let e = probe(sh, None);
        assert!(!e.available, "echo must not pass as an OCR engine: {e:?}");
        assert!(e.reason.as_deref().unwrap_or("").contains("not like Tesseract"), "{e:?}");
    }

    /**
     * ⚠⚠ **THE SPIKE'S OWN GATE, and it SKIPS rather than fails on a clone
     * without a staged sidecar.** A test that demanded the binary would make
     * `cargo test` impossible on a fresh checkout — and `src-tauri/binaries/`
     * is gitignored precisely so it is not in one.
     *
     * ▶ Run `npm run ocr:sidecar` and this becomes the answer to §H4b's
     * question: a version string, out of a relocatable bundled build, through
     * Rust.
     */
    /**
     * ⚠⚠⚠ **THE FORMAT CHECK, AND IT IS BEHAVIOURAL RATHER THAN STATIC.** The
     * `configs/tsv` test in `probe` asks whether a file is there; this asks
     * whether the engine actually emits the columns §H4c needs. They fail
     * differently and both are worth having — a `configs/tsv` that existed and
     * was empty would pass the first.
     *
     * ⚠ Skips without a staged sidecar, like the gate below.
     */
    #[test]
    fn the_staged_sidecar_emits_word_boxes_and_not_prose() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
        let bin = dir.join(format!("tesseract-{}", current_triple()));
        let img = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../fixtures/BB_TEST_P1.png");
        if !bin.exists() || !img.exists() {
            eprintln!("SKIP — no staged sidecar or no fixture");
            return;
        }
        let out = Command::new(&bin)
            .env("TESSDATA_PREFIX", dir.join("tessdata"))
            .args([img.to_str().unwrap(), "-", "tsv"])
            .output()
            .expect("the staged sidecar must run");
        let text = String::from_utf8_lossy(&out.stdout);
        /* ⚠⚠ The HEADER is the tell. Plain-text output exits 0 and contains
           real words too, so asserting "we got some text" would pass on the
           exact failure this test exists for. */
        assert!(
            text.starts_with("level\tpage_num\tblock_num"),
            "expected TSV word boxes, got: {:?}",
            text.chars().take(120).collect::<String>()
        );
        /* ⚠ And the columns §H4c names, by name — `conf` and the box. */
        for col in ["left", "top", "width", "height", "conf", "text"] {
            assert!(text.lines().next().unwrap_or("").contains(col), "the TSV header must carry `{col}`");
        }
    }

    /**
     * ⚠⚠ **AN ARGUMENT-INJECTION GUARD, NOT A TYPO CHECK.** `lang` reaches
     * `-l <lang>` on a command line, so a value beginning `--` is a FLAG. The
     * accepted set is exactly Tesseract's own code shape.
     */
    #[test]
    fn a_language_code_cannot_be_a_command_line_flag() {
        assert!(valid_lang("eng"));
        assert!(valid_lang("eng+deu"), "several languages join with +");
        assert!(valid_lang("chi_sim"), "script variants carry an underscore");
        assert!(!valid_lang("--tessdata-dir"), "a flag must never pass");
        assert!(!valid_lang("../../etc/passwd"), "nor a path");
        assert!(!valid_lang("eng deu"), "nor a second argument smuggled in a space");
        assert!(!valid_lang(""), "nor nothing at all");
    }

    /**
     * ⚠⚠⚠ **THE END-TO-END GATE: a real raster in, real words out.**
     *
     * Everything else in this module tests a piece. This is the only test that
     * runs the staged sidecar over an actual image and reads the answer back
     * through the parser — the path `ocr_page` is.
     *
     * ⚠ Skips on the BINARY being absent, never on the answer being empty.
     * `the_staged_sidecar_answers_if_it_is_here` was written the second way
     * once, and skipped on exactly the defect it existed to catch.
     */
    #[test]
    fn a_real_page_recognises_real_words() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
        let img = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../fixtures/BB_TEST_P1.png");
        if !dir.join(format!("tesseract-{}", current_triple())).exists() || !img.exists() {
            eprintln!("SKIP - no staged sidecar or no fixture; run `npm run ocr:sidecar`");
            return;
        }
        use base64::Engine as _;
        let b64 = base64::engine::general_purpose::STANDARD.encode(std::fs::read(&img).unwrap());
        let page = recognise(None, b64, "eng".into(), 300, 0).expect("a staged sidecar must recognise this page");

        let words: Vec<String> = page.lines.iter().flat_map(|l| l.words.iter()).map(|w| w.text.clone()).collect();
        assert!(!words.is_empty(), "no words at all came back");
        // ⚠ A specific string that is PRINTED on the fixture, not "some text".
        // A page of mojibake would satisfy a length check.
        assert!(
            words.iter().any(|w| w.contains("A101")),
            "the sheet number must be recognised, got: {words:?}"
        );
        assert!(
            words.iter().any(|w| w.eq_ignore_ascii_case("revision")),
            "and the word `revision`, got: {words:?}"
        );
        // ⚠ The image size comes from the level-1 row, so a non-zero one proves
        // the structural rows were read as well as the words.
        assert!(page.image_dimensions.width > 0 && page.image_dimensions.height > 0, "{page:?}");
        assert_eq!(page.dpi, 300);
    }

    /// ⚠ A page image that is not an image is REFUSED with the engine's own
    /// words, not returned as an empty page. An empty page and a failed run
    /// look identical to a caller.
    #[test]
    fn something_that_is_not_an_image_is_refused() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
        if !dir.join(format!("tesseract-{}", current_triple())).exists() {
            eprintln!("SKIP - no staged sidecar");
            return;
        }
        use base64::Engine as _;
        let junk = base64::engine::general_purpose::STANDARD.encode(b"not a png at all");
        assert!(recognise(None, junk, "eng".into(), 300, 0).is_err());
    }

    #[test]
    fn a_bad_base64_payload_is_refused_before_anything_runs() {
        let e = recognise(None, "!!!not base64!!!".into(), "eng".into(), 300, 0).unwrap_err();
        assert!(e.contains("base64"), "{e}");
    }

    #[test]
    fn the_staged_sidecar_answers_if_it_is_here() {
        /*
         * ⚠⚠⚠ **THE SKIP IS DECIDED BY THE BINARY'S EXISTENCE, NOT BY
         * `available`.** The first draft skipped on `!e.available`, and that is
         * a guard that cannot fail: `probe` refusing a staged-but-BROKEN engine
         * — exactly what this test is for — sets `available: false`, so the
         * test skipped and reported green.
         *
         * ▶ Measured: with `configs/tsv` moved away, the behavioural sibling
         * test FAILED and this one PASSED, on the same defect. **A skip
         * condition that overlaps the failure condition is a vacuous guard
         * wearing a reasonable-looking escape hatch.** Absent is a skip; present
         * and unhealthy is a failure.
         */
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
        if !dir.join(format!("tesseract-{}", current_triple())).exists() {
            eprintln!("SKIP — no staged sidecar; run `npm run ocr:sidecar`");
            return;
        }
        let e = engine(None);
        assert!(e.available, "a staged sidecar must answer: {e:?}");
        assert!(e.version.is_some(), "{e:?}");
        assert!(e.languages.iter().any(|l| l == "eng"), "the staged tessdata must carry eng: {e:?}");
        assert!(e.reason.is_none(), "an available engine must not also carry a reason: {e:?}");
    }
}
