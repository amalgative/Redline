import { test } from "node:test";
import assert from "node:assert/strict";
import { measureLabelBase } from "./markup.ts";
import type { Markup, Point } from "./markup.ts";

/**
 * `measureLabelBase` — where a measurement's value label sits before any manual
 * drag offset.
 *
 * ## ⚠⚠ Why this file exists: the poly anchor is NOT a centroid
 *
 * For a poly or area, `measureLabelBase` returns `centroidOf(points)`, and that
 * function is the **arithmetic mean of the vertices** — not the polygon's area
 * centroid. The two agree only when the vertices happen to be distributed
 * evenly around the shape.
 *
 * Measured (see the tests below):
 *
 * | shape | vertex mean | area centroid | apart |
 * |---|---|---|---|
 * | 10×10 square, 4 pts | (5.00, 5.00) | (5.00, 5.00) | 0.00 |
 * | **the SAME square, one extra vertex mid-edge** | (5.00, 4.00) | (5.00, 5.00) | **1.00** |
 * | L-shaped room | (4.67, 4.67) | (3.88, 3.88) | 1.12 |
 * | 40×6 corridor with a jog | (20.00, 2.67) | (15.00, 2.50) | 5.00 |
 *
 * The second row is the one that matters: **same shape, same area, same
 * outline** — only an extra point on one edge, which `Viewport`'s "Add point
 * here" context item creates in one click — and the anchor moves by a tenth of
 * the shape.
 *
 * ## This is PINNED, not reported as a defect
 *
 * As a *label anchor* the vertex mean is defensible: a label needs to sit
 * somewhere reasonable, and it always lands inside the hull. These tests
 * characterise the behaviour so that:
 *
 *   1. Nobody "fixes" it into a true area centroid without meaning to. That
 *      would silently move the label on **every existing area markup** in every
 *      saved file — thirteen unreviewed renderings are already outstanding
 *      (`docs/PR1_REVIEW.md` §1), and this would quietly add more.
 *   2. ⚠⚠ **Nobody builds §978 "Show Centroid" on top of it.** `TODO.md` F14
 *      recorded that row as "has the maths (`centroidOf`) but no toggle". The
 *      maths for a geometric centre is **not** here. Drawing this point and
 *      calling it the centroid would put a wrong position on screen in a
 *      takeoff tool — and the numbers above show the error is not a rounding
 *      detail. A real `polygonCentroid` (shoelace-weighted) has to come first.
 */

const base = {
  page: 0, layerId: null, author: "t", createdAt: 0, subject: "S",
  strokeColor: "#ff0000", strokeWidth: 1, strokeOpacity: 1,
  fillColor: null, fillOpacity: 0.2, lineStyle: "solid" as const,
};

const area = (points: Point[]): Markup =>
  ({ ...base, id: "a1", type: "area", points }) as unknown as Markup;

/** The area centroid, written from the shoelace definition rather than from any
 *  module here — an independent oracle, per HANDOFF's "independent inverse". */
function areaCentroid(p: Point[]): Point {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < p.length; i++) {
    const j = (i + 1) % p.length;
    const f = p[i].x * p[j].y - p[j].x * p[i].y;
    a += f;
    cx += (p[i].x + p[j].x) * f;
    cy += (p[i].y + p[j].y) * f;
  }
  a *= 0.5;
  return { x: cx / (6 * a), y: cy / (6 * a) };
}

const SQUARE: Point[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
const SQUARE_EXTRA_PT: Point[] = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
const L_ROOM: Point[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 4 }, { x: 4, y: 4 }, { x: 4, y: 10 }, { x: 0, y: 10 }];
const CORRIDOR: Point[] = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 2 }, { x: 20, y: 2 }, { x: 20, y: 6 }, { x: 0, y: 6 }];

const near = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

test("a symmetric square anchors at its centre — where both definitions agree", () => {
  // The control. If the two definitions disagreed even here, the tests below
  // would be measuring a bug rather than a documented difference.
  const p = measureLabelBase(area(SQUARE))!;
  assert.equal(p.x, 5);
  assert.equal(p.y, 5);
  assert.ok(near(p, areaCentroid(SQUARE)) < 1e-9, "square: the two agree exactly");
});

test("⚠⚠ the anchor is the VERTEX MEAN — an extra point on an edge MOVES it", () => {
  // Same outline, same area, one more vertex. This is the clearest statement
  // that the quantity is not a centroid: geometry unchanged, answer changed.
  const p = measureLabelBase(area(SQUARE_EXTRA_PT))!;
  assert.equal(p.x, 5, "x is unaffected — the extra point is centred in x");
  assert.equal(p.y, 4, "y moved toward the edge carrying the extra vertex");
  assert.ok(
    near(p, areaCentroid(SQUARE_EXTRA_PT)) > 0.99,
    "and it is now a full unit from the true area centroid, which did NOT move",
  );
});

test("⚠ the true area centroid is INVARIANT under adding a collinear vertex", () => {
  // The other half of the same fact, stated about the oracle rather than the
  // module: the real centroid does not care how the outline is subdivided.
  assert.ok(near(areaCentroid(SQUARE), areaCentroid(SQUARE_EXTRA_PT)) < 1e-9);
});

test("⚠ on real AEC shapes the two are far apart — recorded as magnitudes", () => {
  // L-shaped rooms and jogged corridors are the common case in a bid set, not
  // pathological input. The assertions are lower bounds so the test states the
  // finding without pinning float noise.
  const l = near(measureLabelBase(area(L_ROOM))!, areaCentroid(L_ROOM));
  assert.ok(l > 1.1 && l < 1.2, `L-shaped room: expected ~1.12, got ${l.toFixed(3)}`);

  const c = near(measureLabelBase(area(CORRIDOR))!, areaCentroid(CORRIDOR));
  assert.ok(c > 4.9 && c < 5.1, `corridor: expected ~5.00, got ${c.toFixed(3)}`);
});

test("the anchor stays inside the shape's bounding box, which is what a LABEL needs", () => {
  // Why the vertex mean is defensible for its actual job. It is a mean of
  // points, so it cannot escape their hull — a label never flies off the sheet.
  for (const pts of [SQUARE, SQUARE_EXTRA_PT, L_ROOM, CORRIDOR]) {
    const p = measureLabelBase(area(pts))!;
    assert.ok(p.x >= Math.min(...pts.map((q) => q.x)) && p.x <= Math.max(...pts.map((q) => q.x)), "x in bounds");
    assert.ok(p.y >= Math.min(...pts.map((q) => q.y)) && p.y <= Math.max(...pts.map((q) => q.y)), "y in bounds");
  }
});

// ── the other anchor rules, so the poly branch is known to be the one tested ──

test("a Length anchors at its midpoint", () => {
  const m = { ...base, id: "l1", type: "length", x1: 0, y1: 0, x2: 10, y2: 20 } as unknown as Markup;
  assert.deepEqual(measureLabelBase(m), { x: 5, y: 10 });
});

test("a non-measurement has no label base at all", () => {
  const m = { ...base, id: "n1", type: "note", x: 0, y: 0, width: 10, height: 10, content: "n" } as unknown as Markup;
  assert.equal(measureLabelBase(m), null);
});
