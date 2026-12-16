import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutPages } from "./pageLayout.ts";
import { computeScrollbar, offsetYForScrollbarRatio } from "./scrollbar.ts";
import { clampPan } from "./ViewportTransform.ts";

const SIZES = Array.from({ length: 5 }, () => ({ width: 612, height: 792, rotate: 0 as const }));

test("computeScrollbar hides when not continuous or when content fits within the viewport", () => {
  const single = layoutPages(SIZES, { mode: "single", page: 0, spread: 1, coverPage: false });
  assert.equal(computeScrollbar(single, { scale: 1, offsetX: 0, offsetY: 0 }, { width: 800, height: 600 }).visible, false);

  const continuous = layoutPages(SIZES, { mode: "continuous", spread: 1, coverPage: false });
  assert.equal(
    computeScrollbar(continuous, { scale: 0.1, offsetX: 0, offsetY: 0 }, { width: 800, height: 800 }).visible,
    false,
  );
});

test("computeScrollbar enforces min thumb height and round-trips with offsetYForScrollbarRatio + clampPan", () => {
  const layout = layoutPages(SIZES, { mode: "continuous", spread: 1, coverPage: false });
  const surface = { width: 800, height: 600 };
  const vp = { scale: 1.5, offsetX: 0, offsetY: 0 };

  const top = computeScrollbar(layout, vp, surface);
  assert.equal(top.visible, true);
  assert.ok(top.thumbHeight >= 28);
  assert.equal(top.thumbTop, 0);

  for (const ratio of [0, 0.5, 1]) {
    const offsetY = offsetYForScrollbarRatio(layout, vp, surface.height, ratio);
    const clamped = clampPan({ ...vp, offsetY }, layout, surface);
    const m = computeScrollbar(layout, clamped, surface);
    const travel = surface.height - m.thumbHeight;
    assert.ok(Math.abs(m.thumbTop - ratio * travel) < 1e-6);
  }
});
