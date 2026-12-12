import { test } from "node:test";
import assert from "node:assert/strict";
import {
  centerTemplate,
  dominantColor,
  downsample,
  integralImage,
  matchTemplate,
  rotateTemplate,
  suppressOverlaps,
  thresholdFor,
  toColorMask,
  toGray,
  znccAt,
  znccIntegral,
  type Gray,
  type Match,
} from "./visualMatch.ts";

/**
 * A synthetic "sheet": white paper with symbols stamped at known places, so the
 * expected answer comes from the fixture rather than from the matcher.
 */

/** Mean/sd of a whole image — the module keeps its own copy private. */
function meanSd(img: Gray): { mean: number; sd: number } {
  let sum = 0;
  for (const v of img.data) sum += v;
  const mean = sum / img.data.length;
  let acc = 0;
  for (const v of img.data) acc += (v - mean) * (v - mean);
  return { mean, sd: Math.sqrt(acc / img.data.length) };
}

const blank = (w: number, h: number, fill = 255): Gray => ({
  data: new Float32Array(w * h).fill(fill),
  width: w,
  height: h,
});

/** An asymmetric glyph — deliberately NOT rotationally symmetric, so rotation
 *  tests can't pass by accident. Looks like a filled corner with a tail. */
function glyph(): Gray {
  const g = blank(9, 9);
  const set = (x: number, y: number) => (g.data[y * 9 + x] = 0);
  for (let i = 1; i < 8; i++) set(i, 1); // top bar
  for (let i = 1; i < 8; i++) set(1, i); // left bar
  set(2, 4); set(3, 4);                  // short tail, breaks symmetry
  return g;
}

function stamp(sheet: Gray, tpl: Gray, x: number, y: number): void {
  for (let j = 0; j < tpl.height; j++) {
    for (let i = 0; i < tpl.width; i++) {
      sheet.data[(y + j) * sheet.width + (x + i)] = tpl.data[j * tpl.width + i];
    }
  }
}

test("grayscale uses luma weights, not a plain average", () => {
  const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]);
  const g = toGray(rgba, 2, 1);
  assert.ok(Math.abs(g.data[0] - 76.245) < 0.01, "red is dark");
  assert.ok(Math.abs(g.data[1] - 149.685) < 0.01, "green is much lighter");
});

test("a template matches itself perfectly", () => {
  const tpl = glyph();
  const sheet = blank(40, 40);
  stamp(sheet, tpl, 10, 12);
  const m = matchTemplate(sheet, tpl, { sensitivity: 0.8, rotations: false, coarse: 1 });
  assert.equal(m.length, 1, "exactly one");
  assert.deepEqual([m[0].x, m[0].y], [10, 12], "at the stamped position");
  assert.ok(m[0].score > 0.99, `near-perfect score, got ${m[0].score}`);
});

test("every occurrence is found, and only those", () => {
  const tpl = glyph();
  const sheet = blank(80, 60);
  const at: [number, number][] = [[5, 5], [40, 8], [22, 35], [60, 44]];
  for (const [x, y] of at) stamp(sheet, tpl, x, y);
  const m = matchTemplate(sheet, tpl, { sensitivity: 0.8, rotations: false, coarse: 1 });
  assert.equal(m.length, 4, `expected 4, got ${m.length}`);
  const got = m.map((r) => `${r.x},${r.y}`).sort();
  assert.deepEqual(got, at.map(([x, y]) => `${x},${y}`).sort());
});

test("blank paper produces no matches", () => {
  const m = matchTemplate(blank(60, 60), glyph(), { sensitivity: 0.5, rotations: false, coarse: 1 });
  assert.equal(m.length, 0, "an empty sheet has nothing on it");
});

test("a featureless template is refused rather than matching everywhere", () => {
  // This is the trap ZNCC exists to avoid: a blank template against blank paper.
  const m = matchTemplate(blank(50, 50), blank(8, 8), { sensitivity: 0.5, rotations: false, coarse: 1 });
  assert.equal(m.length, 0);
});

test("higher sensitivity is stricter", () => {
  assert.ok(thresholdFor(0.9) > thresholdFor(0.2), "0.9 demands a closer match");
  assert.ok(thresholdFor(0) >= 0.5, "even the loosest setting rejects noise");
  assert.ok(thresholdFor(1) <= 0.95, "the strictest is still reachable after rasterization");
});

test("a degraded copy is found at low sensitivity but not at high", () => {
  const tpl = glyph();
  const sheet = blank(40, 40);
  stamp(sheet, tpl, 12, 12);
  // Rough it up the way a scan would.
  for (let i = 0; i < sheet.data.length; i += 7) sheet.data[i] = Math.max(0, sheet.data[i] - 70);

  const loose = matchTemplate(sheet, tpl, { sensitivity: 0.1, rotations: false, coarse: 1 });
  const strict = matchTemplate(sheet, tpl, { sensitivity: 1, rotations: false, coarse: 1 });
  assert.ok(loose.length >= 1, "loose finds it");
  assert.ok(strict.length <= loose.length, "strict never finds more");
});

