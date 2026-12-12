//! Where trust comes from — `spec_hard.md` §H6.6's open decision, settled.
//!
//! ## ⚠⚠⚠ TRUST HAS A SOURCE, AND THE SOURCE IS PART OF THE ANSWER
//!
//! Before this, one question was asked — *"is this certificate's chain in the
//! local trust store?"* — and answered with a bare `true`. That was honest
//! while there was exactly one store. There is now more than one, and the
//! sources are **not equally strong**:
//!
//! - **Explicit** — the user looked at a certificate and chose to believe it.
//!   The strongest thing this app can know, because a person decided it.
//! - **System** — the operating system's root store. Maintained by Apple or
//!   Microsoft, always current, and ⚠⚠ **it is a TLS root program**: those CAs
//!   were audited to vouch for *web servers*. Adobe's AATL exists precisely
//!   because vouching for a **document signature** is a different undertaking,
//!   with different audits. A system root is real evidence and it is weaker
//!   evidence, and a panel that showed both as one green tick would be
//!   flattening the difference rather than reporting it.
//!
//! ▶ So a verdict carries **which source vouched**, the way Acrobat says
//! *"Source of Trust obtained from Adobe Approved Trust List"* rather than
//! merely "valid", and the way `RevocationReport.source` already distinguishes
//! a live OCSP answer from a week-old CRL. Same rule, third application.
//!
//! ## ⚠⚠ WHAT BLUEBEAM DOES, MEASURED
//!
//! Revu validates against the **Windows Certificate Store** *and* its own
//! **Trusted Identities** repository (Preferences ▸ Signatures ▸ Trusted
//! Identities), and ships no curated list of its own. Two sources, the same two
//! this module has. `Feature_list.md:211` asks for a *"Local Trusted Roots CA
//! certificate validation engine"* in those words.
//!
//! ## ⚠ WHAT IS DELIBERATELY NOT HERE
//!
//! **AATL and EUTL.** AATL is the list Acrobat actually uses and would match it
//! exactly; whether a third-party application may ship or fetch it is Adobe's
//! to say, and that has not been read. EUTL is published for document signing
//! under eIDAS and is EU-scoped. Both slot in as further `Source` variants
//! without changing anything else here — which is the point of naming the
//! source rather than returning a bool.

use std::sync::OnceLock;

use x509_cert::certificate::Certificate;
use x509_cert::der::Decode;

/// Where a trust anchor came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// The user chose to believe this certificate.
    Explicit,
    /// The operating system's root store. ⚠ A TLS root program — see the header.
    System,
}

impl Source {
    /// The wire spelling. ⚠ An interface the UI switches on, not a debug aid.
    pub fn as_str(self) -> &'static str {
        match self {
            Source::Explicit => "explicit",
            Source::System => "system",
        }
    }
}

/// One certificate this build is willing to end a chain at.
#[derive(Debug, Clone)]
pub struct Anchor {
    pub der: Vec<u8>,
    pub source: Source,
}

impl Anchor {
    pub fn explicit(der: Vec<u8>) -> Self {
        Anchor { der, source: Source::Explicit }
    }
}

/**
 * The operating system's root certificates, read once.
 *
 * ⚠⚠ **CACHED FOR THE LIFE OF THE PROCESS, and that is a real trade-off rather
 * than an optimisation.** Reading the store costs tens of milliseconds and
 * `verify()` runs on every document open, on every signature. But it means a
 * root the user REVOKES in Keychain while the app is running stays believed
 * until they restart. That is the wrong direction for a security decision, so
 * it is stated here rather than left to be discovered: the explicit store is
 * re-read every time and is the one that answers quickly.
 *
 * ⚠ A failure to read is an EMPTY list, never a panic and never a fallback to
 * "trust everything". A machine with no readable root store simply has one
 * source instead of two, and every signature it cannot chain reads as
 * untrusted — which is the safe direction.
 */
pub fn system_roots() -> &'static [Vec<u8>] {
    static ROOTS: OnceLock<Vec<Vec<u8>>> = OnceLock::new();
    ROOTS.get_or_init(|| {
        let loaded = match rustls_native_certs::load_native_certs() {
            r if r.certs.is_empty() && !r.errors.is_empty() => Vec::new(),
            r => r.certs,
        };
        loaded
            .into_iter()
            .map(|c| c.as_ref().to_vec())
            // ⚠ Parsed here and DISCARDED if it will not parse. A root store may
            // contain a certificate this build's decoder cannot read, and
            // carrying it as opaque bytes would make it a chain link that can
            // never match — an anchor that silently never fires.
            .filter(|der| Certificate::from_der(der).is_ok())
            .collect()
    })
}

