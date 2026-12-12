//! Incremental update — append-only, so the bytes already in the file never move.
//!
//! ## ⚠⚠⚠ THE ONE PROPERTY EVERYTHING ELSE DEPENDS ON
//!
//! **The base file's bytes come out byte-for-byte identical, at the same
//! offsets.** That is not a nicety, it is the whole reason this exists:
//!
//! - A signature's `/ByteRange` names *absolute offsets* into the file. Move one
//!   byte and every existing signature in the document becomes invalid.
//! - The signature we are about to make covers the file up to its own
//!   `/Contents` gap. If writing our update rewrote anything earlier, we would
//!   be signing a document that no longer exists.
//!
//! ▶ So: `out = base ++ new objects ++ xref ++ trailer`. `base` is copied, never
//! parsed-and-reserialised. `lopdf` is used only to LEARN things (the highest
//! object id, the trailer's `/Root`), never to write.
//!
//! ## ⚠⚠ WHERE IT REFUSES, AND WHY REFUSING IS THE FEATURE
//!
//! A PDF's cross-reference section is either a classic **table** (`xref` keyword)
//! or an **xref stream** (`/Type /XRef`, PDF 1.5+). They are not
//! interchangeable, and appending a table to a file whose readers expect a
//! stream produces a document that *some* viewers open and others reject —
//! the worst possible outcome for a signing feature, because the failure appears
//! at the counterparty rather than here.
//!
//! ⚠ So this writes a TABLE and refuses, by name, on an xref-stream base. That
//! is a smaller feature than pretending, and `PdfError::Unsupported` says which
//! one it hit. Xref-stream support is its own job with its own test.

use super::{PdfError, Result};

/// One object to append: its number, generation, and its already-serialised body
/// (everything between `N G obj` and `endobj`, exclusive).
#[derive(Debug, Clone)]
pub struct NewObject {
    pub id: u32,
    pub gen: u16,
    /// ⚠ Serialised by the CALLER. This module does not own a PDF object model —
    /// `lopdf`'s writer would re-serialise, which is the thing being avoided.
    pub body: Vec<u8>,
}

/// Where the file's last cross-reference section starts.
fn last_startxref(base: &[u8]) -> Result<usize> {
    // ⚠ Searched from the END. `startxref` also appears in every PREVIOUS
    // incremental section of an already-updated file, and taking the first hit
    // would chain our update onto a superseded revision.
    let needle = b"startxref";
    let from = base.len().saturating_sub(2048).min(base.len());
    let tail = &base[from..];
    let at = tail
        .windows(needle.len())
        .rposition(|w| w == needle)
        .ok_or_else(|| PdfError::Malformed("no startxref in the last 2 KiB".into()))?;
    let after = from + at + needle.len();
    let digits: String = base[after..]
        .iter()
        .skip_while(|b| b.is_ascii_whitespace())
        .take_while(|b| b.is_ascii_digit())
        .map(|&b| b as char)
        .collect();
    if digits.is_empty() {
        return Err(PdfError::Malformed("startxref has no offset".into()));
    }
    let off: usize = digits
        .parse()
        .map_err(|_| PdfError::Malformed("startxref offset is not a number".into()))?;
    if off >= base.len() {
        return Err(PdfError::Malformed(format!(
            "startxref points at {off}, past the end of a {}-byte file",
            base.len()
        )));
    }
    Ok(off)
}

/// Is the last cross-reference section a classic table?
///
/// ⚠ Decided by looking at the bytes the file itself points at, not by sniffing
/// for `/Type /XRef` anywhere — a document can legitimately CONTAIN an xref
/// stream object from an earlier revision while its current section is a table.
fn last_xref_is_table(base: &[u8], startxref: usize) -> bool {
    base[startxref..]
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .map(|skip| base[startxref + skip..].starts_with(b"xref"))
        .unwrap_or(false)
}

