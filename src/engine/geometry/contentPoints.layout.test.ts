import { test } from "node:test";
import assert from "node:assert/strict";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { pointsFromOperatorList, subpathsFromOperatorList } from "./contentPoints.ts";

/**
 * The parser must read **both pdf.js path layouts identically**.
 *
 * ## ⚠⚠ WHY THE ROUND-TRIP TESTS DO NOT COVER THIS
 *
 * `vectorPoints` and `exportPdf.cropbox` export a PDF and read it back, so they
 * only ever exercise the layout the INSTALLED pdf.js emits. Measured
 * 2026-09-06, that leaves them unable to see most of this code:
 *
 * | mutation in `normalizePathArgs` | vectorPoints | cropbox |
 * | --- | --- | --- |
 * | curveTo arity 6 → 4 | **survives** | **survives** |
 * | moveTo mapped to lineTo | **survives** | **survives** |
 * | v6 branch disabled entirely | 9 fail | 14 fail |
 *
 * ▶ Only the total-failure mutant died. Those two files prove points come out;
 * they do not prove the right points come out — their fixtures have **no curve**
 * and never depend on where one subpath ends and the next begins. This file is
 * the instrument pointed at the difference.
 *
 * ## ⚠ SYNTHETIC ON PURPOSE, and the fixtures are not invented
 *
 * Both shapes below carry the SAME drawing. They are written by hand because no
 * single installed pdf.js can produce both, which is the whole point — the 4.x
 * branch must keep working while 6.x is what actually runs.
 */

/**
 * Three subpaths: a closed one with a cubic, a bare line, and a QUADRATIC.
 *
 * ⚠ The quadratic is here because without it, mapping `quadraticCurveTo` to
 * `curveTo` (4 coordinates read as 6) was a mutation that SURVIVED every test
 * in the repo — nothing this app exports emits one, so it can only be reached
 * by a fixture written on purpose. Its arity comes from pdf.js's own
 * `makePathFromDrawOPS`, not from a measurement here; that is exactly why it
 * needs a test rather than a comment.
 */
const OPS = pdfjs.OPS as unknown as Record<string, number>;

const V4 = [
  [OPS.moveTo, OPS.lineTo, OPS.curveTo, OPS.closePath, OPS.moveTo, OPS.lineTo, OPS.moveTo, OPS.curveTo2],
  [10, 10, 50, 10, 60, 20, 70, 40, 50, 60, 100, 100, 150, 120, 200, 200, 210, 210, 220, 240],
  [10, 10, 220, 240],
];

const V6 = [
  OPS.stroke,
  [[0, 10, 10, 1, 50, 10, 2, 60, 20, 70, 40, 50, 60, 4], [0, 100, 100, 1, 150, 120],
   [0, 200, 200, 3, 210, 210, 220, 240]],
  [10, 10, 220, 240],
];

const listOf = (args: unknown) => ({ fnArray: [OPS.constructPath], argsArray: [args] });

/** A curve contributes its ENDPOINT only — the control points are not anchors. */
const EXPECTED = [
  { x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 60 },
  { x: 100, y: 100 }, { x: 150, y: 120 },
  { x: 200, y: 200 }, { x: 220, y: 240 },
];

test("⚠⚠ both layouts yield the same anchor points", () => {
  const four = pointsFromOperatorList(listOf(V4), OPS);
  const six = pointsFromOperatorList(listOf(V6), OPS);
  assert.ok(four.points.length > 0, "the 4.x fixture read as empty — this test is vacuous");
  assert.deepEqual(four.points, EXPECTED, "the 4.x reading drifted");
  assert.deepEqual(six.points, four.points, "the two layouts disagree about the same drawing");
});

test("⚠⚠ a curve's ENDPOINT survives, and its control points are not anchors", () => {
  // Kills `curveTo arity 6 -> 4`: a wrong arity slides every later coordinate,
  // so (50,60) and both later points move. Nothing that exports a rectangle can
  // see this.
  for (const [name, args] of [["4.x", V4], ["6.x", V6]] as const) {
    const pts = pointsFromOperatorList(listOf(args), OPS).points;
    assert.ok(pts.some((p) => p.x === 50 && p.y === 60), `${name}: the curve endpoint is missing`);
    assert.ok(!pts.some((p) => p.x === 60 && p.y === 20), `${name}: a CONTROL point was kept as an anchor`);
  }
});

test("⚠⚠ a moveTo starts a new subpath — in both layouts", () => {
  // Kills `moveTo mapped to lineTo`: the two shapes then merge into one
  // subpath, and `subpathsOutside` would treat two separate objects as one
  // whose bounds span the gap between them.
  for (const [name, args] of [["4.x", V4], ["6.x", V6]] as const) {
    const { subpaths } = subpathsFromOperatorList(listOf(args), OPS);
    assert.equal(subpaths.length, 3, `${name}: expected 3 subpaths, got ${subpaths.length}`);
    assert.ok(subpaths[1].minX >= 100, `${name}: the second subpath swallowed the first`);
    assert.ok(subpaths[2].minX >= 200, `${name}: the quadratic subpath merged into its neighbour`);
  }
});

test("⚠⚠ a QUADRATIC carries four coordinates, not six — in both layouts", () => {
  // Kills `quadraticCurveTo mapped to curveTo`. Read as 6, the walker consumes
  // two numbers past the end of the subpath and the endpoint becomes undefined
  // — which silently DROPS a point rather than moving one, so nothing about the
  // remaining output looks wrong.
  for (const [name, args] of [["4.x", V4], ["6.x", V6]] as const) {
    const pts = pointsFromOperatorList(listOf(args), OPS).points;
    assert.ok(pts.some((p) => p.x === 220 && p.y === 240), `${name}: the quadratic endpoint is missing`);
    assert.ok(!pts.some((p) => p.x === 210 && p.y === 210), `${name}: the quadratic CONTROL point was kept`);
  }
});
