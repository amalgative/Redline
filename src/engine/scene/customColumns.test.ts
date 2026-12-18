import test from "node:test";
import assert from "node:assert/strict";
import type { MarkupCustomColumn } from "../settings/schema";
import type { AreaMarkup, CountMarkup, LengthMarkup } from "./markup";
import {
  evaluateCustomColumn,
  formatCustomNumber,
  translateFormulaToXlsx,
  validateFormula,
} from "./customColumns";
import type { DocCalibration } from "../measure/calibration";

function cal1to1Pt(): DocCalibration {
  return {
    regions: [],
    default: null,
    pages: {
      0: { scaleX: 1 / 72, scaleY: 1 / 72, isAnisotropic: false, unit: "foot" },
    },
  };
}

function makeArea(id: string, depth?: number, custom?: Record<string, string>): AreaMarkup {
  return {
    id,
    type: "area",
    page: 0,
    layerId: null,
    author: "Tester",
    createdAt: 1_700_000_000_000,
    subject: "Slab",
    strokeColor: "#2563eb",
    fillColor: "#2563eb",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillOpacity: 0.4,
    lineStyle: "solid",
    points: [
      { x: 0, y: 0 },
      { x: 720, y: 0 },
      { x: 720, y: 360 },
      { x: 0, y: 360 },
    ], // 10 ft x 5 ft = 50 sq ft at 72 pt/ft
    ...(depth !== undefined ? { depth } : {}),
    ...(custom ? { custom } : {}),
  };
}

function makeLength(id: string, custom?: Record<string, string>): LengthMarkup {
  return {
    id,
    type: "length",
    page: 0,
    layerId: null,
    author: "Tester",
    createdAt: 1_700_000_000_000,
    subject: "Wall",
    strokeColor: "#dc2626",
    fillColor: null,
    strokeWidth: 2,
    strokeOpacity: 1,
    fillOpacity: 1,
    lineStyle: "solid",
    x1: 0,
    y1: 0,
    x2: 720,
    y2: 0, // 10 ft at 72 pt/ft
    ...(custom ? { custom } : {}),
  };
}

function makeCount(id: string, custom?: Record<string, string>): CountMarkup {
  return {
    id,
    type: "count",
    page: 0,
    layerId: null,
    author: "Tester",
    createdAt: 1_700_000_000_000,
    subject: "Outlet",
    strokeColor: "#16a34a",
    fillColor: "#16a34a",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillOpacity: 1,
    lineStyle: "solid",
    x: 100,
    y: 100,
    ...(custom ? { custom } : {}),
  };
}

test("evaluateCustomColumn formats typed numbers, checkboxes, and evaluates arithmetic formulas", () => {
  const cols: MarkupCustomColumn[] = [
    { id: "c_rate", name: "Unit Cost", type: "number", decimals: 2, currency: "$" },
    { id: "c_waste", name: "Include Waste", type: "checkbox" },
    { id: "c_total", name: "Extended Cost", type: "formula", formula: "Area * [Unit Cost] * IF([Include Waste], 1.1, 1)", decimals: 2, currency: "$" },
  ];
  const areaMarkup = makeArea("a1", 0.5, { c_rate: "$12.50", c_waste: "true" });
  const cal = cal1to1Pt();

  const rateEv = evaluateCustomColumn(cols[0]!, areaMarkup, cols, cal);
  assert.equal(rateEv.num, 12.5);
  assert.equal(rateEv.text, "$12.50");

  const wasteEv = evaluateCustomColumn(cols[1]!, areaMarkup, cols, cal);
  assert.equal(wasteEv.num, 1);
  assert.equal(wasteEv.text, "Yes");

  const totalEv = evaluateCustomColumn(cols[2]!, areaMarkup, cols, cal);
  assert.ok(totalEv.num !== null && Math.abs(totalEv.num - 50 * 12.5 * 1.1) < 1e-6);
  assert.equal(totalEv.text, "$687.50");
});

