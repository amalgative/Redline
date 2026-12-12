import { test } from "node:test";
import assert from "node:assert/strict";
import { EllipseCutoutTool, PolygonCutoutTool, resolveTarget } from "./cutoutTools.ts";
import type { ToolContext } from "./Tool.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * The tools' state machines, driven directly.
 *
 * `Tool` takes canonical `Point`s rather than DOM events, so the whole
 * interaction is testable without a canvas — which matters here, because this
 * harness cannot deliver a real pointer event (HANDOFF trap 10). What stays
 * unverified is only the Viewport plumbing that turns a pointer into these
 * calls, and that path is already carrying seven other tools.
 */

const AREA: Markup = {
  id: "area-1", type: "area", page: 0, layerId: null, author: "t", createdAt: 0,
  subject: "Area Measurement", strokeColor: "#000", strokeWidth: 1, strokeOpacity: 1,
  fillColor: null, fillOpacity: 0.2, lineStyle: "solid",
  points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
} as unknown as Markup;

const RECT: Markup = { ...(AREA as object), id: "rect-1", type: "rectangle" } as unknown as Markup;

interface Captured {
  markupId: string;
  ring?: { x: number; y: number }[];
  ellipse?: { cx: number; cy: number; rx: number; ry: number };
}

function makeCtx(over: Partial<ToolContext> = {}) {
  const cutouts: Captured[] = [];
  let redraws = 0;
  const ctx = {
    vp: { scale: 1, offsetX: 0, offsetY: 0 },
    pageHeight: 200,
    page: 0,
    docId: "d",
    activeLayerId: null,
    commitMarkup: () => {},
    commitMarkups: () => {},
    hitTest: () => null,
    setSelection: () => {},
    getSelectedMarkups: () => [],
    pageMarkups: () => [],
    isLocked: () => false,
    replaceMarkup: () => {},
    pushModify: () => {},
    requestRedrawGhost: () => { redraws++; },
    beginCutout: (o: Captured) => { cutouts.push(o); },
    ...over,
  } as unknown as ToolContext;
  return { ctx, cutouts, redraws: () => redraws };
}

// ── target resolution, which is the interaction ─────────────────────────────

test("a SELECTED area wins over whatever is under the click", () => {
  // Hit-testing the first vertex usually finds the page, not the shape — the
  // void's interior is the last place the area's own geometry is.
  const { ctx } = makeCtx({ getSelectedMarkups: () => [AREA], hitTest: () => RECT });
  assert.equal(resolveTarget({ x: 5, y: 5 }, ctx)?.id, "area-1");
});

test("with nothing selected, the area under the click is used", () => {
  const { ctx } = makeCtx({ hitTest: () => AREA });
  assert.equal(resolveTarget({ x: 5, y: 5 }, ctx)?.id, "area-1");
});

test("⚠ a non-area markup is never a target", () => {
  // §645 defines a cutout as removing area FROM a measurement. A rectangle has
  // no measured area to remove any from.
  const { ctx } = makeCtx({ hitTest: () => RECT, getSelectedMarkups: () => [RECT] });
  assert.equal(resolveTarget({ x: 5, y: 5 }, ctx), null);
});

test("a locked area is not a target", () => {
  const { ctx } = makeCtx({ getSelectedMarkups: () => [AREA], isLocked: () => true });
  assert.equal(resolveTarget({ x: 5, y: 5 }, ctx), null);
});

// ── polygon cutout ──────────────────────────────────────────────────────────

test("three clicks and a close deliver the ring to the app", () => {
  const { ctx, cutouts } = makeCtx({ getSelectedMarkups: () => [AREA] });
  const t = new PolygonCutoutTool();
  t.onPointerDown({ x: 10, y: 10 }, ctx);
  t.onPointerDown({ x: 40, y: 10 }, ctx);
  t.onPointerDown({ x: 40, y: 40 }, ctx);
  t.complete(ctx);
  assert.equal(cutouts.length, 1);
  assert.equal(cutouts[0].markupId, "area-1");
  assert.deepEqual(cutouts[0].ring, [{ x: 10, y: 10 }, { x: 40, y: 10 }, { x: 40, y: 40 }]);
});

test("⚠ with no area to attach to, nothing is collected at all", () => {
  // Collecting points that could never be attached would draw a shape belonging
  // to nobody and then silently discard it.
  const { ctx, cutouts } = makeCtx();
  const t = new PolygonCutoutTool();
  t.onPointerDown({ x: 10, y: 10 }, ctx);
  t.onPointerDown({ x: 40, y: 10 }, ctx);
  t.onPointerDown({ x: 40, y: 40 }, ctx);
  assert.equal(t.points().length, 0);
  t.complete(ctx);
  assert.equal(cutouts.length, 0);
});

