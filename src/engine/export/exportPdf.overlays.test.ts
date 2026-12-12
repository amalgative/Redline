import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, StandardFonts, degrees } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { PdfBox, Quarter } from "./pageTransform.ts";
import { pointsFromOperatorList } from "../geometry/contentPoints.ts";
import { DEFAULT_HEADER_FOOTER, slotPosition, type HeaderCtx } from "../headers/headers.ts";
import { DEFAULT_LEGEND_CONFIG, layoutLegend } from "../measure/legendPlace.ts";
import { buildLegend } from "../measure/legend.ts";
import { runBatch } from "../batch/batch.ts";
import type { Markup } from "../scene/markup.ts";
import type { Units } from "../settings/schema.ts";
import { fixtureAbsent, CHARLES } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_CHARLES = fixtureAbsent(CHARLES);

/**
 * The EXPORT-TIME OVERLAYS — headers, footers and the Dynamic Legend — under a
 * rotated or cropped page.
 *
 * `exportPdf.cropbox.test.ts` is the same regression for MARKUPS, and it is the
 * reason this file exists: markups were fixed and every feature added afterwards
 * that draws at export reintroduced the bug independently, because each one
 * reached for `page.getCropBox()` and positioned against it directly. That is
 * right only at `/Rotate 0`. A quarter turn swaps the axes, so the CropBox's
 * width IS the sheet's height, and a footer asked for "bottom left" landed on a
 * side edge with its glyphs lying sideways.
 *
 * ⚠⚠ **This is not a corner case.** `2016.01.14 charles drive architectural
 * set.pdf` is `/Rotate 270` on all 21 sheets and `FHES_Bid_Set_Drawings.pdf` on
 * 19 of its 86 — so headers and footers were wrong on an entire real set and
 * right on every synthetic page anyone would think to write a test with. The
 * last test in this file pins that fact about the fixtures, so a future reader
 * cannot conclude rotation is hypothetical.
 *
 * ⚠ **The oracle is pdf.js, never `canonicalToUser`.** Canonical size comes from
 * `viewport.width/height` and canonical→user from `viewport.convertToPdfPoint`,
 * both of which are what DEFINE canonical space. Computing the expectation with
 * the transform under test is how a suite passes while the bytes are wrong —
 * `exportPdf.cropbox.test.ts` records an earlier draft that did exactly that.
 */

const MEDIA: [number, number] = [1728, 2592]; // the charles drive sheet size
const CROP: PdfBox = { x0: 72, y0: 100, x1: 1600, y1: 2400 };

async function sourcePdf(crop: PdfBox | null, rotate: Quarter): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage(MEDIA);
  if (crop) page.setCropBox(crop.x0, crop.y0, crop.x1 - crop.x0, crop.y1 - crop.y0);
  if (rotate) page.setRotation(degrees(rotate));
  const bytes = await doc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

const ctx = (over: Partial<HeaderCtx> = {}): HeaderCtx => ({
  page: 0, pageCount: 1, sheet: "A-101", file: "set.pdf",
  date: "2026-07-29", time: "10:00", user: "Lee Ross", title: "Architect",
  ...over,
});

/**
 * Read an exported page back and expose pdf.js's own view of it:
 *  - the canonical page size the READER sees (rotation applied),
 *  - canonical → user for any point,
 *  - user → canonical, for ink whose intended position isn't known up front,
 *  - every drawn vertex, and every text run's user-space origin and matrix.
 */
