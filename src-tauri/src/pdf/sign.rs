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
use super::sign_appearance::build_appearance_objects;
use super::{objects, PdfError, Result};

pub use super::sign_appearance::{AppearanceGraphic, SignAppearance};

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

/// What the signer says about itself. ⚠ None of it is verified by anything —
/// these are the signer's own declarations, exactly as `SignaturesPanel` already
/// says about the ones it reads.
#[derive(Debug, Clone, Default)]
pub struct SignOptions {
    pub name: String,
    pub distinguished_name: String,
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
    #[cfg(test)]
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    #[cfg(test)]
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
            let rot = page_rotation(&doc, found.page_id);
            let (id, objs) = build_appearance_objects(rect_w, rect_h, rot, opts, &app, &mut alloc)?;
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
            let rot = page_rotation(&doc, pid);
            let (id, objs) = build_appearance_objects(w, h, rot, opts, app, &mut alloc)?;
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

    let size = max_id(&doc) + 1;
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
#[cfg(test)]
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

/// Effective `/Rotate` angle of a page (0 | 90 | 180 | 270), walking `/Parent`
/// since PDF allows `/Rotate` to be inherited from a `/Pages` ancestor.
fn page_rotation(doc: &Document, page_id: (u32, u16)) -> i64 {
    let mut cur = Some(page_id);
    let mut visited = std::collections::HashSet::new();
    for _ in 0..16 {
        let Some(id) = cur else { break };
        if !visited.insert(id) {
            break;
        }
        let Ok(dict) = doc.get_object(id).and_then(|o| o.as_dict()) else {
            break;
        };
        if let Ok(obj) = dict.get(b"Rotate") {
            let deg = match obj {
                Object::Integer(n) => Some(*n),
                Object::Real(n) => Some(n.round() as i64),
                _ => None,
            };
            if let Some(d) = deg {
                return ((d % 360) + 360) % 360;
            }
        }
        cur = match dict.get(b"Parent") {
            Ok(Object::Reference(pid)) => Some(*pid),
            _ => None,
        };
    }
    0
}

fn max_id(doc: &Document) -> u32 {
    let from_size = match doc.trailer.get(b"Size") {
        Ok(Object::Integer(n)) if *n > 0 => (*n as u32).saturating_sub(1),
        _ => 0,
    };
    doc.max_id.max(from_size)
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

#[cfg(test)]
#[path = "sign_tests.rs"]
mod sign_tests;
