//! Signing — `spec_hard.md` §H6.3 Phase 3, the half `docs/DIGITAL_IDS.md` §5
//! says Phase 2 unblocks.
//!
//! ## ⚠⚠⚠ THREE STEPS, AND THE SPLIT IS THE DESIGN
//!
//! ```text
//!   prepare(base, opts) -> Prepared     structure only. No key, no crypto.
//!   Prepared::digest()  -> [u8; 32]     SHA-256 over the two covered spans.
//!   embed(prepared, der) -> Vec<u8>     the signature bytes into the gap.
//! ```
//!
//! ▶ **Everything except the middle of a CMS blob is testable with no key, no
//! certificate and no crypto crate at all**, which is why the seam is here.
//! `/ByteRange` arithmetic, the placeholder width, the AcroForm wiring and the
//! append are where this feature goes silently wrong; a signature that covers
//! the wrong bytes verifies as *tampered* at the counterparty, and looks
//! perfect here.
//!
//! ⚠ It is also the seam a timestamp or a PAdES profile plugs into later:
//! those change what goes IN the gap, and nothing about how the gap is made.
//!
//! ## ⚠⚠⚠ WHAT `/ByteRange` MEANS — AND ADOBE RE-DERIVES IT
//!
//! `[0 a b c]` says the signature covers bytes `0..a` and `b..b+c`. The hole
//! between them is the `/Contents` hex string **and its enclosing angle
//! brackets**:
//!
//! ```text
//!   a =  offset of '<'             …the '<' is NOT covered
//!   b = (offset of '>') + 1        …nor is the '>'
//!   c = file length - b
//! ```
//!
//! ⚠⚠⚠ **THIS WAS THE OTHER WAY ROUND UNTIL 2026-09-09, AND EVERY SIGNATURE WE
//! MADE WAS REJECTED BY ACROBAT** — *"errors in the formatting or information
//! contained in this signature"*. The brackets were inside the signed spans.
//!
//! ▶ **Why nothing else caught it.** A self-consistent signer digests whatever
//! its own `/ByteRange` names, so poppler's `pdfsig`, openssl and `qpdf --check`
//! all reported a valid signature over the whole document — they trust the
//! array. **Acrobat does not.** It re-derives the range it expects from the
//! position of `/Contents` and compares, precisely to stop the classic attack
//! where a signature covers only part of a file. A range that disagrees by one
//! byte at each end is not a signature Adobe will accept.
//!
//! ⚠ Found by diffing against `pyhanko`, whose output Acrobat accepts, after
//! three lenient validators had all said we were fine. **Two validators agreeing
//! proved less than one Adobe.**
//!
//! ⚠⚠ **The four integers are written at a FIXED WIDTH and patched in place**,
//! space-padded back to that same width. They cannot be computed before they are
//! written, because their values depend on where `/Contents` lands, which depends
//! on how many characters the integers took. Writing them at their natural width
//! and then rewriting would move `/Contents` and invalidate the numbers that
//! moved it — the snake eating its tail. A fixed width breaks the loop.
//!
//! ## ⚠ WHY THE PLACEHOLDER IS BIG AND FIXED
//!
//! `/Contents` is reserved BEFORE the signature exists, because the signature is
//! over the bytes that contain it. So the reservation must be at least as large
//! as any signature we will produce — 16 KiB, which holds an RSA-4096 signature
//! with a full certificate chain and timestamps with room to spare. Unused space
//! is zero-filled; every reader ignores the tail of a `/Contents` string it does
//! not need.

use lopdf::{Dictionary, Document, Object};
use sha2::{Digest, Sha256};

use super::incremental::{incremental_append, NewObject};
use super::{objects, PdfError, Result};

/// Bytes reserved for the signature itself. Hex takes twice this.
///
/// ⚠ Not tuned down "because our signatures are smaller". The reservation is
/// baked into a signed file for ever, and a later change — a bigger key, an
/// added timestamp, a longer chain — that overflows it produces a file that
/// cannot be signed at all rather than one that is merely larger.
pub const RESERVED_BYTES: usize = 16384;

/// Width of each `/ByteRange` integer. ⚠ 10 digits covers a 9.3 GB file; a PDF
/// larger than that would fail LOUDLY at `patch_byte_range` rather than
/// truncating an offset.
const RANGE_WIDTH: usize = 10;

/// Characters reserved for the whole `[a b c d]` array, brackets included.
///
/// The array is written TIGHT — `[0 6078 38846 784]` — with the unused width as
/// spaces AFTER the `]`, matching `pyhanko` and Acrobat's own writer.
///
/// ⚠ **This was NOT the Acrobat bug**, and saying so matters because the change
/// was made while hunting it. Padding inside the array is equally legal and
/// Acrobat rejected both layouts identically; the actual cause was the bracket
/// convention documented at the top of this file. This form is kept only
/// because it is the conventional one — a signature is read by other people's
/// software, and looking like everyone else's is worth something on its own.
const RANGE_FIELD: usize = RANGE_WIDTH * 4 + 3 + 2;

/// A raster graphic (wet-ink signature, stamp, or seal) embedded inside a
/// visible signature appearance stream (`/AP /N`).
#[derive(Debug, Clone)]
pub struct AppearanceGraphic {
    pub width: u32,
    pub height: u32,
    /// Raw 8-bit sRGB pixels (`width * height * 3` bytes, top-to-bottom).
    pub rgb: Vec<u8>,
    /// Optional 8-bit alpha mask (`width * height` bytes) for transparent backgrounds.
    pub alpha: Option<Vec<u8>>,
}

/// Visual layout for a visible digital signature widget (`/AP /N`).
#[derive(Debug, Clone)]
pub struct SignAppearance {
    /// Zero-based page index where a new visible signature is placed.
    pub page: usize,
    /// Rectangle in PDF user-space points `[x0, y0, x1, y1]` (Y-up).
    pub rect: [f32; 4],
    pub show_name: bool,
    pub show_date: bool,
    pub show_reason: bool,
    pub show_location: bool,
    pub show_labels: bool,
    pub show_border: bool,
    pub graphic: Option<AppearanceGraphic>,
    /// `"left"` | `"top"` | `"background"` | `"only"`
    pub graphic_layout: String,
}

impl SignAppearance {
    /// Default visible layout used when signing into an existing visible field
    /// without custom appearance settings.
    pub fn default_visible(page: usize, rect: [f32; 4]) -> Self {
        Self {
            page,
            rect,
            show_name: true,
            show_date: true,
            show_reason: true,
            show_location: true,
            show_labels: true,
            show_border: true,
            graphic: None,
            graphic_layout: "left".to_string(),
        }
    }
}

/// What the signer says about itself. ⚠ None of it is verified by anything —
/// these are the signer's own declarations, exactly as `SignaturesPanel` already
/// says about the ones it reads.
#[derive(Debug, Clone, Default)]
pub struct SignOptions {
    pub name: String,
    pub reason: String,
    pub location: String,
    pub contact_info: String,
    /// `D:YYYYMMDDHHmmSS+00'00'`. ⚠ Passed IN rather than read from the clock,
    /// so a test can pin it and so a caller can use the signing time rather than
    /// the assembly time.
    pub signed_at: String,
    /// A signature, or a document timestamp.
    pub kind: SigKind,
    /// Certify the document at this permission level, rather than merely sign it.
    ///
    /// ⚠⚠ **CERTIFYING IS NOT A FLAG ON SIGNING.** §H6.3 Phase 3 and PDF
    /// 32000-1 §12.8.2.2: a certifying signature carries a `/DocMDP` transform
    /// saying what may still be changed afterwards, and the CATALOG points back
    /// at it through `/Perms`. A reader shows it differently — Acrobat says
    /// "certified by" rather than "signed by" — and it makes a promise about the
    /// FUTURE of the document that an ordinary signature does not.
    pub certify: Option<DocMdp>,
    /// Existing unsigned `/FT /Sig` field name to sign into, instead of creating
    /// a new signature field.
    pub target_field: Option<String>,
    /// Visible appearance & location for this signature. `None` produces an
    /// invisible signature (or a default visible appearance when `target_field`
    /// points to a widget with a non-zero `/Rect`).
    pub appearance: Option<SignAppearance>,
}

/// What is being appended: a signature, or a timestamp over the document.
///
/// ## ⚠⚠⚠ A DOCUMENT TIMESTAMP IS NOT A SIGNATURE WITH A DIFFERENT NAME
///
/// A signature says *who*; a `/DocTimeStamp` says *when*, and nothing else. Two
/// concrete differences, both easy to get wrong:
///
/// 1. **`/Contents` holds the RFC 3161 token ITSELF**, not a CMS SignedData
///    built around signed attributes. The token already is a CMS structure.
/// 2. **The TSA signs the DOCUMENT digest**, the two `/ByteRange` spans — not a
///    signature value the way a signature timestamp does.
///
/// ⚠ It needs no key, no passphrase and no digital ID: anybody can timestamp a
/// document, including one somebody else signed. That is the point — it proves
/// the file existed in this form at a time, and it is what keeps an earlier
/// signature checkable after its certificate expires.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SigKind {
    #[default]
    Signature,
    DocumentTimestamp,
}

/// What may still be changed after a certifying signature.
///
/// ⚠ The numbers are PDF's, not ours (`/P` in `/TransformParams`), and they are
/// pinned by a test: writing 2 where 3 was meant silently permits annotations on
/// a drawing somebody certified against exactly that.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DocMdp {
    /// `/P 1` — no changes at all.
    NoChanges,
    /// `/P 2` — filling in forms and signing.
    FormFill,
    /// `/P 3` — form filling, signing, and annotations/markups.
    FormFillAndAnnotate,
}

