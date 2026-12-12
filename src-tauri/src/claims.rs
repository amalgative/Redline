//! ⚠⚠⚠ **A COMMENT SAYING "NOT BUILT" IS A CLAIM, AND NOTHING IN RUST RE-CHECKS
//! ONE.**
//!
//! `src/engine/sourceHygiene.test.ts` keeps a registry of every *"not built"*
//! claim in TypeScript: each entry needs a REASON and a PROBE, and the probe
//! must find **nothing** — the moment the thing gets built, the guard goes red
//! and names the sentence to rewrite. It has fired repeatedly and correctly.
//!
//! ⚠⚠ **It reads `src/` only.** That blind spot is already recorded: on
//! 2026-09-09 its CRL probe matched nothing because the CRL fallback shipped
//! entirely in `src-tauri/`, so the entry sat true-looking and false until
//! somebody read it by hand. Rust had **no** equivalent.
//!
//! ▶ This is that equivalent. It found a stale claim on its first run —
//! `signer.rs` said RFC 3161 timestamping *"is not built"* while
//! `ids/timestamp.rs` is 380 lines, `commands.rs` calls it in three places, and
//! Acrobat had measured `dateTrusted` going false→true the same day.
//!
//! ## ⚠ WHY THE REGISTRY IS TINY AND SHOULD STAY THAT WAY
//!
//! Rust carries five such claims where TypeScript carries dozens, because most
//! of what is unbuilt here is unbuilt in the UI. A registry that grows is a
//! registry nobody reads; if this list gets long, that is the finding.

#[cfg(test)]
mod tests {
    /// The phrases that make a sentence a claim about what exists.
    ///
    /// ⚠ Deliberately the same vocabulary as `sourceHygiene.test.ts`. Two
    /// sweeps with different words would each pass over what the other watches,
    /// and nobody would know which.
    const PHRASES: &[&str] = &[
        "not built",
        "not yet built",
        "isn't built",
        "is not built",
        "unbuilt",
        "never built",
        "unwritten",
    ];

    /**
     * A claim that is registered, with why it is still true.
     *
     * ⚠⚠ **`probe` MUST FIND NOTHING.** That is the whole mechanism: the
     * registry does not record that somebody once believed the claim, it records
     * a way to detect the claim becoming false. An entry with no probe is a
     * comment with extra steps.
     */
    struct Registered {
        /// A distinctive fragment of the claim's own sentence.
        ///
        /// ⚠ TEXT, not `file:line`. `sourceHygiene`'s note records a line pin
        /// moving eight times and failing two guards at once each time; the
        /// sentence is the thing being exempted and it travels with the code.
        text: &'static str,
        why: &'static str,
        /// A name whose appearance in `src/` would mean the claim is now false.
        probe: &'static str,
    }

    const REGISTRY: &[Registered] = &[
        Registered {
            text: "§0.1 verb 2. Not built",
            why: "PDF encryption. `spec_hard.md` §H7 owns it; `pdf::encrypt` is a documented \
                  NotImplemented stub so the verb has a name and a place.",
            // ⚠ The Rust name a real implementation would need. `security.set`
            // encrypts through pdf-lib in TypeScript, which is a different verb:
            // this claim is about `pdf::encrypt` rewriting bytes here.
            probe: "fn encrypt_streams",
        },
        Registered {
            text: "§0.1 verb 3. Not built",
            why: "Content-stream rewriting — 🔴 in the spec's own ranking, and `pdf::rewrite_content_stream` \
                  is the same shape of documented stub.",
            probe: "fn rewrite_ops",
        },
        Registered {
            text: "Declared in §0.1 and not built yet",
            why: "The docstring on `PdfError::NotImplemented` itself — it describes what the VARIANT is \
                  for. ⚠ It is registered rather than exempted because the variant would genuinely \
                  become wrong if §0.1 were finished, and then this sentence should change too.",
            probe: "NotImplementedRemoved",
        },
    ];

    /**
     * ⚠ Lines that contain a phrase and assert nothing — the `NOT_A_CLAIM` half
     * of `sourceHygiene`'s design, kept small for the same reason.
     */
    const NOT_A_CLAIM: &[(&str, &str)] = &[
        (
            "is not built yet\")",
            "the Display impl's own message TEXT — it renders a NotImplemented error, it does not \
             claim anything about a feature",
        ),
        (
            "a way to detect the claim becoming false",
            "this file's own prose about how the registry works",
        ),
        (
            "THIS SENTENCE SAID RFC 3161",
            "corrected-history: it QUOTES the claim it replaced in order to say that claim is now              false. The same shape `sourceHygiene` exempts as `schema.ts::This line USED to say`,              and for the same reason — rewording it to dodge the sweep would delete the record of              what was wrong and for how long.",
        ),
    ];

