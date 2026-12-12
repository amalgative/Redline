import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * **EVERY CROSS-REPO GATE MUST RESOLVE `DEV` THROUGH `devDir`.**
 *
 * ⚠⚠⚠ **WRITTEN BECAUSE ONE WAS LEFT BEHIND FOR TWO DAYS AND NOTHING SAID SO.**
 * `devDir` was added on 2026-08-30 to stop the drift gates going blind in a
 * relocated worktree; `chooserDrift`, `plotDrift` and `portableDrift` were
 * converted, and **`licensingDrift` was not**. Measured 2026-09-01 from a
 * worktree named `wt-redact`: that file reported **3 tests, 1 pass, 0 fail, 2
 * SKIPPED** — green, with the vendored licensing module compared against
 * nothing at all, and its own bare-clone guard passing because a scratch
 * directory genuinely holds no `Amalgative*` entry.
 *
 * ⚠⚠ **A SKIP IS NOT A PASS, AND A GATE THAT SKIPS EVERYWHERE IS A GATE THAT IS
 * GONE.** The failure is silent in the worst way: the suite is greener, not
 * redder, so nothing draws attention to it.
 *
 * ## What this checks, and what it deliberately does not
 *
 * It reads the ONE line that decides where siblings are looked for. A file that
 * declares `const DEV = …` is by definition doing cross-repo resolution — that
 * is what the name means in all four gates — so the rule is mechanical and has
 * no judgement in it.
 *
 * ⛔ It does NOT check that the gate then uses `DEV` correctly, and it cannot:
 * a gate could resolve `DEV` perfectly and compare the wrong files. That is what
 * each gate's own *"the gate is actually reading it"* anti-vacuity test is for.
 */

const SRC = "src";

