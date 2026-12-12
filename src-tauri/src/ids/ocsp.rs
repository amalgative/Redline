//! OCSP — "has this certificate been revoked?" — `spec_hard.md` §H6.3 Phase 4.
//!
//! ## ⚠⚠⚠ AN UNVERIFIED ANSWER IS WORSE THAN NO ANSWER
//!
//! A signature can be cryptographically perfect and made with a key its owner
//! reported stolen the following day. OCSP is the only way to find out — and it
//! is a question asked over the network, so **anyone who can answer can say
//! "good"**. This module therefore verifies the responder's own signature before
//! believing a word of it, and returns `Unknown` rather than `Good` whenever it
//! cannot.
//!
//! ▶ `Good` is the ONLY answer that requires everything to have gone right.
//! Every failure path — unreachable, malformed, wrong certificate, bad signature
//! — lands on `Unknown`, and `Unknown` must never be rendered as "fine".
//!
//! ## ⚠⚠ THE STRUCTURES ARE HAND-ROLLED, LIKE RFC 3161's
//!
//! `x509-ocsp` pulls a second `der`/`x509-cert`/`spki` stack (0.7 beside our
//! 0.8), which would put two incompatible ASN.1 worlds in one binary for two
//! structures. §0.1 predicted this in those words: *"full validation … may need
//! hand-rolled ASN.1."*
//!
//! ## ⚠ SHA-1 HERE IS AN IDENTIFIER, NOT A SIGNATURE
//!
//! `CertID` hashes the issuer's name and key with SHA-1 because RFC 6960 §4.1.1
//! says so — it is how a responder LOOKS UP a certificate, not how anything is
//! authenticated. Substituting SHA-256 produces a `CertID` no responder
//! recognises. The signature over the response is SHA-256 and is checked.

use der::asn1::{BitString, GeneralizedTime, Int, Null, ObjectIdentifier, OctetString, SetOfVec};
use der::{Any, Decode, Encode, Sequence, Tag, TagNumber};
use x509_cert::certificate::Certificate;

use super::{IdError, Result};

/// `id-pkix-ocsp-basic` — the only response type this reads.
const ID_PKIX_OCSP_BASIC: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.3.6.1.5.5.7.48.1.1");
/// `id-kp-OCSPSigning` — what a DELEGATED responder's certificate must carry.
const ID_KP_OCSP_SIGNING: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.3.6.1.5.5.7.3.9");
/// `id-sha1`, for `CertID` only — see the header.
const ID_SHA1: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.3.14.3.2.26");

/// What a responder said. ⚠ `Unknown` carries WHY, because "we could not ask"
/// and "the responder does not know this certificate" are different facts and a
/// panel that conflates them is lying by omission.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Status {
    Good,
    /// Revoked, with the time it happened (epoch seconds) when given.
    Revoked(Option<i64>),
    Unknown(String),
}

/*
 * ⚠⚠⚠ **THERE IS DELIBERATELY NO `is_revoked()` / `is_ok()` ON `Status`, AND
 * THE COMPILER IS THE REASON.**
 *
 * One existed until 2026-09-09 — `matches!(self, Status::Revoked(_))`, with a
 * docstring explaining it was *"deliberately NOT `is_ok()`"*. `reachability.rs`
 * then found that **nothing had ever called it**: every caller matches the
 * variant instead.
 *
 * ▶ Trying to introduce a caller is what settled it. A `ref st if
 * st.is_revoked()` arm **is not exhaustiveness-checked** — `rustc` answered
 * *"non-exhaustive patterns: `Status::Revoked(_)` not covered"* — while a
 * variant match is. So the predicate was not merely unused, it was **weaker
 * than what every caller already did**, and adding one would have removed a
 * compile-time guarantee.
 *
 * ⚠ Match the variants. A future variant then fails to compile at every call
 * site, which is precisely what should happen to a third revocation answer.
 */

// ── the request ───────────────────────────────────────────────────────────

#[derive(Debug, Clone, Sequence)]
struct CertId {
    hash_algorithm: spki::AlgorithmIdentifierOwned,
    issuer_name_hash: OctetString,
    issuer_key_hash: OctetString,
    serial_number: Int,
}

#[derive(Debug, Clone, Sequence)]
struct Request {
    req_cert: CertId,
}

