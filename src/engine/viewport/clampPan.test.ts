/**
 * `clampPan` — the end stop a scroll has and a pan does not.
 *
 * ⚠⚠ These exist because the DEFECT was invisible to every test in the repo and
 * to every canvas probe. `pan` is three lines of addition and was correct as
 * written; nothing was wrong with it in isolation. What was wrong is that C6
 * made the wheel the way a person scrolls a column, and a column's scroll has
 * ends. Measured on the 21-sheet architectural set: twelve notches → 100% of the
 * raster canvas transparent, and still 100% after +10 s, after more notches, and
 * after scrolling all the way back. Only Fit page recovered it.
 *
 * ⚠ Rule 22's shape again — the feature was covered along a path that is not the
 * way a person uses it. `probe-continuous.mjs` scrolls the column and asserts
 * what lands on screen, but it never scrolls PAST the last sheet, so the state
 * was outside every check.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { clampPan, type ViewportState } from "./ViewportTransform";

const vp = (offsetX: number, offsetY: number, scale = 1): ViewportState => ({ offsetX, offsetY, scale });

/** A column taller than the window: 800×4000 pt of paper in an 800×600 window. */
const TALL = { width: 800, height: 4000 };
const WINDOW = { width: 800, height: 600 };

test("a column taller than the window cannot scroll past its TOP", () => {
  // Scrolling up past the first sheet is the half that traps people on the way
  // back: they overshoot the top trying to undo an overshoot of the bottom.
  assert.equal(clampPan(vp(0, 500), TALL, WINDOW).offsetY, 0);
  assert.equal(clampPan(vp(0, 1), TALL, WINDOW).offsetY, 0);
});

test("…and cannot scroll past its BOTTOM", () => {
  // The last sheet's bottom edge lands on the window's bottom edge: 600 - 4000.
  assert.equal(clampPan(vp(0, -99_999), TALL, WINDOW).offsetY, -3400);
  assert.equal(clampPan(vp(0, -3401), TALL, WINDOW).offsetY, -3400);
});

test("⚠ a position INSIDE the band is returned untouched — the clamp is not a snap", () => {
  // The guard that stops this becoming "scrolling always jumps to an end".
  assert.equal(clampPan(vp(0, -1200), TALL, WINDOW).offsetY, -1200);
  assert.equal(clampPan(vp(0, -3400), TALL, WINDOW).offsetY, -3400);
  assert.equal(clampPan(vp(0, 0), TALL, WINDOW).offsetY, 0);
});

test("⚠⚠ the band is measured in SCREEN px, so zoom moves it", () => {
  /**
   * `content` is in points and the offset is in screen px, so the span is
   * `content × scale`. A clamp that forgot the scale would be correct at 100%
   * and wrong at every other zoom — and the app opens at fit, which is never
   * 100% on a drawing sheet. At 0.25 the column is 1000 px tall in a 600 px
   * window, so the bottom stop is 600 - 1000.
   */
  assert.equal(clampPan(vp(0, -99_999, 0.25), TALL, WINDOW).offsetY, -400);
  // …and at 2× the same column is 8000 px tall, so it is much further.
  assert.equal(clampPan(vp(0, -99_999, 2), TALL, WINDOW).offsetY, -7400);
});

test("⚠⚠ content SMALLER than the window may sit anywhere in it but may not leave", () => {
  /**
   * The case a naive `[view − span, 0]` band gets backwards: with `span < view`
   * that interval is empty (its low bound exceeds its high one) and every offset
   * would be forced to a single value, so a short document could not be nudged
   * at all — or, with the bounds applied in order, would be pinned off-screen.
   */
  const SHORT = { width: 800, height: 300 }; // 300 pt of paper in a 600 px window
  assert.equal(clampPan(vp(0, 0), SHORT, WINDOW).offsetY, 0);
  assert.equal(clampPan(vp(0, 150), SHORT, WINDOW).offsetY, 150, "may sit part-way down the window");
  assert.equal(clampPan(vp(0, 300), SHORT, WINDOW).offsetY, 300, "…as far as the bottom of the window");
  assert.equal(clampPan(vp(0, 900), SHORT, WINDOW).offsetY, 300, "…but not past it");
  assert.equal(clampPan(vp(0, -50), SHORT, WINDOW).offsetY, 0, "…and not off the top");
});

test("both axes are clamped — a sideways trackpad flick has the same failure", () => {
  // `deltaX` reaches `pan` too, and a wide sheet run off the side is the same
  // empty window as one run off the bottom.
  const WIDE = { width: 3000, height: 4000 };
  assert.deepEqual(clampPan(vp(500, 500), WIDE, WINDOW), vp(0, 0));
  const far = clampPan(vp(-99_999, -99_999), WIDE, WINDOW);
  assert.equal(far.offsetX, 800 - 3000);
  assert.equal(far.offsetY, 600 - 4000);
});

test("scale is carried through untouched — this clamps position, not zoom", () => {
  assert.equal(clampPan(vp(0, -99_999, 3.5), TALL, WINDOW).scale, 3.5);
});
