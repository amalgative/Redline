use std::path::PathBuf;

/// Read a UTF-8 text file (used by settings import).
#[tauri::command]
pub fn read_text_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// Write a UTF-8 text file (used by settings export).
#[tauri::command]
pub fn write_text_file(path: String, contents: String) -> Result<(), String> {
    std::fs::write(&path, contents).map_err(|e| e.to_string())
}

/// APPEND to a UTF-8 text file, creating it when absent (spec §55 — the hot
/// folder's audit log).
///
/// ⚠⚠ **A real append, not read-modify-write, and the difference is the whole
/// reason this command exists beside `write_text_file`.** A daemon's audit log
/// grows for as long as the daemon runs. Rewriting the whole of it once per
/// processed file is O(n²), and — far worse — it puts every record already
/// written at risk of a crash mid-write: `fs::write` truncates first, so an
/// interruption leaves a log shorter than it was. The one thing a record of
/// unattended work must not do is lose the part that is already true.
///
/// ⚠ `create(true).append(true)` also means two writers interleave at line
/// granularity on POSIX rather than overwriting each other, which is what makes
/// the JSONL format safe if a second hot folder is ever pointed at one log.
#[tauri::command]
pub fn append_text_file(path: String, contents: String) -> Result<(), String> {
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("{path}: {e}"))?;
    f.write_all(contents.as_bytes()).map_err(|e| format!("{path}: {e}"))
}

/// Write raw bytes (base64-encoded) to a file (used by PDF save/export).
#[tauri::command]
pub fn write_file_bytes(path: String, base64_data: String) -> Result<(), String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_data.as_bytes())
        .map_err(|e| e.to_string())?;
    std::fs::write(&path, bytes).map_err(|e| e.to_string())
}

const UNSAFE_ATTACHMENT_EXTS: &[&str] = &[
    "exe", "msi", "bat", "cmd", "com", "scr", "pif", "vbs", "vbe", "js", "jse", "wsf", "wsh",
    "ps1", "psm1", "sh", "bash", "zsh", "csh", "ksh", "app", "dmg", "pkg", "deb", "rpm",
    "appimage", "run", "jar", "hta", "cpl", "reg", "lnk", "url", "desktop", "command", "tool",
    "action", "workflow",
];

fn validate_and_stage_attachment(
    dir: &std::path::Path,
    name: &str,
    bytes: &[u8],
) -> Result<PathBuf, String> {
    let raw_base = name
        .rsplit(['/', '\\'])
        .next()
        .and_then(|s| PathBuf::from(s).file_name().map(|f| f.to_string_lossy().into_owned()))
        .unwrap_or_default();
    let sanitized: String = raw_base
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control()
            {
                '_'
            } else {
                c
            }
        })
        .collect();
    let sanitized = sanitized.trim_matches(|c: char| c == ' ' || c == '.');
    if sanitized.is_empty() || sanitized == "." || sanitized == ".." {
        return Err("Refusing to open an attachment with an invalid filename.".to_string());
    }
    if let Some(ext) = std::path::Path::new(sanitized)
        .extension()
        .and_then(|e| e.to_str())
    {
        let lower = ext.to_ascii_lowercase();
        if UNSAFE_ATTACHMENT_EXTS.contains(&lower.as_str()) {
            return Err(format!(
                "Cannot open executable or script attachment (.{lower}) directly. Use Save a copy… instead."
            ));
        }
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("could not create temporary folder: {e}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let dest = dir.join(format!("{stamp}-{sanitized}"));
    std::fs::write(&dest, bytes).map_err(|e| format!("could not write temporary attachment: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o600));
    }
    Ok(dest)
}

/// Write a sanitized temporary copy of a PDF attachment and open it in the OS default viewer.
#[tauri::command]
pub fn open_attachment_temp(name: String, base64_bytes: String) -> Result<(), String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_bytes.as_bytes())
        .map_err(|e| format!("attachment data could not be decoded: {e}"))?;
    let dir = std::env::temp_dir().join("amalgative-redline-attachments");
    let path = validate_and_stage_attachment(&dir, &name, &bytes)?;
    #[cfg(target_os = "linux")]
    let mut cmd = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(&path);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = std::process::Command::new("open");
        c.arg(&path);
        c
    };
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "start", ""]);
        c.arg(&path);
        c
    };
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("could not launch default application: {e}"))
}

