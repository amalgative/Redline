import { test } from "node:test";
import assert from "node:assert/strict";
import { pathCoords, opNames } from "./pdfOps.ts";

/**
 * The shared pdf.js oracle — **it must read BOTH layouts the same way.**
 *
 * ## ⚠⚠ WHY THIS IS SYNTHETIC AND NOT A ROUND TRIP
 *
 * Every other test here exports a PDF and reads it back with whichever pdf.js
 * is installed. That can only ever exercise ONE of the two layouts — the
 * installed one — so the v4 branch of `pathCoords` would go unrun the moment
 * this repo finished moving to 6, and could rot silently. Feeding both shapes
 * by hand is the only way to ask whether they still agree.
 *
 * ⚠ The fixtures below are not invented. They are the ACTUAL arguments recorded
 * from 4.10.38 and 6.3.289 reading **the same exported PDF** on 2026-09-06.
 */

/** An L-shaped area outline, as pdf.js 4 hands it over: coordinates flat. */
const V4 = [[13, 13, 13, 13, 13, 13], [0, 0, 140, 0, 140, -40, 40, -40, 40, -140, 0, -140], [0, -140, 140, 0]];

/** The same path from pdf.js 6: paint op first, then subpaths with opcodes inline. */
const V6 = [20, [[0, 0, 0, 1, 140, 0, 1, 140, -40, 1, 40, -40, 1, 40, -140, 1, 0, -140, 4]], [0, -140, 140, 0]];

const listOf = (args: unknown) => ({ fnArray: [91], argsArray: [args] });

test("⚠⚠ the two pdf.js layouts yield the SAME coordinates", () => {
  const a = pathCoords(listOf(V4) as never, 0);
  const b = pathCoords(listOf(V6) as never, 0);
  assert.ok(a.length > 0, "the v4 fixture read as empty — this test is vacuous");
  assert.deepEqual(b, a, "the same path read two different ways");
  assert.deepEqual(a, [0, 0, 140, 0, 140, -40, 40, -40, 40, -140, 0, -140]);
});

test("⚠ a cutout puts closePath MID-subpath — the case that made its arity observable", () => {
  // ⚠ Until a hole was in the fixture, closePath was always LAST, and arities
  // 0/1/2/6 were indistinguishable — 29/29 each. This is the shape that broke
  // the tie, so it is pinned: lose it and the table goes back to being a guess.
  const holed = [20, [[0, 0, 0, 1, 160, 0, 1, 160, -160, 1, 0, -160, 4,
                       0, 20, -70, 1, 70, -70, 1, 70, -20, 1, 20, -20, 4]], [0, -160, 160, 0]];
  assert.deepEqual(pathCoords(listOf(holed) as never, 0),
    [0, 0, 160, 0, 160, -160, 0, -160, 20, -70, 70, -70, 70, -20, 20, -20]);
});

test("⚠⚠ an UNKNOWN opcode throws rather than yielding plausible nonsense", () => {
  // A wrong arity does not produce garbage that looks like garbage — it
  // produces numbers that look exactly like coordinates. Two of those could be
  // compared, agree, and pass while measuring nothing.
  const weird = [20, [[0, 0, 0, 7, 1, 2, 3]], [0, 0, 1, 1]];
  assert.throws(() => pathCoords(listOf(weird) as never, 0), /unknown path opcode 7/);
});

test("⚠⚠ opNames unfolds the paint op pdf.js 6 hides inside constructPath", () => {
  // v6 stopped emitting stroke/fill as their own operators. A test counting
  // fnArray names finds zero strokes for a stroked shape — which reads as a
  // product defect and is a reader defect.
  const OPS = { constructPath: 91, stroke: 20, fill: 24 };
  const names = opNames({ OPS } as never, { fnArray: [91], argsArray: [[20, [[0, 0, 0]], []]] } as never);
  assert.deepEqual(names, ["constructPath", "stroke"], `paint op not recovered: ${names.join(",")}`);
});

test("⚠⚠ curveTo carries SIX — the row a rectangle fixture can never exercise", () => {
  /*
   * ⚠ Measured from an exported ellipse, 2026-09-06. Without a curve in here,
   * mutating `2: 6` in the arity table changes NOTHING that any test reads, and
   * the row sits unguarded looking exactly as protected as the others. Op 3
   * (quadraticCurveTo) is still in that position: nothing this app exports
   * emits one, so its arity rests on pdf.js's own `makePathFromDrawOPS`.
   */
  const ellipse = [20, [[0, 50, 100,
    2, 50, 83.4, 72.4, 70, 100, 70,
    2, 127.6, 70, 150, 83.4, 150, 100,
    2, 150, 116.6, 127.6, 130, 100, 130,
    2, 72.4, 130, 50, 116.6, 50, 100]], [50, 70, 150, 130]];
  const got = pathCoords({ fnArray: [91], argsArray: [ellipse] } as never, 0);
  assert.equal(got.length, 26, `2 + 4x6 coordinates expected, got ${got.length}: ${got.join(",")}`);
  assert.deepEqual(got.slice(0, 8), [50, 100, 50, 83.4, 72.4, 70, 100, 70]);
  assert.deepEqual(got.slice(-2), [50, 100], "the closing point was lost");
});
