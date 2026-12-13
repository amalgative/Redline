//! Two sweeps `src/` has had for months and `src-tauri/` has never had.
//!
//! ## ⚠⚠ THIS ONE FOUND NOTHING ON ITS FIRST RUN, UNLIKE ITS TWO SIBLINGS
//!
//! `reachability.rs` found five things immediately; `claims.rs` found a stale
//! claim before it was finished. **This found zero**, and that is worth saying
//! rather than implying otherwise: a guard whose first run is clean has not yet
//! earned its keep, and the honest reason to keep it is a concrete near-miss,
//! not a hypothesis.
//!
//! ▶ **The near-miss.** On 2026-09-09 a doc comment written in
//! `engine/macro/secrets.ts` contained a literal **NUL byte** — typed while
//! writing *about* control characters. `sourceHygiene` caught it, because that
//! file is TypeScript. ⚠ **A file containing a NUL is binary to `grep`, so every
//! text audit in this repo silently skips it** — including `claims.rs` and
//! `reachability.rs`, which is the part that makes it worth a guard: a Rust file
//! could go dark and the two sweeps that would notice would be the two that
//! cannot see it.
//!
//! The path sweep is the cheaper half: `src-tauri` names 77 repo files in
//! backticks and every one of them resolves today. It will fire on the first
//! rename.

#[cfg(test)]
mod tests {
    fn repo() -> std::path::PathBuf {
        std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/.."))
    }

