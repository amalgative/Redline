import test from "node:test";
import assert from "node:assert/strict";
import { segmentLabels } from "./measurement.ts";
import { rollupAssemblies, type TakeoffAssembly } from "./assemblies.ts";
import { computeBidRollup } from "./bidRollup.ts";
import {
  addScheduleColumn,
  computeNumericColumnTotals,
  deleteScheduleColumn,
  mergeScheduleRows,
  promoteRowToHeader,
  stripEmptyColumns,
  type ExtractedSchedule,
} from "../schedule/extractSchedules.ts";
import { buildTablesXlsx } from "../export/exportXlsx.ts";
import type { AreaMarkup, PolylengthMarkup } from "../scene/markup.ts";
import type { Space } from "../spaces/spaces.ts";

test("segmentLabels multiplies polylength segment lengths by declared slope multiplier", () => {
  const flat: PolylengthMarkup = {
    id: "pl-1",
    type: "polylength",
    page: 0,
    layerId: null,
    author: "A",
    createdAt: 0,
    subject: "Pipe",
    strokeColor: "#000",
    fillColor: null,
    strokeWidth: 1,
    strokeOpacity: 1,
    fillOpacity: 1,
    lineStyle: "solid",
    points: [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ],
    closed: false,
  };
  const sloped: PolylengthMarkup = {
    ...flat,
    slope: { unit: "pitch", value: 12 }, // 45° => √2 ≈ 1.4142
  };
  const units = {
    system: "imperial" as const,
    imperialUnit: "feet-decimal" as const,
    metricUnit: "meter" as const,
    fractionalPrecision: 16 as const,
    decimalPlaces: 1,
    showUnits: true,
  };
  const flatLbl = segmentLabels(flat, undefined, units);
  const slopedLbl = segmentLabels(sloped, undefined, units);
  assert.deepEqual(flatLbl, ["100.0 pt"]);
  assert.deepEqual(slopedLbl, ["141.4 pt"]);
});

test("computeBidRollup allocates Space costs proportionally using exact perMarkup breakdown", () => {
  const asm: TakeoffAssembly = {
    id: "slab",
    name: "Slab",
    components: [{ id: "conc", name: "Concrete", unit: "SF", formula: "Area", unitCost: 10 }],
  };
  const makeArea = (id: string, x: number, size: number): AreaMarkup => ({
    id,
    type: "area",
    page: 0,
    layerId: null,
    author: "A",
    createdAt: 0,
    subject: "Slab",
    assemblyId: "slab",
    strokeColor: "#000",
    fillColor: null,
    strokeWidth: 1,
    strokeOpacity: 1,
    fillOpacity: 0.2,
    lineStyle: "solid",
    points: [
      { x, y: 0 },
      { x: x + size, y: 0 },
      { x: x + size, y: size },
      { x, y: size },
    ],
  });
  const mBig = makeArea("big", 0, 100); // 10,000 pt²
  const mSmall = makeArea("small", 500, 10); // 100 pt²
  const spaces: Space[] = [
    { id: "s1", name: "Hall", page: 0, color: "#00f", points: [{ x: -10, y: -10 }, { x: 200, y: -10 }, { x: 200, y: 200 }, { x: -10, y: 200 }] },
    { id: "s2", name: "Closet", page: 0, color: "#0f0", points: [{ x: 450, y: -10 }, { x: 600, y: -10 }, { x: 600, y: 200 }, { x: 450, y: 200 }] },
  ];
  const bom = rollupAssemblies(
    [mBig, mSmall],
    [asm],
    { default: { scaleX: 1, scaleY: 1, unit: "foot", isAnisotropic: false }, pages: {}, regions: [] },
  );
  const rollup = computeBidRollup(bom, [mBig, mSmall], {
    groupBy: "space",
    spaces,
    overheadPct: 0,
    profitPct: 0,
    taxPct: 0,
  });
  const hall = rollup.lines.find((l) => l.label === "Hall");
  const closet = rollup.lines.find((l) => l.label === "Closet");
  assert.ok(hall && closet);
  assert.ok(hall.quantity > closet.quantity * 50, `Expected proportional Hall (${hall.quantity}) >> Closet (${closet.quantity})`);
});

test("Schedule Extractor v2 table transforms and xlsx includeTotals produce valid output", () => {
  const base: ExtractedSchedule = {
    id: "t1",
    pageIndex: 0,
    title: "Door Schedule",
    bbox: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
    headers: ["Mark", "Qty", "Empty"],
    rows: [
      ["D-1", "2", ""],
      ["D-2", "3", ""],
    ],
    source: "grid",
    confidence: 0.9,
  };
  const stripped = stripEmptyColumns(base);
  assert.deepEqual(stripped.headers, ["Mark", "Qty"]);
  assert.deepEqual(computeNumericColumnTotals(stripped), [null, 5]);

  const added = addScheduleColumn(stripped, "Note");
  assert.equal(added.headers.length, 3);
  const deleted = deleteScheduleColumn(added, 2);
  assert.equal(deleted.headers.length, 2);

  const merged = mergeScheduleRows(stripped, [0, 1]);
  assert.equal(merged.rows.length, 1);
  assert.equal(merged.rows[0]?.[0], "D-1 D-2");

  const promoted = promoteRowToHeader(
    { ...stripped, rows: [["Door", "Count"], ["D-1", "4"]] },
    0,
  );
  assert.deepEqual(promoted.headers, ["Door", "Count"]);
  assert.equal(promoted.rows.length, 1);

  const xlsx = buildTablesXlsx([{ name: "Doors", headers: stripped.headers, rows: stripped.rows, includeTotals: true }]);
  assert.ok(xlsx.byteLength > 200);
});
