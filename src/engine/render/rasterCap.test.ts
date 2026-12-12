import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  DEFAULT_MAX_RASTER_DIM,
  STITCH_MAX_RASTER_DIM,
  clampRasterScale,
} from "./PdfJsRenderer.ts";
import { STITCH_RASTER_SCALE } from "../pages/stitchRaster.ts";
import { fixtureAbsent, FHES, CHARLES } from "../testing/fixtures.ts";

/**
 * ⚠ SKIPPED, never passed, when a gitignored fixture is absent — `engine/testing/fixtures.ts`.
 *
 * ⚠⚠ **BOTH, because the sheet-size test below opens both.** It guarded only
 * `FHES`, so on a machine with the bid set but not the architectural set it
 * would run and die with `ENOENT` on the second file — the exact failure the
 * fixture module was written to end, hiding in the one configuration nobody
 * has: the owner has both, and a clone has neither, so the guard looked right
 * from either end. `fixtures.test.ts` now checks this across the whole suite.
 */
const NO_SHEETS = fixtureAbsent(FHES) ?? fixtureAbsent(CHARLES);

/**
 * The raster cap — decided item #8, "stitch rasters clamped to 68%".
 *
 * ⚠ The 68% was never arbitrary and is not a tuning knob: it is exactly
 * `4096 / (3024 × 2)` for a 3024 pt sheet at `STITCH_RASTER_SCALE = 2`. The
 * tests below pin the arithmetic AND the real sheet sizes it was computed from,
 * so the figure cannot quietly become about a different file.
 *
 * ⚠⚠ **The clamp used to be four inline lines inside `renderPage`, which needs a
 * DOM canvas — so none of this could be tested at all.** Extracting
 * `clampRasterScale` is what made the decision checkable.
 */

test("under the cap, the requested scale is returned untouched", () => {
  assert.equal(clampRasterScale(2, 612, 4096), 2, "a letter page never clamps");
  assert.equal(clampRasterScale(1, 3024, 4096), 1);
});

test("⚠ over the cap, the long side lands exactly ON it", () => {
  const s = clampRasterScale(2, 3024, 4096);
  assert.ok(Math.abs(3024 * s - 4096) < 1e-9, `long side came out ${3024 * s}`);
});

test("⚠⚠ the 68% figure, derived rather than remembered", () => {
  const before = clampRasterScale(STITCH_RASTER_SCALE, 3024, DEFAULT_MAX_RASTER_DIM);
  assert.equal(Math.round((before / STITCH_RASTER_SCALE) * 100), 68, "FHES at the OLD default");
  const charles = clampRasterScale(STITCH_RASTER_SCALE, 2592, DEFAULT_MAX_RASTER_DIM);
  assert.equal(Math.round((charles / STITCH_RASTER_SCALE) * 100), 79, "charles drive at the OLD default");
});

test("⚠⚠ at the stitch cap both real sheet sizes reach the FULL requested scale", () => {
  for (const longSide of [3024, 2592]) {
    const s = clampRasterScale(STITCH_RASTER_SCALE, longSide, STITCH_MAX_RASTER_DIM);
    assert.equal(s, STITCH_RASTER_SCALE, `${longSide} pt still clamps at ${STITCH_MAX_RASTER_DIM}`);
  }
});

test("⚠ 6144 is the point where the cap stops binding — larger buys nothing", () => {
  // Not a round number picked for comfort: above this `STITCH_RASTER_SCALE`
  // becomes the limit, so 8192 and 12288 produce an identical raster. Recorded
  // so nobody "improves" it upward and pays memory for no pixels.
  const at6144 = clampRasterScale(STITCH_RASTER_SCALE, 3024, 6144);
  for (const bigger of [8192, 12288, 16384]) {
    assert.equal(clampRasterScale(STITCH_RASTER_SCALE, 3024, bigger), at6144, `${bigger} differs from 6144`);
  }
  // …and one notch below, it still binds — so the boundary is real.
  assert.ok(clampRasterScale(STITCH_RASTER_SCALE, 3024, 6000) < STITCH_RASTER_SCALE);
});

test("the floor on `requested` still applies", () => {
  assert.equal(clampRasterScale(0, 612, 4096), 0.1);
  assert.equal(clampRasterScale(-5, 612, 4096), 0.1);
});

test("⚠ the DEFAULT cap is unchanged — this decision was scoped to stitching", () => {
  // Ordinary page rendering has `renderPageRegion` for sharpness and no reason
  // to pay for a bigger base raster.
  assert.equal(DEFAULT_MAX_RASTER_DIM, 4096);
  assert.equal(STITCH_MAX_RASTER_DIM, 6144);
});

/* ── the sheet sizes the figures are about ───────────────────────────────── */

test("⚠⚠ the real fixtures still have the sheet sizes these numbers assume", { skip: NO_SHEETS }, async () => {
  // If a fixture is replaced, the 68%/79% above stop describing anything and
  // this says so instead of them silently becoming folklore.
  //
  // ⚠ The paths come from `fixtures.ts`, not from literals. A literal here can
  // drift from the one the guard checks, and then the guard is checking a
  // different file from the one this opens.
  const expect: [string, number][] = [
    [FHES, 3024],
    [CHARLES, 2592],
  ];
  for (const [file, longSide] of expect) {
    const d = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(file)) }).promise;
    const vp = (await d.getPage(1)).getViewport({ scale: 1 });
    await d.loadingTask.destroy();
    assert.equal(Math.round(Math.max(vp.width, vp.height)), longSide, `${file} changed size`);
  }
});

/* ── the upscale that the cap used to cause ──────────────────────────────── */

test("⚠⚠ the stitch raster sizes its canvas from the EFFECTIVE scale, not the requested one", () => {
  // `rasterizeSheets` allocates `document.createElement("canvas")`, so it cannot
  // run here — but the bug was one identifier, and it is worth a source guard.
  //
  // It sized the canvas from the REQUESTED scale while `renderPage` had clamped
  // the bitmap, so `drawImage` stretched a 4096 px raster into a 6048 px canvas:
  // full memory paid, 1.48× upscale blur delivered. Reading `renderScale` back
  // means a sheet big enough to clamp again degrades sharply and costs less,
  // instead of costing the same and looking worse.
  const strip = (x: string) => x.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const src = strip(readFileSync(fileURLToPath(new URL("../pages/stitchRaster.ts", import.meta.url)), "utf8"));

  assert.match(src, /renderScale\s*\?\?/, "it must read the effective scale back");
  assert.match(src, /maxDim:\s*STITCH_MAX_RASTER_DIM/, "and ask for the stitch cap");
  // The canvas and the stored raster must both use it, or the geometry and the
  // pixels disagree.
  assert.match(src, /rendered\.width\s*\*\s*eff/, "canvas width from the effective scale");
  assert.match(src, /scale:\s*eff/, "and the PageRaster records the same one");
  assert.ok(
    !/Math\.round\(rendered\.width \* scale\)/.test(src),
    "the requested-scale sizing must be gone, not merely shadowed",
  );
});

test("⚠ that scan sees the known-bad line — a clean result must mean something", () => {
  const strip = (x: string) => x.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const bad = strip("const w = Math.max(1, Math.round(rendered.width * scale));");
  assert.ok(/Math\.round\(rendered\.width \* scale\)/.test(bad), "the pattern matches the old line");
  assert.ok(!/renderScale\s*\?\?/.test(bad), "and does not match the fixed one");
});
