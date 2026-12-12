import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, degrees } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  applyMatrix,
  canonicalToUser,
  canonicalSize,
  isIdentity,
  normalizeQuarter,
  type PdfBox,
  type Quarter,
} from "./pageTransform.ts";

/**
 * The transform is only worth anything if it agrees with pdf.js, since pdf.js is
 * what defines canonical space in the first place. So rather than assert my own
 * arithmetic back at me, each case SYNTHESIZES a PDF (nothing in `fixtures/`
 * reproduces a non-zero CropBox origin), asks pdf.js where a canonical point
 * really lands via `viewport.convertToPdfPoint`, and checks the closed form
 * against that.
 */

const MEDIA: [number, number] = [612, 792];
const CROP: PdfBox = { x0: 72, y0: 100, x1: 540, y1: 700 };

/** Build a one-page PDF with the given CropBox / rotation. */
async function fixture(crop: PdfBox | null, rotate: Quarter): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage(MEDIA);
  if (crop) page.setCropBox(crop.x0, crop.y0, crop.x1 - crop.x0, crop.y1 - crop.y0);
  if (rotate) page.setRotation(degrees(rotate));
  return await doc.save();
}

/** What pdf.js says a canonical point maps to in user space — the ground truth. */
async function pdfjsMapping(bytes: Uint8Array) {
  const doc = await pdfjs.getDocument({ data: bytes }).promise;
  const page = await doc.getPage(1);
  const rotate = normalizeQuarter(page.rotate ?? 0);
  const vp = page.getViewport({ scale: 1, rotation: rotate });
  const height = vp.height;
  const at = (cx: number, cy: number) => {
    // Canonical is Y-up from the displayed page's bottom-left; the viewport is
    // Y-down from its top-left.
    const [ux, uy] = vp.convertToPdfPoint(cx, height - cy);
    return { x: ux, y: uy };
  };
  const size = { width: vp.width, height: vp.height };
  await doc.loadingTask.destroy();
  return { rotate, at, size };
}

const near = (a: number, b: number, msg: string) =>
  assert.ok(Math.abs(a - b) < 1e-6, `${msg}: expected ${b}, got ${a}`);

/** Points chosen to catch a swapped axis, a dropped offset, or a flipped sign. */
const PROBES: [number, number][] = [
  [0, 0],
  [1, 0],
  [0, 1],
  [100, 100],
  [317, 42],
];

for (const rotate of [0, 90, 180, 270] as Quarter[]) {
  for (const cropped of [false, true]) {
    const label = `${cropped ? "cropped" : "uncropped"} · rotate ${rotate}`;

    test(`canonicalToUser matches pdf.js — ${label}`, async () => {
      const box = cropped ? CROP : { x0: 0, y0: 0, x1: MEDIA[0], y1: MEDIA[1] };
      const bytes = await fixture(cropped ? CROP : null, rotate);
      const truth = await pdfjsMapping(bytes);

      assert.equal(truth.rotate, rotate, "fixture carries the intended /Rotate");

      const m = canonicalToUser(box, rotate);
      for (const [cx, cy] of PROBES) {
        const mine = applyMatrix(m, cx, cy);
        const theirs = truth.at(cx, cy);
        near(mine.x, theirs.x, `${label} x at (${cx},${cy})`);
        near(mine.y, theirs.y, `${label} y at (${cx},${cy})`);
      }

      const size = canonicalSize(box, rotate);
      near(size.width, truth.size.width, `${label} canonical width`);
      near(size.height, truth.size.height, `${label} canonical height`);
    });
  }
}

test("identity only for an origin CropBox with no rotation", () => {
  const origin: PdfBox = { x0: 0, y0: 0, x1: 612, y1: 792 };
  assert.ok(isIdentity(canonicalToUser(origin, 0)), "origin + rotate 0 is identity");
  assert.ok(!isIdentity(canonicalToUser(CROP, 0)), "an offset CropBox is not identity");
  assert.ok(!isIdentity(canonicalToUser(origin, 90)), "a rotated page is not identity");
});

test("the transform is rigid — lengths survive it", () => {
  for (const rotate of [0, 90, 180, 270] as Quarter[]) {
    const m = canonicalToUser(CROP, rotate);
    const a = applyMatrix(m, 10, 20);
    const b = applyMatrix(m, 40, 60);
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    near(d, Math.hypot(30, 40), `rotate ${rotate} preserves distance`);
    near(Math.abs(m[0] * m[3] - m[1] * m[2]), 1, `rotate ${rotate} has |det| 1`);
  }
});

test("normalizeQuarter snaps and wraps", () => {
  assert.equal(normalizeQuarter(0), 0);
  assert.equal(normalizeQuarter(90), 90);
  assert.equal(normalizeQuarter(-90), 270);
  assert.equal(normalizeQuarter(450), 90);
  assert.equal(normalizeQuarter(89), 90);
});
