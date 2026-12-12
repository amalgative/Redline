import { test } from "node:test";
import assert from "node:assert/strict";
import { fitPlan, planStitch, toPreview } from "./stitchCompose.ts";
import { solveStitch, type Matchline } from "./stitch.ts";
import { EMPTY_STITCH, setPair, type DocStitch } from "./stitchDoc.ts";
import { drawStitchPreview } from "../render/stitchPreview.ts";

/**
 * §279/§1742 — composing the stitched view.
 *
 * The placement half is pure and lives here. The painter is checked against a
 * RECORDING CONTEXT rather than a screenshot, because the Browser pane parks the
 * render loop (HANDOFF trap 11) — same reason, and same shape, as
 * `legendDraw.test.ts`.
 */

const ml = (id: string, page: number, name: string, ax: number, ay: number, bx: number, by: number): Matchline =>
  ({ id, page, name, a: { x: ax, y: ay }, b: { x: bx, y: by } });

const box = (id: string, page: number, w = 600, h = 700) => ({
  id,
  page,
  points: [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ],
});

/** Two sheets meeting along a vertical seam, both placed. */
function twoSheets(): { doc: DocStitch; layout: ReturnType<typeof solveStitch> } {
  const doc = setPair(
    {
      ...EMPTY_STITCH,
      regions: [box("r0", 0), box("r1", 1)],
      matchlines: [ml("a", 0, "M1", 600, 0, 600, 700), ml("b", 1, "M2", 0, 0, 0, 700)],
    },
    "a",
    "b",
  );
  return { doc, layout: solveStitch(doc.matchlines, doc.pairs, 0) };
}

test("both sheets are placed, and the second is offset by the seam", () => {
  const { doc, layout } = twoSheets();
  assert.deepEqual(layout.problems, [], JSON.stringify(layout.problems));
  const plan = planStitch(doc, layout);
  assert.equal(plan.regions.length, 2);
  assert.deepEqual(plan.droppedPages, []);

  const p0 = plan.regions.find((r) => r.page === 0)!;
  const p1 = plan.regions.find((r) => r.page === 1)!;
  // Sheet 0 sits at the origin; sheet 1 starts where sheet 0's seam is.
  assert.ok(Math.min(...p0.placed.map((p) => p.x)) < Math.min(...p1.placed.map((p) => p.x)));
  assert.ok(Math.abs(Math.min(...p1.placed.map((p) => p.x)) - 600) < 1e-6);
});

test("⚠ sheets are never SCALED — a placed region keeps its own size", () => {
  // solveStitch refuses a length mismatch precisely so nothing has to resize a
  // sheet; nothing here may reintroduce a per-page scale either, or every
  // measurement taken across the join is wrong.
  const { doc, layout } = twoSheets();
  const plan = planStitch(doc, layout);
  for (const r of plan.regions) {
    const w = Math.max(...r.placed.map((p) => p.x)) - Math.min(...r.placed.map((p) => p.x));
    const h = Math.max(...r.placed.map((p) => p.y)) - Math.min(...r.placed.map((p) => p.y));
    assert.ok(Math.abs(w - 600) < 1e-6, `width became ${w}`);
    assert.ok(Math.abs(h - 700) < 1e-6, `height became ${h}`);
  }
});

test("⚠ a region on an UNPLACED page is dropped and REPORTED, not stacked at the origin", () => {
  // Falling back to the identity piles every unreachable sheet onto the root at
  // the origin: a garbled overlay that reads as a rendering bug rather than as
  // "this sheet has no route into the layout". Worse, silently omitting it
  // yields a composed drawing that is missing a sheet and looks complete.
  const doc: DocStitch = {
    ...EMPTY_STITCH,
    regions: [box("r0", 0), box("r9", 9)], // page 9 has no matchline
    matchlines: [ml("a", 0, "M1", 600, 0, 600, 700)],
  };
  const plan = planStitch(doc, solveStitch(doc.matchlines, doc.pairs, 0));
  assert.deepEqual(plan.regions.map((r) => r.page), [0]);
  assert.deepEqual(plan.droppedPages, [9]);
});

test("a seam knows whether it is joined — an unpaired matchline is why a sheet is missing", () => {
  const { doc, layout } = twoSheets();
  assert.ok(planStitch(doc, layout).seams.every((s) => s.joined));

  const loose: DocStitch = { ...doc, pairs: [] };
  const plan = planStitch(loose, solveStitch(loose.matchlines, loose.pairs, 0));
  assert.ok(plan.seams.every((s) => !s.joined));
});