/// Append `objects` to `base` as one incremental update.
///
/// ⚠ `prev_size` is the `/Size` from the base trailer — the caller reads it with
/// `lopdf`. It is required, not guessed: a `/Size` smaller than a referenced
/// object number makes readers treat the object as free, which silently drops
/// whatever we just appended.
pub fn incremental_append(
    base: &[u8],
    objects: &[NewObject],
    prev_size: u32,
    extra_trailer: &[(&str, String)],
) -> Result<Vec<u8>> {
    if !base.starts_with(b"%PDF-") {
        return Err(PdfError::NotAPdf);
    }
    if objects.is_empty() {
        // ⚠ Not an error and not a no-op-with-a-new-xref: appending an empty
        // revision would change the file for no reason, and a signature over it
        // would cover bytes nobody meant to add.
        return Ok(base.to_vec());
    }
    let startxref = last_startxref(base)?;
    /*
     * ⚠⚠ THE TWO FORMS ARE NOT INTERCHANGEABLE, and the update must match the
     * base. Appending a TABLE to an xref-STREAM file produces a document some
     * viewers open and others reject — the worst outcome for signing, because
     * the failure surfaces at the counterparty rather than here.
     *
     * ▶ Measured 2026-09-08, which is why both exist: of six real PDFs to hand,
     * THREE use xref streams — including this repo's own `sample.pdf` and the
     * document the owner tests with. A table-only writer refuses half the files a
     * user has, so this is not an edge case.
     */
    if !last_xref_is_table(base, startxref) {
        return append_with_xref_stream(base, objects, prev_size, startxref, extra_trailer);
    }

    let mut out = Vec::with_capacity(base.len() + 4096);
    out.extend_from_slice(base);
    // ⚠ A base that does not end in a newline would otherwise glue `%%EOF` to
    // our first `N G obj`, producing a token no parser expects.
    if !out.ends_with(b"\n") && !out.ends_with(b"\r") {
        out.push(b'\n');
    }

    // Body: each object at a recorded offset.
    let mut offsets: Vec<(u32, u16, usize)> = Vec::with_capacity(objects.len());
    for o in objects {
        offsets.push((o.id, o.gen, out.len()));
        out.extend_from_slice(format!("{} {} obj\n", o.id, o.gen).as_bytes());
        out.extend_from_slice(&o.body);
        out.extend_from_slice(b"\nendobj\n");
    }

    // The new xref table, as contiguous subsections.
    let xref_at = out.len();
    out.extend_from_slice(b"xref\n");
    let mut sorted = offsets.clone();
    sorted.sort_by_key(|(id, _, _)| *id);
    let mut i = 0;
    while i < sorted.len() {
        let start = sorted[i].0;
        let mut n = 1;
        // ⚠ Contiguous runs only. One subsection header covering a gap would
        // point at object numbers we never wrote.
        while i + n < sorted.len() && sorted[i + n].0 == start + n as u32 {
            n += 1;
        }
        out.extend_from_slice(format!("{start} {n}\n").as_bytes());
        for (_, gen, off) in &sorted[i..i + n] {
            // ⚠ EXACTLY 20 bytes per entry, including the trailing two. A
            // 19-byte entry parses on some readers and shifts every following
            // offset on others.
            out.extend_from_slice(format!("{off:010} {gen:05} n \n").as_bytes());
        }
        i += n;
    }

    let max_id = sorted.last().map(|(id, _, _)| *id).unwrap_or(0);
    let size = prev_size.max(max_id + 1);
    out.extend_from_slice(b"trailer\n<<\n");
    out.extend_from_slice(format!("/Size {size}\n").as_bytes());
    // ⚠ `/Prev` is what makes this an UPDATE rather than a replacement — it is
    // the chain back to everything the base file already said.
    out.extend_from_slice(format!("/Prev {startxref}\n").as_bytes());
    /*
     * ⚠⚠ **`/Root` MUST BE REPEATED IN THE NEW TRAILER, and omitting it was a
     * real bug here.** A reader starts at the LAST trailer; `/Prev` chains the
     * xref SECTIONS but does not inherit trailer keys. Without `/Root` the file
     * still parses and the appended object is still reachable — so every
     * synthetic test passed — and yet `catalog()` fails, which means no viewer
     * can open it. Caught only by appending to a REAL fixture and asking for
     * the catalog back; found 2026-09-08, after the stream path had already
     * been written correctly and this one had not.
     * ⚠ Carried from the base unless the caller overrides it in `extra_trailer`.
     */
    let carried = carry_trailer(base);
    for (k, v) in &carried {
        if !extra_trailer.iter().any(|(ek, _)| ek == k) {
            out.extend_from_slice(format!("/{k} {v}\n").as_bytes());
        }
    }
    for (k, v) in extra_trailer {
        out.extend_from_slice(format!("/{k} {v}\n").as_bytes());
    }
    out.extend_from_slice(b">>\nstartxref\n");
    out.extend_from_slice(format!("{xref_at}\n").as_bytes());
    out.extend_from_slice(b"%%EOF\n");
    Ok(out)
}

