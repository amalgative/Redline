import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFArray, PDFRawStream, StandardFonts, decodePDFRawStream, degrees, rgb } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { createCanvas } from "@napi-rs/canvas";
import { pdfCanvasGlobalsInstalled } from "../testing/pdfCanvasGlobals.ts";
import { buildStitchedPdf, stitchedCalibration, STITCH_MARGIN_PT } from "./stitchOutput.ts";
import { planStitch, type StitchPlan } from "./stitchCompose.ts";
import { solveStitch, type Matchline } from "./stitch.ts";
import { EMPTY_STITCH, setPair, type DocStitch } from "./stitchDoc.ts";
import type { DocCalibration, ScaleCalibration } from "../measure/calibration.ts";
void pdfCanvasGlobalsInstalled;

/**
 * §279/§1757 — the final stitched drawing, read back by pdf.js (the app's own reader) rather
 * than by the library that wrote it: where its text lands, and what its pixels show.
 *
 * ⚠ Text extraction cannot see a CLIP — pdf.js reports clipped text all the same — so the
 * clip is asserted on a RASTER. And the clipped-away square is placed where nothing else is
 * drawn, so "white there" cannot be satisfied by a neighbour painting over it.
 */

const M = STITCH_MARGIN_PT;
const ml = (id: string, page: number, ax: number, ay: number, bx: number, by: number): Matchline => ({
  id,
  page,
  name: id,
  a: { x: ax, y: ay },
  b: { x: bx, y: by },
});
const rect = (id: string, page: number, x0: number, y0: number, x1: number, y1: number) => ({
  id,
  page,
  points: [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ],
});

/**
 * Two 600×700 sheets. Sheet 0's region is x 0..500, its seam at x 500; sheet 1's region is
 * x 100..600, its seam at x 100 — so sheet 1 lands 400 to the right.
 *  - sheet 0: "LEFT" at (100,200); a square INSIDE at 440..480 × 300..340; one OUTSIDE at
 *    540..580 × 100..140 (clipped).
 *  - sheet 1: "RIGHT" at (300,200); a square INSIDE at 140..180 × 300..340; one OUTSIDE at
 *    20..60 × 500..540 (clipped) — composed 420..460 × 500..540, where nothing else draws.
 */
async function twoSheetSource(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p0 = doc.addPage([600, 700]);
  p0.drawText("LEFT", { x: 100, y: 200, size: 12, font });
  p0.drawRectangle({ x: 440, y: 300, width: 40, height: 40, color: rgb(0, 0, 0) });
  p0.drawRectangle({ x: 540, y: 100, width: 40, height: 40, color: rgb(0, 0, 0) });
  const p1 = doc.addPage([600, 700]);
  p1.drawText("RIGHT", { x: 300, y: 200, size: 12, font });
  p1.drawRectangle({ x: 140, y: 300, width: 40, height: 40, color: rgb(0, 0, 0) });
  p1.drawRectangle({ x: 20, y: 500, width: 40, height: 40, color: rgb(0, 0, 0) });
  return doc.save();
}

function twoSheetPlan(): StitchPlan {
  const doc: DocStitch = setPair(
    {
      ...EMPTY_STITCH,
      regions: [rect("r0", 0, 0, 0, 500, 700), rect("r1", 1, 100, 0, 600, 700)],
      matchlines: [ml("a", 0, 500, 0, 500, 700), ml("b", 1, 100, 0, 100, 700)],
    },
    "a",
    "b",
  );
  const layout = solveStitch(doc.matchlines, doc.pairs, 0);
  assert.deepEqual(layout.problems, []);
  return planStitch(doc, layout);
}

async function textAt(bytes: Uint8Array): Promise<Map<string, { x: number; y: number }>> {
  const d = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await d.getPage(1);
  const tc = await page.getTextContent();
  const out = new Map<string, { x: number; y: number }>();
  for (const it of tc.items as { str: string; transform: number[] }[]) {
    if (it.str.trim()) out.set(it.str, { x: it.transform[4], y: it.transform[5] });
  }
  await d.loadingTask.destroy();
  return out;
}

