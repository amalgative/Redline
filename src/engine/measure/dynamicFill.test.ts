import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FILL_OPTIONS,
  dilateMask,
  dynamicFill,
  floodFill,
  outsetRing,
  ringArea2,
  simplifyRing,
  traceBoundary,
} from "./dynamicFill.ts";
import type { Gray } from "../search/visualMatch.ts";
import type { Point } from "../scene/markup.ts";

/** White paper. */
const paper = (w: number, h: number): Gray => ({
  data: new Float32Array(w * h).fill(255),
  width: w,
  height: h,
});

/** Draw a black rectangle outline `t` pixels thick — a wall. */
function walls(img: Gray, x: number, y: number, w: number, h: number, t = 2): Gray {
  const set = (px: number, py: number) => {
    if (px >= 0 && py >= 0 && px < img.width && py < img.height) img.data[py * img.width + px] = 0;
  };
  for (let i = 0; i < t; i++) {
    for (let px = x; px < x + w; px++) { set(px, y + i); set(px, y + h - 1 - i); }
    for (let py = y; py < y + h; py++) { set(x + i, py); set(x + w - 1 - i, py); }
  }
  return img;
}

/** Erase a run of pixels — a doorway. */
function gap(img: Gray, x: number, y: number, w: number, h: number): Gray {
  for (let py = y; py < y + h; py++)
    for (let px = x; px < x + w; px++)
      if (px >= 0 && py >= 0 && px < img.width && py < img.height) img.data[py * img.width + px] = 255;
  return img;
}

const bbox = (pts: Point[]) => ({
  minX: Math.min(...pts.map((p) => p.x)),
  maxX: Math.max(...pts.map((p) => p.x)),
  minY: Math.min(...pts.map((p) => p.y)),
  maxY: Math.max(...pts.map((p) => p.y)),
});

const mask = (w: number, h: number, cells: [number, number][]) => {
  const m = new Uint8Array(w * h);
  for (const [x, y] of cells) m[y * w + x] = 1;
  return m;
};

// ── primitives ──────────────────────────────────────────────────────────────

test("dilateMask grows by the Chebyshev radius", () => {
  const m = mask(7, 7, [[3, 3]]);
  const d = dilateMask(m, 7, 7, 1);
  assert.equal([...d].reduce((a, b) => a + b, 0), 9);
});

test("floodFill fills an enclosed room and stops at the walls", () => {
  const img = walls(paper(60, 60), 10, 10, 40, 40, 2);
  const ink = new Uint8Array(60 * 60);
  for (let i = 0; i < ink.length; i++) ink[i] = img.data[i] < 200 ? 1 : 0;
  const { pixels, hitLimit } = floodFill(ink, 60, 60, { x: 30, y: 30 }, 60 * 60);
  assert.equal(hitLimit, false);
  // Interior of a 40×40 room with 2px walls is 36×36.
  assert.equal(pixels, 36 * 36);
});

test("⚠ the fill is 4-connected — it must NOT squeeze through a diagonal gap", () => {
  // Two ink pixels meeting corner-to-corner is exactly what an antialiased 45°
  // wall produces. An 8-connected fill escapes through it and returns the whole
  // sheet, on precisely the drawings that look fine.
  const w = 9;
  const h = 9;
  const ink = new Uint8Array(w * h);
  // A vertical wall down the middle with a single diagonal pinch at y=4.
  for (let y = 0; y < h; y++) ink[y * w + 4] = 1;
  ink[4 * w + 4] = 0; // open the wall...
  ink[3 * w + 3] = 1; // ...but pinch it diagonally
  ink[5 * w + 5] = 1;
  ink[4 * w + 3] = 1;
  ink[4 * w + 5] = 1;
  const { pixels } = floodFill(ink, w, h, { x: 1, y: 1 }, w * h);
  assert.ok(pixels < w * h * 0.6, `fill leaked to ${pixels}px of ${w * h}`);
});

test("floodFill reports hitting its limit rather than returning a huge region", () => {
  const ink = new Uint8Array(50 * 50); // no walls at all
  const { hitLimit } = floodFill(ink, 50, 50, { x: 25, y: 25 }, 100);
  assert.equal(hitLimit, true);
});

test("floodFill on an ink pixel fills nothing", () => {
  const ink = new Uint8Array(10 * 10).fill(1);
  assert.equal(floodFill(ink, 10, 10, { x: 5, y: 5 }, 100).pixels, 0);
});

