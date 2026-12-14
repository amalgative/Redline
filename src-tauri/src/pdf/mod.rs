//! The Rust PDF writer — `spec_hard.md` §0.1, `plan.md` A7 pulled forward.
//!
//! ## ⚠⚠⚠ WHY THIS EXISTS WHEN pdf-lib ALREADY WRITES PDFs
//!
//! It does not replace pdf-lib, and it must not grow into a second one. pdf-lib
//! keeps everything it already does well — export, flatten, stamps, page ops.
//! This module owns the three things pdf-lib **structurally cannot** do, and
//! §0.1 names them:
//!
//! | Requirement | Why pdf-lib fails |
//! |---|---|
//! | Digital signature | needs an **incremental update** (append-only). pdf-lib re-serialises the WHOLE file, which invalidates any existing signature and moves the byte offsets `/ByteRange` points at |
//! | Encryption | no `/Encrypt` writer, and it refuses to load encrypted input |
//! | Content editing | needs stream-level operand rewriting; pdf-lib's API is draw-on-top |
//!
//! ▶ So the shape is deliberate: **`lopdf` READS the base file** (object ids,
//! trailer) and **raw bytes assemble the update**. Re-serialising through lopdf
//! would reintroduce the exact defect that rules pdf-lib out.
//!
//! ⚠ Step 0 of `docs/DIGITAL_IDS.md` is this module, its error type and its IPC
//! seam — "do it first and alone". `incremental_append` is implemented because
//! it IS §H6.2, the thing signing is blocked on; the other two verbs are
//! declared and refuse honestly until their own phase.

use std::fmt;

pub mod dss;
pub mod incremental;
pub mod objects;
pub mod sign;
mod sign_appearance;
pub mod verify;

/// Everything this module can fail at.
///
/// ⚠ A distinct variant per *cause*, not one string. §H6.3's rule — a user told
/// their file is corrupt when it is merely unsupported goes looking for a backup
/// they do not need — and the same reasoning applies one level down from
/// passphrases.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PdfError {
    /// The bytes are not a PDF at all (no `%PDF-` header).
    NotAPdf,
    /// A PDF, but this module cannot safely append to it. Carries the reason.
    Unsupported(String),
    /// Structurally broken in a way that stops the append — a missing
    /// `startxref`, an offset past the end of the file.
    Malformed(String),
    /// Declared in §0.1 and not built yet. ⚠ Named rather than silent: a verb
    /// that returns a plausible-looking result it did not compute is the failure
    /// this whole codebase keeps writing tests against.
    #[allow(dead_code)]
    NotImplemented(&'static str),
}

impl fmt::Display for PdfError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PdfError::NotAPdf => write!(f, "not a PDF (no %PDF- header)"),
            PdfError::Unsupported(why) => write!(f, "unsupported PDF: {why}"),
            PdfError::Malformed(why) => write!(f, "malformed PDF: {why}"),
            PdfError::NotImplemented(what) => write!(f, "{what} is not built yet"),
        }
    }
}

impl std::error::Error for PdfError {}

pub type Result<T> = std::result::Result<T, PdfError>;

/// Encryption parameters — §0.1's second verb.
#[allow(dead_code)]
#[derive(Debug, Clone, Default)]
pub struct EncryptParams {
    pub owner_password: String,
    pub user_password: String,
}

/// §0.1 verb 2. Not built — `spec_hard.md` §H7 owns it.
#[allow(dead_code)]
pub fn encrypt(_base: &[u8], _params: EncryptParams) -> Result<Vec<u8>> {
    Err(PdfError::NotImplemented("PDF encryption (§0.1 verb 2)"))
}

/// §0.1 verb 3. Not built — content editing is 🔴 in the spec's own ranking.
#[allow(dead_code)]
pub fn rewrite_content_stream(_base: &[u8], _page: u32, _ops: &[u8]) -> Result<Vec<u8>> {
    Err(PdfError::NotImplemented("content-stream rewriting (§0.1 verb 3)"))
}
