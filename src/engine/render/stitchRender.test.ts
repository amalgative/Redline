import { test } from "node:test";
import assert from "node:assert/strict";
import { renderStitched, type PageRaster } from "./stitchRender.ts";
import { fitPlan, planStitch, toPreview } from "../pages/stitchCompose.ts";
import { applyStitch, solveStitch, type Matchline } from "../pages/stitch.ts";
import { EMPTY_STITCH, setPair, type DocStitch } from "../pages/stitchDoc.ts";

/**
 * The composed render's CALL SEQUENCE, against a recording context.
 *
 * The pixels are not checked HERE (that wants a browser), but every mistake that
 * would break this is structural — an unbalanced save/restore, a clip that flips
 * the opposite way to the image, a transform that double-counts the placement,
 * an image drawn upside down into a Y-up frame — and all of those are visible in
 * the calls.
 *
 * ⚠ **This header used to claim the pixels "cannot be checked" at all.** They
 * can (see `stitchRender.ts`), and the one defect these tests missed was found
 * exactly that way: the matrix oracle below checks where page POINTS land and
 * cannot, on its own, see that the BITMAP between them is mirrored. When you add
 * a case here, ask what it would still pass while looking wrong on screen.
 */

interface Call { op: string; args: unknown[] }

function recorder() {
  const calls: Call[] = [];
  const rec = (op: string) => (...args: unknown[]) => { calls.push({ op, args }); };
  return {
    calls,
    save: rec("save"), restore: rec("restore"), beginPath: rec("beginPath"),
    moveTo: rec("moveTo"), lineTo: rec("lineTo"), closePath: rec("closePath"),
    clip: rec("clip"), setTransform: rec("setTransform"), scale: rec("scale"),
    drawImage: rec("drawImage"), fillRect: rec("fillRect"),
    ops: () => calls.map((c) => c.op),
    of: (op: string) => calls.filter((c) => c.op === op),
  } as unknown as CanvasRenderingContext2D & {
    calls: Call[];
    ops: () => string[];
    of: (op: string) => Call[];
  };
}

const ml = (id: string, page: number, name: string, ax: number, ay: number, bx: number, by: number): Matchline =>
  ({ id, page, name, a: { x: ax, y: ay }, b: { x: bx, y: by } });

const box = (id: string, page: number, w = 600, h = 700) => ({
  id,
  page,
  points: [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }],
});

function twoSheetPlan() {
  const doc: DocStitch = setPair(
    {
      ...EMPTY_STITCH,
      regions: [box("r0", 0), box("r1", 1)],
      matchlines: [ml("a", 0, "M1", 600, 0, 600, 700), ml("b", 1, "M2", 0, 0, 0, 700)],
    },
    "a",
    "b",
  );
  return planStitch(doc, solveStitch(doc.matchlines, doc.pairs, 0));
}

/**
 * The same two sheets, but joined so page 1 lands ROTATED a quarter turn — its
 * matchline runs horizontally where page 0's runs vertically.
 *
 * ⚠ Worth having because the Y-flip and the rotation are applied in the same
 * matrix, and a flip that happens to be right at rot = 0 can still be wrong once
 * the sheet turns. The unrotated plan alone cannot tell the two apart.
 */
function rotatedPlan() {
  const doc: DocStitch = setPair(
    {
      ...EMPTY_STITCH,
      regions: [box("r0", 0), box("r1", 1)],
      // Equal length (700) — different directions, so the join must rotate.
      matchlines: [ml("a", 0, "M1", 600, 0, 600, 700), ml("b", 1, "M2", 0, 0, 700, 0)],
    },
    "a",
    "b",
  );
  return planStitch(doc, solveStitch(doc.matchlines, doc.pairs, 0));
}

/** A 600×700pt sheet at 2 px/pt — the same sheet `box()` describes. */
const RASTER_W = 1200;
const RASTER_H = 1400;
const raster = (): PageRaster => ({
  bitmap: {} as CanvasImageSource,
  scale: 2,
  widthPx: RASTER_W,
  heightPx: RASTER_H,
});
const bothPages = () => new Map([[0, raster()], [1, raster()]]);

const OPTS = { width: 400, height: 300 };