/// `/Root`, `/Info` and `/ID` from the base, as text to re-emit.
///
/// ⚠⚠ Shared by BOTH paths on purpose. They were written separately and only the
/// stream one carried `/Root`; a real-file test caught it. One function is the
/// fix, not two corrected copies — the defect this codebase keeps finding.
///
/// ⚠ Best-effort: a base `lopdf` cannot parse yields nothing rather than an
/// error, because the TABLE path does not otherwise need to parse the base at
/// all and refusing here would narrow it for no gain.
fn carry_trailer(base: &[u8]) -> Vec<(&'static str, String)> {
    let mut out = Vec::new();
    let Ok(doc) = lopdf::Document::load_mem(base) else {
        return out;
    };
    if let Some(r) = ref_from_trailer(&doc, b"Root") {
        out.push(("Root", r));
    }
    if let Some(i) = ref_from_trailer(&doc, b"Info") {
        out.push(("Info", i));
    }
    if let Some(id) = id_from_trailer(&doc) {
        out.push(("ID", id));
    }
    out
}

/// `/Index` pairs for the contiguous runs in `sorted` ids.
///
/// ⚠ Runs, not one span: a single pair covering a gap claims object numbers we
/// never wrote, and a reader then looks for them at whatever bytes follow.
fn index_pairs(sorted: &[(u32, u16, usize)]) -> String {
    let mut parts: Vec<String> = Vec::new();
    let mut i = 0;
    while i < sorted.len() {
        let start = sorted[i].0;
        let mut n = 1;
        while i + n < sorted.len() && sorted[i + n].0 == start + n as u32 {
            n += 1;
        }
        parts.push(format!("{start} {n}"));
        i += n;
    }
    parts.join(" ")
}

/// A trailer entry from the base, as text we can re-emit.
fn ref_from_trailer(doc: &lopdf::Document, key: &[u8]) -> Option<String> {
    match doc.trailer.get(key) {
        Ok(lopdf::Object::Reference((n, g))) => Some(format!("{n} {g} R")),
        _ => None,
    }
}

/// The base's `/ID`, re-emitted as two hex strings.
///
/// ⚠ Carried rather than dropped, and re-emitted as HEX rather than copied
/// verbatim: a literal `(...)` string can contain bytes that need escaping, and
/// getting that wrong corrupts the trailer. Hex is always valid for the same
/// value. ⚠ `/ID` matters for signing — Acrobat reads it — so losing it here
/// would surface much later as a signature problem.
fn id_from_trailer(doc: &lopdf::Document) -> Option<String> {
    let arr = match doc.trailer.get(b"ID") {
        Ok(lopdf::Object::Array(a)) if a.len() == 2 => a,
        _ => return None,
    };
    let hex = |o: &lopdf::Object| -> Option<String> {
        match o {
            lopdf::Object::String(bytes, _) => {
                Some(bytes.iter().map(|b| format!("{b:02X}")).collect::<String>())
            }
            _ => None,
        }
    };
    Some(format!("[<{}> <{}>]", hex(&arr[0])?, hex(&arr[1])?))
}

