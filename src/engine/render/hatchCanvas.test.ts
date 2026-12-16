import { test } from "node:test";
import assert from "node:assert/strict";
import { renderDiff } from "../testing/canvasHarness.ts";
import { HATCHABLE, HATCH_IDS } from "../scene/hatch.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * The ON-SCREEN half of the hatch, and the twin of `export/hatchBake.test.ts`.
 *
 * ## ⚠⚠⚠ THIS FILE EXISTS BECAUSE THE DRIFT HAPPENED IMMEDIATELY
 *
 * The export was wired for `rectangle`, `ellipse` and `polygon`; the canvas for
 * `rectangle` alone. So a hatched ellipse **exported patterned and rendered
 * solid** — *the takeoff you exported was not the takeoff you approved* — in the
 * same commit as the module whose header warns about precisely that.
 *
 * ⚠⚠ **Nothing could have caught it.** `hatchBake.test.ts` only reads the PDF;
 * `probe-hatch` only drives a rectangle. Each instrument was self-consistent and
 * blind to the other's gap. Both now iterate the SAME `HATCHABLE` list, so a
 * type wired into one renderer and not the other fails here or there.
 *
 * ## ⚠⚠ COLOUR, NOT COVERAGE
 *
 * `renderDiff` compares channels rather than inked-ness, and that is the whole
 * reason it can see this: a hatch is drawn INSIDE a region the fill already
 * covered, so it changes no pixel's presence. A coverage oracle reports `0` and
 * reads exactly like a hatch that never rendered — which is the mistake
 * `probe-hatch` made on its first run, at `36034 → 36034`.
 */

const BASE = {
  page: 0,
  layerId: null,
  strokeColor: "#000000",
  strokeWidth: 1,
  strokeOpacity: 1,
  fillColor: "#cccccc",
  fillOpacity: 1,
  lineStyle: "solid",
  author: "t",
  createdAt: 0,
  subject: "s",
};

/** One sample per hatchable type, big enough to hold several cells. */
function sample(type: string, extra: Record<string, unknown>): Markup {
  const common = { ...BASE, id: `m-${type}`, type, ...extra };
  if (type === "rectangle") return { ...common, x: 40, y: 40, width: 200, height: 140 } as never;
  if (type === "ellipse") return { ...common, cx: 140, cy: 110, rx: 100, ry: 70 } as never;
  return {
    ...common,
    points: [
      { x: 40, y: 40 },
      { x: 240, y: 40 },
      { x: 240, y: 180 },
      { x: 40, y: 180 },
    ],
  } as never;
}

test("⚠⚠ EVERY hatchable type renders its pattern ON THE CANVAS", () => {
  // A type the export hatches and the canvas does not lands here, which is the
  // drift this file was written after.
  const blind: string[] = [];
  for (const type of HATCHABLE) {
    const on = sample(type, { hatch: "diagonal" });
    const off = sample(type, {});
    const changed = renderDiff(on, off).inkCount();
    if (changed <= 0) blind.push(`${type} (${changed} px)`);
  }
  assert.equal(blind.length, 0, `types the canvas does not hatch: ${blind.join(", ")}`);
});

test("⚠ every PATTERN renders on the canvas — none is a name with an empty cell", () => {
  const blind: string[] = [];
  for (const id of HATCH_IDS) {
    const changed = renderDiff(sample("rectangle", { hatch: id }), sample("rectangle", {})).inkCount();
    if (changed <= 0) blind.push(`${id} (${changed} px)`);
  }
  assert.equal(blind.length, 0, `patterns that painted nothing: ${blind.join(", ")}`);
});

test("⚠⚠ THE CONTROL — two identical unhatched markups differ by NOTHING", () => {
  // Without this, every assertion above passes for a renderer that is simply
  // non-deterministic, and "the hatch changed the pixels" would mean nothing.
  const changed = renderDiff(sample("rectangle", {}), sample("rectangle", {})).inkCount();
  assert.equal(changed, 0, `the renderer is not stable across two identical runs (${changed} px)`);
});

test("⚠ a HOLLOW markup is not hatched on screen either — it matches the export", () => {
  // `hatch` rides on `fillColor` in both renderers; if they disagreed here, the
  // screen and the file would disagree about a shape with no fill.
  const changed = renderDiff(
    sample("rectangle", { fillColor: null, hatch: "diagonal" }),
    sample("rectangle", { fillColor: null }),
  ).inkCount();
  assert.equal(changed, 0, `a hollow rectangle was hatched on screen (${changed} px)`);
});

test("area cutout punches same-winding holes out of canvas built-in and custom hatches", () => {
  const cutouts = [
    [
      { x: 90, y: 70 },
      { x: 190, y: 70 },
      { x: 190, y: 150 },
      { x: 90, y: 150 },
    ],
  ];
  const customHatch = {
    id: "diag-cut-canvas",
    name: "Diag45",
    families: [{ angle: 45, origin: [0, 0], delta: [0, 8], dash: [] }],
  };
  for (const extra of [{ hatch: "diagonal" }, { customHatch }]) {
    const diff = renderDiff(sample("area", { ...extra, cutouts }), sample("area", { cutouts }));
    assert.equal(diff.inkNear(140, 110, 20), false, "cutout interior must remain free of hatch strokes");
    assert.equal(diff.inkNear(65, 110, 15), true, "outer area ring must still be hatched");
  }
});
