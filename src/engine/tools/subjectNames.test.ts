import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SUBJECT } from "./tools.ts";
import { readAnnotDicts } from "../import/annotDicts.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * Our default Subjects must match Bluebeam Revu's.
 *
 * **Subject is the grouping key, not a label.** The Markups List rolls takeoff
 * totals up by Subject, so if our Length measurements said "Length" and Revu's
 * said "Length Measurement", a sheet marked up in both would show two groups and
 * split the total — a wrong number on a bid, from a naming mismatch.
 *
 * The fixture is a real Revu file, so these expectations come from Revu itself
 * rather than from documentation or memory.
 */

const FILE = BB_TEST;

async function revuSubjects(): Promise<Set<string>> {
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  return new Set([...dicts.values()].map((d) => d.subj).filter((s): s is string => !!s));
}

test("the measurement Subjects we write are the ones Revu writes", { skip: NO_BB }, async () => {
  const revu = await revuSubjects();
  // If any of these fail, a mixed document splits its takeoff totals in two.
  for (const ours of [SUBJECT.length, SUBJECT.area, SUBJECT.count, SUBJECT.polylength]) {
    assert.ok(revu.has(ours), `Revu has no Subject "${ours}"; it uses ${[...revu].sort().join(" | ")}`);
  }
});

test("PolyLine keeps Revu's capitalisation", { skip: NO_BB }, async () => {
  const revu = await revuSubjects();
  assert.ok(revu.has(SUBJECT.polyline), `expected "${SUBJECT.polyline}" among Revu's subjects`);
});

test("Text Box matches Revu's text tool", { skip: NO_BB }, async () => {
  const revu = await revuSubjects();
  assert.ok(revu.has(SUBJECT.text), `expected "${SUBJECT.text}" among Revu's subjects`);
});

test("every SUBJECT value is a non-empty string", () => {
  // An empty Subject would put a markup in the "(none)" bucket, which is where
  // untagged geometry goes — a measurement must never land there.
  for (const [k, v] of Object.entries(SUBJECT)) {
    assert.equal(typeof v, "string", `${k} is a string`);
    assert.ok(v.trim().length > 0, `${k} is not blank`);
  }
});
