import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import {
  FIXTURES, fixtureAbsent, missingFixtures, SAMPLE, ABSENT,
  BB_TEST, BB_TOOLS, BB_DASHES, BB_AMED_KEYS, BB_IMAGE, BB_TEST_AMED,
  BB_TEXTPAD, BB_REPLIES, BB_REPLIES_OURS, FHES, FHES_AMED, CHARLES,
} from "./fixtures.ts";

/**
 * The banner, and the guard that keeps the banner true.
 *
 * ⚠⚠ **A skipped test is not a passing test.** This file exists so a
 * fixture-less run cannot be mistaken for a verified one. `npm test` in a fresh
 * clone is now green, which is an improvement over 159 indistinguishable
 * `ENOENT` failures — but green here means "nothing was broken by this change",
 * not "Revu interop is correct". The diagnostic below says so on every run
 * where a fixture is missing, in the runner's own output rather than in a
 * README nobody reads at the moment it matters.
 */

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SKIP_DIR = new Set(["node_modules", "dist", ".git", "target", "build", "coverage"]);

function testFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) testFiles(p, out);
    else if (name.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

/**
 * Comment text dropped, code kept.
 *
 * ⚠⚠ **This is the difference between a guard and a nag.** The first version of
 * the rule below matched the raw source, and nine files failed it for merely
 * DISCUSSING `public/BB_test.pdf` in a doc comment — `passthrough.test.ts`
 * explaining where the doubling is visible, `textBox.test.ts` citing where its
 * frames came from. Not one of them opens the file. A guard that fires on prose
 * teaches people to add the import to silence it, and then the import means
 * nothing.
 *
 * ⚠⚠ **The second version tracked strings character by character, and it was
 * WRONG on this repo** — silently, which is how it cost an hour. A regex
 * literal is a fourth lexical context, and `panelWiring.test.ts`'s `className=` scan contains
 * ``/className=\{?[`"]([^`"]*)[`"]/g`` — three backticks. The scanner opened a
 * template literal on the first, ran past the end of the file, and reported the
 * file as comment-free. Doing that properly means resolving regex-versus-
 * division, which needs a real tokeniser.
 *
 * So this works a LINE at a time instead: block comments tracked across lines,
 * `//` honoured only where it starts a line. It cannot be fooled by a quote in
 * a regex because it never looks at quotes.
 *
 * ⚠ The known gap is a trailing comment after code on the same line —
 * `foo(); // public/BB_test.pdf` reads as code. That is the deliberate
 * direction to be wrong in: it asks for a guard that is not needed, which
 * someone notices and can dismiss. The opposite error hides a real read.
 */
function codeLines(src: string): string {
  const out: string[] = [];
  let inBlock = false;
  for (const raw of src.split("\n")) {
    let line = raw;
    if (inBlock) {
      const end = line.indexOf("*/");
      if (end === -1) continue;
      line = line.slice(end + 2);
      inBlock = false;
    }
    line = line.replace(/\/\*.*?\*\//g, " ");
    const open = line.indexOf("/*");
    if (open !== -1) {
      inBlock = true;
      line = line.slice(0, open);
    }
    if (line.trim().startsWith("//")) continue;
    out.push(line);
  }
  return out.join("\n");
}

/**
 * Constant name → path. Declared HERE, above the scanners, because both of them
 * now work in terms of the constants rather than of path strings.
 *
 * ⚠ `SAMPLE` is deliberately absent: it is the one committed fixture, present in
 * every clone, so a test reading it needs no guard and must not be reported.
 */
/**
 * Every gitignored fixture, by the constant that names it.
 *
 * ⚠⚠ **THIS HELD THREE OF TWELVE UNTIL 2026-08-20, AND THAT MADE THE TWO GUARDS
 * BELOW BLIND TO THE OTHER NINE.** A file guarding `fixtureAbsent(BB_REPLIES)`
 * has a name this map could not resolve, so `guardedFixtures` returned "computed
 * dynamically" and the file was EXEMPTED from the both-fixtures check — and a
 * file that read only `BB_REPLIES` reported no reads at all, so it never reached
 * the check to begin with.
 *
 * ⚠ The `dynamic <= 2` cap below read as a small deliberate exemption. It was
 * the size of the hole, not the size of the exemption — the two files it
 * admitted are the two that genuinely compute a path, and every under-covered
 * file was invisible on the other side of it.
 *
 * ⚠ Kept as an explicit list rather than derived from `FIXTURES`, because
 * `FIXTURES` holds PATHS and these guards need the CONSTANT NAMES that appear at
 * a call site. `fixtures.test.ts` asserts the two agree — see below.
 */
const BY_NAME: Record<string, string> = {
  BB_TEST, BB_TOOLS, BB_DASHES, BB_AMED_KEYS, BB_IMAGE, BB_TEST_AMED,
  BB_TEXTPAD, BB_REPLIES, BB_REPLIES_OURS, FHES, FHES_AMED, CHARLES,
};

/**
 * Which fixture constants a file imports, as `local name → canonical name`.
 *
 * ⚠ Aliases are resolved (`FHES as FHES_PATH`), because the alias is what
 * appears at the call site and missing it would silently under-report.
 */
function aliasMap(code: string): Map<string, string> {
  const out = new Map<string, string>();
  const imp = /import\s*\{([^}]*)\}\s*from\s*"[^"]*testing\/fixtures\.ts"/.exec(code);
  for (const part of imp?.[1].split(",") ?? []) {
    const [from, to] = part.trim().split(/\s+as\s+/);
    if (BY_NAME[from.trim()]) out.set((to ?? from).trim(), from.trim());
  }
  return out;
}

