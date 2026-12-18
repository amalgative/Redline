import { test } from "node:test";
import assert from "node:assert/strict";
import { composeVisualDiffRgba, planSlipSheetPairs } from "./slipSheetPreview.ts";

test("planSlipSheetPairs matches sheets by label first and falls back cleanly", () => {
  const plan = planSlipSheetPairs(
    ["G-001", "A-101", "M-101"],
    3,
    ["M-101", "A-201"],
    2,
    true,
  );
  assert.equal(plan.pairs.length, 2);
  assert.deepEqual(plan.pairs[0], {
    curPage: 2,
    curLabel: "M-101",
    newPage: 0,
    newLabel: "M-101",
    matchedBy: "label",
  });
  assert.deepEqual(plan.pairs[1], {
    curPage: 1,
    curLabel: "A-101",
    newPage: 1,
    newLabel: "A-201",
    matchedBy: "index",
  });
  assert.equal(plan.untouchedCurPages, 1);
  assert.equal(plan.unmatchedNewPages, 0);
});

test("composeVisualDiffRgba renders overlay and sideBySide diffs without mutating buffers", () => {
  const makeBlank = (w: number, h: number) => new Float32Array(w * h).fill(255);
  const oldData = makeBlank(10, 10);
  const newData = makeBlank(10, 10);
  oldData[12] = 0; // removed pixel
  newData[24] = 0; // added pixel
  oldData[35] = 0;
  newData[35] = 0; // unchanged pixel

  const overlay = composeVisualDiffRgba(
    { width: 10, height: 10, data: oldData },
    { width: 10, height: 10, data: newData },
    { mode: "overlay" },
  );
  assert.equal(overlay.width, 10);
  assert.equal(overlay.height, 10);
  assert.equal(overlay.removedPixels, 1);
  assert.equal(overlay.addedPixels, 1);
  assert.equal(overlay.unchangedPixels, 1);
  assert.equal(overlay.rgba[12 * 4], 217); // red for removed
  assert.equal(overlay.rgba[24 * 4 + 2], 217); // blue for added

  const side = composeVisualDiffRgba(
    { width: 10, height: 10, data: oldData },
    { width: 10, height: 10, data: newData },
    { mode: "sideBySide" },
  );
  assert.equal(side.width, 28); // 10 + 8 gap + 10
  assert.equal(side.addedPixels, 1);
  assert.equal(side.removedPixels, 1);
  // Original buffers untouched
  assert.equal(oldData[12], 0);
  assert.equal(newData[24], 0);
});

test("composeVisualDiffRgba autoAlign compensates small sheet drift before diffing", () => {
  const w = 64;
  const h = 64;
  const oldData = new Float32Array(w * h).fill(255);
  const newData = new Float32Array(w * h).fill(255);
  // Draw an identical 8x8 ink block shifted by (+4, +4) in newData
  for (let y = 20; y < 28; y++) {
    for (let x = 20; x < 28; x++) oldData[y * w + x] = 0;
  }
  for (let y = 24; y < 32; y++) {
    for (let x = 24; x < 32; x++) newData[y * w + x] = 0;
  }
  const unaligned = composeVisualDiffRgba({ width: w, height: h, data: oldData }, { width: w, height: h, data: newData }, { maxDim: 64 });
  assert.ok(unaligned.changedPct > 20, "without autoAlign a 4px shift registers large diff");
  const aligned = composeVisualDiffRgba(
    { width: w, height: h, data: oldData },
    { width: w, height: h, data: newData },
    { maxDim: 64, autoAlign: true, maxShift: 12 },
  );
  assert.deepEqual(aligned.offset, { dx: 4, dy: 4 });
  assert.equal(aligned.changedPct, 0);
});