/* ── Folder panel: Explorer mode (Feature_list.md §1652-1662) ─────────────── */

/// One entry in a browsed directory.
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct DirEntryInfo {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    /// Bytes; 0 for directories.
    pub size: u64,
}

/// The metadata to describe a directory entry BY — following symlinks, with the
/// link itself as a fallback.
///
/// ⚠⚠ **`DirEntry::metadata()` does NOT follow symlinks — it is `lstat`**, and
/// the comment at the `list_dir` call site claimed the exact opposite from the
/// day it was ported (`4c30716`, 2026-08-12) until 2026-08-27.
/// What it reports for a link is the LINK: `is_dir` **false** even when the
/// target is a directory, and a `len()` that is the length of the target PATH
/// rather than the size of anything. Measured: a link to a 41-byte file reports
/// 8, and a link to a directory reports `is_dir=false`.
///
/// ⚠ Three failures came out of that one word, and only the first is cosmetic:
/// a symlinked file shows a nonsense size in the chooser; a symlinked FOLDER is
/// not navigable there; and in `list_directory` it disappears from the Explorer
/// altogether, because `is_listable` sends a non-directory through the
/// `.pdf`/`.amed` extension test, which a folder name fails. ⚠⚠ It also cost
/// this project two weeks: four symlinked fixtures listed as "32 B", read as
/// empty placeholders, and written into the handoff as a PHYSICAL block on D9 —
/// while the 185 tests they gate had been passing the whole time.
///
/// ⚠ **A BROKEN link must still list.** `fs::metadata` fails on one, so falling
/// back to the link's own metadata is deliberate rather than tidy: a dead entry
/// the user can see and delete beats one that silently is not there. Same
/// reasoning as `delete_path`'s `symlink_metadata` — report the link as itself
/// rather than as a missing target.
fn entry_metadata(entry: &std::fs::DirEntry) -> std::io::Result<std::fs::Metadata> {
    std::fs::metadata(entry.path()).or_else(|_| entry.metadata())
}

/// Is this a file the Explorer should offer to open?
///
/// Deliberately narrow: the panel exists to open DOCUMENTS, and listing every
/// file in a project folder buries three drawings under two hundred CAD
/// backups. Directories always pass, so the user can still navigate through a
/// folder that holds nothing openable.
fn is_listable(name: &str, is_dir: bool) -> bool {
    if is_dir {
        // A dot-directory is navigable but never useful here, and hiding them
        // keeps `.git` out of a repo folder the user is browsing.
        return !name.starts_with('.');
    }
    let lower = name.to_ascii_lowercase();
    (lower.ends_with(".pdf") || lower.ends_with(".amed")) && !name.starts_with('.')
}

/// Sort a listing the way a file browser does: directories first, then by name,
/// case-insensitively.
///
/// ⚠ Case-insensitive on purpose. The OS hands entries back in an order that is
/// filesystem-dependent (and on APFS, effectively arbitrary), so without this a
/// drawing set lists differently on two machines.
fn sort_entries(entries: &mut [DirEntryInfo]) {
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
}

/// List a directory's sub-folders and openable documents.
///
/// Not recursive: the panel navigates one level at a time, so a folder holding a
/// large tree costs one cheap read rather than a full walk the user never asked
/// for.
#[tauri::command]
pub fn list_directory(path: String) -> Result<Vec<DirEntryInfo>, String> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(&path).map_err(|e| e.to_string())? {
        // One unreadable entry (a permission-denied mount point, a broken
        // symlink) must not fail the whole listing.
        let Ok(entry) = entry else { continue };
        let name = entry.file_name().to_string_lossy().to_string();
        let Ok(meta) = entry_metadata(&entry) else { continue };
        let is_dir = meta.is_dir();
        if !is_listable(&name, is_dir) {
            continue;
        }
        out.push(DirEntryInfo {
            name,
            path: entry.path().to_string_lossy().to_string(),
            is_dir,
            size: if is_dir { 0 } else { meta.len() },
        });
    }
    sort_entries(&mut out);
    Ok(out)
}