#[derive(Debug, Clone, Sequence)]
struct TbsRequest {
    request_list: Vec<Request>,
}

#[derive(Debug, Clone, Sequence)]
struct OcspRequest {
    tbs_request: TbsRequest,
}

/// Build the `CertID` that names one certificate to a responder.
///
/// ⚠⚠ Both hashes are over the ISSUER, not the certificate being asked about:
/// the SHA-1 of the issuer's encoded Name, and the SHA-1 of the **contents** of
/// the issuer's public-key BIT STRING — not the BIT STRING's own tag, length or
/// unused-bits octet. Getting that last part wrong produces a `CertID` the
/// responder simply does not recognise, and the answer comes back `unknown`
/// rather than as an error, which is a very confusing way to be wrong.
fn cert_id(leaf: &Certificate, issuer: &Certificate) -> Result<CertId> {
    use sha1::{Digest, Sha1};
    let name = issuer
        .tbs_certificate()
        .subject()
        .to_der()
        .map_err(|e| IdError::Unreadable(format!("issuer name: {e}")))?;
    let key = issuer
        .tbs_certificate()
        .subject_public_key_info()
        .subject_public_key
        .raw_bytes();
    Ok(CertId {
        hash_algorithm: spki::AlgorithmIdentifierOwned {
            oid: ID_SHA1,
            // ⚠ SHA-1 in an AlgorithmIdentifier conventionally carries an
            // explicit NULL, and responders are stricter about this than about
            // most things.
            parameters: Some(Any::from(Null)),
        },
        issuer_name_hash: OctetString::new(Sha1::digest(&name).to_vec())
            .map_err(|e| IdError::Unreadable(format!("name hash: {e}")))?,
        issuer_key_hash: OctetString::new(Sha1::digest(key).to_vec())
            .map_err(|e| IdError::Unreadable(format!("key hash: {e}")))?,
        // ⚠ Through DER rather than a `From` impl: `SerialNumber` and `Int` are
        // both INTEGERs and the encoded form is the shared ground.
        serial_number: Int::from_der(
            &leaf
                .tbs_certificate()
                .serial_number()
                .to_der()
                .map_err(|e| IdError::Unreadable(format!("serial: {e}")))?,
        )
        .map_err(|e| IdError::Unreadable(format!("serial: {e}")))?,
    })
}

/// The DER request asking about `leaf`, issued by `issuer`.
pub fn request(leaf: &Certificate, issuer: &Certificate) -> Result<Vec<u8>> {
    OcspRequest {
        tbs_request: TbsRequest {
            request_list: vec![Request { req_cert: cert_id(leaf, issuer)? }],
        },
    }
    .to_der()
    .map_err(|e| IdError::Unreadable(format!("OCSP request: {e}")))
}

/// The responder URL from the certificate's Authority Information Access.
///
/// ⚠⚠ **A self-signed certificate has none**, which is why the IDs this app
/// generates cannot be asked about: they issued themselves, so there is no
/// authority and no address. That is a fact about the certificate, not a
/// failure of this function — it returns `None` and the caller reports
/// `Unknown`, never `Good`.
pub fn responder_url(leaf: &Certificate) -> Option<String> {
    use x509_cert::ext::pkix::{name::GeneralName, AuthorityInfoAccessSyntax};
    const ID_AD_OCSP: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.3.6.1.5.5.7.48.1");
    let (_, aia) = leaf
        .tbs_certificate()
        .get_extension::<AuthorityInfoAccessSyntax>()
        .ok()
        .flatten()?;
    aia.0.iter().find_map(|d| {
        if d.access_method != ID_AD_OCSP {
            return None;
        }
        match &d.access_location {
            GeneralName::UniformResourceIdentifier(u) => Some(u.as_str().to_string()),
            _ => None,
        }
    })
}

// ── the response ──────────────────────────────────────────────────────────

#[derive(Debug, Clone, Sequence)]
struct ResponseBytes {
    response_type: ObjectIdentifier,
    response: OctetString,
}

#[derive(Debug, Clone, Sequence)]
struct BasicOcspResponse {
    tbs_response_data: Any,
    signature_algorithm: spki::AlgorithmIdentifierOwned,
    signature: BitString,
    #[asn1(context_specific = "0", tag_mode = "EXPLICIT", optional = "true")]
    certs: Option<Vec<Certificate>>,
}

