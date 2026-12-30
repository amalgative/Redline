import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SubpathBounds } from "../geometry/contentPoints";
import {
  buildAutoTraceMarkup,
  tracePageVectorCandidates,
  traceVectorFromPoint,
} from "../measure/vectorAutoTrace";
import {
  buildLinked2D3DRfiPinPayload,
  computeStoreySectionBox,
  match2DSpaceTo3DStorey,
} from "../model3d/storeySectionSync";
import { DEFAULT_SECTION_STATE } from "../model3d/section";
import { buildAiaG702G703Xlsx, buildAiaG703Schedule, exportAiaG703Csv } from "../measure/bidWorkbook5d";
import {
  buildBidLevelingMatrix,
  buildBidLevelingXlsx,
  formatBidLevelingMarkdown,
  parseSubcontractorQuoteCsv,
} from "../measure/bidLeveling";
import { buildFieldProgressPhotoPin, summarizeFieldProgress } from "../measure/fieldProgress";
import {
  buildSubmittalCoverStampMarkups,
  buildSubmittalRecordPayload,
  recommendSubmittalDisposition,
} from "./submittalStamp";
import type { BidRollupSummary } from "../measure/bidRollup";
import type { SpecFinding } from "./specCrossCheck";

function subpathFromPoints(points: { x: number; y: number }[]): SubpathBounds {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
    points,
  };
}

describe("Competitive Leapfrog v2 — Track 1: Vector-Native Auto-Trace Takeoff", () => {
  it("traces connected CAD wall segments into an open polylength and closed loop into an area", () => {
    // Open L-shaped pipe run
    const pipeSubpaths: SubpathBounds[] = [
      subpathFromPoints([{ x: 100, y: 100 }, { x: 200, y: 100 }]),
      subpathFromPoints([{ x: 201, y: 100 }, { x: 201, y: 220 }]),
      subpathFromPoints([{ x: 201, y: 220 }, { x: 310, y: 220 }]),
      // Tiny text noise that should be filtered out
      subpathFromPoints([{ x: 102, y: 102 }, { x: 105, y: 102 }]),
    ];

    const openTrace = traceVectorFromPoint(pipeSubpaths, { x: 150, y: 104 }, { calibration: null, page: 0 });
    assert.ok(openTrace, "expected open vector trace");
    assert.equal(openTrace.recommendedKind, "polylength");
    assert.equal(openTrace.isClosed, false);
    assert.equal(openTrace.segmentCount, 3);
    assert.ok(openTrace.lengthPt > 300);

    const openMarkup = buildAutoTraceMarkup(openTrace, { page: 0, author: "Estimator" });
    assert.equal(openMarkup.type, "polylength");
    assert.equal(openMarkup.custom?.source, "vector-auto-trace");

    // Closed rectangular room boundary
    const roomSubpaths: SubpathBounds[] = [
      subpathFromPoints([{ x: 50, y: 50 }, { x: 250, y: 50 }]),
      subpathFromPoints([{ x: 250, y: 50 }, { x: 250, y: 200 }]),
      subpathFromPoints([{ x: 250, y: 200 }, { x: 50, y: 200 }]),
      subpathFromPoints([{ x: 50, y: 200 }, { x: 50, y: 50 }]),
    ];

    const candidates = tracePageVectorCandidates(roomSubpaths, { calibration: null, page: 0 });
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0]!.isClosed, true);
    assert.equal(candidates[0]!.recommendedKind, "area");
    assert.ok(candidates[0]!.areaPt2 > 29_000);

    const areaMarkup = buildAutoTraceMarkup(candidates[0]!, { page: 0, author: "Estimator" });
    assert.equal(areaMarkup.type, "area");
  });
});