/// The parent of `path`, or None at the filesystem root — so the panel can offer
/// "up" without the frontend doing path arithmetic per platform.
#[tauri::command]
pub fn parent_directory(path: String) -> Option<String> {
    std::path::Path::new(&path)
        .parent()
        .map(|p| p.to_string_lossy().to_string())
        .filter(|p| !p.is_empty())
}

/* ── The file chooser's filesystem (§13) ──────────────────────────────────────
 *
 * Ported from `amalgative_draft`, whose `FileChooser.tsx` is deliberately
 * host-agnostic: "an adapter, so this component belongs to no application".
 * What Rust owns here is the LISTING; every decision about what to SHOW is the
 * frontend's, which is what keeps those decisions testable without a window.
 *
 * ⚠⚠ **Separate from `list_directory` above, and it must stay separate.** That
 * one applies `is_listable`, which is "deliberately narrow: the panel exists to
 * open DOCUMENTS" — correct for the Explorer panel and WRONG for a chooser. A
 * chooser that hid files would hide the one the user is looking for, and in a
 * SAVE prompt it would hide the very file about to be overwritten.
 */

/// One entry in a chooser listing.
///
/// ⚠⚠ **`camelCase` ON THE WIRE, and Draft paid for this note.** serde
/// serialises a Rust field as it is spelled, so `is_dir` reached a TypeScript
/// reader expecting `isDir` as `undefined`, every entry was judged a FILE, and
/// the extension filter removed them all — a dialog listing nothing at all in a
/// directory full of folders, with no error anywhere. Tauri renames command
/// ARGUMENTS and does not touch return values, which is what hides this.
///
/// ⚠ `DirEntryInfo` above solves the same problem the other way, mapping
/// `is_dir` → `isDir` by hand in `commands.ts`. Both are fine; what is not fine
/// is assuming one convention while the other end uses the other.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntryDto {
    name: String,
    path: String,
    is_dir: bool,
    /// Bytes. Meaningless for a directory, and 0 there rather than absent so the
    /// frontend never has to branch on the shape.
    size: u64,
    /// Modified time, epoch milliseconds. 0 when the platform will not say.
    modified: i64,
    /// Hidden by convention — a leading dot. Reported rather than filtered, so
    /// "show hidden files" is the frontend's choice and not a second round trip.
    hidden: bool,
}

/// List a directory, unfiltered.
///
/// ⚠ **Unreadable ENTRIES are skipped, an unreadable DIRECTORY is an error.**
/// They are different things: one file they cannot see is not worth a message,
/// and a folder they cannot open is exactly what they need told.
#[tauri::command]
pub fn list_dir(path: String) -> Result<Vec<DirEntryDto>, String> {
    let read = std::fs::read_dir(&path).map_err(|e| format!("{path}: {e}"))?;
    let mut out = Vec::new();
    for entry in read.flatten() {
        // ⚠ `entry_metadata`, NOT `entry.metadata()`. The latter is `lstat` and
        // reports the LINK — see that helper for what it cost.
        let Ok(meta) = entry_metadata(&entry) else { continue };
        let name = entry.file_name().to_string_lossy().to_string();
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        out.push(DirEntryDto {
            hidden: name.starts_with('.'),
            path: entry.path().to_string_lossy().to_string(),
            name,
            is_dir: meta.is_dir(),
            size: if meta.is_dir() { 0 } else { meta.len() },
            modified,
        });
    }
    Ok(out)
}