    fn rust_files() -> Vec<(String, Vec<u8>)> {
        fn walk(dir: &std::path::Path, out: &mut Vec<(String, Vec<u8>)>) {
            let Ok(rd) = std::fs::read_dir(dir) else { return };
            for e in rd.flatten() {
                let p = e.path();
                if p.is_dir() {
                    walk(&p, out);
                } else if p.extension().and_then(|x| x.to_str()) == Some("rs") {
                    if let Ok(b) = std::fs::read(&p) {
                        out.push((p.display().to_string(), b));
                    }
                }
            }
        }
        let mut out = Vec::new();
        walk(std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/src")), &mut out);
        out
    }

    /**
     * ⚠⚠⚠ **A FILE WITH A NUL BYTE IS BINARY TO `grep`, AND EVERY TEXT AUDIT
     * HERE SILENTLY SKIPS IT.**
     *
     * Not hypothetical: one was typed into a TypeScript doc comment on
     * 2026-09-09, while writing about control characters. The TypeScript sweep
     * caught it. Rust had no equivalent, and the two Rust guards written the
     * same day (`claims.rs`, `reachability.rs`) are exactly the ones that would
     * go blind.
     *
     * ▶ Use the escape form. It is identical at runtime.
     */
    #[test]
    fn no_rust_file_contains_a_literal_nul_byte() {
        let bad: Vec<String> = rust_files()
            .into_iter()
            .filter_map(|(p, b)| b.iter().position(|c| *c == 0).map(|at| format!("{p} (byte {at})")))
            .collect();
        assert_eq!(
            bad,
            Vec::<String>::new(),
            "\nthese files are binary to grep and will be skipped by every audit, including the \
             Rust claim and reachability sweeps. Use the escape form — it is identical at runtime.\n"
        );
    }

    /**
     * ⚠ Cross-repo references, which are correct and unresolvable HERE.
     *
     * ⚠⚠ Each names a SIBLING repo, and this list is the only thing separating
     * "cited a file in Draft" from "cited a file that was renamed". A bare
     * filename exemption would swallow both.
     */
    const ELSEWHERE: &[(&str, &str)] = &[
        (
            "engine/export/plotPdf.ts",
            "Amalgative DRAFT's composer. `print/mod.rs` names it beside the Editor's own \
             `engine/print/compose.ts` precisely to say which repo each lives in.",
        ),
        ("plotPdf.ts", "the same file, cited by its bare name a few lines further down."),
        (
            "system_fonts.rs",
            "Amalgative DRAFT's installed-font module, under its own commands directory. \
             `fonts.rs` names it as where the private-face rule was found first.",
        ),
    ];

    /**
     * ⚠⚠ Files the app WRITES at runtime, which are not source and never exist
     * in a checkout. Named individually: a rule like "any .json is data" would
     * also excuse a genuinely renamed `tauri.conf.json`.
     */
    /**
     * ⚠⚠ Files the OWNER keeps out of git on purpose (`.gitignore` says why), so
     * they exist on the owner's machine and in no clone. Before 2026-09-14 this
     * test failed in CI with 21 "names `spec_hard.md`" lines — true in a clone,
     * and a failure that says nothing is wrong.
     * ⚠ The cost, stated: a genuinely RENAMED spec_hard.md would also pass here.
     * Named exactly, never by pattern, to keep that to the one file.
     */
    const OWNER_LOCAL: &[&str] = &["spec_hard.md"];

    const RUNTIME_DATA: &[&str] = &[
        "settings.json",
        "recent.json",
        "secrets.json",
        "license.json",
        "meta.json",
        "updates.md",
    ];

    /// ⚠⚠ Every repo path a Rust comment names in backticks must exist.
    #[test]
    fn every_path_named_in_a_rust_comment_exists() {
        let root = repo();
        let public_snapshot = !root.join("docs").exists();
        let mut missing = Vec::new();
        let mut seen = 0usize;

        for (file, bytes) in rust_files() {
            let text = String::from_utf8_lossy(&bytes).into_owned();
            for raw in text.split('`').skip(1).step_by(2) {
                let cand = raw.trim();
                // ⚠ Only things that LOOK like a repo file: an extension we
                // ship, no spaces, no glob, not a URL.
                if cand.contains(' ') || cand.contains('*') || cand.contains("://") {
                    continue;
                }
                let Some(ext) = cand.rsplit('.').next() else { continue };
                if !matches!(ext, "rs" | "ts" | "tsx" | "md" | "toml" | "mjs" | "json") {
                    continue;
                }
                let base = cand.rsplit('/').next().unwrap_or(cand);
                if RUNTIME_DATA.contains(&base) || ELSEWHERE.iter().any(|(p, _)| *p == cand) {
                    continue;
                }
                seen += 1;
                // ⚠ Resolved by BASENAME anywhere in the repo, deliberately
                // loose: a comment saying `verify.rs` should not have to say
                // `src-tauri/src/pdf/verify.rs`. What it catches is a file that
                // is GONE, which is the failure worth catching.
                let found = ["src", "src-tauri/src", "docs", "tools", "."].iter().any(|d| {
                    fn hunt(dir: &std::path::Path, base: &str, depth: usize) -> bool {
                        if depth == 0 {
                            return false;
                        }
                        let Ok(rd) = std::fs::read_dir(dir) else { return false };
                        for e in rd.flatten() {
                            let p = e.path();
                            if p.is_dir() {
                                if p.file_name().and_then(|n| n.to_str()) == Some("node_modules")
                                    || p.file_name().and_then(|n| n.to_str()) == Some("target")
                                {
                                    continue;
                                }
                                if hunt(&p, base, depth - 1) {
                                    return true;
                                }
                            } else if p.file_name().and_then(|n| n.to_str()) == Some(base) {
                                return true;
                            }
                        }
                        false
                    }
                    hunt(&root.join(d), base, 6)
                });
                // ⚠ Exempted only AFTER the hunt, so it still counts toward `seen`.
                let excluded_in_snapshot = public_snapshot
                    && (cand.starts_with("docs/")
                        || matches!(
                            base,
                            "HANDOFF.md" | "plan.md" | "spec.md" | "CLAUDE.md" | "RELEASE.md" | "ROADMAP.md"
                        ));
                if !found && !OWNER_LOCAL.contains(&base) && !excluded_in_snapshot {
                    missing.push(format!("{} names `{cand}`", file.rsplit('/').next().unwrap_or(&file)));
                }
            }
        }

        // ⚠ THE CONTROL. A sweep that matched nothing would report zero missing
        // paths and go green for ever — the vacuous shape found three times on
        // 2026-09-09.
        assert!(seen > 30, "only {seen} paths examined — the backtick scan is not reading comments");
        missing.sort();
        missing.dedup();
        assert_eq!(
            missing,
            Vec::<String>::new(),
            "\nthese comments name repo files that do not exist. Either the file moved and the \
             comment is now a wrong signpost, or it lives in a sibling repo and belongs in \
             ELSEWHERE with which repo it is in.\n"
        );
    }

    /// ⚠ No DEAD exemption: an ELSEWHERE entry nothing cites any more is a list
    /// describing a file that has moved on.
    #[test]
    fn every_elsewhere_entry_is_still_cited_and_states_which_repo() {
        let all: String = rust_files()
            .into_iter()
            .map(|(_, b)| String::from_utf8_lossy(&b).into_owned())
            .collect();
        for (path, why) in ELSEWHERE {
            assert!(all.contains(path), "nothing cites `{path}` any more — remove the exemption");
            assert!(why.len() > 40, "`{path}` needs a reason naming the repo, not a label");
        }
    }
}