test("each placed sheet is clipped, transformed and drawn once", () => {
  const ctx = recorder();
  const res = renderStitched(ctx, twoSheetPlan(), { ...OPTS, rasters: bothPages() });
  assert.equal(res.painted, 2);
  assert.deepEqual(res.missing, []);
  assert.equal(ctx.of("clip").length, 2);
  assert.equal(ctx.of("drawImage").length, 2);
  assert.equal(ctx.of("setTransform").length, 2);
});

test("⚠ save/restore are balanced, and the clip is set BEFORE the image", () => {
  // An unbalanced restore leaks one sheet's clip onto the next, so the second
  // sheet is drawn through the first one's outline and simply never appears.
  const ctx = recorder();
  renderStitched(ctx, twoSheetPlan(), { ...OPTS, rasters: bothPages() });
  const ops = ctx.ops();
  assert.equal(ops.filter((o) => o === "save").length, ops.filter((o) => o === "restore").length);

  let depth = 0;
  for (const o of ops) {
    if (o === "save") depth++;
    else if (o === "restore") depth--;
    assert.ok(depth >= 0, "restore before save");
  }
  assert.equal(depth, 0, "every save is closed");

  // Within the run, each clip precedes the drawImage it constrains.
  const firstClip = ops.indexOf("clip");
  const firstDraw = ops.indexOf("drawImage");
  assert.ok(firstClip >= 0 && firstClip < firstDraw, `clip ${firstClip} must precede draw ${firstDraw}`);
});

test("⚠ the transform maps a PAGE point exactly where the plan places it", () => {
  // The oracle is `toPreview(placed)` — computed independently of the matrix, by
  // the same function the schematic preview uses. A matrix that double-counts
  // the placement, or flips Y the opposite way to the clip, produces a sheet
  // drawn outside its own clip: nothing appears, and nothing errors.
  const plan = twoSheetPlan();
  const ctx = recorder();
  renderStitched(ctx, plan, { ...OPTS, rasters: bothPages() });

  const f = fitPlan(plan.bounds, OPTS.width, OPTS.height);
  const calls = ctx.of("setTransform");

  plan.regions.forEach((r, i) => {
    const [a, b, c, d, e, g] = calls[i].args as number[];
    // Every corner of the region, through the recorded matrix.
    r.source.forEach((src, k) => {
      const got = { x: a * src.x + c * src.y + e, y: b * src.x + d * src.y + g };
      const want = toPreview(r.placed[k], f, OPTS.height);
      assert.ok(
        Math.abs(got.x - want.x) < 1e-6 && Math.abs(got.y - want.y) < 1e-6,
        `page ${r.page} corner ${k}: matrix gave ${JSON.stringify(got)}, plan says ${JSON.stringify(want)}`,
      );
    });
  });
});

test("⚠ the raster's own scale is undone, or the sheet paints at N× its size", () => {
  const ctx = recorder();
  renderStitched(ctx, twoSheetPlan(), { ...OPTS, rasters: bothPages() });
  for (const c of ctx.of("scale")) {
    // ⚠ The Y is NEGATIVE on purpose — see the orientation test below. This
    // assertion read [0.5, 0.5] while every sheet painted upside down.
    assert.deepEqual(c.args, [0.5, -0.5], "a 2 px/pt raster must be scaled by 1/2 and flipped");
  }
});

test("⚠ image row 0 lands on the sheet's TOP edge, not its bottom", () => {
  // ⚠ THIS IS THE ORACLE THE OTHER ONE COULD NOT BE. The matrix test above
  // checks where page POINTS land and passed perfectly while the composed view
  // painted every sheet MIRRORED about its own middle — because a bitmap's
  // orientation is not a page point. A raster's space is Y-DOWN with row 0 along
  // the sheet's top; the page's canonical space is Y-UP. `drawImage(img, 0, 0)`
  // into a Y-up frame silently disagrees with both, and the result is the right
  // sheet, at the right size, in the right place, upside down.
  //
  // So this walks the IMAGE's own corners through the recorded pipeline
  // (setTransform ∘ scale ∘ the drawImage offset) and checks each one lands
  // where the plan puts the page point it depicts.
  assertImageUpright(twoSheetPlan());

  // ⚠ And again with page 1 turned a quarter turn. The flip and the rotation
  // ride in one matrix, so a flip that is right at rot = 0 can still be wrong
  // once a sheet turns — which is the case a real drawing set hits first.
  const turned = rotatedPlan();
  assert.ok(
    turned.regions.some((r) => Math.abs(r.transform.rot) > 1e-6),
    "the rotated fixture must actually rotate something, or this proves nothing",
  );
  assertImageUpright(turned);
});

