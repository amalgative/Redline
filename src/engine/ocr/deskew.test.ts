import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateSkewAngle, rotateBilinear, sobelEdges, MAX_SKEW_DEG, type Bitmap } from "./deskew.ts";
import { removeSpeckles } from "./despeckle.ts";

/**
 * `spec_hard.md` §H4a — deskew & despeckle. Step 2 of §0.7's settled build
 * order, and §0.6's "cheapest real win … needed by three others".
 *
 * ⚠ The §H4a GATE is a real scan (`FHES_Bid_Set_Drawings.pdf` page 6) and lives
 * in `deskew.fhes.test.ts`, which rasterizes it. These are the unit-level
 * properties that gate cannot isolate.
 */

/** A white page. */
function blank(w: number, h: number): Bitmap {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  return { data, width: w, height: h };
}

const set = (b: Bitmap, x: number, y: number, v = 0) => {
  if (x < 0 || y < 0 || x >= b.width || y >= b.height) return;
  const o = (Math.round(y) * b.width + Math.round(x)) * 4;
  b.data[o] = b.data[o + 1] = b.data[o + 2] = v;
  b.data[o + 3] = 255;
};

const dark = (b: Bitmap, x: number, y: number) => b.data[(y * b.width + x) * 4] < 128;

/** Draw a line at `deg` from horizontal through the image centre. */
function ruledPage(w: number, h: number, deg: number, lines = 6): Bitmap {
  const b = blank(w, h);
  const rad = (deg * Math.PI) / 180;
  for (let k = 0; k < lines; k++) {
    const y0 = ((k + 1) * h) / (lines + 1);
    for (let x = 0; x < w; x++) {
      const y = y0 + (x - w / 2) * Math.tan(rad);
      set(b, x, y);
      set(b, x, y + 1); // 2px thick, as a ruling line would be
    }
  }
  return b;
}

/* ── skew detection ───────────────────────────────────────────────────────── */

test("⚠ a page of TRUE horizontals reports ~0° skew", () => {
  const angle = calculateSkewAngle(ruledPage(400, 300, 0));
  assert.ok(Math.abs(angle) <= 0.2, `expected ~0, got ${angle}`);
});

test("⚠⚠ a known skew is recovered to within 0.2° — §H4a's own gate tolerance", () => {
  for (const truth of [-7.5, -3, -1.2, 1.2, 3, 7.5]) {
    const angle = calculateSkewAngle(ruledPage(400, 300, truth));
    assert.ok(
      Math.abs(angle - truth) <= 0.2,
      `truth ${truth}°, detected ${angle}° — off by ${(angle - truth).toFixed(2)}°`,
    );
  }
});

test("⚠⚠ a strong DIAGONAL does not win — the accumulator is restricted to near-horizontal", () => {
  // §H4a: "on a construction drawing the dominant lines are the border and title
  // block, not text — but the accumulator must be restricted to near-horizontal
  // θ or a strong diagonal roof line wins." This is that test: a page skewed 2°
  // that also carries a long 40° roof line must still report ~2°.
  const b = ruledPage(400, 300, 2);
  const rad = (40 * Math.PI) / 180;
  for (let t = 0; t < 500; t++) {
    const x = 40 + t * 0.7;
    const y = 260 - t * 0.7 * Math.tan(rad);
    set(b, x, y);
    set(b, x, y + 1);
    set(b, x + 1, y);
  }
  const angle = calculateSkewAngle(b);
  assert.ok(Math.abs(angle - 2) <= 0.3, `the roof line won: got ${angle}°, expected ~2°`);
});

test("⚠ the range is clamped to ±15°, so a wilder skew is not silently mis-reported", () => {
  const angle = calculateSkewAngle(ruledPage(400, 300, 0));
  assert.ok(Math.abs(angle) <= MAX_SKEW_DEG);
});

test("⚠ a blank page reports 0 rather than a random peak", () => {
  assert.equal(calculateSkewAngle(blank(120, 90)), 0);
  // And a tiny image is refused rather than producing noise.
  assert.equal(calculateSkewAngle(blank(4, 4)), 0);
});

test("⚠ Sobel's threshold is RELATIVE — a faint scan still yields edges", () => {
  // A fixed absolute threshold finds everything in a crisp render and nothing
  // in a faint scan. Same geometry at two contrasts must both produce edges.
  const crisp = ruledPage(200, 150, 0);
  const faint = ruledPage(200, 150, 0);
  for (let i = 0; i < faint.data.length; i += 4) {
    if (faint.data[i] < 128) faint.data[i] = faint.data[i + 1] = faint.data[i + 2] = 200;
  }
  const count = (b: Bitmap) => sobelEdges(b).reduce((n, v) => n + v, 0);
  assert.ok(count(crisp) > 100, "no edges in the crisp page");
  assert.ok(count(faint) > 100, "a faint scan produced no edges — the threshold is absolute");
});

