import { test } from "node:test";
import assert from "node:assert/strict";
import { canArcVertex, togglePolyVertexArc } from "./transform.ts";
import { markupGrips } from "../geometry/grips.ts";
import { polyChain, type PolyMarkup, type PolyVertex } from "./markup.ts";

/**
 * §722 Convert Control Point — the toggle and the predicate that gates it.
 *
 * ⚠⚠ **`canArcVertex` has ONE owner and two callers**: the context menu asks it
 * whether to OFFER the item, and `togglePolyVertexArc` asks it whether to act.
 * Two copies of that rule would let the menu offer a toggle that does nothing,
 * which is the `runFlagAction` defect (B8) — *a control that refuses silently is
 * indistinguishable from a broken one*. These tests pin both callers agreeing,
 * because that agreement is the whole design.
 */

const base = {
  page: 0,
  layerId: null,
  strokeColor: "#000000",
  strokeWidth: 1,
  strokeOpacity: 1,
  fillColor: null,
  fillOpacity: 1,
  lineStyle: "solid",
} as const;

const poly = (type: string, points: PolyVertex[]): PolyMarkup =>
  ({ ...base, id: `m-${type}`, type, points }) as unknown as PolyMarkup;

const TRI: PolyVertex[] = [
  { x: 0, y: 0 },
  { x: 100, y: 100 },
  { x: 200, y: 0 },
];

test("⚠ toggling ON marks the vertex, and the chain actually curves", () => {
  const m = poly("polyline", TRI);
  assert.equal(polyChain(m).length, 3, "control: straight before the toggle");
  const after = togglePolyVertexArc(m, 1);
  assert.equal((after.points[1] as PolyVertex).arc, true);
  assert.ok(polyChain(after).length > 10, "the toggle must reach the drawn chain");
});

test("⚠⚠ toggling OFF DELETES the key rather than writing `arc: false`", () => {
  // Absent is the model's "corner". A document full of `arc: false` would
  // round-trip that noise through every exporter for no gain, and it would make
  // `pts.some(v => v.arc)` — polyChain's fast path — walk a curve that is not
  // there.
  const on = togglePolyVertexArc(poly("polyline", TRI), 1);
  const off = togglePolyVertexArc(on, 1);
  assert.ok(!("arc" in off.points[1]), `expected the key gone, got ${JSON.stringify(off.points[1])}`);
  assert.deepEqual(off.points, TRI, "a round trip must return the original vertices exactly");
});

test("⚠ the toggle is PURE — the original markup is untouched", () => {
  // These run inside ModifyMarkupsCommand; an in-place edit leaves the undo
  // stack holding the very object it was meant to restore.
  const pts: PolyVertex[] = [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 200, y: 0 }];
  const m = poly("polyline", pts);
  const after = togglePolyVertexArc(m, 1);
  assert.notEqual(after, m, "a new markup, not the same one mutated");
  assert.ok(!("arc" in m.points[1]), "the ORIGINAL vertex must be unchanged");
  assert.equal((after.points[1] as PolyVertex).arc, true);
});

test("⚠⚠ an OPEN chain's endpoints are refused — there is no third point", () => {
  const m = poly("polyline", TRI);
  for (const i of [0, 2]) {
    assert.equal(canArcVertex(m, i), false, `vertex ${i} of an open chain cannot be an arc`);
    assert.equal(togglePolyVertexArc(m, i), m, "and the toggle must agree with the predicate");
  }
  assert.equal(canArcVertex(m, 1), true, "control: the middle vertex CAN");
});

test("⚠ a POLYGON wraps, so every vertex qualifies", () => {
  const m = poly("polygon", TRI);
  for (const i of [0, 1, 2]) assert.equal(canArcVertex(m, i), true, `polygon vertex ${i}`);
});

test("⚠⚠ measurements and pen are refused — curvature would change a QUANTITY", () => {
  // The scope decision, pinned where someone widening it will trip over it: a
  // curved area is a different number from its straight-chord polygon, and that
  // number lands on a bid.
  for (const t of ["polylength", "area", "pen"]) {
    const m = poly(t, TRI);
    assert.equal(canArcVertex(m, 1), false, `${t} must not accept an arc vertex`);
    assert.equal(togglePolyVertexArc(m, 1), m, `${t} must be returned unchanged`);
  }
});

test("⚠ out-of-range and non-integer indices are refused, not crashed on", () => {
  const m = poly("polygon", TRI);
  for (const i of [-1, 3, 99, 1.5, NaN]) {
    assert.equal(canArcVertex(m, i), false, `index ${i}`);
    assert.equal(togglePolyVertexArc(m, i), m);
  }
});

test("⚠ a 2-point line has no vertex that can arc", () => {
  const m = poly("polyline", [{ x: 0, y: 0 }, { x: 100, y: 0 }]);
  for (const i of [0, 1]) assert.equal(canArcVertex(m, i), false);
});

test("⚠⚠ the GRIP says which vertex is an arc — otherwise the toggle is invisible", () => {
  // Without this the line curves (real feedback) but nothing says WHICH vertex
  // carries the arc, so a second toggle is guesswork. The renderer draws
  // `arc` grips as circles, the way it already does for `rotate`.
  const on = togglePolyVertexArc(poly("polyline", TRI), 1);
  const grips = markupGrips(on);
  const v1 = grips.find((g) => g.kind === "v1");
  assert.ok(v1, "the vertex grip must still exist");
  assert.equal(v1!.arc, true, "the arc vertex's grip must be flagged");
  assert.ok(!grips.find((g) => g.kind === "v0")!.arc, "a corner's grip must NOT be");
});

test("⚠ the grip stays a `v${i}` kind — the drag code parses that", () => {
  // `arc` is a flag rather than a new GripKind on purpose: an `a${i}` kind
  // would have to be parsed everywhere `v${i}` is, and one missed site is a
  // grip you can see and cannot drag.
  const on = togglePolyVertexArc(poly("polygon", TRI), 0);
  assert.deepEqual(
    markupGrips(on).filter((g) => /^v\d+$/.test(g.kind)).map((g) => g.kind),
    ["v0", "v1", "v2"],
    "every vertex must still present as v${i}, arc or not",
  );
});
