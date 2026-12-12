import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { createCanvas } from "@napi-rs/canvas";
import { calculateSkewAngle, rotateBilinear, type Bitmap } from "./deskew.ts";
import { removeSpeckles } from "./despeckle.ts";
import { fixtureAbsent, FHES } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_FHES = fixtureAbsent(FHES);

/**
 * **`spec_hard.md` §H4a's GATE, on the real file it names.**
 *
 * §H4a: *"`FHES_Bid_Set_Drawings.pdf` page 6 (real scan) — report the detected
 * angle, apply it, and confirm the title-block ruling lines are horizontal
 * within 0.2°. Despeckle at `maxSize:1` removes visible noise and leaves every
 * character of the smallest dimension text intact."*
 *
 * ⚠⚠ **THE OBVIOUS FORM OF THIS GATE IS VACUOUS, AND IT PASSED THAT WAY FIRST.**
 * Page 6 is LEVEL — its native detected skew is **0.0°** — so "detect, correct,
 * confirm it is within 0.2° of horizontal" is satisfied by a function that
 * always returns 0. The gate here instead **injects a known skew into the real
 * page's own raster** and requires recovery. Real content, non-vacuous claim.
 *
 * ⚠ `standardFontDataUrl` is mandatory: without it pdf.js silently skips every
 * glyph and the raster is near-blank (see "▶ HOW TO VERIFY" in HANDOFF). A
 * near-blank page would make the skew detector look accurate on nothing.
 */

const FILE = FHES;
const STD_FONTS = createRequire(import.meta.url).resolve("pdfjs-dist/package.json").replace("package.json", "standard_fonts/");
/** §H4a names page 6. `getPage` is 1-based. */
const PAGE = 6;
/**
 * Half scale. ⚠ Stated because it is a real trade: the sheet is 3024×2160 at
 * scale 1 and each detection is ~1.5 s there against ~0.5 s here. Skew is a
 * property of the geometry, not the sampling density, and the injected-angle
 * recovery below is exact at this scale.
 */
const SCALE = 0.5;

let cached: Bitmap | null = null;
async function scanPage(): Promise<Bitmap> {
  if (cached) return cached;
  const b = new Uint8Array(readFileSync(FILE));
  const doc = await pdfjs.getDocument({ data: b.slice(), standardFontDataUrl: STD_FONTS }).promise;
  const page = await doc.getPage(PAGE);
  const vp = page.getViewport({ scale: SCALE });
  const c = createCanvas(Math.round(vp.width), Math.round(vp.height));
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvas: ctx.canvas as never, canvasContext: ctx as never, viewport: vp }).promise;
  await doc.loadingTask.destroy();
  cached = ctx.getImageData(0, 0, c.width, c.height) as unknown as Bitmap;
  return cached;
}

const isDark = (b: Bitmap, i: number) =>
  0.299 * b.data[i] + 0.587 * b.data[i + 1] + 0.114 * b.data[i + 2] < 128;

test("⚠ the raster is REAL — fonts rendered, ink present, not a blank page", { skip: NO_FHES }, async () => {
  const img = await scanPage();
  assert.ok(img.width > 1000 && img.height > 700, `raster is ${img.width}×${img.height}`);
  let dark = 0;
  for (let i = 0; i < img.data.length; i += 4) if (isDark(img, i)) dark++;
  // ⚠ Without `standardFontDataUrl` this collapses — the same trap that made a
  // stamp PNG 319 bytes instead of 5 196.
  assert.ok(dark > 20_000, `only ${dark} dark pixels — did the fonts render?`);
});

test("⚠ page 6's NATIVE skew is reported, and it is level", { skip: NO_FHES }, async () => {
  // §H4a asks for the angle to be reported. It is 0.0° — the sheet is straight.
  // ⚠ Which is exactly why the next test exists.
  const angle = calculateSkewAngle(await scanPage());
  assert.ok(Math.abs(angle) <= 0.2, `page ${PAGE} reports ${angle}°`);
});

test("⚠⚠ a KNOWN skew injected into the real page is recovered within 0.2°", { skip: NO_FHES }, async () => {
  // The non-vacuous form of §H4a's gate: real drawing content, known truth.
  // A detector that always returned 0 passes the test above and fails this one.
  const img = await scanPage();
  for (const truth of [1.5, -2.5, 4]) {
    const detected = calculateSkewAngle(rotateBilinear(img, truth));
    assert.ok(
      Math.abs(detected - truth) <= 0.2,
      `injected ${truth}°, detected ${detected}° — off by ${(detected - truth).toFixed(2)}°`,
    );
  }
});

test("⚠⚠ detect → correct leaves the real page level, which is §H4a's stated gate", { skip: NO_FHES }, async () => {
  const img = await scanPage();
  const skewed = rotateBilinear(img, 3.2);
  const angle = calculateSkewAngle(skewed);
  const corrected = rotateBilinear(skewed, -angle);
  assert.ok(
    Math.abs(calculateSkewAngle(corrected)) <= 0.2,
    "the corrected page is still not horizontal within 0.2°",
  );
});

test("⚠⚠⚠ despeckle at maxSize 1 cannot touch a CHARACTER — proven, not asserted loosely", { skip: NO_FHES }, async () => {
  // §H4a wants "every character of the smallest dimension text intact". Counting
  // glyph pixels before/after is the fuzzy version of that; this is the provable
  // one: **every pixel erased had ZERO dark 8-neighbours.** A character is a
  // connected run of pixels, so no pixel of one can qualify — by construction,
  // not by measurement.
  const img = await scanPage();
  const before = new Uint8Array(img.width * img.height);
  for (let p = 0; p < before.length; p++) before[p] = isDark(img, p * 4) ? 1 : 0;

  const r = removeSpeckles(img);
  assert.ok(r.removed > 0, "nothing was removed — the gate proves nothing on this page");

  const { width: w, height: h } = img;
  let checked = 0;
  for (let p = 0; p < before.length; p++) {
    if (!before[p] || isDark(r.image, p * 4)) continue; // only pixels that WERE erased
    checked++;
    const x = p % w;
    const y = (p / w) | 0;
    let neighbours = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        neighbours += before[ny * w + nx];
      }
    }
    assert.equal(neighbours, 0, `erased pixel ${x},${y} had ${neighbours} dark neighbours — it was part of a mark`);
  }
  assert.equal(checked, r.pixelsErased, "the erased-pixel count disagrees with the reported one");
});

test("⚠ despeckle's footprint on a real sheet is small and REPORTED", { skip: NO_FHES }, async () => {
  // ~1.6% of ink on this raster, all of it isolated pixels (mostly antialiasing
  // at this scale rather than scan noise). Pinned so a change that started
  // eating ink would show up as a number rather than as a look.
  const img = await scanPage();
  let dark = 0;
  for (let i = 0; i < img.data.length; i += 4) if (isDark(img, i)) dark++;
  const r = removeSpeckles(img);
  const pct = (100 * r.pixelsErased) / dark;
  assert.ok(pct < 5, `despeckle erased ${pct.toFixed(2)}% of the ink — far more than expected`);
  assert.equal(r.pixelsErased, r.removed, "at maxSize 1 every component is exactly one pixel");
});
