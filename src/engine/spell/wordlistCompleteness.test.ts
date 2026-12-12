import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { WORDS } from "../../generated/wordlist";

/**
 * **The generated word list must be COMPLETE, not merely CURRENT.**
 *
 * ⚠⚠ **`wordlistFreshness.test.ts` asks whether the list is up to date. Nothing
 * asked whether it contained the words.** It did not: the shipped list could not
 * spell `revised`, `revises`, `revision`, `reproduced`, `rearranged` or
 * `disconnects` — in a construction markup tool, where REVISION is in every
 * title block in the industry.
 *
 * ▶ *A generated artefact's guard naturally tests the generation's RECENCY,
 * because that is the failure the generator's author is imagining.* Found by
 * Amalgative Draft, 2026-09-07, and their diagnosis of the gap is better than
 * the bug.
 *
 * ## The cause, and why reading the builder did not reveal it
 *
 * `build-wordlist.mjs` applied each affix flag to the BASE independently, so
 * prefix × suffix combinations were never emitted. ⚠⚠ **And it PARSED the
 * cross-product field and threw it away** — the regex captured `([YN])` and the
 * destructuring elided it with an empty slot, one line above the loop that
 * needed it. *A parsed-then-discarded capability and a missing one look
 * identical in the output and are very different in the source*, and the second
 * is the one a reader would swear was handled.
 *
 * ## ⚠⚠ Why these words and not others
 *
 * **Every expectation below is derived from `en_US.aff` SEMANTICS, not from
 * words believed to be present.** That distinction is the whole assignment:
 * `unlocked` and `disconnected` are their own `.dic` stems (`disconnected/PY`),
 * so they were present throughout the defect and would have proved nothing. A
 * probe word has to be one that ONLY the cross product can produce.
 *
 * ⚠ The derivations are recorded so the next reader can re-check them rather
 * than trust them, and they ARE re-checked below wherever the system dictionary
 * is installed. They are not re-derived unconditionally, because
 * `wordlistFreshness.test.ts` establishes the rule this file follows: *"a guard
 * that needs a dictionary is a guard that gets skipped."*
 */

const words = new Set(WORDS.split("\n").filter(Boolean));

/** Words that ONLY a prefix × suffix cross product can produce. */
const CROSS = [
  // vise/ANXSDG · PFX A "re" (Y) × SFX D "-d" (Y)
  { word: "revised", stem: "vise", pfx: "A", sfx: "D" },
  // vise/ANXSDG · PFX A "re" (Y) × SFX S "-s" (Y)
  { word: "revises", stem: "vise", pfx: "A", sfx: "S" },
  // vise/ANXSDG · PFX A "re" (Y) × SFX N "e -> ion" (Y)
  { word: "revision", stem: "vise", pfx: "A", sfx: "N" },
  // connect/AEDVGS · PFX E "dis" (Y) × SFX S "-s" (Y)
  { word: "disconnects", stem: "connect", pfx: "E", sfx: "S" },
  // arrange/AESDLG · PFX A "re" (Y) × SFX D "-d" (Y)
  { word: "rearranged", stem: "arrange", pfx: "A", sfx: "D" },
  // produce/AZGDRS · PFX A "re" (Y) × SFX S "-s" (Y)
  { word: "reproduces", stem: "produce", pfx: "A", sfx: "S" },
];

/**
 * The other direction, and it matters as much.
 *
 * ⚠⚠ Three suffixes in `en_US.aff` declare `N` — `V` (-ive), `H` (ordinal) and
 * `T` (superlative -est) — against 20 that declare `Y`. **Crossing them anyway
 * would invent words the dictionary deliberately excludes**, which is the same
 * defect in the opposite direction: a speller that accepts everything reports
 * nothing. A fix that always crossed would satisfy every positive above.
 */
const NEVER_CROSS = [
  // able/UT · PFX U "un" (Y) × SFX T "-est" (N) — and not a .dic stem either
  { word: "unablest", stem: "able", pfx: "U", sfx: "T" },
  // apt/IYPT · PFX I "in" (Y) × SFX T "-est" (N)
  { word: "inaptest", stem: "apt", pfx: "I", sfx: "T" },
];

test("⚠⚠ the cross product is present — prefix × suffix, which the builder used to drop", () => {
  const missing = CROSS.filter((c) => !words.has(c.word));
  assert.deepEqual(
    missing.map((c) => `${c.word} (${c.stem} + PFX ${c.pfx} × SFX ${c.sfx})`),
    [],
    "the builder is applying each affix to the base independently again",
  );
});

test("⚠⚠ …and the SINGLE-affix forms too, so a total collapse is told apart from a cross-product one", () => {
  // ⚠ The control. Without it, a builder emitting nothing at all fails the test
  // above and reads as "the cross product broke" — a wrong diagnosis that sends
  // the next reader to the wrong line.
  for (const w of ["vise", "vised", "revise", "connect", "disconnect", "arrange", "produce"]) {
    assert.ok(words.has(w), `${w} is missing — this is not a cross-product failure, the list is broken`);
  }
});

test("⚠⚠ a suffix declaring N is NOT crossed — the field is respected, not ignored", () => {
  for (const n of NEVER_CROSS) {
    assert.ok(
      !words.has(n.word),
      `${n.word} was invented: ${n.stem} + PFX ${n.pfx} × SFX ${n.sfx}, and SFX ${n.sfx} declares N`,
    );
  }
});

