import { test } from "node:test";
import assert from "node:assert/strict";
import type { Markup } from "../scene/markup.ts";
import type { Point, ToolContext } from "./Tool.ts";
import { getTool } from "./tools.ts";

/**
 * §138 — **which tools accept a typed dimension, measured rather than listed.**
 *
 * ⚠⚠⚠ **THIS FILE EXISTS BECAUSE THE HANDOFF'S LIST WAS WRONG IN BOTH
 * DIRECTIONS.** The queue named seven tools still to wire — `polygon`, `arrow`,
 * `area`, `perimeter`, `multilength`, `arc`, `lengthdim` — and four of those
 * were already done, because they are `PolyTool` instances and the seam went on
 * the CLASS. Meanwhile `dimension`, the manual twin of `lengthdim`, was in
 * nobody's list and had nothing. **A list of names cannot see a shared base
 * class or a second registration of the same one**, which is rule 47 wearing a
 * queue item; the registry can, so the registry is asked.
 *
 * ⚠ The seam is OPTIONAL by design: a tool that does not implement it returns
 * null and the keystroke falls through to the shortcut map. That makes an
 * absence indistinguishable from a tool that simply is not finished, so both
 * halves are pinned here — the tools that must offer it, and the tools that
 * must NOT, because a stray `precisionAnchor` on `select` would swallow every
 * digit typed over the sheet.
 */

function makeCtx() {
  const committed: Markup[] = [];
  let redraws = 0;
  const ctx = {
    vp: { scale: 1, offsetX: 0, offsetY: 0 },
    pageHeight: 800,
    page: 0,
    docId: "d",
    activeLayerId: null,
    commitMarkup: (m: Markup) => {
      committed.push(m);
    },
    commitMarkups: () => {},
    hitTest: () => null,
    setSelection: () => {},
    getSelectedMarkups: () => [],
    pageMarkups: () => [],
    isLocked: () => false,
    replaceMarkup: () => {},
    pushModify: () => {},
    deleteMarkups: () => {},
    requestRedrawGhost: () => {
      redraws++;
    },
  } as unknown as ToolContext;
  return { ctx, committed, redraws: () => redraws };
}

const A: Point = { x: 100, y: 100 };
const B: Point = { x: 160, y: 100 };

/**
 * Every tool that accumulates clicked points, as `docs/SKETCH_TO_SCALE_COST.md`
 * costs them — plus `dimension`, which that costing missed.
 */
const OFFERS = [
  "line", "rectangle", "ellipse", "length", "redaction",
  "polyline", "polygon", "multilength", "perimeter", "area",
  "arrow", "arc", "lengthdim", "dimension",
] as const;

/** Tools that must stay out of the way of the shortcut map. */
const DECLINES = ["select", "lasso", "pen", "eraser", "text", "note", "flag", "count", "callout", "stamp"] as const;

test("§138 every point-accumulating tool offers the precision seam once it is mid-draw", () => {
  for (const id of OFFERS) {
    const { ctx } = makeCtx();
    const t = getTool(id);
    t.cancel();
    assert.equal(t.precisionAnchor?.() ?? null, null, `${id}: must offer nothing before the first point`);
    t.onPointerDown(A, ctx);
    const anchor = t.precisionAnchor?.() ?? null;
    assert.deepEqual(anchor, A, `${id}: the anchor is the point just placed`);
    assert.equal(typeof t.precisionCommit, "function", `${id}: an anchor with no commit accepts nothing`);
    t.cancel();
  }
});

test("⚠ a tool without the seam returns nothing, so a typed digit still reaches the shortcut map", () => {
  for (const id of DECLINES) {
    const { ctx } = makeCtx();
    const t = getTool(id);
    t.cancel();
    t.onPointerDown(A, ctx);
    assert.equal(t.precisionAnchor?.() ?? null, null, `${id}: must not claim the keystroke`);
    t.cancel();
  }
});