async function inspect(bytes: Uint8Array, pageIndex = 1) {
  const doc = await pdfjs.getDocument({ data: bytes }).promise;
  const page = await doc.getPage(pageIndex);
  const vp = page.getViewport({ scale: 1 });
  const size = { width: vp.width, height: vp.height };

  const toUser = (cx: number, cy: number) => {
    const [x, y] = vp.convertToPdfPoint(cx, size.height - cy);
    return { x, y };
  };
  const toCanonical = (ux: number, uy: number) => {
    const [vx, vy] = vp.convertToViewportPoint(ux, uy);
    return { x: vx, y: size.height - vy };
  };

  const opList = await page.getOperatorList();
  const drawn = pointsFromOperatorList(
    { fnArray: Array.from(opList.fnArray), argsArray: opList.argsArray as unknown[] },
    pdfjs.OPS as unknown as Record<string, number>,
  ).points;

  const tc = await page.getTextContent();
  const runs = (tc.items as unknown as { str?: string; transform?: number[] }[])
    .filter((i) => typeof i.str === "string" && Array.isArray(i.transform))
    .map((i) => ({ str: i.str as string, transform: i.transform as number[] }));

  /** Does this run read the right way up once the page's rotation is applied? */
  const upright = (transform: number[]) => {
    const [a, b, c, d] = transform;
    const [A, B, C, D] = vp.transform;
    // Device space is Y-DOWN, so an upright run has a positive x scale and a
    // NEGATIVE y scale. (Testing for d > 0 reports every rotation as wrong,
    // including the correct ones — the first draft of this helper did.)
    const m = [a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D];
    return Math.abs(m[1]) < 1e-6 && Math.abs(m[2]) < 1e-6 && m[0] > 0 && m[3] < 0;
  };

  await doc.loadingTask.destroy();
  return { size, toUser, toCanonical, drawn, runs, upright };
}

/**
 * The font the exporter draws with.
 *
 * ⚠ Estimating the text width instead is not a smaller shortcut on a rotated
 * page — it is a different bug. Canonical x maps to user Y at 90°/270°, so a
 * sloppy width moves the expectation along whichever user axis the rotation
 * happens to send it down, and the tolerance that absorbed it at 0° does not.
 */
const helvetica = await (async () => {
  const d = await PDFDocument.create();
  return await d.embedFont(StandardFonts.Helvetica);
})();

