import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, degrees, rgb } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { pointsFromOperatorList } from "../geometry/contentPoints.ts";
import {
  applyMatrix,
  isIdentity,
  normalizeQuarter,
  userToCanonical,
  type PdfBox,
  type Quarter,
} from "../export/pageTransform.ts";

/**
 * Snap-to-content must offer vertices in CANONICAL space, because that is what
 * it gets compared against. `pointsFromOperatorList` replays a content stream
 * from the identity matrix, so its output is PDF USER space — the same mismatch
 * that displaced exported markups, in a second consumer.
 *
 * `PdfJsRenderer.getPageVectorPoints` is what applies the correction, but it
 * needs a browser-ish environment to construct; this exercises the same two
 * steps it performs (replay, then `userToCanonical`) against pdf.js's own
 * mapping as the oracle. As everywhere in this suite, the expected values do NOT
 * come from the function under test.
 */

const MEDIA: [number, number] = [612, 792];
const CROP: PdfBox = { x0: 72, y0: 100, x1: 540, y1: 700 };

/** A page drawing one rectangle at a known USER-space position. */
const DRAWN = { x: 160, y: 220, width: 90, height: 60 };

async function fixture(crop: PdfBox | null, rotate: Quarter): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage(MEDIA);
  page.drawRectangle({ ...DRAWN, borderColor: rgb(0, 0, 0), borderWidth: 1 });
  if (crop) page.setCropBox(crop.x0, crop.y0, crop.x1 - crop.x0, crop.y1 - crop.y0);
  if (rotate) page.setRotation(degrees(rotate));
  return await doc.save();
}

/** The corrected vertices, plus pdf.js's own user→canonical mapping. */
async function extract(bytes: Uint8Array) {
  const doc = await pdfjs.getDocument({ data: bytes }).promise;
  const page = await doc.getPage(1);
  const opList = await page.getOperatorList();
  const raw = pointsFromOperatorList(
    { fnArray: Array.from(opList.fnArray), argsArray: opList.argsArray as unknown[] },
    pdfjs.OPS as unknown as Record<string, number>,
  );

  const view = page.view as [number, number, number, number];
  const box: PdfBox = { x0: view[0], y0: view[1], x1: view[2], y1: view[3] };
  const rotate = normalizeQuarter(page.rotate ?? 0);
  const m = userToCanonical(box, rotate);
  const corrected = isIdentity(m) ? raw.points : raw.points.map((p) => applyMatrix(m, p.x, p.y));

  // Oracle: pdf.js maps user space → viewport, and canonical is that flipped Y-up.
  const vp = page.getViewport({ scale: 1, rotation: rotate });
  const canonicalOf = (ux: number, uy: number) => {
    const [vx, vy] = vp.convertToViewportPoint(ux, uy);
    return { x: vx, y: vp.height - vy };
  };
  await doc.loadingTask.destroy();
  return { raw: raw.points, corrected, canonicalOf };
}

const hasPoint = (pts: { x: number; y: number }[], p: { x: number; y: number }, tol = 0.01) =>
  pts.some((q) => Math.abs(q.x - p.x) < tol && Math.abs(q.y - p.y) < tol);

for (const rotate of [0, 90, 180, 270] as Quarter[]) {
  for (const cropped of [false, true]) {
    const label = `${cropped ? "cropped" : "uncropped"} · rotate ${rotate}`;

    test(`snap points come back in canonical space — ${label}`, async () => {
      const { corrected, canonicalOf } = await extract(await fixture(cropped ? CROP : null, rotate));
      const corners = [
        canonicalOf(DRAWN.x, DRAWN.y),
        canonicalOf(DRAWN.x + DRAWN.width, DRAWN.y),
        canonicalOf(DRAWN.x + DRAWN.width, DRAWN.y + DRAWN.height),
        canonicalOf(DRAWN.x, DRAWN.y + DRAWN.height),
      ];
      for (const [i, c] of corners.entries()) {
        assert.ok(
          hasPoint(corrected, c),
          `${label}: corner ${i} expected near (${c.x.toFixed(2)}, ${c.y.toFixed(2)}); got ` +
            corrected.slice(0, 6).map((p) => `(${p.x.toFixed(1)},${p.y.toFixed(1)})`).join(" "),
        );
      }
    });
  }
}

test("the raw replay really is off — the correction is not a no-op", async () => {
  // Guards against the correction silently becoming an identity: on this page a
  // vertex drawn at user (160,220) sits at canonical (88,120), and the raw replay
  // reports the user-space value.
  const { raw, corrected } = await extract(await fixture(CROP, 0));
  assert.ok(hasPoint(raw, { x: DRAWN.x, y: DRAWN.y }), "raw replay is in user space");
  assert.ok(
    hasPoint(corrected, { x: DRAWN.x - CROP.x0, y: DRAWN.y - CROP.y0 }),
    "corrected is shifted by the CropBox origin",
  );
  assert.ok(!hasPoint(corrected, { x: DRAWN.x, y: DRAWN.y }), "corrected is NOT the raw value");
});

test("an origin CropBox with no rotation needs no correction", async () => {
  const { raw, corrected } = await extract(await fixture(null, 0));
  assert.deepEqual(corrected, raw, "identity case passes the replay straight through");
});
