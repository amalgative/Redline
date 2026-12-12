import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_DIFF_OPTIONS,
  diffRasters,
  dilate,
  estimateOffset,
  inkMask,
  type DiffRegion,
} from "./pixelDiff.ts";
import type { Gray } from "../search/visualMatch.ts";

/**
 * Synthetic "plots": white paper with linework drawn at known coordinates, so
 * every expectation comes from the fixture and not from the algorithm.
 */

const paper = (w: number, h: number): Gray => ({
  data: new Float32Array(w * h).fill(255),
  width: w,
  height: h,
});

/** Draw a filled black box. */
function box(img: Gray, x: number, y: number, w: number, h: number, v = 0): Gray {
  for (let j = y; j < y + h; j++) {
    for (let i = x; i < x + w; i++) {
      if (i >= 0 && j >= 0 && i < img.width && j < img.height) img.data[j * img.width + i] = v;
    }
  }
  return img;
}

/** Shift a whole image by (dx, dy); vacated pixels become paper. */
function shifted(img: Gray, dx: number, dy: number): Gray {
  const out = paper(img.width, img.height);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const sx = x - dx;
      const sy = y - dy;
      if (sx < 0 || sy < 0 || sx >= img.width || sy >= img.height) continue;
      out.data[y * img.width + x] = img.data[sy * img.width + sx];
    }
  }
  return out;
}

/** A titleblock-ish base sheet both plots share. */
function baseSheet(): Gray {
  const g = paper(200, 200);
  box(g, 10, 10, 180, 2); // top border
  box(g, 10, 188, 180, 2); // bottom border
  box(g, 10, 10, 2, 180); // left border
  box(g, 188, 10, 2, 180); // right border
  box(g, 30, 40, 40, 30); // a room
  box(g, 120, 150, 30, 20); // titleblock corner
  return g;
}

const covers = (r: DiffRegion, x: number, y: number): boolean =>
  x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;

// ── the primitives ──────────────────────────────────────────────────────────

test("inkMask keys on the threshold, not on pure black", () => {
  const g = paper(4, 1);
  g.data[0] = 0;
  g.data[1] = 150; // light hatching — content
  g.data[2] = 220; // above the default threshold — paper
  g.data[3] = 255;
  const m = inkMask(g, DEFAULT_DIFF_OPTIONS.inkThreshold);
  assert.deepEqual([...m], [1, 1, 0, 0]);
});

test("dilate grows a single pixel into a square of the given radius", () => {
  const m = new Uint8Array(7 * 7);
  m[3 * 7 + 3] = 1;
  const d = dilate(m, 7, 7, 2);
  let count = 0;
  for (const v of d) count += v;
  assert.equal(count, 25, "radius 2 Chebyshev = a 5×5 block");
  assert.equal(d[1 * 7 + 1], 1, "corner of the block is included");
  assert.equal(d[0 * 7 + 3], 0, "three rows away is not");
});

test("dilate with radius 0 is a copy, not the same buffer", () => {
  const m = new Uint8Array([1, 0, 0, 1]);
  const d = dilate(m, 2, 2, 0);
  assert.deepEqual([...d], [1, 0, 0, 1]);
  d[1] = 1;
  assert.equal(m[1], 0, "the caller's mask must not be aliased");
});

test("estimateOffset finds a known translation, to within its search step", () => {
  const a = baseSheet();
  const b = shifted(a, 6, -4);
  const ma = inkMask(a, 200);
  const mb = inkMask(b, 200);
  // b's ink sits 6 right and 4 up of a's, so a's (x, y) is b's (x + 6, y - 4).
  const { dx, dy } = estimateOffset(ma, mb, a.width, a.height, 24);
  // Quantized to the 4px search step by design — the residual is absorbed by
  // `tolerance`, which is why the step may not exceed 2 × tolerance.
  assert.ok(Math.abs(dx - 6) <= 2, `dx ${dx} should be within half a step of 6`);
  assert.ok(Math.abs(dy - -4) <= 2, `dy ${dy} should be within half a step of -4`);
});