/** Dark pixels inside a PDF-space rect of page 1, rendered at scale 1. */
async function inkIn(bytes: Uint8Array, r: { x0: number; y0: number; x1: number; y1: number }): Promise<number> {
  const d = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await d.getPage(1);
  const vp = page.getViewport({ scale: 1 });
  const cv = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
  const c2d = cv.getContext("2d");
  c2d.fillStyle = "white";
  c2d.fillRect(0, 0, cv.width, cv.height);
  await page.render({ canvas: c2d.canvas as never, canvasContext: c2d as never, viewport: vp }).promise;
  const img = c2d.getImageData(0, 0, cv.width, cv.height).data;
  await d.loadingTask.destroy();
  let ink = 0;
  // Inset 4pt so antialiased edges of a neighbour cannot count.
  for (let y = Math.ceil(vp.height - r.y1) + 4; y < vp.height - r.y0 - 4; y++) {
    for (let x = Math.ceil(r.x0) + 4; x < r.x1 - 4; x++) if (img[(y * cv.width + x) * 4] < 100) ink++;
  }
  return ink;
}

test("both sheets land where the plan put them — pdf.js's text positions", async () => {
  const res = await buildStitchedPdf(await twoSheetSource(), twoSheetPlan());
  assert.equal(res.width, 1000 + 2 * M);
  assert.equal(res.height, 700 + 2 * M);
  assert.equal(res.drawn, 2);
  assert.deepEqual(res.missingPages, []);
  const at = await textAt(res.bytes);
  assert.ok(at.size >= 2, `pdf.js found ${at.size} text items`);
  assert.deepEqual(at.get("LEFT"), { x: 100 + M, y: 200 + M });
  // Sheet 1 is shifted 400 right — the seam at its x=100 meets sheet 0's at x=500.
  assert.deepEqual(at.get("RIGHT"), { x: 300 + 400 + M, y: 200 + M });
});

test("⚠⚠ each sheet is CLIPPED to its region — a raster, because text extraction ignores clips", async () => {
  const res = await buildStitchedPdf(await twoSheetSource(), twoSheetPlan());
  // Inside both regions: the squares are drawn.
  const in0 = await inkIn(res.bytes, { x0: 440 + M, y0: 300 + M, x1: 480 + M, y1: 340 + M });
  const in1 = await inkIn(res.bytes, { x0: 540 + M, y0: 300 + M, x1: 580 + M, y1: 340 + M });
  assert.ok(in0 > 500, `sheet 0's inside square: ${in0} dark px`);
  assert.ok(in1 > 500, `sheet 1's inside square: ${in1} dark px`);
  // Outside: sheet 0's x 540 square would sit at composed 540..580 × 100..140; sheet 1's x 20
  // square at composed 420..460 × 500..540. Both must be gone.
  assert.equal(await inkIn(res.bytes, { x0: 540 + M, y0: 100 + M, x1: 580 + M, y1: 140 + M }), 0);
  assert.equal(await inkIn(res.bytes, { x0: 420 + M, y0: 500 + M, x1: 460 + M, y1: 540 + M }), 0);
});

