import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from "pdf-lib";
import { normalizeSequenceSnapshot } from "../../ipc/sequenceClient.ts";
import {
  extractAwardedSubQuotesFromSequenceSnapshot,
  extractPayAppRollForwardFromSequenceSnapshot,
} from "../measure/sequence5dSync.ts";
import {
  analyzeEarthworkAndRoofSlope,
  formatEarthworkAndSlopeMarkdown,
} from "../measure/earthworkAndSlopeTakeoff.ts";
import {
  formatScheduleTakeoffMarkdown,
  generateScheduleDrivenRoomTakeoffs,
} from "../measure/scheduleDrivenTakeoff.ts";
import {
  applyTypicalMultipliersToMarkups,
  detectTypicalMultipliers,
  effectiveMarkupMultiplier,
} from "../measure/typicalFloorMatrix.ts";
import { BUILTIN_TAKEOFF_ASSEMBLIES, rollupAssemblies } from "../measure/assemblies.ts";
import { buildTradeTakeoffPlanPdf } from "../measure/tradeTakeoffPlanPdf.ts";
import type { DocCalibration } from "../measure/calibration.ts";
import type { AreaMarkup, Markup } from "../scene/markup.ts";
import type { Space } from "../spaces/spaces.ts";

const ONE_PT_EQ_ONE_FT_CAL: DocCalibration = {
  default: { scaleX: 1, scaleY: 1, unit: "foot", name: "1pt = 1ft", isAnisotropic: false },
  pages: {},
  regions: [],
};

function makeArea(id: string, pts: { x: number; y: number }[], extra?: Partial<AreaMarkup>): AreaMarkup {
  return {
    id,
    type: "area",
    page: 0,
    layerId: null,
    author: "Estimator",
    createdAt: 1,
    strokeColor: "#0d9488",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: "#0d9488",
    fillOpacity: 0.15,
    lineStyle: "solid",
    points: pts,
    subject: "Site Grading Pad",
    ...extra,
  };
}