test("evaluateCustomColumn supports chained formulas, ROUND/MAX/MIN/CEIL, Length, Volume, and Count", () => {
  const cols: MarkupCustomColumn[] = [
    { id: "c_rate", name: "Rate", type: "number", decimals: 2 },
    { id: "c_sub", name: "Sub", type: "formula", formula: "MAX(Length, Count * 12) * Rate" },
    { id: "c_tax", name: "WithTax", type: "formula", formula: "ROUND(Sub * 1.085 + CEIL(Volume), 2)", unit: "USD" },
  ];
  const cal = cal1to1Pt();
  const len = makeLength("l1", { c_rate: "4" }); // Length = 10 -> Sub = 40 -> WithTax = 43.40
  const evLen = evaluateCustomColumn(cols[2]!, len, cols, cal);
  assert.equal(evLen.num, 43.4);
  assert.equal(evLen.text, "43.40 USD");

  const cnt = makeCount("k1", { c_rate: "3" }); // Count*12 = 12 -> Sub = 36 -> WithTax = 39.06
  const evCnt = evaluateCustomColumn(cols[2]!, cnt, cols, cal);
  assert.equal(evCnt.num, 39.06);

  const area = makeArea("a2", 0.25, { c_rate: "2" }); // Area=50, Vol=12.5 -> CEIL(12.5)=13
  const evArea = evaluateCustomColumn(cols[2]!, area, cols, cal);
  assert.equal(evArea.num, 13);
});

test("validateFormula catches syntax errors, unknown fields, self-references, and multi-hop cycles", () => {
  const cols: MarkupCustomColumn[] = [
    { id: "a", name: "ColA", type: "formula", formula: "ColB * 2" },
    { id: "b", name: "ColB", type: "formula", formula: "ColA + 1" },
    { id: "c", name: "Price", type: "number" },
  ];
  assert.equal(validateFormula("Area * Price", cols, "x"), null);
  assert.match(validateFormula("Area * Missing", cols, "x") ?? "", /Unknown field/i);
  assert.match(validateFormula("ColA + 1", cols, "a") ?? "", /own column/i);
  assert.match(validateFormula("ColB * 2", cols, "a") ?? "", /Circular/i);
  assert.match(validateFormula("ROUND(1, 2, 3)", cols, "x") ?? "", /arguments/i);
  assert.match(validateFormula("Area * (1 + 2", cols, "x") ?? "", /\)/);
});

test("evaluateCustomColumn reports #DIV/0 cleanly and formatCustomNumber respects currency + unit", () => {
  const cols: MarkupCustomColumn[] = [
    { id: "d", name: "DivZero", type: "formula", formula: "10 / Depth" },
  ];
  const ev = evaluateCustomColumn(cols[0]!, makeArea("a3"), cols, cal1to1Pt());
  assert.equal(ev.text, "#DIV/0");
  assert.equal(ev.num, null);
  assert.ok(ev.error);
  assert.equal(formatCustomNumber(1234.5, { decimals: 1, currency: "$", unit: "ea" }), "$1,234.5 ea");
});

test("translateFormulaToXlsx rewrites fields and spreadsheet functions accurately", () => {
  const refMap = { area: "L", unitcost: "Q" };
  const xl = translateFormulaToXlsx("ROUND(Area * [Unit Cost] * IF(Area >= 20, 1.1, 1), 2)", 4, refMap);
  assert.equal(xl, "ROUND(((N(L4)*N(Q4))*IF((N(L4)>=20),1.1,1)),2)");
  assert.equal(translateFormulaToXlsx("POW(Area, 2) + SQRT(Area)", 4, refMap), "(POW(N(L4),2)+SQRT(N(L4)))".replace("POW(", "POWER("));
  assert.equal(translateFormulaToXlsx("Unknown * 2", 4, refMap), null);
});

test("evaluateCustomColumn supports POW and SQRT math functions", () => {
  const cols: MarkupCustomColumn[] = [
    { id: "c_hyp", name: "Hyp", type: "formula", formula: "ROUND(SQRT(POW(Length, 2)), 2)" },
  ];
  const ev = evaluateCustomColumn(cols[0]!, makeLength("l_pow"), cols, cal1to1Pt());
  assert.equal(ev.num, 10);
});
