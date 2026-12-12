import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { enrichAnnot, readAnnotDicts } from "./annotDicts.ts";
import { markupsFromAnnots, type RawAnnot } from "./pdfAnnotImport.ts";
import { fixtureAbsent, BB_AMED_KEYS } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_FIX = fixtureAbsent(BB_AMED_KEYS);

/**
 * **Does REVU preserve our private `/Amed*` keys across a save of its own?**
 *
 * ⚠⚠ **The whole private-key strategy rests on this, and nothing had ever asked
 * it.** `spec_interop.md` §5.1's retirement moves a measurement's intent to
 * `/AmedIntent` when there is no scale to back it, and the Dimension-vs-Length
 * discriminator is `/AmedOffset`. Both are keys no other reader knows. If Revu
 * dropped unknown keys on save, then the moment a takeoff went out to a
 * consultant and came back:
 *
 * - an uncalibrated measurement would return as **anonymous geometry** — the
 *   exact quantity loss the retirement exists to prevent, just relocated; and
 * - a Dimension would return as a **Length measurement** and rejoin the takeoff
 *   quantities, which is the defect that motivated `/AmedOffset` in the first
 *   place.
 *
 * ⚠ Rule R5 is measured for ANNOTATIONS — all 76 of `BB_test.pdf` survive a
 * round trip. It says nothing about private KEYS on them, and the two are not
 * the same claim.
 *
 * ✅ The fixture is one of OUR exports, opened in Revu 20, **saved by Revu**
 * (Save As, so Revu's writer ran over every annotation) and brought back over
 * the file bridge. Measured 2026-08-19: every key survives.
 *
 * ⚠ This test reads the file rather than re-running the experiment — the VM is
 * not available to `npm test`. What it guards is our own READER: if the import
 * of these keys regresses, a file that provably still contains them stops
 * yielding the markups it should.
 */

const WANT: Record<string, readonly string[]> = {
  "AMED-LENGTH": ["AmedIntent"],
  "AMED-DIM": ["AmedIntent", "AmedOffset", "AmedManual", "AmedManualText"],
  "AMED-COUNT": ["IT", "AmedLabelColor", "AmedLabelComment"],
};

/** `{Subj -> the keys present}` for the three annotations under test. */
async function keysBySubject(path: string): Promise<Map<string, Set<string>>> {
  const doc = await PDFDocument.load(readFileSync(path), { throwOnInvalidObject: false });
  const out = new Map<string, Set<string>>();
  for (const page of doc.getPages()) {
    const arr = page.node.lookup(PDFName.of("Annots"));
    if (!(arr instanceof PDFArray)) continue;
    for (let i = 0; i < arr.size(); i++) {
      const a = arr.lookup(i);
      if (!(a instanceof PDFDict)) continue;
      const subj = a.lookup(PDFName.of("Subj"));
      const name = subj instanceof PDFString ? subj.decodeText() : undefined;
      if (!name || !(name in WANT)) continue;
      out.set(name, new Set(a.keys().map((k) => k.asString().replace(/^\//, ""))));
    }
  }
  return out;
}

test("⚠⚠ Revu PRESERVES every private /Amed* key across its own save", { skip: NO_FIX }, async () => {
  const found = await keysBySubject(BB_AMED_KEYS);
  // ⚠ Non-vacuity: an empty map would make every assertion below pass.
  assert.equal(found.size, 3, "the three annotations under test are not all in the fixture");
  for (const [subj, keys] of Object.entries(WANT)) {
    const got = found.get(subj)!;
    const missing = keys.filter((k) => !got.has(k));
    assert.deepEqual(missing, [], `Revu dropped ${missing.join(", ")} from ${subj}`);
  }
  // ⚠ And the negative that makes the §5.1 case: the uncalibrated measurement
  // still has NO standard /IT. If Revu had invented one, the retirement would be
  // undone by the very reader it protects.
  assert.ok(!found.get("AMED-LENGTH")!.has("IT"), "Revu added an /IT we deliberately withheld");
  assert.ok(!found.get("AMED-DIM")!.has("IT"), "Revu added an /IT to the dimension");
});

test("⚠⚠ and the markups come back as the tools they went out as", { skip: NO_FIX }, async () => {
  // The product claim, not the byte claim. A key that survives and is not read
  // is worth nothing.
  const b = new Uint8Array(readFileSync(BB_AMED_KEYS));
  const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const doc = await pdfjs.getDocument({ data: b.slice() }).promise;
  const page = await doc.getPage(1);
  const raw = (await page.getAnnotations({ intent: "display" })) as unknown as RawAnnot[];
  const enriched = raw.map((a) => {
    const d = a.id ? dicts.get(a.id) : undefined;
    return d ? enrichAnnot(a, d) : a;
  });
  await doc.loadingTask.destroy();
  const { markups } = markupsFromAnnots(enriched, 0, { newId: () => "n", geometry: null });
  const by = new Map(markups.map((m) => [m.subject ?? "", m]));
  assert.equal(by.size, 3, "the round trip did not yield the three markups");

  assert.equal(by.get("AMED-LENGTH")?.type, "length",
    "an uncalibrated measurement came back as anonymous geometry after a pass through Revu");

  const dim = by.get("AMED-DIM") as Extract<(typeof markups)[number], { type: "lengthdim" }>;
  assert.equal(dim?.type, "lengthdim", "a Dimension came back as a Length and rejoined the takeoff");
  assert.equal(dim.offset, 14, "the stand-off did not survive Revu");
  assert.equal(dim.manual, true, "the label would now be recomputed against a scale");
  assert.equal(dim.manualText, "8'-0\" CLR");

  const cnt = by.get("AMED-COUNT") as { type: string; labelComment?: string; labelColor?: string };
  assert.equal(cnt?.type, "count");
  // ⚠ These two are the ones a PDF NAME would have corrupted — `#ff8800` losing
  // its `#` to an escape, and every space in the comment becoming `#20`. That
  // they read back cleanly THROUGH REVU is the end-to-end proof of the
  // `PDFString` fix, not just of our own reader.
  assert.equal(cnt.labelColor, "#ff8800", "a colour came back mangled");
  assert.equal(cnt.labelComment, "north wall run", "a user's comment came back mangled");
});
