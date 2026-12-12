import { test } from "node:test";
import assert from "node:assert/strict";
import { lassoSelect, pointInPolygon } from "./lasso.ts";
import { type Markup, type Point } from "../scene/markup.ts";

/**
 * §328's lasso — **the catch rule, swept rather than sampled.**
 *
 * A selection gesture fails quietly: it does not throw, it selects a plausible
 * set, and the user's next action applies to markups they did not mean. So the
 * oracles here are properties over many shapes rather than one hand-checked
 * loop.
 *
 * ⚠ The decisions this file pins, each of which could reasonably have gone the
 * other way and would be invisible in a screenshot: a lasso ENCLOSES rather than
 * crosses; a ring of fewer than three points catches NOTHING (a click must not
 * select the sheet); and containment is tested on BOUNDS, the same
 * approximation the rectangle marquee already makes.
 */

const base = {
  page: 0,
  layerId: null,
  author: "dev",
  createdAt: Date.UTC(2026, 6, 24, 12, 0, 0),
  subject: "Trade",
  strokeColor: "#ff3b30",
  strokeWidth: 2,
  strokeOpacity: 1,
  fillColor: null,
  fillOpacity: 0.2,
  lineStyle: "solid" as const,
};

const rect = (id: string, x: number, y: number, w = 20, h = 20): Markup =>
  ({ ...base, id, type: "rectangle", x, y, width: w, height: h }) as Markup;

/** A closed square ring, counter-clockwise, from (0,0) to (100,100). */
const SQUARE: Point[] = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 100 },
  { x: 0, y: 100 },
];

test("⚠ a markup wholly inside the loop is caught; one wholly outside is not", () => {
  const ids = lassoSelect(SQUARE, [rect("in", 30, 30), rect("out", 300, 300)]);
  assert.deepEqual(ids, ["in"]);
});

test("⚠⚠ a markup STRADDLING the loop's edge is NOT caught — a lasso encloses", () => {
  /**
   * The decision this test exists for. A crossing lasso would take everything
   * the stroke brushed past on its way round, which for a freeform path is
   * nearly everything it enclosed PLUS whatever sat under the pen — the two
   * would be indistinguishable and the user could aim neither.
   */
  const straddling = rect("edge", 90, 40); // spans x 90…110, the ring ends at 100
  assert.deepEqual(lassoSelect(SQUARE, [straddling]), []);
});

test("⚠ a ring of fewer than three points catches NOTHING (behaviour, not a guard)", () => {
  /**
   * ⚠⚠ **This pins the BEHAVIOUR and proves nothing about the early-out that
   * appears to produce it.** Deleting `lassoSelect`'s `ring.length < 3` line
   * fails no test here — measured, not assumed — because a degenerate ring makes
   * the ray cast flip parity zero or twice and report every point outside
   * anyway. Kept because a click selecting the whole sheet would be the worst
   * possible answer and someone should notice if that ever changes; labelled so
   * that nobody reads it as coverage of the line it sits next to.
   */
  for (const ring of [[], [{ x: 5, y: 5 }], [{ x: 5, y: 5 }, { x: 50, y: 50 }]]) {
    assert.deepEqual(lassoSelect(ring, [rect("in", 30, 30)]), [], `${ring.length} points caught something`);
  }
});

test("⚠ a CONCAVE loop excludes what its notch cuts out", () => {
  /**
   * The property that separates a real point-in-polygon test from a
   * bounding-box shortcut: both markups below are inside the ring's BOUNDS, and
   * only one is inside the ring. A convex-hull implementation passes every other
   * test in this file and fails this one.
   */
  const cShape: Point[] = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 40 },
    { x: 40, y: 40 },
    { x: 40, y: 60 },
    { x: 100, y: 60 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ];
  const inArm = rect("arm", 5, 5, 20, 20); // inside the left bar
  const inNotch = rect("notch", 60, 45, 20, 10); // inside the bounds, inside the NOTCH
  const ids = lassoSelect(cShape, [inArm, inNotch]);
  assert.deepEqual(ids, ["arm"], "the notch is outside the loop even though it is inside its bounds");
});

test("⚠⚠ TRANSLATION INVARIANCE — the catch set cannot depend on where the loop is drawn", () => {
  // The class this repo has hand-caught five times wears a different hat here:
  // an absolute coordinate baked into the ray cast would pass at the origin and
  // fail anywhere else on the sheet.
  const marks = [rect("in", 30, 30), rect("out", 300, 300)];
  const shift = (d: number) => ({
    ring: SQUARE.map((p) => ({ x: p.x + d, y: p.y + d })),
    marks: marks.map((m) => ({ ...m, x: (m as { x: number }).x + d, y: (m as { y: number }).y + d }) as Markup),
  });
  for (const d of [-500, 0, 777.5]) {
    const s = shift(d);
    assert.deepEqual(lassoSelect(s.ring, s.marks), ["in"], `moved by ${d}`);
  }
});

test("⚠⚠ SCALE INVARIANCE — and at 3× the same markups are caught", () => {
  const marks = [rect("in", 30, 30), rect("out", 300, 300)];
  for (const k of [0.5, 3, 12]) {
    const ring = SQUARE.map((p) => ({ x: p.x * k, y: p.y * k }));
    const scaled = marks.map(
      (m) =>
        ({
          ...m,
          x: (m as { x: number }).x * k,
          y: (m as { y: number }).y * k,
          width: (m as { width: number }).width * k,
          height: (m as { height: number }).height * k,
        }) as Markup,
    );
    assert.deepEqual(lassoSelect(ring, scaled), ["in"], `at k=${k}`);
  }
});

test("⚠ WINDING does not matter — the same loop drawn the other way catches the same set", () => {
  // A user does not know which way round they drew. A ray cast counts parity, so
  // it is winding-agnostic by construction; asserting it stops a "tidy-up" to a
  // signed-area test from silently making one direction select nothing.
  const marks = [rect("in", 30, 30), rect("out", 300, 300)];
  assert.deepEqual(lassoSelect([...SQUARE].reverse(), marks), lassoSelect(SQUARE, marks));
});

test("⚠ a vertex-grazing ray does not miscount — the parity guard", () => {
  /**
   * The classic ray-casting defect: a horizontal ray passing exactly through a
   * vertex crosses both of its edges and flips parity back, reporting an inside
   * point as outside. Probe at exactly the y of every ring vertex.
   */
  const diamond: Point[] = [
    { x: 50, y: 0 },
    { x: 100, y: 50 },
    { x: 50, y: 100 },
    { x: 0, y: 50 },
  ];
  for (const v of diamond) {
    assert.equal(pointInPolygon({ x: 50, y: v.y === 0 ? 1 : v.y === 100 ? 99 : v.y }, diamond), true,
      `a point inside at y=${v.y} read as outside`);
  }
});

test("⚠ the caller's list is the whole story — an empty page catches nothing", () => {
  // A vacuity control: the tests above would all pass on an implementation that
  // returned every id it was given.
  assert.deepEqual(lassoSelect(SQUARE, []), []);
  const all = lassoSelect(SQUARE, [rect("out1", 300, 300), rect("out2", 400, 400)]);
  assert.deepEqual(all, [], "markups outside the loop were returned anyway");
});
