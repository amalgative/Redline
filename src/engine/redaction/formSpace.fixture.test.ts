import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFNumber } from "pdf-lib";
import { createCanvas } from "@napi-rs/canvas";
// ⚠⚠ pdf.js 6 rasterises through Path2D, which Node does not have — without
// this the failure is a bare ReferenceError from inside page.render().
import { pdfCanvasGlobalsInstalled } from "../testing/pdfCanvasGlobals.ts";
void pdfCanvasGlobalsInstalled;
import * as pdfjsLib from "pdfjs-dist";
import { workerSrcForTest } from "../render/workerSrcForTest.ts";
import { appearanceToPage, markInFormSpace, transformedBounds } from "./formSpace.ts";
import type { Matrix } from "./textWalker.ts";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrcForTest();

/**
 * §179's appearance fitting, **cross-checked against pdf.js's own
 * implementation of PDF 32000-1 §12.5.5**.
 *
 * ## ⚠⚠⚠ WHY THIS FILE EXISTS IN THIS FORM
 *
 * `formSpace.ts` has **no real fixture behind it**: measured across all 392
 * appearance streams in this repo, there are **0 scales and 0 skews** — every
 * `/Matrix` is the identity and every fitted scale is 1.0. On every document
 * available here, a completely wrong fitting is indistinguishable from a correct
 * one. And this codebase has already been bitten by exactly that: a `cm`-order
 * bug survived fifteen unit tests *and* a pdf.js cross-check because the fixture
 * had the identity CTM at all 33 of its text runs.
 *
 * ⚠⚠ So a unit test of my own arithmetic would be **two instruments pointed the
 * same way**. Instead each case below is DRAWN by pdf.js — a different
 * implementation of the same specification — and the ink is measured off the
 * raster. Where they agree, two independent readings agree.
 *
 * ⛔ **This is a cross-check, NOT interop.** pdf.js and this code could both be
 * wrong in the same way, and no file produced by Acrobat or Revu has ever
 * exercised any of it. `docs/REDACTION_FIXTURES_WANTED.md` item 4 is still owed.
 */

interface Case {
  name: string;
  rect: [number, number, number, number];
  bbox: [number, number, number, number];
  matrix: Matrix;
  /** `x y w h` for a `re` — the ink, in FORM space. */
  box: [number, number, number, number];
}

const PAGE = 300;

async function render(c: Case): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([PAGE, PAGE]);
  const ctx = doc.context;
  const stream = ctx.stream(`0 0 1 rg ${c.box.join(" ")} re f\n`, {
    Type: PDFName.of("XObject"),
    Subtype: PDFName.of("Form"),
    BBox: ctx.obj([...c.bbox]),
    Matrix: ctx.obj([...c.matrix]),
    Resources: ctx.obj({}),
  });
  const annot = ctx.obj({
    Type: PDFName.of("Annot"),
    Subtype: PDFName.of("Square"),
    Rect: ctx.obj([...c.rect]),
    F: PDFNumber.of(4),
    AP: ctx.obj({ N: ctx.register(stream) }),
  });
  page.node.set(PDFName.of("Annots"), ctx.obj([ctx.register(annot)]));
  return doc.save();
}

/** The ink's bounding box in DEVICE pixels, as pdf.js draws it. */
async function inkBox(bytes: Uint8Array) {
  const doc = await pdfjsLib.getDocument({ data: bytes }).promise;
  const page = await doc.getPage(1);
  const vp = page.getViewport({ scale: 1 });
  const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
  const c2 = canvas.getContext("2d");
  c2.fillStyle = "#fff";
  c2.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas: c2.canvas as never, canvasContext: c2 as never, viewport: vp, intent: "display" }).promise;
  const d = c2.getImageData(0, 0, canvas.width, canvas.height).data;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0;
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const i = (y * canvas.width + x) * 4;
      /* blue ink on white: red and green drop, blue does not. */
      if (d[i] < 200 && d[i + 1] < 200) {
        n++;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  await doc.loadingTask.destroy();
  return n ? { x0, y0, x1, y1, n } : null;
}

/** Where OUR fitting says the ink lands, in the same device pixels. */
function predict(c: Case) {
  const m = appearanceToPage({ x0: c.rect[0], y0: c.rect[1], x1: c.rect[2], y1: c.rect[3] },
                             { x0: c.bbox[0], y0: c.bbox[1], x1: c.bbox[2], y1: c.bbox[3] }, c.matrix);
  assert.ok(m, "the fitting refused a case that pdf.js drew");
  const [x, y, w, h] = c.box;
  const onPage = transformedBounds({ x0: x, y0: y, x1: x + w, y1: y + h }, m);
  /* device y is page height minus page y — the flip pdf.js's viewport applies. */
  return { x0: onPage.x0, x1: onPage.x1, y0: PAGE - onPage.y1, y1: PAGE - onPage.y0 };
}