describe("Competitive Leapfrog v2 — Track 2: Live 2D Floor-Plan ↔ 3D BIM Storey Sync", () => {
  it("matches a 2D Space to its 3D storey, slices a tight Z/Y section box, and builds linked 2D+3D RFI pin", () => {
    const storeys = [
      { id: "st-1", label: "Level 1", elevation: 0 },
      { id: "st-2", label: "Level 2", elevation: 4 },
      { id: "st-3", label: "Level 3", elevation: 8 },
    ];
    const match = match2DSpaceTo3DStorey(
      { name: "Level 2 Conference", bimStorey: undefined, bimRoomId: undefined, bimRoomName: undefined },
      storeys,
      [],
    );
    assert.equal(match.storey?.id, "st-2");

    const boxSync = computeStoreySectionBox(
      storeys,
      "Level 2",
      { min: [0, 0, 0], max: [20, 12, 20] },
      DEFAULT_SECTION_STATE,
    );
    assert.ok(boxSync);
    assert.equal(boxSync.section.boxEnabled, true);
    assert.ok((boxSync.section.minYPct ?? 0) >= 25 && (boxSync.section.minYPct ?? 0) <= 35);
    assert.ok((boxSync.section.maxYPct ?? 0) >= 65 && (boxSync.section.maxYPct ?? 0) <= 72);

    const linked = buildLinked2D3DRfiPinPayload({
      elementId: "wall-201",
      elementName: "Curtain Wall CW-04",
      pos3d: [5, 5.5, 8],
      page: 1,
      x2d: 200,
      y2d: 300,
      author: "Architect",
      storeyLabel: "Level 2",
    });
    assert.equal(linked.markup.type, "callout");
    assert.equal(linked.markup.bimElementId, "wall-201");
    assert.equal(linked.markup.bimPinId, linked.pin.id);
    assert.equal(linked.pin.linkedMarkupId, linked.markup.id);
  });
});

describe("Competitive Leapfrog v2 — Track 3: Subcontractor Bid Leveling Matrix", () => {
  const sampleSummary: BidRollupSummary = {
    groupBy: "csi",
    directSubtotal: 100_000,
    overheadPct: 0,
    overheadAmount: 0,
    profitPct: 0,
    profitAmount: 0,
    taxPct: 0,
    taxAmount: 0,
    grandTotal: 100_000,
    lines: [
      { key: "csi:03", label: "03 — Concrete", quantity: 100, unit: "CY", directCost: 40_000, markupIds: [] },
      { key: "csi:09", label: "09 — Finishes", quantity: 2000, unit: "SF", directCost: 60_000, markupIds: [] },
    ],
  };

  it("levels quotes against 5D baseline, auto-plugs scope gaps, flags >15% outliers, and exports .xlsx", () => {
    const baseline = buildAiaG703Schedule(sampleSummary, { projectTitle: "HQ Renovation" });
    const subA = parseSubcontractorQuoteCsv(
      "Apex Builders",
      "CSI,Description,Amount\n03 00 00,Concrete,38000\n09 00 00,Finishes,75000\n",
    );
    const subB = parseSubcontractorQuoteCsv(
      "Beacon Trades",
      "CSI,Description,Amount\n03 00 00,Concrete,39000\n", // Missing 09 Finishes -> scope gap!
    );

    const matrix = buildBidLevelingMatrix(baseline, [subA, subB], { outlierThresholdPct: 15 });
    assert.equal(matrix.bidders.length, 2);

    const apex = matrix.bidders.find((b) => b.bidderName === "Apex Builders")!;
    assert.equal(apex.scopeGapCount, 0);
    assert.equal(apex.outlierCount, 1); // 75k vs 60k = +25% > 15%
    assert.equal(apex.leveledTotal, 113_000);

    const beacon = matrix.bidders.find((b) => b.bidderName === "Beacon Trades")!;
    assert.equal(beacon.scopeGapCount, 1);
    assert.equal(beacon.scopePlugTotal, 60_000);
    assert.equal(beacon.leveledTotal, 99_000);
    assert.equal(matrix.apparentLowBidder, "Beacon Trades");

    const md = formatBidLevelingMarkdown(matrix);
    assert.ok(md.includes("Beacon Trades"));
    assert.ok(md.includes("Apparent Low"));

    const xlsx = buildBidLevelingXlsx(matrix);
    assert.equal(xlsx[0], 0x50); // 'P'
    assert.equal(xlsx[1], 0x4b); // 'K' (valid ZIP/OOXML)
    const text = new TextDecoder().decode(xlsx);
    assert.ok(text.includes("Bid Leveling Matrix"));
    assert.ok(text.includes("Bidder Summary"));
    assert.ok(text.includes("SUM("));
  });
});

