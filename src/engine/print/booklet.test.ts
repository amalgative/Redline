import assert from "node:assert/strict";
import { test } from "node:test";
import { planBookletSignatures } from "./booklet";

test("planBookletSignatures computes exact 4-page and 8-page saddle-stitch pairs", () => {
  assert.deepEqual(planBookletSignatures(0), []);

  const four = planBookletSignatures(4, "left");
  assert.deepEqual(four, [
    { sheetIndex: 0, side: "front", leftPage: 3, rightPage: 0 },
    { sheetIndex: 0, side: "back", leftPage: 1, rightPage: 2 },
  ]);

  const five = planBookletSignatures(5, "left");
  assert.equal(five.length, 4);
  assert.deepEqual(five[0], { sheetIndex: 0, side: "front", leftPage: null, rightPage: 0 });
  assert.deepEqual(five[1], { sheetIndex: 0, side: "back", leftPage: 1, rightPage: null });
  assert.deepEqual(five[2], { sheetIndex: 1, side: "front", leftPage: null, rightPage: 2 });
  assert.deepEqual(five[3], { sheetIndex: 1, side: "back", leftPage: 3, rightPage: 4 });

  const rtl = planBookletSignatures(4, "right");
  assert.deepEqual(rtl, [
    { sheetIndex: 0, side: "front", leftPage: 0, rightPage: 3 },
    { sheetIndex: 0, side: "back", leftPage: 2, rightPage: 1 },
  ]);
});