    fn rust_sources() -> Vec<(String, String)> {
        fn walk(dir: &std::path::Path, out: &mut Vec<(String, String)>) {
            let Ok(rd) = std::fs::read_dir(dir) else { return };
            for e in rd.flatten() {
                let p = e.path();
                if p.is_dir() {
                    walk(&p, out);
                } else if p.extension().and_then(|x| x.to_str()) == Some("rs") {
                    if let Ok(t) = std::fs::read_to_string(&p) {
                        out.push((p.display().to_string(), t));
                    }
                }
            }
        }
        let mut out = Vec::new();
        walk(std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/src")), &mut out);
        out
    }

    /// Every line carrying a claim phrase, with where it is.
    ///
    /// ⚠ This file is skipped: it names every phrase, and a sweep that read its
    /// own vocabulary would report itself for ever.
    fn claim_lines() -> Vec<(String, usize, String)> {
        let mut out = Vec::new();
        for (path, text) in rust_sources() {
            if path.ends_with("claims.rs") {
                continue;
            }
            for (i, line) in text.lines().enumerate() {
                let low = line.to_lowercase();
                if PHRASES.iter().any(|p| low.contains(p))
                    && !NOT_A_CLAIM.iter().any(|(frag, _)| line.contains(frag))
                {
                    out.push((path.clone(), i + 1, line.trim().to_string()));
                }
            }
        }
        out
    }

    /// ⚠⚠⚠ Every claim belongs to a registered entry.
    #[test]
    fn every_not_built_claim_in_rust_is_registered() {
        let unregistered: Vec<String> = claim_lines()
            .into_iter()
            .filter(|(_, _, text)| !REGISTRY.iter().any(|r| text.contains(r.text)))
            .map(|(f, l, t)| format!("{}:{l}  {t}", f.rsplit('/').next().unwrap_or(&f)))
            .collect();
        assert_eq!(
            unregistered,
            Vec::<String>::new(),
            "\nan unregistered 'not built' claim is one nobody has re-checked. Add it to REGISTRY \
             with a reason and a probe, or to NOT_A_CLAIM if it asserts nothing.\n"
        );
    }

    /**
     * ⚠⚠⚠ **AND NO REGISTERED CLAIM HAS QUIETLY BECOME FALSE.** This is the half
     * that does the work: the probe must find NOTHING, so the day somebody
     * builds the thing, the guard goes red and names the sentence to rewrite.
     */
    #[test]
    fn no_registered_claim_has_become_false() {
        let sources = rust_sources();
        let mut broken = Vec::new();
        for r in REGISTRY {
            for (path, text) in &sources {
                if path.ends_with("claims.rs") {
                    continue;
                }
                if text.contains(r.probe) {
                    broken.push(format!("{} — its probe {:?} now appears in {path}", r.text, r.probe));
                }
            }
        }
        assert_eq!(
            broken,
            Vec::<String>::new(),
            "\nthis claim is no longer true. Rewrite the sentence it names and remove its entry.\n"
        );
    }

    /// ⚠ Every entry states a reason. A registry of bare strings records that
    /// somebody once looked, not what they concluded.
    #[test]
    fn every_entry_states_a_reason() {
        for r in REGISTRY {
            assert!(r.why.len() > 40, "{:?} needs a reason, not a label: {:?}", r.text, r.why);
            assert!(!r.probe.is_empty(), "{:?} has no probe — it is a comment with extra steps", r.text);
        }
        for (frag, why) in NOT_A_CLAIM {
            assert!(why.len() > 30, "{frag:?} needs a reason");
        }
    }

    /**
     * ⚠⚠ **THE SWEEP CAN SEE.** A phrase list that matched nothing, or a walker
     * reading the wrong directory, reports zero unregistered claims and goes
     * green for ever — the vacuous shape found three times on 2026-09-09.
     */
    #[test]
    fn the_sweep_reads_rust_and_finds_the_claims_that_are_there() {
        let files = rust_sources();
        assert!(files.len() > 20, "only {} .rs files — the walker is not reading src/", files.len());
        let found = claim_lines();
        assert!(
            !found.is_empty(),
            "the sweep found NO claims at all. Either every one was fixed — in which case delete \
             this guard deliberately — or the phrase list has stopped matching."
        );
    }

    /// ⚠ No DEAD entry: a registered claim whose sentence is gone is a registry
    /// describing a file that has moved on.
    #[test]
    fn no_registered_claim_has_lost_its_sentence() {
        let all: String = rust_sources()
            .into_iter()
            .filter(|(p, _)| !p.ends_with("claims.rs"))
            .map(|(_, t)| t)
            .collect();
        for r in REGISTRY {
            assert!(all.contains(r.text), "{:?} names a sentence that is no longer in the source", r.text);
        }
    }
}
