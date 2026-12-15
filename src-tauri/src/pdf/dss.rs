//! The Document Security Store — LTV, `spec_hard.md` §H6.3 Phase 4.
//!
//! ## ⚠⚠⚠ WHAT IT IS FOR: A SIGNATURE THAT STILL CHECKS OUT IN TWENTY YEARS
//!
//! Verifying a signature normally means going and asking: fetching the issuer's
//! certificate, asking a responder whether it was revoked. **In twenty years the
//! responder will not answer and the CA may not exist.** A `/DSS` carries those
//! answers INSIDE the document, so a reader can check the signature against
//! material that was gathered while everyone was still around.
//!
//! ```text
//! /DSS << /Certs [ n 0 R … ]     each a stream holding one DER certificate
//!         /OCSPs [ n 0 R … ]     each a stream holding one DER OCSPResponse
//!         /CRLs  [ n 0 R … ]     each a stream holding one DER CertificateList
//!         /VRI   << /<SHA-1 hex> << /Cert [ … ] /OCSP [ … ] /CRL [ … ] >> >>
//!      >>
//! ```
//!
//! ⚠⚠ **`/DSS` WITHOUT REVOCATION IS NOT LTV, AND ACROBAT SAYS SO IN WORDS.**
//! Measured 2026-09-09 before this module existed: a signed, document-timestamped
//! file reported *"Signature is not LTV enabled and will expire after
//! 2037/11/04"*. The certificates alone do not do it — the OCSP responses are
//! the point.
//!
//! ## ⚠⚠⚠ ONE OCSP RESPONSE PER **PATH**, NOT PER SIGNATURE
//!
//! And that is the thing that finally made Acrobat say *"Signature is LTV
//! enabled"*. A `/DSS` carrying the whole chain and **one** response — for the
//! leaf — was still not LTV. PAdES wants revocation for **every certificate up
//! to but not including the trust anchor**, so the intermediate needs its own
//! response too. Adding the second one flipped it.
//!
//! ▶ `LTVStatus` went **2 → 1**, and ⚠⚠ **the numbers are not ordinal**: `2`
//! means NOT enabled and `1` means enabled. Read `LTVStatusText`. Reading the
//! code would have put a ✅ in the docs twice over, in both directions.
//!
//! ⚠ The self-signed root is skipped: it issues itself, so there is nobody to
//! ask, and no validator expects one.
//!
//! ## ⚠⚠ THE `/VRI` KEY IS THE SHA-1 OF THE SIGNATURE'S `/Contents`
//!
//! Uppercase hex, of the raw signature bytes as they sit in the file — not of
//! the document, not of the certificate. It is how a reader finds the material
//! belonging to ONE signature in a file that may carry several, and getting it
//! wrong produces a `/DSS` a validator silently ignores.

use lopdf::{Dictionary, Document, Object};

use super::incremental::{incremental_append, NewObject};
use super::{objects, PdfError, Result};

/// Validation material for one signature.
pub struct Material {
    /// DER certificates — the signer's chain, and any responder certificates.
    pub certs: Vec<Vec<u8>>,
    /// DER `OCSPResponse` blobs, exactly as the responders returned them.
    ///
    /// ⚠⚠ **ONE PER CERTIFICATE IN THE PATH**, not one per signature. A `/DSS`
    /// with the leaf's response and nothing for the intermediate is not LTV —
    /// measured against Acrobat, which said so and then changed its mind when
    /// the second was added.
    pub ocsps: Vec<Vec<u8>>,
    /// DER `CertificateList` blobs, for path certificates answered by a CRL
    /// rather than by a responder.
    ///
    /// ⚠⚠ **`/CRLs`, NOT `/OCSPs`.** The two arrays are not interchangeable and
    /// mixing them does not degrade gracefully: a validator parsing a
    /// `CertificateList` as an `OCSPResponse` gets nothing usable and reports
    /// the signature as not LTV-enabled, saying nothing about why.
    pub crls: Vec<Vec<u8>>,
    /// The raw bytes of that signature's `/Contents`, which key its `/VRI`.
    pub signature_contents: Vec<u8>,
}