const near = (a: number, b: number, tol: number, msg: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${msg}: expected ≈${b.toFixed(1)}, got ${a.toFixed(1)}`);

/* ── headers & footers ───────────────────────────────────────────────────── */

const HF = {
  ...DEFAULT_HEADER_FOOTER,
  fontSize: 24,
  margin: 30,
  header: { left: "", center: "", right: "HEADERRIGHT" },
  footer: { left: "FOOTERLEFT", center: "", right: "" },
};

for (const rotate of [0, 90, 180, 270] as Quarter[]) {
  for (const cropped of [false, true]) {
    const label = `${cropped ? "cropped" : "uncropped"} · rotate ${rotate}`;

    test(`a header and footer land at their canonical slots — ${label}`, async () => {
      const src = await sourcePdf(cropped ? CROP : null, rotate);
      const out = await exportAnnotatedPdf(src, [], { markupOutput: "annotations", headerFooter: HF, headerCtx: (p) => ctx({ page: p }) });
      const got = await inspect(out);

      for (const [text, band, slot] of [
        ["FOOTERLEFT", "footer", "left"],
        ["HEADERRIGHT", "header", "right"],
      ] as const) {
        const run = got.runs.find((r) => r.str.includes(text));
        assert.ok(run, `${label}: ${text} was drawn`);

        // Where it belongs, in the frame the reader sees. The alignment maths is
        // `slotPosition`'s (pinned in headers.test.ts); what is under test here
        // is which page size and which transform it is used with — so the SIZE
        // comes from pdf.js and so does the mapping into user space.
        const width = helvetica.widthOfTextAtSize(text, HF.fontSize);
        const at = slotPosition(HF, { band, slot }, { x: 0, y: 0, ...got.size }, width);
        const want = got.toUser(at.x, at.y);

        near(run.transform[4], want.x, 1, `${label}: ${text} x`);
        near(run.transform[5], want.y, 1, `${label}: ${text} y`);
        assert.ok(
          got.upright(run.transform),
          `${label}: ${text} reads the right way up (matrix ${run.transform.slice(0, 4).join(",")})`,
        );
      }
    });
  }
}

test("⚠ a footer stays inside the sheet the reader sees, on every rotation", async () => {
  // The blunt version of the check above, and the one that would have caught the
  // original bug on its own: a footer that lands off the visible page.
  for (const rotate of [0, 90, 180, 270] as Quarter[]) {
    const src = await sourcePdf(null, rotate);
    const out = await exportAnnotatedPdf(src, [], { markupOutput: "annotations", headerFooter: HF, headerCtx: (p) => ctx({ page: p }) });
    const got = await inspect(out);
    for (const run of got.runs) {
      const c = got.toCanonical(run.transform[4], run.transform[5]);
      assert.ok(
        c.x >= -1 && c.y >= -1 && c.x <= got.size.width + 1 && c.y <= got.size.height + 1,
        `rotate ${rotate}: "${run.str}" at canonical (${c.x.toFixed(0)},${c.y.toFixed(0)}) ` +
          `is outside the ${got.size.width}×${got.size.height} sheet`,
      );
    }
  }
});

/* ── the Dynamic Legend ──────────────────────────────────────────────────── */

function measuredRect(id: string, subject: string): Markup {
  return {
    id, page: 0, layerId: null, type: "rectangle",
    x: 100, y: 100, width: 200, height: 150,
    strokeColor: "#ff0000", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 1, lineStyle: "solid",
    author: "test", createdAt: 0, subject,
  } as Markup;
}

for (const rotate of [0, 90, 270] as Quarter[]) {
  test(`the Dynamic Legend anchors to the canonical sheet — rotate ${rotate}`, async () => {
    const markups = [measuredRect("a", "Wall"), measuredRect("b", "Door")];
    const legend = { ...DEFAULT_LEGEND_CONFIG, enabled: true, anchor: "topRight" as const };
    const legendCtx = { units: { system: "imperial" } as unknown as Units };

    const src = await sourcePdf(null, rotate);
    const out = await exportAnnotatedPdf(src, markups, { markupOutput: "annotations", legend: legend, legendCtx: legendCtx });
    const got = await inspect(out);

    // The box's canonical rect, laid out against the size pdf.js reports.
    const built = buildLegend(markups, undefined, legendCtx.units, {
      measurementsOnly: legend.measurementsOnly, maxRows: legend.maxRows,
    });
    const box = layoutLegend(built, legend, got.size, (t, s) => helvetica.widthOfTextAtSize(t, s));
    assert.ok(box, "the legend laid out");

    // Its four corners, mapped into user space by pdf.js, must be among the ink
    // the export drew. The box is a filled+stroked rectangle, so its vertices
    // are in the content stream verbatim.
    for (const [cx, cy] of [
      [box.x, box.y],
      [box.x + box.width, box.y],
      [box.x + box.width, box.y + box.height],
      [box.x, box.y + box.height],
    ]) {
      const want = got.toUser(cx, cy);
      assert.ok(
        got.drawn.some((p) => Math.abs(p.x - want.x) < 0.75 && Math.abs(p.y - want.y) < 0.75),
        `rotate ${rotate}: legend corner (${cx.toFixed(0)},${cy.toFixed(0)}) → user ` +
          `(${want.x.toFixed(1)},${want.y.toFixed(1)}) was not drawn`,
      );
    }

    // …and it must be a top-RIGHT anchor in the reader's frame, not merely
    // somewhere reproducible: a legend pinned to the wrong corner still passes a
    // corner check that uses the same wrong size on both sides.
    assert.ok(box.x + box.width <= got.size.width, "inside the right edge");
    assert.ok(box.y + box.height <= got.size.height, "inside the top edge");
    assert.ok(box.x > got.size.width / 2, "anchored to the right half");
    assert.ok(box.y > got.size.height / 2, "anchored to the top half");
  });
}

/* ── Batch Apply Stamp ───────────────────────────────────────────────────── */

for (const rotate of [0, 90, 270] as Quarter[]) {
  test(`⚠ a batch stamp lands ON the sheet — rotate ${rotate}`, async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage(MEDIA);
    if (rotate) page.setRotation(degrees(rotate));
    const bytes = await doc.save();

    const MARGIN = 36, WIDTH = 200;
    const res = await runBatch([{ name: "in.pdf", bytes }], {
      // ⚠ No `pages`: blank is every page. This read `pages: "all"` until the
      // field became a range, at which point "all" named NO page — the batch
      // ran, wrote the file and reported success having drawn nothing. This
      // assertion is on INK, which is why it noticed.
      kind: "stamp", symbolId: "north-arrow", anchor: "topRight",
      margin: MARGIN, width: WIDTH,
    });
    assert.deepEqual(res.results[0].error, undefined, "the stamp ran");
    const out = res.files[0]?.bytes;
    assert.ok(out, "a stamped file came back");

    const got = await inspect(out);
    assert.ok(got.drawn.length > 0, "the stamp drew ink");
    const canon = got.drawn.map((p) => got.toCanonical(p.x, p.y));
    const bb = canon.reduce(
      (a, p) => ({
        minX: Math.min(a.minX, p.x), minY: Math.min(a.minY, p.y),
        maxX: Math.max(a.maxX, p.x), maxY: Math.max(a.maxY, p.y),
      }),
      { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
    );
    const inside =
      bb.minX >= -1 && bb.minY >= -1 &&
      bb.maxX <= got.size.width + 1 && bb.maxY <= got.size.height + 1;
    assert.ok(
      inside,
      `rotate ${rotate}: stamp bbox x[${bb.minX.toFixed(0)},${bb.maxX.toFixed(0)}] ` +
        `y[${bb.minY.toFixed(0)},${bb.maxY.toFixed(0)}] escapes the ` +
        `${got.size.width}×${got.size.height} sheet`,
    );
    // topRight, in the reader's frame — inside the margin band on both edges.
    assert.ok(bb.maxX >= got.size.width - MARGIN - WIDTH, "reaches the right margin band");
    assert.ok(bb.maxY >= got.size.height - MARGIN - WIDTH, "reaches the top margin band");
  });
}

/* ── Batch ▸ Headers & Footers ───────────────────────────────────────────── */

/**
 * ⚠⚠ **A SECOND COPY OF THE HEADER DRAW LIVES IN `batch.ts`**, and it had the
 * same bug independently. It is not reachable through `exportAnnotatedPdf` — the
 * batch loads each file itself and writes the text with its own pdf-lib page —
 * so every test above passed with it still broken. It survived the mutation pass
 * that killed the other three, which is the only reason this test exists.
 *
 * A batch is also where the bug costs most: it runs over a whole set that nobody
 * opens afterwards to look at.
 */
for (const rotate of [0, 90, 270] as Quarter[]) {
  test(`⚠ Batch ▸ Headers puts a footer bottom-left too — rotate ${rotate}`, async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage(MEDIA);
    if (rotate) page.setRotation(degrees(rotate));
    const bytes = await doc.save();

    const res = await runBatch([{ name: "in.pdf", bytes }], { kind: "headers", config: HF });
    assert.equal(res.results[0].error, undefined, "the batch ran");
    const out = res.files[0]?.bytes;
    assert.ok(out, "a file came back");

    const got = await inspect(out);
    const footer = got.runs.find((r) => r.str.includes("FOOTERLEFT"));
    assert.ok(footer, "the footer was drawn");
    const c = got.toCanonical(footer.transform[4], footer.transform[5]);
    near(c.x, HF.margin, 1, `rotate ${rotate}: footer canonical x`);
    near(c.y, HF.margin, 1, `rotate ${rotate}: footer canonical y`);
    assert.ok(got.upright(footer.transform), `rotate ${rotate}: footer reads the right way up`);
  });
}

/* ── Batch ▸ Crop ────────────────────────────────────────────────────────── */

/**
 * ⚠ The fourth member of the family, and the one that does not draw anything.
 * `cropPagesInPlace` takes an INSET whose four boxes the dialog labels
 * Left / Top / Right / Bottom — i.e. the sheet as the reader sees it — and
 * applied it to the raw CropBox. "Trim 300 off the top" took 300 off a SIDE at
 * 90°/270° and off the reader's BOTTOM at 180°.
 *
 * The check is which end of which axis lost the points: canonical (0,0) is the
 * reader's bottom-left, so trimming the TOP is exactly "the sheet got shorter
 * and that corner did not move". Dimensions alone cannot tell 180° apart from
 * correct — the first version of this test could not.
 */
for (const rotate of [0, 90, 180, 270] as Quarter[]) {
  test(`⚠ Batch ▸ Crop trims the reader's top edge — rotate ${rotate}`, async () => {
    const TRIM = 300;
    const doc = await PDFDocument.create();
    const page = doc.addPage(MEDIA);
    if (rotate) page.setRotation(degrees(rotate));
    const bytes = await doc.save();

    const res = await runBatch([{ name: "in.pdf", bytes }], {
      kind: "crop", inset: { left: 0, top: TRIM, right: 0, bottom: 0 },
    });
    assert.equal(res.results[0].error, undefined, "the crop ran");
    const out = res.files[0]?.bytes;
    assert.ok(out, "a cropped file came back");

    const was = await inspect(bytes);
    const now = await inspect(out);

    assert.equal(now.size.width, was.size.width, `rotate ${rotate}: the width is untouched`);
    assert.equal(now.size.height, was.size.height - TRIM, `rotate ${rotate}: ${TRIM}pt off the height`);

    // …and off the TOP: the reader's bottom-left corner stays where it was.
    const before = was.toUser(0, 0);
    const after = now.toUser(0, 0);
    near(after.x, before.x, 0.01, `rotate ${rotate}: canonical origin x`);
    near(after.y, before.y, 0.01, `rotate ${rotate}: canonical origin y`);
  });
}

