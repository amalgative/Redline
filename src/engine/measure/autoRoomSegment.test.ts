import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  detectOpeningDeductionRatio,
  segmentFloorPlanRooms,
} from "./autoRoomSegment";
import { buildAutoRoomTakeoffArtifacts } from "./autoRoomRun";
import type { Gray } from "../search/visualMatch";

function drawBox(img: Gray, x0: number, y0: number, x1: number, y1: number) {
  for (let x = x0; x <= x1; x++) {
    img.data[y0 * img.width + x] = 0;
    img.data[y1 * img.width + x] = 0;
  }
  for (let y = y0; y <= y1; y++) {
    img.data[y * img.width + x0] = 0;
    img.data[y * img.width + x1] = 0;
  }
}

describe("autoRoomSegment (Track 1)", () => {
  it("segments multiple enclosed rooms, rejects exterior & slivers, and counts doorway gaps", () => {
    const w = 240;
    const h = 160;
    const img: Gray = { width: w, height: h, data: new Float32Array(w * h).fill(255) };

    // Room 1: 60x60 with a 3px doorway gap sealed by gapClose=2
    drawBox(img, 15, 20, 75, 80);
    for (let x = 42; x <= 44; x++) img.data[80 * w + x] = 255;

    // Room 2: 50x50 closed
    drawBox(img, 90, 20, 140, 70);

    // Room 3: 70x45 closed
    drawBox(img, 155, 20, 225, 65);

    // Thin titleblock sliver (height = 8 < 16 -> rejected)
    drawBox(img, 15, 110, 180, 118);

    const rooms = segmentFloorPlanRooms(img, {
      gapClose: 2,
      minRoomPixels: 400,
      maxRoomFraction: 0.32,
      maxRooms: 20,
    });

    assert.equal(rooms.length, 3);
    assert.ok(rooms[0]!.pixels >= rooms[1]!.pixels);
    assert.ok(rooms.every((r) => r.polygon.length >= 4));
    assert.ok(rooms.some((r) => r.openingGaps >= 1));

    const ratio = detectOpeningDeductionRatio({ openingGaps: 2 }, 200);
    assert.ok(ratio > 0 && ratio <= 0.35);
  });

  it("builds Spaces, Floor Area, and Wall Perimeter markups for selected proposals", () => {
    const poly = [
      { x: 100, y: 100 },
      { x: 220, y: 100 },
      { x: 220, y: 200 },
      { x: 100, y: 200 },
    ];
    const out = buildAutoRoomTakeoffArtifacts(
      [
        {
          id: "r1",
          name: "101 OFFICE",
          code: "101",
          page: 0,
          polygon: poly,
          areaValue: 120,
          areaLabel: "120.0 sq ft",
          perimeterValue: 41,
          perimeterLabel: "41.0 ft",
          openingGaps: 1,
          deductionRatio: 0.08,
          selected: true,
        },
        {
          id: "r2",
          name: "102 SKIP",
          page: 0,
          polygon: poly,
          areaValue: 120,
          areaLabel: "120.0 sq ft",
          perimeterValue: 44,
          perimeterLabel: "44.0 ft",
          openingGaps: 0,
          deductionRatio: 0,
          selected: false,
        },
      ],
      {
        createSpaces: true,
        createAreas: true,
        createWalls: true,
        deductOpenings: true,
        page: 0,
        layerId: null,
        author: "Estimator",
      },
    );

    assert.equal(out.spaces.length, 1);
    assert.equal(out.spaces[0]!.name, "101 OFFICE");
    assert.equal(out.markups.length, 2);
    assert.equal(out.markups[0]!.type, "area");
    assert.equal(out.markups[1]!.type, "polylength");
    assert.match(out.markups[1]!.comments ?? "", /1 opening deducted/);
  });
});