describe("Competitive Leapfrog v2 — Track 4: Field Progress Walk & Pay-App % Complete Loop", () => {
  it("rolls up Field Progress Photo Pins into AIA G702/G703 % Complete, Stored Materials, and .xlsx", () => {
    const pin = buildFieldProgressPhotoPin({
      page: 0,
      x: 120,
      y: 220,
      author: "Superintendent",
      percentComplete: 60,
      storedMaterials: 5_000,
      csiDivision: "09",
      spaceName: "Lobby",
      headingDeg: 135,
    });
    assert.equal(pin.type, "callout");
    assert.equal(pin.custom?.percentComplete, "60");
    assert.equal(pin.custom?.storedMaterials, "5000");

    const fieldSummary = summarizeFieldProgress([pin]);
    assert.equal(fieldSummary.taggedCount, 1);
    assert.equal(fieldSummary.photoPinCount, 1);
    assert.equal(fieldSummary.progressByKey["csi:09"]?.percentComplete, 60);
    assert.equal(fieldSummary.progressByKey["csi:09"]?.storedMaterials, 5_000);

    const summary: BidRollupSummary = {
      groupBy: "csi",
      directSubtotal: 100_000,
      overheadPct: 0,
      overheadAmount: 0,
      profitPct: 0,
      profitAmount: 0,
      taxPct: 0,
      taxAmount: 0,
      grandTotal: 100_000,
      lines: [
        { key: "csi:09", label: "09 — Finishes", quantity: 1000, unit: "SF", directCost: 100_000, markupIds: [] },
      ],
    };

    const sov = buildAiaG703Schedule(summary, {
      projectTitle: "Pay App #3",
      retainagePct: 10,
      progressByKey: fieldSummary.progressByKey,
    });
    assert.equal(sov.rows[0]!.percentComplete, 60);
    assert.equal(sov.rows[0]!.storedMaterials, 5_000);
    assert.equal(sov.rows[0]!.workCompleted, 65_000);
    assert.equal(sov.rows[0]!.balanceToFinish, 35_000);
    assert.equal(sov.rows[0]!.retainage, 6_500);

    const csv = exportAiaG703Csv(sov);
    assert.ok(csv.includes("65000.00"));
    assert.ok(csv.includes("35000.00"));

    const xlsx = buildAiaG702G703Xlsx(sov);
    assert.equal(xlsx[0], 0x50);
    assert.equal(xlsx[1], 0x4b);
    const xmlStr = new TextDecoder().decode(xlsx);
    assert.ok(xmlStr.includes("Stored Materials"));
    assert.ok(xmlStr.includes("% Complete"));
  });
});

describe("Competitive Leapfrog v2 — Track 5: Spec-Driven Submittal Review & Cover-Sheet Stamp", () => {
  it("recommends disposition, generates undoable cover-sheet stamp markups, and builds Record payload", () => {
    const findings: SpecFinding[] = [
      {
        id: "f-1",
        severity: "critical",
        specSection: "08 11 13",
        title: "Missing UL 10C fire rating certification",
        requirement: "Doors must carry UL 10C 90-minute listing.",
        drawingEvidence: "Submittal omits UL 10C test report.",
        trade: "Architectural",
        suggestedAction: "Provide UL 10C 90-minute test certificate.",
        source: "local",
      },
      {
        id: "f-2",
        severity: "warning",
        specSection: "08 11 13",
        title: "Verify 16 ga frame thickness",
        requirement: "16 ga cold-rolled steel.",
        drawingEvidence: "Cut sheet shows 18 ga standard.",
        trade: "Architectural",
        suggestedAction: "Confirm 16 ga upgrade.",
        source: "local",
      },
    ];

    const rec = recommendSubmittalDisposition(findings);
    assert.equal(rec, "revise-and-resubmit");

    const markups = buildSubmittalCoverStampMarkups({
      disposition: rec,
      findings,
      specLabel: "Section 08 11 13",
      submittalLabel: "HM Doors Submittal Rev 1",
      author: "Reviewer",
      page: 0,
    });
    assert.equal(markups.length, 2);
    assert.equal(markups[0]!.type, "rectangle");
    assert.equal(markups[1]!.type, "text");
    assert.equal(markups[0]!.groupId, markups[1]!.groupId);
    assert.ok(markups[1]!.type === "text" && markups[1]!.content.includes("REVISE & RESUBMIT"));
    assert.ok(markups[1]!.type === "text" && markups[1]!.content.includes("UL 10C"));

    const payload = buildSubmittalRecordPayload({
      disposition: rec,
      findings,
      specLabel: "Section 08 11 13",
      submittalLabel: "HM Doors Submittal Rev 1",
      author: "Reviewer",
    });
    assert.equal(payload.schema, "amalgative.record.submittal-review.v1");
    assert.equal(payload.criticalCount, 1);
    assert.equal(payload.warningCount, 1);
    assert.equal(payload.items.length, 2);
  });
});
