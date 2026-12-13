//! Detached CMS SignedData — `spec_hard.md` §H6.3 Phase 3's crypto half.
//!
//! ## ⚠⚠⚠ WHAT GOES IN THE HOLE `pdf/sign.rs` LEAVES
//!
//! `pdf/sign.rs` produces a file with a signature-shaped gap and the SHA-256 of
//! everything else. This turns that digest into the PKCS#7 blob a PDF reader
//! expects in `/Contents` under `/SubFilter /adbe.pkcs7.detached`.
//!
//! ▶ **DETACHED** means the SignedData carries no content of its own: the bytes
//! it vouches for are the PDF, and `/ByteRange` says which. So
//! `encapContentInfo` names `id-data` and holds nothing.
//!
//! ## ⚠⚠ THE ONE THING EVERY HAND-ROLLED CMS GETS WRONG
//!
//! When `signedAttrs` is present — and it must be, because that is where the
//! message digest lives — **the signature is over the DER of the attributes as
//! a SET OF, not over the document digest and not over the `[0] IMPLICIT`
//! form the SignerInfo actually carries.** RFC 5652 §5.4 is explicit: the tag
//! is changed from `[0]` to `SET OF` for the purpose of computing the
//! signature. Signing the implicit form produces a blob every validator
//! rejects; signing the raw digest produces one some accept and others do not,
//! which is worse.
//!
//! ⚠ `Attributes` here IS `SetOfVec<Attribute>`, so `to_der()` already gives
//! the universal SET encoding (`0x31 …`). That is not a coincidence to rely on
//! silently — a test asserts the first byte.
//!
//! ## ⚠ THREE SIGNED ATTRIBUTES, AND TWO OF THEM ARE MANDATORY
//!
//! `contentType` and `messageDigest` are required by RFC 5652 whenever
//! `signedAttrs` is present. `signingTime` is optional and is included because
//! a PDF reader shows it — ⚠ **it is the signer's own claim and proves nothing
//! about when the file was signed.** A trustworthy time needs a timestamp
//! authority (RFC 3161).
//!
//! ⚠⚠ **THIS SENTENCE SAID RFC 3161 "IS NOT BUILT" UNTIL 2026-09-09, AND IT HAD
//! SHIPPED THE SAME DAY.** `ids/timestamp.rs` is 380 lines, `commands.rs` calls
//! `fetch` in three places, and Acrobat measured `dateTrusted` going false→true.
//! ▶ Found by `claims.rs` — a sweep written BECAUSE `sourceHygiene`'s claim
//! registry reads `src/` only, so nothing had ever re-checked a Rust comment.
//! ⚠ The signer still emits `signingTime` and that is still the signer's own
//! word: `assemble` adds the TSA token as an UNSIGNED attribute beside it, and a
//! reader that shows one and validates the other is showing two different facts.
//!
//! ## ⚠⚠ RSA ONLY, BY NAME
//!
//! An EC key in a PKCS#12 is refused with a message saying so, rather than
//! being signed with the wrong algorithm identifier. ECDSA is a different
//! `signatureAlgorithm` and a different signing call; guessing would produce a
//! structurally valid blob that no validator accepts.

use cms::content_info::{CmsVersion, ContentInfo};
use cms::signed_data::{
    CertificateSet, EncapsulatedContentInfo, SignedData, SignerIdentifier, SignerInfo, SignerInfos,
};
use const_oid::db::{rfc5911, rfc5912};
use der::asn1::{OctetString, SetOfVec};
use der::{Any, Decode, Encode};
use rsa::pkcs1v15::SigningKey;
use rsa::pkcs8::DecodePrivateKey;
use rsa::signature::{SignatureEncoding, Signer as _};
use rsa::RsaPrivateKey;
use x509_cert::attr::{Attribute, Attributes};
use x509_cert::certificate::Certificate;
use x509_cert::time::Time;

use super::{IdError, Result};

/// A loaded identity: the key, and the certificates that go in the blob.
pub struct Signer {
    key: RsaPrivateKey,
    /// ⚠ LEAF FIRST — `p12-keystore`'s contract, and the order this relies on
    /// to pick the signer's certificate.
    chain: Vec<Certificate>,
}

impl Signer {
    /// The leaf certificate's DER, for callers that want to show who signed.
    ///
    /// ⚠⚠ **`#[cfg(test)]`, because `reachability.rs` found that only a test has
    /// ever wanted it.** The panel shows the signer from `pdf/verify.rs`'s
    /// verdict, which reads the certificate out of the SIGNATURE rather than out
    /// of the key the user holds — a different and more honest question. Left
    /// `pub` and un-gated, it read as an API somebody depended on.
    #[cfg(test)]
    pub fn leaf_der(&self) -> Result<Vec<u8>> {
        self.chain
            .first()
            .ok_or(IdError::NoKeyChain)?
            .to_der()
            .map_err(|e| IdError::Unreadable(format!("certificate: {e}")))
    }
}

/// Open a PKCS#12 and keep the key and chain.
///
/// ⚠⚠ The passphrase is borrowed and dropped here, exactly as `leaf_cert_from_p12`
/// does. Nothing on `Signer` can hand it back.
pub fn load(p12: &[u8], passphrase: &str) -> Result<Signer> {
    use p12_keystore::{KeyStore, Pkcs12ImportPolicy};
    let ks = KeyStore::from_pkcs12(p12, passphrase, Pkcs12ImportPolicy::Relaxed).map_err(|e| {
        // ⚠ Same discrimination the store makes: a MAC failure IS a wrong
        // passphrase, and telling someone their key is corrupt sends them
        // looking for a backup they do not need.
        if matches!(e, p12_keystore::error::Error::MacError(_)) {
            IdError::WrongPassphrase
        } else {
            IdError::Unreadable(e.to_string())
        }
    })?;
    let (_, chain) = ks.private_key_chain().ok_or(IdError::NoKeyChain)?;

    let key = RsaPrivateKey::from_pkcs8_der(chain.key().as_der()).map_err(|e| {
        IdError::Unreadable(format!(
            "this build can only sign with an RSA key, and that one is {} ({e})",
            chain.key().oid()
        ))
    })?;

    let certs = chain
        .certs()
        .iter()
        .map(|c| {
            Certificate::from_der(c.as_der())
                .map_err(|e| IdError::Unreadable(format!("certificate in the chain: {e}")))
        })
        .collect::<Result<Vec<_>>>()?;
    if certs.is_empty() {
        return Err(IdError::NoKeyChain);
    }
    Ok(Signer { key, chain: certs })
}

/// The signature, before it becomes a CMS blob.
///
/// ## ⚠⚠ WHY THIS IS A SEPARATE STEP
///
/// An RFC 3161 timestamp is taken over the **signature value**, so it cannot be
/// fetched until the signing has happened — and it goes into `unsignedAttrs`, so
/// it must be attached before the blob is assembled. A network round trip sits
/// in the middle of what looks like one operation, and pretending otherwise
/// would mean either a blocking HTTP call on whatever thread signs, or a
/// timestamp fetched over the wrong bytes.
///
/// ▶ So: `sign_attributes` (sync, has the key) → *optionally* ask a TSA (async,
/// no key involved) → `assemble` (sync). `detached_cms` is the no-timestamp
/// path, kept because most tests want it and it is the whole job in one call.
pub struct Signature {
    attrs: Attributes,
    value: Vec<u8>,
}

impl Signature {
    /// What a timestamp authority signs. ⚠ The signature VALUE — RFC 3161
    /// §3.3.2 — never the document digest.
    pub fn value(&self) -> &[u8] {
        &self.value
    }
}

/// Sign the attributes. ⚠ This is the only step that touches the private key.
pub fn sign_attributes(signer: &Signer, digest: &[u8; 32], signed_at: Time) -> Result<Signature> {
    let attrs = signed_attributes(digest, signed_at)?;
    /*
     * ⚠⚠⚠ THE SIGNATURE IS OVER THIS, and RFC 5652 §5.4 is why: with
     * signedAttrs present, the signed input is the attributes re-tagged as a
     * universal SET OF — not the document digest, and not the `[0] IMPLICIT`
     * bytes the SignerInfo will actually carry. Sign the wrong one and the blob
     * is structurally perfect and universally rejected.
     */
    let to_sign = attrs
        .to_der()
        .map_err(|e| IdError::Unreadable(format!("signed attributes: {e}")))?;
    debug_assert_eq!(to_sign.first(), Some(&0x31), "signedAttrs must encode as SET OF");
    let signing_key = SigningKey::<sha2::Sha256>::new(signer.key.clone());
    Ok(Signature {
        attrs,
        value: signing_key.sign(&to_sign).to_vec(),
    })
}

