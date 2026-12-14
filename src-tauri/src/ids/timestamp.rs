//! RFC 3161 timestamps — **one part of** `spec_hard.md` §H6.3 Phase 4.
//!
//! ⚠ Phase 4 is *"Revocation + LTV"*: OCSP, CRL fallback, RFC 3161, then `/DSS`
//! at the catalog and a `/DocTimeStamp`. **This file is the third of those four
//! and nothing else.** A timestamp proves WHEN; it says nothing about whether
//! the certificate was still good then, which is what revocation answers.
//!
//! ## ⚠⚠⚠ WHAT THIS BUYS, IN ADOBE'S OWN WORDS
//!
//! Open any signature we made without one and Acrobat tells the recipient:
//!
//! ```text
//!   Signing time is from the clock on the signer's computer.
//! ```
//!
//! ▶ That is the whole problem. `signingTime` is a **signed attribute the signer
//! chose** — anyone can set their clock. A timestamp authority signs the time
//! instead, so the date becomes a third party's statement rather than a claim by
//! the person who benefits from it.
//!
//! ⚠ It is NOT about trusting us less. It is about what a recipient can check
//! years later, when a certificate has expired: a signature with a trusted
//! timestamp still proves the document existed and was signed *while the
//! certificate was valid*. Without one, expiry makes it unverifiable.
//!
//! ## ⚠⚠ THE STRUCTURES ARE HAND-ROLLED, DELIBERATELY
//!
//! Nothing mainstream on crates.io implements RFC 3161 against `der 0.8`
//! (searched 2026-09-09: the hits are a Tendermint protocol, a git tool, and
//! two single-vendor CLIs). The request and response are about thirty lines of
//! ASN.1 each and we already have `der` — a fourth prerelease dependency to
//! avoid writing sixty lines is a bad trade, and `Cargo.toml` already carries
//! two it wants to be rid of.
//!
//! ## ⚠⚠ IT TIMESTAMPS THE **SIGNATURE**, NOT THE DOCUMENT
//!
//! RFC 3161 §3.3.2 and RFC 5652: the token goes in the SignerInfo's
//! **unsignedAttrs** as `id-aa-timeStampToken`, over the DER of the
//! `signature` OCTET STRING's *contents*. Timestamping the document digest
//! instead produces a token every validator ignores — it would be attesting to
//! something the attribute does not claim.
//!
//! ⚠ **Unsigned**, and it has to be: the token cannot exist until the signature
//! does, so it cannot be inside what the signature covers. That is why it does
//! not invalidate anything to add it afterwards.

use der::asn1::{Any, BitString, Int, OctetString};
use der::{Decode, Encode, Sequence};

use super::{IdError, Result};

/// `id-aa-timeStampToken` — RFC 3161 §3.3.2.
pub const ID_AA_TIME_STAMP_TOKEN: const_oid::ObjectIdentifier =
    const_oid::ObjectIdentifier::new_unwrap("1.2.840.113549.1.9.16.2.14");

/// ```text
/// MessageImprint ::= SEQUENCE {
///   hashAlgorithm AlgorithmIdentifier,
///   hashedMessage OCTET STRING }
/// ```
#[derive(Debug, Clone, Sequence)]
pub struct MessageImprint {
    pub hash_algorithm: spki::AlgorithmIdentifierOwned,
    pub hashed_message: OctetString,
}

/// ```text
/// TimeStampReq ::= SEQUENCE {
///   version INTEGER { v1(1) },
///   messageImprint MessageImprint,
///   reqPolicy TSAPolicyId OPTIONAL,
///   nonce INTEGER OPTIONAL,
///   certReq BOOLEAN DEFAULT FALSE,
///   extensions [0] IMPLICIT Extensions OPTIONAL }
/// ```
///
/// ⚠ `cert_req` is TRUE: without it a TSA may omit its own certificate from the
/// token, and a validator that cannot see the TSA's certificate cannot check the
/// timestamp at all. It costs a few kilobytes and it is what every reader wants.
#[derive(Debug, Clone, Sequence)]
pub struct TimeStampReq {
    pub version: u8,
    pub message_imprint: MessageImprint,
    pub cert_req: bool,
}

