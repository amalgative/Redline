import { test } from "node:test";
import assert from "node:assert/strict";
import { drawMarkup } from "./MarkupRenderer.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * The cutout render, tested against a RECORDING context.
 *
 * A screenshot is the obvious check, but the Browser pane parks pdf.js's render
 * loop (HANDOFF trap 11) and the viewport is unreliable to drive. This is
 * stronger anyway: it asserts the exact drawing calls, so "the hole is punched"
 * is pinned rather than eyeballed, and it keeps working without a browser.
 */

interface Call {
  op: string;
  args: unknown[];
}

function recorder() {
  const calls: Call[] = [];
  const rec = (op: string) =>
    (...args: unknown[]) => {
      calls.push({ op, args });
    };
  const ctx = {
    calls,
    save: rec("save"),
    restore: rec("restore"),
    beginPath: rec("beginPath"),
    moveTo: rec("moveTo"),
    lineTo: rec("lineTo"),
    closePath: rec("closePath"),
    fill: rec("fill"),
    stroke: rec("stroke"),
    setLineDash: rec("setLineDash"),
    arc: rec("arc"),
    rect: rec("rect"),
    clip: rec("clip"),
    translate: rec("translate"),
    rotate: rec("rotate"),
    scale: rec("scale"),
    fillRect: rec("fillRect"),
    strokeRect: rec("strokeRect"),
    fillText: rec("fillText"),
    strokeText: rec("strokeText"),
    bezierCurveTo: rec("bezierCurveTo"),
    quadraticCurveTo: rec("quadraticCurveTo"),
    ellipse: rec("ellipse"),
    drawImage: rec("drawImage"),
    transform: rec("transform"),
    setTransform: rec("setTransform"),
    measureText: () => ({ width: 10 }),
    canvas: { width: 1000, height: 1000 },
  } as unknown as CanvasRenderingContext2D & { calls: Call[] };
  return ctx;
}

const VP = { scale: 1, tx: 0, ty: 0, rotation: 0 } as never;

const area = (cutouts?: { x: number; y: number }[][]): Markup =>
  ({
    id: "a",
    type: "area",
    page: 0,
    layerId: null,
    author: "t",
    createdAt: 0,
    subject: "Area Measurement",
    strokeColor: "#e11d48",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: "#e11d48",
    fillOpacity: 0.25,
    lineStyle: "solid",
    points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
    ...(cutouts ? { cutouts } : {}),
  }) as unknown as Markup;

const HOLE = [{ x: 20, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 40 }, { x: 20, y: 40 }];

test("an area with no cutouts draws one subpath", () => {
  const ctx = recorder();
  drawMarkup(ctx, area(), VP, 200);
  assert.equal(ctx.calls.filter((c) => c.op === "moveTo").length, 1);
});

test("⚠ a cutout adds a subpath and the fill becomes EVEN-ODD", () => {
  // With the default nonzero rule a cutout wound the same way as the outer ring
  // fills solid — the hole would simply not appear.
  const ctx = recorder();
  drawMarkup(ctx, area([HOLE]), VP, 200);
  assert.equal(ctx.calls.filter((c) => c.op === "moveTo").length, 2, "outer + one hole");
  const fills = ctx.calls.filter((c) => c.op === "fill");
  assert.ok(fills.length >= 1, "the area is filled");
  assert.equal(fills[0].args[0], "evenodd", "a nonzero fill would not punch the hole");
});

test("two voids give three subpaths", () => {
  const ctx = recorder();
  drawMarkup(
    ctx,
    area([HOLE, [{ x: 60, y: 60 }, { x: 80, y: 60 }, { x: 80, y: 80 }, { x: 60, y: 80 }]]),
    VP,
    200,
  );
  assert.equal(ctx.calls.filter((c) => c.op === "moveTo").length, 3);
});

test("⚠ an INVALID cutout is not drawn — the picture must match the number", () => {
  // `netArea` refuses a cutout outside the shape. Drawing it anyway would show a
  // hole in a shape whose value does not have one, and the two disagreeing is
  // worse than either being wrong on its own.
  const ctx = recorder();
  drawMarkup(ctx, area([[{ x: 500, y: 500 }, { x: 520, y: 500 }, { x: 520, y: 520 }]]), VP, 200);
  assert.equal(ctx.calls.filter((c) => c.op === "moveTo").length, 1, "outer only");
});

test("the void's edge is stroked — it is a real edge", () => {
  const ctx = recorder();
  drawMarkup(ctx, area([HOLE]), VP, 200);
  assert.ok(ctx.calls.some((c) => c.op === "stroke"));
});
