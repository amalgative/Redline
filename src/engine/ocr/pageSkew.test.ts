import assert from "node:assert/strict";
import test from "node:test";
import { describeSkew, SQUARE_ENOUGH_DEG, worthCorrecting, type PageSkew } from "./pageSkew.ts";

/**
 * ⚠⚠ **THE DISTINCTION THIS FILE EXISTS FOR: `null` IS NOT ZERO.**
 *
 * "This page has no skew" and "we could not look at this page" are different
 * facts. A reporter that showed 0.0° for the second would be quoting a
 * measurement nobody took — and on a scanned set, the page that failed to
 * rasterize is exactly the one somebody needs to know about.
 */

const p = (page: number, angle: number | null): PageSkew => ({ page, angle });

test("⚠⚠ an unmeasured page is not a square page", () => {
  assert.equal(worthCorrecting(null), false, "null must not read as worth correcting…");
  assert.match(describeSkew([p(0, null)]), /None of these pages could be measured/, "…nor be reported as square");
  assert.doesNotMatch(describeSkew([p(0, null)]), /0\.0°/, "and no number may be quoted for it");
});

/**
 * ⚠ A REPORTING threshold, not a detection one. `calculateSkewAngle` steps at
 * 0.1° so it always returns something; quoting 0.1° for a straight sheet invites
 * a correction that resamples the image for nothing, and §H4a's own gate asks
 * only for 0.2°.
 */
test("⚠ under the reporting threshold the sheet is called square, not quoted", () => {
  assert.equal(worthCorrecting(0.1), false);
  assert.equal(worthCorrecting(-0.1), false);
  assert.equal(worthCorrecting(SQUARE_ENOUGH_DEG), true, "at the threshold it counts");
  assert.match(describeSkew([p(0, 0.1), p(1, -0.05)]), /square within 0\.2°/);
});

test("⚠ skew is reported in BOTH directions — a counter-clockwise scan is still skewed", () => {
  assert.equal(worthCorrecting(-1.4), true);
  assert.match(describeSkew([p(0, -1.4)]), /-1\.4°/);
});

/**
 * ⚠⚠ **THE WORST PAGE IS NAMED, WITH ITS NUMBER.** "Some pages are skewed"
 * sends somebody through 21 sheets looking for the one that is — and the number
 * shown is 1-BASED, because that is what is printed on the sheet and in the
 * page rail.
 */
test("⚠⚠ the worst page is named, one-based", () => {
  const s = describeSkew([p(0, 0.3), p(4, -2.7), p(9, 1.1)]);
  assert.match(s, /page 5\b/, `the 0-based index 4 must be shown as page 5: ${s}`);
  assert.match(s, /-2\.7°/, "and it is the LARGEST magnitude, sign included");
  assert.match(s, /3 of 3/);
});

test("a mixed set counts only the pages worth correcting", () => {
  const s = describeSkew([p(0, 0.05), p(1, 1.9), p(2, 0.0)]);
  assert.match(s, /1 of 3/, s);
});

/** ⚠ Singular and plural both read correctly — a report that says "1 pages" is
 *  one a reader stops trusting for the numbers too. */
test("⚠ one page reads as one page", () => {
  assert.match(describeSkew([p(0, 0.0)]), /All 1 page is square/);
  assert.match(describeSkew([p(0, 3.0)]), /1 of 1 page is skewed/);
});

/**
 * ⚠ An unreadable page alongside readable ones is reported BESIDE the answer,
 * not instead of it. Dropping it silently would make a 21-sheet set report on 20
 * and say nothing about the 21st.
 */
test("⚠ unmeasured pages are counted beside the measured ones, never dropped", () => {
  const s = describeSkew([p(0, 1.5), p(1, null), p(2, null)]);
  assert.match(s, /1 of 1 page is skewed/);
  assert.match(s, /2 pages could not be measured/, s);
});

test("nothing measurable at all says so plainly", () => {
  assert.match(describeSkew([p(0, null), p(1, null)]), /None of these pages could be measured/);
});
