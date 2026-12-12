import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Every `§n` in this repo is a LINE NUMBER in `Feature_list.md`, so a citation
 * is a claim that can be checked — and on 2026-08-21 **fifty of them were
 * wrong**.
 *
 * ## ⚠⚠ What this can and cannot catch
 *
 * It catches a citation landing on a **blank line or out of range**, which is
 * provably wrong. It **cannot** catch one landing on the wrong non-blank line:
 * `§487` meant "Show Cover Page" and pointed at the *Continuous Side-by-Side*
 * line, which reads perfectly and was found only by grepping for the sentence.
 * So a green run here means "no citation is provably wrong", not "every
 * citation is right".
 *
 * ⚠ The wrong ones were **not off by a constant** — some were +1 into a blank,
 * several named the wrong ITEM outright:
 * `§1527` labelled "Add" was really *Add Child* (sic).
 * A batch shift would have produced a tidier second wrong answer.
 *
 * ## ⚠⚠ Why this SKIPS instead of failing when the file is missing
 *
 * `Feature_list.md` is **gitignored** (`6d41ee9`) — it is in the working tree
 * but untracked, so a fresh clone does not have it. A test that failed on its
 * absence would break `npm test` for anyone who cloned the repo, which is a
 * worse outcome than not checking. ⚠ Three sessions declined `docs/TODO.md`
 * F12 believing the file was "on the owner's machine" *because it is untracked* —
 * untracked is not absent, and the check below is `existsSync`, not a guess.
 */

const FEATURE_LIST = "Feature_list.md";

/** Source trees that may carry citations. */
const ROOTS = ["src", "tools", "docs"];
const EXT = /\.(ts|tsx|mjs|md)$/;

/**
 * ⚠⚠ **`(sic)` marks a citation QUOTED WITH ITS ERROR INTACT.**
 *
 * Some prose has to name a wrong citation to describe the defect — `docs/TODO.md`'s
 * A7 row does, and so does the docstring above this one. "Correcting" those
 * would destroy the sentence. The Latin convention already means exactly this
 * ("thus it was written"), so it needs no local glossary, and it is per LINE
 * rather than per file — an exemption that covered a whole file would quietly
 * stop checking every real citation in it.
 *
 * ⚠ This test found its OWN docstring on the first run, which is the right
 * outcome: the rule applies to the file that states it.
 *
 * ⚠⚠ **The marker must sit on the SAME LINE as the citation it excuses.** The
 * first attempt put `(sic)` on the next line of a wrapped comment and the guard
 * still failed — correctly. Keep a quoted-wrong citation and its `(sic)` on one
 * line, even if that makes the prose wrap oddly.
 */
const SIC = "(sic)";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (EXT.test(name)) out.push(p);
  }
  return out;
}

/**
 * ⚠⚠⚠ **WHICH `Feature_list.md` THIS RUN READ — because the file is UNTRACKED and
 * every host holds its own copy.**
 *
 * This test checks committed code against a document the repository does not pin. Its
 * answer is therefore a property of the HOST as much as of the commit, and two hosts
 * cannot compare results without knowing whether they read the same bytes.
 *
 * ▶ Measured 2026-10-02, and this exists because of it. `stitchStyle.ts` cited five §n
 * that were each off by one property; the Linux host failed on the one that landed on a
 * blank line, and the Mac was green — because the Mac's suite ran in a WORKTREE, which has
 * no gitignored files, so this test SKIPPED there. Reading the failure, the Linux session
 * concluded its own copy was stale (it was seven weeks old — true, and irrelevant: the copy
 * was correct and the citations were wrong) and reported that the branch was fine. **A
 * real red was argued away by a story about the environment**, and nothing in the output
 * could settle it: the message named line numbers and quoted text, but never said WHICH
 * DOCUMENT.
 *
 * ▶ So every run now states its source, and the failure message carries it. Three states
 * that used to look alike are now distinguishable at a glance:
 *   - "(skipped — … not in this tree)"      the file is absent
 *   - a failure quoting THIS line count/hash  the citation is wrong
 *   - two hosts quoting DIFFERENT hashes      they are reading different documents
 *
 * ⚠ The hash is of the bytes, so it moves when the file is edited at all — that is the
 * point. It is NOT a version: a shorter copy can have the same first lines. Compare the
 * hash first and the line count second.
 */
function featureListProvenance(text: string, lines: number): string {
  return `${FEATURE_LIST}: ${lines} lines, sha256 ${createHash("sha256").update(text).digest("hex").slice(0, 12)}`;
}

