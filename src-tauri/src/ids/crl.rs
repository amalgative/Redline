//! CRL — the other way to ask "has this certificate been revoked?" —
//! `spec_hard.md` §H6.3 Phase 4's remaining half.
//!
//! ## ⚠⚠⚠ A CRL ANSWERS BY ABSENCE, AND THAT IS WHY IT IS DANGEROUS
//!
//! OCSP is asked about **one** certificate and answers about that certificate:
//! `good` is an affirmative statement somebody signed. A CRL is a list of the
//! revoked, and the answer for everybody else is *"not in the list"* — a
//! **negative**, and a negative is satisfied by every kind of failure:
//!
//! - a CRL from 2019 does not list a certificate revoked last week;
//! - a CRL truncated by a proxy does not list anything after the cut;
//! - a CRL scoped to a different issuer does not list this certificate at all;
//! - an empty file is, structurally, a list containing no revocations.
//!
//! **Each of those reads as "good" to a reader that only looks for the serial.**
//! So an absence is evidence here ONLY when all of the following hold, and
//! anything short of them is `Unknown`, never `Good`:
//!
//!  1. the list's signature verifies against the issuer we were handed;
//!  2. the list's `issuer` NAME is that issuer — a CA can publish lists scoped
//!     to things other than the certificates it signs;
//!  3. `nextUpdate` is present and still in the future — a list that has expired
//!     says nothing about today;
//!  4. `thisUpdate` is not in the future.
//!
//! ▶ This is §H6.4 — *"claiming a good signature is bad is the worst error this
//! app can make"* — turned around: **claiming a revoked certificate is good is
//! the worst error THIS module can make**, and it is the error that arrives for
//! free if you write the obvious loop.
//!
//! ## ⚠⚠ WHY THE FALLBACK ORDER IS OCSP FIRST
//!
//! Not preference — freshness. An OCSP response is generated for the question
//! and is minutes old; a CRL is a periodic publication that may be a week stale
//! and still perfectly valid. So OCSP is asked first, and a CRL answers only
//! when OCSP could not — the certificate names no responder, or the responder
//! could not be reached.
//!
//! ⚠⚠ **A `Revoked` from OCSP is never retried against a CRL.** Falling back on
//! a bad answer rather than on no answer would let a certificate that a
//! responder says is revoked be laundered into `Good` by a CRL that predates the
//! revocation. The fallback is on `Unknown` alone.
//!
//! ## ⚠ IT IS NOT HAND-ROLLED, UNLIKE OCSP AND RFC 3161
//!
//! Those two are hand-rolled because `x509-ocsp` would drag in a second
//! `der`/`x509-cert` stack. `x509-cert 0.3` already carries
//! `crl::CertificateList` and `ext::pkix::CrlDistributionPoints` — the same
//! version this build uses everywhere else — so there is nothing to hand-roll
//! and no second ASN.1 world.

use x509_cert::certificate::Certificate;
use x509_cert::crl::CertificateList;
use x509_cert::der::{Decode, Encode};

use super::ocsp::Status;

/**
 * ⚠⚠ **A CRL IS UNBOUNDED AND SOME REAL ONES ARE HUGE.** Adobe's own list has
 * been tens of megabytes. This one is fetched over the network from an address
 * written in an attacker-supplied certificate, and — worse — an LTV run EMBEDS
 * what it fetches, so an unbounded read is an unbounded PDF.
 *
 * ⚠ Refusing past the cap is reported as `Unknown` by name, never truncated:
 * half a CRL is a list with revocations missing from the end, which is the
 * absence problem in its most convincing form.
 */
pub const MAX_CRL_BYTES: usize = 5 * 1024 * 1024;

/// The HTTP(S) distribution points named by a certificate, in order.
///
/// ⚠ `ldap://` and every other scheme are dropped rather than attempted. A CA
/// that publishes only over LDAP yields an empty list and the caller reports
/// `Unknown` — which is true, and better than a fetch error pretending to be a
/// protocol decision.
///
/// ⚠ A distribution point carrying a `cRLIssuer` is SKIPPED: that is an
/// indirect CRL, signed by somebody other than the certificate's issuer, and
/// this build has no way to decide whether that somebody is entitled to speak
/// for it. Following it would mean accepting a revocation answer from a party
/// nothing has authorised.
pub fn distribution_points(leaf: &Certificate) -> Vec<String> {
    use x509_cert::ext::pkix::name::{DistributionPointName, GeneralName};
    use x509_cert::ext::pkix::CrlDistributionPoints;

    let Ok(Some((_, points))) = leaf.tbs_certificate().get_extension::<CrlDistributionPoints>() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for dp in &points.0 {
        if dp.crl_issuer.is_some() {
            continue;
        }
        let Some(DistributionPointName::FullName(names)) = &dp.distribution_point else {
            continue;
        };
        for name in names {
            if let GeneralName::UniformResourceIdentifier(u) = name {
                let u = u.as_str();
                if u.starts_with("http://") || u.starts_with("https://") {
                    out.push(u.to_string());
                }
            }
        }
    }
    out
}

