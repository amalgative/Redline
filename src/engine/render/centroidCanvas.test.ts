import { test } from "node:test";
import assert from "node:assert/strict";
import { renderDiff, renderMarkup } from "../testing/canvasHarness.ts";
import { areaCentroid } from "../measure/centroid.ts";
import type { Markup, Point } from "../scene/markup.ts";

/**
 * §978 Show Centroid — **on the CANVAS**, the half `centroidBake.test.ts`
 * could not reach.
 *
 * The bake was proven by reading its operator list. The on-screen renderer had
 * no equivalent, so §978 shipped with the canvas path resting on typechecks —
 * *"what is unproven is the canvas plumbing, not the position."* This closes
 * that, using `testing/canvasHarness.ts`.
 *
 * ## The shape is chosen so the mark cannot hide
 *
 * An L's centroid **lies outside the L**. That is a real property of the
 * shape, not a quirk of this test, and it is what makes the assertions clean:
 * at the centroid there is no outline and no fill, so **any ink there is the
 * mark and nothing else**. The vertex mean — the wrong answer this feature
 * exists to avoid — is also outside, 15 pt away, so "ink here, none there"
 * separates right from wrong with no interpretation.
 *
 * ⚠ Worth knowing rather than treating as a bug: a centroid outside its own
 * shape surprises people, and it is correct. Revu draws it there too.
 */

const BASE = {
  id: "m", page: 0, layerId: null, type: "area",
  strokeColor: "#000000", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null as string | null, fillOpacity: 1, lineStyle: "solid",
  author: "t", createdAt: 0, subject: "t",
};

/** x 50-190 × y 50-90, plus x 50-90 × y 90-190. Centroid (99.17, 99.17). */
const L: Point[] = [
  { x: 50, y: 50 }, { x: 190, y: 50 }, { x: 190, y: 90 },
  { x: 90, y: 90 }, { x: 90, y: 190 }, { x: 50, y: 190 },
];
const CENTROID = areaCentroid(L)!;
const VERTEX_MEAN = {
  x: L.reduce((s, p) => s + p.x, 0) / L.length,
  y: L.reduce((s, p) => s + p.y, 0) / L.length,
};
const area = (extra: Record<string, unknown>) => ({ ...BASE, ...extra }) as unknown as Markup;

test("⚠ the fixture itself: this L's centroid is OUTSIDE it, and far from the vertex mean", () => {
  // Both facts are load-bearing for every assertion below, so neither is left
  // to the reader to notice. If a later edit makes the centroid land on the
  // outline, "ink at the centroid" stops meaning "the mark is drawn".
  assert.ok(Math.abs(CENTROID.x - 99.1667) < 1e-3 && Math.abs(CENTROID.y - 99.1667) < 1e-3,
    `centroid moved: ${JSON.stringify(CENTROID)}`);
  assert.ok(Math.hypot(CENTROID.x - VERTEX_MEAN.x, CENTROID.y - VERTEX_MEAN.y) > 10,
    "the two answers are too close for this shape to tell them apart");
  const inL = (p: Point) =>
    (p.x >= 50 && p.x <= 190 && p.y >= 50 && p.y <= 90) || (p.x >= 50 && p.x <= 90 && p.y >= 90 && p.y <= 190);
  assert.ok(!inL(CENTROID), "the centroid is inside the L — ink there could be the outline or the fill");
  assert.ok(!inL(VERTEX_MEAN), "the vertex mean is inside the L — ink there would not prove a wrong mark");
});

test("⚠⚠ the canvas draws the mark AT the centroid", () => {
  const on = renderMarkup(area({ points: L, showCentroid: true }));
  assert.ok(on.inkCount() > 100, `vacuity: almost nothing was drawn (${on.inkCount()} px)`);
  assert.ok(on.inkNear(CENTROID.x, CENTROID.y),
    `no ink at the centroid ${JSON.stringify(on.at(CENTROID.x, CENTROID.y))}`);
});

test("⚠⚠ …and NOT at the vertex mean — the wrong point that still draws a tidy cross", () => {
  const on = renderMarkup(area({ points: L, showCentroid: true }));
  assert.ok(!on.inkNear(VERTEX_MEAN.x, VERTEX_MEAN.y),
    `ink at the vertex mean ${JSON.stringify(on.at(VERTEX_MEAN.x, VERTEX_MEAN.y))} — the label anchor is being drawn`);
});

test("⚠ the control: with the flag off there is no mark, and the shape still renders", () => {
  const off = renderMarkup(area({ points: L, showCentroid: false }));
  assert.ok(off.inkCount() > 100, "the outline should still be drawn with the flag off");
  assert.ok(!off.inkNear(CENTROID.x, CENTROID.y),
    "ink at the centroid with showCentroid false — the flag is not being read");
});

test("⚠⚠ a void moves the drawn mark, and the old spot goes bare", () => {
  // The square's own centre never moves, so this is the only assertion that can
  // catch a canvas that draws the OUTLINE's centroid and ignores the cutouts.
  const sq: Point[] = [{ x: 40, y: 40 }, { x: 200, y: 40 }, { x: 200, y: 200 }, { x: 40, y: 200 }];
  const hole: Point[] = [{ x: 55, y: 55 }, { x: 115, y: 55 }, { x: 115, y: 115 }, { x: 55, y: 115 }];
  const moved = areaCentroid(sq, [hole])!;
  const plain = areaCentroid(sq)!;
  assert.ok(Math.hypot(moved.x - plain.x, moved.y - plain.y) > 8,
    "the void does not move the centre enough for this test to mean anything");

  /**
   * ⚠⚠ `renderDiff`, not `renderMarkup`, and the reason is the whole lesson of
   * this test. An area is **always filled** — `MarkupRenderer` shades it at
   * `globalAlpha` 0.15 even with no fill colour — and both points here are
   * INSIDE the square. Asked of a single render, "is there ink at the outline's
   * centroid?" is answered *yes* by the fill, whatever the mark did. The first
   * version of this test asserted exactly that and failed against a correct
   * implementation.
   */
  const geo = { points: sq, cutouts: [hole] };
  const d = renderDiff(area({ ...geo, showCentroid: true }), area({ ...geo, showCentroid: false }));
  assert.ok(d.inkCount() > 10, `vacuity: the flag added almost no ink (${d.inkCount()} px)`);
  assert.ok(d.inkNear(moved.x, moved.y), "no mark at the net centroid");
  assert.ok(!d.inkNear(plain.x, plain.y, 1),
    "the mark is at the OUTLINE's centroid — the cutouts are being ignored on the canvas");
});
