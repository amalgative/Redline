import { test } from "node:test";
import assert from "node:assert/strict";
import { PEER_CURSOR, drawPeers, labelBox } from "./collabCursors.ts";
import type { Peer } from "../ipc/collabPresence.ts";
import type { Markup } from "../engine/scene/markup.ts";

/**
 * §H12 — what the canvas draws for other people.
 *
 * ## ⚠⚠ A RECORDING CONTEXT, NOT A PIXEL DIFF
 *
 * Canvas work in this repo is normally proved by a probe reading pixels, and
 * one does read these (`probe-collabcursors.mjs`). But a pixel is a poor
 * instrument for *which peer* and *why nothing was drawn*: an empty canvas
 * looks the same whether nobody is in the room, the page mapping is broken, or
 * every peer was filtered out. So the context here records the CALLS, and each
 * test names which of those three it is distinguishing.
 */

/* ── the doubles ──────────────────────────────────────────────────────────── */

interface Call {
  op: string;
  args: unknown[];
  fill: string;
  stroke: string;
}

function recorder() {
  const calls: Call[] = [];
  const state = { fillStyle: "", strokeStyle: "", font: "", lineWidth: 0 };
  const rec =
    (op: string) =>
    (...args: unknown[]) => {
      calls.push({ op, args, fill: String(state.fillStyle), stroke: String(state.strokeStyle) });
    };
  const ctx = {
    save: rec("save"),
    restore: rec("restore"),
    beginPath: rec("beginPath"),
    closePath: rec("closePath"),
    moveTo: rec("moveTo"),
    lineTo: rec("lineTo"),
    fill: rec("fill"),
    stroke: rec("stroke"),
    fillRect: rec("fillRect"),
    strokeRect: rec("strokeRect"),
    fillText: rec("fillText"),
    setLineDash: rec("setLineDash"),
    /* ⚠ 6 px a character, fixed. A real `measureText` depends on a font the
       test host does not have, and a layout assertion that moves with the
       machine is not an assertion. */
    measureText: (s: string) => ({ width: s.length * 6 }),
    set fillStyle(v: string) {
      state.fillStyle = v;
    },
    set strokeStyle(v: string) {
      state.strokeStyle = v;
    },
    set font(v: string) {
      state.font = v;
    },
    set lineWidth(v: number) {
      state.lineWidth = v;
    },
    set textBaseline(_v: string) {},
    set textAlign(_v: string) {},
  } as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}

const peer = (over: Partial<Peer> = {}): Peer => ({
  clientId: "c1",
  name: "Ada",
  color: "hsl(200 70% 45%)",
  page: 0,
  selection: [],
  ...over,
});

const style = {
  strokeColor: "#ff0000",
  strokeWidth: 2,
  strokeOpacity: 1,
  fillColor: null,
  fillOpacity: 1,
  lineStyle: "solid",
} as const;

const rect = (id: string, page = 0, x = 0): Markup =>
  ({
    id,
    type: "rectangle",
    page,
    layerId: null,
    ...style,
    author: "dev",
    createdAt: 1,
    subject: "Rectangle",
    x,
    y: 0,
    width: 10,
    height: 10,
  }) as unknown as Markup;

/** Identity mapping, so a screen assertion is about the DRAWING and not the viewport. */
const ctxFor = (markups: Markup[], pages = [0]) => ({
  toScreen: (x: number, y: number) => ({ x, y }),
  markups,
  pages,
  view: { w: 1000, h: 800 },
});

const opsIn = (calls: Call[]) => calls.map((c) => c.op);

/* ── who draws ────────────────────────────────────────────────────────────── */

/**
 * ⚠⚠ **THE VACUITY CHECK, FIRST.** Every assertion below is about something
 * NOT being drawn, and all of them would pass against a `drawPeers` that
 * returned immediately. This is the one that says the function draws at all.
 */
