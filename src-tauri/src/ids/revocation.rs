//! "Has this certificate been revoked?" — asked over OCSP, then over a CRL.
//!
//! ## ⚠⚠ WHY THERE IS A MODULE HERE AND NOT JUST A CALL
//!
//! Two places ask the question — the Signatures panel's revocation check and
//! the LTV gather — and before this they each called `ocsp::check` directly. A
//! fallback added at one call site and not the other is invisible: both
//! compile, both return a `Status`, and the one that was missed silently keeps
//! reporting `unknown` for every certificate that publishes only a CRL. The
//! order and the rule live in one place so there is only one of them.
//!
//! ## ⚠⚠⚠ THE RULE: FALL BACK ON *NO ANSWER*, NEVER ON A *BAD ANSWER*
//!
//! `Unknown` means we could not ask — no responder named, unreachable, the
//! reply did not verify. Asking somewhere else is exactly right.
//!
//! `Revoked` means somebody with the authority to say so has said so. Retrying
//! that against a CRL would let a stale list — one published before the
//! revocation — turn it back into `Good`. **That is laundering a bad answer
//! through a slower channel**, and it is the single most dangerous thing this
//! file could be made to do by someone "improving" the fallback into a
//! best-of-two.
//!
//! ⚠ `Good` is not retried either, for the mirror-image reason: there is
//! nothing to improve, and a CRL that disagreed would only be older.

use x509_cert::certificate::Certificate;

use super::ocsp::Status;

/// Which channel actually answered.
///
/// ⚠ Reported to the user, not just used internally. *"Good, checked live
/// against the responder a moment ago"* and *"good, according to a list the CA
/// published six days ago"* are different degrees of confidence, and a panel
/// that shows both as a green tick has flattened something the reader would
/// want.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Ocsp,
    Crl,
    /// Nothing answered. ⚠ Always paired with `Status::Unknown`.
    None,
}

impl Source {
    /// The wire spelling, for the report that crosses to the UI.
    pub fn as_str(self) -> &'static str {
        match self {
            Source::Ocsp => "ocsp",
            Source::Crl => "crl",
            Source::None => "",
        }
    }
}

/// What was learned, and the evidence for it.
pub struct Answer {
    pub status: Status,
    pub source: Source,
    /// The responder's raw reply, kept only when it was believed.
    pub ocsp: Option<Vec<u8>>,
    /// The raw CRL, kept only when it was believed.
    ///
    /// ⚠ Separate from `ocsp` rather than one "evidence" blob, because a `/DSS`
    /// stores them in **different arrays** — `/OCSPs` and `/CRLs`. A validator
    /// reading a CRL out of `/OCSPs` does not find an OCSP response; it finds
    /// nothing it can use, and reports the signature as not LTV-enabled without
    /// saying why.
    pub crl: Option<Vec<u8>>,
}

/**
 * Whether a CRL is worth asking after this OCSP result.
 *
 * ⚠ Split out as a pure function ON PURPOSE. The fetch around it cannot be unit
 * tested without a network, but **this is the part that can be wrong in a way
 * that matters**, and it is exhaustively tested below. A rule embedded in an
 * async call site would be reachable only through a responder.
 */
pub fn should_fall_back(ocsp: &Status) -> bool {
    match ocsp {
        Status::Unknown(_) => true,
        // ⚠ Written out rather than `_ => false` so that a future variant of
        // `Status` fails to compile here instead of silently defaulting to "do
        // not ask" — or, worse, to "ask".
        Status::Good | Status::Revoked(_) => false,
    }
}

/// Ask about `leaf`, OCSP first.
pub async fn check(leaf: &Certificate, issuer: &Certificate) -> Answer {
    let (status, raw) = super::ocsp::check_with_response(leaf, issuer).await;
    if !should_fall_back(&status) {
        return Answer { status, source: Source::Ocsp, ocsp: raw, crl: None };
    }

    let ocsp_why = match &status {
        Status::Unknown(why) => why.clone(),
        _ => String::new(),
    };
    let (crl_status, crl_raw) = super::crl::check_with_response(leaf, issuer).await;
    match crl_status {
        Status::Unknown(crl_why) => Answer {
            /*
             * ⚠⚠ BOTH reasons, not the last one. "the certificate names no OCSP
             * responder" and "the certificate names no CRL this build can fetch"
             * are a complete explanation together and a misleading half each: a
             * user shown only the CRL failure would go looking for a CRL
             * problem on a certificate whose real answer is that nothing about
             * it can be checked at all.
             */
            status: Status::Unknown(format!("OCSP: {ocsp_why}; CRL: {crl_why}")),
            source: Source::None,
            ocsp: None,
            crl: None,
        },
        answered => Answer { status: answered, source: Source::Crl, ocsp: None, crl: crl_raw },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ⚠⚠⚠ The rule, stated as a test rather than as a comment. A best-of-two
    /// fallback is a natural-looking "improvement" that would break exactly
    /// this, and it would break it silently.
    #[test]
    fn only_an_unanswered_question_is_asked_again() {
        assert!(should_fall_back(&Status::Unknown("unreachable".into())));
        assert!(should_fall_back(&Status::Unknown(String::new())));

        assert!(
            !should_fall_back(&Status::Revoked(Some(1))),
            "a REVOKED certificate must never be re-asked — a stale CRL would launder it into good",
        );
        assert!(!should_fall_back(&Status::Revoked(None)));
        assert!(!should_fall_back(&Status::Good));
    }

    #[test]
    fn the_wire_spelling_of_a_source_is_stable() {
        // ⚠ The UI switches on these strings; they are an interface, not a
        // debug convenience.
        assert_eq!(Source::Ocsp.as_str(), "ocsp");
        assert_eq!(Source::Crl.as_str(), "crl");
        assert_eq!(Source::None.as_str(), "");
    }
}
