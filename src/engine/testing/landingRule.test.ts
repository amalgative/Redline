import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LANDING_RULE } from "./landingRule.ts";

/**
 * **Every gate that pins a file byte-identical to Draft prints the landing rule.**
 *
 * The rule reached Redline on 2026-09-13 after living in Draft alone for two
 * days — a rule about keeping two repos in step, in one of them. Redline has
 * four assertions that can print it. This keeps a fifth from being added
 * without it, which is the copies rule (CLAUDE.md) applied to a message.
 *
 * ⚠⚠ Written against the traps this repo recorded while building the guard
 * before this one (`devDirUse.test.ts`, 2026-09-11):
 * - **It excludes ITSELF from the scan.** This file names both idioms it looks
 *   for, and a self-scanning census satisfies its own patterns.
 * - **It matches a USE, not a mention**: an interpolation `${LANDING_RULE}`,
 *   counted per file against that file's byte-identity tests, so a new gate in a
 *   file that already imports the rule still has to print it.
 * - **Its floor asserts the POPULATION** (files declaring such a gate), not the
 *   defect — a floor that needs a violation to exist goes vacuous on success.
 */

const SELF = join("src", "engine", "testing", "landingRule.test.ts");

function testFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...testFiles(p));
    else if (e.name.endsWith(".test.ts")) out.push(p);
  }
  return out;
}

/** A test DECLARATION whose title pins a file byte-identical to Draft. */
const GATE = /test\(\s*[`"'][^`"']*BYTE-IDENTICAL to Draft/g;
const USE = /\$\{LANDING_RULE\}/g;

const gates = testFiles("src")
  .filter((p) => p !== SELF)
  .map((path) => {
    const src = readFileSync(path, "utf8");
    return { path, gates: (src.match(GATE) ?? []).length, uses: (src.match(USE) ?? []).length };
  })
  .filter((f) => f.gates > 0);

test("⚠⚠ the scan can SEE — the files that pin to Draft are found", () => {
  /* The population, not the defect: `portableDrift`, `plotDrift` and
     `chooserDrift` today. If this drops, the idiom moved and the check below is
     vacuous rather than satisfied. */
  assert.ok(gates.length >= 3, `found only ${gates.length} files declaring a BYTE-IDENTICAL-to-Draft gate: ${gates.map((g) => g.path).join(", ")}`);
});

test("⚠⚠⚠ every byte-identical-to-Draft gate prints the landing rule", () => {
  const short = gates.filter((g) => g.uses < g.gates).map((g) => `${g.path} — ${g.gates} gate(s), ${g.uses} print(s) of \${LANDING_RULE}`);
  assert.deepEqual(
    short,
    [],
    "\nThese drift gates can fail WITHOUT telling the reader about the landing rule, so a red one reads as\n" +
      "\"copy the bytes across\" — the one fix the rule forbids. Append it to the assertion message:\n" +
      "  `…port the difference…\\n\\n${LANDING_RULE}`   // engine/testing/landingRule.ts\n",
  );
});

test("⚠ …and the rule still SAYS the rule — identical is not the same as correct", () => {
  assert.match(LANDING_RULE, /Two commits naming each other/, "the landing rule no longer states the procedure");
  assert.match(LANDING_RULE, /SECOND repo's gate is EXPECTED/, "the landing rule no longer says the second gate is expected red");
});