/** Every image corner, through the recorded pipeline, lands where the plan says. */
function assertImageUpright(plan: ReturnType<typeof twoSheetPlan>) {
  const ctx = recorder();
  renderStitched(ctx, plan, { ...OPTS, rasters: bothPages() });

  const f = fitPlan(plan.bounds, OPTS.width, OPTS.height);
  const mats = ctx.of("setTransform");
  const scales = ctx.of("scale");
  const draws = ctx.of("drawImage");

  plan.regions.forEach((r, i) => {
    const [a, b, c, d, e, g] = mats[i].args as number[];
    const [sx, sy] = scales[i].args as number[];
    const [, ox, oy] = draws[i].args as [unknown, number, number];

    // Image pixel → the canvas point the recorded calls send it to.
    const drawn = (px: number, py: number) => {
      const u = (ox + px) * sx;
      const v = (oy + py) * sy;
      return { x: a * u + c * v + e, y: b * u + d * v + g };
    };
    // The same image pixel → the page point it depicts → where the plan puts it.
    // Row 0 is the TOP of the sheet, so it depicts page y = heightPx / scale.
    const want = (px: number, py: number) => {
      const page = { x: px / 2, y: (RASTER_H - py) / 2 };
      return toPreview(applyStitch(r.transform, page), f, OPTS.height);
    };

    const corners: [number, number, string][] = [
      [0, 0, "top-left"],
      [RASTER_W, 0, "top-right"],
      [RASTER_W, RASTER_H, "bottom-right"],
      [0, RASTER_H, "bottom-left"],
    ];
    for (const [px, py, name] of corners) {
      const got = drawn(px, py);
      const exp = want(px, py);
      assert.ok(
        Math.abs(got.x - exp.x) < 1e-6 && Math.abs(got.y - exp.y) < 1e-6,
        `page ${r.page} image ${name}: drawn at ${JSON.stringify(got)}, sheet says ${JSON.stringify(exp)}`,
      );
    }

    // Stated plainly as well, so a failure reads as "it is upside down" rather
    // than as six-decimal drift: on an UNROTATED sheet the top of the image must
    // sit HIGHER on the canvas (smaller y) than the bottom of it. ⚠ Guarded on
    // rot, because a sheet placed sideways is legitimately neither.
    if (Math.abs(r.transform.rot) < 1e-6) {
      assert.ok(
        drawn(0, 0).y < drawn(0, RASTER_H).y,
        `page ${r.page}: image row 0 must paint above the last row — the sheet is mirrored`,
      );
    }
  });
}

test("⚠ a placed page with NO raster is skipped and REPORTED", () => {
  // Otherwise it is an invisible hole in a drawing that looks finished — the
  // same failure as a dropped page, one layer down.
  const ctx = recorder();
  const res = renderStitched(ctx, twoSheetPlan(), {
    ...OPTS,
    rasters: new Map([[0, raster()]]),
  });
  assert.equal(res.painted, 1);
  assert.deepEqual(res.missing, [1]);
  assert.equal(ctx.of("drawImage").length, 1);
});

test("a raster that throws is reported rather than abandoning the composition", () => {
  const ctx = recorder();
  let n = 0;
  (ctx as unknown as { drawImage: () => void }).drawImage = () => {
    if (n++ === 0) throw new Error("decode failed");
  };
  const res = renderStitched(ctx, twoSheetPlan(), { ...OPTS, rasters: bothPages() });
  assert.equal(res.painted, 1, "the second sheet still paints");
  assert.equal(res.missing.length, 1);
});

test("the background is painted once, before any sheet", () => {
  const ctx = recorder();
  renderStitched(ctx, twoSheetPlan(), { ...OPTS, rasters: bothPages(), background: "#fff" });
  const ops = ctx.ops();
  assert.equal(ctx.of("fillRect").length, 1);
  assert.ok(ops.indexOf("fillRect") < ops.indexOf("drawImage"), "paper goes down first");
});

test("an empty plan paints nothing and reports nothing missing", () => {
  const ctx = recorder();
  const res = renderStitched(ctx, planStitch(EMPTY_STITCH, solveStitch([], [], 0)), {
    ...OPTS,
    rasters: new Map(),
  });
  assert.deepEqual(res, { missing: [], painted: 0 });
  assert.equal(ctx.of("drawImage").length, 0);
});