test("traceBoundary walks the outline of a filled block", () => {
  const cells: [number, number][] = [];
  for (let y = 3; y < 8; y++) for (let x = 3; x < 8; x++) cells.push([x, y]);
  const ring = traceBoundary(mask(12, 12, cells), 12, 12);
  assert.ok(ring.length >= 8, `ring too short: ${ring.length}`);
  const b = bbox(ring);
  assert.deepEqual([b.minX, b.maxX, b.minY, b.maxY], [3, 7, 3, 7]);
});

test("traceBoundary on an empty mask returns nothing rather than hanging", () => {
  assert.deepEqual(traceBoundary(new Uint8Array(16), 4, 4), []);
});

test("simplifyRing collapses a staircase to its corners", () => {
  // The traced boundary of a square is ~4n points; a takeoff markup needs 4.
  const cells: [number, number][] = [];
  for (let y = 5; y < 45; y++) for (let x = 5; x < 45; x++) cells.push([x, y]);
  const ring = traceBoundary(mask(50, 50, cells), 50, 50);
  assert.ok(ring.length > 100, `expected a raw staircase, got ${ring.length}`);
  const simple = simplifyRing(ring, 1.5);
  assert.ok(simple.length >= 3 && simple.length <= 8, `expected ~4 corners, got ${simple.length}`);
  const b = bbox(simple);
  // Corners survive: the shape must not shrink.
  assert.ok(b.minX <= 6 && b.minY <= 6 && b.maxX >= 43 && b.maxY >= 43, JSON.stringify(b));
});

test("simplifyRing never collapses a ring below a triangle", () => {
  const ring = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];
  // A tolerance larger than the shape would flatten it entirely if unguarded.
  assert.ok(simplifyRing(ring, 100).length >= 3);
});

test("outsetRing grows the ring, whichever way it winds", () => {
  const cw = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];
  const ccw = [...cw].reverse();
  for (const [name, ring] of [["cw", cw], ["ccw", ccw]] as const) {
    const grown = outsetRing(ring as Point[], 2);
    const b = bbox(grown);
    assert.ok(b.minX < 0 && b.minY < 0 && b.maxX > 10 && b.maxY > 10, `${name}: ${JSON.stringify(b)}`);
    assert.ok(
      Math.abs(ringArea2(grown)) > Math.abs(ringArea2(ring as Point[])),
      `${name} must grow, not shrink`,
    );
  }
});

// ── the whole operation ─────────────────────────────────────────────────────

test("a click inside a room returns a polygon that hugs the room", () => {
  const img = walls(paper(120, 120), 20, 20, 80, 60, 2);
  const r = dynamicFill(img, { x: 60, y: 50 });
  assert.equal(r.failure, null);
  const poly = r.polygon as Point[];
  assert.ok(poly.length >= 3 && poly.length <= 10, `expected a few corners, got ${poly.length}`);
  const b = bbox(poly);
  // The room's inner face is 22..97 × 22..77; allow the gapClose/outset play.
  assert.ok(Math.abs(b.minX - 22) <= 4, `minX ${b.minX}`);
  assert.ok(Math.abs(b.maxX - 97) <= 4, `maxX ${b.maxX}`);
  assert.ok(Math.abs(b.minY - 22) <= 4, `minY ${b.minY}`);
  assert.ok(Math.abs(b.maxY - 77) <= 4, `maxY ${b.maxY}`);
});

test("⚠ outset cancels gapClose's shrinkage — without it every fill under-reads", () => {
  const img = walls(paper(120, 120), 20, 20, 80, 60, 2);
  const withOutset = dynamicFill(img, { x: 60, y: 50 }, { gapClose: 3, outset: 3 });
  const without = dynamicFill(img, { x: 60, y: 50 }, { gapClose: 3, outset: 0 });
  const a = Math.abs(ringArea2(withOutset.polygon as Point[]));
  const b = Math.abs(ringArea2(without.polygon as Point[]));
  assert.ok(a > b, "the compensated fill must measure larger");
  // The true interior is 76×56 = 4256 → 8512 for area×2.
  assert.ok(Math.abs(a / 2 - 4256) < Math.abs(b / 2 - 4256), "and must be closer to the truth");
});

test("clicking a wall says so, instead of silently doing nothing", () => {
  const img = walls(paper(80, 80), 10, 10, 60, 60, 3);
  const r = dynamicFill(img, { x: 11, y: 11 });
  assert.equal(r.failure, "seed-on-ink");
  assert.equal(r.polygon, null);
});

