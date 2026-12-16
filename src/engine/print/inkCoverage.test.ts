import test from "node:test";
import assert from "node:assert/strict";
import { analyzeInkCoverage, rgbToCmyk } from "./inkCoverage.ts";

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
