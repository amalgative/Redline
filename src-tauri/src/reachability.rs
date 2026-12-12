//! ⚠⚠⚠ **`pub` HIDES A FUNCTION FROM `cargo`'S DEAD-CODE WARNING, AND THAT IS
//! HOW A WHOLE MODULE SHIPPED UNREACHABLE.**
//!
//! On 2026-09-09 this repo shipped four capabilities that were finished, tested
//! and callable by nobody — `passwordStore`, `settings.trustSystemRoots`, the
//! DocuSign module, and `signersForAssignments`. **Every gate was green each
//! time**, because a test is a caller.
//!
//! Three of the four were caught by the compiler saying *"function `pkce` is
//! never used"*. ⚠ **That warning does not fire for a `pub` item in a library
//! crate**, on the reasonable assumption that it is somebody else's API — and
//! nearly everything in `src-tauri` is `pub` so that its own modules can reach
//! it. So the one gate that noticed was blind to the majority of the code.
//!
//! ▶ TypeScript already has this guard (`noReachableOnlyFromTests`). This is its
//! Rust half.
//!
//! ## ⚠⚠ WHAT "REACHABLE" MEANS HERE, AND WHAT IT DOES NOT
//!
//! A function is reachable if its name appears **outside** every `#[cfg(test)]`
//! block, anywhere in the crate. That is deliberately generous: it will accept a
//! mention in a `generate_handler!`, a trait impl, or a re-export.
//!
//! ⚠ It is a **NAME** search, not a call graph. It cannot tell a call from a
//! coincidence, and it will not notice a function reachable only from other
//! unreachable functions. **It answers "could anything but a test possibly reach
//! this", which is the question the four defects above all failed.**
//!
//! ## ⚠⚠⚠ THE COMMENTS ARE STRIPPED BY A CHARACTER SCANNER, NOT A REGEX
//!
//! `HANDOFF.md` records a guard that stripped comments by regex and desynchronised
//! on an apostrophe, and `src/engine/testing/` carries a test whose whole job is
//! *"no guard strips comments by regex again"*. A doc comment naming a function
//! would otherwise count as a use — and **every function here has a doc comment
//! naming it**, so the guard would pass over everything.

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    /// Source files to sweep. ⚠ `main.rs` too: an entry point is exactly where a
    /// reference would legitimately live.
    fn sources() -> Vec<(String, String)> {
        fn walk(dir: &std::path::Path, out: &mut Vec<(String, String)>) {
            let Ok(rd) = std::fs::read_dir(dir) else { return };
            for e in rd.flatten() {
                let p = e.path();
                if p.is_dir() {
                    walk(&p, out);
                } else if p.extension().and_then(|x| x.to_str()) == Some("rs") {
                    if let Ok(text) = std::fs::read_to_string(&p) {
                        out.push((p.display().to_string(), text));
                    }
                }
            }
        }
        let mut out = Vec::new();
        walk(std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/src")), &mut out);
        out
    }

    /**
     * Remove comments and string literals, preserving length so offsets survive.
     *
     * ⚠⚠ A CHARACTER SCANNER. A regex over a line comment eats a URL's double
     * slash; a lazy block-comment regex eats everything between two unrelated
     * globs. Both mistakes are in this repo's history, and both leave a guard
     * that still reports something — which is worse than one that crashes.
     *
     * ⚠⚠⚠ **AND WRITING THIS COMMENT MADE THE MISTAKE A THIRD TIME.** The first
     * draft QUOTED the block-comment regex, whose star-slash closed this very
     * comment — `HANDOFF.md` records exactly that, twice, in two different
     * files. **A comment is code enough to break a build**, so the pattern is
     * described in words here and never written out.
     */
    fn strip(src: &str) -> String {
        let b: Vec<char> = src.chars().collect();
        let mut out = String::with_capacity(src.len());
        let mut i = 0;
        while i < b.len() {
            let c = b[i];
            let next = b.get(i + 1).copied().unwrap_or('\0');
            if c == '/' && next == '/' {
                while i < b.len() && b[i] != '\n' {
                    out.push(' ');
                    i += 1;
                }
            } else if c == '/' && next == '*' {
                // ⚠ Rust block comments NEST. `/* /* */ */` is one comment, and a
                // non-nesting scanner ends it early and treats real code as text.
                let mut depth = 0;
                while i < b.len() {
                    if b[i] == '/' && b.get(i + 1) == Some(&'*') {
                        depth += 1;
                        out.push_str("  ");
                        i += 2;
                    } else if b[i] == '*' && b.get(i + 1) == Some(&'/') {
                        depth -= 1;
                        out.push_str("  ");
                        i += 2;
                        if depth == 0 {
                            break;
                        }
                    } else {
                        out.push(if b[i] == '\n' { '\n' } else { ' ' });
                        i += 1;
                    }
                }
            } else if c == '"' {
                out.push(' ');
                i += 1;
                while i < b.len() {
                    if b[i] == '\\' {
                        out.push_str("  ");
                        i += 2;
                        continue;
                    }
                    let end = b[i] == '"';
                    out.push(if b[i] == '\n' { '\n' } else { ' ' });
                    i += 1;
                    if end {
                        break;
                    }
                }
            } else {
                out.push(c);
                i += 1;
            }
        }
        out
    }

    /// Blank out every `#[cfg(test)]` block, by matching braces.
    ///
    /// ⚠ Length-preserving, like `strip`, so the two compose.
    fn without_tests(src: &str) -> String {
        let mut out: Vec<char> = src.chars().collect();
        let hay: String = out.iter().collect();
        let mut from = 0;
        while let Some(at) = hay[from..].find("#[cfg(test)]") {
            let start = from + at;
            // Find the first `{` after the attribute, then match to its close.
            let Some(open_rel) = hay[start..].find('{') else { break };
            let open = start + open_rel;
            let mut depth = 0usize;
            let mut end = open;
            for (k, ch) in hay[open..].char_indices() {
                if ch == '{' {
                    depth += 1;
                } else if ch == '}' {
                    depth -= 1;
                    if depth == 0 {
                        end = open + k;
                        break;
                    }
                }
            }
            for c in out.iter_mut().take(end + 1).skip(start) {
                if *c != '\n' {
                    *c = ' ';
                }
            }
            from = end + 1;
            if from >= hay.len() {
                break;
            }
        }
        out.into_iter().collect()
    }

    /// `pub fn NAME` / `pub async fn NAME`, with the file it is in.
    fn public_fns(clean: &str) -> Vec<String> {
        let mut out = Vec::new();
        for (i, _) in clean.match_indices("pub fn ").chain(clean.match_indices("pub async fn ")) {
            let after = &clean[i..];
            let Some(rest) = after.strip_prefix("pub fn ").or_else(|| after.strip_prefix("pub async fn ")) else {
                continue;
            };
            let name: String = rest.chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
            if !name.is_empty() {
                out.push(name);
            }
        }
        out
    }

    /**
     * ⚠⚠ Names this guard does not ask about, each with a reason. Kept SHORT and
     * specific: an exemption is a promise that somebody checked, and a long list
     * is a guard nobody reads.
     */
    const EXEMPT: &[(&str, &str)] = &[
        ("run", "the app's entry point — called from `main.rs`'s `fn main`, which is the one caller that is not a name reference"),
        ("new", "a constructor; the name is far too common for a name-based sweep to say anything about"),
        ("fmt", "a trait method — every Display impl has one and none is called by name"),
        ("default", "same, for Default"),
        (
            "encrypt",
            "§0.1 verb 2, a documented `NotImplemented` STUB — `spec_hard.md` §H7 owns the real one.              A placeholder that refuses is not an unreachable capability, and deleting it would              remove the record that the verb exists and where it is specified.",
        ),
        (
            "rewrite_content_stream",
            "§0.1 verb 3, the same shape — content editing is 🔴 in the spec's own ranking.",
        ),
    ];

    /**
     * ⚠⚠⚠ **THE GUARD.** A `pub fn` nothing outside a test mentions is a
     * capability no user can reach, and `cargo` will not say so because it is
     * `pub`.
     */
    #[test]
    fn no_public_function_is_reachable_only_from_tests() {
        let files = sources();
        assert!(files.len() > 20, "the sweep read only {} files — it is not finding src/", files.len());

        // ⚠ Definitions come from the WHOLE file; uses come from the file with
        // its test blocks removed. A function defined inside `mod tests` is not
        // a capability and is skipped by taking definitions from `clean` too.
        let mut defined: BTreeSet<String> = BTreeSet::new();
        let mut uses = String::new();
        for (_, text) in &files {
            let clean = strip(&text.clone());
            let no_tests = without_tests(&clean);
            for n in public_fns(&no_tests) {
                defined.insert(n);
            }
            uses.push_str(&no_tests);
            uses.push('\n');
        }

        let exempt: BTreeSet<&str> = EXEMPT.iter().map(|(n, _)| *n).collect();
        let mut unreachable: Vec<String> = Vec::new();
        for name in &defined {
            if exempt.contains(name.as_str()) {
                continue;
            }
            // ⚠ The DEFINITION itself is one mention. Anything else is a use.
            let mentions = uses.matches(name.as_str()).count();
            let definitions = uses.matches(&format!("fn {name}")).count();
            if mentions <= definitions {
                unreachable.push(name.clone());
            }
        }

        assert_eq!(
            unreachable,
            Vec::<String>::new(),
            "\nthese `pub fn`s are mentioned nowhere outside a test. `cargo` will NOT warn, because \
             they are `pub`. Either something should call them, or they should go — a capability \
             reachable only from its own test is the shape that shipped four times on 2026-09-09.\n"
        );
    }

    /**
     * ⚠⚠ **THE GUARD MUST BE ABLE TO SEE.** A sweep that found no definitions,
     * or whose comment stripping ate the code, reports zero unreachable
     * functions and goes green for ever — the vacuous shape this repo found
     * three times in one day.
     */
    #[test]
    fn the_sweep_actually_finds_functions_and_uses() {
        let files = sources();
        let mut defs = 0;
        for (_, text) in &files {
            defs += public_fns(&without_tests(&strip(text))).len();
        }
        assert!(defs > 100, "only {defs} public functions found — the scanner is not reading Rust");
    }

    /// ⚠ A doc comment naming a function must NOT count as a use. Every function
    /// in this crate has one, so a scanner that kept comments would pass over
    /// everything and never fail.
    #[test]
    fn a_doc_comment_naming_a_function_is_not_a_use() {
        let src = "/// calls `orphaned_thing` maybe\n// and orphaned_thing again\npub fn orphaned_thing() {}\n";
        let clean = strip(src);
        assert_eq!(clean.matches("orphaned_thing").count(), 1, "only the definition should survive: {clean:?}");
    }

    /// ⚠ A string literal is not a use either — `invoke("some_name")` mentions a
    /// COMMAND name, not a Rust function, and treating it as one would hide a
    /// genuinely unreachable helper of the same name.
    #[test]
    fn a_string_literal_is_not_a_use() {
        assert_eq!(strip("let x = \"orphaned_thing\";").matches("orphaned_thing").count(), 0);
    }

    /// ⚠⚠ Rust block comments NEST. A non-nesting scanner ends at the first
    /// `*/` and treats the rest of a nested comment as code.
    #[test]
    fn nested_block_comments_are_removed_whole() {
        let src = "/* outer /* inner mentions orphaned_thing */ still comment */ pub fn other() {}";
        let clean = strip(src);
        assert_eq!(clean.matches("orphaned_thing").count(), 0, "{clean:?}");
        assert_eq!(clean.matches("other").count(), 1, "{clean:?}");
    }

    /// ⚠ And a `#[cfg(test)]` block is removed by BRACE MATCHING, so a nested
    /// block inside it does not end the removal early.
    #[test]
    fn a_test_module_is_removed_including_its_nested_braces() {
        let src = "pub fn real() {}\n#[cfg(test)]\nmod tests { fn a() { if true { real(); } } }\n";
        let out = without_tests(src);
        assert_eq!(out.matches("real").count(), 1, "the call inside the test must not count: {out:?}");
    }
}