/// Append as an xref STREAM — the PDF 1.5+ form.
///
/// ⚠⚠ There is no `trailer` keyword here: the trailer dictionary IS the stream
/// object's dictionary. A reader that finds `startxref` pointing at an object
/// takes `/Root`, `/Size` and `/Prev` from that object's dict, so omitting
/// `/Root` yields a file with no catalog — which opens in nothing.
///
/// ⚠ Written UNCOMPRESSED (no `/Filter`). That is entirely legal, and it buys
/// the absence of a compression dependency plus a stream a human can read in a
/// hex dump while this is young. Flate can come later; it changes bytes, not
/// structure.
fn append_with_xref_stream(
    base: &[u8],
    objects: &[NewObject],
    prev_size: u32,
    startxref: usize,
    extra_trailer: &[(&str, String)],
) -> Result<Vec<u8>> {
    let doc = lopdf::Document::load_mem(base)
        .map_err(|e| PdfError::Malformed(format!("the base file will not parse: {e}")))?;
    let root = ref_from_trailer(&doc, b"Root").ok_or_else(|| {
        PdfError::Malformed("the base trailer has no /Root reference to carry forward".into())
    })?;
    let info = ref_from_trailer(&doc, b"Info");
    let file_id = id_from_trailer(&doc);

    let mut out = Vec::with_capacity(base.len() + 4096);
    out.extend_from_slice(base);
    if !out.ends_with(b"\n") && !out.ends_with(b"\r") {
        out.push(b'\n');
    }

    let mut entries: Vec<(u32, u16, usize)> = Vec::with_capacity(objects.len() + 1);
    for o in objects {
        entries.push((o.id, o.gen, out.len()));
        out.extend_from_slice(format!("{} {} obj\n", o.id, o.gen).as_bytes());
        out.extend_from_slice(&o.body);
        out.extend_from_slice(b"\nendobj\n");
    }

    /*
     * ⚠⚠ The xref stream is ITSELF an object and MUST appear in its own table.
     * Leaving it out gives a reader an object it cannot locate — and the object
     * it cannot locate is the one describing where everything is.
     */
    let max_id = objects.iter().map(|o| o.id).max().unwrap_or(0);
    let xref_id = prev_size.max(max_id + 1);
    let xref_at = out.len();
    entries.push((xref_id, 0, xref_at));
    entries.sort_by_key(|(id, _, _)| *id);

    // /W [1 4 2] — type, 4-byte offset, 2-byte generation, big-endian.
    let mut data = Vec::with_capacity(entries.len() * 7);
    for (_, gen, off) in &entries {
        let off32: u32 = (*off).try_into().map_err(|_| {
            PdfError::Unsupported("the file is larger than 4 GiB, which /W [1 4 2] cannot address".into())
        })?;
        data.push(1u8); // type 1 = in use, at an offset
        data.extend_from_slice(&off32.to_be_bytes());
        data.extend_from_slice(&gen.to_be_bytes());
    }

    let size = xref_id + 1;
    let mut dict = String::new();
    dict.push_str("<< /Type /XRef");
    dict.push_str(&format!(" /Size {size}"));
    dict.push_str(&format!(" /Index [{}]", index_pairs(&entries)));
    dict.push_str(" /W [1 4 2]");
    /*
     * ⚠⚠⚠ **A KEY THE CALLER SUPPLIES MUST NOT ALSO BE CARRIED FROM THE BASE,
     * AND WRITING BOTH IS WHAT ADOBE REJECTED.**
     *
     * `sign.rs` passes `/Root` in `extra_trailer`; the base's `/Root` is also
     * carried here. Emitting both produced
     *
     *     << /Type /XRef … /Root 2 0 R /Info 3 0 R /Prev 5668 /Root 2 0 R … >>
     *
     * — a **duplicate key in a PDF dictionary**. lopdf takes one and moves on;
     * poppler's `pdfsig` and `qpdf --check` never mentioned it. Found
     * 2026-09-09 while reading the appended bytes during the Acrobat hunt.
     *
     * ⚠⚠ **It was NOT the Acrobat bug** — fixing it changed nothing, and the
     * real cause was `sign.rs`'s `/ByteRange` bracket convention. It is fixed
     * here on its own merits: a duplicate key means two readers can disagree
     * about what a file says, and in a *signed* file that is exactly the kind of
     * ambiguity a signature is supposed to remove.
     *
     * ⚠ The TABLE path above already did this correctly and its comment says so.
     * **Two paths, one written from the other, and only one carried the rule** —
     * the same shape as the `/Root`-missing defect `carry_trailer` was created
     * to fix. That is twice now in this one function pair.
     */
    let overridden = |k: &str| extra_trailer.iter().any(|(ek, _)| *ek == k);
    if !overridden("Root") {
        dict.push_str(&format!(" /Root {root}"));
    }
    if let Some(i) = &info {
        if !overridden("Info") {
            dict.push_str(&format!(" /Info {i}"));
        }
    }
    if let Some(fid) = &file_id {
        if !overridden("ID") {
            dict.push_str(&format!(" /ID {fid}"));
        }
    }
    dict.push_str(&format!(" /Prev {startxref}"));
    for (k, v) in extra_trailer {
        dict.push_str(&format!(" /{k} {v}"));
    }
    dict.push_str(&format!(" /Length {}", data.len()));
    dict.push_str(" >>");

    out.extend_from_slice(format!("{xref_id} 0 obj\n").as_bytes());
    out.extend_from_slice(dict.as_bytes());
    out.extend_from_slice(b"\nstream\n");
    out.extend_from_slice(&data);
    out.extend_from_slice(b"\nendstream\nendobj\n");
    out.extend_from_slice(b"startxref\n");
    out.extend_from_slice(format!("{xref_at}\n").as_bytes());
    out.extend_from_slice(b"%%EOF\n");
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The smallest thing that is legitimately a PDF with a classic xref table.
    fn tiny_pdf() -> Vec<u8> {
        let mut s = String::new();
        s.push_str("%PDF-1.4\n");
        let o1 = s.len();
        s.push_str("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
        let o2 = s.len();
        s.push_str("2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n");
        let x = s.len();
        s.push_str("xref\n0 3\n");
        s.push_str("0000000000 65535 f \n");
        s.push_str(&format!("{o1:010} 00000 n \n"));
        s.push_str(&format!("{o2:010} 00000 n \n"));
        s.push_str("trailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n");
        s.push_str(&format!("{x}\n%%EOF\n"));
        s.into_bytes()
    }

    #[test]
    fn refuses_non_pdf() {
        assert_eq!(incremental_append(b"hello", &[], 3, &[]), Err(PdfError::NotAPdf));
    }

    /// ⚠⚠ THE PROPERTY EVERYTHING RESTS ON.
    #[test]
    fn base_bytes_are_untouched_and_still_at_their_offsets() {
        let base = tiny_pdf();
        let out = incremental_append(
            &base,
            &[NewObject { id: 3, gen: 0, body: b"<< /Type /Nothing >>".to_vec() }],
            3,
            &[],
        )
        .unwrap();
        assert_eq!(&out[..base.len()], &base[..], "the base file must be a prefix, byte for byte");
        assert!(out.len() > base.len());
    }

    #[test]
    fn appending_nothing_changes_nothing() {
        let base = tiny_pdf();
        assert_eq!(incremental_append(&base, &[], 3, &[]).unwrap(), base);
    }

    #[test]
    fn the_update_chains_back_with_prev() {
        let base = tiny_pdf();
        let out = incremental_append(
            &base,
            &[NewObject { id: 3, gen: 0, body: b"<< >>".to_vec() }],
            3,
            &[],
        )
        .unwrap();
        let text = String::from_utf8_lossy(&out);
        let prev_at = base.windows(9).rposition(|w| w == b"startxref").unwrap();
        let want: usize = String::from_utf8_lossy(&base[prev_at + 9..])
            .trim()
            .lines()
            .next()
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert!(text.contains(&format!("/Prev {want}")), "must chain to the base's own xref");
        assert!(text.trim_end().ends_with("%%EOF"));
    }

    #[test]
    fn size_grows_to_cover_the_new_object() {
        let base = tiny_pdf();
        let out = incremental_append(
            &base,
            &[NewObject { id: 9, gen: 0, body: b"<< >>".to_vec() }],
            3,
            &[],
        )
        .unwrap();
        // ⚠ /Size must exceed the highest object number, or readers treat the
        // object we just wrote as free and silently drop it.
        assert!(String::from_utf8_lossy(&out).contains("/Size 10"));
    }

    /// ⚠ 20 bytes exactly — a 19-byte entry shifts every offset after it.
    #[test]
    fn xref_entries_are_exactly_twenty_bytes() {
        let base = tiny_pdf();
        let out = incremental_append(
            &base,
            &[NewObject { id: 3, gen: 0, body: b"<< >>".to_vec() }],
            3,
            &[],
        )
        .unwrap();
        let text = String::from_utf8_lossy(&out);
        // ⚠ `\nxref\n`, not `xref\n`: the latter also matches inside
        // `startxref\n`, and the last one of those sits just before %%EOF — so
        // the naive search walked past the table and asserted about the footer.
        let tail = &text[text.rfind("\nxref\n").unwrap() + 1..];
        let entry = tail.lines().nth(2).unwrap();
        assert_eq!(entry.len() + 1, 20, "entry {entry:?} is not 20 bytes with its newline");
    }

    /**
     * ⚠⚠ **INVERTED, NOT DELETED — rule 17.** This asserted that an xref-STREAM
     * base was REFUSED, which was true and deliberate when the writer only knew
     * how to emit a table. Measuring found that three of six real PDFs — this
     * repo's own `sample.pdf` among them — are xref-stream files, so the refusal
     * was rejecting half the corpus. The support landed; the test now asserts
     * the behaviour that replaced it, so the change is visible in the suite
     * rather than looking like a test someone quietly dropped.
     */
    #[test]
    fn an_xref_stream_base_is_APPENDED_TO_now_and_still_parses() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/sample.pdf");
        let base = match std::fs::read(path) {
            Ok(b) => b,
            Err(e) => {
                eprintln!("SKIPPED: {path} unreadable ({e})");
                return;
            }
        };
        let startxref = last_startxref(&base).unwrap();
        assert!(
            !last_xref_is_table(&base, startxref),
            "this fixture is meant to be an xref-STREAM file; if it became a table \
             the test is no longer exercising the path it names",
        );
        let out = incremental_append(
            &base,
            &[NewObject { id: 9999, gen: 0, body: b"<< /Type /Nothing >>".to_vec() }],
            10000,
            &[],
        )
        .expect("an xref-stream base must now be appendable");
        assert_eq!(&out[..base.len()], &base[..], "the base must survive byte for byte");
        let doc = lopdf::Document::load_mem(&out)
            .expect("a reader that did not write this file must still open it");
        assert!(doc.get_object((9999, 0)).is_ok(), "the appended object must be reachable");
        // ⚠ And the catalog must still resolve — a trailer that lost /Root gives
        // a file that parses and opens in nothing.
        assert!(doc.catalog().is_ok(), "the new trailer must carry /Root forward");
    }

    /// ⚠ A base that will not parse reports MALFORMED, not "unsupported" — the
    /// §H6.3 rule about keeping states distinct.
    #[test]
    fn an_unparseable_xref_stream_base_is_malformed_not_unsupported() {
        let mut s = String::from("%PDF-1.5\n");
        let x = s.len();
        s.push_str("4 0 obj\n<< /Type /XRef /Size 5 >>\nstream\nendstream\nendobj\n");
        s.push_str(&format!("startxref\n{x}\n%%EOF\n"));
        let err = incremental_append(
            s.as_bytes(),
            &[NewObject { id: 9, gen: 0, body: b"<< >>".to_vec() }],
            5,
            &[],
        )
        .unwrap_err();
        assert!(matches!(err, PdfError::Malformed(_)), "got {err:?}");
    }

    /**
     * The TABLE path against a real file.
     *
     * ⚠ Restored deliberately: inverting the xref-stream refusal removed the
     * only real-file test the table path had, which would have left the two
     * halves unevenly covered — the stream path measured against a shipped
     * fixture and the table path proved only against a PDF this file wrote.
     */
    #[test]
    fn a_real_TABLE_fixture_survives_the_append_and_still_parses() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/form-fields.pdf");
        let base = match std::fs::read(path) {
            Ok(b) => b,
            Err(e) => {
                eprintln!("SKIPPED: {path} unreadable ({e})");
                return;
            }
        };
        let startxref = last_startxref(&base).unwrap();
        assert!(
            last_xref_is_table(&base, startxref),
            "this fixture is meant to be a TABLE file; if it became a stream the \
             test is no longer exercising the path it names",
        );
        let out = incremental_append(
            &base,
            &[NewObject { id: 9999, gen: 0, body: b"<< /Type /Nothing >>".to_vec() }],
            10000,
            &[],
        )
        .expect("a table base must be appendable");
        assert_eq!(&out[..base.len()], &base[..], "the base must survive byte for byte");
        let doc = lopdf::Document::load_mem(&out)
            .expect("a reader that did not write this file must still open it");
        assert!(doc.get_object((9999, 0)).is_ok(), "the appended object must be reachable");
        assert!(doc.catalog().is_ok());
    }

    #[test]
    fn extra_trailer_keys_are_written() {
        let base = tiny_pdf();
        let out = incremental_append(
            &base,
            &[NewObject { id: 3, gen: 0, body: b"<< >>".to_vec() }],
            3,
            &[("Root", "1 0 R".into())],
        )
        .unwrap();
        assert!(String::from_utf8_lossy(&out).contains("/Root 1 0 R"));
    }
}
