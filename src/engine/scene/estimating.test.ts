import { test } from "node:test";
import assert from "node:assert/strict";
import type { DocCalibration } from "../measure/calibration.ts";
import type { Markup } from "./markup.ts";
import {
  computeEstimatingRollup,
  DEFAULT_ESTIMATING_OVERHEAD,
  ESTIMATING_COL_IDS,
  ESTIMATING_COLUMN_PRESETS,
  hasEstimatingColumns,
  mergeEstimatingColumns,
} from "./estimating.ts";

const CAL: DocCalibration = {
  default: { scaleX: 1, scaleY: 1, isAnisotropic: false, unit: "foot" },
  pages: {},
  regions: [],
};

test("mergeEstimatingColumns merges the 7 preset columns idempotently without duplicating existing names", () => {
  const existing = [{ id: "custom-1", name: "Unit Cost", type: "number" as const }];
  const merged = mergeEstimatingColumns(existing);
  assert.equal(merged.length, 1 + ESTIMATING_COLUMN_PRESETS.length - 1);
  assert.equal(hasEstimatingColumns(merged), true);
  assert.equal(hasEstimatingColumns(existing), false);
  assert.deepEqual(mergeEstimatingColumns(merged), merged);
});

test("computeEstimatingRollup evaluates material, labor, overhead, profit, material tax, and grand total", () => {
  const markups: Markup[] = [
    {
      id: "m1",
      type: "length",
      page: 0,
      layerId: null,
      author: "Alice",
      createdAt: 1,
      subject: "Conduit",
      strokeColor: "#e53935",
      strokeWidth: 2,
      strokeOpacity: 1,
      fillColor: null,
      fillOpacity: 1,
      lineStyle: "solid",
      x1: 0,
      y1: 0,
      x2: 100,
      y2: 0,
      custom: {
        [ESTIMATING_COL_IDS.unitCost]: "2.50",
        [ESTIMATING_COL_IDS.wastePct]: "10",
        [ESTIMATING_COL_IDS.laborHrs]: "0.1",
        [ESTIMATING_COL_IDS.laborRate]: "80",
      },
    },
  ];
  // Material = 100 * 2.50 * 1.10 = 275; Labor = 100 * 0.1 * 80 = 800; Direct = 1075
  const base = computeEstimatingRollup(markups, ESTIMATING_COLUMN_PRESETS, CAL, DEFAULT_ESTIMATING_OVERHEAD);
  assert.ok(Math.abs(base.materialTotal - 275) < 1e-6);
  assert.ok(Math.abs(base.laborTotal - 800) < 1e-6);
  assert.ok(Math.abs(base.directTotal - 1075) < 1e-6);
  assert.ok(Math.abs(base.grandTotal - 1075) < 1e-6);

  const bid = computeEstimatingRollup(markups, ESTIMATING_COLUMN_PRESETS, CAL, {
    overheadPct: 10, // 107.5
    profitPct: 5, // (1075 + 107.5) * 0.05 = 59.125
    taxPct: 8, // 275 * 0.08 = 22
  });
  assert.ok(Math.abs(bid.overheadAmount - 107.5) < 1e-6);
  assert.ok(Math.abs(bid.profitAmount - 59.125) < 1e-6);
  assert.ok(Math.abs(bid.taxAmount - 22) < 1e-6);
  assert.ok(Math.abs(bid.grandTotal - 1263.625) < 1e-6);
});