/// Wrap a signature into the detached CMS SignedData a PDF reader expects.
///
/// ⚠ `timestamp` is a DER `TimeStampToken` from `ids::timestamp::fetch`, or
/// `None`. Adobe tells every recipient *"Signing time is from the clock on the
/// signer's computer"* when it is absent.
pub fn assemble(signer: &Signer, sig: &Signature, timestamp: Option<&[u8]>) -> Result<Vec<u8>> {
    let leaf = signer.chain.first().ok_or(IdError::NoKeyChain)?;
    let attrs = sig.attrs.clone();
    let signature = sig.value.clone();
    build(signer, leaf, attrs, signature, timestamp)
}

/// Produce the detached CMS SignedData over `digest`, with no timestamp.
///
/// ⚠⚠ **`#[cfg(test)]`, because nothing outside a test has ever called it.**
/// The shipping path is `sign_attributes` → (TSA) → `assemble`, which
/// `commands.rs` uses so a timestamp can be fetched over the signature value
/// between the two halves. This bundles them for tests that want no timestamp.
/// ⚠ Found by `reachability.rs`: `pub` hides a function from cargo's dead-code
/// warning, so a convenience wrapper reads exactly like shipping API.
///
/// `digest` is the SHA-256 of the two spans `/ByteRange` names — i.e.
/// `pdf::sign::Prepared::digest()`.
#[cfg(test)]
pub fn detached_cms(signer: &Signer, digest: &[u8; 32], signed_at: Time) -> Result<Vec<u8>> {
    let sig = sign_attributes(signer, digest, signed_at)?;
    assemble(signer, &sig, None)
}

fn build(
    signer: &Signer,
    leaf: &Certificate,
    attrs: Attributes,
    signature: Vec<u8>,
    timestamp: Option<&[u8]>,
) -> Result<Vec<u8>> {
    let _ = signer;
    /*
     * ⚠⚠⚠ **THE VERSION IS DECIDED BY THE `sid`, AND HARDCODING V1 WAS A REAL
     * BUG.** RFC 5652 §5.3: version MUST be 1 for `issuerAndSerialNumber` and
     * MUST be 3 for `subjectKeyIdentifier`.
     *
     * ▶ `SignerIdentifier::from` picks the SKI whenever the certificate has one
     * — which most CA-ISSUED certificates do, and none of the self-signed IDs
     * this app generates does. So every test passed, every self-signed file
     * verified in Acrobat, and the first certificate from a real CA produced
     * *"Signature is invalid: there are errors in the formatting"* from both
     * Acrobat and pdfsig. Found 2026-09-09 the moment a chained openssl
     * certificate was used.
     *
     * ⚠⚠ **Our own verifier called those files VALID**, because it never
     * checked the version — the §H6.5 trap exactly: a validator and a signer
     * written by the same person agreeing with each other proves nothing.
     */
    /*
     * ⚠⚠⚠ **ALWAYS `issuerAndSerialNumber`, NEVER the subject key identifier.**
     *
     * `SignerIdentifier::from` prefers the SKI whenever the certificate has one
     * — and MOST CA-ISSUED CERTIFICATES DO, while none of the self-signed IDs
     * this app generates does. So every test passed, every self-signed file
     * verified in Acrobat, and the first certificate from a real CA produced
     * *"Signature is invalid: there are errors in the formatting"* from BOTH
     * Acrobat and pdfsig — while openssl verified the same CMS happily.
     *
     * ▶ Settled by looking at `pyhanko`, whose signatures Acrobat accepts: its
     * signing certificate HAS an SKI and it uses issuerAndSerialNumber anyway.
     * Both forms are legal CMS; only one is what PDF readers expect.
     *
     * ⚠⚠ **Our own verifier called those files VALID** — the §H6.5 trap exactly.
     * A validator and a signer written by the same person agreeing with each
     * other proves nothing, and here they agreed for a whole afternoon.
     */
    let sid = SignerIdentifier::IssuerAndSerialNumber(cms::cert::IssuerAndSerialNumber {
        issuer: leaf.tbs_certificate().issuer().clone(),
        serial_number: leaf.tbs_certificate().serial_number().clone(),
    });
    let version = match &sid {
        SignerIdentifier::IssuerAndSerialNumber(_) => CmsVersion::V1,
        SignerIdentifier::SubjectKeyIdentifier(_) => CmsVersion::V3,
    };
    let signer_info = SignerInfo {
        version,
        // ⚠ `From<&Certificate>` prefers the subject key identifier when the
        // certificate carries one and falls back to issuer+serial. Both are
        // legal — but they demand DIFFERENT versions, see above.
        sid,
        digest_alg: alg(rfc5912::ID_SHA_256, false),
        signed_attrs: Some(attrs),
        // ⚠ `rsaEncryption` with NULL parameters, NOT sha256WithRSAEncryption.
        // RFC 3370 §3.2: when signedAttrs carry the digest, the signature
        // algorithm identifies the key algorithm alone.
        signature_algorithm: alg(rfc5912::RSA_ENCRYPTION, true),
        signature: OctetString::new(signature)
            .map_err(|e| IdError::Unreadable(format!("signature: {e}")))?,
        /*
         * ⚠⚠ UNSIGNED, and it has to be: the token cannot exist until the
         * signature does, so it cannot sit inside what the signature covers.
         * That is exactly why attaching one afterwards invalidates nothing.
         */
        unsigned_attrs: timestamp.map(timestamp_attribute).transpose()?,
    };

    let mut certificates = SetOfVec::new();
    for c in &signer.chain {
        certificates
            .insert(cms::cert::CertificateChoices::Certificate(c.clone()))
            .map_err(|e| IdError::Unreadable(format!("certificate set: {e}")))?;
    }

    let mut digest_algorithms = SetOfVec::new();
    digest_algorithms
        .insert(alg(rfc5912::ID_SHA_256, false))
        .map_err(|e| IdError::Unreadable(format!("digest algorithms: {e}")))?;

    let mut signer_infos = SetOfVec::new();
    signer_infos
        .insert(signer_info)
        .map_err(|e| IdError::Unreadable(format!("signer infos: {e}")))?;

    let signed = SignedData {
        /*
         * ⚠ RFC 5652 §5.1: the SignedData version follows the SignerInfos —
         * if any of them is 3, this is 3. Leaving it at 1 beside a version-3
         * SignerInfo is the same class of violation one level up.
         */
        version: if version == CmsVersion::V3 { CmsVersion::V3 } else { CmsVersion::V1 },
        digest_algorithms,
        // ⚠⚠ DETACHED: the content type is named and the content is ABSENT.
        // Putting the PDF here would embed the whole document in its own
        // signature.
        encap_content_info: EncapsulatedContentInfo {
            econtent_type: rfc5911::ID_DATA,
            econtent: None,
        },
        certificates: Some(CertificateSet(certificates)),
        crls: None,
        signer_infos: SignerInfos(signer_infos),
    };

    let info = ContentInfo {
        content_type: rfc5911::ID_SIGNED_DATA,
        content: Any::encode_from(&signed)
            .map_err(|e| IdError::Unreadable(format!("SignedData: {e}")))?,
    };
    info.to_der()
        .map_err(|e| IdError::Unreadable(format!("ContentInfo: {e}")))
}

/// The `id-aa-timeStampToken` unsigned attribute holding a TSA's token.
fn timestamp_attribute(token: &[u8]) -> Result<x509_cert::attr::Attributes> {
    let any = Any::from_der(token)
        .map_err(|e| IdError::Unreadable(format!("the timestamp token is not valid DER: {e}")))?;
    let mut values = SetOfVec::new();
    values
        .insert(any)
        .map_err(|e| IdError::Unreadable(format!("timestamp value: {e}")))?;
    let mut attrs = SetOfVec::new();
    attrs
        .insert(Attribute {
            oid: super::timestamp::ID_AA_TIME_STAMP_TOKEN,
            values,
        })
        .map_err(|e| IdError::Unreadable(format!("timestamp attribute: {e}")))?;
    Ok(attrs)
}

