import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, degrees, rgb } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  subpathsFromOperatorList,
  subpathsToCanonical,
  subpathsOutside,
} from "../geometry/contentPoints.ts";
import {
  canonicalToUser,
  mapRect,
  normalizeQuarter,
  userToCanonical,
  type PdfBox,
  type Quarter,
} from "../export/pageTransform.ts";

/**
 * §1394 Limit by Selection — the COORDINATE half.
 *
 * `PdfJsRenderer.getPageSubpaths` needs a browser to construct, so this
 * exercises the same three steps it performs (replay the stream, map the
 * selection canonical→user, map the subpaths user→canonical) against pdf.js's
 * own viewport as the oracle. As everywhere in this suite the expected values
 * do NOT come from the code under test.
 *
 * The failure this guards is silent: get the mapping wrong and the eraser paints
 * over a piece of unrelated drawing while leaving the intruding wall in the
 * template, so the search returns nothing and the picture looks fine.
 */

const MEDIA: [number, number] = [612, 792];
const CROP: PdfBox = { x0: 72, y0: 100, x1: 540, y1: 700 };

/** A page with a small SYMBOL and a long WALL that runs off past both. */
const SYMBOL = { x: 200, y: 300, width: 40, height: 40 };
const WALL = { x: 90, y: 315, width: 430, height: 3 };

async function fixture(crop: PdfBox | null, rotate: Quarter): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage(MEDIA);
  page.drawRectangle({ ...SYMBOL, borderColor: rgb(0, 0, 0), borderWidth: 1 });
  page.drawRectangle({ ...WALL, color: rgb(0, 0, 0) });
  if (crop) page.setCropBox(crop.x0, crop.y0, crop.x1 - crop.x0, crop.y1 - crop.y0);
  if (rotate) page.setRotation(degrees(rotate));
  return await doc.save();
}

/** What the renderer does, minus the browser. */
async function extract(bytes: Uint8Array, selectionCanonical?: ReturnType<typeof rect>) {
  const doc = await pdfjs.getDocument({ data: bytes }).promise;
  const page = await doc.getPage(1);
  const opList = await page.getOperatorList();
  const view = page.view as [number, number, number, number];
  const box: PdfBox = { x0: view[0], y0: view[1], x1: view[2], y1: view[3] };
  const rotate = normalizeQuarter(page.rotate ?? 0);

  const keepVerticesIn = selectionCanonical
    ? mapRect(canonicalToUser(box, rotate), selectionCanonical)
    : undefined;
  const raw = subpathsFromOperatorList(
    { fnArray: Array.from(opList.fnArray), argsArray: opList.argsArray as unknown[] },
    pdfjs.OPS as unknown as Record<string, number>,
    { keepVerticesIn },
  );
  return {
    canonical: subpathsToCanonical(raw.subpaths, userToCanonical(box, rotate)),
    box,
    rotate,
    page,
  };
}

const rect = (minX: number, minY: number, maxX: number, maxY: number) => ({
  minX,
  minY,
  maxX,
  maxY,
});

// ── mapRect, the four-corner rule ───────────────────────────────────────────

test("⚠ mapRect uses all FOUR corners — two is wrong the moment a page rotates", () => {
  const box: PdfBox = { x0: 0, y0: 0, x1: 612, y1: 792 };
  const m = userToCanonical(box, 90);
  const r = rect(100, 200, 300, 500);
  const mapped = mapRect(m, r);

  assert.ok(mapped.minX <= mapped.maxX, `minX ${mapped.minX} > maxX ${mapped.maxX}`);
  assert.ok(mapped.minY <= mapped.maxY, `minY ${mapped.minY} > maxY ${mapped.maxY}`);

  // The naive two-corner spelling, written out, to show it really does invert.
  const a = { x: m[0] * r.minX + m[2] * r.minY + m[4], y: m[1] * r.minX + m[3] * r.minY + m[5] };
  const b = { x: m[0] * r.maxX + m[2] * r.maxY + m[4], y: m[1] * r.maxX + m[3] * r.maxY + m[5] };
  assert.ok(a.x > b.x || a.y > b.y, "the fixture must actually exercise the axis swap");

  // A quarter turn swaps the side lengths.
  assert.ok(Math.abs(mapped.maxX - mapped.minX - 300) < 1e-6);
  assert.ok(Math.abs(mapped.maxY - mapped.minY - 200) < 1e-6);
});

test("mapRect is the identity's no-op, and round-trips through the inverse", () => {
  const box: PdfBox = CROP;
  for (const rot of [0, 90, 180, 270] as Quarter[]) {
    const there = mapRect(canonicalToUser(box, rot), rect(10, 20, 110, 220));
    const back = mapRect(userToCanonical(box, rot), there);
    for (const [k, v] of Object.entries(rect(10, 20, 110, 220))) {
      assert.ok(
        Math.abs(back[k as keyof typeof back] - v) < 1e-6,
        `rot ${rot}: ${k} came back ${back[k as keyof typeof back]}, wanted ${v}`,
      );
    }
  }
});

