import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { markupsFromAnnots } from "../import/pdfAnnotImport.ts";
import { readAnnotDicts } from "../import/annotDicts.ts";
import { translateMarkup } from "../scene/transform.ts";
import type { Markup } from "../scene/markup.ts";
import { canonicalJson, hashCanonical } from "./canonical.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * Canonical JSON against REAL markups, not hand-built objects.
 *
 * `canonical.test.ts` proves the rules on shapes chosen to exercise them. This
 * file proves the same rules on the markups a real Bluebeam file actually
 * produces — 76 annotations across four pages of `BB_test.pdf`, carrying
 * the field mix the model really has (optional properties left absent, nested
 * style objects, point arrays, `fillColor: null`, imported measurement
 * metadata). §0.4's rule, applied to a pure module: the shapes I would invent
 * are the shapes I already believe in.
 *
 * ⚠ The file lives in `fixtures/`, NOT `dist/` — vite empties `dist` on build.
 */

const FILE = BB_TEST;

/**
 * Import page `pageNum`'s annotations the way the app does — same importer,
 * same `/NM`+`/Subj` merge from the raw dictionaries (pdf.js exposes neither).
 * `page` is 0-based in the model, `getPage` is 1-based.
 */
async function realMarkups(pageNum: number): Promise<Markup[]> {
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await doc.getPage(pageNum + 1);
  const raw = await page.getAnnotations({ intent: "display" });
  const dicts = await readAnnotDicts(ab).catch(() => new Map<string, Record<string, unknown>>());
  const annots = raw.map((a: Record<string, unknown>) => ({ ...a, ...(dicts.get(String(a.id)) ?? {}) }));
  const view = page.view as number[];
  let n = 0;
  const { markups } = markupsFromAnnots(annots as never, pageNum, {
    geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
    // Deterministic ids: a random id would change the blob hash on every run
    // and quietly turn the dedup assertions into tautologies.
    newId: () => `p${pageNum}-${n++}`,
    layerId: null,
  });
  return markups;
}

test("⚠ real Revu markups canonicalize idempotently — the property, on the real field mix", { skip: NO_BB }, async () => {
  const markups = await realMarkups(1);
  assert.ok(markups.length > 5, `expected real markups, got ${markups.length}`);

  for (const m of markups) {
    const once = canonicalJson(m);
    const twice = canonicalJson(JSON.parse(once));
    assert.equal(twice, once, `not a fixed point: ${m.type} ${m.id}`);
    // Independent reader: the platform JSON parser, not this emitter.
    assert.doesNotThrow(() => JSON.parse(once));
    assert.equal(await hashCanonical(JSON.parse(once)), await hashCanonical(m));
  }
});

test("⚠⚠ NO FIELD of a real markup is silently dropped — every defined key reaches the blob", { skip: NO_BB }, async () => {
  // This is the `markupPatch` / `TIER_A` shape of bug, in the version store:
  // a field the model has and the serializer does not is stripped without a
  // word, so it commits, restores as absent, and the markup comes back subtly
  // wrong. The distinctness check this replaced did NOT catch it — real markups
  // stay distinct on their other fields even with `geo`, `points` and `id`
  // dropped, which a mutation run demonstrated.
  const markups = await realMarkups(1);
  assert.ok(markups.length > 5, `expected real markups, got ${markups.length}`);

  for (const m of markups) {
    const round = JSON.parse(canonicalJson(m)) as Record<string, unknown>;
    for (const [key, value] of Object.entries(m as unknown as Record<string, unknown>)) {
      if (value === undefined) continue; // rule 3: absent by design
      assert.ok(key in round, `${m.type} ${m.id}: key "${key}" did not survive canonicalization`);
      assert.deepEqual(
        round[key],
        JSON.parse(canonicalJson(value)),
        `${m.type} ${m.id}: value of "${key}" changed on the way through`,
      );
    }
  }
});

test("every real markup hashes distinctly — no two of them collide", { skip: NO_BB }, async () => {
  const markups = await realMarkups(1);
  const hashes = await Promise.all(markups.map(hashCanonical));
  assert.equal(new Set(hashes).size, markups.length, "two distinct real markups produced the same blob hash");
});

test("⚠ the dedup property on real data — moving ONE markup changes exactly ONE blob", { skip: NO_BB }, async () => {
  const markups = await realMarkups(1);
  const before = await Promise.all(markups.map(hashCanonical));

  // Move a real markup with the app's own transform, not by editing a literal.
  const moved = markups.map((m, i) => (i === 3 ? translateMarkup(m, 12.5, -7.25) : m));
  const after = await Promise.all(moved.map(hashCanonical));

  const changed = before.filter((h, i) => h !== after[i]);
  assert.equal(changed.length, 1, `expected 1 changed blob, got ${changed.length}`);
  // §H2.6's gate, stated on real markups: the store grows by one, not by N.
  assert.equal(new Set([...before, ...after]).size, markups.length + 1);
});

test("⚠ a move and its exact inverse restores the ORIGINAL blob — no history fork from float noise", { skip: NO_BB }, async () => {
  const markups = await realMarkups(1);
  const there = markups.map((m) => translateMarkup(m, 0.7, 2.3));
  const back = there.map((m) => translateMarkup(m, -0.7, -2.3));

  const beforeHashes = await Promise.all(markups.map(hashCanonical));
  const backHashes = await Promise.all(back.map(hashCanonical));
  assert.deepEqual(backHashes, beforeHashes, "a round-trip move forked the blobs — precision rule is not holding");
});

test("real markups from every page canonicalize without a refusal", { skip: NO_BB }, async () => {
  // The refusals (NaN, Infinity, function, symbol, cycle) must never fire on
  // ordinary imported content. If one does, it is the importer that is wrong.
  let total = 0;
  for (const p of [0, 1, 2, 3]) {
    const markups = await realMarkups(p);
    total += markups.length;
    for (const m of markups) {
      assert.doesNotThrow(() => canonicalJson(m), `page ${p} ${m.type} ${m.id} was refused`);
    }
  }
  assert.ok(total > 40, `expected the real 4-page annotation set, got ${total}`);
});