test("⚠⚠ the direction is null until the cursor leaves the anchor — 0 would be due east", () => {
  for (const id of OFFERS) {
    const { ctx } = makeCtx();
    const t = getTool(id);
    t.cancel();
    t.onPointerDown(A, ctx);
    assert.equal(
      t.precisionDirection?.() ?? null,
      null,
      `${id}: a cursor sitting on the anchor has no direction, and null is not 0`,
    );
    t.onPointerMove({ x: 100, y: 160 }, ctx); // straight up in canonical Y-up space
    assert.equal(Math.round(t.precisionDirection?.() ?? NaN), 90, `${id}: reports the way it is pointing`);
    t.cancel();
  }
});

test("a shape tool commits its exact second point and finishes, as a click does", () => {
  const { ctx, committed } = makeCtx();
  const t = getTool("line");
  t.cancel();
  t.onPointerDown(A, ctx);
  t.precisionCommit!(B, ctx);
  assert.equal(committed.length, 1);
  assert.equal(committed[0].type, "line");
  assert.equal(t.precisionAnchor?.() ?? null, null, "the gesture is over");
});

test("a poly tool adds the exact vertex and carries on", () => {
  const { ctx, committed } = makeCtx();
  const t = getTool("polyline");
  t.cancel();
  t.onPointerDown(A, ctx);
  t.precisionCommit!(B, ctx);
  assert.equal(committed.length, 0, "a polyline is not finished by a vertex");
  assert.deepEqual(t.precisionAnchor?.(), B, "the next distance runs from the vertex just typed");
  t.cancel();
});

test("an arrow adds the exact point and carries on", () => {
  const { ctx, committed } = makeCtx();
  const t = getTool("arrow");
  t.cancel();
  t.onPointerDown(A, ctx);
  t.precisionCommit!(B, ctx);
  assert.equal(committed.length, 0);
  assert.deepEqual(t.precisionAnchor?.(), B);
  t.cancel();
});

/**
 * ⚠⚠ Two typed vertices landing near one another must not FINISH the shape.
 * `lastClickAt`/`lastClickPt` detect the double-click that completes a poly or
 * an arrow; a typed point is not a click, and arming them would let the second
 * typed segment close the polygon on its own.
 */
for (const id of ["polyline", "arrow"] as const) {
  test(`⚠⚠ ${id}: typed points do not arm the double-click that finishes the shape`, () => {
    const { ctx, committed } = makeCtx();
    const t = getTool(id);
    t.cancel();
    t.onPointerDown(A, ctx);
    t.precisionCommit!(B, ctx);
    // A click landing exactly on the typed vertex, immediately after it: this is
    // the arrangement a double-click detector fires on.
    t.onPointerDown(B, ctx);
    assert.equal(committed.length, 0, "the shape must still be open");
    t.cancel();
  });
}

/**
 * ⚠⚠ The arc's bow and the dimension's offset are NOT offered, deliberately.
 * Neither is a distance the user would type as a vector from the last point —
 * the arc's is a mid-ordinate from the chord's middle and the dimension's is a
 * presentation offset in PDF points — so the field would apply a typed length to
 * a different quantity and look right doing it.
 */
for (const id of ["arc", "lengthdim", "dimension"] as const) {
  test(`⚠⚠ ${id} offers the seam for its span only, not for the pick that follows`, () => {
    const { ctx } = makeCtx();
    const t = getTool(id);
    t.cancel();
    t.onPointerDown(A, ctx);
    t.precisionCommit!(B, ctx);
    assert.equal(t.precisionAnchor?.() ?? null, null, `${id}: the third pick has no typed meaning`);
    t.cancel();
  });
}

test("⚠ a typed point on top of the anchor is refused where a click there is", () => {
  for (const id of ["arc", "lengthdim"] as const) {
    const { ctx } = makeCtx();
    const t = getTool(id);
    t.cancel();
    t.onPointerDown(A, ctx);
    t.precisionCommit!({ x: A.x + 0.5, y: A.y }, ctx);
    assert.deepEqual(t.precisionAnchor?.(), A, `${id}: a degenerate span must not be accepted`);
    t.cancel();
  }
});

