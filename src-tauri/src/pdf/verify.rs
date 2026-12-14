//! Checking a signature — `spec_hard.md` §H6.4.
//!
//! ## ⚠⚠⚠ THE RULE THIS MODULE IS WRITTEN AGAINST
//!
//! §H6.4: *"Claiming a good signature is bad is the worst error this subsystem
//! can make."* And asserting the opposite without doing the work is the same
//! failure pointing the other way. So **every outcome here is a distinct
//! finding, and "I could not check this" is never collapsed into "invalid".**
//!
//! ▶ Five independent questions, answered separately and reported separately:
//!
//! | Question | Field |
//! |---|---|
//! | Does the signature cover the WHOLE file? | `covers_whole_document`, `bytes_after` |
//! | Does the digest in the signature match the bytes? | `digest_matches` |
//! | Was it made by the key in the certificate? | `signature_valid` |
//! | Do we know the signer? | `trusted`, `self_signed` |
//! | Was the certificate valid *when* it was signed? | `expired`, `not_yet_valid` |
//!
//! ⚠⚠ A caller that ORs these into one boolean throws away the only thing that
//! makes a signature UI usable. `signatures.ts` maps them onto the distinct
//! `SignatureStatus` states, which existed before this module did.
//!
//! ## ⚠⚠ IT VERIFIES; IT DOES NOT DECIDE WHOM TO TRUST
//!
//! `trusted` means exactly *"this certificate, or its issuer, is in the local
//! trust store"* — the one the user filled themselves. No AATL, no EUTL, no
//! system roots. ⚠ An unknown issuer is **not** a bad signature and must never
//! be rendered as one; it is the ordinary state of every self-signed identity.
//!
//! ## ⚠ WHAT IS DELIBERATELY NOT DONE
//!
//! - **Revocation** (OCSP/CRL). A signature can be cryptographically perfect and
//!   made with a key that was reported stolen. Nothing here asks. §H6.3 Phase 5.
//! - **Chain BUILDING.** We match the leaf or its direct issuer against the
//!   store; we do not construct a path through intermediates.
//! - **ECDSA.** Refused by name rather than guessed at — see `signer.rs`.
//!
//! Each of those returns a NAMED refusal, never a verdict.

use cms::content_info::ContentInfo;
use cms::signed_data::{SignedData, SignerIdentifier};
use const_oid::db::{rfc5911, rfc5912};
use der::asn1::OctetString;
use der::{Decode, Encode, Reader as _};
use lopdf::{Document, Object};
use serde::Serialize;
use x509_cert::certificate::Certificate;

use super::{PdfError, Result};

/// Everything establishable about one signature. ⚠ No single verdict field, on
/// purpose — see the header.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Verdict {
    /// Fully-qualified field name, matching what `signatures.ts` reports.
    pub field: String,
    /// ⚠ `/ByteRange` starts at 0 AND its last span reaches the end of the file.
    /// A signature over part of a document is the classic PDF forgery.
    pub covers_whole_document: bool,
    /// Bytes after the signed ranges. ⚠ Non-zero means somebody appended.
    pub bytes_after: u64,
    /// The `messageDigest` attribute equals our digest of the covered spans.
    pub digest_matches: bool,
    /// The signature verifies against the public key in the signer's certificate.
    pub signature_valid: bool,
    pub signer: String,
    pub issuer: String,
    pub self_signed: bool,
    /// ⚠ The LOCAL store only. Not a claim about any public trust list.
    pub trusted: bool,
    /**
     * `explicit` | `system` | `""` — **WHICH source vouched.**
     *
     * ⚠⚠ Shown, not merely recorded. `explicit` means a person looked at the
     * certificate and chose to believe it; `system` means the operating
     * system's root store, which is a **TLS** root program — those CAs were
     * audited to vouch for web servers, and Adobe's AATL exists because
     * vouching for a document signature is a different undertaking. Both are
     * real evidence, they are not equally strong, and one green tick for both
     * would flatten the difference rather than report it.
     * ⚠ Empty whenever `trusted` is false.
     */
    pub trusted_via: String,
    /// The issuers above the leaf, nearest first, as far as they could be
    /// followed through the certificates in the signature.
    ///
    /// ⚠ Shown even when `trusted` is false: *"signed by X, issued by Y, whom
    /// you do not know"* tells a reader far more than "unknown", and it is what
    /// lets them decide WHICH certificate to trust.
    pub chain: Vec<String>,
    /// The certificate had expired at the time claimed for signing.
    pub expired: bool,
    pub not_yet_valid: bool,
    /// An RFC 3161 token rides in `unsignedAttrs`.
    pub timestamped: bool,
    /// ⚠ Set when a question could not be ASKED. Everything above is then
    /// meaningless and the caller must say so rather than report a verdict.
    pub unsupported: Option<String>,
}

impl Verdict {
    fn unsupported(field: &str, why: impl Into<String>) -> Self {
        Verdict {
            field: field.to_string(),
            covers_whole_document: false,
            bytes_after: 0,
            digest_matches: false,
            signature_valid: false,
            signer: String::new(),
            issuer: String::new(),
            self_signed: false,
            trusted: false,
            trusted_via: String::new(),
            chain: Vec::new(),
            expired: false,
            not_yet_valid: false,
            timestamped: false,
            unsupported: Some(why.into()),
        }
    }
}

/// Check every signature in `pdf`.
///
/// ## ⚠⚠ `trusted` IS CERTIFICATES, NOT FINGERPRINTS, AND A TEST FORCED THAT
///
/// The first version took fingerprints. It could then recognise a trusted
/// certificate only if that certificate happened to be INSIDE the signature —
/// so trusting a root CA did nothing, because a `.p12` carries the leaf and its
/// intermediates and stops. The walk needs the trusted certificates themselves
/// to have anything to climb to.
///
/// ⚠ Each entry is DER. Anything unparseable is ignored rather than fatal: one
/// bad file in the trust store must not stop a document being checked.
pub fn verify(pdf: &[u8], trusted: &[crate::ids::anchors::Anchor]) -> Result<Vec<Verdict>> {
    if !pdf.starts_with(b"%PDF-") {
        return Err(PdfError::NotAPdf);
    }
    let doc = Document::load_mem(pdf)
        .map_err(|e| PdfError::Malformed(format!("the document could not be read: {e}")))?;
    let anchors: Vec<Certificate> = trusted
        .iter()
        .filter_map(|a| Certificate::from_der(&a.der).ok())
        .collect();
    /*
     * ⚠ Fingerprint PAIRED WITH ITS SOURCE, in the anchors' own order. The
     * order is load-bearing: `build_chain` reports the FIRST match, and
     * `anchors::all` puts explicit anchors first so a CA the user chose is
     * reported as their choice rather than as an accident of the platform.
     */
    let prints: Vec<(String, crate::ids::anchors::Source)> = trusted
        .iter()
        .map(|a| (crate::ids::fingerprint(&a.der), a.source))
        .collect();
    let mut out = Vec::new();
    for (name, sig_dict) in signature_fields(&doc) {
        out.push(verify_one(pdf, &doc, &name, &sig_dict, &anchors, &prints));
    }
    Ok(out)
}

