import test from "node:test";
import assert from "node:assert/strict";
import { computeVirtualWindow } from "./virtualWindow.ts";

test("computeVirtualWindow skips virtualization for empty or below-threshold lists", () => {
  const empty = computeVirtualWindow({
    totalCount: 0,
    scrollTop: 0,
    viewportHeight: 400,
    rowHeight: 26,
  });
  assert.equal(empty.virtualized, false);
  assert.deepEqual(empty.indices, []);

  const small = computeVirtualWindow({
    totalCount: 50,
    scrollTop: 100,
    viewportHeight: 400,
    rowHeight: 26,
    threshold: 120,
  });
  assert.equal(small.virtualized, false);
  assert.equal(small.indices.length, 50);
  assert.equal(small.topSpacerPx, 0);
  assert.equal(small.bottomSpacerPx, 0);
});

test("computeVirtualWindow slices large lists with overscan and accurate spacers", () => {
  const win = computeVirtualWindow({
    totalCount: 1000,
    scrollTop: 2600, // row 100
    viewportHeight: 260, // 10 visible rows
    rowHeight: 26,
    overscan: 5,
    threshold: 120,
  });
  assert.equal(win.virtualized, true);
  assert.equal(win.start, 95);
  assert.equal(win.end, 115);
  assert.equal(win.indices[0], 95);
  assert.equal(win.indices[win.indices.length - 1], 115);
  assert.equal(win.topSpacerPx, 95 * 26);
  assert.equal(win.bottomSpacerPx, (999 - 115) * 26);
});

test("computeVirtualWindow keeps pinned indices outside the viewport mounted in order", () => {
  const win = computeVirtualWindow({
    totalCount: 500,
    scrollTop: 5200, // row 200
    viewportHeight: 260,
    rowHeight: 26,
    overscan: 4,
    threshold: 120,
    pinnedIndices: [450, 202, 10, 10],
  });
  assert.deepEqual(win.pinnedBefore, [10]);
  assert.deepEqual(win.pinnedAfter, [450]);
  assert.ok(win.indices.includes(202));
});
