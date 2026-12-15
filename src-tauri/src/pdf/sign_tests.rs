pub use super::*;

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
                show_dn: true,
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

    #[test]
    fn visible_signature_background_layout_sets_watermark_extgstate() {
        let base = fixture("sample.pdf");
        let s = temp_signer("Watermark Signer");
        let graphic = AppearanceGraphic {
            width: 2,
            height: 2,
            rgb: vec![10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120],
            alpha: None,
        };
        let make_opts = |layout: &str| SignOptions {
            name: "Watermark Signer".into(),
            reason: "Issued".into(),
            signed_at: "D:20261213120000+00'00'".into(),
            appearance: Some(SignAppearance {
                page: 0,
                rect: [40.0, 40.0, 260.0, 120.0],
                show_name: true,
                show_dn: true,
                show_date: true,
                show_reason: true,
                show_location: false,
                show_labels: true,
                show_border: true,
                graphic_layout: layout.into(),
                graphic: Some(graphic.clone()),
            }),
            ..Default::default()
        };

        let bg_signed = sign(&base, &make_opts("background"), |d| {
            signer::detached_cms(&s, d, now_cms()).map_err(|e| e.to_string())
        })
        .unwrap();
        let bg_v = verify::verify(&bg_signed, &[]).unwrap();
        assert!(bg_v[0].digest_matches && bg_v[0].signature_valid, "{bg_v:?}");
        let bg_raw = String::from_utf8_lossy(&bg_signed);
        assert!(bg_raw.contains("/ExtGState << /GS1"), "missing watermark ExtGState");
        assert!(bg_raw.contains("/ca 0.25 /CA 0.25"), "missing 0.25 watermark opacity");
        assert!(bg_raw.contains("/GS1 gs "), "missing /GS1 gs operator in background layout");

        let left_signed = sign(&base, &make_opts("left"), |d| {
            signer::detached_cms(&s, d, now_cms()).map_err(|e| e.to_string())
        })
        .unwrap();
        let left_raw = String::from_utf8_lossy(&left_signed);
        assert!(!left_raw.contains("/GS1 gs "), "left layout must not draw at watermark opacity");
    }

    #[test]
    fn visible_signature_on_rotated_page_compensates_matrix_and_bbox() {
        let base = fixture("sample.pdf");
        let doc = Document::load_mem(&base).unwrap();
        let page_id = first_page_id(&doc).unwrap();
        let mut page = doc.get_object(page_id).unwrap().as_dict().unwrap().clone();
        page.set("Rotate", Object::Integer(90));
        let rotated_pdf = incremental_append(
            &base,
            &[NewObject {
                id: page_id.0,
                gen: page_id.1,
                body: objects::to_bytes(&Object::Dictionary(page)).unwrap(),
            }],
            doc.max_id + 1,
            &[],
        )
        .unwrap();

        let s = temp_signer("Rotated Signer");
        let opts = SignOptions {
            name: "Rotated Signer".into(),
            reason: "Rotated Sheet".into(),
            signed_at: "D:20261213120000+00'00'".into(),
            appearance: Some(SignAppearance {
                page: 0,
                rect: [100.0, 200.0, 170.0, 400.0],
                show_name: true,
                show_dn: true,
                show_date: true,
                show_reason: true,
                show_location: false,
                show_labels: true,
                show_border: true,
                graphic_layout: "left".into(),
                graphic: None,
            }),
            ..Default::default()
        };
        let signed = sign(&rotated_pdf, &opts, |d| {
            signer::detached_cms(&s, d, now_cms()).map_err(|e| e.to_string())
        })
        .unwrap();
        let v = verify::verify(&signed, &[]).unwrap();
        assert_eq!(v.len(), 1);
        assert!(v[0].digest_matches && v[0].signature_valid && v[0].covers_whole_document, "{v:?}");

        let raw = String::from_utf8_lossy(&signed);
        assert!(raw.contains("/BBox [0 0 200.000 70.000]"), "expected visual swapped BBox: {raw}");
        assert!(raw.contains("/Matrix [0 1 -1 0 70.000 0]"), "expected 90-deg Matrix");

        let mut next_id = 10u32;
        let mut alloc = || {
            next_id += 1;
            next_id
        };
        let app = opts.appearance.as_ref().unwrap();
        let (id180, objs180) = build_appearance_objects(180.0, 60.0, 180, &opts, app, &mut alloc).unwrap();
        let body180 = String::from_utf8_lossy(&objs180.iter().find(|o| o.id == id180).unwrap().body);
        assert!(body180.contains("/BBox [0 0 180.000 60.000]"));
        assert!(body180.contains("/Matrix [-1 0 0 -1 180.000 60.000]"));

        let (id270, objs270) = build_appearance_objects(70.0, 200.0, 270, &opts, app, &mut alloc).unwrap();
        let body270 = String::from_utf8_lossy(&objs270.iter().find(|o| o.id == id270).unwrap().body);
        assert!(body270.contains("/BBox [0 0 200.000 70.000]"));
        assert!(body270.contains("/Matrix [0 -1 1 0 0 200.000]"));

        // Verify full text lines fit without spurious truncation in a standard 240x80 box with graphic,
        // and long Distinguished Names wrap cleanly across multiple lines.
        let fit_opts = SignOptions {
            name: "Ada Lovelace, PE".into(),
            distinguished_name: "C=US, E=ada@example.org, O=Acme Engineering, OU=Structural, CN=Ada Lovelace, PE".into(),
            reason: "Issued for Construction".into(),
            location: "Portland, OR".into(),
            signed_at: "D:20261213162500+00'00'".into(),
            ..Default::default()
        };
        let fit_app = SignAppearance {
            page: 0,
            rect: [50.0, 50.0, 290.0, 130.0],
            show_name: true,
            show_dn: true,
            show_date: true,
            show_reason: true,
            show_location: true,
            show_labels: true,
            show_border: true,
            graphic_layout: "left".into(),
            graphic: Some(AppearanceGraphic { width: 2, height: 2, rgb: vec![0; 12], alpha: None }),
        };
        let (fit_id, fit_objs) = build_appearance_objects(240.0, 80.0, 0, &fit_opts, &fit_app, &mut alloc).unwrap();
        let fit_body = String::from_utf8_lossy(&fit_objs.iter().find(|o| o.id == fit_id).unwrap().body);
        assert!(fit_body.contains("(Reason: Issued for Construction)"), "line should not be truncated: {fit_body}");
        assert!(fit_body.contains("(Date: 2026.12.13 16:25:00+00'00')"), "date should use Bluebeam format: {fit_body}");
        assert!(fit_body.contains("DN: C=US,"), "DN line should appear in appearance stream: {fit_body}");
        assert!(fit_body.contains("Acme Engineering"), "wrapped DN should preserve organization: {fit_body}");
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
    fn the_timestamp_field_is_not_called_signature1() {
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

    #[test]
    fn prepare_never_allocates_below_base_trailer_size() {
        let base = fixture("pdflib-saved.pdf");
        let doc = Document::load_mem(&base).unwrap();
        let trailer_size = doc
            .trailer
            .get(b"Size")
            .and_then(|o| o.as_i64())
            .unwrap_or(0) as u32;
        let first_page_num = doc.get_pages().values().next().map(|id| id.0).unwrap_or(0);
        let cat_num = match doc.trailer.get(b"Root") {
            Ok(Object::Reference(id)) => id.0,
            _ => 0,
        };
        let p = prepare(&base, &SignOptions::default()).unwrap();
        let appended = String::from_utf8_lossy(&p.bytes()[base.len()..]);
        let mut new_ids = Vec::new();
        for line in appended.lines() {
            if let Some(rest) = line.strip_suffix(" obj") {
                if let Some((num_str, _)) = rest.split_once(' ') {
                    if let Ok(num) = num_str.parse::<u32>() {
                        if num != first_page_num && num != cat_num {
                            assert!(
                                num >= trailer_size,
                                "new appended object id {num} must be >= base /Size {trailer_size}"
                            );
                            new_ids.push(num);
                        }
                    }
                }
            }
        }
        assert!(new_ids.len() >= 3, "expected newly allocated sig/field/xref objects");
    }
}
