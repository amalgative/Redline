import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { FHES, fixtureAbsent } from "../testing/fixtures.ts";
import { suggestSpaceNameFromTextRuns } from "./spaceAutoName.ts";
import { autoTraceMarkupsFromCallouts } from "../measure/calloutVectorAutoTakeoff.ts";
import { DEFAULT_AUTO_ROOM_OPTIONS } from "../measure/autoRoomSegment.ts";
import { subpathsFromOperatorList, type SubpathBounds } from "../geometry/contentPoints.ts";
import { applyMatrix, normalizeQuarter, userToCanonical } from "../export/pageTransform.ts";
import type { DocCalibration } from "../measure/calibration.ts";

const NO_FHES = fixtureAbsent(FHES);

function makeCal(scaleXFtPerPt: number): DocCalibration {
  return {
    default: { unit: "foot", scaleX: scaleXFtPerPt, scaleY: scaleXFtPerPt, isAnisotropic: false },
    pages: {},
    regions: [],
  };
}

describe("Wave 13 — Real-Drawing Auto-Room Polish, Callout-to-Vector & Rotated Text", () => {
  it("merges stacked multi-line room modifiers (PRE-K + CLASSROOM + 183 and 183.1 PRE-K TOILET)", () => {
    const classroomPoly = [
      { x: 500, y: 900 },
      { x: 950, y: 900 },
      { x: 950, y: 1400 },
      { x: 500, y: 1400 },
    ];
    const classroom = suggestSpaceNameFromTextRuns(
      [
        { str: "PRE-K", x: 700, y: 1228, width: 38, height: 10 },
        { str: "CLASSROOM", x: 685, y: 1212, width: 68, height: 10 },
        { str: "183", x: 710, y: 1196, width: 22, height: 10 },
      ],
      classroomPoly,
    );
    assert.equal(classroom?.name, "183 PRE-K CLASSROOM");
    assert.equal(classroom?.code, "183");

    const toiletPoly = [
      { x: 520, y: 1050 },
      { x: 640, y: 1050 },
      { x: 640, y: 1170 },
      { x: 520, y: 1170 },
    ];
    const toilet = suggestSpaceNameFromTextRuns(
      [
        { str: "PRE-K", x: 560, y: 1140, width: 32, height: 9 },
        { str: "TOILET", x: 560, y: 1126, width: 36, height: 9 },
        { str: "183.1", x: 565, y: 1112, width: 28, height: 9 },
      ],
      toiletPoly,
    );
    assert.equal(toilet?.name, "183.1 PRE-K TOILET");
    assert.equal(toilet?.code, "183.1");
    assert.equal(DEFAULT_AUTO_ROOM_OPTIONS.minRoomPixels, 1200);
  });

  it("autoTraceMarkupsFromCallouts snaps structural steel, MEP duct/pipe, and roof slope callouts to CAD vectors", () => {
    const subpaths: SubpathBounds[] = [
      // W18x35 beam line
      { minX: 100, minY: 200, maxX: 370, maxY: 200, points: [{ x: 100, y: 200 }, { x: 370, y: 200 }] },
      // HSS5X5x3/8 framing line
      { minX: 100, minY: 320, maxX: 280, maxY: 320, points: [{ x: 100, y: 320 }, { x: 280, y: 320 }] },
      // 32"x16" SA duct L-run
      { minX: 120, minY: 450, maxX: 340, maxY: 560, points: [{ x: 120, y: 450 }, { x: 340, y: 450 }, { x: 340, y: 560 }] },
      // 1 1/4" HWS pipe run
      { minX: 420, minY: 450, maxX: 600, maxY: 450, points: [{ x: 420, y: 450 }, { x: 600, y: 450 }] },
      // Closed roof contour
      {
        minX: 500,
        minY: 100,
        maxX: 700,
        maxY: 260,
        points: [
          { x: 500, y: 100 },
          { x: 700, y: 100 },
          { x: 700, y: 260 },
          { x: 500, y: 260 },
          { x: 500, y: 100 },
        ],
      },
    ];

    const res = autoTraceMarkupsFromCallouts({
      textRuns: [
        { str: "W18x35 [16]", x: 210, y: 208, width: 42, height: 10 },
        { str: "HSS5X5x3/8", x: 170, y: 328, width: 44, height: 10 },
        { str: '32"x16" SA', x: 210, y: 458, width: 46, height: 10 },
        { str: '1 1/4" HWS', x: 490, y: 458, width: 42, height: 10 },
        { str: '1/4" / 12"', x: 510, y: 108, width: 38, height: 10 },
        { str: 'ORIGINAL SHEET SIZE: 30"x42"', x: 500, y: 20, width: 120, height: 8 },
      ],
      subpaths,
      page: 0,
      calibration: makeCal(1 / 13.5),
      author: "Estimator",
    });

    assert.equal(res.countsByCategory["structural-steel"], 2);
    assert.equal(res.countsByCategory["mep-duct"], 1);
    assert.equal(res.countsByCategory["mep-pipe"], 1);
    assert.equal(res.countsByCategory["roof-slope"], 1);
    assert.equal(res.markups.length, 5);
    assert.ok(res.markups.some((m) => m.subject === "W18X35" && m.custom?.csiDivision === "05"));
    assert.ok(res.markups.some((m) => m.subject === "HSS5X5X3/8" && m.custom?.csiDivision === "05"));
    assert.ok(res.markups.some((m) => m.assemblyId === "mep-hvac-ductwork" && m.custom?.csiDivision === "23"));
    assert.ok(res.markups.some((m) => m.assemblyId === "mep-plumbing-piping" && m.custom?.csiDivision === "22"));
    assert.ok(res.markups.some((m) => m.type === "area" && m.custom?.csiDivision === "07"));
  });

  it("maps /Rotate 90, 180, and 270 PDF text coordinates accurately into canonical display space", () => {
    const box = { x0: 0, y0: 0, x1: 2160, y1: 3024 };
    const m270 = userToCanonical(box, normalizeQuarter(270));
    const p270 = applyMatrix(m270, 68.9, 247.9); // "C-200" titleblock on FHES p.12
    assert.ok(p270.x > 2700 && p270.x < 2850, `expected bottom-right X ~2776, got ${p270.x}`);
    assert.ok(p270.y > 40 && p270.y < 120, `expected bottom-right Y ~69, got ${p270.y}`);

    const m90 = userToCanonical(box, normalizeQuarter(90));
    const p90 = applyMatrix(m90, 100, 200);
    assert.ok(p90.x >= 0 && p90.x <= 3024 && p90.y >= 0 && p90.y <= 2160);

    const m180 = userToCanonical({ x0: 0, y0: 0, x1: 612, y1: 792 }, normalizeQuarter(180));
    const p180 = applyMatrix(m180, 100, 200);
    assert.equal(Math.round(p180.x), 512);
    assert.equal(Math.round(p180.y), 592);
  });

  it("FHES S-121 (p.27) & M-121 (p.66): snaps real steel and duct callouts directly to CAD vectors", { skip: NO_FHES }, async () => {
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(fs.readFileSync(FHES)),
      disableFontFace: true,
    }).promise;
    try {
      const loadPage = async (p1: number) => {
        const pg = await doc.getPage(p1);
        const [tc, opList] = await Promise.all([pg.getTextContent(), pg.getOperatorList()]);
        const runs = (tc.items as Array<{ str?: string; transform?: number[]; width?: number; height?: number }>)
          .filter((it) => typeof it.str === "string" && it.str.trim() && Array.isArray(it.transform))
          .map((it) => ({
            str: it.str!,
            x: it.transform![4]!,
            y: it.transform![5]!,
            width: it.width ?? 0,
            height: it.height ?? 10,
          }));
        const sub = subpathsFromOperatorList(
          { fnArray: Array.from(opList.fnArray), argsArray: opList.argsArray as unknown[] },
          pdfjs.OPS as unknown as Record<string, number>,
          { keepVerticesIn: { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 } },
        );
        return { runs, subpaths: sub.subpaths };
      };

      const s121 = await loadPage(27);
      const steelRes = autoTraceMarkupsFromCallouts({
        textRuns: s121.runs,
        subpaths: s121.subpaths,
        page: 26,
        calibration: makeCal(1 / 13.5),
        author: "Estimator",
      });
      assert.ok(steelRes.countsByCategory["structural-steel"] >= 3, `expected >=3 snapped steel members on S-121, got ${steelRes.countsByCategory["structural-steel"]}`);

      const m121 = await loadPage(66);
      const mepRes = autoTraceMarkupsFromCallouts({
        textRuns: m121.runs,
        subpaths: m121.subpaths,
        page: 65,
        calibration: makeCal(1 / 13.5),
        author: "Estimator",
      });
      assert.ok(mepRes.countsByCategory["mep-duct"] >= 3, `expected >=3 snapped duct runs on M-121, got ${mepRes.countsByCategory["mep-duct"]}`);
    } finally {
      await doc.cleanup();
    }
  });
});