/// Append a `/DSS` carrying `material` for each signature named.
///
/// ⚠ An incremental update like every other write here: the signatures already
/// in the file keep their byte ranges and stay valid.
pub fn add_dss(base: &[u8], material: &[Material]) -> Result<Vec<u8>> {
    if !base.starts_with(b"%PDF-") {
        return Err(PdfError::NotAPdf);
    }
    if material.is_empty() {
        // ⚠ Not an empty /DSS: a document security store with nothing in it is
        // a claim to carry validation material that carries none.
        return Ok(base.to_vec());
    }
    let doc = Document::load_mem(base)
        .map_err(|e| PdfError::Malformed(format!("the document could not be read: {e}")))?;
    let catalog_id = match doc.trailer.get(b"Root") {
        Ok(Object::Reference(id)) => *id,
        _ => return Err(PdfError::Malformed("the trailer has no /Root reference".into())),
    };
    let mut catalog = doc
        .get_object(catalog_id)
        .and_then(|o| o.as_dict())
        .map_err(|e| PdfError::Malformed(format!("/Root is not a dictionary: {e}")))?
        .clone();

    let base_max = match doc.trailer.get(b"Size") {
        Ok(Object::Integer(n)) if *n > 0 => doc.max_id.max((*n as u32).saturating_sub(1)),
        _ => doc.max_id,
    };
    let mut next = base_max + 1;
    let mut alloc = || {
        let id = next;
        next += 1;
        id
    };

    let mut new_objects: Vec<NewObject> = Vec::new();
    let mut all_certs: Vec<Object> = Vec::new();
    let mut all_ocsps: Vec<Object> = Vec::new();
    let mut all_crls: Vec<Object> = Vec::new();
    let mut vri = Dictionary::new();

    for m in material {
        let mut certs = Vec::new();
        for der in &m.certs {
            let id = alloc();
            new_objects.push(NewObject { id, gen: 0, body: stream_body(der) });
            certs.push(Object::Reference((id, 0)));
            all_certs.push(Object::Reference((id, 0)));
        }
        let mut ocsps = Vec::new();
        for der in &m.ocsps {
            let id = alloc();
            new_objects.push(NewObject { id, gen: 0, body: stream_body(der) });
            ocsps.push(Object::Reference((id, 0)));
            all_ocsps.push(Object::Reference((id, 0)));
        }
        let mut crls = Vec::new();
        for der in &m.crls {
            let id = alloc();
            new_objects.push(NewObject { id, gen: 0, body: stream_body(der) });
            crls.push(Object::Reference((id, 0)));
            all_crls.push(Object::Reference((id, 0)));
        }
        let mut entry = Dictionary::new();
        if !certs.is_empty() {
            entry.set("Cert", Object::Array(certs));
        }
        if !ocsps.is_empty() {
            entry.set("OCSP", Object::Array(ocsps));
        }
        if !crls.is_empty() {
            entry.set("CRL", Object::Array(crls));
        }
        vri.set(vri_key(&m.signature_contents), Object::Dictionary(entry));
    }

    let mut dss = Dictionary::new();
    if !all_certs.is_empty() {
        dss.set("Certs", Object::Array(all_certs));
    }
    if !all_ocsps.is_empty() {
        dss.set("OCSPs", Object::Array(all_ocsps));
    }
    // ⚠ Omitted when empty, like the other two: an empty `/CRLs` array is a
    // claim to carry lists that carries none.
    if !all_crls.is_empty() {
        dss.set("CRLs", Object::Array(all_crls));
    }
    dss.set("VRI", Object::Dictionary(vri));
    /*
     * ⚠ `/DSS` is written as its own object rather than inline in the catalog,
     * matching what `/AcroForm` does here and for the same reason: a later
     * update that adds more material rewrites the DSS, not the catalog.
     */
    let dss_id = alloc();
    new_objects.push(NewObject {
        id: dss_id,
        gen: 0,
        body: objects::to_bytes(&Object::Dictionary(dss))?,
    });
    catalog.set("DSS", Object::Reference((dss_id, 0)));
    new_objects.push(NewObject {
        id: catalog_id.0,
        gen: catalog_id.1,
        body: objects::to_bytes(&Object::Dictionary(catalog))?,
    });

    let root = format!("{} {} R", catalog_id.0, catalog_id.1);
    incremental_append(base, &new_objects, (base_max + 1).max(next), &[("Root", root)])
}

