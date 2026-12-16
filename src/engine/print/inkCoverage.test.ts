import test from "node:test";
import assert from "node:assert/strict";
import { analyzeInkCoverage, renderPlatePreviewRgba, rgbToCmyk } from "./inkCoverage.ts";

test("rgbToCmyk maps white to 0% ink and pure black to 100% K", () => {
  assert.deepEqual(rgbToCmyk(255, 255, 255), { c: 0, m: 0, y: 0, k: 0, tac: 0 });
  assert.deepEqual(rgbToCmyk(0, 0, 0), { c: 0, m: 0, y: 0, k: 100, tac: 100 });
  const cyan = rgbToCmyk(0, 255, 255);
  assert.equal(cyan.c, 100);
  assert.equal(cyan.m, 0);
  assert.equal(cyan.y, 0);
  assert.equal(cyan.k, 0);
  assert.equal(cyan.tac, 100);
});

test("analyzeInkCoverage detects saturated multi-channel ink exceeding custom TAC limit", () => {
  // Deep muted blue-purple (10, 40, 90): high C/M + high K -> TAC well over 200%
  const rgba = new Uint8ClampedArray([
    10, 40, 90, 255,
    10, 40, 90, 255,
    255, 255, 255, 255,
    255, 255, 255, 255,
  ]);
  const rep = analyzeInkCoverage(rgba, 2, 2, 200, 100);
  assert.equal(rep.sampleCount, 4);
  assert.ok(rep.maxTacPct > 200, `expected TAC > 200, got ${rep.maxTacPct}`);
  assert.equal(rep.overLimitPct, 50);

  // Transparent pixel composites cleanly as white paper (0% ink)
  const clear = analyzeInkCoverage(new Uint8ClampedArray([0, 0, 0, 0]), 1, 1, 240, 10);
  assert.equal(clear.maxTacPct, 0);
  assert.equal(clear.overLimitPct, 0);
});

test("renderPlatePreviewRgba isolates CMYK plates, overprints, and highlights TAC warnings", () => {
  // Pure cyan (0,255,255) + rich blue-purple (10,40,90)
  const src = new Uint8ClampedArray([
    0, 255, 255, 255,
    10, 40, 90, 255,
  ]);

  // K-only hides pure cyan (turns paper white) while leaving K component dark
  const kOnly = renderPlatePreviewRgba(src, 2, 1, {
    plates: { c: false, m: false, y: false, k: true },
  });
  assert.equal(kOnly[0], 255);
  assert.equal(kOnly[1], 255);
  assert.equal(kOnly[2], 255);
  assert.ok(kOnly[4]! < 200);

  // TAC > 200 highlights the second pixel in warning magenta (255, 0, 220)
  const tacMap = renderPlatePreviewRgba(src, 2, 1, {
    plates: { c: true, m: true, y: true, k: true },
    highlightTacLimit: 200,
  });
  assert.equal(tacMap[4], 255);
  assert.equal(tacMap[5], 0);
  assert.equal(tacMap[6], 220);

  // Overprint simulation darkens mixed K + CMY pixels differently from knockout
  const normal = renderPlatePreviewRgba(src, 2, 1, { plates: { c: true, m: true, y: true, k: true }, overprint: false });
  const overp = renderPlatePreviewRgba(src, 2, 1, { plates: { c: true, m: true, y: true, k: true }, overprint: true });
  assert.ok(overp[4]! <= normal[4]!);
});
