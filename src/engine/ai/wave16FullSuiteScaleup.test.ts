import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { FHES, fixtureAbsent } from "../testing/fixtures.ts";
import {
  formatBatchTakeoffMarkdown,
  isTakeoffEligibleSheet,
  planBatchSetTakeoff,
} from "../measure/batchSheetTakeoff.ts";
import {
  buildOpeningDeductionMarkers,
  buildWallPartitionMarkups,
  detectInteriorWallPartitions,
  extractRoomInteriorCutouts,
} from "../measure/partitionAndCutoutTakeoff.ts";
import {
  computeTitleblockAlignmentOffset,
  matchSlipSheetPages,
  normalizeSheetKey,
  resnapMarkupToRevisedVectors,
} from "./slipSheetResnap.ts";
import { computeBidAlternatesAndRoomPivot } from "../measure/bidAlternatesAndRoomPivot.ts";
import { resolveAssemblies } from "../measure/assemblies.ts";
import type { AreaMarkup, Point } from "../scene/markup.ts";
import type { DocCalibration } from "../measure/calibration.ts";
import type { SubpathBounds } from "../geometry/contentPoints.ts";

const NO_FHES = fixtureAbsent(FHES);

function makeCal(ftPerPt = 1 / 18): DocCalibration {
  return {
    default: { unit: "foot", scaleX: ftPerPt, scaleY: ftPerPt, isAnisotropic: false },
    pages: {},
    regions: [],
  };
}

function makeRectSubpath(x: number, y: number, w: number, h: number): SubpathBounds {
  return {
    minX: x,
    minY: y,
    maxX: x + w,
    maxY: y + h,
    points: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
      { x, y },
    ],
  };
}