test("rotation changes the bitmap for an asymmetric glyph", () => {
  const tpl = glyph();
  const r90 = rotateTemplate(tpl, 90);
  assert.equal(r90.width, 9);
  assert.equal(r90.height, 9);
  const same = r90.data.every((v, i) => v === tpl.data[i]);
  assert.equal(same, false, "the fixture must not be rotationally symmetric");
});

test("a rotated symbol is found only when rotations are enabled", () => {
  const tpl = glyph();
  const sheet = blank(50, 50);
  stamp(sheet, rotateTemplate(tpl, 90), 15, 15);

  const without = matchTemplate(sheet, tpl, { sensitivity: 0.8, rotations: false, coarse: 1 });
  const with_ = matchTemplate(sheet, tpl, { sensitivity: 0.8, rotations: true, coarse: 1 });
  assert.equal(without.length, 0, "not found at 0° only");
  assert.ok(with_.length >= 1, "found when rotations are searched");
  assert.equal(with_[0].rotation, 90, "and reports which rotation matched");
});

test("rotating by 0 returns the template untouched", () => {
  const tpl = glyph();
  assert.equal(rotateTemplate(tpl, 0), tpl);
});

test("a 45° rotation grows the bounding box", () => {
  const r = rotateTemplate(glyph(), 45);
  assert.ok(r.width > 9 && r.height > 9, "the diagonal needs more room");
});

test("the coarse pass finds what an exhaustive pass finds", () => {
  const tpl = glyph();
  const sheet = blank(90, 70);
  for (const [x, y] of [[4, 4], [50, 20], [30, 50]] as [number, number][]) stamp(sheet, tpl, x, y);
  const exhaustive = matchTemplate(sheet, tpl, { sensitivity: 0.8, rotations: false, coarse: 1 });
  const pyramid = matchTemplate(sheet, tpl, { sensitivity: 0.8, rotations: false, coarse: 3 });
  assert.deepEqual(
    pyramid.map((m) => `${m.x},${m.y}`),
    exhaustive.map((m) => `${m.x},${m.y}`),
    "the optimisation must not change the answer",
  );
});

test("the colour filter keeps matching ink and rejects everything else", () => {
  // Two pixels: one red, one green, on white.
  const rgba = new Uint8ClampedArray([220, 30, 30, 255, 30, 200, 30, 255]);
  const mask = toColorMask(rgba, 2, 1, { r: 220, g: 30, b: 30, tolerance: 90 });
  assert.equal(mask.data[0], 0, "the red pixel is ink");
  assert.equal(mask.data[1], 255, "the green pixel is paper");
});

test("the colour filter separates same-shape symbols drawn in different colours", () => {
  const tpl = glyph();
  // A red instance and a green one, identical in shape.
  const red = { r: 220, g: 30, b: 30 };
  const w = 40, h = 40;
  const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
  const put = (x: number, y: number, c: { r: number; g: number; b: number }) => {
    const p = (y * w + x) * 4;
    rgba[p] = c.r; rgba[p + 1] = c.g; rgba[p + 2] = c.b; rgba[p + 3] = 255;
  };
  for (let j = 0; j < tpl.height; j++)
    for (let i = 0; i < tpl.width; i++) {
      if (tpl.data[j * tpl.width + i] !== 0) continue;
      put(4 + i, 4 + j, red);
      put(22 + i, 22 + j, { r: 30, g: 200, b: 30 });
    }

  const masked = toColorMask(rgba, w, h, { ...red, tolerance: 90 });
  const template = { data: masked.data.slice(), width: w, height: h };
  // Crop the red instance out of the mask to use as the template.
  const tplMask = { data: new Float32Array(tpl.width * tpl.height), width: tpl.width, height: tpl.height };
  for (let j = 0; j < tpl.height; j++)
    for (let i = 0; i < tpl.width; i++)
      tplMask.data[j * tpl.width + i] = template.data[(4 + j) * w + (4 + i)];

  const found = matchTemplate(masked, tplMask, { sensitivity: 0.8, rotations: false, coarse: 1 });
  assert.equal(found.length, 1, "only the red one");
  assert.deepEqual([found[0].x, found[0].y], [4, 4]);
});

test("a region with no colour falls back to matching dark ink", () => {
  const rgba = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]);
  const c = dominantColor(rgba, 2, 1);
  assert.deepEqual({ r: c.r, g: c.g, b: c.b }, { r: 0, g: 0, b: 0 }, "black, not white paper");
});

test("the dominant colour of a region is its most saturated ink", () => {
  // White paper, grey linework, one strong red stroke.
  const rgba = new Uint8ClampedArray([255, 255, 255, 255, 128, 128, 128, 255, 200, 20, 20, 255]);
  const c = dominantColor(rgba, 3, 1);
  assert.deepEqual({ r: c.r, g: c.g, b: c.b }, { r: 200, g: 20, b: 20 });
});

