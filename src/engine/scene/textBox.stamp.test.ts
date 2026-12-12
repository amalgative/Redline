import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
// ⚠⚠ ORDER MATTERS — `PdfJsRenderer` sets `GlobalWorkerOptions.workerSrc` from a
// Vite `?url` import at module load and the test hook resolves it to "". So
// workerSrc must be set AFTER this import (see `links/importDocLinks.fhes.test.ts`).
import { PdfJsRenderer } from "../render/PdfJsRenderer.ts";
import * as pdfjsLib from "pdfjs-dist";
import { enrichAnnot, readAnnotDicts } from "../import/annotDicts.ts";
import { markupsFromAnnots } from "../import/pdfAnnotImport.ts";
import { placeEditedTextBox } from "./textBox.ts";
import { newId, type Markup, type TextMarkup } from "./markup.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

// ⚠ Resolved, never hardcoded — `node_modules` is a per-worktree symlink.
pdfjsLib.GlobalWorkerOptions.workerSrc = createRequire(import.meta.url).resolve(
  "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
);

/**
 * The stamp-label rule against **real Bluebeam Revu output**, not a stub.
 *
 * `BB_test.pdf` is the file the whole interop suite is verified on. Its
 * tool-chest stamps are what the owner's report is about, so the frames here are
 * read out of it rather than typed — a number typed into a test stops describing
 * the file the moment the file changes, which this codebase has been bitten by
 * (`importLinks.test.ts` pinned a measured count whose MEANING was wrong).
 */

const FIXTURE = BB_TEST;

async function importedTexts(): Promise<TextMarkup[]> {
  const buf = readFileSync(FIXTURE);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  const r = new PdfJsRenderer();
  await r.load(ab);
  const dicts = await readAnnotDicts(ab);
  const out: TextMarkup[] = [];
  for (let pg = 0; pg < r.pageCount(); pg++) {
    const raw = await r.getPageAnnotations!(pg);
    if (!raw.length) continue;
    const enriched = raw.map((a) => {
      const d = a.id ? dicts.get(a.id) : undefined;
      return d
        ? enrichAnnot(a, d)
        : a;
    });
    const geometry = (await r.pageGeometry?.(pg)) ?? null;
    const res = markupsFromAnnots(enriched as never, pg, {
      geometry: geometry ?? null, newId, layerId: null, fallbackAuthor: "Imported",
    });
    for (const m of res.markups as Markup[]) if (m.type === "text") out.push(m);
  }
  return out;
}

test("⚠ the fixture really does deliver framed stamp labels — else everything below is vacuous", { skip: NO_BB }, async () => {
  const texts = await importedTexts();
  const framed = texts.filter((t) => t.vAlign === "middle");
  assert.ok(texts.length >= 10, `only ${texts.length} text markups imported`);
  assert.ok(framed.length >= 8, `only ${framed.length} framed labels — the sweep would prove little`);
  // The premise of the whole fix: none of them carries `autoSize`, so the old
  // `m.autoSize ?? true` treated every one as a shrink-wrap.
  const withAutoSize = framed.filter((t) => t.autoSize !== undefined);
  assert.deepEqual(withAutoSize.map((t) => t.content), [], "a framed label arrived WITH autoSize");
  // And they are centred, which is why a top-left re-anchor is visible.
  for (const t of framed) assert.equal(t.align, "center", `framed label "${t.content}" is not centred`);
});

test("⚠⚠ editing any framed label in the real file leaves its box byte-identical", { skip: NO_BB }, async () => {
  const framed = (await importedTexts()).filter((t) => t.vAlign === "middle");
  // What typing does: the content is re-measured, and for these frames the
  // measurement is nowhere near the frame (an "A101" frame is 11 pt wide).
  const measurements = [
    { width: 80, height: 14.4 },   // the old 80 pt minimum display width
    { width: 240, height: 100 },   // a much longer label
    { width: 6, height: 8 },       // a much shorter one
  ];
  for (const t of framed) {
    for (const measured of measurements) {
      const box = placeEditedTextBox(t, measured, { fit: true });
      assert.deepEqual(
        box,
        { x: t.x, y: t.y, width: t.width, height: t.height },
        `"${t.content}" (${t.width.toFixed(1)}×${t.height.toFixed(1)}) moved for ${JSON.stringify(measured)}`,
      );
    }
  }
});

test("⚠⚠ …and the OLD rule moved every one of them — the regression this replaces", { skip: NO_BB }, async () => {
  // The counter-measurement. Without it, "the box does not move" could pass on a
  // rule that never had anything to fix, and the size of the defect would be
  // unrecorded. This reproduces the old arithmetic: top-left fixed, box refitted.
  const framed = (await importedTexts()).filter((t) => t.vAlign === "middle");
  const oldRule = (t: TextMarkup, m: { width: number; height: number }) => ({
    x: t.x, y: t.y + t.height - m.height, width: m.width, height: m.height,
  });
  const measured = { width: 80, height: 14.4 }; // the no-edit case: 80 pt floor
  let moved = 0;
  let worstDx = 0;
  let worstDy = 0;
  for (const t of framed) {
    const o = oldRule(t, measured);
    const dx = Math.abs((o.x + o.width / 2) - (t.x + t.width / 2));
    const dy = Math.abs((o.y + o.height / 2) - (t.y + t.height / 2));
    if (dx > 0.5 || dy > 0.5) moved++;
    worstDx = Math.max(worstDx, dx);
    worstDy = Math.max(worstDy, dy);
  }
  assert.equal(moved, framed.length,
    `only ${moved} of ${framed.length} framed labels were displaced by the old rule`);
  // Recorded so the scale of the defect is on the record, not just its existence.
  assert.ok(worstDx > 15, `worst horizontal drift only ${worstDx.toFixed(1)} pt`);
  assert.ok(worstDy > 5, `worst vertical drift only ${worstDy.toFixed(1)} pt`);
});