test("⚠⚠ a ROTATED, CROPPED sheet is placed by its CANONICAL coordinates, not its user space", async () => {
  // The case every `fixtures/` sample misses (`pageTransform.ts`'s header): a CropBox not at
  // the origin and a /Rotate. Text at user (400,120) on a /Rotate 90 page cropped to
  // [10 20 610 720] is canonical (u_y − y0, x1 − u_x) = (100, 210).
  const src = await PDFDocument.create();
  const font = await src.embedFont(StandardFonts.Helvetica);
  const p = src.addPage([620, 730]);
  // ⚠ The MediaBox is OFF the origin too: pdf-lib's default form matrix shifts by its corner,
  // and with a MediaBox at (0,0) that shift is zero — the mistake would be invisible.
  p.setMediaBox(-30, -40, 650, 770);
  p.setCropBox(10, 20, 600, 700);
  p.setRotation(degrees(90));
  p.drawText("TURNED", { x: 400, y: 120, size: 12, font });
  const bytes = await src.save();

  const doc: DocStitch = { ...EMPTY_STITCH, regions: [rect("r", 0, 0, 0, 700, 600)] };
  const plan = planStitch(doc, solveStitch([], [], 0));
  const res = await buildStitchedPdf(bytes, plan);
  assert.equal(res.width, 700 + 2 * M, "the canonical page is 700 wide once turned");
  const at = await textAt(res.bytes);
  const t = at.get("TURNED");
  assert.ok(t, `no TURNED in ${[...at.keys()]}`);
  assert.ok(Math.abs(t!.x - (100 + M)) < 1e-6 && Math.abs(t!.y - (210 + M)) < 1e-6, JSON.stringify(t));
});

test("a page with no /Contents is embedded as blank rather than failing the whole drawing", async () => {
  // `compose.ts`'s fix, for the same reason: BB_test.pdf is like that on every page.
  const src = await PDFDocument.create();
  src.addPage([600, 700]);
  src.addPage([600, 700]);
  for (const p of src.getPages()) p.node.delete(PDFName.of("Contents"));
  const res = await buildStitchedPdf(await src.save(), twoSheetPlan());
  assert.equal(res.drawn, 2);
});

test("⚠ a region on a page the source lacks is REPORTED, and a plan with nothing placed refuses", async () => {
  const plan = twoSheetPlan();
  const one = await PDFDocument.create();
  one.addPage([600, 700]);
  const res = await buildStitchedPdf(await one.save(), plan);
  assert.equal(res.drawn, 1);
  assert.deepEqual(res.missingPages, [1]);

  const empty = planStitch(EMPTY_STITCH, solveStitch([], [], 0));
  await assert.rejects(buildStitchedPdf(await one.save(), empty), /Nothing is placed/);
});

test("⚠ a quarter turn is written as 0 and 1, not as cos(π/2)'s 17-digit residue", async () => {
  // ⚠ This asserted "no exponent" first, and a mutation removing the rounding SURVIVED it:
  // pdf-lib's own number writer never emits an exponent, so the check could not fail. What
  // the rounding actually prevents is `0.00000000000000006123…` in every placement.
  // A quarter-turn placement: sheet 1's seam runs the other way, so it is turned.
  const doc: DocStitch = setPair(
    {
      ...EMPTY_STITCH,
      regions: [rect("r0", 0, 0, 0, 500, 700), rect("r1", 1, 0, 0, 700, 500)],
      matchlines: [ml("a", 0, 500, 0, 500, 700), ml("b", 1, 0, 500, 700, 500)],
    },
    "a",
    "b",
  );
  const layout = solveStitch(doc.matchlines, doc.pairs, 0);
  assert.deepEqual(layout.problems, []);
  const plan = planStitch(doc, layout);
  assert.ok(Math.abs(Math.abs(plan.regions[1].transform.rot) - Math.PI / 2) < 1e-9, "the fixture really turns sheet 1");
  const res = await buildStitchedPdf(await twoSheetSource(), plan);
  const out = await PDFDocument.load(res.bytes);
  const contents = out.getPage(0).node.get(PDFName.of("Contents"));
  const refs = contents instanceof PDFArray ? contents.asArray() : [contents!];
  let text = "";
  for (const r of refs) {
    const s = out.context.lookup(r);
    assert.ok(s instanceof PDFRawStream, "a content stream");
    text += new TextDecoder().decode(decodePDFRawStream(s).decode());
  }
  assert.match(text, / cm\b/, "no cm written at all");
  assert.doesNotMatch(text, /\d[eE][-+]?\d/, `an exponent reached the stream:\n${text}`);
  assert.doesNotMatch(text, /\.\d{7,}/, `an unrounded number reached the stream:\n${text}`);
});

