//! Long-term validation — gathering what a `/DSS` needs.
//!
//! ## ⚠⚠⚠ ONE OCSP RESPONSE PER CERTIFICATE IN THE PATH
//!
//! This module exists because getting that wrong is invisible. A `/DSS` holding
//! the whole chain and **one** response — for the leaf — is not LTV, and Acrobat
//! reports it as *"Signature is not LTV enabled"* without saying which piece is
//! absent. PAdES wants a response for **every certificate up to but not
//! including the trust anchor**, so a two-deep chain needs two.
//!
//! ▶ Measured 2026-09-09: adding the intermediate's response took Acrobat's
//! `LTVStatus` from 2 (**not** enabled) to 1 (enabled). ⚠ The numbers are not
//! ordinal; read `LTVStatusText`.
//!
//! ## ⚠⚠ WHAT IT DOES *NOT* DO, AND WILL NOT PRETEND TO
//!
//! - ~~**No CRL fallback.**~~ ✅ **Built 2026-09-09.** A certificate that names
//!   no OCSP responder, or whose responder cannot be reached, is asked for
//!   again over its CRL — see `ids/revocation.rs` for the order and the one
//!   rule that matters (fall back on *no answer*, never on a *bad* one).
//! - ~~**It does not fetch missing intermediates.**~~ ✅ **Built 2026-09-09.**
//!   A chain that stops because a certificate is not in the document now
//!   follows that certificate's own `caIssuers` URL — see `ids/aia.rs`.
//!   ⚠⚠ A fetched certificate completes a PATH; it never becomes a trust
//!   anchor, and it is signature-verified against the child that named it
//!   before it is used at all.
//! - **A failed responder is not skipped quietly.** Every gap is returned, so a
//!   caller can tell the user their document will not be long-term valid rather
//!   than writing a `/DSS` that looks complete.

use x509_cert::certificate::Certificate;
use x509_cert::der::Encode;

use super::Result;

/// What was gathered, and what was missed.
pub struct Gathered {
    /// DER certificates of the path, leaf first.
    pub certs: Vec<Vec<u8>>,
    /// DER `OCSPResponse` blobs, one per certificate that had a responder.
    pub ocsps: Vec<Vec<u8>>,
    /// DER `CertificateList` blobs, for the certificates answered by a CRL.
    ///
    /// ⚠⚠ **A SEPARATE LIST, because `/DSS` keeps them in a separate array.**
    /// Putting a CRL in `/OCSPs` does not degrade to "one fewer response" — the
    /// validator finds something it cannot parse as a response where it expects
    /// one, and reports the signature as not LTV-enabled without saying why.
    pub crls: Vec<Vec<u8>>,
    /// ⚠ **Why the path is incomplete, when it is.** Returned rather than
    /// logged: a `/DSS` written over a partial answer looks exactly like one
    /// written over a whole answer, and only this list can tell them apart.
    pub gaps: Vec<String>,
}

impl Gathered {
    /// ⚠ Not `is_ok()`. A caller must decide what an incomplete path means for
    /// them — writing the `/DSS` anyway is often right, and claiming long-term
    /// validity for it is not.
    pub fn complete(&self) -> bool {
        self.gaps.is_empty()
    }
}

/// Walk `leaf` up through `pool`, collecting each certificate and its
/// revocation answer.
///
/// ⚠ `pool` is the certificates in the signature plus any the user trusts —
/// attacker-supplied in the general case, so each link is verified by SIGNATURE
/// before it is followed, exactly as `pdf/verify.rs` does.
pub async fn gather(leaf: &Certificate, pool: &[Certificate]) -> Result<Gathered> {
    /*
     * ⚠⚠ **The document's certificates plus anything the chain's own AIA can
     * supply.** Many signers embed the leaf alone, and a path that stops at a
     * missing intermediate is reported as incomplete — correctly, and
     * uselessly, because the missing certificate is public and its address is
     * written in the certificate below it.
     *
     * ⚠⚠⚠ **This ADDS TO THE POOL, NOT TO THE TRUST STORE.** The pool is
     * "certificates that exist"; trust is still only what the user chose. A
     * fetched certificate is verified against the child that named it before it
     * is used, so it cannot introduce a link nobody signed.
     *
     * ⚠ It reaches the network, so it may only run from something the user
     * pressed. `add_ltv` is a button; verification on open must never call it.
     */
    let mut pool = pool.to_vec();
    pool.extend(super::aia::complete_chain(leaf, &pool).await);
    let pool = &pool[..];

    let mut certs = Vec::new();
    let mut ocsps = Vec::new();
    let mut crls = Vec::new();
    let mut gaps = Vec::new();
    let mut current = leaf.clone();
    // ⚠ Bounded: a certificate pool can contain a loop, and this walks
    // attacker-supplied data.
    for _ in 0..8 {
        certs.push(
            current
                .to_der()
                .map_err(|e| super::IdError::Unreadable(format!("certificate: {e}")))?,
        );
        let subject = current.tbs_certificate().subject().to_string();
        if current.tbs_certificate().subject() == current.tbs_certificate().issuer() {
            // ⚠ The root issues itself: there is nobody to ask, and no
            // validator expects a response for it. Not a gap.
            break;
        }
        let Some(issuer) = pool.iter().find(|c| {
            c.tbs_certificate().subject() == current.tbs_certificate().issuer()
                && crate::pdf::verify::signed_by_pub(&current, c)
        }) else {
            gaps.push(format!("the certificate that issued {subject} is not in the document"));
            break;
        };
        /*
         * ⚠ The RAW answer is what a `/DSS` stores — a verdict is not evidence,
         * and a reader opening this in ten years must be able to check it.
         * ⚠ Through `revocation::check`, so OCSP-then-CRL is decided in ONE
         * place. Calling `ocsp::check_with_response` here again is how the
         * fallback would come to exist at one call site and not the other.
         */
        let answer = super::revocation::check(&current, issuer).await;
        match answer.status {
            super::ocsp::Status::Good => match (answer.ocsp, answer.crl) {
                (Some(der), _) => ocsps.push(der),
                (None, Some(der)) => crls.push(der),
                (None, None) => gaps.push(format!("no revocation response was kept for {subject}")),
            },
            super::ocsp::Status::Revoked(_) => {
                // ⚠ Recorded as a GAP, not silently embedded: a document whose
                // signer's certificate is revoked should not be dressed up as
                // long-term valid.
                gaps.push(format!("{subject} has been REVOKED"));
            }
            super::ocsp::Status::Unknown(why) => {
                gaps.push(format!("revocation for {subject} could not be established — {why}"));
            }
        }
        current = issuer.clone();
    }
    Ok(Gathered { certs, ocsps, crls, gaps })
}
