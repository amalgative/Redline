import { test } from "node:test";
import assert from "node:assert/strict";
import { computeBidRollup, exportBidRollupCsv } from "./bidRollup.ts";
import type { AssemblyRollupRow } from "./assemblies.ts";
import type { Markup } from "../scene/markup.ts";

const sampleRows: AssemblyRollupRow[] = [
  {
    assemblyId: "a1",
    assemblyName: "Stud Wall",
    componentId: "c1",
    componentName: "Drywall",
    quantity: 100,
    unit: "SF",
    totalCost: 200,
    markupIds: ["m1", "m2"],
  },
];

const sampleMarkups = [
  { id: "m1", type: "rectangle", page: 0, x: 10, y: 10, width: 20, height: 20, subject: "Partition A", custom: { space: "Lobby" } },
  { id: "m2", type: "rectangle", page: 0, x: 100, y: 10, width: 20, height: 20, subject: "Partition B", custom: { space: "Corridor" } },
] as unknown as Markup[];

test("computeBidRollup compounds OH&P and tax accurately and supports grouping", () => {
  const byAsm = computeBidRollup(sampleRows, sampleMarkups, {
    groupBy: "assembly",
    overheadPct: 10,
    profitPct: 10,
    taxPct: 5,
  });
  assert.equal(byAsm.directSubtotal, 200);
  assert.equal(byAsm.overheadAmount, 20);
  assert.equal(byAsm.profitAmount, 22);
  assert.equal(byAsm.taxAmount, 12.1);
  assert.equal(byAsm.grandTotal, 254.1);

  const bySpace = computeBidRollup(sampleRows, sampleMarkups, {
    groupBy: "space",
    overheadPct: 0,
    profitPct: 0,
    taxPct: 0,
  });
  assert.equal(bySpace.lines.length, 2);
  assert.equal(bySpace.lines[0]!.directCost, 100);

  const csv = exportBidRollupCsv(byAsm);
  assert.match(csv, /Grand Total/);
  assert.match(csv, /254\.10/);

  const withBim = computeBidRollup(sampleRows, sampleMarkups, {
    groupBy: "space",
    overheadPct: 0,
    profitPct: 0,
    taxPct: 0,
    spaces: [
      {
        id: "sp-1",
        name: "Lobby",
        page: 0,
        color: "#0ea5e9",
        points: [
          { x: 0, y: 0 },
          { x: 50, y: 0 },
          { x: 50, y: 50 },
          { x: 0, y: 50 },
        ],
        bimRoomId: "ifc-space-101",
        bimRoomName: "Lobby 101",
        bimAreaSqM: 42.5,
        bimVolumeCuM: 127.5,
      },
    ],
  });
  const lobby = withBim.lines.find((l) => l.label === "Lobby");
  assert.equal(lobby?.bimRoomId, "ifc-space-101");
  assert.equal(lobby?.bimAreaSqM, 42.5);
  assert.equal(lobby?.bimVolumeCuM, 127.5);
});
