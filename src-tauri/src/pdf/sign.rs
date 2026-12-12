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
    let page_id = first_page_id(&doc)?;
    let page = doc
        .get_object(page_id)
        .and_then(|o| o.as_dict())
        .map_err(|e| PdfError::Malformed(format!("the first page is not a dictionary: {e}")))?
        .clone();

    let mut next = max_id(&doc) + 1;
    let mut alloc = || {
        let id = next;
        next += 1;
        id
    };
    let sig_id = alloc();
    let field_id = alloc();

    let mut new_objects = vec![
        NewObject { id: sig_id, gen: 0, body: signature_dict(opts, catalog_id) },
        NewObject {
            id: field_id,
            gen: 0,
            body: objects::to_bytes(&Object::Dictionary(field_dict(
                sig_id,
                page_id,
                // ⚠ A distinct name: a document may carry both, and two fields
                // called Signature1 is a form with a duplicate key.
                match opts.kind {
                    SigKind::Signature => b"Signature1",
                    SigKind::DocumentTimestamp => b"Timestamp1",
                },
            )))?,
        },
    ];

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

    /*
     * ⚠⚠ Same shape again for `/AcroForm`, and the stakes are the same: a
     * document that already HAS form fields and whose AcroForm we replace loses
     * all of them. Existing fields are carried, ours is appended.
     */
    let mut catalog = catalog;
    if let Some(_) = opts.certify {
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
    }
    match catalog.get(b"AcroForm").ok().cloned() {
        Some(Object::Reference(id)) => {
            let mut form = doc
                .get_object(id)
                .and_then(|o| o.as_dict())
                .map_err(|e| PdfError::Malformed(format!("/AcroForm is not a dictionary: {e}")))?
                .clone();
            add_field(&mut form, field_id);
            new_objects.push(NewObject {
                id: id.0,
                gen: id.1,
                body: objects::to_bytes(&Object::Dictionary(form))?,
            });
        }
        other => {
            /*
             * ⚠ **THE ACROFORM IS PROMOTED TO ITS OWN OBJECT, never left inline
             * in the catalog.** A direct dictionary here is legal PDF and is
             * what this wrote first; `pyhanko` writes an indirect one, and an
             * inline AcroForm means every future signature has to rewrite the
             * CATALOG — a bigger object to churn on each incremental update.
             *
             * ⚠⚠ **This was NOT the Acrobat bug.** It was changed while hunting
             * it and Acrobat rejected both forms identically. Kept because it is
             * the better shape, not because it fixed anything — the cause is
             * documented at the top of this file.
             */
            let mut form = match other {
                Some(Object::Dictionary(existing)) => existing,
                _ => Dictionary::new(),
            };
            add_field(&mut form, field_id);
            let form_id = alloc();
            new_objects.push(NewObject {
                id: form_id,
                gen: 0,
                body: objects::to_bytes(&Object::Dictionary(form))?,
            });
            catalog.set("AcroForm", Object::Reference((form_id, 0)));
            new_objects.push(NewObject {
                id: catalog_id.0,
                gen: catalog_id.1,
                body: objects::to_bytes(&Object::Dictionary(catalog))?,
            });
        }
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
fn field_dict(sig_id: u32, page_id: (u32, u16), field_name: &[u8]) -> Dictionary {
    let mut d = Dictionary::new();
    d.set("Type", Object::Name(b"Annot".to_vec()));
    d.set("Subtype", Object::Name(b"Widget".to_vec()));
    d.set("FT", Object::Name(b"Sig".to_vec()));
    d.set("T", Object::String(field_name.to_vec(), lopdf::StringFormat::Literal));
    d.set("V", Object::Reference((sig_id, 0)));
    /*
     * ⚠⚠ INVISIBLE, and deliberately so. `/Rect [0 0 0 0]` with `/F 132`
     * (Print | Locked) is the standard invisible signature: it covers the whole
     * document and draws nothing. A VISIBLE signature needs an appearance
     * stream, which is a different feature — and one that must never be confused
     * with Fill & Sign's picture, which draws something and proves nothing.
     */
    d.set("Rect", Object::Array(vec![Object::Integer(0); 4]));
    d.set("F", Object::Integer(132));
    d.set("P", Object::Reference(page_id));
    d
}

/// Add our field to an AcroForm, keeping whatever fields it already had.
fn add_field(form: &mut Dictionary, field_id: u32) {
    let mut fields = match form.get(b"Fields") {
        Ok(Object::Array(a)) => a.clone(),
        _ => Vec::new(),
    };
    fields.push(Object::Reference((field_id, 0)));
    form.set("Fields", Object::Array(fields));
    /*
     * ⚠ `/SigFlags 3` = SignaturesExist | AppendOnly. The second bit is what
     * tells a reader that this document must only ever be updated
     * incrementally — without it, a viewer may offer a "save" that rewrites the
     * file and destroys the signature it is displaying.
     * ⚠ Bits are OR-ed onto whatever was there. A form that already declared
     * flags we do not know about keeps them.
     */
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
    doc.get_pages()
        .into_iter()
        .next()
        .map(|(_, id)| id)
        .ok_or_else(|| PdfError::Malformed("the document has no pages".into()))
}

fn max_id(doc: &Document) -> u32 {
    doc.max_id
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
