import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeInkCoverage,
  analyzeTrapAndKnockoutRisks,
  renderPlatePreviewRgba,
  renderTacHeatmapOverlayRgba,
} from "./inkCoverage";
import {
  analyzeInkCoverageFast,
  analyzeTrapRisksFast,
  renderPlatePreviewFast,
  renderTacHeatmapFast,
} from "./prepressNative";

test("prepressNative matches pure-TS inkCoverage results cleanly in non-Tauri environments", async () => {
  const rgba = new Uint8ClampedArray([
    255, 255, 255, 255,
    40, 20, 10, 255,
    0, 255, 255, 255,
    255, 255, 0, 255,
  ]);
  assert.deepEqual(
    await analyzeInkCoverageFast(rgba, 2, 2, 200, 100),
    analyzeInkCoverage(rgba, 2, 2, 200, 100),
  );
  assert.deepEqual(
    await analyzeTrapRisksFast(rgba, 2, 2, 85),
    analyzeTrapAndKnockoutRisks(rgba, 2, 2, 85),
  );
  const platesOpts = { plates: { c: true, m: false, y: true, k: true }, overprint: true, highlightTacLimit: 200 };
  assert.deepEqual(
    await renderPlatePreviewFast(rgba, 2, 2, platesOpts),
    renderPlatePreviewRgba(rgba, 2, 2, platesOpts),
  );
  assert.deepEqual(
    await renderTacHeatmapFast(rgba, 2, 2, 200),
    renderTacHeatmapOverlayRgba(rgba, 2, 2, 200),
  );
});