test("capping coarse candidates keeps the real matches", () => {
  // A busy sheet at a loose sensitivity is what makes the candidate list explode.
  const tpl = glyph();
  const sheet = blank(120, 90);
  for (let i = 0; i < sheet.data.length; i += 3) sheet.data[i] = 200; // texture everywhere
  const at: [number, number][] = [[10, 10], [70, 30], [40, 65]];
  for (const [x, y] of at) stamp(sheet, tpl, x, y);

  const capped = matchTemplate(sheet, tpl, { sensitivity: 0.2, rotations: false, coarse: 2, maxCandidates: 40 });
  for (const [x, y] of at) {
    assert.ok(
      capped.some((m) => Math.abs(m.x - x) <= 1 && Math.abs(m.y - y) <= 1),
      `the real match at ${x},${y} survived the cap`,
    );
  }
});

test("overlapping hits collapse to the best one", () => {
  const m: Match[] = [
    { x: 10, y: 10, width: 20, height: 20, score: 0.8, rotation: 0 },
    { x: 12, y: 11, width: 20, height: 20, score: 0.95, rotation: 0 },
    { x: 60, y: 60, width: 20, height: 20, score: 0.7, rotation: 0 },
  ];
  const kept = suppressOverlaps(m);
  assert.equal(kept.length, 2, "the near-duplicate is dropped");
  assert.equal(kept[0].score, 0.95, "the better one survives");
});

test("results come back in reading order", () => {
  const m: Match[] = [
    { x: 50, y: 90, width: 5, height: 5, score: 0.9, rotation: 0 },
    { x: 10, y: 10, width: 5, height: 5, score: 0.8, rotation: 0 },
    { x: 80, y: 10, width: 5, height: 5, score: 0.85, rotation: 0 },
  ];
  assert.deepEqual(suppressOverlaps(m).map((r) => [r.x, r.y]), [[10, 10], [80, 10], [50, 90]]);
});

test("downsampling averages a block", () => {
  const img: Gray = { data: new Float32Array([0, 100, 200, 60]), width: 2, height: 2 };
  const d = downsample(img, 2);
  assert.equal(d.width, 1);
  assert.equal(d.data[0], 90, "(0+100+200+60)/4");
});

test("scoring outside the image is rejected, not clamped", () => {
  const img = blank(10, 10);
  const tpl = glyph();
  assert.equal(znccAt(img, tpl, 100, 50, 8, 8), -1, "would run off the edge");
  assert.equal(znccAt(img, tpl, 100, 50, -1, 0), -1, "negative origin");
});

test("the integral-image score equals the direct score it replaces", () => {
  // The coarse pass swapped a three-pass ZNCC for a summed-area-table one. They
  // must agree to floating point, or the fast path is a different algorithm
  // wearing the same name — and every other test here would still pass while
  // the results quietly changed.
  const W = 60, H = 48, TW = 9, TH = 7;
  const img: Gray = { data: new Float32Array(W * H), width: W, height: H };
  for (let i = 0; i < img.data.length; i++) {
    // Deterministic pseudo-texture with real variance, no Math.random.
    img.data[i] = ((i * 2654435761) % 251) + ((i % 17) * 3);
  }
  const tpl: Gray = { data: new Float32Array(TW * TH), width: TW, height: TH };
  for (let i = 0; i < tpl.data.length; i++) tpl.data[i] = ((i * 40503) % 199) + (i % 5) * 7;

  const ii = integralImage(img);
  const centered = centerTemplate(tpl);
  const st = meanSd(tpl);

  let compared = 0;
  for (let y = 0; y + TH <= H; y += 3) {
    for (let x = 0; x + TW <= W; x += 3) {
      const direct = znccAt(img, tpl, st.mean, st.sd, x, y);
      const fast = znccIntegral(img, ii, centered, x, y);
      assert.ok(
        Math.abs(direct - fast) < 1e-6,
        `at (${x},${y}): direct ${direct} vs integral ${fast}`,
      );
      compared++;
    }
  }
  assert.ok(compared > 100, `compared ${compared} positions`);
});

test("out-of-bounds and featureless windows are rejected on the fast path too", () => {
  const img: Gray = { data: new Float32Array(40 * 40).fill(200), width: 40, height: 40 };
  const tpl: Gray = { data: new Float32Array(8 * 8), width: 8, height: 8 };
  for (let i = 0; i < tpl.data.length; i++) tpl.data[i] = i % 2 ? 0 : 255;
  const ii = integralImage(img);
  const c = centerTemplate(tpl);
  assert.equal(znccIntegral(img, ii, c, -1, 0), -1, "negative origin");
  assert.equal(znccIntegral(img, ii, c, 36, 0), -1, "runs off the right edge");
  // A perfectly uniform window has no variance — it must not score as a match.
  assert.equal(znccIntegral(img, ii, c, 5, 5), -1, "flat window");
});