/// The places the chooser offers down its left-hand side.
///
/// ⚠ **Only the ones that EXIST are returned.** A sidebar offering "Pictures" to
/// somebody who has no such folder is a dead link in the one surface whose whole
/// job is getting them somewhere.
#[tauri::command]
pub fn user_places() -> Vec<(String, String)> {
    let Some(home) = std::env::var("HOME").ok().map(PathBuf::from) else {
        return Vec::new();
    };
    let mut out = vec![("Home".to_string(), home.to_string_lossy().to_string())];
    for name in ["Desktop", "Documents", "Downloads", "Pictures"] {
        let p = home.join(name);
        if p.is_dir() {
            out.push((name.to_string(), p.to_string_lossy().to_string()));
        }
    }
    out
}

/// Does this path already exist? Asked before a Save overwrites something.
#[tauri::command]
pub fn path_exists(path: String) -> bool {
    std::path::Path::new(&path).exists()
}

/// Create a directory, for the chooser's New Folder.
///
/// ⚠ **`create_dir`, not `create_dir_all`.** The chooser only ever makes ONE
/// folder inside a directory the user is looking at; the recursive form would
/// silently succeed on a typed path with a typo in the middle and leave them a
/// tree they did not ask for.
#[tauri::command]
pub fn make_dir(path: String) -> Result<(), String> {
    std::fs::create_dir(&path).map_err(|e| format!("{path}: {e}"))
}

/// Is this an existing directory? Asked before a typed path is navigated to.
#[tauri::command]
pub fn is_dir(path: String) -> bool {
    std::path::Path::new(&path).is_dir()
}

/// Rename or move a path.
///
/// ⚠ **REFUSES to overwrite.** `fs::rename` replaces the destination silently on
/// Unix, so renaming one file onto an existing one would destroy it with no
/// message at all. Overwriting is a decision the user makes at a Save prompt,
/// where they are asked.
#[tauri::command]
pub fn rename_path(from: String, to: String) -> Result<(), String> {
    if std::path::Path::new(&to).exists() {
        return Err(format!("{to} already exists"));
    }
    std::fs::rename(&from, &to).map_err(|e| format!("{from}: {e}"))
}

/// Move a path to the system TRASH.
///
/// ⚠⚠ **Recoverable, not a delete.** A mis-aimed click in a file chooser is
/// easy, and there is no undo here; the user's own file manager can put a
/// trashed file back.
///
/// ⚠ **A FAILURE IS REPORTED, never quietly downgraded to a real delete.** The
/// trash can be unavailable — a different filesystem, a stripped container, no
/// `$HOME` — and "could not trash it, so I destroyed it instead" is the single
/// worst thing this command could do. The caller says so and the file stays.
#[tauri::command]
pub fn delete_path(path: String) -> Result<(), String> {
    // `symlink_metadata` first, so a broken link reports as itself rather than
    // as a missing target.
    std::fs::symlink_metadata(&path).map_err(|e| format!("{path}: {e}"))?;
    trash::delete(&path).map_err(|e| format!("{path}: {e}"))
}

/// Create an empty file.
///
/// ⚠ **Fails if it exists**, rather than truncating: `File::create` would empty
/// a document that happened to share the name, which is the one outcome nobody
/// asking for "new file" wants.
#[tauri::command]
pub fn create_file(path: String) -> Result<(), String> {
    if std::path::Path::new(&path).exists() {
        return Err(format!("{path} already exists"));
    }
    std::fs::File::create(&path).map(|_| ()).map_err(|e| format!("{path}: {e}"))
}

#[cfg(test)]
mod chooser_fs_tests {
    use super::{append_text_file, create_file, delete_path, is_dir, make_dir, path_exists, rename_path};