test("estimateOffset returns no shift for already-registered plots", () => {
  const a = baseSheet();
  const ma = inkMask(a, 200);
  const { dx, dy } = estimateOffset(ma, ma.slice(), a.width, a.height, 24);
  assert.equal(dx, 0);
  assert.equal(dy, 0);
});

test("estimateOffset is off when maxShift is 0", () => {
  const a = baseSheet();
  const b = shifted(a, 6, -4);
  const o = estimateOffset(inkMask(a, 200), inkMask(b, 200), a.width, a.height, 0);
  assert.deepEqual(o, { dx: 0, dy: 0 });
});

// ── the thing the module exists for ─────────────────────────────────────────

test("identical plots produce no differences at all", () => {
  const a = baseSheet();
  const b = baseSheet();
  const r = diffRasters(a, b);
  assert.deepEqual(r.regions, []);
  assert.equal(r.addedPixels, 0);
  assert.equal(r.removedPixels, 0);
  assert.equal(r.truncated, false);
});

test("a sub-pixel replot is NOT a difference — the whole point of tolerance", () => {
  // Every stroke one pixel off, which is what two rasterizations of the same
  // sheet actually look like. A naive XOR clouds the entire drawing here.
  const a = baseSheet();
  const b = shifted(baseSheet(), 1, 1);
  const r = diffRasters(a, b, { maxShift: 0 });
  assert.deepEqual(r.regions, [], "one pixel of registration error is not a change");
});

test("a moved line IS a difference, and is reported both ways", () => {
  const a = baseSheet();
  const b = baseSheet();
  box(b, 30, 40, 40, 30, 255); // erase the room…
  box(b, 110, 40, 40, 30); // …and redraw it clear of the 20px merge gap

  const r = diffRasters(a, b);
  assert.equal(r.regions.length, 2, "one region where it left, one where it arrived");

  const gone = r.regions.find((x) => covers(x, 45, 55));
  const now = r.regions.find((x) => covers(x, 125, 55));
  assert.ok(gone, "the old position is clouded");
  assert.ok(now, "the new position is clouded");
  assert.equal(gone.kind, "removed");
  assert.equal(now.kind, "added");
  assert.equal(gone.added, 0, "nothing was added where the room used to be");
  assert.equal(now.removed, 0);
});

test("added content alone reads as added", () => {
  const a = baseSheet();
  const b = baseSheet();
  box(b, 150, 40, 20, 20); // a new note

  const r = diffRasters(a, b);
  assert.equal(r.regions.length, 1);
  assert.equal(r.regions[0].kind, "added");
  assert.equal(r.regions[0].removed, 0);
  assert.ok(r.addedPixels >= 400, `expected the whole 20×20 block, got ${r.addedPixels}`);
});

test("a redrawn detail in place is ONE region marked changed, not two", () => {
  const a = baseSheet();
  const b = baseSheet();
  box(b, 30, 40, 40, 30, 255); // erase the room
  box(b, 34, 44, 40, 30); // redraw it slightly moved — overlapping the old one

  const r = diffRasters(a, b);
  assert.equal(r.regions.length, 1, "a modified detail is one thing to review");
  assert.equal(r.regions[0].kind, "changed");
  assert.ok(r.regions[0].added > 0 && r.regions[0].removed > 0);
});

test("the region box hugs the change, and the gap only decides what merges", () => {
  const a = baseSheet();
  const b = baseSheet();
  box(b, 100, 100, 10, 10);

  const r = diffRasters(a, b, { cell: 8, gap: 3 });
  assert.equal(r.regions.length, 1);
  const box0 = r.regions[0];
  // gap = 3 cells = 24px of merge reach; the box must not inherit any of it.
  assert.ok(box0.x >= 88 && box0.x <= 100, `left edge ${box0.x} should hug x=100`);
  assert.ok(box0.width <= 32, `width ${box0.width} should hug a 10px change, not the 24px gap`);
});