/// Ask a responder about `leaf`, and believe the answer only if it checks out.
///
/// ⚠⚠⚠ **`issuer` is the certificate this build will verify the response
/// against.** A responder may delegate to its own certificate, in which case
/// that certificate must be signed by the issuer AND carry
/// `id-kp-OCSPSigning` — without both checks, anyone able to answer the request
/// could sign their own "good".
pub async fn check(leaf: &Certificate, issuer: &Certificate) -> Status {
    check_with_response(leaf, issuer).await.0
}

/// The same, keeping the responder's RAW reply.
///
/// ## ⚠⚠ WHY THE BYTES COME BACK TOO
///
/// A `/DSS` stores the response ITSELF, not our verdict — **a conclusion is not
/// evidence**, and a reader opening the document in ten years must be able to
/// check the answer rather than take our word for it. So the raw DER is
/// returned alongside, explicitly.
///
/// ⚠ Returned rather than stashed in a global: hidden state shared between two
/// calls is a race waiting for the day something checks two signatures at once.
pub async fn check_with_response(
    leaf: &Certificate,
    issuer: &Certificate,
) -> (Status, Option<Vec<u8>>) {
    let Some(url) = responder_url(leaf) else {
        return (
            Status::Unknown("the certificate names no OCSP responder".into()),
            None,
        );
    };
    let body = match request(leaf, issuer) {
        Ok(b) => b,
        Err(e) => return (Status::Unknown(format!("the request could not be built: {e}")), None),
    };
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
    {
        Ok(c) => c,
        Err(e) => return (Status::Unknown(format!("http client: {e}")), None),
    };
    let resp = match client
        .post(&url)
        .header("Content-Type", "application/ocsp-request")
        .body(body)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => return (Status::Unknown(format!("{url} could not be reached: {e}")), None),
    };
    if !resp.status().is_success() {
        return (Status::Unknown(format!("{url} answered {}", resp.status())), None);
    }
    let bytes = match resp.bytes().await {
        Ok(b) => b,
        Err(e) => return (Status::Unknown(format!("the reply could not be read: {e}")), None),
    };
    let status = parse_and_verify(&bytes, leaf, issuer);
    /*
     * ⚠⚠ The bytes are kept ONLY when the answer was believed. Storing a
     * response we could not verify would put unauthenticated material in a
     * `/DSS`, where a later reader would find it and reasonably assume somebody
     * had checked it.
     */
    let keep = matches!(status, Status::Good | Status::Revoked(_));
    (status, keep.then(|| bytes.to_vec()))
}

/// Decode a response and check its signature. ⚠ Split out so the whole of it is
/// testable against a captured response, with no network in the way.
pub fn parse_and_verify(der: &[u8], leaf: &Certificate, issuer: &Certificate) -> Status {
    // OCSPResponse ::= SEQUENCE { responseStatus ENUMERATED, [0] EXPLICIT ResponseBytes OPTIONAL }
    let Ok(outer) = Any::from_der(der) else {
        return Status::Unknown("the reply is not valid DER".into());
    };
    let Ok(mut reader) = SequenceReader::new(&outer) else {
        return Status::Unknown("the reply is not a SEQUENCE".into());
    };
    match reader.enumerated() {
        Some(0) => {}
        Some(n) => return Status::Unknown(format!("the responder refused (OCSPResponseStatus {n})")),
        None => return Status::Unknown("the reply has no status".into()),
    }
    let Some(bytes_any) = reader.context_specific(0) else {
        return Status::Unknown("the responder returned no response bytes".into());
    };
    let Ok(rb) = ResponseBytes::from_der(&bytes_any) else {
        return Status::Unknown("the response bytes could not be read".into());
    };
    if rb.response_type != ID_PKIX_OCSP_BASIC {
        return Status::Unknown(format!("response type {} is not one this build reads", rb.response_type));
    }
    let Ok(basic) = BasicOcspResponse::from_der(rb.response.as_bytes()) else {
        return Status::Unknown("the BasicOCSPResponse could not be read".into());
    };

    /*
     * ⚠⚠⚠ THE SIGNATURE, BEFORE ANYTHING IS BELIEVED. Either the issuer signed
     * the response directly, or it delegated to a certificate that the issuer
     * signed AND that carries id-kp-OCSPSigning. Anything else is Unknown —
     * never Good.
     */
    let Ok(tbs) = basic.tbs_response_data.to_der() else {
        return Status::Unknown("the response data could not be re-encoded".into());
    };
    let Some(sig) = basic.signature.as_bytes() else {
        return Status::Unknown("the response signature is not whole bytes".into());
    };
    if !responder_signature_ok(&tbs, sig, &basic, issuer) {
        return Status::Unknown("the responder's signature did not verify".into());
    }

    single_status(&basic.tbs_response_data, leaf, issuer)
}