/// The body of a stream object holding `data` verbatim.
///
/// ⚠⚠ Written by hand rather than through `objects.rs`, which REFUSES streams
/// by name. That refusal is right for re-serialising an object read out of a
/// file — `/Length` must agree with bytes it did not produce. Here the bytes are
/// ours and the length is measured from them, which is a different situation
/// and the only one where writing a stream is safe.
fn stream_body(data: &[u8]) -> Vec<u8> {
    let mut b = Vec::with_capacity(data.len() + 64);
    b.extend_from_slice(format!("<< /Length {} >>\nstream\n", data.len()).as_bytes());
    b.extend_from_slice(data);
    b.extend_from_slice(b"\nendstream");
    b
}

/// `/VRI`'s key: uppercase hex of the SHA-1 of the signature's `/Contents`.
///
/// ⚠ SHA-1 is the format's choice, not a security decision — it is a lookup key
/// for finding one signature's material in a file that may hold several.
fn vri_key(contents: &[u8]) -> String {
    use sha1::{Digest, Sha1};
    Sha1::digest(contents).iter().map(|b| format!("{b:02X}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(format!("{}/../fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }

    fn material() -> Material {
        Material {
            certs: vec![
                crate::ids::pem_to_der(&String::from_utf8(fixture("ocsp-test-leaf.pem")).unwrap()).unwrap(),
                crate::ids::pem_to_der(&String::from_utf8(fixture("ocsp-test-ca.pem")).unwrap()).unwrap(),
            ],
            ocsps: vec![fixture("ocsp-good.der")],
            crls: vec![fixture("crl-good.der")],
            signature_contents: b"pretend signature bytes".to_vec(),
        }
    }

    #[test]
    fn the_dss_lands_in_the_catalog_and_the_file_still_parses() {
        let out = add_dss(&fixture("sample.pdf"), &[material()]).unwrap();
        let doc = Document::load_mem(&out).expect("a file with a /DSS must still parse");
        let root = match doc.trailer.get(b"Root") {
            Ok(Object::Reference(id)) => *id,
            _ => panic!("no /Root"),
        };
        let cat = doc.get_object(root).unwrap().as_dict().unwrap();
        let dss_ref = cat.get(b"DSS").expect("the catalog has no /DSS");
        let dss = doc.dereference(dss_ref).unwrap().1.as_dict().unwrap();
        assert!(dss.get(b"Certs").is_ok(), "no /Certs");
        assert!(dss.get(b"OCSPs").is_ok(), "no /OCSPs");
        assert!(dss.get(b"VRI").is_ok(), "no /VRI");
    }

    /// ⚠⚠ The streams must hold the DER **byte for byte**. A certificate that
    /// came back re-encoded would no longer match the one that signed anything.
    #[test]
    fn each_stream_holds_its_der_verbatim() {
        let m = material();
        let out = add_dss(&fixture("sample.pdf"), &[m]).unwrap();
        let doc = Document::load_mem(&out).unwrap();
        let root = match doc.trailer.get(b"Root") { Ok(Object::Reference(id)) => *id, _ => panic!() };
        let cat = doc.get_object(root).unwrap().as_dict().unwrap();
        let dss = doc.dereference(cat.get(b"DSS").unwrap()).unwrap().1.as_dict().unwrap().clone();
        let certs = dss.get(b"Certs").unwrap().as_array().unwrap();
        let first = doc.dereference(&certs[0]).unwrap().1.as_stream().unwrap().content.clone();
        let expected =
            crate::ids::pem_to_der(&String::from_utf8(fixture("ocsp-test-leaf.pem")).unwrap()).unwrap();
        assert_eq!(first, expected, "the certificate stream was not stored verbatim");
    }

    /// ⚠ The `/VRI` key is the SHA-1 of the signature's `/Contents`, uppercase.
    #[test]
    fn the_vri_key_is_the_sha1_of_the_signature_contents() {
        assert_eq!(vri_key(b"abc"), "A9993E364706816ABA3E25717850C26C9CD0D89D");
        assert_eq!(vri_key(b"abc").len(), 40);
        assert!(vri_key(b"abc").chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit()));
    }

    /**
     * ⚠⚠ An empty call writes NOTHING. A `/DSS` with no material is a claim to
     * carry validation data that carries none, and a reader would take the
     * claim at face value.
     */
    #[test]
    fn no_material_means_no_dss() {
        let base = fixture("sample.pdf");
        assert_eq!(add_dss(&base, &[]).unwrap(), base);
    }

    /**
     * ⚠⚠ Isolating a failure seen in the Acrobat gate: a file signed with a
     * CHAINED certificate and then given a `/DSS` was reported invalid by both
     * Acrobat and pdfsig. Two steps, so the test checks after each — a
     * regression that says "somewhere in here" is half a bug report.
     */
    #[test]
    fn signing_with_a_chained_certificate_then_adding_a_dss_keeps_it_valid() {
        use crate::ids::signer;
        use crate::pdf::{sign::{sign, SignOptions}, verify};
        let p12 = fixture("ocsp-test.p12");
        let s = signer::load(&p12, "ocsppw").unwrap();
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

        // STEP 1 — the signature alone.
        let v = verify::verify(&signed, &[]).unwrap();
        let sig = v.first().expect("no signature found");
        assert_eq!(sig.unsupported, None, "{sig:?}");
        assert!(sig.digest_matches, "the digest broke at SIGNING: {sig:?}");
        assert!(sig.signature_valid, "the signature broke at SIGNING: {sig:?}");

        // STEP 2 — after the /DSS append.
        let with_dss = add_dss(&signed, &[material()]).unwrap();
        let v = verify::verify(&with_dss, &[]).unwrap();
        let sig = v.iter().find(|x| x.field == "Signature1").expect("the signature vanished");
        assert!(sig.digest_matches, "the digest broke at the /DSS APPEND: {sig:?}");
        assert!(sig.signature_valid, "the signature broke at the /DSS APPEND: {sig:?}");

        /*
         * STEP 3 — after a document timestamp on top, which is the shape the
         * Acrobat gate builds. ⚠ This step was the one NOT covered when both
         * Acrobat and pdfsig called the result invalid, and the earlier
         * DocTimeStamp test used a file with no /DSS — so the combination was
         * untested by anything.
         */
        let dts = crate::pdf::sign::SignOptions {
            kind: crate::pdf::sign::SigKind::DocumentTimestamp,
            ..Default::default()
        };
        let prep = crate::pdf::sign::prepare(&with_dss, &dts).unwrap();
        let full = crate::pdf::sign::embed(&prep, &[0x30, 0x03, 0x02, 0x01, 0x00]).unwrap();
        assert_eq!(&full[..with_dss.len()], &with_dss[..], "the /DSS revision was rewritten");
        let v = verify::verify(&full, &[]).unwrap();
        let sig = v.iter().find(|x| x.field == "Signature1").expect("the signature vanished");
        assert!(sig.digest_matches, "the digest broke at the TIMESTAMP APPEND: {sig:?}");
        assert!(sig.signature_valid, "the signature broke at the TIMESTAMP APPEND: {sig:?}");
    }

    /// ⚠ A probe against the ACTUAL gate artefact, if it is there. Our own
    /// verifier and two others disagreed about it, and a test that rebuilds the
    /// file rather than reading it can hide the difference.
    #[test]
    #[ignore = "reads the acrobat-gate artefacts; run the gate first"]
    fn what_do_we_say_about_the_real_ltv_artefact() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/target/acrobat-gate/ltv-full.pdf");
        let Ok(bytes) = std::fs::read(path) else {
            eprintln!("SKIPPED: run `cargo test acrobat_gate -- --ignored` first");
            return;
        };
        for v in crate::pdf::verify::verify(&bytes, &[]).unwrap() {
            eprintln!(
                "{}: unsupported={:?} digest={} sig={} covers={} after={}",
                v.field, v.unsupported, v.digest_matches, v.signature_valid,
                v.covers_whole_document, v.bytes_after
            );
        }
    }

    /// ⚠ Adding a /DSS to a SIGNED file must not disturb the signature — the
    /// whole point is to add material to documents that are already signed.
    #[test]
    fn adding_a_dss_leaves_an_existing_signature_valid() {
        use crate::ids::{signer, store};
        use crate::pdf::{sign::{sign, SignOptions}, verify};
        let root = std::env::temp_dir().join(format!(
            "redline-dss-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        let info = store::generate(&root, "DSS Test", "pw").unwrap();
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
        let out = add_dss(&signed, &[material()]).unwrap();
        assert_eq!(&out[..signed.len()], &signed[..], "the signed revision was rewritten");
        let v = verify::verify(&out, &[]).unwrap();
        let sig = v.iter().find(|x| x.field == "Signature1").unwrap();
        assert!(sig.digest_matches && sig.signature_valid, "{sig:?}");
    }
}