/**
 * Every gitignored fixture a test file READS, by constant, in code.
 *
 * ⚠⚠ **This used to scan for the literal `"public/BB_test.pdf"`, and on
 * 2026-08-18 those literals ceased to exist.** The fixtures moved out of
 * `public/` — which Vite copies verbatim into the shipped bundle — and every
 * read now goes through a constant so the directory can be relocated with
 * `AMED_FIXTURES`. A path-string scanner would have found nothing, and **all
 * three guards below would have passed vacuously**: green, and measuring
 * nothing. That is the failure this file exists to prevent, arrived at through
 * the fix rather than the bug.
 *
 * ⚠ **A guard call is not a read.** `fixtureAbsent(FHES)` and
 * `wrongFixture(t, FHES)` mention the constant in order to *protect* a read, so
 * they are stripped before scanning — otherwise every guarded file would report
 * as reading everything it guards, and the two-fixture check below could never
 * fire.
 */
function fixtureRefs(src: string): string[] {
  const code = codeLines(src);
  const reads = code
    // ⚠⚠ The IMPORT names every constant the file uses, so leaving it in makes
    // every importing file "read" everything it imports — which is how the two
    // guards below would go back to measuring nothing. Caught by this file's own
    // vacuity tests when the constant scanner was first written.
    .replace(/import\s*\{[^}]*\}\s*from\s*"[^"]*testing\/fixtures\.ts"\s*;?/g, " ")
    .replace(/\b(?:fixtureAbsent|wrongFixture)\s*\([^)]*\)/g, " ");
  const out = new Set<string>();
  for (const [local, canon] of aliasMap(code)) {
    if (new RegExp(`\\b${local}\\b`).test(reads)) out.add(BY_NAME[canon]);
  }
  return [...out];
}

/**
 * The files the two scanning guards read.
 *
 * ⚠ **This file excludes itself.** Its own tests name a fixture that must not
 * exist (`definitely-not-here.pdf`) to prove the absent branch reports properly
 * — and the registry guard duly flagged it as an unregistered fixture. A
 * scanner that scans itself measures its own test data.
 */