/**
 * ⚠⚠ Each case is chosen so that a PLAUSIBLE WRONG implementation lands
 * somewhere else — an identity `/Matrix` with a square BBox, which is all this
 * repo's fixtures contain, cannot separate any of them.
 */
const CASES: Case[] = [
  { name: "identity — the only shape any real fixture here has",
    rect: [50, 50, 150, 150], bbox: [0, 0, 100, 100], matrix: [1, 0, 0, 1, 0, 0], box: [10, 10, 30, 30] },
  { name: "⚠ a uniform /Matrix scale, which the FIT must cancel",
    rect: [50, 50, 150, 150], bbox: [0, 0, 100, 100], matrix: [2, 0, 0, 2, 0, 0], box: [10, 10, 30, 30] },
  { name: "⚠⚠ ANISOTROPIC fit — /Rect is twice as wide as it is tall",
    rect: [40, 60, 240, 160], bbox: [0, 0, 100, 100], matrix: [1, 0, 0, 1, 0, 0], box: [10, 10, 30, 30] },
  { name: "⚠⚠ a NON-ORIGIN BBox — the translation term",
    rect: [50, 50, 150, 150], bbox: [20, 30, 120, 130], matrix: [1, 0, 0, 1, 0, 0], box: [30, 40, 30, 30] },
  { name: "⚠⚠⚠ a SKEWED /Matrix — bounds-of-transformed, not transformed-corners",
    rect: [50, 50, 250, 250], bbox: [0, 0, 100, 100], matrix: [1, 0, 0.5, 1, 0, 0], box: [10, 10, 40, 40] },
  { name: "⚠⚠⚠ a ROTATED /Matrix — and the MULTIPLY ORDER",
    rect: [40, 40, 240, 240], bbox: [0, 0, 100, 100],
    matrix: [Math.cos(0.4), Math.sin(0.4), -Math.sin(0.4), Math.cos(0.4), 0, 0], box: [20, 20, 40, 40] },
  { name: "⚠⚠⚠ OBLIQUE 30deg ROTATION + ANISOTROPIC SCALE — non-origin BBox & 2:1 /Rect",
    rect: [30, 50, 230, 150], bbox: [10, 20, 110, 120],
    matrix: [
      1.5 * Math.cos(Math.PI / 6), 1.5 * Math.sin(Math.PI / 6),
      -0.8 * Math.sin(Math.PI / 6), 0.8 * Math.cos(Math.PI / 6),
      5, -10,
    ],
    box: [35, 45, 30, 25] },
];

for (const c of CASES) {
  test(`⚠⚠ pdf.js draws it where the fitting says — ${c.name}`, async () => {
    const ink = await inkBox(await render(c));
    assert.ok(ink, "pdf.js drew nothing — the case proves nothing about the fitting");
    const p = predict(c);
    /* ⚠ Two pixels: the raster is inclusive pixel indices and the prediction is
       a continuous box, so an exact match is not the right claim. */
    const near = (a: number, b: number, what: string) =>
      assert.ok(Math.abs(a - b) <= 2, `${what}: pdf.js ${a}, the fitting ${b.toFixed(2)}`);
    near(ink.x0, p.x0, "left");
    near(ink.y0, p.y0, "top");
    near(ink.x1 + 1, p.x1, "right");
    near(ink.y1 + 1, p.y1, "bottom");
  });
}

/**
 * ⚠⚠ THE ANTI-VACUITY CONTROL. Every case above agrees to within two pixels, and
 * a predictor that simply returned the annotation's `/Rect` would ALSO agree on
 * a case whose ink happens to fill it. This proves the cases discriminate: the
 * ink is a small box inside a much larger `/Rect`, so `/Rect` is not the answer.
 */
test("⚠⚠ the cases DISCRIMINATE — the ink is not merely the annotation's /Rect", async () => {
  const c = CASES[2];
  const ink = await inkBox(await render(c));
  assert.ok(ink);
  const rectW = c.rect[2] - c.rect[0];
  assert.ok(
    ink.x1 - ink.x0 < rectW * 0.6,
    `the ink fills ${ink.x1 - ink.x0} of a ${rectW}-wide /Rect — a predictor returning /Rect would pass too`,
  );
});

