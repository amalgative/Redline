//! DocuSign — `spec_hard.md` §H6b. **A third-party SaaS integration, not
//! cryptography.**
//!
//! ## ⚠⚠⚠ THIS MODULE UPLOADS THE USER'S DRAWING TO A COMPANY
//!
//! Every other `§H` feature computes an answer locally. This one does not. For
//! an AEC firm that is a client-confidentiality decision rather than a
//! preference, and it is **irreversible**: a drawing sent to the wrong envelope
//! cannot be recalled from the recipient's inbox.
//!
//! Three rules follow, and none is negotiable (§H6b.1):
//!
//! 1. **Explicit confirmation per send**, naming the file, the recipients and
//!    the destination. Same rule as revocation checking — a button, because it
//!    tells a third party something — except this is the document itself.
//! 2. ⚠⚠ **NOTHING HERE IS EVER A CONDUCTOR ACTION.** `id_import` and
//!    `id_generate` are kept out of that registry because their params cross the
//!    MCP bridge and land in macro JSON. The reason here is larger: an action
//!    named *"send this document to DocuSign"* in a tool list is the exact shape
//!    an injected instruction goes looking for, and the consequence is not a bad
//!    local edit — it is a client's drawing in a stranger's inbox.
//! 3. **No silent retry.** A send that failed is reported, never re-attempted,
//!    because *"did it go?"* must have exactly one answer.
//!
//! ## ⚠⚠ WHAT IS PROVEN HERE, AND WHAT IS NOT
//!
//! The pure parts — PKCE, the authorisation URL, the tab coordinate flip, the
//! envelope shape — are tested properly. **That DocuSign's real API accepts what
//! this emits is NOT tested and cannot be** without the owner's integration key.
//!
//! ⚠⚠⚠ A mock we wrote agreeing with a client we wrote is the §H6.4 error in a
//! new costume: *a validator and a signer written by the same person agreeing
//! with each other proves nothing.* Nothing in this module may be described as
//! "working against DocuSign" until §H6b.6's gate has been run by a person.

pub mod auth;
pub mod client;
pub mod commands;
pub mod envelope;
pub mod isolation;
pub mod store;

/// What went wrong. ⚠ Deliberately not `String`: a caller has to be able to tell
/// "the user has not connected an account" from "the network failed" from "they
/// declined", because those are three different things to say on screen.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DsError {
    /// No integration key configured. ⚠ Not an error the app can fix — the key
    /// comes from the owner's DocuSign developer account (§H6b.2).
    NotConfigured,
    /// The user closed the consent page, or the state did not match.
    Declined(String),
    /// The service, or the network, said no.
    Remote(String),
    /// We could not build a legal request. A defect, not a user problem.
    Malformed(String),
}

impl std::fmt::Display for DsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            DsError::NotConfigured => write!(
                f,
                "no DocuSign account is connected. Connect one in Settings before sending."
            ),
            DsError::Declined(why) => write!(f, "the DocuSign sign-in did not complete: {why}"),
            DsError::Remote(why) => write!(f, "DocuSign could not be reached: {why}"),
            DsError::Malformed(why) => write!(f, "the request could not be built: {why}"),
        }
    }
}

pub type Result<T> = std::result::Result<T, DsError>;

/// Which DocuSign to talk to.
///
/// ⚠⚠ **NAMED, NOT A BOOL, AND CARRIED EVERYWHERE.** Demo and production are
/// different hosts with different integration keys and different accounts.
/// §H6b.6 requires the gate to say which one it ran against, because "it
/// worked" against one says nothing at all about the other — and a send to the
/// wrong one either fails confusingly or, worse, actually emails a client from
/// a test account.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Environment {
    Demo,
    Production,
}

impl Environment {
    /// The OAuth host — ⚠ NOT the API host; they differ, and mixing them gives a
    /// 404 that reads like a wrong path.
    pub fn auth_host(self) -> &'static str {
        match self {
            Environment::Demo => "https://account-d.docusign.com",
            Environment::Production => "https://account.docusign.com",
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Environment::Demo => "demo",
            Environment::Production => "production",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ⚠ The two hosts must never be equal, and neither may be empty. A typo
    /// that pointed production at the demo host would send a client's drawing
    /// into a sandbox and report success.
    #[test]
    fn demo_and_production_are_different_hosts() {
        assert_ne!(Environment::Demo.auth_host(), Environment::Production.auth_host());
        assert!(Environment::Demo.auth_host().starts_with("https://"));
        assert!(Environment::Production.auth_host().starts_with("https://"));
        // ⚠ The demo host is the one with the `-d`. Getting this backwards is
        // the whole failure above, and it is one character.
        assert!(Environment::Demo.auth_host().contains("account-d."));
        assert!(!Environment::Production.auth_host().contains("account-d."));
    }

    /// ⚠ Every variant says something a user can act on. "Error" is not a
    /// sentence, and this is the module where the wrong sentence sends somebody
    /// looking for a network problem when they never connected an account.
    #[test]
    fn every_error_explains_itself() {
        for e in [
            DsError::NotConfigured,
            DsError::Declined("closed".into()),
            DsError::Remote("timeout".into()),
            DsError::Malformed("bad tab".into()),
        ] {
            let s = e.to_string();
            assert!(s.len() > 20, "{e:?} says too little: {s}");
            assert!(!s.to_lowercase().starts_with("error"), "{s}");
        }
        assert!(DsError::NotConfigured.to_string().contains("Settings"));
    }
}
