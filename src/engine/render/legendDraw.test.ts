import { test } from "node:test";
import assert from "node:assert/strict";
import { drawLegend, type LegendDrawRow } from "./viewportAids.ts";

/**
 * The legend overlay, against a recording context — the Browser pane parks the
 * render loop (HANDOFF trap 11), so asserting the drawing calls is both more
 * reliable than a screenshot and keeps working without a browser.
 */

interface Call { op: string; args: unknown[] }

function recorder(width = 40) {
  const calls: Call[] = [];
  const rec = (op: string) => (...args: unknown[]) => { calls.push({ op, args }); };
  return {
    calls,
    save: rec("save"), restore: rec("restore"),
    fillRect: rec("fillRect"), strokeRect: rec("strokeRect"),
    fillText: rec("fillText"), setLineDash: rec("setLineDash"),
    measureText: () => ({ width }),
    texts: () => calls.filter((c) => c.op === "fillText").map((c) => String(c.args[0])),
  } as unknown as CanvasRenderingContext2D & { calls: Call[]; texts: () => string[] };
}

const OPTS = {
  view: { x: 0, y: 0, w: 800, h: 600 },
  title: "Page 1 — 3 markups",
  fg: "#fff",
  bg: "#222",
  border: "#555",
};

const rows: LegendDrawRow[] = [
  { subject: "Wall", color: "#ff0000", count: 3, total: "40'-0\"" },
  { subject: "Slab", color: "#00ff00", count: 1, total: "120 SF" },
  { subject: "Comment", color: "#0000ff", count: 2, total: null },
];

test("every row is drawn, with its subject, count and total", () => {
  const ctx = recorder();
  drawLegend(ctx, rows, 0, OPTS);
  const texts = ctx.texts();
  assert.ok(texts.includes(OPTS.title), "the title is drawn");
  assert.ok(texts.some((t) => t.startsWith("Wall")), texts.join(" | "));
  assert.ok(texts.includes("40'-0\""), "the total is drawn");
  assert.ok(texts.some((t) => t.startsWith("Comment")), "a row with no total still appears");
});

test("a row with no total draws no quantity text for it", () => {
  const ctx = recorder();
  drawLegend(ctx, [{ subject: "Comment", color: "#00f", count: 2, total: null }], 0, OPTS);
  assert.deepEqual(ctx.texts(), [OPTS.title, "Comment  2"], "no invented quantity");
});

test("each row gets a colour swatch", () => {
  const ctx = recorder();
  drawLegend(ctx, rows, 0, OPTS);
  // One background fill plus one swatch per row.
  assert.equal(ctx.calls.filter((c) => c.op === "fillRect").length, 1 + rows.length);
});

test("⚠ hidden rows are announced, never silently dropped", () => {
  // A truncated legend reads as a complete one, and the missing rows are exactly
  // the ones nobody would think to look for.
  const ctx = recorder();
  drawLegend(ctx, rows, 4, OPTS);
  assert.ok(ctx.texts().includes("+4 more"), ctx.texts().join(" | "));
});

test("with nothing hidden there is no '+0 more' line", () => {
  const ctx = recorder();
  drawLegend(ctx, rows, 0, OPTS);
  assert.ok(!ctx.texts().some((t) => t.includes("more")));
});

test("an empty legend draws nothing at all", () => {
  const ctx = recorder();
  drawLegend(ctx, [], 0, OPTS);
  assert.equal(ctx.calls.length, 0, "no empty box floating over the sheet");
});

test("the box is pinned to the top-right of the viewport", () => {
  const ctx = recorder();
  drawLegend(ctx, rows, 0, OPTS);
  const bg = ctx.calls.find((c) => c.op === "fillRect")!;
  const [x, y, w] = bg.args as number[];
  assert.ok(y < 100, `pinned near the top, got y=${y}`);
  assert.ok(x + w <= OPTS.view.w, "and inside the right edge");
  assert.ok(x > OPTS.view.w / 2, "on the right-hand side");
});

test("the box widens for longer content rather than clipping it", () => {
  const narrow = recorder(20);
  const wide = recorder(200);
  drawLegend(narrow, rows, 0, OPTS);
  drawLegend(wide, rows, 0, OPTS);
  const wOf = (c: typeof narrow) => (c.calls.find((x) => x.op === "fillRect")!.args as number[])[2];
  assert.ok(wOf(wide) > wOf(narrow));
});