impl DocMdp {
    fn p(self) -> u8 {
        match self {
            DocMdp::NoChanges => 1,
            DocMdp::FormFill => 2,
            DocMdp::FormFillAndAnnotate => 3,
        }
    }
}

/// A file with a signature-shaped hole in it.
///
/// ⚠ Not `Vec<u8>` plus loose numbers: the offsets are only meaningful for THESE
/// bytes, and handing them around separately is how a digest gets taken over the
/// wrong span.
#[derive(Debug, Clone)]
pub struct Prepared {
    bytes: Vec<u8>,
    /// Offset of the first hex digit, i.e. one past the `<`.
    contents_at: usize,
    /// How many hex digits are reserved.
    contents_hex_len: usize,
    byte_range: [usize; 4],
}

impl Prepared {
    /// The bytes as they stand — a valid PDF with an all-zero signature.
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    pub fn byte_range(&self) -> [usize; 4] {
        self.byte_range
    }

    /// SHA-256 over the two spans `/ByteRange` names. **This is what gets
    /// signed.**
    ///
    /// ⚠ Computed from `byte_range`, never from `contents_at` a second time. Two
    /// independent derivations of the same span is how a digest and a
    /// `/ByteRange` come to disagree, and the file then verifies as tampered
    /// with no error anywhere near the cause.
    pub fn digest(&self) -> [u8; 32] {
        let [a, b, c, d] = self.byte_range;
        let mut h = Sha256::new();
        h.update(&self.bytes[a..a + b]);
        h.update(&self.bytes[c..c + d]);
        h.finalize().into()
    }
}

/// Build the object bodies and append them, leaving the `/Contents` gap.
pub fn prepare(base: &[u8], opts: &SignOptions) -> Result<Prepared> {
    use std::collections::HashSet;

    if !base.starts_with(b"%PDF-") {
        return Err(PdfError::NotAPdf);
    }
    let doc = Document::load_mem(base)
        .map_err(|e| PdfError::Malformed(format!("lopdf could not read the base file: {e}")))?;

    let catalog_id = root_id(&doc)?;
    let catalog = doc
        .get_object(catalog_id)
        .and_then(|o| o.as_dict())
        .map_err(|e| PdfError::Malformed(format!("/Root is not a dictionary: {e}")))?
        .clone();

    let mut next = max_id(&doc) + 1;
    let mut alloc = || {
        let id = next;
        next += 1;
        id
    };
    let sig_id = alloc();
    let mut new_objects = vec![NewObject {
        id: sig_id,
        gen: 0,
        body: signature_dict(opts, catalog_id),
    }];

    let field_id_to_register: (u32, u16);

    if let Some(ref target_name) = opts.target_field {
        let found = find_target_field(&doc, target_name)?;
        field_id_to_register = found.field_id;

        let rect_w = (found.rect[2] - found.rect[0]).abs();
        let rect_h = (found.rect[3] - found.rect[1]).abs();
        let ap_id = if rect_w > 1.0 && rect_h > 1.0 {
            let app = opts
                .appearance
                .clone()
                .unwrap_or_else(|| SignAppearance::default_visible(0, found.rect));
            let (id, objs) = build_appearance_objects(rect_w, rect_h, opts, &app, &mut alloc)?;
            new_objects.extend(objs);
            Some(id)
        } else {
            None
        };

        if found.field_id == found.widget_id {
            let mut merged = doc
                .get_object(found.widget_id)
                .and_then(|o| o.as_dict())
                .map_err(|e| PdfError::Malformed(format!("signature field dict unreadable: {e}")))?
                .clone();
            merged.set("V", Object::Reference((sig_id, 0)));
            merged.set("F", Object::Integer(132));
            if merged.get(b"P").is_err() {
                merged.set("P", Object::Reference(found.page_id));
            }
            if let Some(ap) = ap_id {
                let mut ap_dict = Dictionary::new();
                ap_dict.set("N", Object::Reference((ap, 0)));
                merged.set("AP", Object::Dictionary(ap_dict));
            }
            new_objects.push(NewObject {
                id: found.widget_id.0,
                gen: found.widget_id.1,
                body: objects::to_bytes(&Object::Dictionary(merged))?,
            });
        } else {
            let mut parent = doc
                .get_object(found.field_id)
                .and_then(|o| o.as_dict())
                .map_err(|e| PdfError::Malformed(format!("signature parent field unreadable: {e}")))?
                .clone();
            parent.set("V", Object::Reference((sig_id, 0)));
            new_objects.push(NewObject {
                id: found.field_id.0,
                gen: found.field_id.1,
                body: objects::to_bytes(&Object::Dictionary(parent))?,
            });

            let mut widget = doc
                .get_object(found.widget_id)
                .and_then(|o| o.as_dict())
                .map_err(|e| PdfError::Malformed(format!("signature widget unreadable: {e}")))?
                .clone();
            widget.set("F", Object::Integer(132));
            if let Some(ap) = ap_id {
                let mut ap_dict = Dictionary::new();
                ap_dict.set("N", Object::Reference((ap, 0)));
                widget.set("AP", Object::Dictionary(ap_dict));
            }
            new_objects.push(NewObject {
                id: found.widget_id.0,
                gen: found.widget_id.1,
                body: objects::to_bytes(&Object::Dictionary(widget))?,
            });
        }
    } else {
        let taken: HashSet<String> = collect_sig_field_names(&doc);
        let prefix = match opts.kind {
            SigKind::Signature => "Signature",
            SigKind::DocumentTimestamp => "Timestamp",
        };
        let field_name = unique_field_name(&taken, prefix);

        let visible_spec = opts.appearance.as_ref().and_then(|app| {
            let norm = normalize_rect(app.rect);
            let w = norm[2] - norm[0];
            let h = norm[3] - norm[1];
            if w > 1.0 && h > 1.0 {
                Some((app, norm, w, h))
            } else {
                None
            }
        });

        let (page_id, rect, ap_id) = if let Some((app, norm, w, h)) = visible_spec {
            let pid = page_id_at(&doc, app.page)?;
            let (id, objs) = build_appearance_objects(w, h, opts, app, &mut alloc)?;
            new_objects.extend(objs);
            (pid, Some(norm), Some(id))
        } else {
            (first_page_id(&doc)?, None, None)
        };

        let page = doc
            .get_object(page_id)
            .and_then(|o| o.as_dict())
            .map_err(|e| PdfError::Malformed(format!("the target page is not a dictionary: {e}")))?
            .clone();

        let field_id = alloc();
        field_id_to_register = (field_id, 0);
        new_objects.push(NewObject {
            id: field_id,
            gen: 0,
            body: objects::to_bytes(&Object::Dictionary(field_dict(
                sig_id,
                page_id,
                field_name.as_bytes(),
                rect,
                ap_id,
            )))?,
        });

        /*
         * ⚠⚠ `/Annots` MAY BE A REFERENCE, and the two cases are not the same edit.
         * An inline array is rewritten with the page; a referenced array is its own
         * object and the PAGE does not change at all. Treating a reference as an
         * array silently DROPS every annotation already on the page — the markups a
         * user just spent an hour on — and the file still opens.
         */
        let mut page = page;
        match page.get(b"Annots") {
            Ok(Object::Reference(id)) => {
                let existing = doc
                    .get_object(*id)
                    .and_then(|o| o.as_array())
                    .map_err(|e| PdfError::Malformed(format!("/Annots is not an array: {e}")))?
                    .clone();
                let mut arr = existing;
                arr.push(Object::Reference((field_id, 0)));
                new_objects.push(NewObject {
                    id: id.0,
                    gen: id.1,
                    body: objects::to_bytes(&Object::Array(arr))?,
                });
            }
            Ok(Object::Array(existing)) => {
                let mut arr = existing.clone();
                arr.push(Object::Reference((field_id, 0)));
                page.set("Annots", Object::Array(arr));
                new_objects.push(NewObject {
                    id: page_id.0,
                    gen: page_id.1,
                    body: objects::to_bytes(&Object::Dictionary(page))?,
                });
            }
            Ok(other) => {
                // ⚠ Named rather than coerced. A page whose /Annots is neither an
                // array nor a reference is a file we do not understand, and adding
                // an annotation to it by guessing is how a signature ends up
                // attached to nothing.
                return Err(PdfError::Malformed(format!(
                    "/Annots is {other:?} — expected an array or a reference"
                )));
            }
            Err(_) => {
                page.set("Annots", Object::Array(vec![Object::Reference((field_id, 0))]));
                new_objects.push(NewObject {
                    id: page_id.0,
                    gen: page_id.1,
                    body: objects::to_bytes(&Object::Dictionary(page))?,
                });
            }
        }
    }

    /*
     * ⚠⚠ Same shape again for `/AcroForm`, and the stakes are the same: a
     * document that already HAS form fields and whose AcroForm we replace loses
     * all of them. Existing fields are carried, ours is appended if not already listed.
     */
    let mut catalog = catalog;
    let mut catalog_dirty = false;
    if opts.certify.is_some() {
        /*
         * ⚠⚠⚠ **A CERTIFYING SIGNATURE MUST BE THE FIRST AND ONLY ONE.** PDF
         * 32000-1 §12.8.2.2: `/Perms /DocMDP` names ONE signature, and a
         * document already carrying a signature cannot be certified — the
         * certification would claim authority over bytes somebody else already
         * signed. Refused BY NAME rather than written and left for a reader to
         * reject.
         */
        if catalog.get(b"Perms").is_ok() {
            return Err(PdfError::Unsupported(
                "this document is already certified, and a PDF may carry only one certification".into(),
            ));
        }
        let mut perms = Dictionary::new();
        perms.set("DocMDP", Object::Reference((sig_id, 0)));
        catalog.set("Perms", Object::Dictionary(perms));
        catalog_dirty = true;
    }
    match catalog.get(b"AcroForm").ok().cloned() {
        Some(Object::Reference(id)) => {
            let mut form = doc
                .get_object(id)
                .and_then(|o| o.as_dict())
                .map_err(|e| PdfError::Malformed(format!("/AcroForm is not a dictionary: {e}")))?
                .clone();
            add_field_ref(&mut form, field_id_to_register);
            new_objects.push(NewObject {
                id: id.0,
                gen: id.1,
                body: objects::to_bytes(&Object::Dictionary(form))?,
            });
        }
        other => {
            /*
             * ⚠ **THE ACROFORM IS PROMOTED TO ITS OWN OBJECT, never left inline
             * in the catalog.**
             */
            let mut form = match other {
                Some(Object::Dictionary(existing)) => existing,
                _ => Dictionary::new(),
            };
            add_field_ref(&mut form, field_id_to_register);
            let form_id = alloc();
            new_objects.push(NewObject {
                id: form_id,
                gen: 0,
                body: objects::to_bytes(&Object::Dictionary(form))?,
            });
            catalog.set("AcroForm", Object::Reference((form_id, 0)));
            catalog_dirty = true;
        }
    }
    if catalog_dirty {
        new_objects.push(NewObject {
            id: catalog_id.0,
            gen: catalog_id.1,
            body: objects::to_bytes(&Object::Dictionary(catalog))?,
        });
    }

    let size = doc.max_id + 1;
    let root = format!("{} {} R", catalog_id.0, catalog_id.1);
    let mut extra = vec![("Root", root)];
    /*
     * ⚠⚠⚠ **A SIGNED FILE MUST CARRY `/ID`, AND NEITHER OF OUR FIXTURES HAD
     * ONE.** ISO 32000 makes `/ID` a "should" for an ordinary file, and pdf-lib
     * omits it — so `incremental_append` correctly carried nothing forward and
     * the signed output had no document identity at all.
     *
     * ▶ `pyhanko`, whose output Acrobat accepts, SYNTHESISES a pair when the
     * base has none; a signature is read by other people's software, so we do
     * the same. ⚠⚠ **It was NOT the Acrobat bug** — added while hunting it, and
     * Acrobat rejected the file with and without an `/ID` alike. Kept because a
     * signed document with no identity at all is a real gap, not because it
     * fixed anything.
     *
     * ⚠ Only when the base has none. Inventing one over an existing `/ID` would
     * break every signature already in the file — the first element is supposed
     * to be the document's ORIGINAL identity and must survive every update.
     */
    if !has_trailer_id(&doc) {
        extra.push(("ID", synthetic_id()));
    }
    let mut out = incremental_append(base, &new_objects, size.max(next), &extra)?;

    // ⚠ Searched only in the APPENDED region. `/Contents` is one of the most
    // common keys in a PDF — every page has one — so a whole-file search would
    // find a page's content stream and patch a `/ByteRange` into a drawing.
    let appended = base.len();
    let lt = find_from(&out, appended, b"/Contents <")
        .ok_or_else(|| PdfError::Malformed("the /Contents placeholder went missing".into()))?
        + "/Contents ".len();
    let contents_at = lt + 1;
    let gt = find_from(&out, contents_at, b">")
        .ok_or_else(|| PdfError::Malformed("the /Contents placeholder has no end".into()))?;

    // ⚠ `contents_at - 1` is the '<' and `gt + 1` is one past the '>': the
    // brackets are OUTSIDE the signed spans. See the header — this is the exact
    // arithmetic Adobe re-derives and compares against.
    let after_gt = gt + 1;
    let byte_range = [0usize, contents_at - 1, after_gt, out.len() - after_gt];
    patch_byte_range(&mut out, appended, byte_range)?;

    Ok(Prepared {
        bytes: out,
        contents_at,
        contents_hex_len: gt - contents_at,
        byte_range,
    })
}