/// ```text
/// PKIStatusInfo ::= SEQUENCE {
///   status PKIStatus,
///   statusString PKIFreeText OPTIONAL,
///   failInfo PKIFailureInfo OPTIONAL }
/// ```
///
/// ⚠ The optional tail is decoded as `Any` rather than modelled. We only ever
/// READ the status and, on failure, report the raw bytes — building out
/// `PKIFreeText` to render a message we would print verbatim anyway is work with
/// no reader.
#[derive(Debug, Clone, Sequence)]
struct PkiStatusInfo {
    status: Int,
    #[asn1(optional = "true")]
    status_string: Option<Any>,
    #[asn1(optional = "true")]
    fail_info: Option<BitString>,
}

/// ```text
/// TimeStampResp ::= SEQUENCE {
///   status PKIStatusInfo,
///   timeStampToken TimeStampToken OPTIONAL }
/// ```
#[derive(Debug, Clone, Sequence)]
struct TimeStampResp {
    status: PkiStatusInfo,
    #[asn1(optional = "true")]
    token: Option<Any>,
}

/// Build the DER request for a SHA-256 imprint of `data`.
pub fn request(data: &[u8]) -> Result<Vec<u8>> {
    use sha2::Digest;
    let digest: [u8; 32] = sha2::Sha256::digest(data).into();
    request_for_digest(&digest)
}

/// The same, for a digest already computed.
///
/// ⚠⚠ **A DOCUMENT TIMESTAMP MUST USE THIS ONE.** `prepare()` has already taken
/// the SHA-256 over the two `/ByteRange` spans, and hashing that digest AGAIN
/// would timestamp a hash of a hash — a token that verifies against nothing a
/// reader computes. The two entry points exist so the difference is a choice
/// rather than an accident.
pub fn request_for_digest(digest: &[u8; 32]) -> Result<Vec<u8>> {
    let req = TimeStampReq {
        version: 1,
        message_imprint: MessageImprint {
            // ⚠ SHA-2 identifiers omit parameters (RFC 5754), as in `signer.rs`.
            hash_algorithm: spki::AlgorithmIdentifierOwned {
                oid: const_oid::db::rfc5912::ID_SHA_256,
                parameters: None,
            },
            hashed_message: OctetString::new(digest.to_vec())
                .map_err(|e| IdError::Unreadable(format!("imprint: {e}")))?,
        },
        cert_req: true,
    };
    req.to_der()
        .map_err(|e| IdError::Unreadable(format!("timestamp request: {e}")))
}

/// Pull the `timeStampToken` out of a TSA's reply.
///
/// ⚠⚠ **The status is checked FIRST and a non-zero one is an ERROR, not an
/// absent token.** A TSA that refuses answers with `status = rejection` and no
/// token; treating that as "no timestamp available" would silently produce an
/// untimestamped signature for a user who asked for one.
pub fn token_from_response(der: &[u8]) -> Result<Vec<u8>> {
    let resp = TimeStampResp::from_der(der)
        .map_err(|e| IdError::Unreadable(format!("the timestamp reply could not be read: {e}")))?;
    // RFC 3161 §2.4.2: 0 = granted, 1 = grantedWithMods. Anything else failed.
    let status: u32 = resp
        .status
        .status
        .as_bytes()
        .iter()
        .fold(0u32, |acc, b| (acc << 8) | u32::from(*b));
    if status > 1 {
        return Err(IdError::Unreadable(format!(
            "the timestamp authority refused the request (PKIStatus {status})"
        )));
    }
    let token = resp
        .token
        .ok_or_else(|| IdError::Unreadable("the timestamp authority returned no token".into()))?;
    token
        .to_der()
        .map_err(|e| IdError::Unreadable(format!("timestamp token: {e}")))
}

/// Ask a timestamp authority to sign the time for `data`.
///
/// ⚠ `data` is the SIGNATURE VALUE, not the document — see the header.
///
/// ⚠⚠ **Every failure is an error and none is a shrug.** If a user asked for a
/// timestamp, a signature without one is not a lesser success; it is a different
/// artefact that will read differently to every recipient, for years.
pub async fn fetch(url: &str, data: &[u8]) -> Result<Vec<u8>> {
    post(url, request(data)?).await
}