/**
 * ⚠⚠⚠ **THE TOOLS ARE SHARED SINGLETONS.** `getTool` returns one instance per
 * id from a module-level registry, so a tool left mid-gesture by one test — or
 * by one aborted user gesture — is still mid-gesture for the next. This is not
 * a test-harness artefact: it is why `cancel()` runs at both ends above, and it
 * is pinned so the day the registry becomes per-call the assumption fails loudly
 * rather than the tests quietly stopping to mean anything.
 */
test("⚠ getTool hands back the same instance every time", () => {
  assert.equal(getTool("polyline"), getTool("polyline"));
});

/* ── §43.1: a FIRST point typed from the page's origin ─────────────────────── */

test("§43.1 every tool that takes a typed NEXT point also takes a typed FIRST one", () => {
  assert.ok(OFFERS.length >= 14);
  for (const id of OFFERS) {
    const { ctx } = makeCtx();
    const t = getTool(id);
    t.cancel();
    assert.equal(typeof t.precisionStart, "function", `${id}: offers typed next points but cannot start from a typed one`);
    t.precisionStart!(A, ctx);
    assert.deepEqual(t.precisionAnchor?.() ?? null, A, `${id}: the typed first point is the anchor, as a click would make it`);
    t.cancel();
  }
});

test("⚠ a tool that declines typed input declines a typed first point too", () => {
  for (const id of DECLINES) {
    assert.equal(getTool(id).precisionStart, undefined, `${id}: must not claim a digit typed over the sheet`);
  }
});

test("⚠⚠ a typed first point does NOT discard a gesture already in progress", () => {
  for (const id of OFFERS) {
    const { ctx } = makeCtx();
    const t = getTool(id);
    t.cancel();
    t.onPointerDown(A, ctx);
    t.precisionStart!(B, ctx);
    assert.deepEqual(t.precisionAnchor?.() ?? null, A, `${id}: the first point clicked must survive a stray start`);
    t.cancel();
  }
});

test("a line started AND finished by typing is the exact segment typed", () => {
  const { ctx, committed } = makeCtx();
  const t = getTool("line");
  t.cancel();
  t.precisionStart!(A, ctx);
  assert.equal(committed.length, 0, "a first point alone draws nothing");
  t.precisionCommit!(B, ctx);
  assert.equal(committed.length, 1);
  const m = committed[0] as unknown as { x1: number; y1: number; x2: number; y2: number };
  assert.deepEqual([m.x1, m.y1, m.x2, m.y2], [A.x, A.y, B.x, B.y]);
});

for (const id of ["polyline", "arrow"] as const) {
  test(`⚠⚠ ${id}: a typed first point does not arm the double-click that finishes`, () => {
    const { ctx, committed } = makeCtx();
    const t = getTool(id);
    t.cancel();
    t.precisionStart!(A, ctx);
    t.precisionCommit!(B, ctx);
    /* ⚠⚠ THE ARRANGEMENT MATTERS: the finishing double-click needs at least TWO
       points already placed. The first version of this test clicked after ONE, so
       it could not fire whatever the code did — and a mutation that armed the
       detector survived it. Two typed points, then a click on the FIRST at once. */
    t.onPointerDown(A, ctx);
    assert.equal(committed.length, 0, "the shape must still be open");
    t.cancel();
  });
}

test("⚠⚠ a typed arrowhead is NOT snapped to a nearby arrow, though a clicked one is", () => {
  const near = { x: A.x + 2, y: A.y };
  const existingArrow = { type: "arrow", x1: near.x, y1: near.y, x2: 300, y2: 300 } as unknown as Markup;
  const { ctx } = makeCtx();
  (ctx as unknown as { pageMarkups: () => Markup[] }).pageMarkups = () => [existingArrow];
  const t = getTool("arrow");

  t.cancel();
  t.onPointerDown(A, ctx);
  assert.deepEqual(t.precisionAnchor?.(), near, "control: a CLICK two points away snaps to the existing vertex");
  t.cancel();

  t.precisionStart!(A, ctx);
  assert.deepEqual(t.precisionAnchor?.(), A, "a TYPED coordinate stays exactly where it was named");
  t.cancel();
});
