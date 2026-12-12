//! Where the refresh token lives — `spec_hard.md` §H6b.2.
//!
//! ## ⚠⚠⚠ THIS IS A BEARER CREDENTIAL FOR A SIGNING SERVICE
//!
//! A DocuSign refresh token can obtain an access token, and an access token can
//! **send envelopes from the user's account**. It is not a preference and it is
//! not a session cookie: anyone holding it can email a firm's clients as that
//! firm until it is revoked.
//!
//! So it goes in the **OS credential store** and nowhere else. In particular
//! ⚠⚠ **NEVER `settings.json`** — which `MySignatures` fills with pictures, and
//! which §H6b.2 notes is deliberately copyable between machines. A file that
//! travels is the exact wrong home for a credential that does not expire on its
//! own.
//!
//! ## ⚠⚠ THE PART THAT CAN BE WRONG IS SEPARATED FROM THE PART THAT NEEDS THE
//! PLATFORM
//!
//! `entry_name` is pure and tested. The keychain calls are a thin wrapper and
//! are **not** unit tested, because a test that wrote to the developer's real
//! login keychain would leave an item behind on every run and, on a locked
//! machine, prompt.
//!
//! ▶ That split is the lesson three vacuous guards taught this repo on
//! 2026-09-09 (`crl.rs`'s scope check, `aia.rs`'s signature check,
//! `anchors::order`): **when the part that can be WRONG is wrapped in a part
//! that needs the network, the platform or a fixture you cannot build, separate
//! them** — or the rule ships untested behind a test that looks like it covers
//! it.
//!
//! ## ⚠⚠ NO FALLBACK FILE STORE, AND THAT IS DELIBERATE
//!
//! `keyring` can be built with a file-backed store for platforms without a
//! credential service. It is not enabled. **A "keychain" that is a file is worse
//! than saying there is no keychain**, because the caller believes the token is
//! protected and behaves accordingly. On a machine with no credential service
//! this returns an error and the connection lasts until the app closes, which is
//! true and can be said out loud.

use super::{DsError, Environment, Result};

/// The service name under which the item is filed.
const SERVICE: &str = "com.amalgative.redline.docusign";

/**
 * The account name for one environment's refresh token.
 *
 * ⚠⚠⚠ **KEYED BY ENVIRONMENT, AND THIS IS NOT TIDINESS.** A demo refresh token
 * and a production one are credentials for different accounts on different
 * hosts. One entry shared between them means connecting to demo overwrites the
 * production connection — and worse, a restore could hand a production send a
 * demo token, which fails, or a demo send a production token, which **does not
 * fail** and emails a real client from a test.
 *
 * ⚠ Same reasoning as `Environment` being a named enum rather than a bool, and
 * as `docusign_send`'s refusal when the confirmed environment and the connected
 * one disagree. Three places, one decision.
 */
pub fn entry_name(env: Environment) -> String {
    format!("refresh-token:{}", env.as_str())
}

/// Keep the refresh token for next time.
pub fn save_refresh(env: Environment, token: &str) -> Result<()> {
    entry(env)?
        .set_password(token)
        .map_err(|e| DsError::Remote(format!("the sign-in could not be saved to the keychain: {e}")))
}

/// The stored refresh token, if there is one.
///
/// ⚠ A missing entry is `Ok(None)`, not an error: "nobody has connected an
/// account" is the ordinary state on a fresh machine and must not be reported as
/// a keychain failure.
pub fn load_refresh(env: Environment) -> Result<Option<String>> {
    match entry(env)?.get_password() {
        Ok(t) => Ok(Some(t)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(DsError::Remote(format!("the keychain could not be read: {e}"))),
    }
}

/// Forget it.
///
/// ⚠⚠ **A DISCONNECT THAT LEAVES THE TOKEN BEHIND IS NOT A DISCONNECT.** The
/// case this exists for is a shared machine, and there the difference is whether
/// the next person can send envelopes as the last one. ⚠ A missing entry is
/// success: the desired state is "no token", and it is already true.
pub fn clear_refresh(env: Environment) -> Result<()> {
    match entry(env)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(DsError::Remote(format!("the keychain entry could not be removed: {e}"))),
    }
}

fn entry(env: Environment) -> Result<keyring::Entry> {
    keyring::Entry::new(SERVICE, &entry_name(env))
        .map_err(|e| DsError::Remote(format!("this machine has no usable credential store: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    /**
     * ⚠⚠⚠ **THE TWO ENVIRONMENTS MUST NOT SHARE AN ENTRY.** Sharing means
     * connecting to demo overwrites production — and a restore could hand a
     * production send a demo token (which fails confusingly) or a demo send a
     * production token, which **does not fail** and emails a real client from a
     * test.
     */
    #[test]
    fn each_environment_has_its_own_entry() {
        let demo = entry_name(Environment::Demo);
        let prod = entry_name(Environment::Production);
        assert_ne!(demo, prod);
        assert!(demo.contains("demo"), "{demo}");
        assert!(prod.contains("production"), "{prod}");
    }

    /// ⚠ The service name is an interface with the OS: changing it orphans every
    /// stored credential silently — the user simply appears signed out, with the
    /// old item left behind in their keychain.
    #[test]
    fn the_service_name_is_stable_and_namespaced() {
        assert_eq!(SERVICE, "com.amalgative.redline.docusign");
        assert!(SERVICE.starts_with("com.amalgative."), "it must not collide with another vendor's items");
    }

    /*
     * ⚠⚠ There is deliberately NO test that writes to the keychain. It would
     * leave an item in the developer's real login keychain on every run and, on
     * a locked machine, prompt — and it would prove that `keyring` works, which
     * is `keyring`'s job. What can be wrong HERE is the key, and the key is
     * tested above.
     */
}