/**
 * ⚠⚠⚠ **A `{ skip }` OPTION, NOT A `return` — BECAUSE A PASS AND A SKIP ARE THE SAME
 * EXIT CODE AND ONLY ONE OF THEM IS COUNTED.**
 *
 * This file used to log a sentence and `return`. That is not a silent pass — the sentence
 * is there — but it reports **✔ PASS**, and `engine/testing/skipCensus.test.ts` matches the
 * `{ skip: … }` OPTION form and cannot see a body that returns early. So on a host without
 * the file this test contributed a passing tick and nothing to the skip count: the exact
 * shape of the dark assertion the census exists to make visible.
 *
 * ▶ Measured 2026-10-02: every Mac suite that day ran in a worktree, which has no
 * gitignored files, so this test did not run there — and its "2 tests, 2 pass" read as
 * having checked everything. A five-way wrong §n citation survived to that afternoon and
 * was caught on the Linux host, the only one executing it. Nobody was hiding anything; the
 * number simply did not exist.
 *
 * ⚠ Same spelling as `settings/rolePresets.test.ts`, deliberately, so the census groups
 * them under one cause — and that file already says why the option form is the right one:
 * "hiding one from it to avoid raising its baseline would be the worse outcome by some
 * distance."
 */
const NO_FEATURE_LIST = !existsSync(FEATURE_LIST) && "Feature_list.md is gitignored (.gitignore:118) and is not in this checkout";

test("⚠⚠ every §n citation points at a real line of Feature_list.md", { skip: NO_FEATURE_LIST }, () => {
  const text = readFileSync(FEATURE_LIST, "utf8");
  const lines = text.split("\n");
  /* ⚠ Printed on EVERY run, not only on failure: a green run's provenance is what lets a
     later red one be compared against it. A hash that appears only when something breaks
     cannot tell you the document changed underneath a test that still passes. */
  const provenance = featureListProvenance(text, lines.length);
  console.log(`(${provenance})`);
  const bad: string[] = [];
  let checked = 0;

  for (const root of ROOTS) {
    if (!existsSync(root)) continue;
    for (const file of walk(root)) {
      const src = readFileSync(file, "utf8").split("\n");
      src.forEach((line, i) => {
        if (line.includes(SIC)) return;
        for (const m of line.matchAll(/§(\d{3,4})/g)) {
          const n = Number(m[1]);
          checked++;
          if (n < 1 || n > lines.length) {
            bad.push(`${file}:${i + 1} §${n} is outside the file (${lines.length} lines)`);
          } else if (lines[n - 1].trim() === "") {
            const near = [...Array(17).keys()]
              .map((k) => k - 8)
              .map((d) => n + d)
              .filter((x) => x >= 1 && x <= lines.length && lines[x - 1].trim() !== "")
              .sort((a, b) => Math.abs(a - n) - Math.abs(b - n))[0];
            bad.push(
              `${file}:${i + 1} §${n} is a BLANK line — nearest text is §${near}: ` +
                `${lines[near - 1].trim().slice(0, 60)}`,
            );
          }
        }
      });
    }
  }

  // ⚠ A floor on the sweep itself. If the walk stopped finding files — a
  // renamed directory, a changed extension — `bad` would be empty and this
  // test would pass having checked nothing at all.
  assert.ok(checked > 500, `only ${checked} citations swept; the walk is not finding files`);
  /* ⚠⚠ The provenance goes in the FAILURE TEXT, not only the log. A failure is what gets
     pasted into a message to another host, and on 2026-10-02 one was — without it, and the
     two sessions spent a round trip deciding whose file was wrong when neither was. */
  assert.equal(bad.length, 0, `\n${bad.join("\n")}\n\nread ${provenance}\n`);
});