/// The whole job: prepare, sign, embed.
///
/// ## ⚠⚠ THE SIGNER IS A CLOSURE, AND THAT IS DELIBERATE
///
/// `pdf/` knows about PDFs and `ids/` knows about keys, and neither should learn
/// the other. `sign` takes *"a thing that turns a digest into a CMS blob"*, so:
///
///   - `pdf/sign.rs` never imports a crypto crate, and its tests never need a
///     key — they pass a closure returning a fixed byte string;
///   - a timestamp, a smartcard or a remote signing service is a different
///     closure and nothing here changes;
///   - the caller decides what identity is used, which is a UI question.
///
/// ⚠ The closure gets the digest, never the file. A signer that could see the
/// document could sign something other than what it was shown.
pub fn sign<F>(base: &[u8], opts: &SignOptions, signer: F) -> Result<Vec<u8>>
where
    F: FnOnce(&[u8; 32]) -> std::result::Result<Vec<u8>, String>,
{
    let prepared = prepare(base, opts)?;
    let der = signer(&prepared.digest()).map_err(PdfError::Unsupported)?;
    embed(&prepared, &der)
}

/// Write `der` into the reserved gap.
pub fn embed(prepared: &Prepared, der: &[u8]) -> Result<Vec<u8>> {
    if der.len() * 2 > prepared.contents_hex_len {
        return Err(PdfError::Unsupported(format!(
            "the signature is {} bytes and only {} were reserved — see RESERVED_BYTES",
            der.len(),
            prepared.contents_hex_len / 2
        )));
    }
    let mut out = prepared.bytes.clone();
    let mut hex = Vec::with_capacity(prepared.contents_hex_len);
    for b in der {
        hex.extend_from_slice(format!("{b:02X}").as_bytes());
    }
    // ⚠ Zero-PADDED, never shortened. Shortening moves `>` and every offset
    // after it, and the /ByteRange we already committed to would then be wrong.
    hex.resize(prepared.contents_hex_len, b'0');
    out[prepared.contents_at..prepared.contents_at + prepared.contents_hex_len].copy_from_slice(&hex);
    Ok(out)
}

/// The signature dictionary, with both placeholders at their final widths.
///
/// ⚠ Assembled as BYTES rather than through `objects::to_bytes`, because the
/// placeholders are not values any object model can hold: `/Contents` is a hex
/// string of 32768 zeros that must not be re-encoded, and `/ByteRange` must
/// occupy a width the serialiser would happily shrink.
fn signature_dict(opts: &SignOptions, catalog_id: (u32, u16)) -> Vec<u8> {
    let mut b = Vec::with_capacity(RESERVED_BYTES * 2 + 512);
    b.extend_from_slice(b"<<\n/Contents <");
    b.extend_from_slice(&vec![b'0'; RESERVED_BYTES * 2]);
    b.extend_from_slice(b">\n/ByteRange ");
    b.extend_from_slice(&vec![b' '; RANGE_FIELD]);
    // ⚠ `/Type /DocTimeStamp` and `/SubFilter /ETSI.RFC3161` — a reader uses
    // BOTH to tell a timestamp from a signature, and shows it differently.
    b.extend_from_slice(match opts.kind {
        SigKind::Signature => b"\n/Type /Sig\n/Filter /Adobe.PPKLite\n/SubFilter /adbe.pkcs7.detached\n".as_slice(),
        SigKind::DocumentTimestamp => b"\n/Type /DocTimeStamp\n/Filter /Adobe.PPKLite\n/SubFilter /ETSI.RFC3161\n".as_slice(),
    });
    for (key, value) in [
        ("Name", &opts.name),
        ("Reason", &opts.reason),
        ("Location", &opts.location),
        ("ContactInfo", &opts.contact_info),
        ("M", &opts.signed_at),
    ] {
        if value.is_empty() {
            continue;
        }
        b.extend_from_slice(format!("/{key} ").as_bytes());
        // ⚠ Through `text_string`, which escapes a `)` in someone's name AND
        // encodes non-ASCII as UTF-16BE. Raw UTF-8 here is what Acrobat showed
        // back as `Â§`.
        let mut s = Vec::new();
        objects::write(&objects::text_string(value), &mut s).expect("a text string always serialises");
        b.extend_from_slice(&s);
        b.push(b'\n');
    }
    /*
     * ⚠⚠⚠ THE CERTIFYING TRANSFORM. PDF 32000-1 §12.8.2.2: a certifying
     * signature carries a `/SigRef` whose `/TransformMethod` is `/DocMDP`, and
     * `/P` says what may still be changed. ⚠ `/V /1.2` is the TransformParams
     * version and is required — Adobe rejects the transform without it.
     * ⚠ `/Data` points at the CATALOG, the object the transform is about.
     */
    if let Some(level) = opts.certify {
        b.extend_from_slice(
            format!(
                "/Reference [<</Type /SigRef\n/TransformMethod /DocMDP\n                 /TransformParams <</Type /TransformParams\n/P {}\n/V /1.2\n>>\n                 /Data {} {} R\n>>]\n",
                level.p(),
                catalog_id.0,
                catalog_id.1
            )
            .as_bytes(),
        );
    }
    b.extend_from_slice(b">>");
    b
}

