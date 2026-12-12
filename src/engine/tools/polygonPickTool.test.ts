import { test } from "node:test";
import assert from "node:assert/strict";
import { PolygonPickTool } from "./polygonPickTool.ts";
import type { Point, ToolContext } from "./Tool.ts";
import { getTool } from "./tools.ts";

/**
 * `Tool` takes canonical `Point`s rather than DOM events, so the whole
 * interaction is testable without a canvas — which matters, because this harness
 * cannot deliver a real pointer event (HANDOFF trap 10).
 */

function makeCtx() {
  const rings: Point[][] = [];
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
    requestRedrawGhost: () => {
      redraws++;
    },
  } as unknown as ToolContext;
  const tool = new PolygonPickTool("spacepoly", (_c, ring) => {
    rings.push(ring);
  });
  return { ctx, tool, rings, redraws: () => redraws };
}

test("clicking corners and completing delivers the ring", () => {
  const { ctx, tool, rings } = makeCtx();
  for (const p of [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }]) tool.onPointerDown(p, ctx);
  tool.complete(ctx);
  assert.equal(rings.length, 1);
  assert.deepEqual(rings[0], [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }]);
});

test("⚠ an L-shaped room survives — the point of the tool", () => {
  // The rectangle tool cannot express this, and the Space model has stored a
  // polygon since day one; only the tool was the limit.
  const L = [
    { x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 30 },
    { x: 30, y: 30 }, { x: 30, y: 60 }, { x: 0, y: 60 },
  ];
  const { ctx, tool, rings } = makeCtx();
  for (const p of L) tool.onPointerDown(p, ctx);
  tool.complete(ctx);
  assert.deepEqual(rings[0], L, "all six corners, in order");
});

test("fewer than three corners encloses nothing and is dropped", () => {
  const { ctx, tool, rings } = makeCtx();
  tool.onPointerDown({ x: 0, y: 0 }, ctx);
  tool.onPointerDown({ x: 10, y: 0 }, ctx);
  tool.complete(ctx);
  assert.equal(rings.length, 0, "an accidental click must not become a Space");
});

test("a double-click on the last corner closes the ring", () => {
  const { ctx, tool, rings } = makeCtx();
  for (const p of [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }]) tool.onPointerDown(p, ctx);
  tool.onPointerDown({ x: 50, y: 50 }, ctx); // same spot, immediately
  assert.equal(rings.length, 1);
  assert.equal(rings[0].length, 3, "the repeat click closes, it is not a 4th corner");
});

test("a slow second click at the same spot is a corner, not a close", () => {
  // Otherwise a careful user clicking twice in the same place loses the room.
  const { ctx, tool } = makeCtx();
  for (const p of [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }]) tool.onPointerDown(p, ctx);
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 5000;
    tool.onPointerDown({ x: 50, y: 50 }, ctx);
    assert.equal(tool.points().length, 4);
  } finally {
    Date.now = realNow;
  }
});

test("the tool resets after delivering, so the next room starts clean", () => {
  const { ctx, tool, rings } = makeCtx();
  for (const p of [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }]) tool.onPointerDown(p, ctx);
  tool.complete(ctx);
  assert.equal(tool.points().length, 0);
  for (const p of [{ x: 90, y: 90 }, { x: 99, y: 90 }, { x: 99, y: 99 }]) tool.onPointerDown(p, ctx);
  tool.complete(ctx);
  assert.equal(rings.length, 2);
  assert.deepEqual(rings[1][0], { x: 90, y: 90 });
});

test("cancel abandons an in-progress room", () => {
  const { ctx, tool, rings } = makeCtx();
  for (const p of [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }]) tool.onPointerDown(p, ctx);
  tool.cancel();
  tool.complete(ctx);
  assert.equal(rings.length, 0);
  assert.equal(tool.points().length, 0);
});

test("moving before the first click does not start a room", () => {
  const { ctx, tool, redraws } = makeCtx();
  tool.onPointerMove({ x: 10, y: 10 }, ctx);
  assert.equal(tool.points().length, 0);
  assert.equal(redraws(), 0, "and asks for no repaint it does not need");
});

// ── registration ────────────────────────────────────────────────────────────

test("⚠ every new tool id RESOLVES — getTool falls back to select silently", () => {
  // `getTool(id)` returns `registry[id] ?? registry.select`. A tool id that was
  // added to the ToolId union and armed from a panel, but never registered,
  // therefore behaves as the Select tool: no error, no ghost, nothing drawn, and
  // nothing in the console. This is the guard for that.
  const ids = [
    "spacepoly", "polygoncutout", "ellipsecutout", "dynamicfill", "space", "registerpoint",
    // §1664 arms this one from the Folder panel, so nothing in the UI would
    // reveal it silently becoming Select.
    "hyperlink",
    // §1742 — both armed from the Stitching panel, same blind spot.
    "matchline", "stitchregion",
  ];
  for (const id of ids) {
    const t = getTool(id);
    assert.equal(t.id, id, `${id} is not registered — it silently became Select`);
  }
});

test("an unknown id really does fall back, so the test above means something", () => {
  assert.equal(getTool("no-such-tool").id, "select");
});

// ── §1742 the matchline tool ────────────────────────────────────────────────

/** A ToolContext stub: `Tool` takes canonical Points, so the whole state
 *  machine is testable without a browser (HANDOFF). */
function stubCtx() {
  const calls: { a: { x: number; y: number }; b: { x: number; y: number } }[] = [];
  return {
    calls,
    ctx: {
      requestRedrawGhost() {},
      beginMatchline: (seg: { a: { x: number; y: number }; b: { x: number; y: number } }) =>
        calls.push(seg),
    } as never,
  };
}

test("§1742 — a dragged matchline delivers both endpoints", () => {
  const t = getTool("matchline");
  const { ctx, calls } = stubCtx();
  t.onPointerDown({ x: 10, y: 10 }, ctx);
  t.onPointerMove?.({ x: 10, y: 60 }, ctx);
  t.onPointerUp({ x: 10, y: 60 }, ctx);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { a: { x: 10, y: 10 }, b: { x: 10, y: 60 } });
});

test("⚠ endpoint ORDER survives the tool — matchlines join start to start", () => {
  // Normalising these (sorting by y, say) flips the joining sheet end-for-end.
  // The layout still looks plausible; every room is on the wrong side of the
  // seam, and only a measurement across the join would show it.
  const t = getTool("matchline");
  const { ctx, calls } = stubCtx();
  t.onPointerDown({ x: 10, y: 60 }, ctx);
  t.onPointerUp({ x: 10, y: 10 }, ctx);
  assert.deepEqual(calls[0], { a: { x: 10, y: 60 }, b: { x: 10, y: 10 } },
    "drawn downwards, it must be reported downwards");
});

test("a misclick is not a matchline", () => {
  // Zero length gives alignMatchlines no direction to work with.
  const t = getTool("matchline");
  const { ctx, calls } = stubCtx();
  t.onPointerDown({ x: 10, y: 10 }, ctx);
  t.onPointerUp({ x: 11, y: 11 }, ctx);
  assert.equal(calls.length, 0);
});

test("cancel mid-drag abandons the matchline", () => {
  const t = getTool("matchline");
  const { ctx, calls } = stubCtx();
  t.onPointerDown({ x: 10, y: 10 }, ctx);
  t.cancel?.();
  t.onPointerUp({ x: 10, y: 90 }, ctx);
  assert.equal(calls.length, 0, "Escape must not leave a half-drawn matchline armed");
});