function scanned(): string[] {
  const self = fileURLToPath(import.meta.url);
  return testFiles(ROOT).filter((f) => f !== self);
}

/* ── the banner ───────────────────────────────────────────────────────────── */

test("⚠⚠ SAY WHAT DID NOT RUN — a fixture-less suite is green, not verified", (t) => {
  const missing = missingFixtures();
  if (!missing.length) {
    t.diagnostic("all fixtures present — the interop suite ran in full");
    return;
  }
  const counts = new Map(FIXTURES.map((f) => [f.path, 0]));
  for (const file of scanned()) {
    for (const ref of fixtureRefs(readFileSync(file, "utf8"))) {
      if (counts.has(ref)) counts.set(ref, counts.get(ref)! + 1);
    }
  }
  t.diagnostic("⚠⚠ NOT EVERYTHING RAN. A SKIP IS NOT A PASS.");
  for (const path of missing) {
    const f = FIXTURES.find((x) => x.path === path)!;
    t.diagnostic(`  absent: ${path} — ${counts.get(path)} test files, proving: ${f.proves}`);
  }
  t.diagnostic("  These are gitignored client drawing sets. Nothing here is evidence about Revu interop.");
  // Passing on purpose — see this file's header. The report is the deliverable.
  assert.ok(true);
});

/* ── the guard that keeps it honest ───────────────────────────────────────── */

