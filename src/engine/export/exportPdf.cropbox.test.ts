import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, degrees } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { PdfBox, Quarter } from "./pageTransform.ts";
import { pointsFromOperatorList } from "../geometry/contentPoints.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * End-to-end regression for the `/CropBox` export bug: a markup must bake into
 * the file at the place the canvas draws it, on pages whose CropBox origin isn't
 * (0,0) and/or that carry an intrinsic `/Rotate`.
 *
 * The check reads the EXPORTED file back with pdf.js and replays its content
 * stream (`pointsFromOperatorList`, the same transform-stack replay snapping
 * uses) to recover the drawn geometry in user space. So it verifies the bytes we
 * actually wrote — the pre-fix code passed a self round-trip while writing the
 * wrong coordinates, because reopening re-applied the identical offset in
 * reverse.
 *
 * Every case pins the export to `content` mode: this suite is about
 * `drawPageMarkups` — where markups land when BURNED INTO the page — and the
 * default (`annotations`) draws nothing there, so it would read an appearance
 * stream's internal coordinates instead and prove nothing.
 *
 * Expectations come from **pdf.js's own `viewport.convertToPdfPoint`**, never
 * from `canonicalToUser`. That matters: an earlier draft of this file computed
 * both sides with the function under test, so stubbing that function out left
 * every case still passing. The oracle has to be independent of the code it
 * judges.
 */

const MEDIA: [number, number] = [612, 792];
const CROP: PdfBox = { x0: 72, y0: 100, x1: 540, y1: 700 };


/** The markup under test: an axis-aligned rectangle at a known canonical spot. */
const RECT = { x: 30, y: 40, width: 120, height: 80 };

function rectangleMarkup(): Markup {
  return {
    id: "test-rect",
    page: 0,
    layerId: null,
    type: "rectangle",
    ...RECT,
    strokeColor: "#ff0000",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: null,
    fillOpacity: 1,
    lineStyle: "solid",
    author: "test",
    createdAt: 0,
    subject: "Rectangle",
  } as Markup;
}

/** Export with markups burned into the page content — what this suite tests. */
const drawnOnly = (src: ArrayBuffer, markups: Markup[]) =>
  exportAnnotatedPdf(src, markups, { markupOutput: "content" });

async function sourcePdf(crop: PdfBox | null, rotate: Quarter): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage(MEDIA);
  if (crop) page.setCropBox(crop.x0, crop.y0, crop.x1 - crop.x0, crop.y1 - crop.y0);
  if (rotate) page.setRotation(degrees(rotate));
  const bytes = await doc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/**
 * Read an exported PDF back and report BOTH:
 *  - every vertex its content stream draws, in PDF user space, and
 *  - pdf.js's own canonical→user mapping for that page (the independent oracle).
 */
async function inspect(bytes: Uint8Array) {
  const doc = await pdfjs.getDocument({ data: bytes }).promise;
  const page = await doc.getPage(1);
  const opList = await page.getOperatorList();
  const drawn = pointsFromOperatorList(
    { fnArray: Array.from(opList.fnArray), argsArray: opList.argsArray as unknown[] },
    pdfjs.OPS as unknown as Record<string, number>,
  ).points;

  const vp = page.getViewport({ scale: 1, rotation: page.rotate ?? 0 });
  const height = vp.height;
  /** Where pdf.js says a canonical point sits in user space. */
  const expect = (cx: number, cy: number) => {
    const [x, y] = vp.convertToPdfPoint(cx, height - cy);
    return { x, y };
  };
  await doc.loadingTask.destroy();
  return { drawn, expect };
}

/** Is some drawn vertex within `tol` of the expected point? */
function hasPoint(points: { x: number; y: number }[], p: { x: number; y: number }, tol = 0.75): boolean {
  return points.some((q) => Math.abs(q.x - p.x) < tol && Math.abs(q.y - p.y) < tol);
}