test("⚠⚠ a peer on a visible page draws a cursor and a name", () => {
  const { ctx, calls } = recorder();
  const n = drawPeers(ctx, [peer({ cursor: { x: 100, y: 100 } })], ctxFor([]));
  assert.equal(n, 1, "one peer drew");
  assert.ok(opsIn(calls).includes("fillText"), "the name went on the canvas");
  const label = calls.find((c) => c.op === "fillText")!;
  assert.equal(label.args[0], "Ada");
  const tag = calls.find((c) => c.op === "fillRect")!;
  assert.equal(tag.fill, "hsl(200 70% 45%)", "the tag is the PEER's colour, not a constant");
});

/**
 * ⚠⚠⚠ **A PEER ON ANOTHER PAGE IS NOT ON THIS SHEET.** Without the page
 * filter every cursor in a 300-sheet set lands on whatever page is in front,
 * at coordinates that mean nothing — which reads as cursors teleporting, not
 * as a missing filter.
 */
test("⚠⚠⚠ a peer looking at another page draws nothing here", () => {
  const { ctx, calls } = recorder();
  const n = drawPeers(ctx, [peer({ page: 7, cursor: { x: 100, y: 100 } })], ctxFor([], [0, 1]));
  assert.equal(n, 0);
  assert.ok(!opsIn(calls).includes("fillText"), `something was drawn: ${opsIn(calls).join(",")}`);
});

/**
 * ⚠⚠ **A PEER WHO HAS SAID NOTHING DRAWS NOTHING, AND IS NOT COUNTED.** They
 * are in the roster — the panel lists them — but presence is optional in the
 * wire: `PresenceSchema` makes `cursor`, `page` and `selection` all optional,
 * so a client that sends only a name is a client this must survive.
 *
 * ⚠ The COUNT is the point. Counting peers-on-page rather than peers-drawn
 * would report "1 drawn" over a blank canvas, and that number is exactly what
 * a caller uses to tell a broken mapping from an empty room.
 */
test("⚠⚠ a peer with no cursor and no selection draws nothing, and is not counted", () => {
  const { ctx, calls } = recorder();
  const n = drawPeers(ctx, [peer()], ctxFor([rect("m1")]));
  assert.equal(n, 0, "a silent peer must not be counted as drawn");
  assert.deepEqual(
    opsIn(calls).filter((o) => o !== "save" && o !== "restore"),
    [],
    "nothing but the save/restore pair",
  );
});

/* ── selections ───────────────────────────────────────────────────────────── */

/**
 * ⚠⚠ A selection arrives as BARE IDS. A peer may have selected a markup we have
 * not received yet, or one we have already seen deleted — `peerSelection`
 * resolves against our own scene so what is outlined is something actually on
 * this canvas.
 */
test("⚠⚠ a selection we cannot resolve outlines nothing", () => {
  const { ctx, calls } = recorder();
  const n = drawPeers(ctx, [peer({ selection: ["ghost"] })], ctxFor([rect("m1")]));
  assert.equal(n, 0, "an unresolvable id is not a drawing");
  assert.ok(!opsIn(calls).includes("strokeRect"));
});

test("a resolvable selection is outlined in the peer's colour, with no cursor needed", () => {
  const { ctx, calls } = recorder();
  const n = drawPeers(ctx, [peer({ selection: ["m1"] })], ctxFor([rect("m1"), rect("m2")]));
  assert.equal(n, 1, "an outline alone is a drawing");
  const boxes = calls.filter((c) => c.op === "strokeRect");
  assert.equal(boxes.length, 1, "exactly the selected one");
  assert.equal(boxes[0].stroke, "hsl(200 70% 45%)");

  /* ⚠ The pad is OUTSIDE the markup: an outline exactly on the bounds is
     indistinguishable from the markup's own stroke. */
  const p = PEER_CURSOR.outlinePad;
  assert.deepEqual(boxes[0].args, [0 - p, 0 - p, 10 + p * 2, 10 + p * 2]);
});