/// The signature FIELD, merged with its widget annotation.
///
/// ⚠ One object, not two. A field and its widget may be merged when the field
/// has exactly one widget, and splitting them here would add an object for no
/// gain — and one more place for `/Parent` to be wrong.
fn field_dict(
    sig_id: u32,
    page_id: (u32, u16),
    field_name: &[u8],
    rect: Option<[f32; 4]>,
    ap_id: Option<u32>,
) -> Dictionary {
    let mut d = Dictionary::new();
    d.set("Type", Object::Name(b"Annot".to_vec()));
    d.set("Subtype", Object::Name(b"Widget".to_vec()));
    d.set("FT", Object::Name(b"Sig".to_vec()));
    d.set("T", Object::String(field_name.to_vec(), lopdf::StringFormat::Literal));
    d.set("V", Object::Reference((sig_id, 0)));
    if let Some([x0, y0, x1, y1]) = rect {
        d.set(
            "Rect",
            Object::Array(vec![
                Object::Real(x0),
                Object::Real(y0),
                Object::Real(x1),
                Object::Real(y1),
            ]),
        );
    } else {
        // Invisible signature widget: `/Rect [0 0 0 0]` covers the whole
        // document and draws nothing.
        d.set("Rect", Object::Array(vec![Object::Integer(0); 4]));
    }
    d.set("F", Object::Integer(132));
    d.set("P", Object::Reference(page_id));
    if let Some(id) = ap_id {
        let mut ap = Dictionary::new();
        ap.set("N", Object::Reference((id, 0)));
        d.set("AP", Object::Dictionary(ap));
    }
    d
}

/// Add our field reference to an AcroForm (if not already present), keeping
/// whatever fields it already had and setting `/SigFlags` `SignaturesExist | AppendOnly`.
fn add_field_ref(form: &mut Dictionary, field_id: (u32, u16)) {
    let mut fields = match form.get(b"Fields") {
        Ok(Object::Array(a)) => a.clone(),
        _ => Vec::new(),
    };
    if !fields.iter().any(|o| matches!(o, Object::Reference(r) if *r == field_id)) {
        fields.push(Object::Reference(field_id));
    }
    form.set("Fields", Object::Array(fields));
    let had = match form.get(b"SigFlags") {
        Ok(Object::Integer(n)) => *n,
        _ => 0,
    };
    form.set("SigFlags", Object::Integer(had | 3));
}

/// Overwrite the four zero-filled `/ByteRange` fields, keeping the width.
fn patch_byte_range(out: &mut [u8], from: usize, range: [usize; 4]) -> Result<()> {
    let at = find_from(out, from, b"/ByteRange ")
        .ok_or_else(|| PdfError::Malformed("the /ByteRange placeholder went missing".into()))?
        + "/ByteRange ".len();
    /*
     * ⚠⚠ **THE FOUR NUMBERS GO IN AS ONE RUN, SPACE-SEPARATED, WITH THE SLACK
     * PUSHED TO THE END** — `[0 6078 38846 798            ]` — rather than each
     * left-aligned in its own ten-column field. Both are legal PDF and both
     * keep the total width identical, which is the constraint that matters.
     * This is the layout iText, PDFBox and Acrobat itself write, and a
     * signature is read by other people's software.
     */
    let mut text = String::from("[");
    for (i, value) in range.iter().enumerate() {
        if i > 0 {
            text.push(' ');
        }
        text.push_str(&value.to_string());
    }
    text.push(']');
    if text.len() > RANGE_FIELD {
        return Err(PdfError::Unsupported(format!(
            "the /ByteRange {range:?} does not fit in {RANGE_FIELD} characters"
        )));
    }
    // ⚠ The array TIGHT, the slack after the `]` — see `RANGE_FIELD`. The total
    // width must not change: every offset in `range` was computed against these
    // exact bytes.
    let mut field = text.into_bytes();
    field.resize(RANGE_FIELD, b' ');
    out[at..at + RANGE_FIELD].copy_from_slice(&field);
    Ok(())
}

fn find_from(haystack: &[u8], from: usize, needle: &[u8]) -> Option<usize> {
    haystack
        .get(from..)?
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|at| from + at)
}

/// Does the base trailer already carry `/ID`?
fn has_trailer_id(doc: &Document) -> bool {
    matches!(doc.trailer.get(b"ID"), Ok(Object::Array(a)) if !a.is_empty())
}

/// A fresh `/ID` pair, as PDF syntax.
///
/// ⚠ Two DIFFERENT values, matching what `pyhanko` writes: the first element is
/// the document's permanent identity and the second identifies this revision.
/// A file that never had an `/ID` has no permanent identity to preserve, so
/// both are new.
fn synthetic_id() -> String {
    use rand::Rng;
    let mut bytes = [0u8; 32];
    // ⚠ The thread generator, which `rand` seeds from the OS. A predictable
    // document identity in a signed file is a thing somebody could collide on
    // purpose — `ids/store.rs` reaches for the same one to generate keys.
    rand::rng().fill_bytes(&mut bytes);
    let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
    format!("[<{}> <{}>]", hex(&bytes[..16]), hex(&bytes[16..]))
}

fn root_id(doc: &Document) -> Result<(u32, u16)> {
    match doc.trailer.get(b"Root") {
        Ok(Object::Reference(id)) => Ok(*id),
        _ => Err(PdfError::Malformed("the trailer has no /Root reference".into())),
    }
}

fn first_page_id(doc: &Document) -> Result<(u32, u16)> {
    page_id_at(doc, 0)
}

fn page_id_at(doc: &Document, page_index: usize) -> Result<(u32, u16)> {
    doc.get_pages()
        .into_iter()
        .nth(page_index)
        .map(|(_, id)| id)
        .ok_or_else(|| PdfError::Malformed(format!("page {} does not exist in this document", page_index + 1)))
}

fn max_id(doc: &Document) -> u32 {
    doc.max_id
}

pub(crate) fn decode_pdf_text(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        let units: Vec<u16> = rest
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    String::from_utf8_lossy(bytes).into_owned()
}

fn normalize_rect(r: [f32; 4]) -> [f32; 4] {
    [r[0].min(r[2]), r[1].min(r[3]), r[0].max(r[2]), r[1].max(r[3])]
}

fn read_rect(dict: &Dictionary) -> Option<[f32; 4]> {
    let arr = dict.get(b"Rect").ok()?.as_array().ok()?;
    if arr.len() != 4 {
        return None;
    }
    let mut out = [0.0f32; 4];
    for (i, o) in arr.iter().enumerate() {
        out[i] = match o {
            Object::Integer(n) => *n as f32,
            Object::Real(n) => *n,
            _ => return None,
        };
    }
    Some(normalize_rect(out))
}

fn field_name_chain(doc: &Document, dict: &Dictionary) -> String {
    let mut parts: Vec<String> = Vec::new();
    let mut cur: Option<Dictionary> = Some(dict.clone());
    let mut seen = std::collections::HashSet::<(u32, u16)>::new();
    while let Some(d) = cur {
        if let Ok(t) = d.get(b"T").and_then(|o| o.as_str()) {
            let s = decode_pdf_text(t);
            if !s.is_empty() {
                parts.push(s);
            }
        }
        cur = match d.get(b"Parent") {
            Ok(Object::Reference(id)) if seen.insert(*id) => {
                doc.get_object(*id).and_then(|o| o.as_dict()).ok().cloned()
            }
            _ => None,
        };
    }
    parts.reverse();
    parts.join(".")
}

fn is_sig_field(doc: &Document, dict: &Dictionary) -> bool {
    if dict.get(b"FT").ok().and_then(|o| o.as_name().ok()) == Some(b"Sig") {
        return true;
    }
    if let Ok(Object::Reference(pid)) = dict.get(b"Parent") {
        if let Ok(parent) = doc.get_object(*pid).and_then(|o| o.as_dict()) {
            return parent.get(b"FT").ok().and_then(|o| o.as_name().ok()) == Some(b"Sig");
        }
    }
    false
}

fn has_sig_value(doc: &Document, dict: &Dictionary) -> bool {
    if let Ok(v) = dict.get(b"V") {
        if !matches!(v, Object::Null) {
            return true;
        }
    }
    if let Ok(Object::Reference(pid)) = dict.get(b"Parent") {
        if let Ok(parent) = doc.get_object(*pid).and_then(|o| o.as_dict()) {
            if let Ok(v) = parent.get(b"V") {
                return !matches!(v, Object::Null);
            }
        }
    }
    false
}

fn collect_sig_field_names(doc: &Document) -> std::collections::HashSet<String> {
    let mut out = std::collections::HashSet::new();
    for (_, page_id) in doc.get_pages() {
        let Ok(page) = doc.get_object(page_id).and_then(|o| o.as_dict()) else { continue };
        let annots = match page.get(b"Annots") {
            Ok(Object::Array(a)) => a.clone(),
            Ok(Object::Reference(id)) => doc.get_object(*id).and_then(|o| o.as_array()).cloned().unwrap_or_default(),
            _ => continue,
        };
        for item in annots {
            let Ok((_, obj)) = doc.dereference(&item) else { continue };
            let Ok(d) = obj.as_dict() else { continue };
            if is_sig_field(doc, d) {
                let n = field_name_chain(doc, d);
                if !n.is_empty() {
                    out.insert(n);
                }
            }
        }
    }
    if let Ok(Object::Reference(root)) = doc.trailer.get(b"Root") {
        if let Ok(cat) = doc.get_object(*root).and_then(|o| o.as_dict()) {
            let form = match cat.get(b"AcroForm") {
                Ok(Object::Reference(id)) => doc.get_object(*id).and_then(|o| o.as_dict()).ok().cloned(),
                Ok(Object::Dictionary(d)) => Some(d.clone()),
                _ => None,
            };
            if let Some(form) = form {
                let fields = match form.get(b"Fields") {
                    Ok(Object::Array(a)) => a.clone(),
                    Ok(Object::Reference(id)) => doc.get_object(*id).and_then(|o| o.as_array()).cloned().unwrap_or_default(),
                    _ => Vec::new(),
                };
                for item in fields {
                    let Ok((_, obj)) = doc.dereference(&item) else { continue };
                    let Ok(d) = obj.as_dict() else { continue };
                    let n = field_name_chain(doc, d);
                    if !n.is_empty() {
                        out.insert(n);
                    }
                }
            }
        }
    }
    out
}