/// Fetch a CRL for `leaf` and answer from it, keeping the raw list.
///
/// ⚠ The bytes come back for the same reason OCSP's do: a `/DSS` stores the
/// LIST, not our verdict. A conclusion is not evidence.
///
/// ⚠ Every distribution point is tried in turn, and the FIRST believable answer
/// wins. A CA that publishes the same list at two addresses is the common case;
/// stopping at the first unreachable one would report `Unknown` for a
/// certificate whose second address works.
pub async fn check_with_response(
    leaf: &Certificate,
    issuer: &Certificate,
) -> (Status, Option<Vec<u8>>) {
    let urls = distribution_points(leaf);
    if urls.is_empty() {
        return (
            Status::Unknown("the certificate names no CRL this build can fetch".into()),
            None,
        );
    }
    let now = now_epoch();
    let mut last = String::new();
    for url in &urls {
        match fetch(url).await {
            Ok(bytes) => {
                let status = parse_and_verify(&bytes, leaf, issuer, now);
                match status {
                    // ⚠ Both believed answers stop the search AND keep the bytes.
                    // A `Revoked` must not fall through to the next address,
                    // where a staler list might not list it yet.
                    Status::Good | Status::Revoked(_) => return (status, Some(bytes)),
                    Status::Unknown(why) => last = format!("{url}: {why}"),
                }
            }
            Err(why) => last = format!("{url}: {why}"),
        }
    }
    (Status::Unknown(last), None)
}

async fn fetch(url: &str) -> std::result::Result<Vec<u8>, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("http client: {e}"))?;
    let resp = client.get(url).send().await.map_err(|e| format!("could not be reached: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("answered {}", resp.status()));
    }
    /*
     * ⚠ The declared length is checked BEFORE the body is read, so a
     * multi-hundred-megabyte list is refused rather than downloaded and then
     * rejected. ⚠ It is not trusted on its own — a missing or lying
     * `Content-Length` is caught by the check on the actual bytes below.
     */
    if let Some(len) = resp.content_length() {
        if len > MAX_CRL_BYTES as u64 {
            return Err(format!("is {len} bytes, over this build's {MAX_CRL_BYTES}-byte limit"));
        }
    }
    let bytes = resp.bytes().await.map_err(|e| format!("could not be read: {e}"))?;
    if bytes.len() > MAX_CRL_BYTES {
        return Err(format!("is {} bytes, over this build's {MAX_CRL_BYTES}-byte limit", bytes.len()));
    }
    Ok(bytes.to_vec())
}