test("⚠ a doorway makes the fill LEAK, and that is reported, not measured", () => {
  // The dangerous failure: a leak returns the whole sheet, and its area is a
  // plausible number. Nothing catches it unless the fill refuses.
  const img = walls(paper(120, 120), 20, 20, 80, 60, 2);
  gap(img, 20, 45, 2, 12); // a doorway through the left wall
  const r = dynamicFill(img, { x: 60, y: 50 }, { gapClose: 0 });
  assert.equal(r.failure, "leaked");
  assert.equal(r.polygon, null);
});

test("gapClose seals that doorway and the fill succeeds", () => {
  const img = walls(paper(120, 120), 20, 20, 80, 60, 2);
  gap(img, 20, 45, 2, 12);
  const r = dynamicFill(img, { x: 60, y: 50 }, { gapClose: 7 });
  assert.equal(r.failure, null, "a 12px doorway should close at gapClose 7");
  assert.ok((r.polygon as Point[]).length >= 3);
});

test("a click on blank paper leaks rather than returning the page as a room", () => {
  const r = dynamicFill(paper(100, 100), { x: 50, y: 50 });
  assert.equal(r.failure, "leaked");
});

test("a speck is refused as too small", () => {
  const img = walls(paper(80, 80), 30, 30, 8, 8, 1);
  const r = dynamicFill(img, { x: 34, y: 34 }, { gapClose: 0, minPixels: 64 });
  assert.equal(r.failure, "too-small");
});

test("a seed off the page is refused by name", () => {
  assert.equal(dynamicFill(paper(40, 40), { x: 100, y: 5 }).failure, "out-of-bounds");
  assert.equal(dynamicFill(paper(40, 40), { x: -1, y: 5 }).failure, "out-of-bounds");
});

test("the pixel count is the filled area, and survives a failure for reporting", () => {
  const img = walls(paper(120, 120), 20, 20, 80, 60, 2);
  const ok = dynamicFill(img, { x: 60, y: 50 }, { gapClose: 0, outset: 0 });
  assert.equal(ok.pixels, 76 * 56);
  const leak = dynamicFill(paper(100, 100), { x: 50, y: 50 });
  assert.ok(leak.pixels > 0, "a leak still reports how far it got");
});

test("defaults are the documented ones", () => {
  assert.equal(DEFAULT_FILL_OPTIONS.gapClose, DEFAULT_FILL_OPTIONS.outset,
    "outset defaults to matching gapClose, or every fill under-reads");
});

test("⚠ a RAISED gapClose carries outset with it — the under-read this would cause is silent", () => {
  // The defect Gap Close would have shipped: `{ ...DEFAULTS, ...options }` left
  // outset at 2 while gapClose went to 6, so the walls thickened inward by 6 and
  // the boundary was pushed back out by only 2. The area comes back short by the
  // difference all the way round, and nothing about it looks wrong.
  const img = walls(paper(120, 120), 20, 20, 80, 60, 2);
  const tracked = dynamicFill(img, { x: 60, y: 50 }, { gapClose: 6 });
  const stranded = dynamicFill(img, { x: 60, y: 50 }, { gapClose: 6, outset: 2 });
  assert.equal(tracked.failure, null);
  assert.equal(stranded.failure, null);

  // The truth is the room's inner face: 76 × 56 (ringArea2 returns twice the area).
  const truth = 76 * 56;
  const a = Math.abs(ringArea2(tracked.polygon as Point[])) / 2;
  const b = Math.abs(ringArea2(stranded.polygon as Point[])) / 2;
  assert.ok(a > b, `tracking outset must measure larger (${a} vs ${b})`);
  assert.ok(
    Math.abs(a - truth) < Math.abs(b - truth),
    `and closer to the true ${truth} (tracked ${a}, stranded ${b})`,
  );
});

test("an EXPLICIT outset still wins, including a deliberate zero", () => {
  // Tracking must not become an override the caller cannot escape — the
  // "without it every fill under-reads" test above depends on being able to ask
  // for 0, and `0` is falsy, so only `undefined` may trigger the default.
  const img = walls(paper(120, 120), 20, 20, 80, 60, 2);
  const bare = dynamicFill(img, { x: 60, y: 50 }, { gapClose: 6, outset: 0 });
  const tracked = dynamicFill(img, { x: 60, y: 50 }, { gapClose: 6 });
  assert.ok(
    Math.abs(ringArea2(bare.polygon as Point[])) < Math.abs(ringArea2(tracked.polygon as Point[])),
    "outset: 0 must stay 0 rather than being replaced by gapClose",
  );
});