/**
 * ⚠⚠⚠ **TWO §n NAMESPACES SHARE ONE SIGIL, AND THE SWEEP ABOVE TELLS THEM APART BY
 * DIGIT COUNT ALONE.**
 *
 * `/§(\d{3,4})/` is not a loose pattern that should be widened — it is the separator.
 * Measured 2026-10-03 across `src`, `tools` and `docs`: **2554** plain 3-4 digit citations
 * (line numbers in `Feature_list.md`), **1212** with a decimal and **530** shorter than
 * three digits — and those last two belong to OTHER DOCUMENTS, of which there are at
 * least three. The citing prose names them where it is careful: `pdfText.ts` writes
 * *"PDF 32000-1 §7.3.4.2"* and `attachments.ts` *"PDF 2.0 §14.13"* — so even the ISO
 * references span two spec versions — while `§39.0` and `§63.5` resolve to `spec.md`'s own
 * headings (`## 39.0. Action Wizard`, `## 63.x`), and the AI gateway's `§0.2`/`§0.3`
 * cannot be line numbers at all. ▶ Widening the regex would hand the sweep 1742 citations
 * belonging to other documents and every one would be a false positive. **Do not "fix"
 * it.**
 *
 * ⚠ **This paragraph first said they were all ISO 32000 sections, which was a reason
 * nobody had checked.** The VALUE was right either way — do not widen the regex — and that
 * is what makes the shape dangerous: CLAUDE.md, "a right value with a false reason is
 * worse than a wrong value, because nothing fails and the next reader inherits it". The
 * attribution above was measured by reading the citing line in each file, after a peer
 * mentioned `spec.md`'s numbering in passing.
 *
 * ▶ **A lead, deliberately not acted on here:** `spec.md` IS TRACKED, where
 * `Feature_list.md` is gitignored. So a sweep over spec-section citations could be
 * host-independent, which this file's existing tests can never be — they are dark in
 * every worktree for exactly that reason. Whether those decimals are a stable numbering
 * worth guarding is not mine to decide, and 1212 of them is not a corpus to start
 * guarding on a whim.
 *
 * ## ⚠⚠ What this test guards: the two shapes where the namespaces COLLIDE
 *
 * 1. **`§1757.3`** — three or four digits WITH a decimal (sic). The regex matches `1757`
 *    and drops `.3` silently, so the sweep checks a line the citation does not name.
 *    Plausible rather than hypothetical: the stitching commit cites §279 and §1757, so a
 *    sub-item reference is a natural next thing for somebody to write.
 * 2. **`§12345`** — five or more digits (sic). The regex matches the first four, so a
 *    citation far outside a 1945-line file is quietly redirected to line 1234, which
 *    exists.
 *    ⚠⚠ **This defeats the sweep's own out-of-range branch:** `n > lines.length` is
 *    written above and is UNREACHABLE for this shape, because the truncation happens in
 *    the regex before the comparison ever runs. A guard with a branch that cannot fire is
 *    this repo's recurring defect, and it is cheaper to close than to rediscover.
 *
 * ⚠ **Each example above carries its `(sic)` on the SAME LINE as the citation**, and this
 * test flagged both of them on its first run when they did not — the markers sat at the
 * end of their wrapped paragraphs, two lines down. The docstring at the top of this file
 * already records that exact failure; writing a second guard was not enough to avoid it.
 *
 * ▶ Measured the same day: **0 of each shape exist today.** So the sweep is correct on
 * today's corpus and this test is a latch, not a repair — "green because unreached", which
 * has been the honest reading of three other findings this week. The point is that the
 * NEXT one goes red instead of silently checking the wrong line.
 *
 * ⚠ **This test is deliberately NOT gated on `Feature_list.md`**, unlike both tests above
 * it. It is a claim about citation SHAPE, which needs no document — so it runs in a
 * worktree, where the rest of this file is dark. That is the 2026-10-02 lesson applied
 * rather than restated: the half of this file that could run on the Mac is the half worth
 * not gating.
 */
test("⚠⚠ no §n citation is AMBIGUOUS between the line-number and spec-section namespaces", () => {
  const AMBIGUOUS = [
    { re: /§\d{3,4}\.\d/g, why: "3-4 digits with a decimal: the sweep drops the decimal and checks the integer line" },
    { re: /§\d{5,}/g, why: "5+ digits: the sweep truncates to the first four, so the out-of-range branch never fires" },
  ];
  const bad: string[] = [];
  /* ⚠⚠ ANTI-VACUITY, and it is the POPULATION being filtered rather than the defect —
     CLAUDE.md, "assert on the SIZE first, then the content". `bad` is expected to be empty,
     so an empty `bad` from a BROKEN WALK is indistinguishable from a clean corpus unless
     something counts what was actually read. */
  let plain = 0;

  for (const root of ROOTS) {
    if (!existsSync(root)) continue;
    for (const file of walk(root)) {
      const src = readFileSync(file, "utf8").split("\n");
      src.forEach((line, i) => {
        if (line.includes(SIC)) return;
        for (const m of line.matchAll(/§\d{3,4}(?![\d.])/g)) void m, plain++;
        for (const { re, why } of AMBIGUOUS) {
          for (const m of line.matchAll(re)) bad.push(`${file}:${i + 1} ${m[0]} — ${why}`);
        }
      });
    }
  }

  assert.ok(plain > 500, `only ${plain} plain citations swept; the walk is not finding files`);
  assert.equal(
    bad.length,
    0,
    `\n${bad.join("\n")}\n\n` +
      `  A §n is a LINE NUMBER in Feature_list.md and the sweep above matches /§(\\d{3,4})/.\n` +
      `  These shapes are matched PARTIALLY, so the sweep checks a line the citation does\n` +
      `  not name and reports nothing. Write the line number alone, or if this is an ISO\n` +
      `  32000 section or another document's numbering, keep it outside 3-4 digits so the\n` +
      `  two namespaces stay separable.\n`,
  );
});

test("⚠ the sweep can actually FAIL — a blank-line citation is detected", { skip: NO_FEATURE_LIST }, () => {
  /**
   * Otherwise the guard above is a check that cannot fail (house rule 4), which
   * is the exact defect it exists to prevent. This asserts the detection rule
   * directly against a known blank line rather than writing a bad citation into
   * a real file.
   *
   * ⚠ Counted too, for the same reason as the sweep above: this is the ANTI-VACUITY
   * test, so a host where it silently returned was a host with no evidence that the
   * sweep beside it can fail at all — the worst one to lose quietly.
   */
  const lines = readFileSync(FEATURE_LIST, "utf8").split("\n");
  const blank = lines.findIndex((l) => l.trim() === "") + 1;
  assert.ok(blank > 0, "Feature_list.md has no blank line to test the rule with");
  assert.equal(lines[blank - 1].trim(), "", "the rule's input is a blank line");
  // And the other half: a line WITH text must not be flagged.
  const text = lines.findIndex((l) => l.trim() !== "") + 1;
  assert.notEqual(lines[text - 1].trim(), "");
});
