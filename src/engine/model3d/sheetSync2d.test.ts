import { test } from "node:test";
import assert from "node:assert/strict";
import { map2DPointTo3DTarget } from "./sheetSync2d.ts";

test("map2DPointTo3DTarget maps normalized plan coords and selects matching storey cut", () => {
  const res = map2DPointTo3DTarget({
    xPt: 300,
    yPt: 400,
    pageW: 600,
    pageH: 800,
    sheetLabel: "A-102 Level 2 Floor Plan",
    modelBox: { min: [0, 0, -20], max: [40, 12, 20] },
    storeys: [
      { id: "s1", name: "Level 1", elevation: 0 },
      { id: "s2", name: "Level 2", elevation: 4 },
      { id: "s3", name: "Roof", elevation: 8 },
    ],
  });
  assert.equal(res.target[0], 20);
  assert.equal(res.target[2], 0);
  assert.equal(res.storeyId, "s2");
  assert.ok(typeof res.cutElevation === "number" && res.cutElevation > 4 && res.cutElevation < 8);
});