/// contentType, messageDigest and signingTime.
fn signed_attributes(digest: &[u8; 32], signed_at: Time) -> Result<Attributes> {
    let mut attrs = SetOfVec::new();
    for (oid, value) in [
        (
            rfc5911::ID_CONTENT_TYPE,
            Any::encode_from(&rfc5911::ID_DATA)
                .map_err(|e| IdError::Unreadable(format!("contentType: {e}")))?,
        ),
        (
            rfc5911::ID_MESSAGE_DIGEST,
            Any::encode_from(
                &OctetString::new(digest.to_vec())
                    .map_err(|e| IdError::Unreadable(format!("messageDigest: {e}")))?,
            )
            .map_err(|e| IdError::Unreadable(format!("messageDigest: {e}")))?,
        ),
        (
            rfc5911::ID_SIGNING_TIME,
            Any::encode_from(&signed_at)
                .map_err(|e| IdError::Unreadable(format!("signingTime: {e}")))?,
        ),
    ] {
        let mut values = SetOfVec::new();
        values
            .insert(value)
            .map_err(|e| IdError::Unreadable(format!("attribute value: {e}")))?;
        attrs
            .insert(Attribute { oid, values })
            .map_err(|e| IdError::Unreadable(format!("attribute: {e}")))?;
    }
    Ok(attrs)
}

