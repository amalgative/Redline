import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { detectSheetDiscipline } from "../measure/guidedSheetTakeoff.ts";
import { tracePageVectorCandidates, traceVectorFromPoint } from "../measure/vectorAutoTrace.ts";
import type { SubpathBounds } from "../geometry/contentPoints.ts";

describe("Wave 15 — Smart Sheet Auto-Takeoff, Border Exclusion & Double-Line Centerlines", () => {
  it("detects AEC sheet discipline from NCS labels and fallback plan text", () => {
    assert.equal(detectSheetDiscipline("A-121", "").discipline, "architectural");
    assert.equal(detectSheetDiscipline("S-121", "").discipline, "structural");
    assert.equal(detectSheetDiscipline("M-121", "").discipline, "mechanical");
    assert.equal(detectSheetDiscipline("P-121", "").discipline, "plumbing");
    assert.equal(detectSheetDiscipline("C-200", "").discipline, "civil");
    assert.equal(detectSheetDiscipline("Sheet 12", "GRADING PLAN EROSION CONTROL").discipline, "civil");
    assert.equal(detectSheetDiscipline("Sheet 27", "L01 FOUNDATION PLAN SLAB ON GRADE").discipline, "structural");
    assert.equal(detectSheetDiscipline("Sheet 40", "L01 FLOOR PLAN CLASSROOM").discipline, "architectural");
  });

  it("excludes outer sheet borders and titleblock frames from Vector Auto-Trace candidates", () => {
    const pageSize = { width: 3024, height: 2160 };
    const subpaths: SubpathBounds[] = [
      // Outer sheet border (3024x2160)
      {
        minX: 0,
        minY: 0,
        maxX: 3024,
        maxY: 2160,
        points: [
          { x: 0, y: 0 },
          { x: 3024, y: 0 },
          { x: 3024, y: 2160 },
          { x: 0, y: 2160 },
          { x: 0, y: 0 },
        ],
      },
      // Right-edge titleblock divider at x=2800 (>91% of 3024)
      {
        minX: 2800,
        minY: 40,
        maxX: 2800,
        maxY: 2120,
        points: [
          { x: 2800, y: 40 },
          { x: 2800, y: 2120 },
        ],
      },
      // Real interior classroom wall
      {
        minX: 600,
        minY: 800,
        maxX: 1100,
        maxY: 800,
        points: [
          { x: 600, y: 800 },
          { x: 1100, y: 800 },
        ],
      },
    ];

    const cands = tracePageVectorCandidates(subpaths, { page: 0, pageSize });
    assert.equal(cands.length, 1, "only the real interior wall should remain after border/titleblock filtering");
    assert.equal(Math.round(cands[0]!.bounds.x), 600);
    assert.equal(Math.round(cands[0]!.bounds.width), 500);
  });

  it("snaps a traced edge of a parallel double-line CAD wall/duct onto its centerline", () => {
    const subpaths: SubpathBounds[] = [
      // Top face of 8pt-thick double-line wall / duct
      { minX: 400, minY: 500, maxX: 700, maxY: 500, points: [{ x: 400, y: 500 }, { x: 700, y: 500 }] },
      // Bottom face of 8pt-thick double-line wall / duct
      { minX: 400, minY: 508, maxX: 700, maxY: 508, points: [{ x: 400, y: 508 }, { x: 700, y: 508 }] },
    ];

    const traced = traceVectorFromPoint(subpaths, { x: 520, y: 501 }, { mode: "polylength" });
    assert.ok(traced, "expected trace to hit wall segment");
    assert.equal(Math.round(traced.points[0]!.y), 504, "expected vertex snapped to y=504 centerline");
    assert.equal(Math.round(traced.points[1]!.y), 504, "expected endpoint snapped to y=504 centerline");
  });
});