/// Ask a timestamp authority to sign the time for an already-computed digest.
///
/// ⚠ For a `/DocTimeStamp`, whose imprint is the document's own `/ByteRange`
/// digest — see `request_for_digest`.
pub async fn fetch_over_digest(url: &str, digest: &[u8; 32]) -> Result<Vec<u8>> {
    post(url, request_for_digest(digest)?).await
}

async fn post(url: &str, body: Vec<u8>) -> Result<Vec<u8>> {
    let client = reqwest::Client::builder()
        // ⚠ A TSA that hangs must not hang the signing. Thirty seconds is
        // generous for a request that is one round trip and a few kilobytes.
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| IdError::Io(format!("http client: {e}")))?;
    let resp = client
        .post(url)
        .header("Content-Type", "application/timestamp-query")
        .body(body)
        .send()
        .await
        .map_err(|e| IdError::Io(format!("the timestamp authority could not be reached: {e}")))?;
    if !resp.status().is_success() {
        return Err(IdError::Io(format!(
            "the timestamp authority answered {}",
            resp.status()
        )));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| IdError::Io(format!("the timestamp reply could not be read: {e}")))?;
    token_from_response(&bytes)
}

/// The certificates a timestamp token carries.
///
/// ## ⚠⚠ WHY THIS IS NEEDED FOR LTV
///
/// A `/DocTimeStamp` is itself a signature, and it becomes checkable-for-ever on
/// the same terms as any other: its chain and its revocation answers have to be
/// in the document's `/DSS`. The chain travels inside the token (that is what
/// `certReq` asked for), so it can be lifted out rather than fetched.
///
/// ⚠⚠ **RETURNED IN THE TOKEN'S OWN ORDER, WHICH IS NOT LEAF-FIRST.** A CMS
/// `certificates` field is a SET OF, and DER sorts a SET by its members'
/// encodings — so position means nothing. Use `signer_in` to find the leaf and
/// match issuers by SIGNATURE, never by index. (Assuming index 0 was the leaf
/// cost one silently-skipped OCSP lookup in the gate.)
#[cfg(test)]
pub fn certificates_in(token: &[u8]) -> Result<Vec<x509_cert::certificate::Certificate>> {
    use cms::content_info::ContentInfo;
    use cms::signed_data::SignedData;
    let info = ContentInfo::from_der(token)
        .map_err(|e| IdError::Unreadable(format!("the timestamp token could not be read: {e}")))?;
    let signed: SignedData = info
        .content
        .decode_as()
        .map_err(|e| IdError::Unreadable(format!("the token's SignedData could not be read: {e}")))?;
    let Some(set) = signed.certificates else {
        return Ok(Vec::new());
    };
    Ok(set
        .0
        .as_slice()
        .iter()
        .filter_map(|c| match c {
            cms::cert::CertificateChoices::Certificate(cert) => Some(cert.clone()),
            _ => None,
        })
        .collect())
}

