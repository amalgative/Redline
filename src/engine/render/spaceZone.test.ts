import { test } from "node:test";
import { stripComments } from "../testing/stripComments.ts";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { drawSpaceZones, ZONE_FILL_ALPHA } from "./spaceZone.ts";
import type { Space } from "../spaces/spaces.ts";
import type { ViewportState } from "../viewport/ViewportTransform.ts";

/**
 * Defect 25 — a Space's colour, painted at last.
 *
 * ⚠⚠ **The defect was never that the drawing code was wrong; there was none.**
 * `Space.color` was stored, paletted, persisted and read by nothing. So the
 * tests that matter here are in two halves, and the second is the one this repo
 * keeps learning: the renderer draws the right thing, **and something actually
 * CALLS it**. A perfect renderer nobody calls is exactly the state this feature
 * was already in.
 */

interface Call { op: string; args: unknown[] }

function recorder() {
  const calls: Call[] = [];
  const rec = (op: string) => (...args: unknown[]) => { calls.push({ op, args }); };
  const ctx: Record<string, unknown> = {
    save: rec("save"), restore: rec("restore"),
    beginPath: rec("beginPath"), closePath: rec("closePath"),
    moveTo: rec("moveTo"), lineTo: rec("lineTo"),
    fill: rec("fill"), stroke: rec("stroke"), fillText: rec("fillText"),
    measureText: () => ({ width: 30 }),
  };
  // Style properties are assignments, not calls — record them in order so a
  // fill that happens BEFORE the alpha is set is visible as a defect.
  const state: Record<string, unknown> = {};
  const proxy = new Proxy(ctx, {
    get: (t, k: string) => (k in t ? t[k] : state[k]),
    set: (_t, k: string, v) => { state[k] = v; calls.push({ op: `set:${k}`, args: [v] }); return true; },
  });
  return { ctx: proxy as unknown as CanvasRenderingContext2D, calls };
}

const VP: ViewportState = { scale: 1, offsetX: 0, offsetY: 0 };
const PAGE_H = 100;

const sp = (over: Partial<Space> = {}): Space => ({
  id: "s1",
  name: "Lobby",
  page: 0,
  points: [{ x: 10, y: 10 }, { x: 40, y: 10 }, { x: 40, y: 30 }, { x: 10, y: 30 }],
  color: "#2e9e4f",
  ...over,
});

/** The value assigned to `key` immediately before the `op`-th call of `op`. */
const valueBefore = (calls: Call[], op: string, key: string): unknown => {
  const at = calls.findIndex((c) => c.op === op);
  for (let i = at - 1; i >= 0; i--) if (calls[i].op === `set:${key}`) return calls[i].args[0];
  return undefined;
};

test("⚠⚠ a Space is FILLED in its own colour — the thing that was measured absent", () => {
  const { ctx, calls } = recorder();
  const n = drawSpaceZones(ctx, [sp()], 0, VP, { pageHeight: PAGE_H });

  assert.equal(n, 1, "it reports what it painted");
  assert.equal(calls.filter((c) => c.op === "fill").length, 1);
  // ✅ The measurement that found the defect looked for `#2e9e4f` in the zone's
  // box and found white paper. This is the same assertion, on the call.
  assert.equal(valueBefore(calls, "fill", "fillStyle"), "#2e9e4f");
  assert.equal(valueBefore(calls, "stroke", "strokeStyle"), "#2e9e4f");
});

test("⚠ the fill is faint — a zone that hides the drawing is a zone people switch off", () => {
  const { ctx, calls } = recorder();
  drawSpaceZones(ctx, [sp()], 0, VP, { pageHeight: PAGE_H });
  const alpha = valueBefore(calls, "fill", "globalAlpha") as number;
  assert.equal(alpha, ZONE_FILL_ALPHA);
  assert.ok(alpha > 0 && alpha <= 0.2, `${alpha} is not a backdrop`);
});