/* ── rotation ─────────────────────────────────────────────────────────────── */

test("⚠⚠ detect → rotate leaves the page level", () => {
  // The round trip that matters: what deskew is actually for.
  const skewed = ruledPage(400, 300, 4);
  const angle = calculateSkewAngle(skewed);
  const fixed = rotateBilinear(skewed, -angle);
  const after = calculateSkewAngle(fixed);
  assert.ok(Math.abs(after) <= 0.2, `still skewed by ${after}° after correction`);
});

test("⚠ rotation keeps the dimensions and fills outside-the-source with WHITE", () => {
  const b = ruledPage(120, 90, 0);
  const r = rotateBilinear(b, 10);
  assert.equal(r.width, 120);
  assert.equal(r.height, 90);
  // A corner must have rotated out of the source and been filled.
  const o = 0;
  assert.equal(r.data[o], 255, "the corner is not white");
  assert.equal(r.data[o + 3], 255, "the corner is transparent — it would look like content over a dark UI");
});

test("⚠ rotating by 0 is a faithful copy, not a resample", () => {
  const b = ruledPage(60, 40, 0);
  const r = rotateBilinear(b, 0);
  assert.deepEqual(Array.from(r.data), Array.from(b.data));
});

/* ── despeckle ────────────────────────────────────────────────────────────── */

test("⚠⚠ maxSize DEFAULTS to 1 — a two-pixel mark SURVIVES", () => {
  // §H4a: "A dimension's decimal point and a dust speck are both small dark
  // blobs; maxSize defaults to 1 (single stray pixels only), not 2."
  const b = blank(40, 40);
  set(b, 5, 5);            // a lone speck
  set(b, 20, 20); set(b, 21, 20); // a two-pixel mark
  const r = removeSpeckles(b);
  assert.equal(r.removed, 1, "exactly one component should go");
  assert.ok(!dark(r.image, 5, 5), "the lone speck survived");
  assert.ok(dark(r.image, 20, 20) && dark(r.image, 21, 20), "a 2px mark was erased at the default");
});

test("⚠⚠ 8-CONNECTIVITY: a diagonal pair is ONE component of size 2, not two specks", () => {
  // Under 4-connectivity these are two size-1 components and BOTH would be
  // erased at the default — silently breaking the "single stray pixels only"
  // promise.
  const b = blank(30, 30);
  set(b, 10, 10);
  set(b, 11, 11);
  const r = removeSpeckles(b);
  assert.equal(r.removed, 0);
  assert.ok(dark(r.image, 10, 10) && dark(r.image, 11, 11));
});

test("⚠⚠⚠ a THREE-PIXEL RUN keeps all three — the early-bail bug, minimally", () => {
  // An earlier version stopped flooding once a component exceeded `maxSize`,
  // leaving the remainder unlabelled. A later seed landing on a pixel whose
  // neighbours were ALL already labelled then found a component of size 1 and
  // erased it — nibbling the END off a thin stroke, which is precisely the
  // "eats character pixels" failure §H4a warns about.
  //
  // ⚠⚠ **A SOLID BLOCK DOES NOT REPRODUCE IT, AND WAS THIS TEST'S FIRST FORM.**
  // The block simply gets carved into 2-pixel fragments, every one of which is
  // larger than `maxSize` and survives — so the test passed WITH the bug in
  // place. Three pixels in a row is the smallest case that actually fails:
  // seed A, label B, break; C is then seeded alone and erased.
  const b = blank(20, 20);
  set(b, 5, 5); set(b, 6, 5); set(b, 7, 5);
  const r = removeSpeckles(b);
  assert.equal(r.removed, 0, "an end pixel of a 3px run was erased as a speck");
  assert.deepEqual([dark(r.image, 5, 5), dark(r.image, 6, 5), dark(r.image, 7, 5)], [true, true, true]);

  // And the block case too, since it is cheap and pins the O(n) flood.
  const big = blank(60, 60);
  for (let y = 20; y < 40; y++) for (let x = 20; x < 40; x++) set(big, x, y);
  assert.equal(removeSpeckles(big).pixelsErased, 0, "part of a solid block was erased");
});

test("⚠ a higher maxSize is opt-in and does remove larger marks", () => {
  const b = blank(30, 30);
  set(b, 10, 10); set(b, 11, 10);
  assert.equal(removeSpeckles(b, 1).removed, 0);
  assert.equal(removeSpeckles(b, 2).removed, 1);
});

test("⚠ the input is not mutated — the caller owns undo", () => {
  const b = blank(20, 20);
  set(b, 3, 3);
  const before = Array.from(b.data);
  removeSpeckles(b);
  assert.deepEqual(Array.from(b.data), before, "removeSpeckles mutated its input");
});