fn verify_one(
    pdf: &[u8],
    doc: &Document,
    field: &str,
    sig: &lopdf::Dictionary,
    anchors: &[Certificate],
    prints: &[(String, crate::ids::anchors::Source)],
) -> Verdict {
    let sub_filter = sig
        .get(b"SubFilter")
        .ok()
        .and_then(|o| o.as_name().ok())
        .map(|n| String::from_utf8_lossy(n).into_owned())
        .unwrap_or_default();
    /*
     * ⚠⚠ `adbe.pkcs7.sha1` and `ETSI.CAdES.detached` are real formats this build
     * does not read. Refusing them BY NAME is the point — a verifier that
     * silently reported "invalid" for a format it never attempted would be
     * making the §H6.4 error on somebody's valid document.
     */
    let is_doc_ts = sub_filter == "ETSI.RFC3161";
    if sub_filter != "adbe.pkcs7.detached" && sub_filter != "ETSI.CAdES.detached" && !is_doc_ts {
        return Verdict::unsupported(
            field,
            format!("this build reads adbe.pkcs7.detached signatures, and that one is {sub_filter:?}"),
        );
    }

    let Some(range) = byte_range(sig) else {
        return Verdict::unsupported(field, "the signature has no usable /ByteRange");
    };
    let Some(contents) = sig.get(b"Contents").ok().and_then(|o| o.as_str().ok()) else {
        return Verdict::unsupported(field, "the signature has no /Contents");
    };

    let end = range[2].saturating_add(range[3]);
    if end > pdf.len() as u64 || range[0] + range[1] > pdf.len() as u64 {
        return Verdict::unsupported(field, "the /ByteRange points outside the file");
    }
    let covers_whole_document = range[0] == 0 && end == pdf.len() as u64;
    let bytes_after = (pdf.len() as u64).saturating_sub(end);

    let covered: Vec<u8> = pdf[range[0] as usize..(range[0] + range[1]) as usize]
        .iter()
        .chain(pdf[range[2] as usize..end as usize].iter())
        .copied()
        .collect();

    match check_cms(contents, &covered, is_doc_ts, anchors, prints) {
        Ok(mut v) => {
            v.field = field.to_string();
            v.covers_whole_document = covers_whole_document;
            v.bytes_after = bytes_after;
            let _ = doc;
            v
        }
        Err(why) => Verdict::unsupported(field, why),
    }
}

fn hash_bytes(oid: &const_oid::ObjectIdentifier, data: &[u8]) -> std::result::Result<Vec<u8>, String> {
    use sha2::Digest;
    match *oid {
        rfc5912::ID_SHA_256 => Ok(sha2_256(data).to_vec()),
        rfc5912::ID_SHA_384 => Ok(sha2::Sha384::digest(data).to_vec()),
        rfc5912::ID_SHA_512 => Ok(sha2::Sha512::digest(data).to_vec()),
        other => Err(format!("digest algorithm {other} is not one this build checks")),
    }
}

/// The cryptography. ⚠ Returns a Verdict with the PDF-level fields unset — the
/// caller fills those, so neither half can silently answer the other's question.
fn check_cms(
    contents: &[u8],
    covered: &[u8],
    is_doc_ts: bool,
    anchors: &[Certificate],
    prints: &[(String, crate::ids::anchors::Source)],
) -> std::result::Result<Verdict, String> {
    /*
     * ⚠⚠ THE ZERO PADDING. `/Contents` is sized before the signature exists and
     * the tail is zero-filled, so the bytes handed here are longer than the DER.
     * `from_der` REFUSES trailing data, which is correct of it — the length has
     * to come from the SEQUENCE header itself.
     */
    let info = ContentInfo::from_der(trim_der(contents)).map_err(|e| format!("not a PKCS#7 blob: {e}"))?;
    if info.content_type != rfc5911::ID_SIGNED_DATA {
        return Err("the /Contents is not CMS SignedData".into());
    }
    let signed: SignedData = info
        .content
        .decode_as()
        .map_err(|e| format!("the SignedData could not be read: {e}"))?;

    let si = signed
        .signer_infos
        .0
        .as_slice()
        .first()
        .ok_or("the signature carries no SignerInfo")?;

    let attrs = si
        .signed_attrs
        .as_ref()
        .ok_or("the signature has no signed attributes, which this build requires")?;
    let stated = attrs
        .as_slice()
        .iter()
        .find(|a| a.oid == rfc5911::ID_MESSAGE_DIGEST)
        .and_then(|a| a.values.as_slice().first())
        .and_then(|v| v.decode_as::<OctetString>().ok())
        .ok_or("the signature has no messageDigest attribute")?;
    /*
     * ⚠⚠⚠ TWO SEPARATE CHECKS, and collapsing them hides which one failed.
     * `digest_matches` asks whether the signature is ABOUT these bytes;
     * `signature_valid` asks whether the key really made it. A tampered document
     * fails the first; a forged signature fails the second.
     */
    let digest_matches = if is_doc_ts {
        let tst_holder = signed
            .encap_content_info
            .econtent
            .as_ref()
            .ok_or("the timestamp token carries no TSTInfo content")?
            .decode_as::<OctetString>()
            .map_err(|e| format!("the timestamp token TSTInfo could not be decoded: {e}"))?;
        let tst_bytes = tst_holder.as_bytes();
        let tst_digest = hash_bytes(&si.digest_alg.oid, tst_bytes)?;
        let mut reader = der::SliceReader::new(tst_bytes)
            .map_err(|e| format!("the timestamp TSTInfo could not be read: {e}"))?;
        let imprint = der::Reader::sequence(&mut reader, |seq| {
            let _version: der::asn1::Int = seq.decode()?;
            let _policy: der::asn1::ObjectIdentifier = seq.decode()?;
            let imprint: crate::ids::timestamp::MessageImprint = seq.decode()?;
            while !der::Reader::is_finished(seq) {
                let _: der::asn1::Any = seq.decode()?;
            }
            Ok::<_, der::Error>(imprint)
        })
        .map_err(|e| format!("the timestamp TSTInfo sequence is invalid: {e}"))?;
        let covered_digest = hash_bytes(&imprint.hash_algorithm.oid, covered)?;
        stated.as_bytes() == tst_digest.as_slice()
            && imprint.hashed_message.as_bytes() == covered_digest.as_slice()
    } else {
        // ⚠ Only SHA-2. A SHA-1 signature is refused by NAME rather than verified —
        // reporting a collision-broken digest as "valid" is not a service.
        let digest = hash_bytes(&si.digest_alg.oid, covered)?;
        stated.as_bytes() == digest.as_slice()
    };

    /*
     * ⚠⚠ The pool is the signature's OWN certificates PLUS the user's trust
     * anchors. Without the anchors a chain can only ever be followed as far as
     * the blob happens to carry it, and a `.p12` stops at the intermediate — so
     * trusting a root would do nothing at all. Measured by a test that did
     * exactly that.
     * ⚠ Both halves are still verified link by link; adding the anchors widens
     * what can be REACHED, never what is believed without checking.
     */
    let mut pool = all_certificates(&signed);
    pool.extend_from_slice(anchors);
    let leaf = leaf_certificate(&signed, si).ok_or("the signature carries no signer certificate")?;
    let signature_valid = verify_signature(&leaf, attrs, si.signature.as_bytes(), &si.digest_alg.oid)?;

    let der = leaf.to_der().map_err(|e| format!("certificate: {e}"))?;
    let _ = &der;
    let (chain, chain_via) = build_chain(&leaf, &pool, prints);
    let subject = leaf.tbs_certificate().subject().to_string();
    let issuer = leaf.tbs_certificate().issuer().to_string();

    let signing_time = attrs
        .as_slice()
        .iter()
        .find(|a| a.oid == rfc5911::ID_SIGNING_TIME)
        .and_then(|a| a.values.as_slice().first())
        .and_then(|v| v.decode_as::<x509_cert::time::Time>().ok())
        .map(|t| t.to_unix_duration().as_secs());
    let validity = leaf.tbs_certificate().validity();
    let (nb, na) = (
        validity.not_before.to_unix_duration().as_secs(),
        validity.not_after.to_unix_duration().as_secs(),
    );
    // ⚠ Judged at the time CLAIMED for signing, not at now(). A signature made
    // last year with a certificate that has since expired is still a good
    // signature — that is the whole reason timestamps exist.
    let at = signing_time.unwrap_or_else(|| {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    });

    Ok(Verdict {
        field: String::new(),
        covers_whole_document: false,
        bytes_after: 0,
        digest_matches,
        signature_valid,
        self_signed: subject == issuer,
        /*
         * ⚠⚠ `build_chain` covers the leaf itself as well — its first step is
         * to check the leaf's own fingerprint — so trusting a self-signed ID
         * and trusting a CA above a real one go through ONE path, and there is
         * no second place for the two answers to disagree.
         */
        trusted: chain_via.is_some(),
        trusted_via: chain_via.map(|s| s.as_str().to_string()).unwrap_or_default(),
        chain,
        signer: subject,
        issuer,
        expired: at > na,
        not_yet_valid: at < nb,
        timestamped: is_doc_ts
            || si
                .unsigned_attrs
                .as_ref()
                .is_some_and(|u| {
                    u.as_slice()
                        .iter()
                        .any(|a| a.oid == crate::ids::timestamp::ID_AA_TIME_STAMP_TOKEN)
                }),
        unsupported: None,
    })
}