/// The certificate that actually signed the token, and the rest of its chain.
///
/// ⚠ Found through the `SignerInfo`'s own identifier, exactly as `pdf/verify.rs`
/// does for a document signature — the one correct way to say "this is the
/// signer" when a blob carries several certificates.
#[cfg(test)]
pub fn signer_in(
    token: &[u8],
) -> Result<(x509_cert::certificate::Certificate, Vec<x509_cert::certificate::Certificate>)> {
    use cms::content_info::ContentInfo;
    use cms::signed_data::{SignedData, SignerIdentifier};
    let all = certificates_in(token)?;
    let info = ContentInfo::from_der(token)
        .map_err(|e| IdError::Unreadable(format!("token: {e}")))?;
    let signed: SignedData = info
        .content
        .decode_as()
        .map_err(|e| IdError::Unreadable(format!("token SignedData: {e}")))?;
    let si = signed
        .signer_infos
        .0
        .as_slice()
        .first()
        .ok_or_else(|| IdError::Unreadable("the token has no SignerInfo".into()))?;
    let leaf = match &si.sid {
        SignerIdentifier::IssuerAndSerialNumber(isn) => all.iter().find(|c| {
            c.tbs_certificate().issuer() == &isn.issuer
                && c.tbs_certificate().serial_number() == &isn.serial_number
        }),
        SignerIdentifier::SubjectKeyIdentifier(ski) => all.iter().find(|c| {
            matches!(
                c.tbs_certificate().get_extension::<x509_cert::ext::pkix::SubjectKeyIdentifier>(),
                Ok(Some((_, found))) if found.0.as_bytes() == ski.0.as_bytes()
            )
        }),
    }
    .cloned()
    .ok_or_else(|| IdError::Unreadable("the token's signer certificate is not in it".into()))?;
    Ok((leaf, all))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_request_is_der_and_carries_a_sha256_imprint() {
        let der = request(b"anything").unwrap();
        let back = TimeStampReq::from_der(&der).expect("our own request must parse");
        assert_eq!(back.version, 1);
        assert!(back.cert_req, "certReq must be TRUE or a validator cannot see the TSA's cert");
        assert_eq!(back.message_imprint.hash_algorithm.oid, const_oid::db::rfc5912::ID_SHA_256);
        assert_eq!(back.message_imprint.hashed_message.as_bytes().len(), 32);
    }

    /// ⚠ The imprint must be over the DATA, not over something this module made
    /// up. Checked against an independent SHA-256 of the same bytes.
    #[test]
    fn the_imprint_is_the_digest_of_the_data() {
        use sha2::Digest;
        let der = request(b"the signature value").unwrap();
        let back = TimeStampReq::from_der(&der).unwrap();
        let expected: [u8; 32] = sha2::Sha256::digest(b"the signature value").into();
        assert_eq!(back.message_imprint.hashed_message.as_bytes(), &expected);
    }

    /**
     * ⚠⚠ A REFUSAL MUST BE AN ERROR. A TSA that declines answers with a
     * non-zero `PKIStatus` and no token; reading that as "no timestamp
     * available" would hand back an untimestamped signature to a user who asked
     * for one — and they would only find out from a recipient, years later.
     */
    #[test]
    fn a_rejection_is_an_error_and_not_an_absent_token() {
        // TimeStampResp ::= SEQUENCE { PKIStatusInfo ::= SEQUENCE { status 2 } }
        let rejected = [0x30u8, 0x05, 0x30, 0x03, 0x02, 0x01, 0x02];
        let err = token_from_response(&rejected).unwrap_err();
        assert!(err.to_string().contains("refused"), "{err}");
    }

    #[test]
    fn a_granted_status_with_no_token_is_still_an_error() {
        let empty = [0x30u8, 0x05, 0x30, 0x03, 0x02, 0x01, 0x00];
        let err = token_from_response(&empty).unwrap_err();
        assert!(err.to_string().contains("no token"), "{err}");
    }

    /**
     * ⚠⚠⚠ THE REAL ONE — a live timestamp authority, over the network.
     *
     * `#[ignore]`d: a test that needs the internet must not fail a build on a
     * plane or in an air-gapped CI. ⚠ It is NOT skipped silently on error
     * either — run it and it either gets a token or says why.
     *
     * ```bash
     * cargo test live_timestamp -- --ignored --nocapture
     * ```
     */
    #[test]
    #[ignore = "needs the network — talks to a real timestamp authority"]
    fn live_timestamp_from_a_real_authority() {
        let url = std::env::var("REDLINE_TSA_URL")
            .unwrap_or_else(|_| "http://timestamp.digicert.com".to_string());
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let token = rt
            .block_on(fetch(&url, b"a signature value, for the purposes of asking"))
            .unwrap_or_else(|e| panic!("{url}: {e}"));
        eprintln!("token from {url}: {} bytes", token.len());
        assert!(token.len() > 500, "a token with a TSA certificate in it is kilobytes, not {}", token.len());
        // ⚠ It must be a CMS ContentInfo — the same shape as our own signature —
        // or it cannot go into `unsignedAttrs`.
        let info = cms::content_info::ContentInfo::from_der(&token)
            .expect("a timestamp token is a CMS ContentInfo");
        assert_eq!(info.content_type, const_oid::db::rfc5911::ID_SIGNED_DATA);
    }
}
