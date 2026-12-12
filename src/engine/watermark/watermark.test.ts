import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_WATERMARK,
  appliesToPage,
  isEmptyWatermark,
  watermarkOrigin,
  type WatermarkConfig,
} from "./watermark.ts";

/**
 * The watermark's pure geometry.
 *
 * ⚠⚠ **The oracle is WHERE THE TEXT ENDS UP, not what the function returned.**
 * `watermarkOrigin` returns a baseline origin, and asserting the numbers it
 * produced would only re-state the formula — a test that cannot disagree with
 * the code because it is the same arithmetic twice. So every placement test
 * below **rotates the string forward from that origin** and asserts its CENTRE
 * lands on the page centre. That is an independent computation of the property
 * the function exists to deliver.
 */

const cfg = (over: Partial<WatermarkConfig> = {}): WatermarkConfig => ({
  ...DEFAULT_WATERMARK,
  text: "DRAFT",
  ...over,
});

const PAGE = { width: 612, height: 792 };

/**
 * Where the text's visual centre actually lands, given the origin the function
 * chose. The forward transform — deliberately written out rather than imported,
 * because sharing a helper with the implementation is how two instruments come
 * to agree while both are wrong.
 */
function centreOf(
  origin: { x: number; y: number; rotation: number },
  w: number,
  h: number,
): { x: number; y: number } {
  const t = (origin.rotation * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  return {
    x: origin.x + (w / 2) * cos - (h / 2) * sin,
    y: origin.y + (w / 2) * sin + (h / 2) * cos,
  };
}

const near = (a: number, b: number, msg: string) =>
  assert.ok(Math.abs(a - b) < 1e-6, `${msg}: ${a} vs ${b}`);

/* ── placement ────────────────────────────────────────────────────────────── */

test("⚠ a HORIZONTAL mark centres on the page — the case that works either way", () => {
  const c = cfg({ rotation: 0 });
  const o = watermarkOrigin(c, PAGE, 400, 50);
  const mid = centreOf(o, 400, 50);
  near(mid.x, PAGE.width / 2, "x");
  near(mid.y, PAGE.height / 2, "y");
});

test("⚠⚠⚠ a 45° mark centres too — rotation is about the ORIGIN, not the centre", () => {
  /**
   * The defect this exists to prevent: place a rotated string by its unrotated
   * centre offset and it swings off the page, by more the longer the string and
   * the steeper the angle. A horizontal watermark would look perfect and every
   * diagonal one would be wrong.
   */
  const c = cfg({ rotation: 45 });
  const o = watermarkOrigin(c, PAGE, 400, 50);
  const mid = centreOf(o, 400, 50);
  near(mid.x, PAGE.width / 2, "x");
  near(mid.y, PAGE.height / 2, "y");
});

test("⚠⚠ THE CONTROL: the NAIVE placement really does miss, so the correction is load-bearing", () => {
  /**
   * ⚠ Without this, the two tests above pass against an implementation that
   * ignores rotation entirely — they would be asserting something true of any
   * centring function at 0°, and at 45° only because the assertion was written
   * from the same formula. This measures the error the correction removes.
   *
   * Naive: x = cx - w/2, y = cy - h/2, then rotate about that origin.
   */
  const w = 400;
  const h = 50;
  const naive = { x: PAGE.width / 2 - w / 2, y: PAGE.height / 2 - h / 2, rotation: 45 };
  const mid = centreOf(naive, w, h);
  const off = Math.hypot(mid.x - PAGE.width / 2, mid.y - PAGE.height / 2);
  assert.ok(off > 100, `the naive placement should be far off; it was ${off.toFixed(1)}pt`);

  // …and the real one is not.
  const good = centreOf(watermarkOrigin(cfg({ rotation: 45 }), PAGE, w, h), w, h);
  const goodOff = Math.hypot(good.x - PAGE.width / 2, good.y - PAGE.height / 2);
  assert.ok(goodOff < 1e-6, `the corrected placement should be exact; it was ${goodOff}`);
});

test("⚠ every angle centres, including the ones that flip a sign", () => {
  // 90/180/270 are where a cos or sin hits 0 or -1 and an off-by-one-term
  // formula still passes the 45° case.
  for (const rotation of [0, 30, 45, 90, 135, 180, 270, 315, -45]) {
    const o = watermarkOrigin(cfg({ rotation }), PAGE, 380, 60);
    const mid = centreOf(o, 380, 60);
    near(mid.x, PAGE.width / 2, `x at ${rotation}°`);
    near(mid.y, PAGE.height / 2, `y at ${rotation}°`);
  }
});

test("⚠ a landscape page centres on ITS OWN middle, not the portrait one", () => {
  const land = { width: 1224, height: 792 };
  const mid = centreOf(watermarkOrigin(cfg({ rotation: 45 }), land, 400, 50), 400, 50);
  near(mid.x, 612, "x");
  near(mid.y, 396, "y");
});

/* ── emptiness ────────────────────────────────────────────────────────────── */

test("⚠ blank and whitespace-only text are EMPTY — an empty Tj must not reach the stream", () => {
  assert.equal(isEmptyWatermark(null), true);
  assert.equal(isEmptyWatermark(undefined), true);
  assert.equal(isEmptyWatermark(cfg({ text: "" })), true);
  assert.equal(isEmptyWatermark(cfg({ text: "   " })), true);
  assert.equal(isEmptyWatermark(cfg({ text: "DRAFT" })), false);
});

test("⚠ the DEFAULT is empty — a new document must not acquire a watermark by existing", () => {
  assert.equal(isEmptyWatermark(DEFAULT_WATERMARK), true);
});

/* ── page range ───────────────────────────────────────────────────────────── */

test("⚠⚠ absent AND empty ranges both mean EVERY page", () => {
  /**
   * An empty array arriving from a dialog whose range control was cleared must
   * not silently mean "no pages" — that is a watermark the user configured, saw
   * confirmed, and never got.
   */
  assert.equal(appliesToPage(cfg(), 0), true);
  assert.equal(appliesToPage(cfg(), 99), true);
  assert.equal(appliesToPage(cfg({ pages: [] }), 7), true);
});

test("⚠ a range applies to the pages it names and no others", () => {
  const c = cfg({ pages: [0, 2] });
  assert.equal(appliesToPage(c, 0), true);
  assert.equal(appliesToPage(c, 1), false);
  assert.equal(appliesToPage(c, 2), true);
});