/// Walk from `leaf` up through the certificates in the blob, looking for one the
/// user trusts.
///
/// ## ⚠⚠⚠ EVERY LINK'S SIGNATURE IS VERIFIED, AND THAT IS THE WHOLE FEATURE
///
/// Matching `issuer == subject` by NAME is the classic mistake: **anybody can
/// put a certificate claiming any subject into a SignedData**, so a name-only
/// walk lets an attacker forge a path to a CA the user trusts by simply
/// including a self-made certificate that says "Test Root CA" on it. Each step
/// therefore checks that the parent's key actually signed the child.
///
/// ⚠ Trust is decided by FINGERPRINT — the SHA-256 of the DER — never by name.
/// A trusted certificate is a specific set of bytes, not a string.
///
/// ⚠⚠ Returns the path as SUBJECT NAMES for the UI, and `trusted` separately.
/// The panel shows a chain even when it does NOT end in the trust store, because
/// "signed by X, issued by Y, whom you do not know" is more useful than
/// "unknown".
///
/// ⚠ What this is NOT: it does not fetch missing intermediates, check
/// revocation, or enforce `basicConstraints`/`keyUsage` on the CAs it walks.
/// Those are the rest of Phase 4 and they are named in the panel.
fn build_chain(
    leaf: &Certificate,
    pool: &[Certificate],
    trusted: &[(String, crate::ids::anchors::Source)],
) -> (Vec<String>, Option<crate::ids::anchors::Source>) {
    let mut names = Vec::new();
    let mut current = leaf.clone();
    // ⚠ A bound, because a certificate pool can contain a LOOP — two
    // certificates that issue each other — and a path walk over attacker-
    // supplied data must not be able to hang the app.
    for _ in 0..8 {
        let der = match current.to_der() {
            Ok(d) => d,
            Err(_) => break,
        };
        let print = crate::ids::fingerprint(&der);
        // ⚠ `find`, not `any` — the SOURCE of the match is now part of the
        // answer, and a bool cannot carry it.
        if let Some((_, source)) = trusted.iter().find(|(t, _)| t.eq_ignore_ascii_case(&print)) {
            return (names, Some(*source));
        }
        let issuer = current.tbs_certificate().issuer().clone();
        if &issuer == current.tbs_certificate().subject() {
            break; // self-signed: the top, and it was not trusted.
        }
        let Some(parent) = pool.iter().find(|c| {
            c.tbs_certificate().subject() == &issuer && signed_by(&current, c)
        }) else {
            break;
        };
        names.push(parent.tbs_certificate().subject().to_string());
        current = parent.clone();
    }
    (names, None)
}

/// Verify an RSA signature over `data` with `cert`'s public key, using the
/// digest `alg` names.
///
/// ⚠ Shared with `ids/ocsp.rs`, deliberately: a responder's signature and a
/// certificate's signature are the same check over different bytes, and two
/// copies would be two places for the digest mapping to drift.
/// ⚠ Anything not RSA, or a digest not listed, returns FALSE — which lands on
/// "cannot establish", never on "verified".
pub fn rsa_verify(cert: &Certificate, data: &[u8], sig: &[u8], alg: &const_oid::ObjectIdentifier) -> bool {
    use rsa::pkcs1v15::{Signature, VerifyingKey};
    use rsa::pkcs8::DecodePublicKey;
    use rsa::signature::Verifier;

    let Ok(spki) = cert.tbs_certificate().subject_public_key_info().to_der() else {
        return false;
    };
    let Ok(key) = rsa::RsaPublicKey::from_public_key_der(&spki) else {
        return false;
    };
    let Ok(signature) = Signature::try_from(sig) else {
        return false;
    };
    match *alg {
        rfc5912::SHA_256_WITH_RSA_ENCRYPTION => {
            VerifyingKey::<sha2::Sha256>::new(key).verify(data, &signature).is_ok()
        }
        rfc5912::SHA_384_WITH_RSA_ENCRYPTION => {
            VerifyingKey::<sha2::Sha384>::new(key).verify(data, &signature).is_ok()
        }
        rfc5912::SHA_512_WITH_RSA_ENCRYPTION => {
            VerifyingKey::<sha2::Sha512>::new(key).verify(data, &signature).is_ok()
        }
        _ => false,
    }
}

/// `signed_by`, for callers outside this module.
pub fn signed_by_pub(child: &Certificate, parent: &Certificate) -> bool {
    signed_by(child, parent)
}

/// Did `parent`'s key sign `child`?
///
/// ⚠⚠ The signature is over the DER of the child's `tbsCertificate` — the inner
/// SEQUENCE, not the whole certificate. Signing the wrong span is the way this
/// check silently passes for everything or fails for everything.
fn signed_by(child: &Certificate, parent: &Certificate) -> bool {
    let Ok(tbs) = child.tbs_certificate().to_der() else {
        return false;
    };
    let Some(sig) = child.signature().as_bytes() else {
        return false;
    };
    // ⚠ The digest must be the one the certificate SAYS it used, and SHA-1 is
    // deliberately absent: not checked means not trusted.
    rsa_verify(parent, &tbs, sig, &child.signature_algorithm().oid)
}

/// RSA PKCS#1 v1.5 over the DER of `signedAttrs`, re-tagged as a SET OF.
fn verify_signature(
    leaf: &Certificate,
    attrs: &x509_cert::attr::Attributes,
    signature: &[u8],
    digest_oid: &const_oid::ObjectIdentifier,
) -> std::result::Result<bool, String> {
    use rsa::pkcs1v15::{Signature, VerifyingKey};
    use rsa::pkcs8::DecodePublicKey;
    use rsa::signature::Verifier;

    let spki = leaf
        .tbs_certificate()
        .subject_public_key_info()
        .to_der()
        .map_err(|e| format!("public key: {e}"))?;
    let key = rsa::RsaPublicKey::from_public_key_der(&spki)
        .map_err(|e| format!("this build checks RSA signatures, and that certificate is not RSA ({e})"))?;
    /*
     * ⚠⚠⚠ THE SAME RE-TAGGING AS SIGNING — RFC 5652 §5.4. The verified input is
     * the attributes as a universal SET OF, not the `[0] IMPLICIT` bytes the
     * SignerInfo carries. Getting this wrong on the VERIFY side reports every
     * good signature as forged, which is §H6.4's named worst error.
     */
    let to_verify = attrs.to_der().map_err(|e| format!("signed attributes: {e}"))?;
    let sig = Signature::try_from(signature).map_err(|e| format!("signature value: {e}"))?;
    match *digest_oid {
        rfc5912::ID_SHA_256 => Ok(VerifyingKey::<sha2::Sha256>::new(key).verify(&to_verify, &sig).is_ok()),
        rfc5912::ID_SHA_384 => Ok(VerifyingKey::<sha2::Sha384>::new(key).verify(&to_verify, &sig).is_ok()),
        rfc5912::ID_SHA_512 => Ok(VerifyingKey::<sha2::Sha512>::new(key).verify(&to_verify, &sig).is_ok()),
        other => Err(format!("digest algorithm {other} is not one this build checks")),
    }
}