for (const rotate of [0, 90, 180, 270] as Quarter[]) {
  for (const cropped of [false, true]) {
    const label = `${cropped ? "cropped" : "uncropped"} · rotate ${rotate}`;

    test(`export places a markup at its canonical position — ${label}`, async () => {
      const src = await sourcePdf(cropped ? CROP : null, rotate);
      const out = await drawnOnly(src, [rectangleMarkup()]);
      const { drawn, expect } = await inspect(out);
      assert.ok(drawn.length > 0, "the export drew something");

      // Where the rectangle's corners must land, per pdf.js.
      const corners = [
        expect(RECT.x, RECT.y),
        expect(RECT.x + RECT.width, RECT.y),
        expect(RECT.x + RECT.width, RECT.y + RECT.height),
        expect(RECT.x, RECT.y + RECT.height),
      ];
      for (const [i, c] of corners.entries()) {
        assert.ok(
          hasPoint(drawn, c),
          `${label}: corner ${i} expected near (${c.x.toFixed(1)}, ${c.y.toFixed(1)}); ` +
            `drawn points: ${drawn.slice(0, 8).map((p) => `(${p.x.toFixed(1)},${p.y.toFixed(1)})`).join(" ")}`,
        );
      }
    });
  }
}

/**
 * A page-model rotation is NOT part of canonical space: the viewport applies it
 * as a screen-space affine and hands markups back in the page's intrinsic frame,
 * and the baked `/Rotate` then turns markup and content together. So the export
 * must map through the page's INTRINSIC rotation only — folding the delta in
 * would turn the markups twice. (The first cut of this fix got that wrong; the
 * fixtures above all have no model rotation, so nothing caught it.)
 */
for (const [intrinsic, delta] of [
  [0, 90],
  [90, 90],
  [0, 180],
  [270, 90],
] as [Quarter, number][]) {
  test(`a page-model rotation does not double-rotate markups — intrinsic ${intrinsic} + delta ${delta}`, async () => {
    const src = await sourcePdf(CROP, intrinsic);

    // Ground truth: where the markup sits in user space, in the INTRINSIC frame,
    // read off the SOURCE page (the model rotation hasn't happened yet).
    const srcDoc = await pdfjs.getDocument({ data: new Uint8Array(src.slice(0)) }).promise;
    const srcPage = await srcDoc.getPage(1);
    const srcVp = srcPage.getViewport({ scale: 1, rotation: intrinsic });
    const expectUser = (cx: number, cy: number) => {
      const [x, y] = srcVp.convertToPdfPoint(cx, srcVp.height - cy);
      return { x, y };
    };
    const corners = [
      expectUser(RECT.x, RECT.y),
      expectUser(RECT.x + RECT.width, RECT.y + RECT.height),
    ];
    await srcDoc.loadingTask.destroy();

    // Export through the page-model path with a rotation delta on the page.
    const model = [{ id: "p0", source: "self", sourceIndex: 0, rotate: delta }];
    const out = await exportAnnotatedPdf(src, [rectangleMarkup()], { pageModel: model as never, markupOutput: "content" });
    const { drawn } = await inspect(out);
    for (const [i, c] of corners.entries()) {
      assert.ok(
        hasPoint(drawn, c),
        `intrinsic ${intrinsic} + delta ${delta}: corner ${i} expected near ` +
          `(${c.x.toFixed(1)}, ${c.y.toFixed(1)}); drawn: ` +
          drawn.slice(0, 8).map((p) => `(${p.x.toFixed(1)},${p.y.toFixed(1)})`).join(" "),
      );
    }
  });
}

test("an origin CropBox with no rotation is untouched (canonical == user space)", async () => {
  const src = await sourcePdf(null, 0);
  const out = await drawnOnly(src, [rectangleMarkup()]);
  const { drawn } = await inspect(out);
  // The point of the identity fast path: coordinates pass straight through, so
  // the files we were already producing bake exactly as they always did.
  assert.ok(hasPoint(drawn, { x: RECT.x, y: RECT.y }), "min corner is the raw canonical point");
  assert.ok(
    hasPoint(drawn, { x: RECT.x + RECT.width, y: RECT.y + RECT.height }),
    "max corner is the raw canonical point",
  );
});