/**
 * ⚠⚠ **A FLOOR, BECAUSE SIX WORDS CANNOT GUARD A GENERATOR.**
 *
 * The checks above are a guard against THIS bug. The next `.aff` construct the
 * builder silently drops — a second-level suffix, a misparsed condition, a flag
 * type it does not implement — produces a smaller list that passes every one of
 * them. Draft's point, and it closes the hole the rest of this file leaves.
 *
 * ⚠ **A floor, not an equality.** The list grows legitimately when the system
 * dictionary updates, and an equality check would fail on every hunspell upgrade
 * and be deleted for being noisy — which is how a guard becomes noise and then
 * gets switched off.
 *
 * PROVENANCE, measured 2026-09-07 on this machine, hunspell en_US:
 *   before the cross-product fix   raw 107,466   lowercased-unique 105,472
 *   after                          raw 109,927   lowercased-unique 107,926
 * Both figures because they answer different questions and the difference is
 * case-folding. The floors sit below the current values and ABOVE the broken
 * ones, so reverting the fix fails here as well as above.
 */
test("⚠⚠ the list has not SHRUNK — the guard six words cannot provide", () => {
  const raw = WORDS.split("\n").filter(Boolean).length;
  const lower = new Set(WORDS.split("\n").filter(Boolean).map((w) => w.toLowerCase())).size;
  assert.ok(raw >= 109_000, `only ${raw} entries (floor 109,000; the pre-fix defect measured 107,466)`);
  assert.ok(lower >= 107_000, `only ${lower} lowercased (floor 107,000; the pre-fix defect measured 105,472)`);
});

/**
 * ⚠ Re-derive the table above from the REAL `.aff` where one is installed, so a
 * hunspell that changes these flags is noticed rather than silently making the
 * comments above fiction. Skipped without the dictionary, deliberately.
 */
/**
 * ## ⚠⚠ ONE HARDCODED SYSTEM PATH IS THE SAME DEFECT AS A HARDCODED REPO NAME
 *
 * This was `"/usr/share/hunspell/en_US.aff"` — a single Linux location. Measured
 * 2026-09-11 on macOS: hunspell is **genuinely not installed here** (no binary,
 * no Cellar, no `.aff` under `/opt/homebrew`, `/usr/local` or `/Library`), so
 * this gate's skip IS environmental and that much was honest.
 *
 * ⚠⚠⚠ **But on a Mac WITH Homebrew hunspell it would have skipped anyway, and
 * silently** — the dictionary sits at `/opt/homebrew/share/hunspell` there, and
 * `existsSync` on the Linux path is false whether or not the resource exists.
 * That is `plotDrift`'s defect in a different resource: **a skip that means "not
 * where I looked" while reading as "not installed"**, on the day two other
 * instances of that class were fixed (`plotDrift`'s repo name, and
 * `licensingDrift`'s rename tell). `CLAUDE.md`: a dark gate cannot be triaged as
 * low-risk, because the correlation between WHY it is dark and WHAT it would
 * have caught is zero.
 *
 * ▶ So the location is a LIST, first hit wins, with an env override —
 * `AMED_HUNSPELL_AFF`, the same escape hatch `AMED_FIXTURES` provides and for
 * the same reason: a host that keeps the dictionary somewhere else should be one
 * variable away from running the gate, not a code edit away.
 *
 * ⚠ **What this fix does NOT prove.** The assertions below still need a host
 * that HAS the dictionary; nothing here can make them run on this Mac, and a
 * synthetic `.aff` written to satisfy them would be fabricating the very thing
 * they check. What was proved here is the RESOLUTION — that the list is
 * consulted and the override is honoured. The assertion half is owed to a host
 * with hunspell installed, and saying so is the point rather than a caveat.
 */
const AFF_CANDIDATES = [
  process.env.AMED_HUNSPELL_AFF,
  "/usr/share/hunspell/en_US.aff",
  "/opt/homebrew/share/hunspell/en_US.aff",
  "/usr/local/share/hunspell/en_US.aff",
  "/usr/share/myspell/en_US.aff",
].filter((p): p is string => typeof p === "string" && p.length > 0);
const AFF = AFF_CANDIDATES.find((p) => existsSync(p)) ?? AFF_CANDIDATES[0];
test("⚠ the recorded derivations still match the installed en_US.aff", { skip: !existsSync(AFF) }, () => {
  const aff = readFileSync(AFF, "utf8");
  const decl = (kind: string, flag: string) =>
    new RegExp(`^${kind}\\s+${flag}\\s+([YN])\\s`, "m").exec(aff)?.[1] ?? null;
  for (const c of CROSS) {
    assert.equal(decl("PFX", c.pfx), "Y", `PFX ${c.pfx} no longer declares Y — ${c.word}'s derivation is stale`);
    assert.equal(decl("SFX", c.sfx), "Y", `SFX ${c.sfx} no longer declares Y — ${c.word}'s derivation is stale`);
  }
  for (const n of NEVER_CROSS) {
    assert.equal(decl("PFX", n.pfx), "Y", `PFX ${n.pfx} no longer declares Y — ${n.word} is no longer the case it was chosen for`);
    assert.equal(decl("SFX", n.sfx), "N", `SFX ${n.sfx} no longer declares N — ${n.word} would now be a legitimate word`);
  }
});