/** Every `*.test.ts` under `src/`, path included. */
function testFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, name.name);
    if (name.isDirectory()) out.push(...testFiles(p));
    else if (name.name.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

/**
 * ⚠⚠⚠ **THIS FILE IS EXCLUDED FROM ITS OWN SCAN, AND THAT IS NOT TIDINESS.**
 * Measured 2026-09-11: the guards below quote the idioms they hunt for, inside
 * their own failure messages (*"const DEV = devDir(join(HERE, …))"*,
 * *"join(DEV, \"Amalgative Draft\", …)"*). So this file MATCHED EVERY PATTERN
 * HERE, and two things followed —
 *
 * - the anti-vacuity floor was satisfied **by its own source**, reporting that
 *   it was "looking at something" while looking only at itself; and
 * - it escaped the hardcoded-name list only because its example line happens to
 *   read `= siblingRepo(`. **Rewording that sentence would have made this file
 *   flag itself** — a false positive waiting on an edit to prose.
 *
 * ⚠⚠ It was found by MUTATION, and the mutation was absorbed: replacing the
 * floor's regex with `ZZNEVERMATCHES` left the test GREEN, because the file then
 * contained the literal `ZZNEVERMATCHES` and matched its own new pattern. **A
 * self-scanning census cannot be mutation-tested through its pattern** — mutate
 * the SUBJECT (`files.filter(() => false)`), which is what finally failed it.
 */
const SELF = join(SRC, "engine", "testing", "devDirUse.test.ts");
const files = testFiles(SRC)
  .filter((path) => path !== SELF)
  .map((path) => ({ path, src: readFileSync(path, "utf8") }));

test("⚠⚠ the scan can SEE — a file list that comes back empty proves nothing", () => {
  // Anti-vacuity floor. If the walk breaks, `declarers` below is empty, the
  // assertion passes, and this file reports a health it never measured.
  assert.ok(files.length > 200, `expected the whole test suite, walked ${files.length} files`);
  assert.ok(
    files.some((f) => /const DEV\s*=/.test(f.src)),
    "no file declares a DEV directory — the idiom this guard is about has moved",
  );
});

test("⚠⚠⚠ every gate that resolves a sibling directory does it through devDir", () => {
  const declarers = files.filter((f) => /const DEV\s*=/.test(f.src));
  const bare = declarers
    .filter((f) => !/devDir\s*\(/.test(f.src))
    .map((f) => f.path);
  assert.deepEqual(
    bare,
    [],
    "\nThese files resolve a sibling directory WITHOUT devDir, so their gates SKIP in a\n" +
      "relocated worktree and the suite goes greener rather than redder:\n" +
      "  const DEV = devDir(join(HERE, …));   // engine/testing/devDir.ts\n",
  );
});

/**
 * ## ⚠⚠⚠ THE HALF THIS GUARD DID NOT ASK ABOUT, AND `plotDrift` FELL THROUGH IT
 *
 * `devDir` answers *"which directory holds the siblings"*. It says nothing about
 * *"what is that sibling CALLED"*, and those are two different failures.
 * `siblingRepo` exists for the second — it tries each spelling in turn, because
 * this workspace names Draft `amalgative_draft` while three gates were written
 * against `Amalgative Draft`.
 *
 * ▶ **Measured 2026-09-11.** `plotDrift.test.ts` resolved `DEV` through `devDir`
 * — so **it passed the test above** — and then wrote
 * `join(DEV, "Amalgative Draft", …)`. Draft was sitting right beside it under
 * the other spelling, `ABSENT` was true, and **all fourteen of its byte-identity
 * assertions SKIPPED** while the suite counted them as an environmental
 * absence. The 2026-09-10 sweep gave `siblingRepo` to `chooserDrift`,
 * `portableDrift`, `licensingDrift`, `schemaVersionDrift` and
 * `collabProtocolDrift`, and missed this one.
 *
 * ⚠⚠ **That is CLAUDE.md's copies rule for the fourth recorded time** — *"COUNT
 * THE COPIES BEFORE FIXING ONE"* — and the reason it kept happening is here: the
 * guard could not see the copy that was missed. **A fix whose own guard cannot
 * detect the next instance is half a fix.** So this now asks the second question
 * too, and the next hardcoded spelling fails a test instead of going quiet.
 *
 * ⚠ It matches a repo name in a `join(DEV, …)`, not any string: `devDir.ts`
 * itself holds the canonical spellings as DATA, and `siblingRepo`'s callers pass
 * them as a list, so neither is a hardcoded resolution.
 */
test("⚠⚠⚠ …and every gate that NAMES a sibling repo does it through siblingRepo", () => {
  const hardcoded = files
    .filter((f) => /const DEV\s*=/.test(f.src))
    /* A repo name spelled directly into a path built from DEV. */
    .filter((f) => /join\(\s*DEV\s*,\s*["'][^"']*[Aa]malgative[^"']*["']/.test(f.src))
    /* ⚠⚠ `= siblingRepo(`, NOT a bare mention — and this was MEASURED, not
       guessed. The first version tested `/siblingRepo\s*\(/`, which every one
       of these files satisfies **inside its own failure message** ("Add the new
       name to the list in `siblingRepo(DEV, …)`"). Reverting `plotDrift` to the
       hardcoded name it shipped with left this guard GREEN: a filter that
       matches too much excludes the file it was written to catch. */
    .filter((f) => !/=\s*siblingRepo\s*\(/.test(f.src))
    .map((f) => f.path);
  assert.deepEqual(
    hardcoded,
    [],
    "\nThese files build a sibling path from a HARDCODED repo name, so their gates SKIP\n" +
      "on any host that spells it differently — and `devDir` above cannot see it:\n" +
      "  const REPO = siblingRepo(DEV, [\"Amalgative Draft\", \"amalgative_draft\"]);\n" +
      "  const ABSENT = REPO === null;        // engine/testing/devDir.ts\n",
  );
});

/**
 * ⚠⚠ The anti-vacuity floor for the test above. Its filter is three `.filter`s
 * deep and every one of them can go to zero — a changed idiom, a renamed helper,
 * a regex that stopped matching — and the assertion then passes over an empty
 * list, which reads exactly like a clean result. **Assert the middle term is
 * non-empty** (CLAUDE.md: assert on the SIZE first).
 */
test("⚠⚠ …and that second guard is looking at something", () => {
  /* ⚠⚠ THE POPULATION THE GUARD FILTERS, not the defect it hunts. An earlier
     version asserted that somebody still hardcodes a name — which is a floor
     that goes vacuous the moment the guard SUCCEEDS, and is satisfiable by this
     file's own prose. `declarers` is the set being filtered; it is six files
     today and cannot empty without the cross-repo gates disappearing. */
  const declarers = files.filter((f) => /const DEV\s*=/.test(f.src));
  assert.ok(
    declarers.length > 2,
    `only ${declarers.length} files resolve a DEV directory — the idiom both guards above filter ` +
      "has moved, and they are now vacuous rather than satisfied",
  );
});
