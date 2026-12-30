import { test } from "node:test";
import assert from "node:assert/strict";
import { computeCropPixelRect } from "../pages/pageSnapshot.ts";
import { auditSheetScales, formatScaleAuditMarkdown } from "./scaleSanityCheck.ts";
import {
  autoMatchAssembliesToMarkups,
  buildAssemblyExtractPrompt,
  parseAssemblyProposals,
  proposalToTakeoffAssembly,
} from "./assemblyProposal.ts";
import {
  formatPreBidQaMarkdown,
  runPreBidTakeoffQa,
} from "./preBidTakeoffQa.ts";
import { BUILTIN_TAKEOFF_ASSEMBLIES } from "../measure/assemblies.ts";
import type { Markup } from "../scene/markup.ts";
import type { Space } from "../spaces/spaces.ts";

const baseMarkup = {
  layerId: null,
  author: "test",
  createdAt: 1,
  strokeWidth: 2,
  strokeOpacity: 1,
  fillOpacity: 1,
  lineStyle: "solid" as const,
  strokeColor: "#1e88e5",
  fillColor: "#1e88e5",
};

test("computeCropPixelRect converts Y-up PDF coords, clamps, downscales, and rejects tiny/invalid rects", () => {
  // 612 x 792 pt sheet at scale 2 = 1224 x 1584 px
  const crop = computeCropPixelRect({ minX: 100, minY: 200, maxX: 300, maxY: 500 }, 1224, 1584, 2, 1536);
  assert.ok(crop);
  assert.equal(crop.sx, 200);
  assert.equal(crop.sw, 400);
  assert.equal(crop.sy, Math.floor((792 - 500) * 2));
  assert.equal(crop.sh, 600);
  assert.equal(crop.outW, 400);
  assert.equal(crop.outH, 600);

  // Downscale when exceeding maxDim
  const big = computeCropPixelRect({ minX: 0, minY: 0, maxX: 600, maxY: 600 }, 2400, 2400, 4, 600);
  assert.ok(big);
  assert.equal(big.outW, 600);
  assert.equal(big.outH, 600);

  // Clamping past bounds + tiny/invalid rejection
  const clamped = computeCropPixelRect({ minX: -50, minY: -50, maxX: 50, maxY: 50 }, 200, 200, 2);
  assert.ok(clamped);
  assert.equal(clamped.sx, 0);
  assert.equal(clamped.sw, 100);
  assert.equal(computeCropPixelRect({ minX: 10, minY: 10, maxX: 10.2, maxY: 10.2 }, 200, 200, 2), null);
  assert.equal(computeCropPixelRect({ minX: 0, minY: 0, maxX: 10, maxY: 10 }, 0, 200, 2), null);
});

test("auditSheetScales and formatScaleAuditMarkdown summarize actionable, ok, and N.T.S. sheets", () => {
  const summary = auditSheetScales([
    { docId: "d1", page: 0, sheetLabel: "A-101", text: `FLOOR PLAN SCALE: 1/4" = 1'-0"`, calibration: null },
    {
      docId: "d1",
      page: 1,
      sheetLabel: "A-102",
      text: `SCALE: 1/4" = 1'-0"`,
      calibration: { scaleX: 1 / 18, scaleY: 1 / 18, unit: "foot", isAnisotropic: false, name: `1/4" = 1'-0"` },
    },
    { docId: "d1", page: 2, sheetLabel: "A-103", text: "DETAIL SHEET N.T.S.", calibration: null },
    { docId: "d1", page: 3, sheetLabel: "A-104", text: "COVER SHEET", calibration: null },
  ]);
  assert.equal(summary.rows.length, 4);
  assert.equal(summary.actionableCount, 1);
  assert.equal(summary.okCount, 1);
  assert.equal(summary.ntsCount, 1);
  assert.equal(summary.uncalibratedNoScaleCount, 1);
  assert.equal(summary.rows[0]!.applicableScale?.raw, `1/4" = 1'-0"`);

  const md = formatScaleAuditMarkdown(summary);
  assert.match(md, /\| Sheet \| Status \| Detected \| Action \|/);
  assert.match(md, /A-101/);
  assert.match(md, /Apply 1\/4" = 1'-0"/);
});