test("two far-apart changes stay two regions; two close ones merge", () => {
  const a = baseSheet();
  const far = baseSheet();
  box(far, 40, 100, 8, 8);
  box(far, 160, 100, 8, 8);
  assert.equal(diffRasters(a, far).regions.length, 2);

  const near = baseSheet();
  box(near, 40, 100, 8, 8);
  box(near, 58, 100, 8, 8); // 10px apart — one revised detail
  assert.equal(diffRasters(a, near).regions.length, 1);
});

test("minPixels discards speckle", () => {
  const a = baseSheet();
  const b = baseSheet();
  box(b, 100, 100, 2, 2); // 4 pixels of dust

  assert.equal(diffRasters(a, b, { minPixels: 12 }).regions.length, 0);
  assert.equal(diffRasters(a, b, { minPixels: 1 }).regions.length, 1);
});

test("an offset pair registers itself instead of clouding the whole sheet", () => {
  const a = baseSheet();
  const b = shifted(baseSheet(), 8, 8);
  box(b, 150 + 8, 40 + 8, 20, 20); // one real change, carried along by the shift

  const off = diffRasters(a, b, { maxShift: 0 });
  const on = diffRasters(a, b, { maxShift: 24 });

  // Region COUNT is the wrong measure here: unregistered, every stroke differs
  // and the borders connect it all into one enormous region. Changed PIXELS is
  // what says whether the sheet was clouded wholesale.
  const ink = (r: typeof off) => r.addedPixels + r.removedPixels;
  assert.ok(
    ink(off) > ink(on) * 10,
    `unregistered compare should be far noisier: ${ink(off)} vs ${ink(on)} changed px`,
  );
  assert.equal(on.offset.dx, 8);
  assert.equal(on.offset.dy, 8);
  assert.equal(on.regions.length, 1, "registration leaves only the real change");
  assert.ok(covers(on.regions[0], 158 + 8, 48 + 8), "and it is the one we planted");
});

test("maxRegions truncates loudly, keeps the largest, and still totals honestly", () => {
  const a = paper(300, 300);
  const b = paper(300, 300);
  let total = 0;
  // 45px pitch — comfortably clear of the 20px merge gap, so these stay 36.
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 6; j++) {
      const size = i === 0 && j === 0 ? 12 : 4; // one obviously biggest change
      box(b, 10 + i * 45, 10 + j * 45, size, size);
      total += size * size;
    }
  }
  const all = diffRasters(a, b, { minPixels: 1 });
  assert.equal(all.regions.length, 36);
  assert.equal(all.truncated, false);

  const capped = diffRasters(a, b, { minPixels: 1, maxRegions: 5 });
  assert.equal(capped.regions.length, 5);
  assert.equal(capped.truncated, true);
  assert.equal(capped.droppedRegions, 31);
  assert.equal(capped.addedPixels, total, "the total counts what was FOUND, not what was kept");
  assert.ok(capped.regions.some((r) => covers(r, 12, 12)), "the largest change is kept");
});

test("a shorter second page shows its missing strip as removed", () => {
  const a = baseSheet();
  const b: Gray = {
    data: a.data.slice(0, 200 * 120),
    width: 200,
    height: 120,
  };
  const r = diffRasters(a, b, { maxShift: 0 });
  assert.ok(r.removedPixels > 0, "content past the short page's end is missing, not ignored");
  assert.ok(
    r.regions.some((x) => x.y >= 120 && x.kind === "removed"),
    "the region sits below where the second page ends",
  );
});

test("regions come back in reading order down the sheet", () => {
  const a = paper(200, 200);
  const b = paper(200, 200);
  box(b, 150, 20, 10, 10);
  box(b, 20, 20, 10, 10);
  box(b, 80, 160, 10, 10);

  const r = diffRasters(a, b, { minPixels: 1 });
  assert.equal(r.regions.length, 3);
  assert.ok(covers(r.regions[0], 25, 25), "top-left first");
  assert.ok(covers(r.regions[1], 155, 25), "then its neighbour to the right");
  assert.ok(covers(r.regions[2], 85, 165), "then down the sheet");
});