/**
 * ⚠⚠⚠ **THE ONE `peerSelection` CANNOT CATCH, BECAUSE IT FILTERS BY ID ALONE.**
 * A peer on page 0 who still has a markup on page 3 selected would have it
 * outlined *here*, at page-3 coordinates mapped through page 0 — a dashed box
 * over unrelated drawing, with nothing on screen to explain it.
 */
test("⚠⚠⚠ a selected markup on a DIFFERENT page than the peer is not outlined", () => {
  const { ctx, calls } = recorder();
  const n = drawPeers(ctx, [peer({ page: 0, selection: ["far"] })], ctxFor([rect("far", 3)]));
  assert.equal(n, 0);
  assert.ok(!opsIn(calls).includes("strokeRect"), "a page-3 markup was outlined on page 0");
});

/* ── the label, at the edges ──────────────────────────────────────────────── */

/**
 * ⚠⚠⚠ **A CLIPPED TAG IS AN ANONYMOUS CURSOR, WHICH IS WORSE THAN NO CURSOR** —
 * something moves on your drawing and you cannot tell who. And the edge is
 * where a pointer spends much of its time: that is where the rails, the panel
 * borders and the scrollbars are.
 */
test("⚠⚠⚠ the name tag flips rather than being clipped at either edge", () => {
  const view = { w: 1000, h: 800 };
  const mid = labelBox(400, 400, 60, 17, view);
  assert.ok(mid.x > 400, "in open space it sits to the right");
  assert.ok(mid.y > 400, "…and below");

  const right = labelBox(980, 400, 60, 17, view);
  assert.ok(right.x + 60 <= view.w, `a tag at the right edge is off screen: ${right.x}`);
  assert.ok(right.x < 980, "…so it flipped to the other side");

  const bottom = labelBox(400, 790, 60, 17, view);
  assert.ok(bottom.y + 17 <= view.h, `a tag at the bottom edge is off screen: ${bottom.y}`);

  const corner = labelBox(995, 795, 60, 17, view);
  assert.ok(corner.x + 60 <= view.w && corner.y + 17 <= view.h, "both axes flip together");
});

/**
 * ⚠ The other end of the same rule, and the one a flip can break: in a window
 * too small for the tag on either side it must still start on screen. Clamped
 * at zero rather than flipped to a negative x.
 */
test("⚠ a tag wider than the window still starts on screen", () => {
  const b = labelBox(10, 10, 400, 17, { w: 300, h: 200 });
  assert.ok(b.x >= 0 && b.y >= 0, `off the left/top: ${b.x},${b.y}`);
});

/**
 * ⚠ An unnamed peer gets a word, not an empty tag. `collabProtocol` requires
 * `name` but not that it means anything, and a coloured rectangle with nothing
 * in it reads as a rendering fault.
 */
test("⚠ a peer with a blank name is still named", () => {
  const { ctx, calls } = recorder();
  drawPeers(ctx, [peer({ name: "   ", cursor: { x: 10, y: 10 } })], ctxFor([]));
  assert.equal(calls.find((c) => c.op === "fillText")!.args[0], "Someone");
});

/**
 * ⚠ THE CONTROL ON THE LOOP: two peers must produce two of everything. A
 * function that drew only the first would satisfy every single-peer assertion
 * above.
 */
test("⚠ two peers on one page both draw", () => {
  const { ctx, calls } = recorder();
  const n = drawPeers(
    ctx,
    [peer({ cursor: { x: 10, y: 10 } }), peer({ clientId: "c2", name: "Grace", cursor: { x: 50, y: 50 } })],
    ctxFor([]),
  );
  assert.equal(n, 2);
  assert.deepEqual(
    calls.filter((c) => c.op === "fillText").map((c) => c.args[0]),
    ["Ada", "Grace"],
  );
});