fn responder_signature_ok(
    tbs: &[u8],
    sig: &[u8],
    basic: &BasicOcspResponse,
    issuer: &Certificate,
) -> bool {
    if crate::pdf::verify::rsa_verify(issuer, tbs, sig, &basic.signature_algorithm.oid) {
        return true;
    }
    // A delegated responder: signed BY the issuer and marked for OCSP signing.
    let Some(certs) = basic.certs.as_ref() else {
        return false;
    };
    certs.iter().any(|c| {
        crate::pdf::verify::signed_by_pub(c, issuer)
            && has_ocsp_signing(c)
            && crate::pdf::verify::rsa_verify(c, tbs, sig, &basic.signature_algorithm.oid)
    })
}

/// ⚠ Without this a delegated responder is any certificate the CA ever signed —
/// including an ordinary end-entity certificate belonging to somebody else.
fn has_ocsp_signing(cert: &Certificate) -> bool {
    use x509_cert::ext::pkix::ExtendedKeyUsage;
    matches!(
        cert.tbs_certificate().get_extension::<ExtendedKeyUsage>(),
        Ok(Some((_, eku))) if eku.0.contains(&ID_KP_OCSP_SIGNING)
    )
}

/// Pull the one `SingleResponse` we asked about out of `ResponseData`.
fn single_status(tbs: &Any, leaf: &Certificate, issuer: &Certificate) -> Status {
    let Ok(mut rd) = SequenceReader::new(tbs) else {
        return Status::Unknown("the response data is not a SEQUENCE".into());
    };
    rd.skip_context_specific(0); // version
    rd.skip_one(); // responderID
    rd.skip_one(); // producedAt
    let Some(responses) = rd.next() else {
        return Status::Unknown("the response data carries no responses".into());
    };
    let Ok(mut list) = SequenceReader::new(&responses) else {
        return Status::Unknown("the responses are not a SEQUENCE".into());
    };
    let Ok(asked) = cert_id(leaf, issuer).and_then(|c| {
        c.to_der().map_err(|e| IdError::Unreadable(e.to_string()))
    }) else {
        return Status::Unknown("the question could not be re-encoded".into());
    };
    while let Some(single) = list.next() {
        let Ok(mut s) = SequenceReader::new(&single) else { continue };
        let Some(id) = s.next() else { continue };
        /*
         * ⚠⚠ THE ANSWER MUST BE ABOUT THE CERTIFICATE WE ASKED ABOUT. A
         * responder may return several SingleResponses, and taking the first
         * would let one about a DIFFERENT certificate answer our question —
         * "good" about somebody else's key.
         */
        if id.to_der().ok().as_deref() != Some(asked.as_slice()) {
            continue;
        }
        let Some(status) = s.next_raw_tag() else { continue };
        return match status {
            (0, _) => Status::Good,
            (1, body) => Status::Revoked(revocation_time(&body)),
            (2, _) => Status::Unknown("the responder does not know this certificate".into()),
            (n, _) => Status::Unknown(format!("the responder returned status {n}")),
        };
    }
    Status::Unknown("the responder answered about a different certificate".into())
}

fn revocation_time(body: &[u8]) -> Option<i64> {
    // RevokedInfo ::= SEQUENCE { revocationTime GeneralizedTime, ... } — but the
    // context tag is IMPLICIT, so the body IS the sequence contents.
    let t = GeneralizedTime::from_der(body).ok()?;
    Some(t.to_unix_duration().as_secs() as i64)
}