test("⚠⚠ no test hard-codes a fixture PATH — the constants are the only way in", () => {
  /**
   * ⚠⚠ **This replaces the old "reads a fixture ⇒ imports fixtures.ts" rule,
   * which became unfalsifiable on 2026-08-18.** Once every read goes through an
   * imported constant, a file *cannot* name a fixture without importing this
   * module — the old rule can no longer fail, and a rule that cannot fail is
   * not a guard.
   *
   * So the rule inverts. The danger is no longer a missing import; it is
   * someone reintroducing a literal path, which would (a) escape
   * `fixtureAbsent` and bring `ENOENT` back, and (b) pin the suite to one
   * directory again, undoing `AMED_FIXTURES`.
   *
   * ⚠ `public/` is included in the pattern deliberately, even though nothing
   * should reference it now: that is the exact mistake being prevented from
   * coming back — fixtures under `public/` are copied verbatim into the shipped
   * bundle by Vite.
   */
  const offenders: string[] = [];
  for (const file of scanned()) {
    const hits = codeLines(readFileSync(file, "utf8")).match(
      /["'`](?:public|fixtures)\/[^"'`]*\.(?:pdf|amed)["'`]/g,
    );
    if (hits) offenders.push(`${relative(ROOT, file)} → ${[...new Set(hits)].join(", ")}`);
  }
  assert.deepEqual(
    offenders,
    [],
    `these hard-code a fixture path; import the constant from engine/testing/fixtures.ts instead:\n  ${offenders.join("\n  ")}`,
  );
});

/**
 * Which fixtures a file's `fixtureAbsent(…)` calls actually cover, or `null`
 * when the file guards DYNAMICALLY.
 *
 * ⚠ `perPage.fixture.test.ts` loops a list and calls `fixtureAbsent(path)` per
 * item — correct, and unanalysable without a real evaluator. `null` means "this
 * file computes its guard, take its word for it" rather than pretending to know.
 */
function guardedFixtures(src: string): Set<string> | null {
  const code = codeLines(src);
  const alias = aliasMap(code);
  const out = new Set<string>();
  for (const m of code.matchAll(/fixtureAbsent\(\s*([A-Za-z_$][\w$]*)\s*\)/g)) {
    const canon = alias.get(m[1]);
    if (!canon) return null; // a variable — dynamically guarded
    out.add(BY_NAME[canon]);
  }
  return out;
}

test("⚠⚠ a file that reads TWO fixtures guards BOTH — the gap only shows on one machine", () => {
  /**
   * **`rasterCap.test.ts` had exactly this defect and nothing could see it.**
   * Its sheet-size test opens the bid set AND the architectural set, and skipped
   * on the bid set alone. On the owner's machine both are present, so it ran and
   * passed; in a clone both are absent, so it skipped. The failing configuration
   * — one fixture present, the other not — is the one nobody happens to have,
   * which is why a partial guard can sit there looking finished.
   *
   * ⚠ This is the per-file check the guard above deliberately stops short of.
   * It is safe to make it precise HERE because it only compares two sets that
   * are already extracted from code, and a file whose guard is computed rather
   * than named opts out explicitly rather than by accident.
   */
  const partial: string[] = [];
  let dynamic = 0;
  for (const file of scanned()) {
    const src = readFileSync(file, "utf8");
    const reads = fixtureRefs(src);
    if (!reads.length) continue;
    const guards = guardedFixtures(src);
    if (guards === null) {
      dynamic++;
      continue;
    }
    if (!guards.size) continue; // no guard at all — the import rule above owns that case
    const uncovered = reads.filter((p) => !guards.has(p));
    if (uncovered.length) partial.push(`${relative(ROOT, file)} → unguarded: ${uncovered.join(", ")}`);
  }
  assert.deepEqual(
    partial,
    [],
    `these guard SOME of the fixtures they read; the rest come back as ENOENT:\n  ${partial.join("\n  ")}`,
  );
  /**
   * The dynamic-guard exemption must stay small and real, not a hole that grows.
   *
   * ⚠ Raised 2 → 3 on 2026-09-07 for `security/securityActions.test.ts`, which
   * reads `BB_test.pdf` for the `security.get` cases and `sample.pdf` for
   * `security.set` — the writer needs a fixture present in every clone, the
   * reader needs the real Revu-authored file. **Each path has its own guard**
   * (`NO_BB`, `SAMPLE_ABSENT`), which is what the `partial` assertion above
   * proves: raising this number is only honest while that one is empty.
   */
  assert.ok(dynamic <= 3, `${dynamic} files now compute their guard — check each one still does it per path`);
});

test("⚠ the two-fixture guard is not vacuous — it recognises reads, guards and aliases", () => {
  const IMP = 'import { fixtureAbsent, wrongFixture, FHES, CHARLES } from "../testing/fixtures.ts";';
  assert.deepEqual(
    guardedFixtures(`${IMP}\nfixtureAbsent(FHES);\nreadFileSync(FHES);`),
    new Set([FHES]),
    "a plain guard was not recognised",
  );
  assert.deepEqual(
    guardedFixtures(
      `import { fixtureAbsent, FHES as FHES_PATH } from "../testing/fixtures.ts";\nfixtureAbsent(FHES_PATH);`,
    ),
    new Set([FHES]),
    "an IMPORT ALIAS hid a real guard",
  );
  assert.equal(
    guardedFixtures(`import { fixtureAbsent } from "../testing/fixtures.ts";\nconst s = fixtureAbsent(path);`),
    null,
    "a computed guard must opt out, not be read as covering nothing",
  );

  /**
   * ⚠⚠ **A guard call must not count as a read.** Without stripping
   * `fixtureAbsent(…)`/`wrongFixture(…)` first, this file would report FHES as
   * read-and-guarded and the partial-guard check could never fire on anything.
   */
  assert.deepEqual(
    fixtureRefs(`${IMP}\nconst NO = fixtureAbsent(FHES);`),
    [],
    "a guard call was counted as a read — the two-fixture check is now dead",
  );

  // And the shape the whole test exists for must still be detected as partial.
  const both = `${IMP}
const NO = fixtureAbsent(FHES);
const bytes = readFileSync(FHES);
const other = readFileSync(CHARLES);`;
  const guards = guardedFixtures(both)!;
  assert.deepEqual(
    fixtureRefs(both).filter((p) => !guards.has(p)),
    [CHARLES],
    "the rasterCap shape is no longer detected — this guard has stopped working",
  );
});

test("⚠ the registry names every fixture the suite actually reads", () => {
  // A fourth fixture introduced without a `FIXTURES` entry is invisible to the
  // banner — it would go missing silently, which is the failure mode this file
  // was written to remove.
  const known = new Set(FIXTURES.map((f) => f.path));
  const seen = new Set<string>();
  for (const file of scanned()) for (const ref of fixtureRefs(readFileSync(file, "utf8"))) seen.add(ref);
  assert.deepEqual([...seen].filter((p) => !known.has(p)).sort(), [], "add it to FIXTURES with what it proves");
});

test("⚠⚠ the scanner reads CODE, not prose — the nine false alarms that made it necessary", () => {
  /**
   * Both directions, because only one of them is safe to get wrong. Missing a
   * real read puts `ENOENT` back; flagging a comment trains people to silence
   * the guard. Every input here is a shape that actually occurs in this repo —
   * including the one that defeated an earlier scanner.
   */
  const IMP = 'import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";';
  assert.deepEqual(fixtureRefs(`${IMP}\n/** frames from BB_TEST page 0. */`), [], "prose counted as a read");
  assert.deepEqual(fixtureRefs(`${IMP}\n  // see BB_TEST`), [], "a line comment counted as a read");
  assert.deepEqual(
    fixtureRefs(`${IMP}\n/**\n * Measured on BB_TEST, 2026-07-28.\n */\nconst x = 1;`),
    [],
    "a MULTI-LINE doc comment counted as a read — the shape all nine had",
  );
  assert.deepEqual(
    fixtureRefs(`${IMP}\nconst bytes = readFileSync(BB_TEST);`),
    [BB_TEST],
    "a real read was missed",
  );
  assert.deepEqual(
    fixtureRefs('import { SAMPLE } from "../testing/fixtures.ts";\nreadFileSync(SAMPLE);'),
    [],
    "the one COMMITTED fixture needs no guard and must not be reported",
  );

  /**
   * ⚠⚠ The regression. `panelWiring.test.ts` carries this regex verbatim; its
   * three backticks opened a template literal in a character-by-character
   * scanner, which then read the rest of the file as one string and pronounced
   * a doc comment forty lines later to be code. `codeLines` works a line at a
   * time and never looks at quotes, which is why it survives this.
   */
  const withRegex = [
    IMP,
    'const re = /className=\\{?[`"]([^`"]*)[`"]/g;',
    "/** Measured on BB_TEST. */",
    "const y = 2;",
  ].join("\n");
  assert.deepEqual(fixtureRefs(withRegex), [], "a regex literal derailed the scanner — again");
});

/* ── the helper's own contract ────────────────────────────────────────────── */

test("⚠⚠ a PRESENT fixture yields undefined — the guard must cost nothing when the file is there", () => {
  /**
   * The failure that would be worst: a guard that skips even on the owner's
   * machine. Every interop test would report as skipped, the suite would be
   * green, and the parity work would stop being checked anywhere at all — the
   * exact condition this change set out to end, reached by the fix rather than
   * by the bug.
   */
  assert.equal(fixtureAbsent(SAMPLE), undefined, "sample.pdf is committed and must never skip");
  assert.ok(existsSync(SAMPLE), "the committed fixture is gone — check .gitignore's ! rule");
});

test("⚠ an absent fixture's reason NAMES THE FILE — a bare `true` tells the reader nothing", () => {
  // `{ skip: true }` prints "skipped" and stops. The string is what turns the
  // line into an instruction: which file, and why it is not in the repo.
  const reason = fixtureAbsent(ABSENT);
  assert.ok(reason?.includes("definitely-not-here.pdf"));
  assert.ok(reason?.includes("AMED_FIXTURES"), "the reason must name the fix, not just the problem");
});