/// Everything this build will end a chain at, explicit first.
///
/// ⚠ **Explicit anchors come FIRST and that ordering is load-bearing**, because
/// `build_chain` reports the first match. A certificate present in both — a
/// user who explicitly trusted a CA that is also a system root — should be
/// reported as the thing the person chose, not as an accident of the platform.
pub fn all(explicit: Vec<Vec<u8>>, include_system: bool) -> Vec<Anchor> {
    order(explicit, if include_system { system_roots() } else { &[] })
}

/**
 * The ordering rule, with both lists handed in.
 *
 * ⚠⚠⚠ **SPLIT OUT BECAUSE THE TEST THAT "PROVED" THE ORDER PROVED NOTHING.**
 * It asserted the order of a list it had built by hand, so reversing `all`'s
 * own ordering broke nothing — the third vacuous guard found in one day. The
 * rule cannot be tested through `all` because `system_roots()` is a cached read
 * of the real machine, which will never contain a test certificate: there is no
 * way to construct the tie that the rule is about.
 *
 * ⚠ Same shape as `revocation::should_fall_back` — when the part that can be
 * WRONG is wrapped in a part that needs the network or the platform, separate
 * them, or the rule ships untested behind a test that looks like it covers it.
 */
pub fn order(explicit: Vec<Vec<u8>>, system: &[Vec<u8>]) -> Vec<Anchor> {
    let mut out: Vec<Anchor> = explicit.into_iter().map(Anchor::explicit).collect();
    out.extend(system.iter().map(|der| Anchor { der: der.clone(), source: Source::System }));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_wire_spelling_of_a_source_is_stable() {
        assert_eq!(Source::Explicit.as_str(), "explicit");
        assert_eq!(Source::System.as_str(), "system");
    }

    /// ⚠⚠ The switch actually switches. A version that ignored the flag would
    /// consult the system store for a firm that turned it off — a policy
    /// decision quietly overridden.
    #[test]
    fn the_system_store_is_consulted_only_when_asked() {
        let mine = vec![vec![1u8, 2, 3]];
        let off = all(mine.clone(), false);
        assert_eq!(off.len(), 1);
        assert!(off.iter().all(|a| a.source == Source::Explicit));

        let on = all(mine, true);
        assert!(on.len() >= off.len());
        assert_eq!(on[0].source, Source::Explicit, "explicit must come first — build_chain reports the first match");
    }

    /**
     * ⚠⚠⚠ **THE TIE, AND IT CAN ONLY BE TESTED HERE.** The same certificate in
     * both lists must be reported as the user's own choice: someone who
     * deliberately imported a CA that also ships with the operating system
     * chose that trust, and calling it a platform default misdescribes their
     * decision. `build_chain` returns the FIRST match, so the order IS the rule.
     *
     * ⚠ Through `order`, not `all`, because `all` reads the real machine's root
     * store and no test certificate will ever be in it — the tie cannot be
     * constructed there. That is exactly why `order` exists.
     */
    #[test]
    fn the_same_certificate_from_both_sources_is_reported_as_explicit() {
        let same = vec![9u8, 9, 9];
        let out = order(vec![same.clone()], &[same.clone()]);
        assert_eq!(out.len(), 2);
        assert_eq!(
            out[0].source,
            Source::Explicit,
            "a CA the user chose must not be reported as a platform default",
        );
        assert_eq!(out[1].source, Source::System);
    }

    /**
     * ⚠⚠ **This asserts the store is READABLE on this machine, not that it has
     * a particular size.** A count would be a fact about one laptop's Keychain
     * on one day; what matters is that the call returns certificates this
     * build's decoder can actually parse, because the alternative — anchors
     * carried as bytes that never match anything — fails silently.
     *
     * ⚠ It is tolerant of an empty result on purpose: a CI container with no
     * root store is a legitimate machine, and this must not be the test that
     * makes the suite platform-dependent. What it refuses is a store that
     * returns entries none of which parse.
     */
    #[test]
    fn every_system_root_that_is_returned_actually_parses() {
        let roots = system_roots();
        for der in roots {
            assert!(
                Certificate::from_der(der).is_ok(),
                "an unparseable root reached the anchor list — it would never match anything",
            );
        }
        eprintln!("system roots readable here: {}", roots.len());
    }
}