test("⚠ the polygon is traced through every point, not its bounding box", () => {
  // An L-shaped room's box covers floor that is not in the room — the same
  // reason `pointInPolygon` exists rather than a rect test.
  const L = sp({
    points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 40 }, { x: 0, y: 40 }],
  });
  const { ctx, calls } = recorder();
  drawSpaceZones(ctx, [L], 0, VP, { pageHeight: PAGE_H });
  assert.equal(calls.filter((c) => c.op === "moveTo").length, 1);
  assert.equal(calls.filter((c) => c.op === "lineTo").length, 5, "six points = one moveTo + five lineTo");
  assert.equal(calls.filter((c) => c.op === "closePath").length, 1);
});

test("⚠ points go through the page→screen flip, like everything else on that layer", () => {
  const { ctx, calls } = recorder();
  drawSpaceZones(ctx, [sp()], 0, { scale: 2, offsetX: 5, offsetY: 7 }, { pageHeight: PAGE_H });
  // (10,10) canonical → x = 5 + 10*2 = 25, y = 7 + (100-10)*2 = 187.
  assert.deepEqual(calls.find((c) => c.op === "moveTo")?.args, [25, 187]);
});

test("only this page's spaces are drawn, and a degenerate one is skipped", () => {
  const { ctx } = recorder();
  const n = drawSpaceZones(
    ctx,
    [sp({ id: "a" }), sp({ id: "b", page: 1 }), sp({ id: "c", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] })],
    0,
    VP,
    { pageHeight: PAGE_H },
  );
  assert.equal(n, 1, "the other page's zone and the 2-point one are not zones on this sheet");
});

test("no spaces means no drawing at all — not an empty save/restore pair", () => {
  const { ctx, calls } = recorder();
  assert.equal(drawSpaceZones(ctx, [], 0, VP, { pageHeight: PAGE_H }), 0);
  assert.deepEqual(calls, []);
});

test("each zone is labelled with its name, and labels can be turned off", () => {
  const { ctx, calls } = recorder();
  drawSpaceZones(ctx, [sp()], 0, VP, { pageHeight: PAGE_H });
  assert.equal(calls.filter((c) => c.op === "fillText")[0]?.args[0], "Lobby");

  const bare = recorder();
  drawSpaceZones(bare.ctx, [sp()], 0, VP, { pageHeight: PAGE_H, labels: false });
  assert.equal(bare.calls.filter((c) => c.op === "fillText").length, 0);
});

/* ── the half the defect was actually made of ────────────────────────────── */

const VIEWPORT_SRC = readFileSync(fileURLToPath(new URL("../../ui/Viewport.tsx", import.meta.url)), "utf8");
/** Comments stripped — the prose about defect 25 names the same symbols. */
const code = stripComments(VIEWPORT_SRC);

test("⚠⚠ the VIEWPORT CALLS it — a renderer nobody calls is the defect, not the fix", () => {
  assert.match(code, /drawSpaceZones\(/, "nothing paints the zones");
});

test("⚠⚠ NOTHING in the export path draws a zone — canvas only was the ruling", () => {
  // ⚠ The other half of the owner's call, and the half no screenshot can check. A
  // Space is this repo's own concept; shading it into an issued PDF puts a
  // green wash over a drawing for a reader with no way to know what it means.
  // §1255 went the other way for the opposite reason — its stamp exists to
  // inform someone reading the PDF elsewhere.
  const dirs = ["../export", "../print", "../batch"];
  const offenders: string[] = [];
  for (const d of dirs) {
    const dir = fileURLToPath(new URL(d, import.meta.url));
    for (const f of readdirSync(dir)) {
      if (!/\.tsx?$/.test(f) || f.includes(".test.")) continue;
      const src = readFileSync(join(dir, f), "utf8");
      if (/drawSpaceZones\s*\(/.test(stripComments(src))) {
        offenders.push(`${d}/${f}`);
      }
    }
  }
  assert.deepEqual(offenders, [], "a Space zone must not reach a written PDF");
});

test("⚠⚠ …and the viewport SUBSCRIBES to the spaces store, or the paint never re-runs", () => {
  // Defect 26's shape: an effect watching one store while five others changed
  // silently. Drawing a Space would leave the canvas unchanged until some
  // unrelated edit happened to repaint the layer.
  assert.match(code, /useSpacesStore\.subscribe\(/, "a new Space would not appear until something else repainted");
});