/// Decode a CRL, verify it, and look `leaf` up in it.
///
/// ⚠ `now` is passed in rather than read here so the freshness rules can be
/// tested at a chosen instant. A test that could only assert "not expired yet"
/// against the system clock would start failing on the day the fixture aged out
/// — which is the one day it most needs to be trustworthy.
///
/// ⚠ Split out from the fetch for the same reason OCSP's is: the whole of it is
/// exercised against captured bytes with no network in the way.
pub fn parse_and_verify(der: &[u8], leaf: &Certificate, issuer: &Certificate, now: i64) -> Status {
    // ⚠ The profile is named explicitly. `CertificateList` is generic over it
    // and inference has nothing to go on here, so this does not compile without
    // it — RFC 5280 is the one this build reads.
    let Ok(crl) = CertificateList::<x509_cert::certificate::Rfc5280>::from_der(der) else {
        return Status::Unknown("the CRL is not valid DER".into());
    };
    let tbs = &crl.tbs_cert_list;

    /*
     * ⚠⚠⚠ (1) THE SIGNATURE, BEFORE ANYTHING IS BELIEVED — and before the
     * serial is looked up, so that a forged list cannot be read at all rather
     * than being read and then discarded.
     */
    let Ok(signed) = tbs.to_der() else {
        return Status::Unknown("the CRL's contents could not be re-encoded".into());
    };
    let Some(sig) = crl.signature.as_bytes() else {
        return Status::Unknown("the CRL's signature is not whole bytes".into());
    };
    if !crate::pdf::verify::rsa_verify(issuer, &signed, sig, &crl.signature_algorithm.oid) {
        return Status::Unknown("the CRL's signature did not verify against the issuer".into());
    }

    /*
     * ⚠⚠ (2) SCOPE. The signature proves the issuer published this list; it does
     * NOT prove the list is about the certificates that issuer signs. A CA may
     * publish several, and one scoped elsewhere legitimately omits this
     * certificate — an absence that means nothing.
     */
    if tbs.issuer != *issuer.tbs_certificate().subject() {
        return Status::Unknown(format!(
            "the CRL was issued by {} but this certificate was issued by {}",
            tbs.issuer,
            issuer.tbs_certificate().subject()
        ));
    }

    /*
     * ⚠⚠ (3) AND (4) FRESHNESS. An expired list does not say a certificate is
     * unrevoked today — it says it was unrevoked when the list was published,
     * which is a different claim and not the one a caller is asking for.
     *
     * ⚠ `nextUpdate` is OPTIONAL in RFC 5280 and its absence is treated as a
     * refusal, not as "never expires". A list with no stated end has no moment
     * at which it stops being evidence, which is exactly the property that makes
     * a stale one look current for ever.
     */
    let this_update = tbs.this_update.to_unix_duration().as_secs() as i64;
    if this_update > now + CLOCK_SLACK {
        return Status::Unknown("the CRL is dated in the future".into());
    }
    let Some(next) = tbs.next_update else {
        return Status::Unknown("the CRL states no nextUpdate, so it cannot be known to be current".into());
    };
    let next_update = next.to_unix_duration().as_secs() as i64;
    if next_update + CLOCK_SLACK < now {
        return Status::Unknown(format!(
            "the CRL expired at {next_update} and is no longer evidence about this certificate"
        ));
    }

    /*
     * Only now is an absence worth anything.
     *
     * ⚠ Compared as SERIAL BYTES. A serial is an arbitrary-precision integer —
     * 20 bytes is normal — so comparing it as an i64, or by its `Display`,
     * either overflows or depends on a formatting decision neither side agreed
     * to.
     */
    let wanted = leaf.tbs_certificate().serial_number().as_bytes();
    for entry in tbs.revoked_certificates.iter().flatten() {
        if entry.serial_number.as_bytes() == wanted {
            return Status::Revoked(Some(entry.revocation_date.to_unix_duration().as_secs() as i64));
        }
    }
    Status::Good
}

/**
 * ⚠ Five minutes, matching nothing in particular — it exists because two
 * machines' clocks disagree and a CRL published seconds ago should not read as
 * "dated in the future" on a laptop that is a minute fast. It is deliberately
 * small: a large slack would make an expired list count as current, which is
 * the failure this file is about.
 */
const CLOCK_SLACK: i64 = 300;