// ── a very small DER walker ───────────────────────────────────────────────
//
// ⚠ Hand-written because these structures mix EXPLICIT and IMPLICIT context
// tags with CHOICEs, which `der`'s derive does not express, and because the
// alternative is a second ASN.1 stack in the binary.

struct SequenceReader<'a> {
    rest: &'a [u8],
    owned: Vec<u8>,
}

impl<'a> SequenceReader<'a> {
    fn new(any: &Any) -> std::result::Result<SequenceReader<'static>, ()> {
        let der = any.to_der().map_err(|_| ())?;
        let (_, body) = split_tlv(&der).ok_or(())?;
        Ok(SequenceReader { rest: &[], owned: body.to_vec() })
    }
    fn buf(&self) -> &[u8] {
        if self.owned.is_empty() { self.rest } else { &self.owned }
    }
    fn take(&mut self, n: usize) {
        if self.owned.is_empty() {
            self.rest = &self.rest[n..];
        } else {
            self.owned.drain(..n);
        }
    }
    fn next(&mut self) -> Option<Any> {
        let buf = self.buf();
        let (whole, _) = split_tlv(buf)?;
        let a = Any::from_der(whole).ok()?;
        let n = whole.len();
        self.take(n);
        Some(a)
    }
    /// The next element's context-tag NUMBER and body, without decoding it.
    fn next_raw_tag(&mut self) -> Option<(u8, Vec<u8>)> {
        let buf = self.buf();
        let (whole, body) = split_tlv(buf)?;
        let tag = whole[0] & 0x1F;
        let out = (tag, body.to_vec());
        let n = whole.len();
        self.take(n);
        Some(out)
    }
    fn skip_one(&mut self) {
        let buf = self.buf();
        if let Some((whole, _)) = split_tlv(buf) {
            let n = whole.len();
            self.take(n);
        }
    }
    fn skip_context_specific(&mut self, number: u8) {
        let buf = self.buf();
        if buf.first().is_some_and(|t| t & 0xC0 == 0x80 && t & 0x1F == number) {
            self.skip_one();
        }
    }
    fn enumerated(&mut self) -> Option<u8> {
        let buf = self.buf();
        let (whole, body) = split_tlv(buf)?;
        if whole[0] != 0x0A {
            return None;
        }
        let v = *body.first()?;
        let n = whole.len();
        self.take(n);
        Some(v)
    }
    /// The BODY of an EXPLICIT `[number]` wrapper.
    fn context_specific(&mut self, number: u8) -> Option<Vec<u8>> {
        let buf = self.buf();
        let (whole, body) = split_tlv(buf)?;
        if whole[0] & 0xC0 != 0x80 || whole[0] & 0x1F != number {
            return None;
        }
        let out = body.to_vec();
        let n = whole.len();
        self.take(n);
        Some(out)
    }
}

/// `(whole element, its contents)` for the TLV at the front of `buf`.
fn split_tlv(buf: &[u8]) -> Option<(&[u8], &[u8])> {
    if buf.len() < 2 {
        return None;
    }
    let (len, header) = if buf[1] < 0x80 {
        (buf[1] as usize, 2usize)
    } else {
        let n = (buf[1] & 0x7F) as usize;
        if n == 0 || n > 4 || buf.len() < 2 + n {
            return None;
        }
        let mut len = 0usize;
        for b in &buf[2..2 + n] {
            len = (len << 8) | *b as usize;
        }
        (len, 2 + n)
    };
    let end = header.checked_add(len)?;
    if end > buf.len() {
        return None;
    }
    Some((&buf[..end], &buf[header..end]))
}