describe("Wave 16 — Full-Set Batch Auto-Takeoff, Partitions/Cutouts, Slip-Sheet Re-Snap & Estimating Bench", () => {
  it("Track 1: classifies eligible plan sheets vs cover/notes/schedule/detail sheets and formats summary", () => {
    assert.equal(isTakeoffEligibleSheet("G-001 COVER SHEET", "SHEET INDEX").eligible, false);
    assert.equal(isTakeoffEligibleSheet("A-501 DETAILS", "TYPICAL DETAILS").eligible, false);
    assert.equal(isTakeoffEligibleSheet("A-601", "DOOR SCHEDULE ROOM FINISH SCHEDULE").eligible, false);
    assert.equal(isTakeoffEligibleSheet("A-121 FLOOR PLAN", "LEVEL 1 FLOOR PLAN").eligible, true);
    assert.equal(isTakeoffEligibleSheet("S-121", "FRAMING PLAN").eligible, true);
    assert.equal(isTakeoffEligibleSheet("M-121", "HVAC SUPPLY AIR DUCT").eligible, true);

    const plan = planBatchSetTakeoff(
      [
        { page: 0, label: "G-001 COVER SHEET", text: "SHEET INDEX" },
        { page: 1, label: "A-121 FLOOR PLAN", text: "CLASSROOM 101" },
        { page: 2, label: "S-121 FRAMING PLAN", text: "W18x35" },
        { page: 3, label: "M-121 HVAC PLAN", text: "SA DUCT" },
      ],
      ["architectural", "mechanical"],
    );
    assert.equal(plan[0]!.eligible, false);
    assert.equal(plan[1]!.eligible, true);
    assert.equal(plan[2]!.eligible, false);
    assert.equal(plan[3]!.eligible, true);

    const md = formatBatchTakeoffMarkdown([
      { page: 1, sheetLabel: "A-121 FLOOR PLAN", discipline: "architectural", summary: "10 rooms", markupIds: ["a", "b"], status: "done" },
    ]);
    assert.match(md, /\[A-121 FLOOR PLAN\]\(#page:2\)/);
    assert.match(md, /\*\*Total placed:\*\* 2 markup\(s\)/);
  });

  it("Track 1 (FHES): plans eligible takeoff sheets across real bid set bookmarks/text", { skip: NO_FHES }, async () => {
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(fs.readFileSync(FHES)),
      disableFontFace: true,
    }).promise;
    try {
      const samplePages = [1, 12, 27, 40, 43, 66];
      const labels: Record<number, string> = {
        1: "G-001 COVER SHEET",
        12: "C-200 GRADING PLAN",
        27: "S-121 FRAMING PLAN",
        40: "A-121 FLOOR PLAN",
        43: "A-171 ROOM FINISH SCHEDULE",
        66: "M-121 MECHANICAL PLAN",
      };
      const sheets = [];
      for (const p1 of samplePages) {
        const pg = await doc.getPage(p1);
        const tc = await pg.getTextContent();
        const text = tc.items
          .map((it) => ("str" in it ? it.str : ""))
          .join(" ")
          .slice(0, 4000);
        sheets.push({ page: p1 - 1, label: labels[p1]!, text });
      }
      const plan = planBatchSetTakeoff(sheets);
      assert.equal(plan.find((s) => s.sheetLabel.startsWith("G-001"))?.eligible, false);
      assert.equal(plan.find((s) => s.sheetLabel.startsWith("C-200"))?.eligible, true);
      assert.equal(plan.find((s) => s.sheetLabel.startsWith("S-121"))?.eligible, true);
      assert.equal(plan.find((s) => s.sheetLabel.startsWith("A-121"))?.eligible, true);
      assert.equal(plan.find((s) => s.sheetLabel.startsWith("M-121"))?.eligible, true);
    } finally {
      await doc.cleanup();
    }
  });

  it("Track 2: detects parallel double-line partitions with wall tags, extracts room cutouts, and emits opening ticks", () => {
    const wallSubpaths: SubpathBounds[] = [
      {
        minX: 100,
        minY: 100,
        maxX: 260,
        maxY: 100,
        points: [{ x: 100, y: 100 }, { x: 260, y: 100 }],
      },
      {
        minX: 100,
        minY: 106,
        maxX: 260,
        maxY: 106,
        points: [{ x: 100, y: 106 }, { x: 260, y: 106 }],
      },
    ];
    const runs = [{ str: "P1", x: 175, y: 88, width: 16, height: 10 }];
    const proposals = detectInteriorWallPartitions(wallSubpaths, runs, makeCal(1 / 12), 0, {
      pageSize: { width: 1200, height: 800 },
    });
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0]!.wallType, "P1");
    assert.ok(Math.abs(proposals[0]!.points[0]!.y - 103) < 0.1, "expected centerline at y=103");
    const markups = buildWallPartitionMarkups(proposals, 0);
    assert.equal(markups[0]!.type, "polylength");
    assert.equal(markups[0]!.custom?.wallType, "P1");

    const roomPoly: Point[] = [
      { x: 0, y: 0 },
      { x: 400, y: 0 },
      { x: 400, y: 300 },
      { x: 0, y: 300 },
    ];
    const chase = makeRectSubpath(150, 120, 40, 40); // 1600 pt2 inside 120,000 pt2 (~1.3%)
    const outside = makeRectSubpath(450, 120, 40, 40);
    const cutouts = extractRoomInteriorCutouts(roomPoly, [chase, outside]);
    assert.equal(cutouts.length, 1);
    assert.equal(cutouts[0]!.length, 4);

    const ticks = buildOpeningDeductionMarkers(roomPoly, 3, 0, "CLASSROOM 101");
    assert.equal(ticks.length, 3);
    assert.equal(ticks[0]!.lineStyle, "dashed");
    assert.equal(ticks[0]!.custom?.openingDeduction, "true");
  });

  it("Track 3: matches slip-sheets by normalized NCS key, aligns via anchor text, and re-snaps shifted area markup", () => {
    assert.equal(normalizeSheetKey("A-121 Rev 2 - FLOOR PLAN"), "A-121");
    const matched = matchSlipSheetPages(
      [
        { page: 0, label: "A-121 Rev 0" },
        { page: 1, label: "S-121 Rev 0" },
      ],
      [
        { page: 0, label: "A-121 Rev 1 - Revised" },
        { page: 1, label: "A-122 New Mezzanine" },
      ],
    );
    assert.equal(matched.matched.length, 1);
    assert.equal(matched.matched[0]!.sheetKey, "A-121");
    assert.equal(matched.added.length, 1);
    assert.equal(matched.removed.length, 1);

    const offset = computeTitleblockAlignmentOffset(
      [{ str: "GRID-A1", x: 100, y: 50, width: 30, height: 10 }],
      [{ str: "GRID-A1", x: 112, y: 54, width: 30, height: 10 }],
    );
    assert.equal(offset.dx, 12);
    assert.equal(offset.dy, 4);
    assert.equal(offset.anchorCount, 1);

    const oldArea: AreaMarkup = {
      id: "mk-room-1",
      type: "area",
      page: 0,
      layerId: null,
      author: "user",
      createdAt: 0,
      subject: "Room 101",
      strokeColor: "#2563eb",
      fillColor: "#2563eb",
      strokeWidth: 1.5,
      strokeOpacity: 1,
      fillOpacity: 0.14,
      lineStyle: "solid",
      points: [
        { x: 100, y: 100 },
        { x: 300, y: 100 },
        { x: 300, y: 250 },
        { x: 100, y: 250 },
      ],
    };
    const revisedRightWall = makeRectSubpath(100, 100, 218, 150); // right wall moved +18 pt
    const resnap = resnapMarkupToRevisedVectors(oldArea, [revisedRightWall], {
      calibration: makeCal(1 / 12),
      maxSnapDistancePt: 24,
    });
    assert.ok(resnap, "expected resnap candidate");
    assert.ok(resnap!.movedVertices >= 2);
    assert.match(resnap!.deltaLabel, /Wall moved/);
    const updated = resnap!.updatedMarkup as AreaMarkup;
    assert.equal(Math.round(updated.points[1]!.x), 318);
  });

  it("Track 4: computes live Base Bid + Add/Deduct Alternates margin math for Estimating Bench", () => {
    const base: AreaMarkup = {
      id: "m1",
      type: "area",
      page: 0,
      layerId: null,
      author: "user",
      createdAt: 0,
      subject: "Floor",
      strokeColor: "#000",
      fillColor: "#000",
      strokeWidth: 1,
      strokeOpacity: 1,
      fillOpacity: 0.1,
      lineStyle: "solid",
      points: [
        { x: 0, y: 0 },
        { x: 120, y: 0 },
        { x: 120, y: 120 },
        { x: 0, y: 120 },
      ],
    };
    const alt: AreaMarkup = {
      ...base,
      id: "m2",
      custom: { bidAlternate: "Alt 1 Add Canopy" },
    };
    const res = computeBidAlternatesAndRoomPivot({
      markups: [base, alt],
      spaces: [],
      assemblies: resolveAssemblies(undefined),
      calibration: makeCal(1 / 12),
      overheadPct: 10,
      profitPct: 5,
    });
    assert.equal(res.alternates.length, 1);
    assert.equal(res.alternates[0]!.kind, "add");
  });
});