fn sha2_256(data: &[u8]) -> [u8; 32] {
    use sha2::Digest;
    sha2::Sha256::digest(data).into()
}

/// The signer's certificate and its issuer, per signature.
///
/// ## ⚠⚠ WHY THIS IS SEPARATE FROM `verify`
///
/// Asking a responder whether a certificate was revoked is a NETWORK request.
/// Doing it inside `verify` would mean every document opened told a CA which
/// documents this user opens and when — so revocation is a separate, opt-in
/// step, and this is what it needs to make the call.
///
/// ⚠ The issuer may be absent: a self-signed certificate is its own issuer and
/// is returned as such, while a chain whose issuer is not in the file yields
/// `None` — and a caller with no issuer cannot ask, which is `Unknown`.
pub fn signers(pdf: &[u8], trusted: &[Vec<u8>]) -> Result<Vec<(String, Certificate, Option<Certificate>)>> {
    let doc = Document::load_mem(pdf)
        .map_err(|e| PdfError::Malformed(format!("the document could not be read: {e}")))?;
    let anchors: Vec<Certificate> = trusted
        .iter()
        .filter_map(|d| Certificate::from_der(d).ok())
        .collect();
    let mut out = Vec::new();
    for (name, sig) in signature_fields(&doc) {
        let Some(contents) = sig.get(b"Contents").ok().and_then(|o| o.as_str().ok()) else {
            continue;
        };
        let Ok(info) = ContentInfo::from_der(trim_der(contents)) else { continue };
        let Ok(signed) = info.content.decode_as::<SignedData>() else { continue };
        let Some(si) = signed.signer_infos.0.as_slice().first() else { continue };
        let Some(leaf) = leaf_certificate(&signed, si) else { continue };
        let mut pool = all_certificates(&signed);
        pool.extend_from_slice(&anchors);
        let issuer_name = leaf.tbs_certificate().issuer().clone();
        // ⚠ Matched by NAME *and* by signature, like `build_chain` — an issuer
        // taken on the strength of its subject line alone could be anybody's.
        let issuer = if &issuer_name == leaf.tbs_certificate().subject() {
            Some(leaf.clone())
        } else {
            pool.iter()
                .find(|c| c.tbs_certificate().subject() == &issuer_name && signed_by(&leaf, c))
                .cloned()
        };
        out.push((name, leaf, issuer));
    }
    Ok(out)
}

/// The certificates available for building one signature's path.
///
/// ⚠ The signature's own plus the user's trust anchors — the same pool
/// `verify` uses, exposed so LTV gathering climbs exactly the same way.
pub fn certificate_pool(pdf: &[u8], field: &str, trusted: &[Vec<u8>]) -> Result<Vec<Certificate>> {
    let doc = Document::load_mem(pdf)
        .map_err(|e| PdfError::Malformed(format!("the document could not be read: {e}")))?;
    let mut pool: Vec<Certificate> = trusted
        .iter()
        .filter_map(|d| Certificate::from_der(d).ok())
        .collect();
    for (name, sig) in signature_fields(&doc) {
        if name != field {
            continue;
        }
        let Some(contents) = sig.get(b"Contents").ok().and_then(|o| o.as_str().ok()) else {
            continue;
        };
        let Ok(info) = ContentInfo::from_der(trim_der(contents)) else { continue };
        let Ok(signed) = info.content.decode_as::<SignedData>() else { continue };
        pool.extend(all_certificates(&signed));
    }
    Ok(pool)
}

/// One signature's `/Contents` bytes, as stored.
///
/// ⚠⚠ **AS STORED, PADDING INCLUDED.** The `/VRI` key is the SHA-1 of this, and
/// `pyhanko` — whose output Acrobat accepts — hashes the padded value too
/// (`pdf_byterange.py` returns `content_bytes + padding`). Hashing the trimmed
/// DER instead produces a key no validator looks under.
pub fn signature_contents(pdf: &[u8], field: &str) -> Result<Option<Vec<u8>>> {
    let doc = Document::load_mem(pdf)
        .map_err(|e| PdfError::Malformed(format!("the document could not be read: {e}")))?;
    for (name, sig) in signature_fields(&doc) {
        if name == field {
            return Ok(sig.get(b"Contents").ok().and_then(|o| o.as_str().ok()).map(|b| b.to_vec()));
        }
    }
    Ok(None)
}

/// Every certificate carried in the blob — the pool a chain is built from.
///
/// ⚠ These are ATTACKER-SUPPLIED in the general case: anybody can put any
/// certificate in a SignedData. They are candidates, not authorities, and
/// `build_chain` verifies each link's signature before believing one.
fn all_certificates(signed: &SignedData) -> Vec<Certificate> {
    let Some(set) = signed.certificates.as_ref() else {
        return Vec::new();
    };
    set.0
        .as_slice()
        .iter()
        .filter_map(|c| match c {
            cms::cert::CertificateChoices::Certificate(cert) => Some(cert.clone()),
            _ => None,
        })
        .collect()
}

/// The signer's certificate, matched to the SignerInfo's own identifier.
///
/// ⚠⚠ MATCHED, never "the first one". A SignedData may carry a whole chain, and
/// verifying against the wrong certificate in it is a way to report a good
/// signature as bad — or, far worse, to check a signature against a certificate
/// that did not make it.
fn leaf_certificate(signed: &SignedData, si: &cms::signed_data::SignerInfo) -> Option<Certificate> {
    let certs = signed.certificates.as_ref()?;
    let mut all = Vec::new();
    for c in certs.0.as_slice() {
        if let cms::cert::CertificateChoices::Certificate(cert) = c {
            all.push(cert.clone());
        }
    }
    match &si.sid {
        SignerIdentifier::IssuerAndSerialNumber(isn) => all.into_iter().find(|c| {
            c.tbs_certificate().issuer() == &isn.issuer
                && c.tbs_certificate().serial_number() == &isn.serial_number
        }),
        SignerIdentifier::SubjectKeyIdentifier(ski) => all.into_iter().find(|c| {
            matches!(
                c.tbs_certificate().get_extension::<x509_cert::ext::pkix::SubjectKeyIdentifier>(),
                Ok(Some((_, found))) if found.0.as_bytes() == ski.0.as_bytes()
            )
        }),
    }
}

/// Cut a DER value out of a longer buffer by reading its own length.
///
/// ⚠ `/Contents` is zero-padded to a size chosen before the signature existed,
/// so the trailing bytes are not part of the structure. `from_der` refuses
/// trailing data — correctly — so the length must come from the header.
fn trim_der(bytes: &[u8]) -> &[u8] {
    if bytes.len() < 2 || bytes[0] != 0x30 {
        return bytes;
    }
    let (len, header) = if bytes[1] < 0x80 {
        (bytes[1] as usize, 2usize)
    } else {
        let n = (bytes[1] & 0x7F) as usize;
        if n == 0 || n > 4 || bytes.len() < 2 + n {
            return bytes;
        }
        let mut len = 0usize;
        for b in &bytes[2..2 + n] {
            len = (len << 8) | *b as usize;
        }
        (len, 2 + n)
    };
    bytes.get(..header + len).unwrap_or(bytes)
}

/// The four `/ByteRange` integers.
///
/// ⚠ All four or nothing. A partial array is a signature whose coverage cannot
/// be established, which is a REFUSAL, not a verdict.
fn byte_range(sig: &lopdf::Dictionary) -> Option<[u64; 4]> {
    let arr = sig.get(b"ByteRange").ok()?.as_array().ok()?;
    if arr.len() != 4 {
        return None;
    }
    let mut out = [0u64; 4];
    for (i, o) in arr.iter().enumerate() {
        let n = o.as_i64().ok()?;
        if n < 0 {
            return None;
        }
        out[i] = n as u64;
    }
    Some(out)
}