describe("Wave 10 — Competitive Leapfrog v4 + Closed-Loop 5D Suite", () => {
  it("Track 1: pulls Sequence Pay-App roll-forward and awarded subcontractor quotes back into Redline", () => {
    const mk = makeArea(
      "mk-09",
      [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
      { custom: { csiDivision: "09" } },
    );

    const sovSnap = normalizeSequenceSnapshot(
      {
        title: "Pay App #1",
        columns: [
          { id: "c1", name: "Markup ID" },
          { id: "c2", name: "CSI Code" },
          { id: "c3", name: "% Complete" },
          { id: "c4", name: "Work Completed" },
          { id: "c5", name: "Stored Materials" },
        ],
        rows: [{ id: "r1" }],
        cells: [
          { rowId: "r1", columnId: "c1", value: "mk-09" },
          { rowId: "r1", columnId: "c2", value: "09 00 00" },
          { rowId: "r1", columnId: "c3", display: "65%", rawValue: 65 },
          { rowId: "r1", columnId: "c4", display: "$6,500.00", rawValue: 6500 },
          { rowId: "r1", columnId: "c5", display: "$1,200.00", rawValue: 1200 },
        ],
      },
      "room-1",
      "sov-5d",
    );

    const pulledPay = extractPayAppRollForwardFromSequenceSnapshot(sovSnap, [mk], { rollForwardPeriod: true });
    assert.equal(pulledPay.rows.length, 1);
    assert.equal(pulledPay.markupUpdates.length, 1);
    assert.equal(pulledPay.markupUpdates[0]!.after.status, "In Progress");
    assert.equal(pulledPay.markupUpdates[0]!.after.custom?.percentComplete, "65");
    assert.equal(pulledPay.markupUpdates[0]!.after.custom?.previousCompleted, "6500");
    assert.equal(pulledPay.markupUpdates[0]!.after.custom?.storedMaterials, "1200");
    assert.equal(pulledPay.progressByKey["csi:09"]?.previousCompleted, 6500);

    const lvlSnap = normalizeSequenceSnapshot(
      {
        title: "Bid Leveling",
        columns: [
          { id: "c1", name: "CSI Code" },
          { id: "c2", name: "Scope Description" },
          { id: "c3", name: "Alpha Drywall" },
          { id: "c4", name: "Beta Drywall" },
          { id: "c5", name: "Awarded Bidder" },
        ],
        rows: [{ id: "r1" }],
        cells: [
          { rowId: "r1", columnId: "c1", value: "09 00 00" },
          { rowId: "r1", columnId: "c2", value: "Finishes" },
          { rowId: "r1", columnId: "c3", display: "$11,200", rawValue: 11200 },
          { rowId: "r1", columnId: "c4", display: "$10,400", rawValue: 10400 },
          { rowId: "r1", columnId: "c5", value: "Beta Drywall" },
        ],
      },
      "room-1",
      "bid-leveling",
    );

    const pulledAwards = extractAwardedSubQuotesFromSequenceSnapshot(lvlSnap, [mk]);
    assert.equal(pulledAwards.quotes.length, 2);
    assert.equal(pulledAwards.awards.length, 1);
    assert.equal(pulledAwards.awards[0]!.awardedBidder, "Beta Drywall");
    assert.equal(pulledAwards.awards[0]!.awardedAmount, 10400);
    assert.equal(pulledAwards.markupUpdates[0]!.after.custom?.awardedBidder, "Beta Drywall");
  });

  it("Track 2: computes Civil Cut/Fill Earthwork CY and applies detected Pitched Roof slope", () => {
    // 90ft x 90ft = 8,100 SF; +3ft uniform fill => 24,300 CF / 27 = 900.0 CY Fill
    const pad = makeArea("pad-1", [
      { x: 0, y: 0 },
      { x: 90, y: 0 },
      { x: 90, y: 90 },
      { x: 0, y: 90 },
    ]);
    const roof = makeArea(
      "roof-1",
      [
        { x: 200, y: 0 },
        { x: 300, y: 0 },
        { x: 300, y: 50 },
        { x: 200, y: 50 },
      ],
      { subject: "Main Gable Roof" },
    );

    const res = analyzeEarthworkAndRoofSlope({
      markups: [pad, roof],
      page: 0,
      calibration: ONE_PT_EQ_ONE_FT_CAL,
      textRuns: [
        { str: "EX 100.0", x: 10, y: 10, width: 30, height: 10 },
        { str: "FG 103.0", x: 50, y: 50, width: 30, height: 10 },
        { str: "ROOF PITCH 6:12", x: 230, y: 20, width: 50, height: 10 },
      ],
    });

    assert.equal(res.earthworkZones.length, 1);
    assert.equal(res.earthworkZones[0]!.fillCy, 900);
    assert.equal(res.earthworkZones[0]!.cutCy, 0);
    assert.equal(res.earthworkZones[0]!.importCy, 1000); // 900 / 0.90 shrink
    assert.equal(res.slopedRoofs.length, 1);
    assert.equal(res.slopedRoofs[0]!.slope.unit, "pitch");
    assert.equal(res.slopedRoofs[0]!.slope.value, 6);
    assert.ok(Math.abs(res.slopedRoofs[0]!.multiplier - 1.118) < 0.001);
    const roofAfter = res.markupUpdates.find((u) => u.before.id === "roof-1")!.after;
    assert.deepEqual(roofAfter.slope, { unit: "pitch", value: 6 });
    assert.ok(formatEarthworkAndSlopeMarkdown(res).includes("900.0"));
  });

  it("Track 3: parses Room Finish & Door schedules, deducts openings, and emits room takeoffs", () => {
    const spaces: Space[] = [
      {
        id: "sp-101",
        name: "101 Conference",
        page: 0,
        color: "#1e88e5",
        points: [
          { x: 0, y: 0 },
          { x: 20, y: 0 },
          { x: 20, y: 15 },
          { x: 0, y: 15 },
        ],
      },
    ];

    const res = generateScheduleDrivenRoomTakeoffs({
      spaces,
      existingMarkups: [],
      page: 0,
      calibration: ONE_PT_EQ_ONE_FT_CAL,
      author: "Estimator",
      textRuns: [
        // Room Finish Schedule row
        { str: "101", x: 300, y: 400 },
        { str: "Conference", x: 340, y: 400 },
        { str: "CPT-1", x: 420, y: 400 },
        { str: "RB-1", x: 470, y: 400 },
        { str: "PT-1", x: 510, y: 400 },
        { str: "ACT-1", x: 550, y: 400 },
        { str: "10'-0\"", x: 600, y: 400 },
        // Door Schedule row
        { str: "D101", x: 300, y: 340 },
        { str: "3'-0\" x 7'-0\"", x: 360, y: 340 },
        // Door tag placed on room perimeter
        { str: "D101", x: 10, y: 1 },
      ],
    });

    assert.equal(res.matchedRooms.length, 1);
    assert.equal(res.matchedRooms[0]!.deductedOpeningSqFt, 21); // 3 x 7
    assert.equal(res.markups.length, 4); // floor, ceiling, base, wall
    const wallMk = res.markups.find((m) => m.custom?.finishRole === "wall")!;
    // Perimeter = 70 ft; ceiling = 10 ft; effective height = 10 - 21/70 = 9.70 ft
    assert.equal(wallMk.depth, 9.7);
    const ceilMk = res.markups.find((m) => m.custom?.finishRole === "ceiling")!;
    assert.equal(ceilMk.assemblyId, "act-ceiling");
    assert.ok(formatScheduleTakeoffMarkdown(res).includes("101 Conference"));
  });

  it("Track 4: detects Typical-Floor & Repeating Unit multipliers and scales rollupAssemblies", () => {
    const spaces: Space[] = [
      {
        id: "sp-u1",
        name: "UNIT B1 (x8)",
        page: 0,
        color: "#2e9e4f",
        points: [
          { x: 0, y: 0 },
          { x: 50, y: 0 },
          { x: 50, y: 50 },
          { x: 0, y: 50 },
        ],
      },
    ];

    const detected = detectTypicalMultipliers({
      pages: [
        {
          page: 0,
          sheetLabel: "A1.04",
          textRuns: [{ str: "LEVELS 4-18 TYPICAL FLOOR PLAN" }],
        },
      ],
      spaces,
    });
    assert.equal(detected.length, 2);
    assert.equal(detected[0]!.multiplier, 15); // 18 - 4 + 1
    assert.equal(detected[1]!.multiplier, 8);

    const slab = makeArea(
      "slab-1",
      [
        { x: 5, y: 5 },
        { x: 15, y: 5 },
        { x: 15, y: 15 },
        { x: 5, y: 15 },
      ],
      { assemblyId: "act-ceiling" },
    );
    const baseBom = rollupAssemblies([slab], BUILTIN_TAKEOFF_ASSEMBLIES, ONE_PT_EQ_ONE_FT_CAL);
    const applied = applyTypicalMultipliersToMarkups([slab], spaces, detected);
    assert.equal(applied.touchedCount, 1);
    assert.equal(effectiveMarkupMultiplier(applied.after[0]!), 120); // 15 * 8

    const scaledBom = rollupAssemblies(applied.after, BUILTIN_TAKEOFF_ASSEMBLIES, ONE_PT_EQ_ONE_FT_CAL);
    assert.equal(scaledBom[0]!.quantity, Number((baseBom[0]!.quantity * 120).toFixed(4)));
    assert.equal(scaledBom[0]!.totalCost, Number((baseBom[0]!.totalCost * 120).toFixed(2)));
  });

  it("Track 5: buildTradeTakeoffPlanPdf stamps per-sheet color legends with /URI deep links", async () => {
    const src = await PDFDocument.create();
    src.addPage([612, 792]);
    const pdfBytes = await src.save();

    const markups: Markup[] = [
      makeArea(
        "m-ceil-1",
        [
          { x: 60, y: 60 },
          { x: 160, y: 60 },
          { x: 160, y: 160 },
          { x: 60, y: 160 },
        ],
        {
          subject: "2x4 ACT Ceiling",
          assemblyId: "act-ceiling",
          custom: { csiDivision: "09" },
        },
      ),
    ];

    const out = await buildTradeTakeoffPlanPdf({
      pdfBytes,
      projectTitle: "Medical Office Tower",
      docName: "A201-RCP.pdf",
      markups,
      assemblies: BUILTIN_TAKEOFF_ASSEMBLIES,
      calibration: ONE_PT_EQ_ONE_FT_CAL,
    });

    assert.equal(out.stampedSheetCount, 1);
    assert.equal(out.legendRowCount, 1);
    const parsed = await PDFDocument.load(out.pdfBytes);
    const annots = parsed.getPage(0).node.lookup(PDFName.of("Annots"), PDFArray);
    assert.ok(annots && annots.size() >= 1);
    const first = parsed.context.lookup(annots.get(0), PDFDict);
    const action = first.lookup(PDFName.of("A"), PDFDict);
    const uri = action.lookup(PDFName.of("URI"), PDFString);
    assert.ok(uri.decodeText().includes("amalgative-redline://punch?markupId=m-ceil-1&page=1"));
  });
});
