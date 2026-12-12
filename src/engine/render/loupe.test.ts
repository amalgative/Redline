import { test } from "node:test";
import assert from "node:assert/strict";
import { LOUPE_FACTOR, LOUPE_SIZE_PX, loupeRegion, loupeRenderScale } from "./loupe.ts";

const PAGE = { width: 612, height: 792 };

/** The span the lens covers at a given view scale, from the definition. */
const span = (viewScale: number, factor = LOUPE_FACTOR) =>
  LOUPE_SIZE_PX / (viewScale * factor);

test("the region is centred on the cursor away from the edges", () => {
  const r = loupeRegion(300, 400, 1, PAGE);
  assert.equal(r.clamped, false);
  assert.equal(r.x + r.w / 2, 300);
  assert.equal(r.y + r.h / 2, 400);
});

test("⚠⚠ near an edge the region SHIFTS — its size does NOT change", () => {
  const mid = loupeRegion(300, 400, 1, PAGE);
  const corner = loupeRegion(0, 0, 1, PAGE);
  /**
   * ⚠⚠ **BOTH CORNERS, AND THE FAR ONE IS THE LOAD-BEARING HALF.** This test
   * originally checked only (0,0), and a mutation that clamps by SHRINKING
   * SURVIVED it: at the origin the clamp is a bare `max(…, 0)`, so the width is
   * never touched and the defect cannot show. Predicted to kill this test, it
   * killed only the far-corner one — the miss was the test's, not the
   * mutation's. *The one corner where the bug does not appear is the corner it
   * was written against.*
   */
  const far = loupeRegion(PAGE.width, PAGE.height, 1, PAGE);
  assert.equal(far.w, mid.w, "the region narrowed at the FAR edge — the factor is no longer constant");
  assert.equal(far.h, mid.h, "the region shortened at the far edge");
  /**
   * ⚠ This is the whole correctness argument. Clamping by NARROWING would keep
   * the lens full of pixels and quietly change the magnification — the sheet
   * drawn at one factor in the middle and another in the corner, which looks
   * like nothing and is measurable only by the ratio the feature exists to
   * provide. Asserting the SIZE is unchanged is what catches that; asserting
   * the region is "inside the page" would pass over a shrunk one.
   */
  assert.equal(corner.w, mid.w, "the region narrowed at the edge — the factor is no longer constant");
  assert.equal(corner.h, mid.h, "the region shortened at the edge");
  assert.equal(corner.x, 0, "and it is flush with the edge");
  assert.equal(corner.y, 0);
  assert.equal(corner.clamped, true, "…and it reports that it was clamped");
});

test("the far corner is shifted back INSIDE the page, still without shrinking", () => {
  const r = loupeRegion(PAGE.width, PAGE.height, 1, PAGE);
  assert.equal(r.w, span(1));
  assert.equal(r.x + r.w, PAGE.width, "the region runs to the page edge and no further");
  assert.equal(r.y + r.h, PAGE.height);
});

test("a higher view scale magnifies MORE of the screen from LESS of the page", () => {
  // ⚠ Inverse by definition: the lens is a fixed number of screen pixels, so at
  // deeper zoom the same pixels cover fewer points.
  const near = loupeRegion(300, 400, 4, PAGE);
  const far = loupeRegion(300, 400, 1, PAGE);
  assert.ok(near.w < far.w, "zooming in did not narrow the magnified region");
  assert.equal(near.w, span(4));
});

test("⚠ the render scale is viewScale × factor, not the factor alone", () => {
  /**
   * Passing the factor by itself renders at 4 px per point whatever the user is
   * doing, so the lens would magnify at deep zoom and SHRINK the sheet at
   * fit-to-width. Asserting against `LOUPE_FACTOR` rather than 4 keeps this true
   * if the factor is retuned.
   */
  assert.equal(loupeRenderScale(1), LOUPE_FACTOR);
  assert.equal(loupeRenderScale(2.5), 2.5 * LOUPE_FACTOR);
  assert.notEqual(loupeRenderScale(2.5), LOUPE_FACTOR, "the view's own scale was dropped");
});

test("a page smaller than the lens footprint is capped at the page and says so", () => {
  const tiny = { width: 20, height: 20 };
  const r = loupeRegion(10, 10, 1, tiny);
  assert.equal(r.w, 20);
  assert.equal(r.h, 20);
  assert.equal(r.x, 0);
  assert.equal(r.clamped, true, "the one case where size cannot be preserved must be reported");
});

test("the factor is a parameter, so the probe's oracle survives a retune", () => {
  // ⚠ Not a literal 4 anywhere: a probe pinned to 4 would need editing to make a
  // product change pass, and an oracle you edit to pass is not an oracle.
  const two = loupeRegion(300, 400, 1, PAGE, 2);
  const four = loupeRegion(300, 400, 1, PAGE, 4);
  assert.equal(two.w, four.w * 2, "halving the factor must double the magnified span");
});