/* ── the fixtures this is all about ──────────────────────────────────────── */

test("⚠⚠ real drawing sets ARE quarter-turned — the fixtures, not a hypothetical", { skip: NO_CHARLES }, async () => {
  const bytes = new Uint8Array(readFileSync(CHARLES));
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const rotations = doc.getPages().map((p) => p.getRotation().angle);
  assert.equal(rotations.length, 21, "21 sheets");
  assert.ok(
    rotations.every((r) => r === 270),
    `every sheet is /Rotate 270; got ${JSON.stringify([...new Set(rotations)])}`,
  );
});

test("a header goes on the real rotated set the right way up", { skip: NO_CHARLES }, async () => {
  const buf = readFileSync(CHARLES);
  const src = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  const out = await exportAnnotatedPdf(
    src,
    [],
    {
      markupOutput: "annotations",
      headerFooter: { ...HF, fontSize: 36, pages: [0] },
      headerCtx: (p) => ctx({ page: p, pageCount: 21 }),
    },
  );
  const got = await inspect(out);
  assert.equal(got.size.width, 2592, "the reader sees a landscape sheet");
  assert.equal(got.size.height, 1728);

  const footer = got.runs.find((r) => r.str.includes("FOOTERLEFT"));
  assert.ok(footer, "the footer was drawn");
  const c = got.toCanonical(footer.transform[4], footer.transform[5]);
  assert.ok(c.x < got.size.width / 2 && c.y < got.size.height / 2, `bottom-left, got (${c.x},${c.y})`);
  assert.ok(got.upright(footer.transform), "and reads the right way up");
});