test("fewer than three corners encloses nothing and is dropped", () => {
  const { ctx, cutouts } = makeCtx({ getSelectedMarkups: () => [AREA] });
  const t = new PolygonCutoutTool();
  t.onPointerDown({ x: 10, y: 10 }, ctx);
  t.onPointerDown({ x: 40, y: 10 }, ctx);
  t.complete(ctx);
  assert.equal(cutouts.length, 0, "an accidental click must not become a void");
});

test("a double-click on the last corner closes the ring", () => {
  const { ctx, cutouts } = makeCtx({ getSelectedMarkups: () => [AREA] });
  const t = new PolygonCutoutTool();
  t.onPointerDown({ x: 10, y: 10 }, ctx);
  t.onPointerDown({ x: 40, y: 10 }, ctx);
  t.onPointerDown({ x: 40, y: 40 }, ctx);
  t.onPointerDown({ x: 40, y: 40 }, ctx); // same spot, immediately
  assert.equal(cutouts.length, 1);
  assert.equal(cutouts[0].ring?.length, 3, "the repeat click closes, it is not a 4th corner");
});

test("the tool resets after delivering, so the next void starts clean", () => {
  const { ctx, cutouts } = makeCtx({ getSelectedMarkups: () => [AREA] });
  const t = new PolygonCutoutTool();
  for (const p of [{ x: 10, y: 10 }, { x: 40, y: 10 }, { x: 40, y: 40 }]) t.onPointerDown(p, ctx);
  t.complete(ctx);
  assert.equal(t.points().length, 0);
  for (const p of [{ x: 60, y: 60 }, { x: 80, y: 60 }, { x: 80, y: 80 }]) t.onPointerDown(p, ctx);
  t.complete(ctx);
  assert.equal(cutouts.length, 2);
  assert.deepEqual(cutouts[1].ring?.[0], { x: 60, y: 60 });
});

test("cancel abandons an in-progress ring", () => {
  const { ctx, cutouts } = makeCtx({ getSelectedMarkups: () => [AREA] });
  const t = new PolygonCutoutTool();
  for (const p of [{ x: 10, y: 10 }, { x: 40, y: 10 }, { x: 40, y: 40 }]) t.onPointerDown(p, ctx);
  t.cancel();
  t.complete(ctx);
  assert.equal(cutouts.length, 0);
});

// ── ellipse cutout ──────────────────────────────────────────────────────────

test("a drag delivers the inscribed ellipse's centre and radii", () => {
  const { ctx, cutouts } = makeCtx({ getSelectedMarkups: () => [AREA] });
  const t = new EllipseCutoutTool();
  t.onPointerDown({ x: 20, y: 20 }, ctx);
  t.onPointerMove({ x: 60, y: 50 }, ctx);
  t.onPointerUp({ x: 60, y: 50 }, ctx);
  assert.equal(cutouts.length, 1);
  assert.deepEqual(cutouts[0].ellipse, { cx: 40, cy: 35, rx: 20, ry: 15 });
  assert.equal(cutouts[0].ring, undefined, "the app samples the ring, not the tool");
});

test("a drag in any direction gives the same ellipse", () => {
  const { ctx, cutouts } = makeCtx({ getSelectedMarkups: () => [AREA] });
  const t = new EllipseCutoutTool();
  t.onPointerDown({ x: 60, y: 50 }, ctx);
  t.onPointerUp({ x: 20, y: 20 }, ctx);
  assert.deepEqual(cutouts[0].ellipse, { cx: 40, cy: 35, rx: 20, ry: 15 });
});

test("a click rather than a drag makes no ellipse", () => {
  const { ctx, cutouts } = makeCtx({ getSelectedMarkups: () => [AREA] });
  const t = new EllipseCutoutTool();
  t.onPointerDown({ x: 20, y: 20 }, ctx);
  t.onPointerUp({ x: 20, y: 20 }, ctx);
  assert.equal(cutouts.length, 0);
});

test("with no area, an ellipse drag delivers nothing", () => {
  const { ctx, cutouts } = makeCtx();
  const t = new EllipseCutoutTool();
  t.onPointerDown({ x: 20, y: 20 }, ctx);
  t.onPointerUp({ x: 60, y: 50 }, ctx);
  assert.equal(cutouts.length, 0);
});
