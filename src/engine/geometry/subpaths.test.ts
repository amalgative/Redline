import { test } from "node:test";
import assert from "node:assert/strict";
import { subpathsFromOperatorList, subpathsOutside } from "./contentPoints.ts";

/**
 * The object model Limit by Selection (§1394) needs.
 *
 * The feature filters out "vector objects that extend out of the selection
 * rectangle" — a question about OBJECTS, which the flat point cloud used for
 * snapping cannot answer. That is exactly why it sat deferred.
 *
 * Ops are stubbed with the same shape pdf.js uses, so the walker is exercised
 * without loading a PDF.
 */

const OPS = {
  save: 1,
  restore: 2,
  transform: 3,
  constructPath: 4,
  moveTo: 10,
  lineTo: 11,
  curveTo: 12,
  curveTo2: 13,
  curveTo3: 14,
  rectangle: 15,
  closePath: 16,
};

/** One `constructPath` op carrying path ops + a flat coordinate array. */
const path = (pathOps: number[], coords: number[]) => ({
  fnArray: [OPS.constructPath],
  argsArray: [[pathOps, coords]],
});

const run = (opList: { fnArray: number[]; argsArray: unknown[] }) =>
  subpathsFromOperatorList(opList, OPS);

test("a rectangle is one subpath, bounded", () => {
  const { subpaths } = run(path([OPS.rectangle], [10, 20, 30, 40]));
  assert.equal(subpaths.length, 1);
  assert.deepEqual(subpaths[0], { minX: 10, minY: 20, maxX: 40, maxY: 60 });
});

test("⚠ a moveTo STARTS a new subpath — that is what separates two objects", () => {
  // Both are drawn inside one path construction; a point list cannot tell them
  // apart, which is the whole reason this function exists.
  const { subpaths } = run(
    path(
      [OPS.moveTo, OPS.lineTo, OPS.moveTo, OPS.lineTo],
      [0, 0, 10, 10, 100, 100, 110, 110],
    ),
  );
  assert.equal(subpaths.length, 2);
  assert.deepEqual(subpaths[0], { minX: 0, minY: 0, maxX: 10, maxY: 10 });
  assert.deepEqual(subpaths[1], { minX: 100, minY: 100, maxX: 110, maxY: 110 });
});

test("a polyline is one subpath spanning all its vertices", () => {
  const { subpaths } = run(
    path([OPS.moveTo, OPS.lineTo, OPS.lineTo], [0, 0, 50, 5, 20, 90]),
  );
  assert.equal(subpaths.length, 1);
  assert.deepEqual(subpaths[0], { minX: 0, minY: 0, maxX: 50, maxY: 90 });
});

test("a curve contributes its endpoint", () => {
  const { subpaths } = run(
    path([OPS.moveTo, OPS.curveTo], [0, 0, 5, 40, 15, 40, 20, 0]),
  );
  assert.deepEqual(subpaths[0], { minX: 0, minY: 0, maxX: 20, maxY: 0 });
});

test("the CTM is applied, so a transformed object is bounded where it is drawn", () => {
  const opList = {
    fnArray: [OPS.transform, OPS.constructPath],
    argsArray: [[1, 0, 0, 1, 100, 200], [[OPS.rectangle], [0, 0, 10, 10]]],
  };
  const { subpaths } = run(opList);
  assert.deepEqual(subpaths[0], { minX: 100, minY: 200, maxX: 110, maxY: 210 });
});

test("q/Q restores the transform, so a later object is not left shifted", () => {
  const opList = {
    fnArray: [OPS.save, OPS.transform, OPS.constructPath, OPS.restore, OPS.constructPath],
    argsArray: [
      null,
      [1, 0, 0, 1, 500, 500],
      [[OPS.rectangle], [0, 0, 10, 10]],
      null,
      [[OPS.rectangle], [0, 0, 10, 10]],
    ],
  };
  const { subpaths } = run(opList);
  assert.equal(subpaths.length, 2);
  assert.deepEqual(subpaths[0], { minX: 500, minY: 500, maxX: 510, maxY: 510 });
  assert.deepEqual(subpaths[1], { minX: 0, minY: 0, maxX: 10, maxY: 10 }, "restored");
});

test("an empty or malformed op list yields nothing rather than throwing", () => {
  assert.deepEqual(run({ fnArray: [], argsArray: [] }).subpaths, []);
  assert.deepEqual(run({ fnArray: [OPS.constructPath], argsArray: [undefined] }).subpaths, []);
  assert.deepEqual(run({ fnArray: [OPS.constructPath], argsArray: [[null, null]] }).subpaths, []);
});

// ── the filter (§1394) ──────────────────────────────────────────────────────

const SEL = { minX: 0, minY: 0, maxX: 100, maxY: 100 };

test("an object wholly inside the selection is kept", () => {
  const inside = [{ minX: 10, minY: 10, maxX: 20, maxY: 20 }];
  assert.deepEqual(subpathsOutside(inside, SEL), []);
});

test("⚠ an object CROSSING the edge counts as outside — the case the option exists for", () => {
  // A wall line running through the symbol you picked is half inside; "extends
  // out of" means any part outside, not entirely outside.
  const crossing = { minX: 50, minY: 50, maxX: 400, maxY: 60 };
  assert.deepEqual(subpathsOutside([crossing], SEL), [crossing]);
});

test("an object entirely elsewhere is outside", () => {
  const away = { minX: 900, minY: 900, maxX: 950, maxY: 950 };
  assert.equal(subpathsOutside([away], SEL).length, 1);
});

test("an object flush with the selection edge is kept", () => {
  // Touching is not extending out of; a symbol drawn to its own bounding box
  // would otherwise be filtered away entirely.
  assert.deepEqual(subpathsOutside([{ ...SEL }], SEL), []);
});

test("mixed content is partitioned, keeping the symbol and dropping the wall", () => {
  const symbol = { minX: 40, minY: 40, maxX: 60, maxY: 60 };
  const wall = { minX: -500, minY: 48, maxX: 500, maxY: 52 };
  const out = subpathsOutside([symbol, wall], SEL);
  assert.deepEqual(out, [wall]);
});
