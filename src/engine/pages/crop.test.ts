import { test } from "node:test";
import assert from "node:assert/strict";
import { cropOffset, cropRegion, croppedSize, MIN_CROP, normalizeCrop } from "./crop.ts";

/**
 * Crop geometry.
 *
 * Every expectation here is derived by hand from a page whose corners are easy
 * to reason about, because the failure mode of this maths is a cropped view that
 * looks plausible and is wrong — the sort of bug that survives a casual look and
 * only shows up as "the crop is off" much later.
 *
 * The page is 100 wide × 200 tall throughout, with the crop a 10×20 rectangle in
 * its TOP-LEFT corner (canonical Y-up, so y runs 180…200).
 */

const PAGE_W = 100;
const PAGE_H = 200;
/** Top-left 10×20 patch of the page. */
const TOP_LEFT = { x0: 0, y0: 180, x1: 10, y1: 200 };

test("unrotated: a Y-up crop becomes a top-down region", () => {
  // Y-up top edge (200) is top-down 0; the patch is flush to the top-left.
  assert.deepEqual(cropRegion(TOP_LEFT, PAGE_W, PAGE_H, 0), { x: 0, y: 0, w: 10, h: 20 });
});

test("90° clockwise: the top-left corner moves to the TOP-RIGHT", () => {
  // The display becomes 200×100. The patch keeps its area but swaps its sides,
  // and sits flush against the right edge: 200 − 0 − 20 = 180.
  assert.deepEqual(cropRegion(TOP_LEFT, PAGE_W, PAGE_H, 90), { x: 180, y: 0, w: 20, h: 10 });
});

test("180°: the top-left corner moves to the BOTTOM-RIGHT", () => {
  assert.deepEqual(cropRegion(TOP_LEFT, PAGE_W, PAGE_H, 180), { x: 90, y: 180, w: 10, h: 20 });
});

test("270°: the top-left corner moves to the BOTTOM-LEFT", () => {
  assert.deepEqual(cropRegion(TOP_LEFT, PAGE_W, PAGE_H, 270), { x: 0, y: 90, w: 20, h: 10 });
});

test("a full-page crop is the whole page at every rotation", () => {
  // The identity case: cropping to the page itself must not move or resize it,
  // or a "crop" that changes nothing would still shift the view.
  const all = { x0: 0, y0: 0, x1: PAGE_W, y1: PAGE_H };
  assert.deepEqual(cropRegion(all, PAGE_W, PAGE_H, 0), { x: 0, y: 0, w: 100, h: 200 });
  assert.deepEqual(cropRegion(all, PAGE_W, PAGE_H, 90), { x: 0, y: 0, w: 200, h: 100 });
  assert.deepEqual(cropRegion(all, PAGE_W, PAGE_H, 180), { x: 0, y: 0, w: 100, h: 200 });
  assert.deepEqual(cropRegion(all, PAGE_W, PAGE_H, 270), { x: 0, y: 0, w: 200, h: 100 });
});

test("a region always stays inside the rotated page", () => {
  // Property check over the four rotations and a few crops: nothing may fall
  // outside the sheet, which is what a sign error would produce.
  const crops = [
    TOP_LEFT,
    { x0: 90, y0: 0, x1: 100, y1: 20 }, // bottom-right
    { x0: 40, y0: 80, x1: 60, y1: 120 }, // middle
  ];
  for (const rotate of [0, 90, 180, 270] as const) {
    const swap = rotate === 90 || rotate === 270;
    const dispW = swap ? PAGE_H : PAGE_W;
    const dispH = swap ? PAGE_W : PAGE_H;
    for (const c of crops) {
      const r = cropRegion(c, PAGE_W, PAGE_H, rotate);
      assert.ok(r.x >= -0.001, `x ${r.x} @${rotate}`);
      assert.ok(r.y >= -0.001, `y ${r.y} @${rotate}`);
      assert.ok(r.x + r.w <= dispW + 0.001, `right ${r.x + r.w} > ${dispW} @${rotate}`);
      assert.ok(r.y + r.h <= dispH + 0.001, `bottom ${r.y + r.h} > ${dispH} @${rotate}`);
    }
  }
});

test("the displayed size of a cropped page swaps on a quarter turn", () => {
  assert.deepEqual(croppedSize(TOP_LEFT, 0), { width: 10, height: 20 });
  assert.deepEqual(croppedSize(TOP_LEFT, 90), { width: 20, height: 10 });
  assert.deepEqual(croppedSize(TOP_LEFT, 180), { width: 10, height: 20 });
  assert.deepEqual(croppedSize(TOP_LEFT, 270), { width: 20, height: 10 });
});

test("croppedSize agrees with the region actually rendered", () => {
  // These two are read by different callers (layout vs raster). If they ever
  // disagree the page renders at one size and lays out at another.
  for (const rotate of [0, 90, 180, 270] as const) {
    const s = croppedSize(TOP_LEFT, rotate);
    const r = cropRegion(TOP_LEFT, PAGE_W, PAGE_H, rotate);
    assert.deepEqual({ width: r.w, height: r.h }, s, `rotation ${rotate}`);
  }
});

test("a backwards drag still crops", () => {
  const c = normalizeCrop({ x0: 60, y0: 120, x1: 20, y1: 40 }, PAGE_W, PAGE_H);
  assert.deepEqual(c, { x0: 20, y0: 40, x1: 60, y1: 120 });
});

test("a crop is clamped to the page", () => {
  const c = normalizeCrop({ x0: -50, y0: -50, x1: 500, y1: 500 }, PAGE_W, PAGE_H);
  assert.deepEqual(c, { x0: 0, y0: 0, x1: PAGE_W, y1: PAGE_H });
});

test("a crop too small to be usable is refused, not clamped to a sliver", () => {
  assert.equal(normalizeCrop({ x0: 10, y0: 10, x1: 10 + MIN_CROP - 1, y1: 90 }, PAGE_W, PAGE_H), null);
  assert.equal(normalizeCrop({ x0: 10, y0: 10, x1: 90, y1: 10 + MIN_CROP - 1 }, PAGE_W, PAGE_H), null);
  assert.ok(normalizeCrop({ x0: 10, y0: 10, x1: 10 + MIN_CROP, y1: 10 + MIN_CROP }, PAGE_W, PAGE_H));
});

test("markups shift by the NEGATIVE crop origin", () => {
  // Canonical space is anchored at the crop's bottom-left, so a markup that was
  // at the crop's corner must end up at the new origin.
  const crop = { x0: 30, y0: 40, x1: 90, y1: 160 };
  const { dx, dy } = cropOffset(crop);
  assert.deepEqual({ dx, dy }, { dx: -30, dy: -40 });
  const markupAtCropCorner = { x: 30, y: 40 };
  assert.deepEqual(
    { x: markupAtCropCorner.x + dx, y: markupAtCropCorner.y + dy },
    { x: 0, y: 0 },
    "lands on the new origin, not off the page",
  );
});