// ── the subpaths themselves ─────────────────────────────────────────────────

test("the wall and the symbol come back as SEPARATE objects", async () => {
  const { canonical } = await extract(await fixture(null, 0));
  // Two drawn rectangles → at least two subpaths; each is its own object, which
  // is the whole premise of §1394.
  assert.ok(canonical.length >= 2, `expected ≥2 subpaths, got ${canonical.length}`);
});

test("⚠ subpaths land where pdf.js says the content is, on a cropped page", async () => {
  const { canonical, box, rotate, page } = await extract(await fixture(CROP, 0));
  // Oracle: pdf.js maps user → viewport, and canonical is that flipped Y-up.
  const vp = page.getViewport({ scale: 1, rotation: rotate });
  const [vx, vy] = vp.convertToViewportPoint(SYMBOL.x, SYMBOL.y);
  const expected = { x: vx, y: vp.height - vy };

  const hit = canonical.find(
    (s) =>
      Math.abs(s.minX - expected.x) < 2 &&
      Math.abs(s.minY - expected.y) < 2 &&
      Math.abs(s.maxX - s.minX - SYMBOL.width) < 2,
  );
  assert.ok(
    hit,
    `no subpath at pdf.js's own ${JSON.stringify(expected)}; got ` +
      JSON.stringify(canonical.slice(0, 4)),
  );
  assert.notEqual(box.x0, 0, "the fixture must have a non-origin CropBox to mean anything");
});

test("§1394 — the wall EXTENDS OUT of the selection and the symbol does not", async () => {
  const sel = rect(SYMBOL.x - 6, SYMBOL.y - 6, SYMBOL.x + SYMBOL.width + 6, SYMBOL.y + SYMBOL.height + 6);
  const { canonical } = await extract(await fixture(null, 0), sel);
  const outside = subpathsOutside(canonical, sel);

  // The wall runs from x=90 to x=520, straight through the selection.
  const wall = outside.find((s) => s.maxX - s.minX > 300);
  assert.ok(wall, "the wall must be judged an intruder — it is what §1394 removes");
  assert.ok(wall.points && wall.points.length >= 2, "and it must carry vertices to erase by");

  // The symbol is wholly inside, so it is NOT in the outside set.
  const symbolOutside = outside.find(
    (s) => Math.abs(s.maxX - s.minX - SYMBOL.width) < 2 && Math.abs(s.maxY - s.minY - SYMBOL.height) < 2,
  );
  assert.equal(symbolOutside, undefined, "erasing the symbol you searched for is the failure");
});

test("⚠ vertices are kept for the RIGHT rectangle on a rotated, cropped page", async () => {
  // The case where a canonical selection passed straight into the user-space
  // extractor keeps vertices for a different part of the drawing entirely.
  // ⚠ pdf.js TRANSFERS the buffer it is handed, leaving the original detached —
  // a second getDocument on the same array dies with DataCloneError. Copy per use.
  const bytes = await fixture(CROP, 270);
  const forOracle = bytes.slice();
  const forExtract = bytes.slice();
  const doc = await pdfjs.getDocument({ data: forOracle }).promise;
  const page = await doc.getPage(1);
  const rotate = normalizeQuarter(page.rotate ?? 0);

  // Where the symbol actually is, in canonical space, via pdf.js.
  const vp = page.getViewport({ scale: 1, rotation: rotate });
  const [ax, ay] = vp.convertToViewportPoint(SYMBOL.x, SYMBOL.y);
  const [bx, by] = vp.convertToViewportPoint(SYMBOL.x + SYMBOL.width, SYMBOL.y + SYMBOL.height);
  const sel = rect(
    Math.min(ax, bx) - 6,
    Math.min(vp.height - ay, vp.height - by) - 6,
    Math.max(ax, bx) + 6,
    Math.max(vp.height - ay, vp.height - by) + 6,
  );

  const { canonical } = await extract(forExtract, sel);
  const withVerts = canonical.filter((s) => s.points && s.points.length);
  assert.ok(withVerts.length > 0, "something must meet the selection");

  // Every subpath carrying vertices must genuinely overlap the selection.
  for (const s of withVerts) {
    assert.ok(
      s.minX <= sel.maxX && s.maxX >= sel.minX && s.minY <= sel.maxY && s.maxY >= sel.minY,
      `kept vertices for a subpath that misses the selection: ${JSON.stringify(s.points?.length)} ` +
        `bounds ${JSON.stringify({ minX: s.minX, minY: s.minY, maxX: s.maxX, maxY: s.maxY })} ` +
        `vs selection ${JSON.stringify(sel)}`,
    );
  }
});