    fn scratch(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("amed-chooser-{name}"));
        let _ = std::fs::remove_dir_all(&d);
        // ⚠⚠ A scratch directory that SURVIVED the removal is not a fresh one,
        // and `create_dir_all` succeeds on it anyway — so without this the tests
        // run against somebody else's leftovers and fail on their WRITES, which
        // reads as a defect in `create_file` / `make_dir` / `rename_path`.
        // Measured 2026-08-28: a `cargo test` run as root inside `editor-build`
        // left `/tmp/amed-chooser-*` owned by root, and the next ordinary run
        // failed three tests with `PermissionDenied` from inside the assertions.
        // ⚠ The removal itself stays best-effort — the dir legitimately may not
        // exist. It is the RESULT that has to be checked, not the call.
        assert!(
            !d.exists(),
            "{} survived remove_dir_all — it is probably owned by another user \
             (a root `cargo test` leaves these behind). Remove it and re-run; the \
             failures you would otherwise see are not this crate's.",
            d.display()
        );
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn rename_refuses_to_overwrite_an_existing_file() {
        // ⚠⚠ The whole reason `rename_path` is not `fs::rename`: on Unix that
        // replaces the destination SILENTLY, so this would destroy `b`.
        let d = scratch("rename");
        let a = d.join("a.pdf");
        let b = d.join("b.pdf");
        std::fs::write(&a, b"a").unwrap();
        std::fs::write(&b, b"b").unwrap();
        let err = rename_path(a.to_string_lossy().into(), b.to_string_lossy().into())
            .expect_err("renaming onto an existing file must be refused");
        assert!(err.contains("already exists"), "unhelpful refusal: {err}");
        assert_eq!(std::fs::read(&b).unwrap(), b"b", "the destination was destroyed");
        assert!(a.exists(), "the source was consumed by a refused rename");
    }

    /// §55 — the hot folder's audit log.
    #[test]
    fn append_text_file_appends_and_never_truncates() {
        let d = scratch("append");
        let f = d.join("audit.jsonl");
        // Creates when absent — a daemon's first line has no file to open.
        append_text_file(f.to_string_lossy().into(), "{\"a\":1}\n".into()).unwrap();
        append_text_file(f.to_string_lossy().into(), "{\"a\":2}\n".into()).unwrap();
        let got = std::fs::read_to_string(&f).unwrap();
        // ⚠⚠ THE ORACLE: the FIRST line must still be there. `fs::write`
        // truncates, so a read-modify-write implementation that lost its read
        // — or a crash between the two — leaves only the second, and a log
        // that quietly forgets what it already recorded is worse than none.
        assert_eq!(got, "{\"a\":1}\n{\"a\":2}\n", "the earlier record was lost");
        assert_eq!(got.lines().count(), 2);
    }

    #[test]
    fn create_file_refuses_to_truncate() {
        // `File::create` truncates; that would empty a document sharing the name.
        let d = scratch("create");
        let f = d.join("keep.pdf");
        std::fs::write(&f, b"contents").unwrap();
        assert!(create_file(f.to_string_lossy().into()).is_err());
        assert_eq!(std::fs::read(&f).unwrap(), b"contents", "an existing file was truncated");
    }

    #[test]
    fn make_dir_is_not_recursive() {
        // A typo in the middle of a typed path must fail, not build a tree.
        let d = scratch("mkdir");
        let deep = d.join("one").join("two");
        assert!(make_dir(deep.to_string_lossy().into()).is_err());
        assert!(!d.join("one").exists(), "create_dir_all semantics leaked in");
        let ok = d.join("one");
        assert!(make_dir(ok.to_string_lossy().into()).is_ok());
        assert!(is_dir(ok.to_string_lossy().into()));
    }