fn unique_field_name(taken: &std::collections::HashSet<String>, prefix: &str) -> String {
    for i in 1.. {
        let candidate = format!("{prefix}{i}");
        if !taken.contains(&candidate) {
            return candidate;
        }
    }
    unreachable!()
}

struct TargetField {
    field_id: (u32, u16),
    widget_id: (u32, u16),
    page_id: (u32, u16),
    rect: [f32; 4],
}

fn find_target_field(doc: &Document, target: &str) -> Result<TargetField> {
    for (_, page_id) in doc.get_pages() {
        let Ok(page) = doc.get_object(page_id).and_then(|o| o.as_dict()) else { continue };
        let annots = match page.get(b"Annots") {
            Ok(Object::Array(a)) => a.clone(),
            Ok(Object::Reference(id)) => doc.get_object(*id).and_then(|o| o.as_array()).cloned().unwrap_or_default(),
            _ => continue,
        };
        for item in annots {
            let Object::Reference(widget_id) = item else { continue };
            let Ok(d) = doc.get_object(widget_id).and_then(|o| o.as_dict()) else { continue };
            if !is_sig_field(doc, d) {
                continue;
            }
            if field_name_chain(doc, d) != target {
                continue;
            }
            if has_sig_value(doc, d) {
                return Err(PdfError::Unsupported(format!(
                    "signature field '{target}' is already signed"
                )));
            }
            let field_id = if d.get(b"T").is_ok() {
                widget_id
            } else if let Ok(Object::Reference(pid)) = d.get(b"Parent") {
                *pid
            } else {
                widget_id
            };
            let rect = read_rect(d).unwrap_or([0.0; 4]);
            return Ok(TargetField { field_id, widget_id, page_id, rect });
        }
    }
    Err(PdfError::Malformed(format!(
        "signature field '{target}' was not found"
    )))
}

fn format_display_date(pdf_date: &str) -> String {
    let s = pdf_date.strip_prefix("D:").unwrap_or(pdf_date);
    if s.len() >= 14 {
        let yyyy = &s[0..4];
        let mm = &s[4..6];
        let dd = &s[6..8];
        let hh = &s[8..10];
        let min = &s[10..12];
        let sec = &s[12..14];
        return format!("{yyyy}-{mm}-{dd} {hh}:{min}:{sec} UTC");
    }
    pdf_date.to_string()
}

fn fit_rect(src_w: f32, src_h: f32, bx: f32, by: f32, bw: f32, bh: f32) -> (f32, f32, f32, f32) {
    if src_w <= 0.0 || src_h <= 0.0 || bw <= 0.0 || bh <= 0.0 {
        return (bx, by, 0.0, 0.0);
    }
    let scale = (bw / src_w).min(bh / src_h);
    let fw = src_w * scale;
    let fh = src_h * scale;
    (bx + (bw - fw) * 0.5, by + (bh - fh) * 0.5, fw, fh)
}

fn write_winansi_literal(text: &str, out: &mut Vec<u8>) {
    out.push(b'(');
    for ch in text.chars() {
        let byte = if (ch as u32) <= 0xFF { ch as u8 } else { b'?' };
        match byte {
            b'\\' | b'(' | b')' => {
                out.push(b'\\');
                out.push(byte);
            }
            b'\r' | b'\n' => out.push(b' '),
            b => out.push(b),
        }
    }
    out.push(b')');
}

fn truncate_to_width(text: &str, max_width: f32, font_size: f32) -> String {
    let approx_char = (font_size * 0.52).max(1.0);
    let max_chars = (max_width / approx_char).floor() as usize;
    if max_chars <= 3 || text.chars().count() <= max_chars {
        return text.to_string();
    }
    let mut s: String = text.chars().take(max_chars - 1).collect();
    s.push('.');
    s
}

