//! The prerelease crypto pins, asserted — `spec_hard.md` §H6.3 Phase 3.
//!
//! ## ⚠⚠⚠ WHY A TEST AND NOT JUST A COMMENT IN `Cargo.toml`
//!
//! Two prerelease crates sit in the signing path, both pinned with `=`. A `=`
//! pin is strong — nothing moves on a `cargo update` — but it is also SILENT:
//! the day someone loosens it to chase an unrelated build error, nothing says
//! so, and a signing path quietly starts tracking an API that is still allowed
//! to break. This file makes that edit visible the moment it happens.
//!
//! ## ⚠⚠ THE OWNER'S STANDING INSTRUCTION (2026-09-08)
//!
//! **These are a holding position. Keep checking for the stable releases and
//! move as soon as each is out.** The pins guarantee nothing moves by itself,
//! which is exactly why the check has to be deliberate:
//!
//! ```text
//!   cargo search rsa --limit 1 && cargo search cms --limit 1
//! ```
//!
//! ⚠ **This test cannot do that for you, and deliberately does not try.** A
//! test that reached crates.io would fail on a plane, in CI without network,
//! and in every offline build — turning "there is a new release" into "the
//! suite is broken". Checking is a human job; this only makes the pin honest.
//!
//! ▶ When `rsa 0.10` ships stable: drop the `-rc` and the `=`, update the
//! constants below, run `cargo test`, **and run the §H6.5 Acrobat gate again**.
//! A green suite does not prove a signature verifies — only another vendor's
//! validator does.
//!
//! ⚠ `cms` is a prerelease this binary ALREADY ships: `p12-keystore` depends on
//! `cms 0.3.0-pre.1` today. Declaring it directly added an edge, not a risk.
//! `rsa` is genuinely new exposure, taken as a decision.

/// What `Cargo.toml` must say. ⚠ The `=` is part of the string on purpose —
/// dropping it is the change this file exists to catch.
///
/// `rsa` moved off `=0.10.0-rc.18` to stable `0.10.0` (2026-12-26); run the
/// §H6.5 Acrobat external signature check when doing owner release verification.
#[cfg(test)]
const PINNED: &[(&str, &str)] = &[
    ("cms", "\"=0.3.0-pre.1\""),
];

#[cfg(test)]
mod tests {
    use super::*;

    fn manifest() -> String {
        include_str!("../Cargo.toml").to_string()
    }

    #[test]
    fn the_prerelease_crypto_crates_are_still_pinned_exactly() {
        let toml = manifest();
        for (crate_name, version) in PINNED {
            let line = toml
                .lines()
                .find(|l| l.trim_start().starts_with(&format!("{crate_name} = ")))
                .unwrap_or_else(|| panic!("{crate_name} is no longer a direct dependency"));
            assert!(
                line.contains(version),
                "{crate_name} moved off its exact pin.\n  Cargo.toml: {line}\n  expected version: {version}\n\
                 \n\
                 If this is the STABLE release landing — good, that is the goal. Update PINNED in \
                 src/crypto_pins.rs, and RE-RUN THE §H6.5 ACROBAT GATE: a green suite does not \
                 prove a signature verifies anywhere but here.\n\
                 If it is not, put the `=` back. A prerelease in a signing path must not drift."
            );
        }
    }

    /// ⚠ The reader must actually be reading a manifest, or the test above
    /// passes vacuously against an empty string.
    #[test]
    fn the_manifest_is_actually_being_read() {
        let toml = manifest();
        assert!(toml.contains("[dependencies]"), "that is not a Cargo.toml");
        assert!(toml.contains("name = \"amalgative-redline\""), "wrong manifest");
    }

    /**
     * ⚠⚠ The standing instruction lives in the SOURCE, not only in a session
     * log, because a note nobody re-reads is not a reminder. If someone deletes
     * the paragraph, this fails and asks why.
     */
    #[test]
    fn the_instruction_to_watch_for_the_stable_release_is_still_recorded() {
        let toml = manifest();
        assert!(
            toml.contains("CHECK FOR THE STABLE RELEASE"),
            "the standing instruction was removed from Cargo.toml. It is the owner's, dated \
             2026-09-08: these pins are a holding position, and the move to the real release is \
             meant to happen as soon as each is out."
        );
    }
}
