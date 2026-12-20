import { test } from "node:test";
import assert from "node:assert/strict";
import { BUILTIN_TAKEOFF_ASSEMBLIES } from "./assemblies.ts";
import {
  BUILTIN_UNIT_RATE_PRESETS,
  applyUnitRatesToAssemblies,
  exportUnitRatesJson,
  parseUnitRatesJson,
} from "./unitRates.ts";
import {
  buildRevisionVarianceXlsxSheets,
  captureQuantitySnapshot,
  computeRevisionCostVariance,
  exportRevisionVarianceCsv,
} from "./quantityAudit.ts";
import type { BidRollupSummary } from "./bidRollup.ts";

test("unit rates round-trip via .amrates.json and apply non-destructively", () => {
  const json = exportUnitRatesJson(BUILTIN_TAKEOFF_ASSEMBLIES, { name: "Bid Rates", currency: "USD", region: "PNW" });
  const parsed = parseUnitRatesJson(json);
  assert.ok(parsed);
  assert.equal(parsed.name, "Bid Rates");
  assert.equal(parsed.region, "PNW");
  assert.ok(parsed.rates.length >= 5);
  assert.equal(parseUnitRatesJson("{nope"), null);

  const urban = BUILTIN_UNIT_RATE_PRESETS[1]!;
  const res = applyUnitRatesToAssemblies(BUILTIN_TAKEOFF_ASSEMBLIES, urban);
  assert.equal(res.matchedCount, urban.rates.length);
  assert.notEqual(res.assemblies[0]!.components[0]!.unitCost, BUILTIN_TAKEOFF_ASSEMBLIES[0]!.components[0]!.unitCost);
});

test("computeRevisionCostVariance computes $ and % deltas and exports CSV/XLSX sheets", () => {
  const bidBefore: BidRollupSummary = {
    groupBy: "assembly",
    lines: [
      { key: "wall", label: "Interior Wall", unit: "ea", quantity: 10, directCost: 1000, markupIds: ["m1"] },
      { key: "slab", label: "Slab", unit: "CY", quantity: 5, directCost: 500, markupIds: ["m2"] },
    ],
    directSubtotal: 1500,
    overheadPct: 10,
    overheadAmount: 150,
    profitPct: 10,
    profitAmount: 165,
    taxPct: 0,
    taxAmount: 0,
    grandTotal: 1815,
  };
  const bidAfter: BidRollupSummary = {
    groupBy: "assembly",
    lines: [
      { key: "wall", label: "Interior Wall", unit: "ea", quantity: 12, directCost: 1200, markupIds: ["m1"] },
      { key: "roof", label: "Roof", unit: "SF", quantity: 100, directCost: 800, markupIds: ["m3"] },
    ],
    directSubtotal: 2000,
    overheadPct: 10,
    overheadAmount: 200,
    profitPct: 10,
    profitAmount: 220,
    taxPct: 0,
    taxAmount: 0,
    grandTotal: 2420,
  };

  const s1 = captureQuantitySnapshot({ label: "Base", phase: "Bid", reason: "manual", markups: [], calibration: null, bidSummary: bidBefore });
  const s2 = captureQuantitySnapshot({ label: "Rev 1", phase: "Addendum 1", reason: "manual", markups: [], calibration: null, bidSummary: bidAfter });
  const report = computeRevisionCostVariance(s1, s2);
  assert.equal(report.directDelta, 500);
  assert.equal(report.grandTotalDelta, 605);
  assert.equal(report.grandTotalPctDelta, 33.3);
  assert.equal(report.rows.find((r) => r.key === "wall")?.status, "increased");
  assert.equal(report.rows.find((r) => r.key === "slab")?.status, "removed");
  assert.equal(report.rows.find((r) => r.key === "roof")?.status, "added");

  const csv = exportRevisionVarianceCsv(report);
  assert.match(csv, /Grand Total/);
  assert.match(csv, /605\.00/);
  const sheets = buildRevisionVarianceXlsxSheets(report);
  assert.equal(sheets.length, 2);
  assert.equal(sheets[1]!.rows.length, 3);
});