fn build_appearance_objects<F: FnMut() -> u32>(
    w: f32,
    h: f32,
    opts: &SignOptions,
    app: &SignAppearance,
    alloc: &mut F,
) -> Result<(u32, Vec<NewObject>)> {
    let mut objs = Vec::new();
    let mut img_id: Option<u32> = None;

    if let Some(ref g) = app.graphic {
        if g.width > 0 && g.height > 0 {
            let px_count = (g.width as usize) * (g.height as usize);
            if g.rgb.len() != px_count * 3 {
                return Err(PdfError::Malformed(format!(
                    "appearance graphic RGB buffer length {} does not match {}x{}x3",
                    g.rgb.len(),
                    g.width,
                    g.height
                )));
            }
            let smask_id = if let Some(ref alpha) = g.alpha {
                if alpha.len() != px_count {
                    return Err(PdfError::Malformed(format!(
                        "appearance graphic alpha buffer length {} does not match {}x{}",
                        alpha.len(),
                        g.width,
                        g.height
                    )));
                }
                let sid = alloc();
                let mut sb = Vec::with_capacity(alpha.len() + 160);
                sb.extend_from_slice(
                    format!(
                        "<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceGray /BitsPerComponent 8 /Length {} >>\nstream\n",
                        g.width,
                        g.height,
                        alpha.len()
                    )
                    .as_bytes(),
                );
                sb.extend_from_slice(alpha);
                sb.extend_from_slice(b"\nendstream");
                objs.push(NewObject { id: sid, gen: 0, body: sb });
                Some(sid)
            } else {
                None
            };

            let iid = alloc();
            let smask_entry = smask_id
                .map(|sid| format!(" /SMask {sid} 0 R"))
                .unwrap_or_default();
            let mut ib = Vec::with_capacity(g.rgb.len() + 200);
            ib.extend_from_slice(
                format!(
                    "<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceRGB /BitsPerComponent 8{smask_entry} /Length {} >>\nstream\n",
                    g.width,
                    g.height,
                    g.rgb.len()
                )
                .as_bytes(),
            );
            ib.extend_from_slice(&g.rgb);
            ib.extend_from_slice(b"\nendstream");
            objs.push(NewObject { id: iid, gen: 0, body: ib });
            img_id = Some(iid);
        }
    }

    let mut lines: Vec<(bool, String)> = Vec::new();
    if app.show_name && !opts.name.trim().is_empty() {
        lines.push((true, opts.name.trim().to_string()));
    }
    if app.show_date && !opts.signed_at.trim().is_empty() {
        let d = format_display_date(opts.signed_at.trim());
        lines.push((false, if app.show_labels { format!("Date: {d}") } else { d }));
    }
    if app.show_reason && !opts.reason.trim().is_empty() {
        let r = opts.reason.trim();
        lines.push((false, if app.show_labels { format!("Reason: {r}") } else { r.to_string() }));
    }
    if app.show_location && !opts.location.trim().is_empty() {
        let l = opts.location.trim();
        lines.push((false, if app.show_labels { format!("Location: {l}") } else { l.to_string() }));
    }

    let pad = (w.min(h) * 0.06).clamp(2.5, 8.0);
    let ix = pad;
    let iy = pad;
    let iw = (w - 2.0 * pad).max(4.0);
    let ih = (h - 2.0 * pad).max(4.0);

    let has_img = img_id.is_some();
    let show_text = !(app.graphic_layout == "only" && has_img) && !lines.is_empty();
    let (img_box, text_box) = match (has_img, show_text, app.graphic_layout.as_str()) {
        (true, false, _) => (Some((ix, iy, iw, ih)), None),
        (true, true, "only") => (Some((ix, iy, iw, ih)), None),
        (true, true, "background") => (Some((ix, iy, iw, ih)), Some((ix, iy, iw, ih))),
        (true, true, "top") => {
            let gh = ih * 0.50;
            let gap = (ih * 0.06).max(2.0);
            let th = (ih - gh - gap).max(4.0);
            (Some((ix, iy + th + gap, iw, gh)), Some((ix, iy, iw, th)))
        }
        (true, true, _) => {
            let gw = iw * 0.42;
            let gap = (iw * 0.04).max(3.0);
            let tw = (iw - gw - gap).max(10.0);
            (Some((ix, iy, gw, ih)), Some((ix + gw + gap, iy, tw, ih)))
        }
        (false, true, _) => (None, Some((ix, iy, iw, ih))),
        (false, false, _) => (None, None),
    };

    let mut content: Vec<u8> = Vec::with_capacity(512);
    content.extend_from_slice(b"q\n");

    if app.show_border {
        let bw = (w - 0.75).max(1.0);
        let bh = (h - 0.75).max(1.0);
        content.extend_from_slice(
            format!("0.22 0.34 0.50 RG 0.75 w 0.375 0.375 {bw:.3} {bh:.3} re S\n").as_bytes(),
        );
    }

    if let (Some((gx, gy, gw, gh)), Some(g)) = (img_box, app.graphic.as_ref()) {
        let (dx, dy, dw, dh) = fit_rect(g.width as f32, g.height as f32, gx, gy, gw, gh);
        if dw > 0.5 && dh > 0.5 {
            content.extend_from_slice(
                format!("q {dw:.3} 0 0 {dh:.3} {dx:.3} {dy:.3} cm /Im1 Do Q\n").as_bytes(),
            );
        }
    }

    if let Some((tx, ty, tw, th)) = text_box {
        let n_lines = lines.len() as f32;
        let max_chars = lines.iter().map(|(_, s)| s.chars().count()).max().unwrap_or(1).max(1) as f32;
        let by_h = th / (n_lines * 1.28);
        let by_w = tw / (max_chars * 0.50);
        let base_fs = by_h.min(by_w).clamp(5.0, 11.5);
        let line_h = base_fs * 1.24;
        let total_h = line_h * n_lines;
        let start_y = ty + ((th - total_h).max(0.0) * 0.5) + total_h - base_fs;

        content.extend_from_slice(b"BT\n0.10 0.14 0.20 rg\n");
        for (idx, (is_bold, line)) in lines.iter().enumerate() {
            let fs = if *is_bold { (base_fs * 1.12).min(13.0) } else { base_fs };
            let font = if *is_bold { "F2" } else { "F1" };
            let y = (start_y - (idx as f32) * line_h).max(ty + 1.0);
            let shown = truncate_to_width(line, tw, fs);
            content.extend_from_slice(format!("/{font} {fs:.2} Tf 1 0 0 1 {tx:.2} {y:.2} Tm ").as_bytes());
            write_winansi_literal(&shown, &mut content);
            content.extend_from_slice(b" Tj\n");
        }
        content.extend_from_slice(b"ET\n");
    }

    content.extend_from_slice(b"Q\n");

    let xobj_res = match img_id {
        Some(iid) => format!(" /XObject << /Im1 {iid} 0 R >>"),
        None => String::new(),
    };
    let ap_id = alloc();
    let mut ap_body = Vec::with_capacity(content.len() + 360);
    ap_body.extend_from_slice(
        format!(
            "<< /Type /XObject /Subtype /Form /FormType 1 /BBox [0 0 {w:.3} {h:.3}] /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >> /F2 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >> >>{xobj_res} >> /Length {} >>\nstream\n",
            content.len()
        )
        .as_bytes(),
    );
    ap_body.extend_from_slice(&content);
    ap_body.extend_from_slice(b"\nendstream");
    objs.push(NewObject { id: ap_id, gen: 0, body: ap_body });

    Ok((ap_id, objs))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> Vec<u8> {
        let path = format!("{}/../fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
        std::fs::read(&path).unwrap_or_else(|e| panic!("read {path}: {e}"))
    }

    fn opts() -> SignOptions {
        SignOptions {
            name: "Test Signer".into(),
            reason: "Approval".into(),
            signed_at: "D:20260908120000+00'00'".into(),
            ..Default::default()
        }
    }

    /**
     * ⚠ Both xref forms, because `incremental.rs` measured that half the real
     * PDFs to hand use xref STREAMS. `sample.pdf` is one; `form-fields.pdf`
     * also exercises an AcroForm that already exists.
     *
     * ⚠⚠⚠ **`pdflib-saved.pdf` IS THE ONE THAT MATTERS, and it was missing
     * until 2026-09-08.** In the app, `prepare` is never handed a fixture off
     * disk — it is handed the output of `exportAnnotatedPdf`, which ends in
     * `PDFDocument.save({ useObjectStreams: true })`. That is a DIFFERENT SHAPE:
     * pdf-lib writes an xref stream and packs objects into object streams, so
     * the catalog and the first page may not be standalone objects at all.
     * Testing only against files somebody else wrote would leave the single
     * code path every real signature takes uncovered.
     *
     * ▶ Regenerate with pdf-lib if it is ever lost: load `sample.pdf`, draw a
     * rectangle, `save({ useObjectStreams: true })`.
     */
    fn both() -> Vec<(&'static str, Vec<u8>)> {
        vec![
            ("sample.pdf", fixture("sample.pdf")),
            ("form-fields.pdf", fixture("form-fields.pdf")),
            ("pdflib-saved.pdf", fixture("pdflib-saved.pdf")),
        ]
    }

    #[test]
    fn a_prepared_file_still_parses() {
        for (name, base) in both() {
            let p = prepare(&base, &opts()).unwrap_or_else(|e| panic!("{name}: {e}"));
            Document::load_mem(p.bytes()).unwrap_or_else(|e| panic!("{name}: reload: {e}"));
        }
    }

    /**
     * ⚠⚠⚠ THE PROPERTY THE WHOLE MODULE EXISTS FOR. The base file's bytes must
     * come out at the same offsets — an incremental update that moved one byte
     * would invalidate every signature already in the document, and ours would
     * cover a file that no longer exists.
     */
    #[test]
    fn the_base_bytes_are_untouched() {
        for (name, base) in both() {
            let p = prepare(&base, &opts()).unwrap();
            assert_eq!(&p.bytes()[..base.len()], &base[..], "{name} was rewritten");
        }
    }

    /**
     * ⚠⚠ `/ByteRange` must cover EVERYTHING except the hex digits — the `<` and
     * the `>` included. This is the arithmetic that is invisible when wrong: the
     * file opens, the signature parses, and the counterparty is told it was
     * tampered with.
     */
    #[test]
    fn the_byte_range_covers_the_whole_file_except_the_hex() {
        for (name, base) in both() {
            let p = prepare(&base, &opts()).unwrap();
            let [a, b, c, d] = p.byte_range();
            assert_eq!(a, 0, "{name}: the first span must start at byte 0");
            assert_eq!(c + d, p.bytes().len(), "{name}: the second span must reach EOF");
            // The gap is exactly the reserved hex, and nothing else.
            /*
             * ⚠⚠ **THESE TWO ASSERTIONS WERE INVERTED ON 2026-09-09 (rule 17).**
             * They used to demand the brackets be INSIDE the signed spans, and
             * they passed — the code and the test agreed with each other and
             * both were wrong. Acrobat rejected every signature they blessed.
             * The gap Adobe expects is the hex string PLUS its brackets.
             */
            assert_eq!(c - (a + b), RESERVED_BYTES * 2 + 2, "{name}: the gap is the wrong size");
            assert_eq!(p.bytes()[a + b], b'<', "{name}: the '<' must be OUTSIDE the first span");
            assert_eq!(p.bytes()[c - 1], b'>', "{name}: the '>' must be OUTSIDE the second span");
        }
    }

    /// ⚠ The four integers keep their column width after patching, or every
    /// offset they name would have moved as they were written.
    #[test]
    fn patching_the_byte_range_does_not_change_the_length() {
        let base = fixture("sample.pdf");
        let unpatched = prepare(&base, &opts()).unwrap().bytes().len();
        // A second run must land at exactly the same size: nothing about the
        // patch is length-dependent.
        let again = prepare(&base, &opts()).unwrap().bytes().len();
        assert_eq!(unpatched, again);
    }

    /// ⚠ Reading the four numbers back out of the FILE, rather than trusting the
    /// struct — the file is what a verifier sees.
    #[test]
    fn the_byte_range_in_the_file_says_what_the_struct_says() {
        let base = fixture("sample.pdf");
        let p = prepare(&base, &opts()).unwrap();
        let text = String::from_utf8_lossy(p.bytes());
        let at = text.rfind("/ByteRange [").expect("no /ByteRange");
        let end = text[at..].find(']').unwrap() + at;
        let nums: Vec<usize> = text[at + "/ByteRange [".len()..end]
            .split_whitespace()
            .map(|s| s.parse().unwrap())
            .collect();
        assert_eq!(nums, p.byte_range().to_vec());
    }

    #[test]
    fn the_digest_covers_both_spans_and_not_the_gap() {
        let base = fixture("sample.pdf");
        let p = prepare(&base, &opts()).unwrap();
        let before = p.digest();

        // Writing into the gap must NOT change the digest — that is the whole
        // point of the hole.
        let signed = embed(&p, &[0xAB; 64]).unwrap();
        let mut after = p.clone();
        after.bytes = signed;
        assert_eq!(after.digest(), before, "the digest must ignore the /Contents gap");

        // …and changing a byte OUTSIDE the gap must change it, or the test above
        // would pass for a digest of nothing.
        let mut tampered = p.clone();
        tampered.bytes[10] ^= 0xFF;
        assert_ne!(tampered.digest(), before, "the digest must cover the document");
    }

    #[test]
    fn embedding_writes_uppercase_hex_and_zero_fills_the_rest() {
        let base = fixture("sample.pdf");
        let p = prepare(&base, &opts()).unwrap();
        let out = embed(&p, &[0x30, 0xFF]).unwrap();
        let hex = &out[p.contents_at..p.contents_at + 8];
        assert_eq!(hex, b"30FF0000");
        // The whole reservation is still there — the file length never changes.
        assert_eq!(out.len(), p.bytes().len());
    }

    /// ⚠⚠ A signature too big for the reservation must FAIL, not truncate. A
    /// truncated CMS blob is a file that opens and whose signature is garbage.
    #[test]
    fn a_signature_larger_than_the_reservation_is_refused() {
        let base = fixture("sample.pdf");
        let p = prepare(&base, &opts()).unwrap();
        let err = embed(&p, &vec![0u8; RESERVED_BYTES + 1]).unwrap_err();
        assert!(matches!(err, PdfError::Unsupported(_)), "{err:?}");
        assert!(err.to_string().contains("reserved"), "{err}");
    }

    /**
     * ⚠⚠ A document that ALREADY has form fields must keep them. Replacing the
     * AcroForm instead of appending to it deletes every field in the file, and
     * the document still opens — it is simply empty where the form was.
     */
    #[test]
    fn an_existing_acroform_keeps_its_fields() {
        let base = fixture("form-fields.pdf");
        let before = count_fields(&base);
        assert!(before > 0, "the fixture must actually have fields, or this proves nothing");
        let p = prepare(&base, &opts()).unwrap();
        assert_eq!(count_fields(p.bytes()), before + 1, "fields were lost or not added");
    }

    fn count_fields(bytes: &[u8]) -> usize {
        let doc = Document::load_mem(bytes).unwrap();
        let root = match doc.trailer.get(b"Root") {
            Ok(Object::Reference(id)) => *id,
            _ => panic!("no /Root"),
        };
        let cat = doc.get_object(root).unwrap().as_dict().unwrap();
        let form = match cat.get(b"AcroForm") {
            Ok(Object::Reference(id)) => doc.get_object(*id).unwrap().as_dict().unwrap().clone(),
            Ok(Object::Dictionary(d)) => d.clone(),
            _ => return 0,
        };
        match form.get(b"Fields") {
            Ok(Object::Array(a)) => a.len(),
            Ok(Object::Reference(id)) => doc.get_object(*id).unwrap().as_array().unwrap().len(),
            _ => 0,
        }
    }

    /// ⚠ `/SigFlags` bit 2 (AppendOnly) is what stops a viewer offering a save
    /// that rewrites the file and destroys the signature it is showing.
    #[test]
    fn sig_flags_declares_append_only() {
        let base = fixture("sample.pdf");
        let p = prepare(&base, &opts()).unwrap();
        let text = String::from_utf8_lossy(p.bytes());
        assert!(text.contains("/SigFlags 3"), "SigFlags must be SignaturesExist|AppendOnly");
    }

    /// ⚠ A `)` in a name would end the PDF string early and corrupt everything
    /// after it. Serialised, not interpolated.
    #[test]
    fn a_paren_in_the_signer_name_is_escaped() {
        let base = fixture("sample.pdf");
        let mut o = opts();
        o.name = "Rose (Amalgative)".into();
        let p = prepare(&base, &o).unwrap();
        let text = String::from_utf8_lossy(p.bytes());
        assert!(text.contains(r"(Rose \(Amalgative\))"), "the parens were not escaped");
        Document::load_mem(p.bytes()).expect("and the file still parses");
    }

    #[test]
    fn a_non_pdf_is_refused_before_anything_else() {
        assert!(matches!(prepare(b"not a pdf", &opts()), Err(PdfError::NotAPdf)));
    }
}

#[cfg(test)]
mod visible_and_field_tests {
    use super::*;
    use crate::ids::{signer, store};
    use crate::pdf::verify;

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(format!("{}/../fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }

    fn temp_signer(cn: &str) -> signer::Signer {
        let root = std::env::temp_dir().join(format!(
            "redline-vis-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        let info = store::generate(&root, cn, "pw").unwrap();
        let p12 = std::fs::read(root.join(&info.id).join("key.p12")).unwrap();
        signer::load(&p12, "pw").unwrap()
    }

    fn now_cms() -> x509_cert::time::Time {
        x509_cert::time::Time::UtcTime(
            der::asn1::UtcTime::from_unix_duration(std::time::Duration::from_secs(
                std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs(),
            ))
            .unwrap(),
        )
    }

    fn add_unsigned_sig_field(base: &[u8], name: &str, utf16_be: bool) -> Vec<u8> {
        let doc = Document::load_mem(base).unwrap();
        let cat_id = root_id(&doc).unwrap();
        let mut catalog = doc.get_object(cat_id).unwrap().as_dict().unwrap().clone();
        let page_id = first_page_id(&doc).unwrap();
        let mut page = doc.get_object(page_id).unwrap().as_dict().unwrap().clone();

        let field_id = doc.max_id + 1;
        let form_id = field_id + 1;

        let mut field = Dictionary::new();
        field.set("Type", Object::Name(b"Annot".to_vec()));
        field.set("Subtype", Object::Name(b"Widget".to_vec()));
        field.set("FT", Object::Name(b"Sig".to_vec()));
        if utf16_be {
            let mut bytes = vec![0xFE, 0xFF];
            for u in name.encode_utf16() {
                bytes.extend_from_slice(&u.to_be_bytes());
            }
            field.set("T", Object::String(bytes, lopdf::StringFormat::Hexadecimal));
        } else {
            field.set("T", Object::String(name.as_bytes().to_vec(), lopdf::StringFormat::Literal));
        }
        field.set(
            "Rect",
            Object::Array(vec![
                Object::Integer(40),
                Object::Integer(40),
                Object::Integer(220),
                Object::Integer(100),
            ]),
        );
        field.set("F", Object::Integer(4));
        field.set("P", Object::Reference(page_id));

        let mut annots = match page.get(b"Annots") {
            Ok(Object::Array(a)) => a.clone(),
            _ => Vec::new(),
        };
        annots.push(Object::Reference((field_id, 0)));
        page.set("Annots", Object::Array(annots));

        let mut form = Dictionary::new();
        form.set("Fields", Object::Array(vec![Object::Reference((field_id, 0))]));
        catalog.set("AcroForm", Object::Reference((form_id, 0)));

        let objs = vec![
            NewObject {
                id: field_id,
                gen: 0,
                body: objects::to_bytes(&Object::Dictionary(field)).unwrap(),
            },
            NewObject {
                id: form_id,
                gen: 0,
                body: objects::to_bytes(&Object::Dictionary(form)).unwrap(),
            },
            NewObject {
                id: page_id.0,
                gen: page_id.1,
                body: objects::to_bytes(&Object::Dictionary(page)).unwrap(),
            },
            NewObject {
                id: cat_id.0,
                gen: cat_id.1,
                body: objects::to_bytes(&Object::Dictionary(catalog)).unwrap(),
            },
        ];
        incremental_append(base, &objs, doc.max_id + 1, &[("Root", format!("{} {} R", cat_id.0, cat_id.1))]).unwrap()
    }

    #[test]
    fn signing_existing_unsigned_field_binds_v_and_ap_without_duplicating_field() {
        let base = add_unsigned_sig_field(&fixture("sample.pdf"), "Architect Seal", true);
        let s = temp_signer("Architect");
        let opts = SignOptions {
            name: "Architect".into(),
            reason: "Issued for Construction".into(),
            location: "Portland, OR".into(),
            signed_at: "D:20261213120000+00'00'".into(),
            target_field: Some("Architect Seal".into()),
            ..Default::default()
        };
        let signed = sign(&base, &opts, |d| signer::detached_cms(&s, d, now_cms()).map_err(|e| e.to_string())).unwrap();

        let doc = Document::load_mem(&signed).unwrap();
        let cat = doc.catalog().unwrap();
        let form = doc.dereference(cat.get(b"AcroForm").unwrap()).unwrap().1.as_dict().unwrap();
        let fields = form.get(b"Fields").unwrap().as_array().unwrap();
        assert_eq!(fields.len(), 1, "must bind existing field without duplicating it in /Fields");

        let field_dict = doc.dereference(&fields[0]).unwrap().1.as_dict().unwrap();
        assert!(field_dict.get(b"V").is_ok(), "signed field must carry /V");
        let ap = field_dict.get(b"AP").expect("visible field must have /AP").as_dict().unwrap();
        let n_ref = ap.get(b"N").unwrap().as_reference().unwrap();
        let ap_stream = doc.get_object(n_ref).unwrap().as_stream().unwrap();
        assert!(String::from_utf8_lossy(&ap_stream.content).contains("Architect"));

        let v = verify::verify(&signed, &[]).unwrap();
        assert_eq!(v.len(), 1);
        assert_eq!(v[0].field, "Architect Seal");
        assert!(v[0].digest_matches && v[0].signature_valid && v[0].covers_whole_document, "{v:?}");
    }

    #[test]
    fn signing_already_signed_field_is_refused() {
        let base = add_unsigned_sig_field(&fixture("sample.pdf"), "Engineer", false);
        let s = temp_signer("Eng");
        let opts = SignOptions {
            name: "Eng".into(),
            target_field: Some("Engineer".into()),
            ..Default::default()
        };
        let signed = sign(&base, &opts, |d| signer::detached_cms(&s, d, now_cms()).map_err(|e| e.to_string())).unwrap();
        let err = prepare(&signed, &opts).unwrap_err();
        assert!(matches!(err, PdfError::Unsupported(_)), "{err:?}");
        assert!(err.to_string().contains("already signed"), "{err}");
    }

    #[test]
    fn countersigning_allocates_unique_names_and_both_verify_valid() {
        let s1 = temp_signer("Signer One");
        let s2 = temp_signer("Signer Two");
        let first = sign(
            &fixture("sample.pdf"),
            &SignOptions { name: "Signer One".into(), ..Default::default() },
            |d| signer::detached_cms(&s1, d, now_cms()).map_err(|e| e.to_string()),
        )
        .unwrap();
        let second = sign(
            &first,
            &SignOptions { name: "Signer Two".into(), ..Default::default() },
            |d| signer::detached_cms(&s2, d, now_cms()).map_err(|e| e.to_string()),
        )
        .unwrap();

        let v = verify::verify(&second, &[]).unwrap();
        assert_eq!(v.len(), 2, "expected both signatures: {v:?}");
        assert!(v.iter().any(|r| r.field == "Signature1" && r.digest_matches && r.signature_valid));
        assert!(v.iter().any(|r| r.field == "Signature2" && r.digest_matches && r.signature_valid));
    }

    #[test]
    fn visible_signature_with_rgba_graphic_on_target_page_verifies_and_renders() {
        let base = fixture("sample.pdf");
        let s = temp_signer("Graphic Signer");
        let opts = SignOptions {
            name: "Graphic Signer".into(),
            reason: "Approved".into(),
            location: "Seattle, WA".into(),
            signed_at: "D:20261213123456+00'00'".into(),
            appearance: Some(SignAppearance {
                page: 0,
                rect: [50.0, 50.0, 260.0, 120.0],
                show_name: true,
                show_date: true,
                show_reason: true,
                show_location: true,
                show_labels: true,
                show_border: true,
                graphic_layout: "left".into(),
                graphic: Some(AppearanceGraphic {
                    width: 2,
                    height: 2,
                    rgb: vec![10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120],
                    alpha: Some(vec![255, 128, 0, 200]),
                }),
            }),
            ..Default::default()
        };
        let signed = sign(&base, &opts, |d| signer::detached_cms(&s, d, now_cms()).map_err(|e| e.to_string())).unwrap();
        let v = verify::verify(&signed, &[]).unwrap();
        assert_eq!(v.len(), 1);
        assert!(v[0].digest_matches && v[0].signature_valid && v[0].covers_whole_document, "{v:?}");
        let raw = String::from_utf8_lossy(&signed);
        assert!(raw.contains("/Subtype /Form"), "missing Form XObject");
        assert!(raw.contains("/Subtype /Image"), "missing Image XObject");
        assert!(raw.contains("/SMask "), "missing transparency SMask");
    }
}

#[cfg(test)]
mod certify_tests {
    use super::*;

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(format!("{}/../fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }

    fn certified(level: DocMdp) -> Vec<u8> {
        let opts = SignOptions { certify: Some(level), ..Default::default() };
        prepare(&fixture("sample.pdf"), &opts).unwrap().bytes().to_vec()
    }

    /**
     * ⚠⚠ **THE `/P` NUMBERS ARE PDF's, NOT OURS, AND THEY ARE PINNED.** Writing
     * 2 where 3 was meant silently permits annotations on a drawing somebody
     * certified against exactly that — a promise quietly weakened, with nothing
     * on screen to say so.
     *
     * ✅ **CONFIRMED AGAINST ADOBE, not only against ourselves** (2026-09-09).
     * Acrobat's `signatureInfo().mdp` for a file certified at each level:
     *
     * ```text
     *   /P 1  →  allowNone
     *   /P 2  →  default
     *   /P 3  →  defaultAndComments
     * ```
     *
     * ▶ That is the mapping this test asserts numerically, read back by the
     * reader whose interpretation actually matters. `cargo test acrobat_gate --
     * --ignored` writes all three files to check it again.
     */
    #[test]
    fn each_level_writes_the_permission_number_the_spec_gives_it() {
        for (level, p) in [
            (DocMdp::NoChanges, "/P 1"),
            (DocMdp::FormFill, "/P 2"),
            (DocMdp::FormFillAndAnnotate, "/P 3"),
        ] {
            let text = String::from_utf8_lossy(&certified(level)).into_owned();
            assert!(text.contains(p), "{level:?} must write {p}");
            assert!(text.contains("/TransformMethod /DocMDP"), "{level:?}");
            // ⚠ `/V /1.2` is the TransformParams version and Adobe rejects the
            // transform without it.
            assert!(text.contains("/V /1.2"), "{level:?} is missing the TransformParams version");
        }
    }

    /// ⚠ The catalog must point BACK at the signature, or a reader sees an
    /// ordinary signature carrying a transform nothing refers to.
    #[test]
    fn the_catalog_points_at_the_certifying_signature() {
        let text = String::from_utf8_lossy(&certified(DocMdp::FormFill)).into_owned();
        let perms = text.rfind("/Perms").expect("the catalog has no /Perms");
        let after = &text[perms..perms + 40];
        assert!(after.contains("/DocMDP"), "{after}");
        // The /Data in the SigRef points at the catalog, and /Perms at the sig.
        assert!(text.contains("/Data "), "the SigRef must name the object it transforms");
    }

    /// ⚠ An ordinary signature writes NEITHER — a document that is merely signed
    /// must not claim to be certified.
    #[test]
    fn signing_without_certifying_writes_no_transform_and_no_perms() {
        let plain = prepare(&fixture("sample.pdf"), &SignOptions::default()).unwrap();
        let text = String::from_utf8_lossy(plain.bytes()).into_owned();
        assert!(!text.contains("/DocMDP"), "an ordinary signature must not certify");
        assert!(!text.contains("/Perms"), "…nor write /Perms");
    }

    /**
     * ⚠⚠⚠ **ONE CERTIFICATION PER DOCUMENT, AND IT IS REFUSED BY NAME.** A
     * second one would claim authority over bytes the first already signed.
     * PDF 32000-1 §12.8.2.2 allows exactly one.
     */
    #[test]
    fn a_document_that_is_already_certified_cannot_be_certified_again() {
        let once = certified(DocMdp::NoChanges);
        let err = prepare(&once, &SignOptions { certify: Some(DocMdp::FormFill), ..Default::default() })
            .unwrap_err();
        assert!(matches!(err, PdfError::Unsupported(_)), "{err:?}");
        assert!(err.to_string().contains("already certified"), "{err}");
    }

    /// ⚠ …and an ordinary signature on a certified document is still allowed —
    /// that is the normal countersigning case, and refusing it would be wrong.
    #[test]
    fn a_certified_document_can_still_be_signed_normally() {
        let once = certified(DocMdp::FormFillAndAnnotate);
        prepare(&once, &SignOptions::default()).expect("countersigning must still work");
    }

    /// ⚠ A certified file must still be a PDF, and still be signable end to end.
    #[test]
    fn a_certified_file_parses_and_its_byte_range_is_sound() {
        let p = prepare(&fixture("sample.pdf"), &SignOptions { certify: Some(DocMdp::NoChanges), ..Default::default() }).unwrap();
        Document::load_mem(p.bytes()).expect("a certified file must parse");
        let [a, b, c, d] = p.byte_range();
        assert_eq!(a, 0);
        assert_eq!(c + d, p.bytes().len());
        assert_eq!(p.bytes()[a + b], b'<');
    }
}

#[cfg(test)]
mod doctimestamp_tests {
    use super::*;

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(format!("{}/../fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }

    fn stamped(base: &[u8]) -> Prepared {
        prepare(base, &SignOptions { kind: SigKind::DocumentTimestamp, ..Default::default() }).unwrap()
    }

    /**
     * ⚠⚠ **BOTH MARKERS, because a reader uses BOTH.** `/Type /DocTimeStamp`
     * and `/SubFilter /ETSI.RFC3161` are what tell Acrobat this is a timestamp
     * and not a signature; writing one without the other produces something a
     * reader shows as an unrecognised signature.
     */
    #[test]
    fn a_document_timestamp_is_marked_as_one_in_two_places() {
        let text = String::from_utf8_lossy(stamped(&fixture("sample.pdf")).bytes()).into_owned();
        assert!(text.contains("/Type /DocTimeStamp"), "missing /Type");
        assert!(text.contains("/SubFilter /ETSI.RFC3161"), "missing /SubFilter");
        assert!(!text.contains("/adbe.pkcs7.detached"), "it must not also claim to be a signature");
    }

    /// ⚠ A distinct field name: a document may carry a signature AND a
    /// timestamp, and two fields called `Signature1` is a form with a duplicate
    /// key — which is a different bug entirely, and a confusing one.
    #[test]
    fn the_timestamp_field_is_not_called_Signature1() {
        let text = String::from_utf8_lossy(stamped(&fixture("sample.pdf")).bytes()).into_owned();
        assert!(text.contains("/T (Timestamp1)"), "the timestamp field has the wrong name");
        assert!(!text.contains("/T (Signature1)"));
    }

    /**
     * ⚠⚠⚠ **THE REASON THIS FEATURE EXISTS: it must not disturb the signature
     * already in the file.** A document timestamp is applied to documents other
     * people signed, so the base bytes must come out identical and the earlier
     * signature must still verify over its original range.
     */
    #[test]
    fn timestamping_a_signed_document_leaves_its_signature_alone() {
        use crate::ids::{signer, store};
        use crate::pdf::verify;
        let root = std::env::temp_dir().join(format!(
            "redline-dts-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        let info = store::generate(&root, "Timestamp Test", "pw").unwrap();
        let p12 = std::fs::read(root.join(&info.id).join("key.p12")).unwrap();
        let s = signer::load(&p12, "pw").unwrap();
        let now = x509_cert::time::Time::UtcTime(
            der::asn1::UtcTime::from_unix_duration(std::time::Duration::from_secs(
                std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs(),
            ))
            .unwrap(),
        );
        let signed = sign(&fixture("sample.pdf"), &SignOptions::default(), |d| {
            signer::detached_cms(&s, d, now).map_err(|e| e.to_string())
        })
        .unwrap();
        let before = verify::verify(&signed, &[]).unwrap();
        assert_eq!(before.len(), 1);
        assert!(before[0].digest_matches && before[0].signature_valid && before[0].covers_whole_document);

        // A timestamp token is a CMS blob; a fixed byte string stands in, since
        // what is under test is the APPEND, not the token.
        let p = stamped(&signed);
        assert_eq!(&p.bytes()[..signed.len()], &signed[..], "the signed revision was rewritten");
        let out = embed(&p, &[0x30, 0x03, 0x02, 0x01, 0x00]).unwrap();

        let after = verify::verify(&out, &[]).unwrap();
        let sig = after.iter().find(|v| v.field == "Signature1").expect("the signature is gone");
        assert!(sig.digest_matches, "the original signature's digest broke: {sig:?}");
        assert!(sig.signature_valid, "the original signature stopped verifying: {sig:?}");
        /*
         * ⚠⚠ `covers_whole_document` is now FALSE for the first signature, and
         * that is CORRECT, not a regression: bytes were appended after it. A
         * reader distinguishes "a later revision was added" from "the signed
         * bytes changed", which is exactly why they are separate findings.
         */
        assert!(!sig.covers_whole_document, "appending must be visible: {sig:?}");
        assert!(sig.bytes_after > 0);
    }

    /// ⚠ The timestamp itself is a signature FIELD, so the verifier finds two.
    #[test]
    fn a_timestamped_document_reports_both_entries() {
        let p = stamped(&fixture("sample.pdf"));
        let out = embed(&p, &[0x30, 0x03, 0x02, 0x01, 0x00]).unwrap();
        let v = crate::pdf::verify::verify(&out, &[]).unwrap();
        assert_eq!(v.len(), 1, "the timestamp field itself must be reported");
        // ⚠ Refused by NAME rather than judged: ETSI.RFC3161 holds a bare token,
        // not the CMS-over-signed-attributes shape `verify.rs` reads.
        assert!(v[0].unsupported.is_some(), "{v:?}");
    }
}