// ── Calibration ─────────────────────────────────────────────────────────────

const cal = (scaleX: number, scaleY = scaleX, unit: ScaleCalibration["unit"] = "foot"): ScaleCalibration => ({
  scaleX,
  scaleY,
  isAnisotropic: scaleX !== scaleY,
  unit,
});
const dc = (over: Partial<DocCalibration>): DocCalibration => ({ regions: [], default: null, pages: {}, ...over });

test("the same scale on every placed sheet is carried to the stitched page", () => {
  const plan = twoSheetPlan();
  assert.deepEqual(stitchedCalibration(plan, dc({ default: cal(0.2) })).page, cal(0.2));
  assert.deepEqual(stitchedCalibration(plan, dc({ pages: { 0: cal(0.2), 1: cal(0.2) } })).page, cal(0.2));
});

test("⚠⚠ sheets that disagree leave it UNCALIBRATED and say why — never the root's, never the majority's", () => {
  const plan = twoSheetPlan();
  const mixed = stitchedCalibration(plan, dc({ pages: { 0: cal(0.2), 1: cal(0.1) } }));
  assert.equal(mixed.page, null);
  assert.equal(mixed.note, "mixed");
  const unit = stitchedCalibration(plan, dc({ pages: { 0: cal(0.2), 1: cal(0.2, 0.2, "meter") } }));
  assert.equal(unit.note, "mixed", "the same number in another unit is a different scale");
  // One calibrated, one not: MIXED — whichever order they come in.
  assert.equal(stitchedCalibration(plan, dc({ pages: { 0: cal(0.2) } })).note, "mixed");
  assert.equal(stitchedCalibration(plan, dc({ pages: { 1: cal(0.2) } })).note, "mixed");
  assert.equal(stitchedCalibration(plan, dc({})).note, "uncalibrated");
  assert.equal(stitchedCalibration(plan, null).note, "uncalibrated");
});

test("⚠ an anisotropic scale on a QUARTER-turned sheet swaps X and Y; on another angle it is refused", () => {
  const base = twoSheetPlan();
  const turn = (rot: number): StitchPlan => ({
    ...base,
    regions: base.regions.map((r) => ({ ...r, transform: { ...r.transform, rot } })),
  });
  const aniso = cal(0.2, 0.5);
  assert.deepEqual(stitchedCalibration(turn(Math.PI / 2), dc({ default: aniso })).page, { ...aniso, scaleX: 0.5, scaleY: 0.2 });
  assert.deepEqual(stitchedCalibration(turn(Math.PI), dc({ default: aniso })).page, aniso);
  assert.equal(stitchedCalibration(turn(0.3), dc({ default: aniso })).note, "anisotropic-turned");
  // An ISOTROPIC scale has no axis to swap, at any angle.
  assert.deepEqual(stitchedCalibration(turn(0.3), dc({ default: cal(0.2) })).page, cal(0.2));
});

test("⚠ a Viewport wholly inside a region moves with its sheet; one straddling the region is dropped and counted", () => {
  const plan = twoSheetPlan();
  const inside = { id: "v1", page: 1, rect: { minX: 200, minY: 100, maxX: 300, maxY: 200 }, calibration: cal(0.05) };
  const straddle = { id: "v2", page: 1, rect: { minX: 50, minY: 100, maxX: 150, maxY: 200 }, calibration: cal(0.05) };
  const res = stitchedCalibration(plan, dc({ default: cal(0.2), regions: [inside, straddle] }));
  assert.equal(res.regionsDropped, 1);
  assert.equal(res.regions.length, 1);
  assert.deepEqual(res.regions[0], {
    id: "v1",
    page: 0,
    rect: { minX: 200 + 400 + M, minY: 100 + M, maxX: 300 + 400 + M, maxY: 200 + M },
    calibration: cal(0.05),
  });
});