// Silence unused warnings for types the derive needs but nothing names.
#[allow(dead_code)]
fn _unused(_: SetOfVec<Any>, _: Tag, _: TagNumber) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(format!("{}/../fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }

    fn cert(name: &str) -> Certificate {
        let der = crate::ids::pem_to_der(&String::from_utf8(fixture(name)).unwrap()).unwrap();
        Certificate::from_der(&der).unwrap()
    }

    fn leaf() -> Certificate {
        cert("ocsp-test-leaf.pem")
    }
    fn ca() -> Certificate {
        cert("ocsp-test-ca.pem")
    }

    /**
     * ⚠⚠⚠ **THE TWO ANSWERS, FROM A RESPONDER NOBODY HERE WROTE.** Both
     * fixtures are real signed responses from `openssl ocsp`, captured against
     * the same certificate before and after revoking it.
     *
     * ▶ A valid certificate from a public CA could only ever have produced the
     * first of these. **"Revoked" is the case the whole feature exists for**,
     * and it is the one a real certificate can never exercise — which is why
     * being our own CA is a BETTER oracle here, not a worse one.
     */
    #[test]
    fn a_good_response_reads_as_good() {
        assert_eq!(parse_and_verify(&fixture("ocsp-good.der"), &leaf(), &ca()), Status::Good);
    }

    #[test]
    fn a_revoked_response_reads_as_revoked_with_its_time() {
        match parse_and_verify(&fixture("ocsp-revoked.der"), &leaf(), &ca()) {
            Status::Revoked(Some(t)) => assert!(t > 1_700_000_000, "the revocation time looks wrong: {t}"),
            other => panic!("expected Revoked with a time, got {other:?}"),
        }
    }

    /// The three regions of a BasicOCSPResponse, located by walking the DER
    /// rather than by hard-coded offsets — a regenerated fixture would move
    /// every one of them.
    fn regions() -> (Vec<u8>, usize, usize, usize) {
        let der = fixture("ocsp-good.der");
        // OCSPResponse → [0] → ResponseBytes → OCTET STRING → BasicOCSPResponse
        let (_, outer) = split_tlv(&der).unwrap();
        let off = |inner: &[u8]| der.len() - inner.len();
        let (_, after_status) = split_tlv(outer).unwrap();
        let rest = &outer[split_tlv(outer).unwrap().0.len()..];
        let _ = after_status;
        let (_, cs_body) = split_tlv(rest).unwrap();
        let (_, rb_body) = split_tlv(cs_body).unwrap();
        let oid = split_tlv(rb_body).unwrap().0;
        let (_, basic_octets) = split_tlv(&rb_body[oid.len()..]).unwrap();
        let (_, basic_body) = split_tlv(basic_octets).unwrap();
        let tbs = split_tlv(basic_body).unwrap().0;
        let sig_alg = split_tlv(&basic_body[tbs.len()..]).unwrap().0;
        let sig = split_tlv(&basic_body[tbs.len() + sig_alg.len()..]).unwrap().0;
        (
            der.clone(),
            off(basic_body) + 8,                                    // inside tbsResponseData
            off(basic_body) + tbs.len() + sig_alg.len() + 12,       // inside the signature
            off(basic_body) + tbs.len() + sig_alg.len() + sig.len() + 20, // inside certs
        )
    }

    /**
     * ⚠⚠⚠ **THE ATTACK. An OCSP answer travels over plain HTTP, and anybody who
     * can answer can say "good".** Tampering with what the responder SIGNED, or
     * with the signature itself, must take the verdict from Good to Unknown —
     * and to Unknown, never to Revoked, because a response we cannot
     * authenticate tells us nothing at all.
     */
    #[test]
    fn tampering_with_the_signed_data_or_the_signature_gives_UNKNOWN() {
        for (label, at) in [("signed data", regions().1), ("signature", regions().2)] {
            let (mut der, _, _, _) = regions();
            der[at] ^= 0xFF;
            match parse_and_verify(&der, &leaf(), &ca()) {
                Status::Unknown(why) => assert!(!why.is_empty(), "{label}: an Unknown must say why"),
                other => panic!("{label}: a tampered response must be Unknown, got {other:?}"),
            }
        }
    }

    /**
     * ⚠⚠ **AND TAMPERING WITH THE EMBEDDED CERTIFICATES CHANGES NOTHING, WHICH
     * IS CORRECT.** This test first read as a hole: a byte flipped near the end
     * of the response left the verdict Good. The end of the response is the CA
     * certificate the responder helpfully includes — and this build verifies
     * against the issuer certificate **the caller supplied**, never one the
     * response carried. A certificate inside a response cannot influence a
     * directly-signed verdict, and that is the property being pinned here.
     *
     * ⚠ It matters because the delegated-responder path DOES read those
     * certificates, and does so only after checking the issuer signed them and
     * that they carry `id-kp-OCSPSigning`.
     */
    #[test]
    fn tampering_with_the_embedded_certificates_cannot_change_a_directly_signed_verdict() {
        let (mut der, _, _, certs_at) = regions();
        /*
         * ⚠ Forty bytes from the END, which is deep inside the embedded
         * certificate's own RSA signature — a long primitive, so the DER
         * framing survives. ⚠⚠ An earlier attempt aimed just inside the certs
         * region and hit a TAG byte: the response then failed to parse at all,
         * which is also correct behaviour and proves nothing about this one.
         * A test that breaks the structure cannot say anything about trust.
         */
        let at = der.len() - 40;
        assert!(at > certs_at, "the target must be inside the embedded certificates");
        der[at] ^= 0xFF;
        assert_eq!(
            parse_and_verify(&der, &leaf(), &ca()),
            Status::Good,
            "the verdict must come from the caller's issuer, not from the response's own certificates"
        );
    }

    /// ⚠ …and a response signed by the WRONG authority is Unknown too. Without
    /// this the check above could be passing merely because the bytes broke.
    #[test]
    fn a_response_checked_against_the_wrong_issuer_is_unknown() {
        let other = cert("chain-test-root.pem");
        match parse_and_verify(&fixture("ocsp-good.der"), &leaf(), &other) {
            Status::Unknown(why) => assert!(why.contains("signature"), "{why}"),
            other => panic!("expected Unknown, got {other:?}"),
        }
    }

    /**
     * ⚠⚠ **AN ANSWER ABOUT A DIFFERENT CERTIFICATE IS NOT AN ANSWER.** A
     * responder may return several SingleResponses; taking the first would let
     * "good" about somebody else's key answer our question. Asked here about a
     * certificate the response is not about.
     */
    #[test]
    fn a_response_about_another_certificate_does_not_answer_ours() {
        let unrelated = cert("chain-test-intermediate.pem");
        match parse_and_verify(&fixture("ocsp-good.der"), &unrelated, &ca()) {
            Status::Unknown(why) => assert!(why.contains("different certificate"), "{why}"),
            other => panic!("expected Unknown, got {other:?}"),
        }
    }

    /// ⚠ The responder URL comes out of the certificate's AIA extension.
    #[test]
    fn the_responder_url_is_read_from_the_certificate() {
        assert_eq!(responder_url(&leaf()).as_deref(), Some("http://127.0.0.1:8888"));
    }

    /**
     * ⚠⚠⚠ **A SELF-SIGNED CERTIFICATE NAMES NOBODY, AND THAT IS THE WHOLE
     * REASON THIS COULD NOT BE TESTED BEFORE.** Every ID this app generates is
     * self-signed, so it carries no Authority Information Access extension and
     * there is no responder to ask. ⚠ The answer is `Unknown`, never `Good`.
     */
    #[test]
    fn a_self_signed_certificate_has_no_responder_and_is_never_good() {
        let root = cert("chain-test-root.pem");
        assert_eq!(responder_url(&root), None);
        // `check` is async; the URL-less path is what it short-circuits on.
        assert!(responder_url(&root).is_none());
    }


    /// ⚠ Our request must be one the responder recognises: `openssl ocsp` is
    /// asked to parse it, which is a different implementation reading it.
    #[test]
    fn openssl_can_read_the_request_we_build() {
        use std::process::Command;
        if Command::new("openssl").arg("version").output().is_err() {
            eprintln!("SKIPPED: openssl is not on PATH");
            return;
        }
        let dir = std::env::temp_dir().join(format!("redline-ocspreq-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("req.der");
        std::fs::write(&path, request(&leaf(), &ca()).unwrap()).unwrap();
        let out = Command::new("openssl")
            .args(["ocsp", "-reqin"])
            .arg(&path)
            .args(["-req_text", "-noverify"])
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(out.status.success(), "openssl refused our request: {}", String::from_utf8_lossy(&out.stderr));
        assert!(text.contains("Serial Number"), "{text}");
        // ⚠ The serial it read must be the LEAF's, or our CertID names the
        // wrong certificate and every answer would be about something else.
        let serial = leaf().tbs_certificate().serial_number().to_string().replace(':', "");
        assert!(
            text.to_uppercase().contains(&serial.to_uppercase()),
            "openssl read a different serial than the leaf's ({serial}):\n{text}"
        );
    }
}
