import test from "node:test";
import assert from "node:assert/strict";
import { renderTacHeatmapOverlayRgba } from "./inkCoverage.ts";
import { BUILTIN_IMPOSITION_PRESETS, planNupGrid } from "./impositionPresets.ts";

test("renderTacHeatmapOverlayRgba outputs transparent below limit and translucent magenta above", () => {
  // Pixel 0: pure white (TAC 0%); Pixel 1: pure black (TAC 100%, or limit 50%)
  const src = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]);
  const out = renderTacHeatmapOverlayRgba(src, 2, 1, 50);
  assert.equal(out[3], 0); // white pixel transparent
  assert.equal(out[4], 255); // magenta R
  assert.ok(out[7]! > 0 && out[7]! < 255); // translucent alpha
});

test("planNupGrid lays out pages across cols x rows sheets", () => {
  const sheets = planNupGrid(5, 2, 2);
  assert.equal(sheets.length, 2);
  assert.equal(sheets[0]?.cells.length, 4);
  assert.equal(sheets[1]?.cells.length, 1);
  assert.deepEqual(sheets[0]?.cells[3], { pageIndex: 3, col: 1, row: 1 });
  assert.ok(BUILTIN_IMPOSITION_PRESETS.length >= 4);
});
