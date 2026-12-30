import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { CHARLES, FHES, fixtureAbsent } from "../testing/fixtures.ts";
import { applyMatrix, isIdentity, normalizeQuarter, userToCanonical } from "../export/pageTransform.ts";
import { subpathsFromOperatorList } from "../geometry/contentPoints.ts";
import { tracePageVectorCandidates } from "../measure/vectorAutoTrace.ts";
import { analyzeEarthworkAndRoofSlope } from "../measure/earthworkAndSlopeTakeoff.ts";
import { analyzeStructuralConcreteAndSteel } from "../measure/structuralConcreteTakeoff.ts";
import { generateScheduleDrivenRoomTakeoffs } from "../measure/scheduleDrivenTakeoff.ts";
import { analyzeMepLinearNetwork } from "../measure/mepNetworkTakeoff.ts";
import type { AreaMarkup, LengthMarkup, PolylengthMarkup } from "../scene/markup.ts";
import type { DocCalibration } from "../measure/calibration.ts";

const NO_FHES = fixtureAbsent(FHES);
const NO_CHARLES = fixtureAbsent(CHARLES);

function makeCal(scaleXFtPerPt: number): DocCalibration {
  return {
    default: {
      unit: "foot",
      scaleX: scaleXFtPerPt,
      scaleY: scaleXFtPerPt,
      isAnisotropic: false,
    },
    pages: {},
    regions: [],
  };
}

async function loadPdfTextRuns(doc: pdfjs.PDFDocumentProxy, pageNum1: number) {
  const page = await doc.getPage(pageNum1);
  const tc = await page.getTextContent();
  const view = page.view as [number, number, number, number];
  const toCanonical = userToCanonical(
    { x0: view[0], y0: view[1], x1: view[2], y1: view[3] },
    normalizeQuarter(page.rotate ?? 0),
  );
  const identity = isIdentity(toCanonical);
  return (tc.items as Array<{ str?: string; transform?: number[]; width?: number; height?: number }>)
    .filter((it) => typeof it.str === "string" && it.str.trim().length > 0 && Array.isArray(it.transform))
    .map((it) => {
      const tx = it.transform!;
      if (identity) {
        return { str: it.str!, x: tx[4]!, y: tx[5]!, width: it.width ?? 0, height: it.height ?? 10 };
      }
      const w = it.width ?? 0;
      const h = it.height || Math.hypot(tx[2]!, tx[3]!) || 10;
      const advLen = Math.hypot(tx[0]!, tx[1]!) || 1;
      const ascLen = Math.hypot(tx[2]!, tx[3]!) || 1;
      const ux = tx[0]! / advLen, uy = tx[1]! / advLen;
      const vx = tx[2]! / ascLen, vy = tx[3]! / ascLen;
      const p0 = applyMatrix(toCanonical, tx[4]!, tx[5]!);
      const p1 = applyMatrix(toCanonical, tx[4]! + ux * w, tx[5]! + uy * w);
      const p2 = applyMatrix(toCanonical, tx[4]! + vx * h, tx[5]! + vy * h);
      const p3 = applyMatrix(toCanonical, tx[4]! + ux * w + vx * h, tx[5]! + uy * w + vy * h);
      const minX = Math.min(p0.x, p1.x, p2.x, p3.x);
      const maxX = Math.max(p0.x, p1.x, p2.x, p3.x);
      const minY = Math.min(p0.y, p1.y, p2.y, p3.y);
      const maxY = Math.max(p0.y, p1.y, p2.y, p3.y);
      return { str: it.str!, x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(1, maxY - minY) };
    });
}

async function loadPdfSubpaths(doc: pdfjs.PDFDocumentProxy, pageNum1: number) {
  const page = await doc.getPage(pageNum1);
  const opList = await page.getOperatorList();
  return subpathsFromOperatorList(
    { fnArray: Array.from(opList.fnArray), argsArray: opList.argsArray as unknown[] },
    pdfjs.OPS as unknown as Record<string, number>,
    { keepVerticesIn: { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 } },
  );
}