    #[test]
    fn delete_reports_a_missing_path_rather_than_succeeding() {
        // ⚠ A delete that quietly "succeeds" on nothing hides a wrong path.
        let d = scratch("delete");
        let gone = d.join("nope.pdf");
        assert!(!path_exists(gone.to_string_lossy().into()));
        assert!(delete_path(gone.to_string_lossy().into()).is_err());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(name: &str, is_dir: bool) -> DirEntryInfo {
        DirEntryInfo { name: name.into(), path: name.into(), is_dir, size: 0 }
    }

    #[test]
    fn lists_only_documents_and_directories() {
        assert!(is_listable("A-101.pdf", false));
        assert!(is_listable("job.amed", false));
        assert!(is_listable("Drawings", true));
        // A project folder is full of these; listing them buries the drawings.
        assert!(!is_listable("notes.txt", false));
        assert!(!is_listable("plan.dwg", false));
        assert!(!is_listable(".DS_Store", false));
        assert!(!is_listable(".git", true));
    }

    #[test]
    fn extension_match_is_case_insensitive() {
        // Windows and scanner output routinely produce upper-case extensions.
        assert!(is_listable("A-101.PDF", false));
        assert!(is_listable("Job.AMED", false));
    }

    #[test]
    fn directories_sort_first_then_name_case_insensitively() {
        let mut v = vec![e("beta.pdf", false), e("Alpha", true), e("alpha.pdf", false), e("Zeta", true)];
        sort_entries(&mut v);
        let names: Vec<&str> = v.iter().map(|x| x.name.as_str()).collect();
        // ⚠ Case-insensitive: the OS order is filesystem-dependent, so without
        // this a set lists differently on two machines.
        assert_eq!(names, vec!["Alpha", "Zeta", "alpha.pdf", "beta.pdf"]);
    }

    #[test]
    fn parent_of_root_is_none() {
        assert_eq!(parent_directory("/".into()), None);
        assert_eq!(parent_directory("/Users/x/docs".into()), Some("/Users/x".into()));
    }

    #[test]
    fn listing_a_real_directory_finds_its_pdfs_and_skips_the_rest() {
        let dir = std::env::temp_dir().join("amalgative_list_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("A-101.pdf"), b"%PDF-1.4").unwrap();
        std::fs::write(dir.join("notes.txt"), b"x").unwrap();
        let got = list_directory(dir.to_string_lossy().to_string()).unwrap();
        let names: Vec<&str> = got.iter().map(|x| x.name.as_str()).collect();
        assert_eq!(names, vec!["sub", "A-101.pdf"]);
        assert_eq!(got[1].size, 8, "a file reports its real size");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ⚠⚠ **A SYMLINKED FOLDER USED TO VANISH FROM THE EXPLORER ENTIRELY.**
    /// `DirEntry::metadata()` is `lstat`, so it reported `is_dir=false`, which
    /// sent the name through `is_listable`'s `.pdf`/`.amed` test — and "drawings"
    /// is not a PDF. Not mis-sorted, not unnavigable: absent, with no error.
    /// A link to a folder of drawings is how people actually organise a job.
    #[cfg(unix)]
    #[test]
    fn a_symlinked_folder_lists_as_a_folder_and_a_symlinked_pdf_reports_its_targets_size() {
        let dir = std::env::temp_dir().join("amalgative_symlink_explorer_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("real_folder")).unwrap();
        // ⚠ DERIVED, not a literal. The first draft of this test hardcoded the
        // length and got it wrong by one — in a suite whose standing rule is
        // that a number nothing derives is a number nobody checks.
        const BODY: &[u8] = b"%PDF-1.4 and then some more bytes";
        std::fs::write(dir.join("real.pdf"), BODY).unwrap();
        std::os::unix::fs::symlink(dir.join("real_folder"), dir.join("linked_folder")).unwrap();
        std::os::unix::fs::symlink(dir.join("real.pdf"), dir.join("linked.pdf")).unwrap();

        let got = list_directory(dir.to_string_lossy().to_string()).unwrap();
        let names: Vec<&str> = got.iter().map(|x| x.name.as_str()).collect();
        // Directories first, then case-insensitive by name.
        assert_eq!(names, vec!["linked_folder", "real_folder", "linked.pdf", "real.pdf"]);

        let linked_dir = got.iter().find(|x| x.name == "linked_folder").unwrap();
        assert!(linked_dir.is_dir, "a link to a folder IS a folder to a user");

        let linked_pdf = got.iter().find(|x| x.name == "linked.pdf").unwrap();
        let real_pdf = got.iter().find(|x| x.name == "real.pdf").unwrap();
        assert_eq!(real_pdf.size, BODY.len() as u64);
        // ⚠ The assertion that catches the real defect. Under `lstat` this was
        // the LENGTH OF THE TARGET PATH — a number that varies with where the
        // temp dir happens to be, and never the size of the document.
        assert_eq!(
            linked_pdf.size, real_pdf.size,
            "a link must report the size of the DOCUMENT, not of its own path"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The chooser's listing, which is a separate command with the same trap.
    ///
    /// ⚠ `list_dir` applies no `is_listable`, so a symlinked folder was visible
    /// here — just typed as a FILE, so double-clicking it could not navigate in.
    #[cfg(unix)]
    #[test]
    fn the_choosers_listing_follows_symlinks_for_both_kind_and_size() {
        let dir = std::env::temp_dir().join("amalgative_symlink_chooser_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("real_folder")).unwrap();
        // ⚠ DERIVED, not a literal. The first draft of this test hardcoded the
        // length and got it wrong by one — in a suite whose standing rule is
        // that a number nothing derives is a number nobody checks.
        const BODY: &[u8] = b"%PDF-1.4 and then some more bytes";
        std::fs::write(dir.join("real.pdf"), BODY).unwrap();
        std::os::unix::fs::symlink(dir.join("real_folder"), dir.join("linked_folder")).unwrap();
        std::os::unix::fs::symlink(dir.join("real.pdf"), dir.join("linked.pdf")).unwrap();

        let got = list_dir(dir.to_string_lossy().to_string()).unwrap();
        let linked_dir = got.iter().find(|x| x.name == "linked_folder").unwrap();
        assert!(linked_dir.is_dir, "a link to a folder must be navigable");
        assert_eq!(linked_dir.size, 0, "a directory reports 0, link or not");

        let linked_pdf = got.iter().find(|x| x.name == "linked.pdf").unwrap();
        assert!(!linked_pdf.is_dir);
        assert_eq!(
            linked_pdf.size,
            BODY.len() as u64,
            "the DOCUMENT's size — this read as the target path's length"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ⚠⚠ **The fallback, and it is not tidiness.** `fs::metadata` FAILS on a
    /// broken link, so following symlinks without falling back would delete
    /// these from the listing — swapping a wrong size for a missing row. A dead
    /// entry the user can see and clear beats one that silently is not there.
    #[cfg(unix)]
    #[test]
    fn a_broken_symlink_still_lists_rather_than_disappearing() {
        let dir = std::env::temp_dir().join("amalgative_symlink_broken_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::os::unix::fs::symlink(dir.join("gone.pdf"), dir.join("dangling.pdf")).unwrap();

        let chooser = list_dir(dir.to_string_lossy().to_string()).unwrap();
        assert!(
            chooser.iter().any(|x| x.name == "dangling.pdf"),
            "a broken link must be visible so it can be dealt with"
        );

        let explorer = list_directory(dir.to_string_lossy().to_string()).unwrap();
        assert!(explorer.iter().any(|x| x.name == "dangling.pdf"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn validate_and_stage_attachment_sanitizes_paths_and_blocks_executables() {
        let dir = std::env::temp_dir().join("amalgative_attachment_stage_test");
        let _ = std::fs::remove_dir_all(&dir);

        let safe = validate_and_stage_attachment(&dir, "../../sub\\notes?.txt", b"hello").unwrap();
        assert_eq!(safe.parent().unwrap(), dir);
        let staged_name = safe.file_name().unwrap().to_string_lossy();
        assert!(staged_name.ends_with("-notes_.txt"), "unexpected staged name: {staged_name}");
        assert_eq!(std::fs::read(&safe).unwrap(), b"hello");

        let blocked = validate_and_stage_attachment(&dir, "payload.sh", b"#!/bin/sh").unwrap_err();
        assert!(blocked.contains("Save a copy"));
        let blocked_win = validate_and_stage_attachment(&dir, "C:\\temp\\run.exe", b"MZ").unwrap_err();
        assert!(blocked_win.contains(".exe"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