fn now_epoch() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> Vec<u8> {
        let p = format!("{}/../fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
        std::fs::read(&p).unwrap_or_else(|e| panic!("{p}: {e} — run tools/make-ca-fixtures.sh"))
    }

    fn cert(name: &str) -> Certificate {
        let pem = String::from_utf8(fixture(name)).unwrap();
        Certificate::from_der(&crate::ids::pem_to_der(&pem).unwrap()).unwrap()
    }

    fn ca() -> Certificate {
        cert("crl-test-ca.pem")
    }
    fn leaf() -> Certificate {
        cert("crl-test-leaf.pem")
    }

    /**
     * An instant inside the fixtures' validity — a day after `thisUpdate`.
     *
     * ⚠⚠ **A CONSTANT, NOT `SystemTime::now()`, AND THAT IS THE WHOLE POINT OF
     * `parse_and_verify` TAKING `now`.** Two of the tests below are about a list
     * being read at the wrong moment, and they are only meaningful if the moment
     * is chosen. Against the system clock, `an_expired_list_is_unknown` would
     * pass for a year and then start failing on the day the fixture aged out —
     * the one day it most needs to be trustworthy — and the "future" test could
     * never be written at all.
     *
     * ⚠ Printed by `tools/make-ca-fixtures.sh`. If the fixtures are
     * regenerated this moves with them: `thisUpdate` 1789002760, `nextUpdate`
     * one year later.
     */
    const WITHIN: i64 = 1_789_100_000;

    #[test]
    fn a_certificate_not_in_a_current_list_is_good() {
        assert_eq!(parse_and_verify(&fixture("crl-good.der"), &leaf(), &ca(), WITHIN), Status::Good);
    }

    #[test]
    fn a_certificate_in_the_list_is_revoked_with_its_date() {
        match parse_and_verify(&fixture("crl-revoked.der"), &leaf(), &ca(), WITHIN) {
            Status::Revoked(Some(at)) => assert!(at > 0, "a revocation date came back: {at}"),
            other => panic!("expected Revoked with a date, got {other:?}"),
        }
    }

    /// ⚠⚠⚠ THE ONE THAT MATTERS. Every check below is a way for a list to fail
    /// to be evidence while still not containing the serial — which is what
    /// "good" looks like to a reader that only searches for it.
    #[test]
    fn an_expired_list_is_unknown_and_not_good() {
        // ⚠ Same bytes that returned Good above, read at a later instant.
        let far_future = WITHIN + 10 * 365 * 24 * 3600;
        match parse_and_verify(&fixture("crl-good.der"), &leaf(), &ca(), far_future) {
            Status::Unknown(why) => assert!(why.contains("expired"), "{why}"),
            other => panic!("an expired CRL must not answer {other:?}"),
        }
    }

    #[test]
    fn a_list_read_before_it_was_issued_is_unknown() {
        match parse_and_verify(&fixture("crl-good.der"), &leaf(), &ca(), WITHIN - 10 * 365 * 24 * 3600) {
            Status::Unknown(why) => assert!(why.contains("future"), "{why}"),
            other => panic!("a future-dated CRL must not answer {other:?}"),
        }
    }

    #[test]
    fn a_tampered_list_does_not_verify() {
        let mut der = fixture("crl-good.der");
        // ⚠ The LAST byte, which is inside the signature: flipping a byte in
        // the body could land in a padding region and change nothing, and a
        // test that mutated nothing would pass while proving nothing.
        let last = der.len() - 1;
        der[last] ^= 0xff;
        match parse_and_verify(&der, &leaf(), &ca(), WITHIN) {
            Status::Unknown(why) => assert!(why.contains("signature"), "{why}"),
            other => panic!("a tampered CRL must not answer {other:?}"),
        }
    }

    /**
     * ⚠⚠⚠ **THE SIGNATURE PROVES WHICH *KEY* SIGNED, NOT WHAT THE SIGNER CALLED
     * ITSELF — AND THIS TEST EXISTS BECAUSE A MUTATION PROVED THE SCOPE CHECK
     * VACUOUS.** Disabling `tbs.issuer != issuer.subject` broke nothing: every
     * other test here is refused by the signature check first, so the scope
     * check had no test at all while looking thoroughly guarded.
     *
     * `crl-test-ca-alias.pem` is the CA's OWN public key under a different
     * subject. The CRL's signature verifies against it perfectly — same key —
     * and the list is nevertheless not about the certificates that certificate
     * names itself the issuer of. Only the scope check refuses it.
     *
     * ▶ The general shape: a signature answers "who holds the key", and a
     * question about SCOPE needs its own answer.
     */
    #[test]
    fn a_list_signed_by_the_right_key_under_the_wrong_name_is_unknown() {
        let alias = cert("crl-test-ca-alias.pem");
        match parse_and_verify(&fixture("crl-good.der"), &leaf(), &alias, WITHIN) {
            Status::Unknown(why) => assert!(
                why.contains("issued by"),
                "it must refuse on SCOPE and say so, not on the signature: {why}"
            ),
            other => panic!("a CRL scoped to another name must not answer {other:?}"),
        }
    }

    #[test]
    fn a_list_from_the_wrong_authority_is_unknown() {
        // ⚠ Verified against a certificate that did not sign it: the signature
        // check refuses first, which is the order this file requires.
        let other = cert("chain-test-root.pem");
        match parse_and_verify(&fixture("crl-good.der"), &leaf(), &other, WITHIN) {
            Status::Unknown(_) => {}
            other => panic!("a CRL checked against the wrong CA must not answer {other:?}"),
        }
    }

    #[test]
    fn garbage_is_unknown_rather_than_a_panic() {
        for bad in [&b""[..], &b"not der at all"[..], &[0x30, 0x82, 0xff, 0xff][..]] {
            match parse_and_verify(bad, &leaf(), &ca(), WITHIN) {
                Status::Unknown(_) => {}
                other => panic!("{bad:?} answered {other:?}"),
            }
        }
    }

    #[test]
    fn distribution_points_are_read_from_the_certificate() {
        let urls = distribution_points(&leaf());
        assert!(
            urls.iter().any(|u| u.starts_with("http")),
            "the test leaf should name an http CRL: {urls:?}"
        );
    }

    #[test]
    fn a_self_signed_certificate_names_none() {
        // ⚠ The IDs this app generates issue themselves and carry no CDP, so
        // there is nothing to fetch — the same fact `responder_url` reports for
        // OCSP, and it must not read as an error.
        assert!(distribution_points(&cert("chain-test-root.pem")).is_empty());
    }
}