// ── Crop Pages (§261) ────────────────────────────────────────────────────────

/**
 * A crop bakes as the page's `/CropBox`, and markups authored against the
 * CROPPED page must land correctly in the result.
 *
 * This is the half of Crop Pages that is easy to get subtly wrong: `/CropBox`
 * has to be set BEFORE markups draw, because `matrixForPage` derives the
 * canonical→user transform from it. Set it afterwards and every markup on the
 * sheet exports displaced by the crop offset — while still looking right on our
 * own canvas, and still round-tripping through our own reader.
 *
 * The oracle stays pdf.js's `convertToPdfPoint` on the EXPORTED page, which by
 * then is the cropped one — so the expectation is independent of the code under
 * test, exactly as above.
 */

const PAGE_CROP = { x0: 100, y0: 150, x1: 400, y1: 600 };

const modelWithCrop = (rotate: 0 | 90 | 180 | 270 = 0) => [
  { id: "p0", source: "self", sourceIndex: 0, rotate, crop: { ...PAGE_CROP } },
];

/** Export through the page-model (flatten) path, markups burned into content. */
const drawnCropped = (src: ArrayBuffer, markups: Markup[], rotate: 0 | 90 | 180 | 270 = 0) =>
  exportAnnotatedPdf(src, markups, { pageModel: modelWithCrop(rotate) as never, markupOutput: "content" });

test("a crop bakes as the page's /CropBox", async () => {
  const out = await drawnCropped(await sourcePdf(null, 0), []);
  const doc = await PDFDocument.load(out);
  const cb = doc.getPage(0).getCropBox();
  // Source CropBox is the MediaBox at the origin and unrotated, so the crop maps
  // straight through to user space.
  assert.ok(Math.abs(cb.x - PAGE_CROP.x0) < 0.01, `x ${cb.x}`);
  assert.ok(Math.abs(cb.y - PAGE_CROP.y0) < 0.01, `y ${cb.y}`);
  assert.ok(Math.abs(cb.width - (PAGE_CROP.x1 - PAGE_CROP.x0)) < 0.01, `w ${cb.width}`);
  assert.ok(Math.abs(cb.height - (PAGE_CROP.y1 - PAGE_CROP.y0)) < 0.01, `h ${cb.height}`);
});

test("a markup on a cropped page exports where pdf.js says it belongs", async () => {
  // RECT is authored in the CROPPED page's canonical space — that is what the
  // user drew on after cropping.
  const out = await drawnCropped(await sourcePdf(null, 0), [rectangleMarkup()]);
  const { drawn, expect } = await inspect(out);
  assert.ok(drawn.length > 0, "the export drew something");

  const corners = [
    expect(RECT.x, RECT.y),
    expect(RECT.x + RECT.width, RECT.y),
    expect(RECT.x + RECT.width, RECT.y + RECT.height),
    expect(RECT.x, RECT.y + RECT.height),
  ];
  for (const [i, c] of corners.entries()) {
    assert.ok(
      hasPoint(drawn, c),
      `corner ${i} expected near (${c.x.toFixed(1)}, ${c.y.toFixed(1)}) — ` +
        `if this is off by exactly the crop origin, /CropBox was set AFTER the markups drew`,
    );
  }
});

test("a markup on a cropped page is NOT at its uncropped position", async () => {
  // The negative control. Without the crop bake the rectangle would land at the
  // full page's canonical spot, and the test above could pass for the wrong
  // reason if the two happened to coincide. They must not.
  const out = await drawnCropped(await sourcePdf(null, 0), [rectangleMarkup()]);
  const { drawn } = await inspect(out);
  const uncropped = { x: RECT.x, y: RECT.y }; // identity mapping on the full page
  assert.ok(
    !hasPoint(drawn, uncropped),
    "the markup must move with the crop origin, not stay at the full page's coordinates",
  );
});