describe("Real-Drawing Takeoff Validation (FHES Bid Set & Charles Drive CAD)", () => {
  it("FHES C-200 (p.12) & A-131 (p.41): parses Civil 3D grading spots and fractional low-slope roof pitch", { skip: NO_FHES }, async () => {
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(fs.readFileSync(FHES)),
      disableFontFace: true,
    }).promise;

    try {
      // C-200 Grading Plan (/Rotate 270 -> canonical 3024x2160; 1" = 20' -> 20/72 ft/pt)
      const runs12 = await loadPdfTextRuns(doc, 12);
      const legendSpot = runs12.find((r) => /S:\s*181\.98/.test(r.str));
      const expansionSpot = runs12.find((r) => /S:\s*171\.65/.test(r.str));
      assert.ok(legendSpot && legendSpot.y < 300, "legend S: 181.98 should sit at bottom in canonical space");
      assert.ok(
        expansionSpot && expansionSpot.x > 1950 && expansionSpot.y > 900,
        "proposed expansion S: 171.65 should sit on right-side addition pad in canonical space",
      );
      const gradingZone: AreaMarkup = {
        id: "fhes-c200-zone",
        type: "area",
        page: 11,
        layerId: null,
        author: "Estimator",
        createdAt: 0,
        strokeColor: "#16a34a",
        strokeWidth: 2,
        strokeOpacity: 1,
        fillColor: "#16a34a",
        fillOpacity: 0.14,
        lineStyle: "solid",
        subject: "Classroom Expansion Grading",
        points: [
          { x: 1960, y: 900 },
          { x: 2470, y: 900 },
          { x: 2470, y: 1560 },
          { x: 1960, y: 1560 },
        ],
      };
      const ew = analyzeEarthworkAndRoofSlope({
        markups: [gradingZone],
        page: 11,
        textRuns: runs12,
        calibration: makeCal(20 / 72),
      });
      assert.equal(ew.earthworkZones.length, 1);
      assert.ok(ew.earthworkZones[0]!.existingSpots >= 5, `expected >=5 existing spots, got ${ew.earthworkZones[0]!.existingSpots}`);
      assert.ok(ew.earthworkZones[0]!.proposedSpots >= 10, `expected >=10 proposed spots, got ${ew.earthworkZones[0]!.proposedSpots}`);
      assert.ok(ew.totalFillCy > 50 && ew.totalFillCy < 5000, `expected realistic fill CY, got ${ew.totalFillCy}`);

      // A-131 Roof Plan (3/16" = 1'-0" -> 1 / (72 * 3/16) = 1 / 13.5 ft/pt)
      const runs41 = await loadPdfTextRuns(doc, 41);
      const roofArea: AreaMarkup = {
        id: "fhes-a131-roof",
        type: "area",
        page: 40,
        layerId: null,
        author: "Estimator",
        createdAt: 0,
        strokeColor: "#0284c7",
        strokeWidth: 2,
        strokeOpacity: 1,
        fillColor: "#0284c7",
        fillOpacity: 0.14,
        lineStyle: "solid",
        subject: "FHES Addition Roof",
        points: [
          { x: 300, y: 300 },
          { x: 2400, y: 300 },
          { x: 2400, y: 1800 },
          { x: 300, y: 1800 },
        ],
      };
      const roof = analyzeEarthworkAndRoofSlope({
        markups: [roofArea],
        page: 40,
        textRuns: runs41,
        calibration: makeCal(1 / 13.5),
      });
      assert.equal(roof.slopedRoofs.length, 1);
      assert.equal(roof.slopedRoofs[0]!.slope.unit, "pitch");
      assert.ok(
        roof.slopedRoofs[0]!.slope.value === 0.25 || roof.slopedRoofs[0]!.slope.value === 0.5,
        `expected low-slope 0.25:12 or 0.5:12, got ${roof.slopedRoofs[0]!.slope.value}:12`,
      );
    } finally {
      await doc.cleanup();
    }
  });

  it("FHES S-121 (p.27) & S-131 (p.28): parses 4\" SOG + #4 @ 18\" EW, W-shapes, and HSS tube steel", { skip: NO_FHES }, async () => {
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(fs.readFileSync(FHES)),
      disableFontFace: true,
    }).promise;

    try {
      const runs27 = await loadPdfTextRuns(doc, 27);
      const runs28 = await loadPdfTextRuns(doc, 28);
      const hssRun = runs27.find((r) => /HSS5X5x3\/8/i.test(r.str));
      const w18Run = runs27.find((r) => /W18x35/i.test(r.str));
      const w16Run = runs28.find((r) => /W16x26/i.test(r.str));
      assert.ok(hssRun && w18Run && w16Run, "expected HSS5X5x3/8, W18x35, and W16x26 on FHES S-121/S-131");

      const slab: AreaMarkup = {
        id: "fhes-s121-slab",
        type: "area",
        page: 26,
        layerId: null,
        author: "Estimator",
        createdAt: 0,
        strokeColor: "#64748b",
        strokeWidth: 2,
        strokeOpacity: 1,
        fillColor: "#64748b",
        fillOpacity: 0.14,
        lineStyle: "solid",
        subject: "L01 Classroom SOG",
        points: [
          { x: 750, y: 1650 },
          { x: 1200, y: 1650 },
          { x: 1200, y: 1920 },
          { x: 750, y: 1920 },
        ],
      };
      const hssBeam: LengthMarkup = {
        id: "fhes-s121-hss",
        type: "length",
        page: 26,
        layerId: null,
        author: "Estimator",
        createdAt: 0,
        strokeColor: "#7c3aed",
        strokeWidth: 2,
        strokeOpacity: 1,
        fillColor: null,
        fillOpacity: 0,
        lineStyle: "solid",
        subject: "HSS Tube Framing",
        x1: hssRun.x - 100,
        y1: hssRun.y,
        x2: hssRun.x + 170,
        y2: hssRun.y,
      };
      const w18Beam: LengthMarkup = {
        id: "fhes-s121-w18",
        type: "length",
        page: 26,
        layerId: null,
        author: "Estimator",
        createdAt: 0,
        strokeColor: "#2563eb",
        strokeWidth: 2,
        strokeOpacity: 1,
        fillColor: null,
        fillOpacity: 0,
        lineStyle: "solid",
        subject: "L02 Wide-Flange Girder",
        x1: w18Run.x - 120,
        y1: w18Run.y,
        x2: w18Run.x + 150,
        y2: w18Run.y,
      };

      const res27 = analyzeStructuralConcreteAndSteel({
        markups: [slab, hssBeam, w18Beam],
        page: 26,
        textRuns: runs27,
        calibration: makeCal(1 / 13.5),
      });
      assert.equal(res27.rows.length, 3);
      assert.ok(res27.totalConcreteCy > 5, `expected >5 CY concrete, got ${res27.totalConcreteCy}`);
      assert.ok(res27.totalRebarTons > 0.1, `expected rebar tons > 0.1, got ${res27.totalRebarTons}`);
      assert.ok(res27.rows.some((r) => r.callout === "HSS5X5X3/8" && r.steelLbs > 300));
      assert.ok(res27.rows.some((r) => r.callout === "W18X35" && r.steelLbs > 500));

      const w16Beam: LengthMarkup = {
        id: "fhes-s131-w16",
        type: "length",
        page: 27,
        layerId: null,
        author: "Estimator",
        createdAt: 0,
        strokeColor: "#0ea5e9",
        strokeWidth: 2,
        strokeOpacity: 1,
        fillColor: null,
        fillOpacity: 0,
        lineStyle: "solid",
        subject: "Roof Beam",
        x1: w16Run.x - 135,
        y1: w16Run.y,
        x2: w16Run.x + 135,
        y2: w16Run.y,
      };
      const res28 = analyzeStructuralConcreteAndSteel({
        markups: [w16Beam],
        page: 27,
        textRuns: runs28,
        calibration: makeCal(1 / 13.5),
      });
      assert.equal(res28.rows.length, 1);
      assert.equal(res28.rows[0]!.callout, "W16X26");
      assert.ok(res28.totalSteelTons > 0.2);
    } finally {
      await doc.cleanup();
    }
  });

  it("FHES A-171 (p.43): parses commercial Room Finish Schedule cleanly and rejects legend rows", { skip: NO_FHES }, async () => {
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(fs.readFileSync(FHES)),
      disableFontFace: true,
    }).promise;

    try {
      const runs43 = await loadPdfTextRuns(doc, 43);
      const res = generateScheduleDrivenRoomTakeoffs({
        spaces: [
          { id: "sp-180", name: "180 VEST", page: 42, color: "#d97706", points: [{ x: 300, y: 400 }, { x: 400, y: 400 }, { x: 400, y: 500 }, { x: 300, y: 500 }] },
          { id: "sp-182", name: "182 CLASSROOM", page: 42, color: "#0d9488", points: [{ x: 450, y: 400 }, { x: 850, y: 400 }, { x: 850, y: 800 }, { x: 450, y: 800 }] },
          { id: "sp-183", name: "183 PRE-K CLASSROOM", page: 42, color: "#2563eb", points: [{ x: 900, y: 400 }, { x: 1300, y: 400 }, { x: 1300, y: 800 }, { x: 900, y: 800 }] },
          { id: "sp-183-1", name: "183.1 PRE-K TOILET", page: 42, color: "#7c3aed", points: [{ x: 900, y: 820 }, { x: 1020, y: 820 }, { x: 1020, y: 940 }, { x: 900, y: 940 }] },
          { id: "sp-184", name: "184 TOILET", page: 42, color: "#dc2626", points: [{ x: 1050, y: 820 }, { x: 1170, y: 820 }, { x: 1170, y: 940 }, { x: 1050, y: 940 }] },
        ],
        existingMarkups: [],
        textRuns: runs43,
        page: 42,
        calibration: makeCal(1 / 13.5),
        author: "Estimator",
      });

      assert.equal(res.parsedRooms.length, 14, `expected 14 real schedule rooms, got ${res.parsedRooms.length}: ${res.parsedRooms.map((r) => r.roomNo + " " + r.roomName).join(", ")}`);
      assert.equal(res.matchedRooms.length, 5);
      const byId = new Map(res.matchedRooms.map((r) => [r.spaceId, r]));
      assert.equal(byId.get("sp-180")?.floorFinish, "WOM-1");
      assert.equal(byId.get("sp-180")?.baseFinish, "RB-1");
      assert.equal(byId.get("sp-182")?.floorFinish, "PCONC-1");
      assert.equal(byId.get("sp-183")?.floorFinish, "RF-1");
      assert.equal(byId.get("sp-183-1")?.floorFinish, "CT-1");
      assert.equal(byId.get("sp-183-1")?.baseFinish, "CT-2");
      assert.equal(byId.get("sp-184")?.floorFinish, "PCONC-1");
      assert.equal(byId.get("sp-184")?.baseFinish, "CT-3");
      assert.ok(res.markups.length >= 15);
    } finally {
      await doc.cleanup();
    }
  });

  it("FHES M-121 (p.66) & A-121 (p.40) + Charles Drive (p.2, p.4): traces CAD vectors and detects MEP risers", { skip: NO_FHES ?? NO_CHARLES }, async () => {
    const fhes = await pdfjs.getDocument({
      data: new Uint8Array(fs.readFileSync(FHES)),
      disableFontFace: true,
    }).promise;
    const charles = await pdfjs.getDocument({
      data: new Uint8Array(fs.readFileSync(CHARLES)),
      disableFontFace: true,
    }).promise;

    try {
      const runs66 = await loadPdfTextRuns(fhes, 66);
      const shaftRun = runs66.find((r) => /UP IN SHAFT/i.test(r.str));
      assert.ok(shaftRun, "expected 'UP IN SHAFT' riser callout on FHES M-121");

      const mainDuct: PolylengthMarkup = {
        id: "fhes-m121-main",
        type: "polylength",
        page: 65,
        layerId: null,
        author: "Estimator",
        createdAt: 0,
        strokeColor: "#0284c7",
        strokeWidth: 2,
        strokeOpacity: 1,
        fillColor: null,
        fillOpacity: 0,
        lineStyle: "solid",
        closed: false,
        subject: "32\"x16\" SA Duct Main",
        points: [
          { x: shaftRun.x, y: shaftRun.y },
          { x: shaftRun.x + 220, y: shaftRun.y },
          { x: shaftRun.x + 220, y: shaftRun.y - 140 },
        ],
      };
      const branchDuct: PolylengthMarkup = {
        id: "fhes-m121-branch",
        type: "polylength",
        page: 65,
        layerId: null,
        author: "Estimator",
        createdAt: 0,
        strokeColor: "#0284c7",
        strokeWidth: 2,
        strokeOpacity: 1,
        fillColor: null,
        fillOpacity: 0,
        lineStyle: "solid",
        closed: false,
        subject: "16\"x12\" SA Branch",
        points: [
          { x: shaftRun.x + 110, y: shaftRun.y },
          { x: shaftRun.x + 110, y: shaftRun.y + 90 },
        ],
      };
      const mep = analyzeMepLinearNetwork({
        markups: [mainDuct, branchDuct],
        page: 65,
        textRuns: runs66,
        calibration: makeCal(1 / 13.5),
        author: "Estimator",
      });
      assert.equal(mep.countsByKind["elbow-90"], 1);
      assert.equal(mep.countsByKind.tee, 1);
      assert.ok(mep.countsByKind.riser >= 1, "expected UP IN SHAFT riser detected");
      assert.ok(mep.totalVerticalRise >= 10);

      const fhesSub = await loadPdfSubpaths(fhes, 40);
      const fhesCands = tracePageVectorCandidates(fhesSub.subpaths, { page: 39 });
      assert.ok(fhesCands.length >= 6, `expected >=6 vector traces on FHES A-121, got ${fhesCands.length}`);

      const ch2Sub = await loadPdfSubpaths(charles, 2);
      const ch2Cands = tracePageVectorCandidates(ch2Sub.subpaths, { page: 1 });
      assert.ok(ch2Cands.length >= 6, `expected >=6 vector traces on Charles Drive p.2, got ${ch2Cands.length}`);
      assert.ok(ch2Cands.some((c) => c.isClosed), "expected closed CAD polygon on Charles Drive p.2");
    } finally {
      await fhes.cleanup();
      await charles.cleanup();
    }
  });
});
