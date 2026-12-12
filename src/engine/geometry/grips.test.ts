import { test } from "node:test";
import assert from "node:assert/strict";
import { markupGrips } from "./grips.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * `markupGrips` — the drag handles a selected markup offers.
 *
 * ⚠ Written 2026-08-06 for one rule in it: the **label grip**, which must exist
 * exactly when a label is DRAWN. `labelText.ts` decides that, and this file
 * decides whether it can be dragged; the two are separate modules reasoning
 * about one thing, which is the shape that has already cost this branch four
 * defects (`HANDOFF.md`, "if you touch one, grep the other").
 *
 * The specific hazard: §952 "Show Caption" (`/Cap` → `showTotalLabel`) was
 * honoured for `polylength` alone until 2026-08-06. Extending it to every
 * measurement type made the area branch here — which checked only the vertex
 * count — offer a drag grip for a label nothing renders. A grip for an
 * invisible thing is worse than a missing one: it moves a label the user
 * cannot see, and the offset persists.
 *
 * ⚠ This file covers the label rule and the poly/line grip shapes. It is NOT a
 * full sweep of `markupGrips` — the bounding-box branch is exercised only
 * enough to prove the poly branch is the one being taken.
 */

const base = {
  page: 0, layerId: null, author: "t", createdAt: 0, subject: "S",
  strokeColor: "#ff0000", strokeWidth: 1, strokeOpacity: 1,
  fillColor: null, fillOpacity: 0.2, lineStyle: "solid" as const,
};

const mk = (type: string, over: object = {}): Markup =>
  ({ ...base, id: `${type}-1`, type, ...over }) as unknown as Markup;

const SQUARE = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
const RUN = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];

const kinds = (m: Markup) => markupGrips(m).map((g) => g.kind);
const hasLabel = (m: Markup) => kinds(m).includes("label");

// ── the label grip tracks the caption, on both poly measurement types ────────

/**
 * Every markup type that emits a `label` grip. ⚠ Swept rather than enumerated
 * per test: the bug was that ONE branch checked the caption and three did not,
 * so a test naming a single type is one that could have been written while the
 * bug was live. Three of these four were found only by reading the whole file
 * after fixing the first.
 */
const LABEL_BEARING: { name: string; over: object }[] = [
  { name: "area", over: { type: "area", points: SQUARE } },
  { name: "polylength", over: { type: "polylength", points: RUN, closed: false } },
  { name: "length", over: { type: "length", x1: 0, y1: 0, x2: 10, y2: 0 } },
  { name: "lengthdim", over: { type: "lengthdim", x1: 0, y1: 0, x2: 10, y2: 0 } },
];

const labelled = (over: object, extra: object = {}) =>
  hasLabel(mk((over as { type: string }).type, { ...over, ...extra }));

test("every label-bearing measurement type offers a label grip by default", () => {
  // Vacuity control: if these were already absent, the suppression test below
  // would pass against a module that never emits a label grip at all.
  for (const { name, over } of LABEL_BEARING) {
    assert.ok(labelled(over), `${name}: expected a label grip by default`);
  }
});

test("⚠⚠ §952 — showTotalLabel:false removes the label grip on EVERY type that has one", () => {
  // An orphan grip drags a label the user cannot see, and the offset persists.
  const orphans = LABEL_BEARING
    .filter(({ over }) => labelled(over, { showTotalLabel: false }))
    .map(({ name }) => name);
  assert.deepEqual(orphans, [], "these still offer a grip for a label nothing draws");
});

test("an absent caption still shows the grip — absent must not mean off", () => {
  // Every measurement saved before the field existed has it absent.
  for (const v of [undefined, true]) {
    assert.ok(hasLabel(mk("area", { points: SQUARE, showTotalLabel: v })), `area, showTotalLabel=${v}`);
  }
});

test("⚠ an area under 3 points has no label to drag, caption on or not", () => {
  // The two conditions are independent, and this is the one that is NOT about
  // the caption: two points do not enclose an area, so there is no value to
  // label. Collapsing them into a single check loses this.
  assert.equal(hasLabel(mk("area", { points: SQUARE.slice(0, 2) })), false);
  assert.equal(hasLabel(mk("area", { points: SQUARE.slice(0, 2), showTotalLabel: true })), false);
});

test("⚠ a polylength of 2 points DOES keep its label — the 3-point floor is area-only", () => {
  // A two-point run is a perfectly good length. Applying the area floor to both
  // would silently drop the grip on the commonest multi-length there is.
  assert.ok(hasLabel(mk("polylength", { points: RUN.slice(0, 2), closed: false })));
});

// ── the rest of the branch, so the above is known to be reached ─────────────

test("poly markups grip by VERTEX, one per point, plus rotate", () => {
  // ⚠ Asserted as the WHOLE list rather than `includes`, so a stray extra grip
  // is caught. Both surprises here were mine, not the module's: a polygon also
  // carries `rotate`, and the box type is `rectangle` (see below) — a reminder
  // that a test's expectation is a claim about the author's memory first.
  const g = kinds(mk("polygon", { points: SQUARE }));
  assert.deepEqual(g, ["v0", "v1", "v2", "v3", "rotate"], "no bounding box, and no label on a non-measurement");
});

test("a non-measurement poly gets no label grip however its caption is set", () => {
  // `showTotalLabel` is meaningless on a polygon; reading it here would invent
  // a draggable label on a shape that has none.
  assert.equal(hasLabel(mk("polygon", { points: SQUARE, showTotalLabel: false })), false);
  assert.equal(hasLabel(mk("polyline", { points: SQUARE })), false);
});

test("a rectangle takes the bounding-box branch, not the poly one", () => {
  const g = kinds(mk("rectangle", { x: 0, y: 0, width: 10, height: 10 }));
  assert.ok(g.includes("nw") && g.includes("se"), `expected box handles, got ${g.join(",")}`);
  assert.equal(g.includes("v0"), false);
  assert.equal(g.includes("label"), false, "a rectangle is not a measurement poly");
});