test("⚠ markInFormSpace round-trips a mark through a skewed fitting", () => {
  const m = appearanceToPage({ x0: 50, y0: 50, x1: 250, y1: 250 }, { x0: 0, y0: 0, x1: 100, y1: 100 },
                             [1, 0, 0.5, 1, 0, 0]);
  assert.ok(m);
  const back = markInFormSpace({ x0: 100, y0: 100, x1: 140, y1: 140 }, m);
  assert.ok(back, "a non-degenerate fitting must invert");
  /* ⚠ CONSERVATIVE: the box in form space must CONTAIN the mark's preimage, so a
     skew can only ever cover MORE than was marked, never less. */
  const there = transformedBounds(back, m);
  assert.ok(there.x0 <= 100 + 1e-6 && there.x1 >= 140 - 1e-6, "the form-space box does not cover the mark");
});

test("⚠ a degenerate BBox is refused rather than fitted to Infinity", () => {
  assert.equal(appearanceToPage({ x0: 0, y0: 0, x1: 10, y1: 10 }, { x0: 5, y0: 5, x1: 5, y1: 40 }, [1, 0, 0, 1, 0, 0]), null);
});

test("⚠⚠ 5-mutation discriminator control on oblique + anisotropic appearance transform", async () => {
  const c = CASES[6]!;
  const truth = predict(c);
  const boxRect = { x0: c.box[0], y0: c.box[1], x1: c.box[0] + c.box[2], y1: c.box[1] + c.box[3] };
  const targetRect = { x0: c.rect[0], y0: c.rect[1], x1: c.rect[2], y1: c.rect[3] };
  const bbox = { x0: c.bbox[0], y0: c.bbox[1], x1: c.bbox[2], y1: c.bbox[3] };

  const shiftOf = (pred: { x0: number; y0: number; x1: number; y1: number }) =>
    Math.max(
      Math.abs(pred.x0 - truth.x0),
      Math.abs(pred.y0 - truth.y0),
      Math.abs(pred.x1 - truth.x1),
      Math.abs(pred.y1 - truth.y1),
    );

  /* Mutation 1: ignore /Matrix (treat as identity) */
  const mNoMat = appearanceToPage(targetRect, bbox, [1, 0, 0, 1, 0, 0])!;
  const p1 = transformedBounds(boxRect, mNoMat);
  assert.ok(shiftOf({ x0: p1.x0, x1: p1.x1, y0: PAGE - p1.y1, y1: PAGE - p1.y0 }) > 5, "mutation 1 must diverge");

  /* Mutation 2: ignore non-origin BBox offset */
  const mZeroBBox = appearanceToPage(targetRect, { x0: 0, y0: 0, x1: 100, y1: 100 }, c.matrix)!;
  const p2 = transformedBounds(boxRect, mZeroBBox);
  assert.ok(shiftOf({ x0: p2.x0, x1: p2.x1, y0: PAGE - p2.y1, y1: PAGE - p2.y0 }) > 5, "mutation 2 must diverge");

  /* Mutation 3: force isotropic scaling (lose 2:1 /Rect aspect ratio) */
  const mIso = appearanceToPage({ x0: 30, y0: 50, x1: 130, y1: 150 }, bbox, c.matrix)!;
  const p3 = transformedBounds(boxRect, mIso);
  assert.ok(shiftOf({ x0: p3.x0, x1: p3.x1, y0: PAGE - p3.y1, y1: PAGE - p3.y0 }) > 5, "mutation 3 must diverge");

  /* Mutation 4: negate rotation angle (-30deg vs +30deg) */
  const mNegRot = appearanceToPage(targetRect, bbox, [
    1.5 * Math.cos(-Math.PI / 6), 1.5 * Math.sin(-Math.PI / 6),
    -0.8 * Math.sin(-Math.PI / 6), 0.8 * Math.cos(-Math.PI / 6),
    5, -10,
  ])!;
  const p4 = transformedBounds(boxRect, mNegRot);
  assert.ok(shiftOf({ x0: p4.x0, x1: p4.x1, y0: PAGE - p4.y1, y1: PAGE - p4.y0 }) > 5, "mutation 4 must diverge");

  /* Mutation 5: use only two opposite corners instead of all four corners under rotation */
  const mReal = appearanceToPage(targetRect, bbox, c.matrix)!;
  const pt = (x: number, y: number): [number, number] => [mReal[0] * x + mReal[2] * y + mReal[4], mReal[1] * x + mReal[3] * y + mReal[5]];
  const c0 = pt(boxRect.x0, boxRect.y0);
  const c1 = pt(boxRect.x1, boxRect.y1);
  const twoCorner = { x0: Math.min(c0[0], c1[0]), x1: Math.max(c0[0], c1[0]), y0: PAGE - Math.max(c0[1], c1[1]), y1: PAGE - Math.min(c0[1], c1[1]) };
  assert.ok(shiftOf(twoCorner) > 5, "mutation 5 (two-corner approximation under 30deg rotation) must diverge");
});