test("parseAssemblyProposals sanitizes formulas, converts, and autoMatchAssembliesToMarkups matches trade markups", () => {
  const prompt = buildAssemblyExtractPrompt("W1: 3-5/8 metal stud @ 16 OC");
  assert.match(prompt, /WallArea/);
  assert.match(prompt, /json/i);

  const raw =
    "```json\n" +
    JSON.stringify([
      {
        id: "Wall Type W1!",
        name: "Wall Type W1",
        description: "Interior partition",
        discipline: "Finishes",
        matchKeywords: ["w1", "partition"],
        confidence: 1.4,
        components: [
          { id: "studs", name: "Metal Studs", unit: "ea", formula: "CEIL(Length / 1.3333) + 1", unitCost: 9.5 },
          { id: "bad", name: "Wall Finish SF", unit: "SF", formula: "INVALID_FUNC(???" },
        ],
      },
      { name: "Wall Type W1", components: [{ name: "Dup", unit: "ea", formula: "1" }] },
    ]) +
    "\n```";

  const parsed = parseAssemblyProposals(raw);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]!.id, "wall-type-w1");
  assert.equal(parsed[0]!.confidence, 1);
  assert.equal(parsed[0]!.components[0]!.formula, "CEIL(Length / 1.3333) + 1");
  assert.equal(parsed[0]!.components[1]!.formula, "ROUND(Length, 2)");

  const asm = proposalToTakeoffAssembly(parsed[0]!);
  assert.equal(asm.id, "wall-type-w1");
  assert.equal(asm.components.length, 2);

  const markups = [
    { ...baseMarkup, id: "m-wall", page: 0, type: "length", subject: "W1 Partition", x1: 0, y1: 0, x2: 100, y2: 0 },
    { ...baseMarkup, id: "m-slab", page: 0, type: "area", subject: "Concrete Slab SOG", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }] },
    { ...baseMarkup, id: "m-done", page: 0, type: "area", subject: "ACT Ceiling", assemblyId: "act-ceiling", points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }] },
  ] as unknown as Markup[];

  const matches = autoMatchAssembliesToMarkups(markups, [...BUILTIN_TAKEOFF_ASSEMBLIES, asm], {
    "wall-type-w1": ["w1", "partition"],
  });
  assert.equal(matches.length, 2);
  assert.equal(matches.find((m) => m.markupId === "m-wall")?.assemblyId, "wall-type-w1");
  assert.equal(matches.find((m) => m.markupId === "m-slab")?.assemblyId, "concrete-slab");
  assert.equal(matches.find((m) => m.markupId === "m-done"), undefined);
});

test("runPreBidTakeoffQa detects uncalibrated scales, duplicates, empty spaces, zero-depth volume, unassigned assemblies, and schedule shortages", () => {
  const markups = [
    { ...baseMarkup, id: "c1", page: 0, type: "count", subject: "D-1", x: 100, y: 100, count: 1 },
    { ...baseMarkup, id: "c2", page: 0, type: "count", subject: "D-1", x: 102, y: 101, count: 1 },
    { ...baseMarkup, id: "l1", page: 0, type: "length", subject: "Wall", x1: 10, y1: 10, x2: 80, y2: 10 },
    { ...baseMarkup, id: "v1", page: 0, type: "area", subject: "Concrete Pour Slab", points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }] },
  ] as unknown as Markup[];
  const spaces: Space[] = [
    {
      id: "sp-1",
      name: "101 LOBBY",
      page: 0,
      points: [{ x: 400, y: 400 }, { x: 600, y: 400 }, { x: 600, y: 600 }, { x: 400, y: 600 }],
      color: "#1e88e5",
    },
  ];
  const report = runPreBidTakeoffQa({
    markups,
    spaces,
    calibration: null,
    sheetLabels: { 0: "A-101" },
    reconcile: {
      deltas: [
        { key: "D-2", label: "D-2", status: "missing_takeoff", scheduledQty: 4, takeoffQty: 0, delta: -4, unit: "ea", markupIds: [], pages: [], sourcePage: 0 },
      ],
      summary: { matched: 0, short: 0, over: 0, missingTakeoff: 1, unscheduled: 0, totalScheduled: 4, totalTakeoff: 0 },
    },
  });

  assert.equal(report.counts.critical, 2); // uncalibrated scale + missing schedule item
  assert.ok(report.findings.some((f) => f.category === "duplicate"));
  assert.ok(report.findings.some((f) => f.category === "space"));
  assert.ok(report.findings.some((f) => f.category === "depth"));
  assert.ok(report.findings.some((f) => f.category === "assembly"));

  const md = formatPreBidQaMarkdown(report);
  assert.match(md, /\| Severity \| Category \| Finding \| Ref \|/);
  assert.match(md, /#markup:c1/);
});
