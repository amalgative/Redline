import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { autoCropLegendSymbolsFromRuns } from "./legendAutoCrop";
import {
  exportAddendumChangeOrderCsv,
  matchAddendumSheets,
  runAddendumAutopilot,
} from "./addendumAutopilot";
import {
  exportBimReconcileCsv,
  formatBimReconcileMarkdown,
  reconcile2dAnd3dTakeoff,
} from "../model3d/bimReconcile2d3d";
import {
  buildAiaG703Schedule,
  exportAiaG703Csv,
  generateScopeClarifications,
} from "../measure/bidWorkbook5d";
import {
  buildDrawingKnowledgeGraph,
  formatDrawingGraphMarkdown,
} from "../links/drawingGraph";
import type { BimNode } from "../model3d/tree";
import type { Markup } from "../scene/markup";
import type { BidRollupSummary } from "../measure/bidRollup";

async function makeSimplePdf(pageCount: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) {
    doc.addPage([612, 792]);
  }
  return new Uint8Array(await doc.save());
}

describe("Competitive Leapfrog Wave (Tracks 1–5)", () => {
  it("Track 1: autoCropLegendSymbolsFromRuns locates symbol graphic cells beside legend labels", () => {
    const rects = autoCropLegendSymbolsFromRuns({
      queue: [
        {
          key: "duplex receptacle",
          symbolName: "Duplex Receptacle",
          code: "E1",
          discipline: "Electrical",
          color: "#f59e0b",
          sampled: false,
        },
      ],
      runs: [
        { str: "E1 Duplex Receptacle", x: 120, y: 500, width: 140, height: 10 },
      ],
      pageWidthPts: 612,
      pageHeightPts: 792,
    });
    const r = rects.get("duplex receptacle");
    assert.ok(r, "expected symbol rect");
    assert.ok(r.maxX < 120, "expected graphic cell to the left of the text label");
    assert.ok(r.maxX - r.minX >= 14);
  });

  it("Track 2: matchAddendumSheets + runAddendumAutopilot slip-sheets, clouds, and produces CO CSV", async () => {
    const matches = matchAddendumSheets(["A-101", "A-102", "A-501"], ["A-102"], 3, 1);
    assert.equal(matches.length, 1);
    assert.equal(matches[0]!.targetPage, 1);
    assert.equal(matches[0]!.matchKind, "page-label");

    const baseBytes = await makeSimplePdf(2);
    const addBytes = await makeSimplePdf(1);
    const sampleMarkup: Markup = {
      id: "m-door-1",
      type: "count",
      page: 0,
      layerId: null,
      author: "Est",
      createdAt: 1,
      subject: "Door Type A",
      custom: { label: "D-101" },
      strokeColor: "#2563eb",
      fillColor: "#2563eb",
      strokeWidth: 1.5,
      strokeOpacity: 1,
      fillOpacity: 1,
      lineStyle: "solid",
      countStyle: "dot",
      x: 200,
      y: 300,
    };

    const res = await runAddendumAutopilot({
      documentName: "ArchSet.pdf",
      baseBytes,
      addendumName: "Addendum-01.pdf",
      addendumBytes: addBytes,
      currentMarkups: [sampleMarkup],
      calibration: null,
      assemblies: [],
      baseLabels: ["A-101", "A-102"],
      keepSuperseded: true,
    });

    assert.equal(res.replacedCount, 1);
    assert.equal(res.supersededAdded, 1);
    assert.ok(res.cloudsAdded >= 1);
    assert.ok(res.bytes.length > 100);
    assert.match(res.summaryMarkdown, /Addendum Autopilot/);
    const csv = exportAddendumChangeOrderCsv(res.addendumName, res.matchedSheets, res.impact);
    assert.match(csv, /Addendum-01\.pdf/);
  });

  it("Track 3: reconcile2dAnd3dTakeoff compares 2D counts vs 3D IFC elements & formats Markdown/CSV", () => {
    const bimRoots: BimNode[] = [
      {
        id: "root",
        label: "Level 1",
        ifcType: "IfcBuildingStorey",
        properties: {},
        extraKeysDropped: 0,
        children: [
          { id: "d1", label: "Door #1", ifcType: "IfcDoor", properties: { ObjectType: "Single Flush 36x84" }, extraKeysDropped: 0, children: [] },
          { id: "d2", label: "Door #2", ifcType: "IfcDoor", properties: { ObjectType: "Single Flush 36x84" }, extraKeysDropped: 0, children: [] },
          { id: "d3", label: "Door #3", ifcType: "IfcDoor", properties: { ObjectType: "Single Flush 36x84" }, extraKeysDropped: 0, children: [] },
          { id: "w1", label: "Window #1", ifcType: "IfcWindow", properties: { ObjectType: "Fixed 48x60" }, extraKeysDropped: 0, children: [] },
        ],
      },
    ];
    const markups: Markup[] = [
      {
        id: "m1",
        type: "count",
        page: 0,
        layerId: null,
        author: "Est",
        createdAt: 1,
        subject: "Interior Door",
        strokeColor: "#000",
        fillColor: "#000",
        strokeWidth: 1,
        strokeOpacity: 1,
        fillOpacity: 1,
        lineStyle: "solid",
        countStyle: "dot",
        x: 50,
        y: 50,
      },
      {
        id: "m2",
        type: "count",
        page: 0,
        layerId: null,
        author: "Est",
        createdAt: 1,
        subject: "Interior Door",
        strokeColor: "#000",
        fillColor: "#000",
        strokeWidth: 1,
        strokeOpacity: 1,
        fillOpacity: 1,
        lineStyle: "solid",
        countStyle: "dot",
        x: 80,
        y: 50,
      },
    ];

    const report = reconcile2dAnd3dTakeoff({ markups, bimRoots, calibration: null });
    assert.equal(report.totalBimElements, 4);
    assert.equal(report.total2dMarkups, 2);
    const doorRow = report.rows.find((r) => r.key === "doors");
    assert.ok(doorRow);
    assert.equal(doorRow.qty2d, 2);
    assert.equal(doorRow.qty3d, 3);
    assert.equal(doorRow.status, "under-2d");
    const winRow = report.rows.find((r) => r.key === "windows");
    assert.equal(winRow?.status, "bim-only");
    assert.match(formatBimReconcileMarkdown(report), /\| Doors \| 2 ea \| 3 ea \|/);
    assert.match(exportBimReconcileCsv(report), /Doors,IfcDoor,ea,2,3,-1/);
  });

  it("Track 3: 5D AIA G703 SOV CSV & Scope Clarifications generate balanced breakdown", () => {
    const rollup: BidRollupSummary = {
      groupBy: "csi",
      lines: [
        { key: "csi:09", label: "09 — Finishes", quantity: 1000, unit: "sf", directCost: 10000, markupIds: ["m1"] },
        { key: "csi:26", label: "26 — Electrical", quantity: 40, unit: "ea", directCost: 5000, markupIds: ["m2"] },
      ],
      directSubtotal: 15000,
      overheadPct: 10,
      profitPct: 5,
      taxPct: 0,
      overheadAmount: 1500,
      profitAmount: 825,
      taxAmount: 0,
      grandTotal: 17325,
    };

    const schedule = buildAiaG703Schedule(rollup, {
      projectTitle: "HQ Renovation",
      regionalFactor: 1.1,
      retainagePct: 10,
    });
    assert.equal(schedule.rows.length, 2);
    assert.ok(Math.abs(schedule.totalScheduledValue - 17325 * 1.1) < 0.1);
    const csv = exportAiaG703Csv(schedule);
    assert.match(csv, /HQ Renovation/);
    assert.match(csv, /09 00 00/);
    assert.match(csv, /Retainage \(10%\)/);

    const scope = generateScopeClarifications({ summary: rollup, projectTitle: "HQ Renovation" });
    assert.match(scope, /Scope Clarifications & Proposal Basis — HQ Renovation/);
    assert.match(scope, /Standard Exclusions/);
  });

  it("Track 5: buildDrawingKnowledgeGraph indexes back-refs, orphan detail sheets, and dead callouts", () => {
    const graph = buildDrawingKnowledgeGraph({
      pageLabels: ["A-101 FLOOR PLAN", "A-501 WALL DETAILS", "A-502 ROOF DETAILS"],
      pageCount: 3,
      pageRuns: [
        {
          page: 0,
          runs: [
            { str: "SEE 3/A-501", x: 100, y: 200, width: 60, height: 10 },
            { str: "DETAIL 2/A-999", x: 100, y: 150, width: 70, height: 10 },
          ],
        },
        { page: 1, runs: [] },
        { page: 2, runs: [] },
      ],
      existingLinks: [],
      places: [],
    });

    assert.equal(graph.nodes.length, 3);
    assert.equal(graph.edges.length, 1);
    assert.equal(graph.backRefsByPage[1]?.length, 1);
    assert.equal(graph.backRefsByPage[1]![0]!.fromPage, 0);
    // A-502 has 0 inbound callouts -> flagged as orphan detail sheet
    assert.equal(graph.orphanDetailPages.length, 1);
    assert.equal(graph.orphanDetailPages[0]!.page, 2);
    // 2/A-999 is missing -> flagged in deadCallouts
    assert.ok(graph.deadCallouts.length >= 1);
    assert.match(formatDrawingGraphMarkdown(graph), /Drawing Knowledge Graph/);
  });
});
