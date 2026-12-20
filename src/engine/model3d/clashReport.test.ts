import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { buildClashPunchReportPdf, projectClashesTo2DPunchMarkups } from "./clashReport";
import type { BimClash } from "./clashCheck";

test("projectClashesTo2DPunchMarkups maps 3D clashes into linked 2D punch flags", () => {
  const clashes: BimClash[] = [
    {
      id: "c1",
      aNodeId: "b1",
      aName: "W14x22 Girder",
      aDiscipline: "Structural",
      bNodeId: "d1",
      bName: "Supply Duct",
      bDiscipline: "MEP",
      point: [3, 2.5, 2],
      overlapVolume: 0.125,
    },
  ];
  const flags = projectClashesTo2DPunchMarkups(
    clashes,
    [{ id: "pin-1", title: "Clash 1", status: "open", pos: [3, 2.5, 2], createdAt: 1 }],
    {
      modelBox: { min: [0, 0, 0], max: [6, 4, 4] },
      page: 0,
      pageWidth: 612,
      pageHeight: 792,
      layerId: "layer-1",
    },
  );
  assert.equal(flags.length, 1);
  assert.equal(flags[0]?.bimPinId, "pin-1");
  assert.equal(flags[0]?.punch?.priority, "high");
  assert.ok(flags[0]!.x > 250 && flags[0]!.x < 360);
});

test("buildClashPunchReportPdf builds a combined multi-page PDF with summary and punch items", async () => {
  const clashes: BimClash[] = [
    {
      id: "c1",
      aNodeId: "b1",
      aName: "W14x22 Girder",
      aDiscipline: "Structural",
      bNodeId: "d1",
      bName: "Supply Duct",
      bDiscipline: "MEP",
      point: [3, 2.5, 2],
      overlapVolume: 0.125,
    },
  ];
  const report = await buildClashPunchReportPdf({
    title: "Coordination Report",
    modelName: "Probe Villa",
    clashes,
    punchItems: [
      {
        id: "mk-1",
        number: "C-001",
        title: "Girder vs Duct",
        page: 0,
        x: 300,
        y: 400,
        trade: "Structural / MEP",
        priority: "high",
        punchStatus: "open",
        assignee: "Field Eng",
        dueDate: "2026-12-31",
        comments: "Lower duct 150mm",
        photos: [],
        createdAt: Date.now(),
      },
    ],
  });
  assert.ok(report.pageCount >= 2, `expected >= 2 pages, got ${report.pageCount}`);
  const parsed = await PDFDocument.load(report.bytes);
  assert.equal(parsed.getPageCount(), report.pageCount);
});
