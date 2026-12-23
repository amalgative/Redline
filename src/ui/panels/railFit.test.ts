import { test } from "node:test";
import assert from "node:assert/strict";
import { computeAutoRailLanes, resolveRailColumns } from "./railFit.ts";

test("explicit lane counts override auto calculation", () => {
  const opts = { availPx: 200, groupSizes: [20, 20], buttonPx: 24 };
  assert.equal(resolveRailColumns(1, opts), 1);
  assert.equal(resolveRailColumns(2, opts), 2);
  assert.equal(resolveRailColumns(3, opts), 3);
});

test("auto keeps 1 lane when all Activity Bar clusters fit at 900px viewport height", () => {
  // 27 panels across 5 clusters [7, 7, 6, 4, 3], ~810px available main axis
  const lanes = computeAutoRailLanes({
    availPx: 810,
    groupSizes: [7, 7, 6, 4, 3],
    buttonPx: 24,
  });
  assert.equal(lanes, 1);
});

test("auto wraps Activity Bar to 2 lanes on shorter 720px laptop height", () => {
  const lanes = computeAutoRailLanes({
    availPx: 620,
    groupSizes: [7, 7, 6, 4, 3],
    buttonPx: 24,
  });
  assert.equal(lanes, 2);
});

test("auto wraps full ToolsPanel (~38 tools) to 2 lanes at 900px viewport height", () => {
  const lanes = computeAutoRailLanes({
    availPx: 810,
    groupSizes: [6, 9, 2, 8, 12],
    buttonPx: 24,
  });
  assert.equal(lanes, 2);
});

test("auto wraps to 3 lanes for large/jumbo buttons or very short viewports and never exceeds 3", () => {
  const lanes = computeAutoRailLanes({
    availPx: 300,
    groupSizes: [7, 7, 6, 4, 3],
    buttonPx: 38,
  });
  assert.equal(lanes, 3);
});

test("zero or negative available height or empty groups safely return 1 lane", () => {
  assert.equal(computeAutoRailLanes({ availPx: 0, groupSizes: [10, 10], buttonPx: 24 }), 1);
  assert.equal(computeAutoRailLanes({ availPx: -50, groupSizes: [10], buttonPx: 24 }), 1);
  assert.equal(computeAutoRailLanes({ availPx: 500, groupSizes: [], buttonPx: 24 }), 1);
});
