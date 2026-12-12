import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFArray, PDFDict } from "pdf-lib";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * **`spec_interop.md` §6 / §9 step 7 — L3 #4: dash phase & caps. NOT MEASURABLE
 * ON THIS FIXTURE, and this file exists to say so with evidence.**
 *
 * §6: *"`/BS <</W 0.5 /S/S>>` measured; sample the dashed ones for `/D` and read
 * the AP's `d` operator."* ⚠ **There are no dashed ones.** All 55 real `/BS`
 * entries in `BB_test.pdf` are `/S /S` — solid. §6's own quoted example is a
 * SOLID border, which is the tell.
 *
 * ⚠⚠ **THREE THINGS IN THIS FILE LOOK LIKE DASH DATA AND ARE NOT.** A raw byte
 * grep finds all three and each produces a confident false positive:
 *
 *   1. **`/S /D` × 3** — NOT a dashed border style. These are Bluebeam session
 *      records: `<</S/D /SID(…) /IID(…) /R true /ModDate(…)>>`, where `/S /D`
 *      means something else entirely in a different dictionary.
 *   2. **`/D [` × 12** — NOT dash arrays. They are the **distance-format arrays
 *      inside `/Measure` dictionaries** (`/D[<</Type/NumberFormat/U(')…>>…]`),
 *      the very ones `measureDict.ts` writes. Twelve matches the twelve
 *      `/Type /Measure` dictionaries exactly.
 *   3. **`/BE` × 5** — cloud BORDER EFFECT, not a dash pattern. Already handled.
 *
 * **So a dashed-line convention needs a fixture that contains one.** Our own
 * `amalgative-all-tools-annotations` carries one of every markup TYPE but only
 * solid lines, so it cannot stand in either. Same shape as §A2's highlight:
 * real in the code, unexercised by the fixture.
 *
 * ⚠⚠ **NO CODE MUTANT CAN KILL THESE TESTS, and that is stated rather than
 * papered over.** They assert facts about a FIXTURE, not behaviour of ours —
 * nothing in `src/` can change their outcome. What they DO catch is the fixture
 * being replaced or re-saved (as `amalgative-all-tools-annotations.pdf` already
 * was, by macOS Preview), and the day it gains a dashed border they fail and
 * say so. That is their whole job; they are a measurement kept honest, not a
 * guard on our code.
 *
 * ⚠ What our export writes is unaffected and untested-against-Revu:
 * `dashArrayFor` emits `[6,4]` dashed, `[1.5,3]` dotted, `[6,3,1.5,3]` dash-dot,
 * `[12,5]` long-dash, `[12,4,1.5,4]` long-dash-dot, each scaled by `dashScale`.
 * Whether those match Revu's is **unknown and unmeasurable here.**
 */

const FIXTURE = BB_TEST;

async function borderStyles(): Promise<{ s: string; hasD: boolean }[]> {
  const b = new Uint8Array(readFileSync(FIXTURE));
  const doc = await PDFDocument.load(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  const out: { s: string; hasD: boolean }[] = [];
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a: PDFDict | undefined = annots.lookup(i, PDFDict);
      if (!a) continue;
      const bs: unknown = a.lookup(PDFName.of("BS"));
      if (!(bs instanceof PDFDict)) continue;
      out.push({
        s: String(bs.lookup(PDFName.of("S")) ?? ""),
        hasD: bs.lookup(PDFName.of("D")) instanceof PDFArray,
      });
    }
  }
  return out;
}

test("⚠ the /BS scan is not vacuous — it finds real border styles", { skip: NO_BB }, async () => {
  const bs = await borderStyles();
  assert.ok(bs.length >= 40, `found only ${bs.length} /BS dictionaries`);
});

test("⚠⚠ NOT ONE annotation border in the fixture is dashed — §6's L3 #4 cannot be measured here", { skip: NO_BB }, async () => {
  const bs = await borderStyles();
  const dashed = bs.filter((x) => x.s === "/D" || x.hasD);
  assert.deepEqual(
    dashed,
    [],
    "a dashed border appeared — §6's dash convention IS measurable now, go and measure it",
  );
  assert.ok(bs.every((x) => x.s === "/S"), "every border style should be solid");
});

test("⚠⚠ the three raw-grep false positives, pinned so nobody chases them again", { skip: NO_BB }, () => {
  const raw = Buffer.from(readFileSync(FIXTURE)).toString("latin1");
  const count = (re: RegExp) => (raw.match(re) ?? []).length;

  // 1. `/S /D` — Bluebeam SESSION records, not a border style.
  assert.equal(count(/\/S\s*\/D/g), 3);
  assert.match(raw, /\/S\/D\/SID\(/, "the /S /D hits should be session records with a /SID");

  // 2. `/D [` — the distance formats inside /Measure, one per measure dict.
  assert.equal(count(/\/D\s*\[/g), 12);
  assert.equal(count(/\/Type\s*\/Measure/g), 12, "…which is exactly the number of /Measure dictionaries");
  assert.equal(count(/\/D\s*\[[^\]]*\/XYZ/g), 0, "none of them is a GoTo destination either");

  // 3. `/BE` — the cloud border EFFECT, already handled elsewhere.
  assert.equal(count(/\/BE/g), 5);
});