test("§1757 — includeMarkups is carried into the plan, not re-read later", () => {
  const { doc, layout } = twoSheets();
  assert.equal(planStitch(doc, layout).includeMarkups, true);
  assert.equal(planStitch({ ...doc, includeMarkups: false }, layout).includeMarkups, false);
});

// ── fitting ─────────────────────────────────────────────────────────────────

test("⚠ fit uses ONE scale for both axes", () => {
  // Fitting x and y independently stretches the view and every angle in it,
  // which on a drawing reads as a real geometric error rather than a preview.
  const f = fitPlan({ minX: 0, minY: 0, maxX: 1200, maxY: 700 }, 400, 400);
  const wide = { minX: 0, minY: 0, maxX: 1200, maxY: 700 };
  const w = (wide.maxX - wide.minX) * f.scale;
  const h = (wide.maxY - wide.minY) * f.scale;
  assert.ok(w <= 400 && h <= 400, `${w}×${h} must fit`);
  assert.ok(Math.abs(w / h - 1200 / 700) < 1e-6, "aspect ratio must survive the fit");
});

test("an empty plan fits harmlessly rather than dividing by zero", () => {
  const f = fitPlan(null, 300, 200);
  assert.ok(Number.isFinite(f.scale) && Number.isFinite(f.tx) && Number.isFinite(f.ty));
});

test("⚠ the preview flips Y — canonical is Y-up, a canvas is Y-down", () => {
  // Skipping the flip mirrors the whole layout about its centre, which on a
  // symmetric set of sheets looks like a plausible arrangement.
  const f = fitPlan({ minX: 0, minY: 0, maxX: 100, maxY: 100 }, 200, 200);
  const low = toPreview({ x: 0, y: 0 }, f, 200);
  const high = toPreview({ x: 0, y: 100 }, f, 200);
  assert.ok(high.y < low.y, `y=100 should be ABOVE y=0 on screen (${high.y} vs ${low.y})`);
});

// ── the painter, against a recording context ────────────────────────────────

interface Call { op: string; args: unknown[] }
function recorder() {
  const calls: Call[] = [];
  const rec = (op: string) => (...args: unknown[]) => { calls.push({ op, args }); };
  return {
    calls,
    save: rec("save"), restore: rec("restore"), beginPath: rec("beginPath"),
    moveTo: rec("moveTo"), lineTo: rec("lineTo"), closePath: rec("closePath"),
    fill: rec("fill"), stroke: rec("stroke"), fillText: rec("fillText"),
    setLineDash: rec("setLineDash"),
    texts: () => calls.filter((c) => c.op === "fillText").map((c) => String(c.args[0])),
    dashes: () => calls.filter((c) => c.op === "setLineDash").map((c) => JSON.stringify(c.args[0])),
  } as unknown as CanvasRenderingContext2D & { calls: Call[]; texts: () => string[]; dashes: () => string[] };
}

test("every placed sheet is drawn and labelled", () => {
  const { doc, layout } = twoSheets();
  const ctx = recorder();
  drawStitchPreview(ctx, planStitch(doc, layout), { width: 300, height: 200 });
  const texts = ctx.texts();
  assert.ok(texts.includes("Page 1"), texts.join(" | "));
  assert.ok(texts.includes("Page 2"), texts.join(" | "));
});

test("⚠ a LOOSE seam is dashed and a joined one is not — they must not look alike", () => {
  const { doc, layout } = twoSheets();
  const joined = recorder();
  drawStitchPreview(joined, planStitch(doc, layout), { width: 300, height: 200 });
  assert.ok(joined.dashes().every((d) => d === "[]"), "a real join is drawn solid");

  const loose: DocStitch = { ...doc, pairs: [] };
  const ctx = recorder();
  drawStitchPreview(ctx, planStitch(loose, solveStitch(loose.matchlines, loose.pairs, 0)), {
    width: 300,
    height: 200,
  });
  assert.ok(ctx.dashes().some((d) => d !== "[]"), "an unpaired matchline must be dashed");
});

test("nothing placed draws nothing, without throwing", () => {
  const ctx = recorder();
  const empty = planStitch(EMPTY_STITCH, solveStitch([], [], 0));
  drawStitchPreview(ctx, empty, { width: 300, height: 200 });
  assert.equal(ctx.texts().length, 0);
});