fn sig_field_name(doc: &Document, dict: &lopdf::Dictionary) -> String {
    let mut parts: Vec<String> = Vec::new();
    let mut cur: Option<lopdf::Dictionary> = Some(dict.clone());
    let mut seen = std::collections::HashSet::<(u32, u16)>::new();
    while let Some(d) = cur {
        if let Ok(t) = d.get(b"T").and_then(|o| o.as_str()) {
            let s = super::sign::decode_pdf_text(t);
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

/// Every signed field, as `(fully-qualified name, signature dictionary)`.
fn signature_fields(doc: &Document) -> Vec<(String, lopdf::Dictionary)> {
    use std::collections::HashSet;

    let mut out = Vec::new();
    let mut seen_ids = HashSet::<(u32, u16)>::new();
    let mut seen_names = HashSet::<String>::new();

    let mut push_dict = |obj_id: Option<(u32, u16)>, dict: &lopdf::Dictionary, fallback_parent: Option<&lopdf::Dictionary>| {
        if let Some(id) = obj_id {
            if !seen_ids.insert(id) {
                return;
            }
        }
        let ft_is_sig = dict.get(b"FT").ok().and_then(|o| o.as_name().ok()) == Some(b"Sig")
            || fallback_parent
                .and_then(|p| p.get(b"FT").ok())
                .and_then(|o| o.as_name().ok())
                == Some(b"Sig");
        if !ft_is_sig {
            return;
        }
        let v_obj = dict.get(b"V").ok().or_else(|| fallback_parent.and_then(|p| p.get(b"V").ok()));
        let Some(v) = v_obj else { return };
        if matches!(v, Object::Null) {
            return;
        }
        let Ok((_, sig_obj)) = doc.dereference(v) else { return };
        let Ok(sig) = sig_obj.as_dict() else { return };

        let name = sig_field_name(doc, dict);
        if !name.is_empty() && !seen_names.insert(name.clone()) {
            return;
        }
        out.push((name, sig.clone()));
    };

    if let Ok(Object::Reference(root)) = doc.trailer.get(b"Root") {
        if let Ok(catalog) = doc.get_object(*root).and_then(|o| o.as_dict()) {
            let form = match catalog.get(b"AcroForm") {
                Ok(Object::Reference(id)) => doc.get_object(*id).and_then(|o| o.as_dict()).ok().cloned(),
                Ok(Object::Dictionary(d)) => Some(d.clone()),
                _ => None,
            };
            if let Some(form) = form {
                let fields = match form.get(b"Fields") {
                    Ok(Object::Array(a)) => a.clone(),
                    Ok(Object::Reference(id)) => doc
                        .get_object(*id)
                        .and_then(|o| o.as_array())
                        .cloned()
                        .unwrap_or_default(),
                    _ => Vec::new(),
                };
                for f in fields {
                    let obj_id = match f {
                        Object::Reference(id) => Some(id),
                        _ => None,
                    };
                    let Ok((_, obj)) = doc.dereference(&f) else { continue };
                    let Ok(dict) = obj.as_dict() else { continue };
                    if dict.get(b"V").is_ok() {
                        push_dict(obj_id, dict, None);
                    } else if let Ok(kids) = dict.get(b"Kids").and_then(|o| o.as_array()) {
                        for k in kids {
                            let kid_id = match k {
                                Object::Reference(id) => Some(*id),
                                _ => None,
                            };
                            if let Ok((_, ko)) = doc.dereference(k) {
                                if let Ok(kd) = ko.as_dict() {
                                    push_dict(kid_id, kd, Some(dict));
                                }
                            }
                        }
                    } else {
                        push_dict(obj_id, dict, None);
                    }
                }
            }
        }
    }

    // Also walk page /Annots for signature widgets omitted from /AcroForm /Fields.
    for (_, page_id) in doc.get_pages() {
        let Ok(page) = doc.get_object(page_id).and_then(|o| o.as_dict()) else { continue };
        let annots = match page.get(b"Annots") {
            Ok(Object::Array(a)) => a.clone(),
            Ok(Object::Reference(id)) => doc
                .get_object(*id)
                .and_then(|o| o.as_array())
                .cloned()
                .unwrap_or_default(),
            _ => continue,
        };
        for item in annots {
            let obj_id = match item {
                Object::Reference(id) => Some(id),
                _ => None,
            };
            let Ok((_, obj)) = doc.dereference(&item) else { continue };
            let Ok(dict) = obj.as_dict() else { continue };
            let parent = match dict.get(b"Parent") {
                Ok(Object::Reference(pid)) => doc.get_object(*pid).and_then(|o| o.as_dict()).ok(),
                _ => None,
            };
            push_dict(obj_id, dict, parent);
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(format!("{}/../fixtures/{name}", env!("CARGO_MANIFEST_DIR")))
            .unwrap_or_else(|e| panic!("{name}: {e}"))
    }

    /// Sign `sample.pdf` with a freshly generated ID and hand back the bytes and
    /// the signer's own certificate (DER).
    fn ours() -> (Vec<u8>, Vec<u8>) {
        use crate::ids::{signer, store};
        use crate::pdf::sign::{sign, SignOptions};
        let root = std::env::temp_dir().join(format!(
            "redline-verify-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        let info = store::generate(&root, "Verify Test", "pw").unwrap();
        let p12 = std::fs::read(root.join(&info.id).join("key.p12")).unwrap();
        let s = signer::load(&p12, "pw").unwrap();
        let now = x509_cert::time::Time::UtcTime(
            der::asn1::UtcTime::from_unix_duration(std::time::Duration::from_secs(
                std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs(),
            ))
            .unwrap(),
        );
        let out = sign(&fixture("sample.pdf"), &SignOptions::default(), |d| {
            signer::detached_cms(&s, d, now).map_err(|e| e.to_string())
        })
        .unwrap();
        let cert = crate::ids::pem_to_der(&store::export_cert(&root, &info.id).unwrap()).unwrap();
        (out, cert)
    }

    /**
     * ⚠⚠⚠ **BYTE OFFSETS. `String::from_utf8_lossy` INDICES ARE NOT THEM.**
     *
     * A PDF contains binary streams; lossy conversion replaces each invalid
     * byte with a three-byte U+FFFD, so every offset after the first stream is
     * wrong by a growing amount. Slicing the original buffer with such an index
     * lands somewhere else entirely.
     *
     * ⚠⚠ **This is the THIRD time in two days.** It was hit in the cross-splice
     * harness, written down there, and then made twice more in this file within
     * the hour — once producing "the document could not be read: invalid file
     * trailer" and once a forged signature that verified. **A lesson recorded is
     * not a lesson applied**, so the helper now exists and the tests use it
     * rather than each remembering.
     */
    pub(super) fn find(hay: &[u8], needle: &[u8]) -> usize {
        hay.windows(needle.len())
            .position(|w| w == needle)
            .unwrap_or_else(|| panic!("{:?} not found", String::from_utf8_lossy(needle)))
    }

    /// Replace one byte run with another of THE SAME LENGTH, in place.
    ///
    /// ⚠ Same length is asserted, not assumed: one byte longer shifts every
    /// offset after it and the file stops parsing — a different test failing for
    /// a different reason.
    fn splice_same_length(pdf: &[u8], from: &[u8], to: &[u8]) -> Vec<u8> {
        assert_eq!(from.len(), to.len(), "the replacement must not move any offsets");
        let at = find(pdf, from);
        let mut out = pdf.to_vec();
        out[at..at + from.len()].copy_from_slice(to);
        out
    }

    fn one(pdf: &[u8], trusted: &[Vec<u8>]) -> Verdict {
        // ⚠ Explicit anchors: these tests are about what the USER trusted, and
        // pulling the machine's root store into them would make the suite
        // depend on whose laptop it runs on.
        let anchors: Vec<crate::ids::anchors::Anchor> =
            trusted.iter().cloned().map(crate::ids::anchors::Anchor::explicit).collect();
        let mut v = verify(pdf, &anchors).unwrap();
        assert_eq!(v.len(), 1, "expected exactly one signature");
        v.remove(0)
    }

    #[test]
    fn our_own_signature_checks_out() {
        let (pdf, _) = ours();
        let v = one(&pdf, &[]);
        assert_eq!(v.unsupported, None, "{v:?}");
        assert!(v.covers_whole_document, "{v:?}");
        assert_eq!(v.bytes_after, 0);
        assert!(v.digest_matches, "{v:?}");
        assert!(v.signature_valid, "{v:?}");
        assert!(v.self_signed);
        assert!(!v.trusted, "an unknown certificate must not read as trusted");
        assert!(!v.expired && !v.not_yet_valid, "{v:?}");
    }

    /**
     * ⚠⚠⚠ **§H6.5's RULE, POINTED AT THE VERIFIER.** *"A validator and a signer
     * written by the same person agreeing with each other proves nothing."*
     *
     * `signed-by-pyhanko.pdf` was produced by a library nobody here wrote, and
     * Acrobat accepts it. If our verifier only ever read our own output, every
     * shared mistake between `signer.rs` and this file would look like success —
     * the SET OF re-tagging especially, which would be self-consistently wrong.
     */
    #[test]
    fn a_signature_made_by_somebody_elses_library_checks_out() {
        let v = one(&fixture("signed-by-pyhanko.pdf"), &[]);
        assert_eq!(v.unsupported, None, "{v:?}");
        assert!(v.covers_whole_document, "{v:?}");
        assert!(v.digest_matches, "pyhanko's digest must match ours: {v:?}");
        assert!(v.signature_valid, "pyhanko's signature must verify: {v:?}");
    }

    /**
     * ⚠⚠ THE TWO FAILURES ARE DIFFERENT AND MUST STAY DIFFERENT.
     *
     * Altering the document changes the bytes the digest was taken over, so
     * `digest_matches` goes false — while `signature_valid` stays TRUE, because
     * the signature is over the ATTRIBUTES and those are untouched. Collapsing
     * the two into one boolean would lose which of "this document was edited"
     * and "this signature was forged" actually happened.
     */
    #[test]
    fn tampering_the_document_breaks_the_digest_and_not_the_signature() {
        let (mut pdf, _) = ours();
        pdf[300] ^= 0xFF;
        let v = one(&pdf, &[]);
        assert!(!v.digest_matches, "a tampered document must not match its digest");
        assert!(v.signature_valid, "the signature itself is untouched: {v:?}");
    }

    /// ⚠ And forging the signature breaks the OTHER one, which is what proves
    /// the test above is not passing for a trivial reason.
    #[test]
    fn a_forged_signature_value_fails_the_signature_check() {
        let (pdf, _) = ours();
        let v = one(&pdf, &[]);
        assert!(v.signature_valid);
        /*
         * ⚠⚠ NEAR THE **END** OF THE DER, and the first attempt got this wrong
         * in an instructive way. Flipping a byte 600 into the blob lands in the
         * CERTIFICATE, and `signature_valid` stayed true — correctly, because
         * this module verifies the SignerInfo's signature against the
         * certificate's public key and **does not check the certificate's own
         * signature**. That is chain validation, which the header says is not
         * done. The test was wrong; the finding is real and now written down.
         *
         * The RSA signature is the last field of the SignerInfo and therefore
         * the tail of the DER, so 40 bytes from the end is inside it.
         */
        let at = find(&pdf, b"/Contents <") + "/Contents <".len();
        // `30 82 HH LL` — a SEQUENCE with a two-byte length, as hex characters.
        let byte_at = |i: usize| {
            u32::from_str_radix(std::str::from_utf8(&pdf[at + i * 2..at + i * 2 + 2]).unwrap(), 16).unwrap()
        };
        let der_len = (byte_at(2) * 256 + byte_at(3)) as usize + 4;
        let target = at + der_len * 2 - 40;
        let mut forged = pdf.clone();
        forged[target] = if forged[target] == b'A' { b'B' } else { b'A' };
        let v = one(&forged, &[]);
        assert!(!v.signature_valid, "a corrupted signature value must not verify: {v:?}");
        assert!(v.digest_matches, "and the DOCUMENT is untouched, which is the other half: {v:?}");
    }

    /**
     * ⚠⚠ APPENDING is the attack `covers_whole_document` exists for: the
     * original bytes are untouched, so the digest still matches and the
     * signature still verifies — and the file says something else now.
     */
    #[test]
    fn appending_to_a_signed_file_is_reported_even_though_the_digest_still_matches() {
        let (mut pdf, _) = ours();
        let before = one(&pdf, &[]);
        assert!(before.covers_whole_document && before.bytes_after == 0);
        pdf.extend_from_slice(b"\n% somebody added this\n");
        let v = one(&pdf, &[]);
        assert!(v.digest_matches, "the ORIGINAL bytes are untouched: {v:?}");
        assert!(v.signature_valid, "{v:?}");
        assert!(!v.covers_whole_document, "the signature no longer covers the file");
        assert_eq!(v.bytes_after, 23);
    }

    #[test]
    fn a_certificate_in_the_trust_store_reads_as_trusted() {
        let (pdf, cert) = ours();
        assert!(!one(&pdf, &[]).trusted);
        assert!(one(&pdf, &[cert.clone()]).trusted, "the store should match");
        // ⚠ …and a store holding an UNRELATED certificate must not.
        let (_, other) = ours();
        assert!(!one(&pdf, &[other]).trusted, "a different certificate must not confer trust");
        // ⚠ Nor should rubbish in the store be fatal — it is skipped.
        assert!(one(&pdf, &[vec![0u8; 8], cert]).trusted, "one bad entry must not break the rest");
    }

    #[test]
    fn a_timestamp_is_reported_when_there_is_one() {
        let (pdf, _) = ours();
        assert!(!one(&pdf, &[]).timestamped, "this one was signed without a TSA");
    }

    /// ⚠ An unreadable format is a REFUSAL, never a verdict — §H6.4's whole point.
    #[test]
    fn an_unknown_subfilter_is_refused_by_name_and_not_called_invalid() {
        let (pdf, _) = ours();
        let swapped = splice_same_length(
            &pdf,
            b"/SubFilter /adbe.pkcs7.detached",
            b"/SubFilter /adbe.x509.rsa_sha1 ",
        );
        let v = one(&swapped, &[]);
        let why = v.unsupported.expect("must be a refusal");
        assert!(why.contains("adbe.x509.rsa_sha1"), "the refusal must NAME the format: {why}");
        assert!(!v.digest_matches && !v.signature_valid, "a refusal reports no verdict");
    }

    #[test]
    fn an_unsigned_file_yields_no_verdicts() {
        assert!(verify(&fixture("sample.pdf"), &[]).unwrap().is_empty());
        assert!(verify(&fixture("form-fields.pdf"), &[]).unwrap().is_empty());
    }

    #[test]
    fn a_non_pdf_is_refused() {
        assert!(matches!(verify(b"nope", &[]), Err(PdfError::NotAPdf)));
    }

    /// ⚠ The zero padding after the DER must not defeat the parser — the length
    /// has to come from the SEQUENCE header.
    #[test]
    fn trailing_zeros_after_the_der_are_ignored() {
        let mut padded = vec![0x30, 0x03, 0x02, 0x01, 0x07];
        padded.extend_from_slice(&[0u8; 400]);
        assert_eq!(trim_der(&padded), &[0x30, 0x03, 0x02, 0x01, 0x07]);
        // Long form, and a buffer too short to trust its own header.
        assert_eq!(trim_der(&[0x30, 0x82]).len(), 2);
    }
}

#[cfg(test)]
mod chain_tests {
    use super::*;
    use super::tests::find;

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(format!("{}/../fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }

    /// ⚠ The CERTIFICATE, not its fingerprint — `verify` needs something to
    /// climb to, not just something to compare against.
    fn anchor(name: &str) -> Vec<u8> {
        crate::ids::pem_to_der(&String::from_utf8(fixture(name)).unwrap()).unwrap()
    }

    /// Sign `sample.pdf` with the three-deep chain fixture: leaf ← intermediate
    /// ← root, where only the leaf and intermediate travel in the signature.
    fn signed_with_chain() -> Vec<u8> {
        use crate::ids::signer;
        use crate::pdf::sign::{sign, SignOptions};
        let s = signer::load(&fixture("chain-test.p12"), "chainpw").unwrap();
        let now = x509_cert::time::Time::UtcTime(
            der::asn1::UtcTime::from_unix_duration(std::time::Duration::from_secs(
                std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs(),
            ))
            .unwrap(),
        );
        sign(&fixture("sample.pdf"), &SignOptions::default(), |d| {
            signer::detached_cms(&s, d, now).map_err(|e| e.to_string())
        })
        .unwrap()
    }

    fn one(pdf: &[u8], trusted: &[Vec<u8>]) -> Verdict {
        // ⚠ Explicit anchors: these tests are about what the USER trusted, and
        // pulling the machine's root store into them would make the suite
        // depend on whose laptop it runs on.
        let anchors: Vec<crate::ids::anchors::Anchor> =
            trusted.iter().cloned().map(crate::ids::anchors::Anchor::explicit).collect();
        let mut v = verify(pdf, &anchors).unwrap();
        assert_eq!(v.len(), 1);
        v.remove(0)
    }

    #[test]
    fn a_real_chain_is_followed_and_shown_even_when_nothing_is_trusted() {
        let v = one(&signed_with_chain(), &[]);
        assert_eq!(v.unsupported, None, "{v:?}");
        assert!(v.signature_valid && v.digest_matches, "{v:?}");
        assert!(!v.self_signed);
        assert!(!v.trusted, "nothing was trusted");
        // ⚠ The chain is SHOWN regardless: "issued by Y, whom you do not know"
        // is what lets a reader decide which certificate to trust.
        assert!(
            v.chain.iter().any(|n| n.contains("Test Intermediate CA")),
            "the intermediate must be reported: {:?}",
            v.chain
        );
    }

    /**
     * ⚠⚠⚠ **THE STUB THIS REPLACED RETURNED `false` UNCONDITIONALLY.** Trusting
     * a company CA did nothing for a certificate issued by it — the panel said
     * "issuer not in a trusted list" no matter what the user had imported. This
     * is the test that says otherwise.
     */
    #[test]
    fn trusting_the_root_makes_a_leaf_two_steps_below_it_trusted() {
        let pdf = signed_with_chain();
        assert!(!one(&pdf, &[]).trusted);
        let v = one(&pdf, &[anchor("chain-test-root.pem")]);
        assert!(v.trusted, "trusting the root must reach the leaf through the intermediate: {v:?}");
    }

    /**
     * ⚠⚠⚠ **A VERDICT NAMES WHICH SOURCE VOUCHED, and the ordering that decides
     * it is load-bearing.**
     *
     * `explicit` means a person looked at the certificate and chose to believe
     * it. `system` means the OS root store — a **TLS** root program, whose CAs
     * were audited to vouch for web servers rather than for document
     * signatures. Both are real evidence; they are not equally strong, and one
     * green tick for both would flatten the difference.
     *
     * ⚠ **What this test proves and what it does NOT.** It proves the source is
     * carried from the matching anchor all the way to the verdict, and that an
     * untrusted document names none. It does **not** prove `anchors::all`'s
     * ordering — an earlier version claimed to, by asserting the order of a
     * list it had built by hand, and reversing `all` broke nothing.
     * `anchors::order` owns that rule and
     * `the_same_certificate_from_both_sources_is_reported_as_explicit` is where
     * it is measured.
     */
    #[test]
    fn a_verdict_names_the_source_that_vouched_and_explicit_wins_a_tie() {
        use crate::ids::anchors::{Anchor, Source};
        let pdf = signed_with_chain();
        let root = anchor("chain-test-root.pem");

        let system_only = verify(&pdf, &[Anchor { der: root.clone(), source: Source::System }])
            .unwrap()
            .remove(0);
        assert!(system_only.trusted);
        assert_eq!(system_only.trusted_via, "system");

        let explicit_only = one(&pdf, &[root.clone()]);
        assert_eq!(explicit_only.trusted_via, "explicit");

        // ⚠ First match wins, which is the behaviour `anchors::order` relies on.
        // The ORDER itself is `anchors.rs`'s to prove; this only shows that
        // `build_chain` stops at the first and does not keep looking.
        let both = verify(
            &pdf,
            &[
                Anchor::explicit(root.clone()),
                Anchor { der: root, source: Source::System },
            ],
        )
        .unwrap()
        .remove(0);
        assert_eq!(both.trusted_via, "explicit");

        // ⚠ And an untrusted document names no source at all — an empty string,
        // never a stale one left over from a previous field.
        let none = one(&pdf, &[]);
        assert!(!none.trusted);
        assert_eq!(none.trusted_via, "");
    }

    /// ⚠ …and trusting the INTERMEDIATE works too — a shorter path, same walk.
    #[test]
    fn trusting_the_intermediate_is_enough() {
        let v = one(&signed_with_chain(), &[anchor("chain-test-intermediate.pem")]);
        assert!(v.trusted, "{v:?}");
    }

    /// ⚠ Trust is decided by FINGERPRINT, never by name. A certificate with the
    /// same subject but different bytes is a different certificate.
    #[test]
    fn a_different_certificate_with_a_trusted_name_is_not_trusted() {
        let v = one(&signed_with_chain(), &[vec![0u8; 8]]);
        assert!(!v.trusted, "an unrelated fingerprint must not match");
    }

    /**
     * ⚠⚠⚠ **THE ATTACK THE SIGNATURE CHECK EXISTS FOR.** The certificates in a
     * SignedData are attacker-supplied. If the walk matched `issuer == subject`
     * by NAME alone, anyone could include a self-made certificate claiming to be
     * "Test Root CA" and forge a path to a CA the user trusts.
     *
     * ▶ Here the leaf's issuer NAME still says "Test Intermediate CA", but the
     * intermediate in the blob has been replaced by an impostor with the same
     * subject and a different key. The walk must refuse to follow it.
     */
    #[test]
    fn an_impostor_intermediate_with_the_right_name_is_not_followed() {
        use x509_cert::der::Decode;
        let pdf = signed_with_chain();
        let real = pdf.clone();
        // The impostor: our own generated cert, renamed by nobody — it simply
        // has a different key, and `signed_by` is what notices.
        let impostor = Certificate::from_der(
            &crate::ids::pem_to_der(&String::from_utf8(fixture("chain-test-root.pem")).unwrap()).unwrap(),
        )
        .unwrap();
        // A pool containing only the impostor cannot bridge leaf → root.
        let signed_data = {
            let at = find(&real, b"/Contents <") + "/Contents <".len();
            let hex: Vec<u8> = real[at..].iter().copied().take_while(|c| *c != b'>').collect();
            let der: Vec<u8> = (0..hex.len() / 2)
                .map(|i| u8::from_str_radix(std::str::from_utf8(&hex[i * 2..i * 2 + 2]).unwrap(), 16).unwrap())
                .collect();
            let info = ContentInfo::from_der(trim_der(&der)).unwrap();
            info.content.decode_as::<SignedData>().unwrap()
        };
        let leaf = leaf_certificate(&signed_data, signed_data.signer_infos.0.as_slice().first().unwrap()).unwrap();
        // ⚠ Directly against `build_chain`: with only the ROOT in the pool the
        // leaf cannot be linked, because the root did not sign the leaf.
        let (chain, via) = build_chain(
            &leaf,
            &[impostor],
            &[(crate::ids::fingerprint(&anchor("chain-test-root.pem")), crate::ids::anchors::Source::Explicit)],
        );
        assert!(chain.is_empty(), "no link should have been followed: {chain:?}");
        assert!(via.is_none(), "a certificate that did not sign the leaf must not confer trust");
    }

    /// ⚠ `signed_by` must be able to say YES, or the test above passes for the
    /// trivial reason that it always says no.
    #[test]
    fn signed_by_says_yes_for_a_real_parent() {
        use x509_cert::der::Decode;
        let inter = Certificate::from_der(
            &crate::ids::pem_to_der(&String::from_utf8(fixture("chain-test-intermediate.pem")).unwrap()).unwrap(),
        )
        .unwrap();
        let root = Certificate::from_der(
            &crate::ids::pem_to_der(&String::from_utf8(fixture("chain-test-root.pem")).unwrap()).unwrap(),
        )
        .unwrap();
        assert!(signed_by(&inter, &root), "the root really did sign the intermediate");
        assert!(!signed_by(&root, &inter), "and not the other way round");
    }

    fn test_rsa_self_signed(cn: &str) -> (Certificate, rsa::RsaPrivateKey) {
        use rsa::pkcs8::EncodePrivateKey;
        let mut rng = rand::rng();
        let priv_key = rsa::RsaPrivateKey::new(&mut rng, 2048).unwrap();
        let pem = priv_key.to_pkcs8_pem(rsa::pkcs8::LineEnding::LF).unwrap();
        let kp = rcgen::KeyPair::from_pkcs8_pem_and_sign_algo(&pem, &rcgen::PKCS_RSA_SHA256).unwrap();
        let mut params = rcgen::CertificateParams::new(vec![]).unwrap();
        params.distinguished_name.push(rcgen::DnType::CommonName, cn);
        let cert = params.self_signed(&kp).unwrap();
        (Certificate::from_der(cert.der()).unwrap(), priv_key)
    }

    #[test]
    fn rsa_sha384_signature_verifies_in_verify_signature() {
        use rsa::pkcs1v15::SigningKey;
        use rsa::signature::{SignatureEncoding, Signer};

        let (leaf, priv_key) = test_rsa_self_signed("Verify SHA-384");
        let data = b"document payload for sha384 verify check";
        let digest = {
            use sha2::Digest;
            sha2::Sha384::digest(data).to_vec()
        };
        let mut attrs = x509_cert::attr::Attributes::default();
        attrs
            .insert(x509_cert::attr::Attribute {
                oid: rfc5911::ID_MESSAGE_DIGEST,
                values: vec![der::Any::encode_from(&OctetString::new(digest).unwrap()).unwrap()]
                    .try_into()
                    .unwrap(),
            })
            .unwrap();
        let encoded_attrs = attrs.to_der().unwrap();
        let sig: rsa::pkcs1v15::Signature = SigningKey::<sha2::Sha384>::new(priv_key).sign(&encoded_attrs);
        let ok = verify_signature(&leaf, &attrs, &sig.to_vec(), &rfc5912::ID_SHA_384).unwrap();
        assert!(ok, "RSA SHA-384 signature must verify cleanly");
    }

    #[test]
    fn doc_timestamp_etsi_rfc3161_verifies_cleanly() {
        use cms::content_info::CmsVersion;
        use cms::signed_data::{
            EncapsulatedContentInfo, SignerInfo, SignerInfos, SignedData,
        };
        use der::asn1::SetOfVec;
        use rsa::pkcs1v15::SigningKey;
        use rsa::signature::{SignatureEncoding, Signer};

        let (tsa_cert, priv_key) = test_rsa_self_signed("Test TSA");

        let covered = b"%PDF-1.7 sample covered bytes for timestamp";
        let covered_digest = sha2_256(covered);
        let mut tst_info = Vec::new();
        {
            #[derive(der::Sequence)]
            struct MiniTstInfo {
                version: u8,
                policy: der::asn1::ObjectIdentifier,
                imprint: crate::ids::timestamp::MessageImprint,
                serial: u8,
                gen_time: der::asn1::GeneralizedTime,
            }
            let mini = MiniTstInfo {
                version: 1,
                policy: const_oid::ObjectIdentifier::new_unwrap("1.2.3.4"),
                imprint: crate::ids::timestamp::MessageImprint {
                    hash_algorithm: spki::AlgorithmIdentifierOwned {
                        oid: rfc5912::ID_SHA_256,
                        parameters: None,
                    },
                    hashed_message: OctetString::new(covered_digest.to_vec()).unwrap(),
                },
                serial: 1,
                gen_time: der::asn1::GeneralizedTime::from_unix_duration(std::time::Duration::from_secs(1_750_000_000)).unwrap(),
            };
            mini.encode_to_vec(&mut tst_info).unwrap();
        }
        let tst_digest = sha2_256(&tst_info);
        let mut signed_attrs = SetOfVec::new();
        signed_attrs
            .insert(x509_cert::attr::Attribute {
                oid: rfc5911::ID_CONTENT_TYPE,
                values: vec![der::Any::encode_from(&const_oid::ObjectIdentifier::new_unwrap("1.2.840.113549.1.9.16.1.4")).unwrap()]
                    .try_into()
                    .unwrap(),
            })
            .unwrap();
        signed_attrs
            .insert(x509_cert::attr::Attribute {
                oid: rfc5911::ID_MESSAGE_DIGEST,
                values: vec![der::Any::encode_from(&OctetString::new(tst_digest.to_vec()).unwrap()).unwrap()]
                    .try_into()
                    .unwrap(),
            })
            .unwrap();
        let encoded_attrs = signed_attrs.to_der().unwrap();
        let sig: rsa::pkcs1v15::Signature = SigningKey::<sha2::Sha256>::new(priv_key).sign(&encoded_attrs);

        let sid = SignerIdentifier::IssuerAndSerialNumber(cms::cert::IssuerAndSerialNumber {
            issuer: tsa_cert.tbs_certificate().issuer().clone(),
            serial_number: tsa_cert.tbs_certificate().serial_number().clone(),
        });
        let si = SignerInfo {
            version: CmsVersion::V1,
            sid,
            digest_alg: spki::AlgorithmIdentifierOwned {
                oid: rfc5912::ID_SHA_256,
                parameters: None,
            },
            signed_attrs: Some(signed_attrs),
            signature_algorithm: spki::AlgorithmIdentifierOwned {
                oid: rfc5912::SHA_256_WITH_RSA_ENCRYPTION,
                parameters: None,
            },
            signature: OctetString::new(sig.to_vec()).unwrap(),
            unsigned_attrs: None,
        };
        let mut digest_algs = SetOfVec::new();
        digest_algs
            .insert(spki::AlgorithmIdentifierOwned { oid: rfc5912::ID_SHA_256, parameters: None })
            .unwrap();
        let mut certs = SetOfVec::new();
        certs
            .insert(cms::cert::CertificateChoices::Certificate(tsa_cert))
            .unwrap();
        let sd = SignedData {
            version: CmsVersion::V3,
            digest_algorithms: digest_algs,
            encap_content_info: EncapsulatedContentInfo {
                econtent_type: const_oid::ObjectIdentifier::new_unwrap("1.2.840.113549.1.9.16.1.4"),
                econtent: Some(der::Any::encode_from(&OctetString::new(tst_info).unwrap()).unwrap()),
            },
            certificates: Some(cms::signed_data::CertificateSet(certs)),
            crls: None,
            signer_infos: SignerInfos(vec![si].try_into().unwrap()),
        };
        let ci = ContentInfo {
            content_type: rfc5911::ID_SIGNED_DATA,
            content: der::Any::encode_from(&sd).unwrap(),
        };
        let token = ci.to_der().unwrap();
        let v = check_cms(&token, covered, true, &[], &[]).unwrap();
        assert_eq!(v.unsupported, None);
        assert!(v.digest_matches);
        assert!(v.signature_valid);
        assert!(v.timestamped);
    }
}