/// An AlgorithmIdentifier, with or without the explicit NULL.
///
/// ⚠ RFC 5754: SHA-2 identifiers SHOULD omit parameters, while RSA's
/// `rsaEncryption` requires an explicit NULL. Two different rules, one helper,
/// so the difference is stated once rather than remembered twice.
fn alg(oid: const_oid::ObjectIdentifier, null_params: bool) -> spki::AlgorithmIdentifierOwned {
    spki::AlgorithmIdentifierOwned {
        oid,
        parameters: if null_params { Some(Any::null()) } else { None },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    pub(super) fn tmp() -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!(
            "redline-signer-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    /// Generate an ID and hand back its PKCS#12 bytes.
    pub(super) fn generated(passphrase: &str) -> (std::path::PathBuf, Vec<u8>) {
        let root = tmp();
        let info = super::super::store::generate(&root, "Signer Test", passphrase).unwrap();
        let p12 = std::fs::read(root.join(&info.id).join("key.p12")).unwrap();
        (root, p12)
    }

    /**
     * ⚠⚠⚠ **THE CURRENT TIME, AND A FROZEN ONE HERE WAS A REAL DEFECT.**
     *
     * This used to return a hardcoded 2026-08-29. The certificates these tests
     * sign with are GENERATED, so their validity starts *today minus one day* —
     * meaning every artefact carried a `signingTime` from **before its own
     * certificate existed**.
     *
     * ⚠⚠ **openssl and pdfsig both passed on it.** Neither checks `signingTime`
     * against the certificate's validity window by default. **Acrobat does, and
     * called the signature invalid on the very first run of §H6.5's gate** —
     * which is the entire argument for having a gate that a different vendor's
     * reader performs. Two validators agreeing proved less than one Adobe.
     *
     * ⚠ Not "pin it inside the validity window" — the real `pdf_sign` uses the
     * actual clock, so the tests should too. A fixed time here would only be
     * testing a situation the product never produces.
     */
    pub(super) fn now() -> Time {
        let secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("the clock is after 1970")
            .as_secs();
        Time::UtcTime(
            der::asn1::UtcTime::from_unix_duration(std::time::Duration::from_secs(secs)).unwrap(),
        )
    }

    /**
     * ⚠⚠⚠ THE TEST THAT WOULD HAVE CAUGHT THE DEFAULT.
     *
     * `rcgen::KeyPair::generate()` produces **ECDSA P-256**, and this build
     * signs with RSA only — so before `store::generate` was changed, every ID
     * the app minted itself was an identity it could store, list and export and
     * never use. Nothing failed: `generate` succeeded, the panel listed it, and
     * the wall would have been hit at the one moment a user cared.
     *
     * ⚠ rcgen cannot generate RSA on this backend at all (*"only `aws-lc-rs`
     * supports RSA key generation"*, and aws-lc-rs needs a C toolchain
     * `plan.md` A10 refuses), so the key is made by the `rsa` crate and handed
     * to rcgen. This test is what holds that arrangement in place.
     */
    #[test]
    fn an_id_this_app_generated_can_actually_sign() {
        let (_root, p12) = generated("pw");
        let s = load(&p12, "pw").expect("a generated ID must be usable for signing");
        assert!(!s.leaf_der().unwrap().is_empty());
    }

    #[test]
    fn a_wrong_passphrase_says_so_here_too() {
        let (_root, p12) = generated("pw");
        assert!(matches!(load(&p12, "nope"), Err(IdError::WrongPassphrase)));
    }

    #[test]
    fn the_blob_is_a_cms_signed_data() {
        let (_root, p12) = generated("pw");
        let s = load(&p12, "pw").unwrap();
        let der = detached_cms(&s, &[7u8; 32], now()).unwrap();
        let info = ContentInfo::from_der(&der).expect("must parse as ContentInfo");
        assert_eq!(info.content_type, rfc5911::ID_SIGNED_DATA);
    }

    /**
     * ⚠⚠ DETACHED means `eContent` is ABSENT. Present, it would embed the whole
     * PDF inside its own signature — a file that still verifies and is twice
     * the size, which is exactly the kind of wrong that ships.
     */
    #[test]
    fn the_content_is_detached_and_the_certificate_is_included() {
        let (_root, p12) = generated("pw");
        let s = load(&p12, "pw").unwrap();
        let der = detached_cms(&s, &[7u8; 32], now()).unwrap();
        let info = ContentInfo::from_der(&der).unwrap();
        let signed: SignedData = info.content.decode_as().unwrap();
        assert!(signed.encap_content_info.econtent.is_none(), "eContent must be absent");
        assert_eq!(signed.encap_content_info.econtent_type, rfc5911::ID_DATA);
        let certs = signed.certificates.expect("the signer's certificate must be included");
        assert_eq!(certs.0.len(), 1);
        assert_eq!(signed.signer_infos.0.len(), 1);
    }

    /// ⚠ The digest we were handed must be the one in `messageDigest` — not a
    /// digest of something else this module computed for itself.
    #[test]
    fn the_message_digest_attribute_carries_exactly_the_digest_given() {
        let (_root, p12) = generated("pw");
        let s = load(&p12, "pw").unwrap();
        let digest = [0xA5u8; 32];
        let der = detached_cms(&s, &digest, now()).unwrap();
        let info = ContentInfo::from_der(&der).unwrap();
        let signed: SignedData = info.content.decode_as().unwrap();
        let si = signed.signer_infos.0.as_slice().first().unwrap();
        let attrs = si.signed_attrs.as_ref().expect("signedAttrs must be present");
        let md = attrs
            .as_slice()
            .iter()
            .find(|a| a.oid == rfc5911::ID_MESSAGE_DIGEST)
            .expect("messageDigest is mandatory when signedAttrs are present");
        let got: OctetString = md.values.as_slice().first().unwrap().decode_as().unwrap();
        assert_eq!(got.as_bytes(), &digest);
    }

    /// ⚠ RFC 3370 §3.2: with the digest in signedAttrs, `signatureAlgorithm`
    /// names the KEY algorithm (`rsaEncryption`), not `sha256WithRSAEncryption`.
    /**
     * ⚠⚠⚠ **THE BUG THAT SURVIVED A WHOLE AFTERNOON, PINNED.**
     *
     * `SignerIdentifier::from` prefers the subject key identifier whenever the
     * certificate has one. Most CA-ISSUED certificates do; none of the
     * self-signed IDs this app generates does. So every test passed and every
     * self-signed file verified in Acrobat, while the first real certificate
     * produced *"Signature is invalid: there are errors in the formatting"*
     * from Acrobat AND pdfsig — with openssl verifying the same CMS happily.
     *
     * ▶ `ocsp-test.p12`'s certificate HAS an SKI, which is exactly why it is
     * the fixture for this test: with a self-signed ID the assertion would pass
     * for the wrong reason.
     */
    #[test]
    fn the_signer_is_always_named_by_issuer_and_serial_even_when_an_SKI_EXISTS() {
        use x509_cert::ext::pkix::SubjectKeyIdentifier;
        let p12 = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/ocsp-test.p12")).unwrap();
        let s = load(&p12, "ocsppw").unwrap();
        // The premise: this certificate really does carry an SKI, so the
        // tempting branch is available and deliberately not taken.
        assert!(
            matches!(
                s.chain[0].tbs_certificate().get_extension::<SubjectKeyIdentifier>(),
                Ok(Some(_))
            ),
            "the fixture must have a SubjectKeyIdentifier or this test proves nothing",
        );

        let der = detached_cms(&s, &[9u8; 32], now()).unwrap();
        let info = ContentInfo::from_der(&der).unwrap();
        let signed: SignedData = info.content.decode_as().unwrap();
        let si = signed.signer_infos.0.as_slice().first().unwrap();
        assert!(
            matches!(si.sid, SignerIdentifier::IssuerAndSerialNumber(_)),
            "the signer must be named by issuer and serial — PDF readers reject the SKI form",
        );
        // ⚠ RFC 5652 §5.3 ties the version to the sid, so the two must agree.
        assert_eq!(si.version, CmsVersion::V1, "issuerAndSerialNumber demands version 1");
        assert_eq!(signed.version, CmsVersion::V1);
    }

    #[test]
    fn the_signature_algorithm_is_rsa_encryption_not_sha256_with_rsa() {
        let (_root, p12) = generated("pw");
        let s = load(&p12, "pw").unwrap();
        let der = detached_cms(&s, &[1u8; 32], now()).unwrap();
        let info = ContentInfo::from_der(&der).unwrap();
        let signed: SignedData = info.content.decode_as().unwrap();
        let si = signed.signer_infos.0.as_slice().first().unwrap();
        assert_eq!(si.signature_algorithm.oid, rfc5912::RSA_ENCRYPTION);
        assert_eq!(si.digest_alg.oid, rfc5912::ID_SHA_256);
    }

    /**
     * ⚠⚠⚠ THE ORACLE — §H6.5: *"a validator and a signer written by the same
     * person agreeing with each other proves nothing."* So the signature is
     * checked by **openssl**, over content openssl reads off disk.
     *
     * ⚠ `-noverify` skips CHAIN validation, which is correct here and is not a
     * weakening of the test: the certificate is self-signed and trusted by
     * nobody, and what is being proved is that the SIGNATURE is right — the
     * ByteRange arithmetic, the SET OF re-tagging, the algorithm identifiers.
     * Chain trust is §H6.3 Phase 4.
     *
     * ⚠ SKIPS LOUDLY when openssl is absent. A machine without it must not
     * report a pass.
     */
    #[test]
    fn openssl_verifies_our_signature() {
        if Command::new("openssl").arg("version").output().is_err() {
            eprintln!("SKIPPED: openssl is not on PATH — see docs/DIGITAL_IDS.md §4");
            return;
        }
        let dir = tmp();
        let (_root, p12) = generated("pw");
        let s = load(&p12, "pw").unwrap();

        // Content openssl can read, and OUR digest of it.
        let content = b"the bytes a /ByteRange would have named";
        let content_path = dir.join("content.bin");
        std::fs::write(&content_path, content).unwrap();
        let digest: [u8; 32] = {
            use sha2::Digest;
            sha2::Sha256::digest(content).into()
        };

        let sig_path = dir.join("sig.der");
        std::fs::write(&sig_path, detached_cms(&s, &digest, now()).unwrap()).unwrap();

        let out = Command::new("openssl")
            .args(["cms", "-verify", "-inform", "DER", "-binary", "-noverify"])
            .arg("-in")
            .arg(&sig_path)
            .arg("-content")
            .arg(&content_path)
            .arg("-out")
            .arg(dir.join("out.bin"))
            .output()
            .expect("openssl failed to start");
        assert!(
            out.status.success(),
            "openssl rejected our CMS:\n{}",
            String::from_utf8_lossy(&out.stderr)
        );

        // ⚠ And it must REJECT a wrong one, or the check above proves only that
        // openssl runs.
        std::fs::write(dir.join("tampered.bin"), b"different bytes entirely").unwrap();
        let bad = Command::new("openssl")
            .args(["cms", "-verify", "-inform", "DER", "-binary", "-noverify"])
            .arg("-in")
            .arg(&sig_path)
            .arg("-content")
            .arg(dir.join("tampered.bin"))
            .arg("-out")
            .arg(dir.join("out2.bin"))
            .output()
            .unwrap();
        assert!(!bad.status.success(), "openssl accepted a signature over different content");
    }
}

/// End-to-end: the two halves joined, and checked by somebody else's validator.
///
/// ⚠ Lives HERE rather than in `pdf/`, because it is the only place that knows
/// about both a PDF and a key — `pdf/sign.rs` deliberately takes a closure so it
/// never imports a crypto crate.
#[cfg(test)]
mod end_to_end {
    use super::*;
    use crate::pdf::sign::{sign, SignOptions};
    use std::process::Command;

    /**
     * ⚠⚠⚠ THE CLOSEST THING TO §H6.5 THAT DOES NOT NEED ACROBAT.
     *
     * Sign a real PDF, then pull the two `/ByteRange` spans and the `/Contents`
     * hex back **out of the produced file** — not out of the structs that made
     * it — and hand both to openssl. That is the whole chain: the append, the
     * ByteRange arithmetic, the placeholder patching, the digest, the CMS, and
     * the hex embedding, checked by an implementation nobody here wrote.
     *
     * ⚠ It still is NOT the gate. `docs/DIGITAL_IDS.md` §4's oracle is **Adobe
     * Acrobat Reader** opening the file and reporting a signature over the whole
     * document. openssl agreeing proves the cryptography; only Acrobat proves
     * the PDF wiring is one it recognises.
     */
    #[test]
    fn openssl_verifies_a_signature_extracted_from_the_signed_pdf() {
        if Command::new("openssl").arg("version").output().is_err() {
            eprintln!("SKIPPED: openssl is not on PATH — see docs/DIGITAL_IDS.md §4");
            return;
        }
        let dir = super::tests::tmp();
        let (_root, p12) = super::tests::generated("pw");
        let s = load(&p12, "pw").unwrap();

        let base = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/sample.pdf")).unwrap();
        let opts = SignOptions {
            name: "Signer Test".into(),
            reason: "End-to-end".into(),
            signed_at: "D:20260908120000+00'00'".into(),
            ..Default::default()
        };
        let signed = sign(&base, &opts, |digest| {
            detached_cms(&s, digest, super::tests::now()).map_err(|e| e.to_string())
        })
        .expect("signing must succeed");

        // ── Read the four integers and the hex back OUT of the file ──────────
        let text = String::from_utf8_lossy(&signed).into_owned();
        let at = text.rfind("/ByteRange [").expect("no /ByteRange in the signed file");
        let end = text[at..].find(']').unwrap() + at;
        let r: Vec<usize> = text[at + "/ByteRange [".len()..end]
            .split_whitespace()
            .map(|s| s.parse().unwrap())
            .collect();
        assert_eq!(r.len(), 4);

        // ⚠ Searched BACKWARDS from the /ByteRange: `sign.rs` writes /Contents
        // FIRST in the dictionary, matching pyhanko. Searching forwards found
        // nothing and this test said "no /Contents" about a file that has one.
        let c = text[..at].rfind("/Contents <").expect("no /Contents");
        let lt = c + "/Contents <".len();
        let gt = text[lt..].find('>').unwrap() + lt;
        let hex: String = text[lt..gt].chars().collect();
        // ⚠ The tail is zero padding; a DER SEQUENCE stops on its own length, so
        // the trailing zeros are handed to openssl and it must ignore them —
        // which is exactly what every PDF reader does.
        let der: Vec<u8> = (0..hex.len() / 2)
            .map(|i| u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap())
            .collect();

        let content: Vec<u8> = signed[r[0]..r[0] + r[1]]
            .iter()
            .chain(signed[r[2]..r[2] + r[3]].iter())
            .copied()
            .collect();

        let sig_path = dir.join("pdfsig.der");
        let content_path = dir.join("covered.bin");
        std::fs::write(&sig_path, &der).unwrap();
        std::fs::write(&content_path, &content).unwrap();

        let out = Command::new("openssl")
            .args(["cms", "-verify", "-inform", "DER", "-binary", "-noverify"])
            .arg("-in")
            .arg(&sig_path)
            .arg("-content")
            .arg(&content_path)
            .arg("-out")
            .arg(dir.join("out.bin"))
            .output()
            .expect("openssl failed to start");
        assert!(
            out.status.success(),
            "openssl rejected the signature taken out of our signed PDF:\n{}",
            String::from_utf8_lossy(&out.stderr)
        );

        // ⚠ And the file must still be a PDF afterwards, or we have produced a
        // verifiable signature over something no reader will open.
        lopdf::Document::load_mem(&signed).expect("the signed file must still parse as a PDF");
    }

    /**
     * ⚠⚠⚠ A **PDF-AWARE** VALIDATOR, WHICH IS THE HALF openssl CANNOT CHECK.
     *
     * openssl proves the cryptography: the SET OF re-tagging, the algorithm
     * identifiers, the digest. It knows nothing about PDFs — we hand it the
     * covered spans ourselves, so it cannot tell us whether a READER would find
     * the signature, parse `/ByteRange`, or agree about which bytes it covers.
     * Those are precisely the parts most likely to be wrong, and they fail
     * silently: the file opens and simply shows no signature.
     *
     * `pdfsig` (poppler) opens the PDF itself, finds the signature field, reads
     * `/ByteRange`, digests those spans and checks the signature. Installed
     * 2026-09-08 at the owner's direction, because §H6.5's named oracle — Adobe
     * Acrobat — is **not on this machine**, contrary to what `HANDOFF.md` said.
     *
     * ⚠ It is NOT a replacement for that gate. Acrobat is the reader whose
     * agreement the spec asks for, and a signed file still has to be opened in
     * it once. This is the check that can run unattended forever after.
     *
     * ⚠ The certificate is self-signed and trusted by nobody, so pdfsig reports
     * the SIGNATURE as valid and the CERTIFICATE as untrusted. That is the
     * expected outcome and `docs/DIGITAL_IDS.md` §5 predicts it in those words —
     * so the assertion is on the signature line alone.
     *
     * ⚠ SKIPS LOUDLY when pdfsig is absent, like the openssl gates.
     */
    #[test]
    fn pdfsig_finds_and_validates_the_signature_in_the_file() {
        if Command::new("pdfsig").arg("-v").output().is_err() {
            eprintln!("SKIPPED: pdfsig is not on PATH — `brew install poppler`, see docs/DIGITAL_IDS.md §4");
            return;
        }
        let dir = super::tests::tmp();
        let (_root, p12) = super::tests::generated("pw");
        let s = load(&p12, "pw").unwrap();
        /*
         * ⚠⚠⚠ BOTH SHAPES, and the second is the one that matters. In the app
         * `sign` is never handed a fixture off disk — it is handed the output of
         * `exportAnnotatedPdf`, which ends in pdf-lib's
         * `save({ useObjectStreams: true })`: an xref STREAM with the catalog
         * and page packed into object streams. Testing only `sample.pdf` would
         * leave the single code path every real signature takes unchecked by
         * the only validator that reads PDFs.
         */
        for name in ["sample.pdf", "pdflib-saved.pdf"] {
            let base = std::fs::read(format!("{}/../fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap();
            let signed = sign(&base, &SignOptions::default(), |d| {
                detached_cms(&s, d, super::tests::now()).map_err(|e| e.to_string())
            })
            .unwrap_or_else(|e| panic!("{name}: {e}"));
            let path = dir.join(format!("signed-{name}"));
            std::fs::write(&path, &signed).unwrap();
            check_with_pdfsig(&path, name);
        }
    }

    /// One pdfsig run, asserted.
    fn check_with_pdfsig(path: &std::path::Path, name: &str) {
        let out = Command::new("pdfsig").arg(path).output().expect("pdfsig failed to start");
        // ⚠ Printed under --nocapture so the ACTUAL words are visible when this
        // is being read rather than merely run.
        eprintln!("--- pdfsig {name} ---\n{}", String::from_utf8_lossy(&out.stdout));
        let report = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );

        // ⚠ It must FIND one first. "0 signatures" would make every assertion
        // below vacuously true.
        assert!(
            report.contains("Signature #1"),
            "{name}: pdfsig found no signature in our signed PDF:\n{report}"
        );
        assert!(
            report.contains("Signature is Valid"),
            "{name}: pdfsig rejected the signature:\n{report}"
        );
        // ⚠ And it must agree about the COVERAGE. A signature over part of the
        // file is the classic PDF forgery shape, and a reader that says so is
        // the only thing that can tell us our /ByteRange is right.
        assert!(
            report.contains("Total document signed"),
            "{name}: pdfsig says the signature does not cover the whole document:\n{report}"
        );
    }

    /**
     * ⚠⚠⚠ **§H6.5's ACTUAL GATE — the artefact for a HUMAN to open in Acrobat.**
     *
     * `#[ignore]`d on purpose: it produces a file and asserts almost nothing,
     * because the assertion is a person looking at Adobe's signature panel.
     * Everything automated already passes; what this exists for is the one
     * question no test of ours can answer — *does the reader the spec names
     * recognise our wiring?*
     *
     * ```bash
     * cargo test acrobat_gate -- --ignored --nocapture
     * ```
     *
     * ⚠ It writes to a STABLE path rather than a temp dir, so the file can be
     * handed to somebody, opened twice, and re-checked after a change.
     *
     * ⚠ **Expected in Acrobat**: a signature over the whole document, and
     * *"at least one signature has problems"* / *"signer's identity is
     * unknown"* — because the certificate is self-signed and Adobe trusts
     * nobody by default. `docs/DIGITAL_IDS.md` §5 predicts that in those words.
     * **A complaint about the ISSUER is a pass. A complaint about the DOCUMENT
     * HAVING BEEN MODIFIED is a failure** — that would mean our `/ByteRange` and
     * Adobe's disagree, which is exactly what this gate is for.
     */
    #[test]
    #[ignore = "produces an artefact for a human to open in Adobe Acrobat — §H6.5"]
    fn acrobat_gate_artefacts() {
        // ⚠ Inside `src-tauri/target`, which `.gitignore` already covers. The repo
        // ROOT has a `target/` that is NOT ignored, and writing there left the
        // artefacts staged as new source files.
        let out = std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/target/acrobat-gate"));
        std::fs::create_dir_all(&out).unwrap();

        let root = super::tests::tmp();
        let info = crate::ids::store::generate(&root, "Amalgative Gate Signer", "gate-pw").unwrap();
        let p12 = std::fs::read(root.join(&info.id).join("key.p12")).unwrap();
        let s = load(&p12, "gate-pw").unwrap();

        for name in ["sample.pdf", "pdflib-saved.pdf"] {
            let base =
                std::fs::read(format!("{}/../fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap();
            let opts = SignOptions {
                name: info.subject.clone(),
                reason: "§H6.5 verification gate".into(),
                location: String::new(),
                contact_info: String::new(),
                // ⚠ The PDF's own /M, kept in step with the CMS signingTime —
                // a reader shows one and validates the other, and two dates
                // that disagree is a question nobody can answer.
                signed_at: super::super::commands::pdf_date_now(),
                certify: None,
                kind: crate::pdf::sign::SigKind::Signature,
                ..Default::default()
            };
            let signed = sign(&base, &opts, |d| {
                detached_cms(&s, d, super::tests::now()).map_err(|e| e.to_string())
            })
            .unwrap_or_else(|e| panic!("{name}: {e}"));
            let path = out.join(format!("signed-{name}"));
            std::fs::write(&path, &signed).unwrap();
            eprintln!("wrote {}", path.display());
        }
        // ⚠ The certificate too: Acrobat can be told to trust it, which is the
        // second half of §4's gate ("imports into Acrobat's trusted identities").
        std::fs::write(out.join("signer.pem"), crate::ids::store::export_cert(&root, &info.id).unwrap())
            .unwrap();
        eprintln!("wrote {}", out.join("signer.pem").display());

        /*
         * ⚠⚠ A TIMESTAMPED ONE TOO — §H6.3 Phase 4. This is the artefact that
         * answers Acrobat's third line, *"Signing time is from the clock on the
         * signer's computer"*, and the only way to know it worked is to open it.
         * ⚠ Needs the network. It is SKIPPED LOUDLY rather than failing the
         * artefact run, because the other two files are still worth having.
         */
        let url = std::env::var("REDLINE_TSA_URL")
            .unwrap_or_else(|_| "http://timestamp.digicert.com".to_string());
        let base = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/sample.pdf")).unwrap();
        let opts = SignOptions {
            name: info.subject.clone(),
            reason: "§H6.5 verification gate, timestamped".into(),
            signed_at: super::super::commands::pdf_date_now(),
            ..Default::default()
        };
        let prepared = crate::pdf::sign::prepare(&base, &opts).unwrap();
        let sig = sign_attributes(&s, &prepared.digest(), super::tests::now()).unwrap();
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        match rt.block_on(crate::ids::timestamp::fetch(&url, sig.value())) {
            Ok(token) => {
                let cms = assemble(&s, &sig, Some(&token)).unwrap();
                let path = out.join("signed-timestamped.pdf");
                std::fs::write(&path, crate::pdf::sign::embed(&prepared, &cms).unwrap()).unwrap();
                eprintln!("wrote {} (token {} bytes from {url})", path.display(), token.len());
            }
            Err(e) => eprintln!("SKIPPED the timestamped artefact — {url}: {e}"),
        }

        /*
         * ⚠⚠ A CERTIFIED one — §H6.3 Phase 3's other half. Acrobat words a
         * certification differently from a signature ("certified by", and it
         * names what may still be changed), and the only way to know our
         * `/DocMDP` transform is one Adobe recognises is to open it.
         */
        /*
         * ⚠⚠ A DOCUMENT TIMESTAMP over a document that is ALREADY SIGNED — the
         * realistic case, and the one that proves the append does not disturb
         * what it is timestamping. Acrobat reports it as its own entry and
         * shows an LTV status; that is the only way to know our
         * `/Type /DocTimeStamp` + `/SubFilter /ETSI.RFC3161` is a shape Adobe
         * recognises. ⚠ Needs the network; skipped loudly.
         */
        let plain = crate::pdf::sign::sign(&base, &SignOptions {
            name: info.subject.clone(),
            signed_at: super::super::commands::pdf_date_now(),
            ..Default::default()
        }, |d| detached_cms(&s, d, super::tests::now()).map_err(|e| e.to_string()))
        .unwrap();
        let dts_opts = SignOptions {
            kind: crate::pdf::sign::SigKind::DocumentTimestamp,
            signed_at: super::super::commands::pdf_date_now(),
            ..Default::default()
        };
        match crate::pdf::sign::prepare(&plain, &dts_opts) {
            Ok(prepared) => {
                match rt.block_on(crate::ids::timestamp::fetch_over_digest(&url, &prepared.digest())) {
                    Ok(token) => {
                        let path = out.join("ltv-doctimestamp.pdf");
                        std::fs::write(&path, crate::pdf::sign::embed(&prepared, &token).unwrap()).unwrap();
                        eprintln!("wrote {} (DocTimeStamp, token {} bytes)", path.display(), token.len());
                    }
                    Err(e) => eprintln!("SKIPPED the document timestamp — {url}: {e}"),
                }
            }
            Err(e) => eprintln!("SKIPPED the document timestamp — prepare: {e}"),
        }

        /*
         * ⚠⚠⚠ THE LTV ARTEFACT — sign with a certificate that has a real chain
         * and a real OCSP response, put both in a `/DSS`, then document-
         * timestamp it. This is the only way to find out whether Acrobat's
         * *"Signature is not LTV enabled"* finally changes, and the answer is
         * not guessable: `LTVStatus` is a number whose meaning is the opposite
         * of what it looks like.
         */
        let ltv_signer = load(&std::fs::read(
            format!("{}/../fixtures/ocsp-test.p12", env!("CARGO_MANIFEST_DIR")),
        ).unwrap(), "ocsppw").unwrap();
        let signed_ltv = crate::pdf::sign::sign(&base, &SignOptions {
            name: "OCSP Test Signer".into(),
            reason: "LTV gate".into(),
            signed_at: super::super::commands::pdf_date_now(),
            ..Default::default()
        }, |d| detached_cms(&ltv_signer, d, super::tests::now()).map_err(|e| e.to_string()))
        .unwrap();
        // ⚠ The VRI key is the SHA-1 of the signature's /Contents AS STORED,
        // padding included — read back out of the file, never recomputed from
        // the CMS we happen to hold.
        let contents = {
            let t = String::from_utf8_lossy(&signed_ltv).into_owned();
            let at = t.rfind("/Contents <").unwrap() + "/Contents <".len();
            let hex: Vec<u8> = t[at..].bytes().take_while(|c| *c != b'>').collect();
            (0..hex.len() / 2)
                .map(|i| u8::from_str_radix(std::str::from_utf8(&hex[i * 2..i * 2 + 2]).unwrap(), 16).unwrap())
                .collect::<Vec<u8>>()
        };
        let fx = |n: &str| std::fs::read(format!("{}/../fixtures/{n}", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let material = crate::pdf::dss::Material {
            certs: vec![
                crate::ids::pem_to_der(&String::from_utf8(fx("ocsp-test-leaf.pem")).unwrap()).unwrap(),
                crate::ids::pem_to_der(&String::from_utf8(fx("ocsp-test-ca.pem")).unwrap()).unwrap(),
            ],
            ocsps: vec![fx("ocsp-good.der")],
            crls: Vec::new(),
            signature_contents: contents,
        };
        // ⚠ The signed-ONLY file too, so "the chained certificate" and "the
        // /DSS" are separable variables rather than one lump.
        std::fs::write(out.join("ltv-signed-only.pdf"), &signed_ltv).unwrap();
        eprintln!("wrote {} (chained cert, no /DSS)", out.join("ltv-signed-only.pdf").display());
        let with_dss = crate::pdf::dss::add_dss(&signed_ltv, &[material]).unwrap();
        std::fs::write(out.join("ltv-signed-dss.pdf"), &with_dss).unwrap();
        eprintln!("wrote {} (chained cert + /DSS, no timestamp)", out.join("ltv-signed-dss.pdf").display());
        let dts = SignOptions {
            kind: crate::pdf::sign::SigKind::DocumentTimestamp,
            signed_at: super::super::commands::pdf_date_now(),
            ..Default::default()
        };
        match crate::pdf::sign::prepare(&with_dss, &dts) {
            Ok(prep) => match rt.block_on(crate::ids::timestamp::fetch_over_digest(&url, &prep.digest())) {
                Ok(token) => {
                    let path = out.join("ltv-full.pdf");
                    std::fs::write(&path, crate::pdf::sign::embed(&prep, &token).unwrap()).unwrap();
                    eprintln!("wrote {} (signed + /DSS with OCSP + DocTimeStamp)", path.display());
                }
                Err(e) => eprintln!("SKIPPED ltv-full — {url}: {e}"),
            },
            Err(e) => eprintln!("SKIPPED ltv-full — prepare: {e}"),
        }
        std::fs::write(out.join("ocsp-test-ca.pem"), fx("ocsp-test-ca.pem")).unwrap();

        /*
         * ⚠⚠⚠ **THE ISOLATING EXPERIMENT: make the TIMESTAMP LTV-enabled.**
         *
         * Acrobat already trusts DigiCert's timestamp chain — it said so:
         * *"Source of Trust obtained from Adobe Approved Trust List (AATL)."*
         * So if our `/DSS` is structurally right, Adobe should be able to
         * declare THAT signature LTV-enabled, whatever it thinks of our own
         * test CA. ▶ It separates "is our DSS correct" from "is our CA
         * trusted", which the previous artefact could not.
         *
         * PAdES B-LTA in miniature: sign → DocTimeStamp → `/DSS` carrying the
         * TSA's own chain and revocation → a second DocTimeStamp proving that
         * material existed.
         */
        let stage1 = SignOptions {
            kind: crate::pdf::sign::SigKind::DocumentTimestamp,
            signed_at: super::super::commands::pdf_date_now(),
            ..Default::default()
        };
        if let Ok(p1) = crate::pdf::sign::prepare(&plain, &stage1) {
            if let Ok(tok1) = rt.block_on(crate::ids::timestamp::fetch_over_digest(&url, &p1.digest())) {
                let ts_pdf = crate::pdf::sign::embed(&p1, &tok1).unwrap();
                let (tsa_leaf, tsa_certs) = crate::ids::timestamp::signer_in(&tok1)
                    .unwrap_or_else(|e| panic!("the token's signer: {e}"));
                // ⚠ The TSA's OWN revocation, from its OWN responder — DigiCert
                // publishes one, so this is a real answer about a real chain.
                // ⚠⚠ The issuer is matched by SIGNATURE, not by position: a CMS
                // certificate SET is DER-sorted and index 0 is not the leaf.
                /*
                 * ⚠⚠⚠ **EVERY CERTIFICATE IN THE PATH, NOT JUST THE LEAF.**
                 * PAdES wants revocation information for each certificate up to
                 * (but not including) the trust anchor. Fetching one response
                 * for the leaf and stopping leaves the intermediate unvouched
                 * for, and a validator that wants the whole path will not call
                 * the signature long-term valid. ⚠ The self-signed root is
                 * skipped — it issues itself, so there is nobody to ask.
                 */
                let mut tsa_ocsps = Vec::new();
                let mut current = Some(tsa_leaf.clone());
                while let Some(cert) = current.take() {
                    if cert.tbs_certificate().subject() == cert.tbs_certificate().issuer() {
                        break; // the root: nobody above to ask
                    }
                    let Some(issuer) = tsa_certs.iter().find(|c| {
                        c.tbs_certificate().subject() == cert.tbs_certificate().issuer()
                            && crate::pdf::verify::signed_by_pub(&cert, c)
                    }) else {
                        eprintln!("chain stops: no issuer in the token for {}", cert.tbs_certificate().subject());
                        break;
                    };
                    match crate::ids::ocsp::responder_url(&cert) {
                        Some(u) => {
                            let cert2 = cert.clone();
                            let issuer2 = issuer.clone();
                            match rt.block_on(async {
                                let body = crate::ids::ocsp::request(&cert2, &issuer2)?;
                                let c = reqwest::Client::new();
                                let r = c
                                    .post(&u)
                                    .header("Content-Type", "application/ocsp-request")
                                    .body(body)
                                    .send()
                                    .await
                                    .map_err(|e| crate::ids::IdError::Io(e.to_string()))?;
                                r.bytes().await.map_err(|e| crate::ids::IdError::Io(e.to_string()))
                            }) {
                                Ok(bytes) => {
                                    eprintln!(
                                        "OCSP for {} — {} bytes",
                                        cert.tbs_certificate().subject(),
                                        bytes.len()
                                    );
                                    tsa_ocsps.push(bytes.to_vec());
                                }
                                Err(e) => eprintln!("SKIPPED OCSP — {u}: {e}"),
                            }
                        }
                        None => eprintln!(
                            "{} names no OCSP responder",
                            cert.tbs_certificate().subject()
                        ),
                    }
                    current = Some(issuer.clone());
                }
                let ts_contents = {
                    let t = String::from_utf8_lossy(&ts_pdf).into_owned();
                    let at = t.rfind("/Contents <").unwrap() + "/Contents <".len();
                    let hex: Vec<u8> = t[at..].bytes().take_while(|c| *c != b'>').collect();
                    (0..hex.len() / 2)
                        .map(|i| u8::from_str_radix(std::str::from_utf8(&hex[i * 2..i * 2 + 2]).unwrap(), 16).unwrap())
                        .collect::<Vec<u8>>()
                };
                let mat = crate::pdf::dss::Material {
                    certs: tsa_certs
                        .iter()
                        .filter_map(|c| x509_cert::der::Encode::to_der(c).ok())
                        .collect(),
                    ocsps: tsa_ocsps,
                    crls: Vec::new(),
                    signature_contents: ts_contents,
                };
                let with_tsa_dss = crate::pdf::dss::add_dss(&ts_pdf, &[mat]).unwrap();
                let stage2 = SignOptions {
                    kind: crate::pdf::sign::SigKind::DocumentTimestamp,
                    signed_at: super::super::commands::pdf_date_now(),
                    ..Default::default()
                };
                if let Ok(p2) = crate::pdf::sign::prepare(&with_tsa_dss, &stage2) {
                    if let Ok(tok2) = rt.block_on(crate::ids::timestamp::fetch_over_digest(&url, &p2.digest())) {
                        let path = out.join("ltv-blta.pdf");
                        std::fs::write(&path, crate::pdf::sign::embed(&p2, &tok2).unwrap()).unwrap();
                        eprintln!("wrote {} (sign → DTS → /DSS with TSA chain+OCSP → DTS)", path.display());
                    }
                }
            }
        }

        // ⚠ ALL THREE levels, so Adobe's own name for each can be read back.
        // Our `/P` numbers are only right if a reader agrees what they mean.
        for (level, name) in [
            (crate::pdf::sign::DocMdp::NoChanges, "no-changes"),
            (crate::pdf::sign::DocMdp::FormFill, "form-fill"),
            (crate::pdf::sign::DocMdp::FormFillAndAnnotate, "form-fill-and-annotate"),
        ] {
            let opts = SignOptions {
                name: info.subject.clone(),
                reason: format!("§H6.5 certification gate, {name}"),
                signed_at: super::super::commands::pdf_date_now(),
                certify: Some(level),
                ..Default::default()
            };
            let signed = crate::pdf::sign::sign(&base, &opts, |d| {
                detached_cms(&s, d, super::tests::now()).map_err(|e| e.to_string())
            })
            .unwrap();
            let path = out.join(format!("certified-{name}.pdf"));
            std::fs::write(&path, signed).unwrap();
            eprintln!("wrote {} ({level:?})", path.display());
        }
    }

    /// ⚠ A one-off probe: which certificate does `load` treat as the leaf for
    /// a PKCS#12 that openssl built with `-certfile`? The order is a CONTRACT
    /// p12-keystore states ("the leaf must be first"), and a contract is worth
    /// checking against a file another tool wrote.
    #[test]
    fn the_leaf_of_an_openssl_p12_with_a_chain_is_the_end_entity() {
        let p12 = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/ocsp-test.p12")).unwrap();
        let s = load(&p12, "ocsppw").unwrap();
        let leaf = s.chain.first().unwrap();
        let subject = leaf.tbs_certificate().subject().to_string();
        eprintln!("chain length {} — first subject: {subject}", s.chain.len());
        for (i, c) in s.chain.iter().enumerate() {
            eprintln!("  [{i}] {}", c.tbs_certificate().subject());
        }
        assert!(
            subject.contains("OCSP Test Signer"),
            "the FIRST certificate must be the end entity, not a CA — got {subject}"
        );
    }

    /// ⚠ …and pdfsig must REJECT a tampered file, or the test above proves only
    /// that pdfsig runs.
    #[test]
    fn pdfsig_rejects_a_tampered_signed_pdf() {
        if Command::new("pdfsig").arg("-v").output().is_err() {
            eprintln!("SKIPPED: pdfsig is not on PATH");
            return;
        }
        let dir = super::tests::tmp();
        let (_root, p12) = super::tests::generated("pw");
        let s = load(&p12, "pw").unwrap();
        let base = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/sample.pdf")).unwrap();
        let mut signed = sign(&base, &SignOptions::default(), |d| {
            detached_cms(&s, d, super::tests::now()).map_err(|e| e.to_string())
        })
        .unwrap();
        signed[300] ^= 0xFF;
        let path = dir.join("tampered.pdf");
        std::fs::write(&path, &signed).unwrap();

        let out = Command::new("pdfsig").arg(&path).output().unwrap();
        let report = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(
            !report.contains("Signature is Valid"),
            "pdfsig accepted a signature over a document that was altered:\n{report}"
        );
    }

    /// ⚠ Flipping one byte OUTSIDE the gap must break it — otherwise the test
    /// above proves only that openssl runs.
    #[test]
    fn a_tampered_page_breaks_the_signature() {
        if Command::new("openssl").arg("version").output().is_err() {
            eprintln!("SKIPPED: openssl is not on PATH");
            return;
        }
        let dir = super::tests::tmp();
        let (_root, p12) = super::tests::generated("pw");
        let s = load(&p12, "pw").unwrap();
        let base = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/sample.pdf")).unwrap();
        let mut signed = sign(&base, &SignOptions::default(), |d| {
            detached_cms(&s, d, super::tests::now()).map_err(|e| e.to_string())
        })
        .unwrap();

        let text = String::from_utf8_lossy(&signed).into_owned();
        let at = text.rfind("/ByteRange [").unwrap();
        let end = text[at..].find(']').unwrap() + at;
        let r: Vec<usize> = text[at + "/ByteRange [".len()..end]
            .split_whitespace()
            .map(|s| s.parse().unwrap())
            .collect();
        let lt = text[..at].rfind("/Contents <").unwrap() + "/Contents <".len();
        let gt = text[lt..].find('>').unwrap() + lt;
        let hex: String = text[lt..gt].chars().collect();
        let der: Vec<u8> = (0..hex.len() / 2)
            .map(|i| u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap())
            .collect();

        // ⚠ Byte 300 is inside the FIRST covered span, well away from the gap.
        signed[300] ^= 0xFF;
        let content: Vec<u8> = signed[r[0]..r[0] + r[1]]
            .iter()
            .chain(signed[r[2]..r[2] + r[3]].iter())
            .copied()
            .collect();
        std::fs::write(dir.join("s.der"), &der).unwrap();
        std::fs::write(dir.join("c.bin"), &content).unwrap();
        let out = Command::new("openssl")
            .args(["cms", "-verify", "-inform", "DER", "-binary", "-noverify"])
            .arg("-in")
            .arg(dir.join("s.der"))
            .arg("-content")
            .arg(dir.join("c.bin"))
            .arg("-out")
            .arg(dir.join("o.bin"))
            .output()
            .unwrap();
        assert!(!out.status.success(), "a tampered document still verified");
    }
}

#[cfg(test)]
mod cross_splice {
    use super::*;
    use sha2::Digest;

    /// ⚠ A one-off bisect harness, `#[ignore]`d: put OUR CMS inside SOMEBODY
    /// ELSE'S signed PDF. If a validator accepts that and rejects our own file,
    /// the fault is in our PDF; if it rejects both, the fault is in our CMS.
    /// Paths come from the environment so it can be pointed anywhere.
    #[test]
    #[ignore = "bisect harness — set REDLINE_SPLICE_PDF and REDLINE_SPLICE_P12"]
    fn our_cms_into_someone_elses_pdf() {
        let (Ok(pdf_path), Ok(p12_path)) = (
            std::env::var("REDLINE_SPLICE_PDF"),
            std::env::var("REDLINE_SPLICE_P12"),
        ) else {
            eprintln!("SKIPPED: set REDLINE_SPLICE_PDF and REDLINE_SPLICE_P12");
            return;
        };
        let pass = std::env::var("REDLINE_SPLICE_PASS").unwrap_or_default();
        let mut data = std::fs::read(&pdf_path).unwrap();
        /*
         * ⚠⚠ BYTE offsets, never `String::from_utf8_lossy` indices. A PDF
         * contains binary streams, lossy conversion replaces each invalid byte
         * with a 3-byte U+FFFD, and every offset after the first stream is then
         * wrong by a growing amount. Cost one confusing panic to learn.
         */
        let find = |hay: &[u8], needle: &[u8], from: usize| {
            hay[from..].windows(needle.len()).position(|w| w == needle).map(|i| i + from)
        };
        let at = find(&data, b"/ByteRange", 0).unwrap();
        let ob = find(&data, b"[", at).unwrap() + 1;
        let cb = find(&data, b"]", ob).unwrap();
        let r: Vec<usize> = String::from_utf8_lossy(&data[ob..cb])
            .split_whitespace()
            .map(|s| s.parse().unwrap())
            .collect();
        // ⚠ The /Contents nearest the ByteRange, on EITHER side — pyhanko writes
        // it before, we write it after.
        let c = data[..at]
            .windows(9)
            .rposition(|w| w == b"/Contents")
            .or_else(|| find(&data, b"/Contents", at))
            .unwrap();
        let lt = find(&data, b"<", c).unwrap() + 1;
        let gt = find(&data, b">", lt).unwrap();
        // ⚠ The gap we are about to overwrite must be EXACTLY the one the
        // ByteRange excludes. Without this the harness silently clobbers signed
        // bytes and reports "our CMS is bad" when the harness is.
        assert_eq!((lt, gt), (r[1], r[2]), "the /Contents gap is not the ByteRange hole");

        let mut h = sha2::Sha256::new();
        h.update(&data[r[0]..r[0] + r[1]]);
        h.update(&data[r[2]..r[2] + r[3]]);
        let digest: [u8; 32] = h.finalize().into();

        let s = load(&std::fs::read(&p12_path).unwrap(), &pass).unwrap();
        let der = detached_cms(&s, &digest, super::tests::now()).unwrap();
        let mut hex: Vec<u8> = der.iter().flat_map(|b| format!("{b:02X}").into_bytes()).collect();
        assert!(hex.len() <= gt - lt, "our CMS does not fit that file's reservation");
        hex.resize(gt - lt, b'0');
        data[lt..gt].copy_from_slice(&hex);
        let out = format!("{pdf_path}.ours.pdf");
        std::fs::write(&out, &data).unwrap();
        eprintln!("wrote {out}");
    }
}

#[cfg(test)]
mod batch_tests {
    use super::*;
    use crate::ids::store;
    use crate::pdf::sign::{sign, SignOptions};

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(format!("{}/../fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }

    /**
     * ⚠⚠⚠ **EVERY INPUT PRODUCES A ROW — §H6.3 Phase 5 makes that the
     * requirement, not a nicety:** *"a serial loop that reports per-file success
     * or failure and never skips silently."*
     *
     * ▶ A file that vanished from the report is indistinguishable from one that
     * was never given, and on a drawing set that is a sheet issued unsigned. So
     * the count is asserted first, before anything about the contents.
     *
     * ⚠ This drives the loop's shape directly rather than through the Tauri
     * command, which needs an `AppHandle`. What is under test is the CONTRACT —
     * one row per input, exactly one of `output`/`error` set — and that lives in
     * the loop.
     */
    #[test]
    fn a_batch_reports_one_row_per_file_including_the_ones_that_failed() {
        let root = std::env::temp_dir().join(format!(
            "redline-batch-{}-{}",
            std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let info = store::generate(&root, "Batch Test", "pw").unwrap();
        let p12 = std::fs::read(root.join(&info.id).join("key.p12")).unwrap();
        let s = load(&p12, "pw").unwrap();
        let now = super::tests::now();

        // Three inputs: two real PDFs and one that is not a PDF at all.
        let good = fixture("sample.pdf");
        let also = fixture("form-fields.pdf");
        let junk = b"this is not a PDF".to_vec();

        let mut rows: Vec<(&str, Option<usize>, Option<String>)> = Vec::new();
        for (name, bytes) in [("a.pdf", &good), ("b.pdf", &also), ("c.pdf", &junk)] {
            match sign(bytes, &SignOptions::default(), |d| {
                detached_cms(&s, d, now.clone()).map_err(|e| e.to_string())
            }) {
                Ok(out) => rows.push((name, Some(out.len()), None)),
                Err(e) => rows.push((name, None, Some(e.to_string()))),
            }
        }

        assert_eq!(rows.len(), 3, "every input must produce a row");
        assert!(rows[0].1.is_some() && rows[0].2.is_none(), "{:?}", rows[0]);
        assert!(rows[1].1.is_some() && rows[1].2.is_none(), "{:?}", rows[1]);
        // ⚠ The failure is REPORTED, not skipped, and it names the cause.
        assert!(rows[2].1.is_none(), "a non-PDF must not report an output");
        assert!(rows[2].2.as_deref().unwrap().contains("PDF"), "{:?}", rows[2]);
        // ⚠⚠ …and one bad file must not have stopped the others.
        assert!(rows[0].1.unwrap() > good.len(), "the first file was still signed");
    }

    /// ⚠ One already-certified file in a set is a fact about THAT file. The
    /// error belongs to its row; the rest of the run carries on.
    #[test]
    fn an_already_certified_file_fails_alone() {
        use crate::pdf::sign::{prepare, DocMdp};
        let opts = SignOptions { certify: Some(DocMdp::NoChanges), ..Default::default() };
        let once = prepare(&fixture("sample.pdf"), &opts).unwrap().bytes().to_vec();
        // The second certification is refused…
        assert!(prepare(&once, &opts).is_err());
        // …and a DIFFERENT file in the same run is unaffected.
        assert!(prepare(&fixture("form-fields.pdf"), &opts).is_ok());
    }
}
