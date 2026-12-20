import assert from "node:assert/strict";
import { test } from "node:test";
import { rejectNegativeMatches, scorePatchZncc, type Gray } from "./visualMatch";

const makePatch = (vals: number[], w = 4, h = 4): Gray => ({
  data: new Float32Array(vals),
  width: w,
  height: h,
});

test("rejectNegativeMatches filters false positives matching negative example patches", () => {
  const posVals = [0, 255, 255, 0, 255, 0, 0, 255, 255, 0, 0, 255, 0, 255, 255, 0];
  const negVals = [255, 255, 0, 0, 255, 255, 0, 0, 0, 0, 255, 255, 0, 0, 255, 255];
  const pos = makePatch(posVals);
  const neg = makePatch(negVals);

  assert.ok(scorePatchZncc(neg, neg) > 0.99);
  assert.ok(scorePatchZncc(pos, neg) < 0.2);

  const res = rejectNegativeMatches(
    [
      { id: "good", score: 0.92, patch: pos },
      { id: "false-pos", score: 0.85, patch: neg },
    ],
    [neg],
    0.04,
  );
  assert.equal(res.rejectedCount, 1);
  assert.equal(res.kept.length, 1);
  assert.equal(res.kept[0]!.id, "good");
});
