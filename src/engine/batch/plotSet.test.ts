import { test } from "node:test";
import assert from "node:assert/strict";
import { planPlotSetRouting, watermarkConfigForPlotProfile } from "./plotSet.ts";

test("planPlotSetRouting detects ARCH D and maps half-size to ARCH B", () => {
  const archD = { width: 24 * 72, height: 36 * 72 };
  const autoPlan = planPlotSetRouting(archD, "auto-size");
  assert.equal(autoPlan.detectedSizeName, "ARCH D");
  assert.equal(autoPlan.scaling.mode, "actual");

  const halfPlan = planPlotSetRouting(archD, "half-size");
  assert.equal(halfPlan.detectedSizeName, "ARCH D");
  assert.equal(halfPlan.targetMedia.name, "ARCH B");
  assert.equal(halfPlan.scaling.mode, "fit");

  const letterPlan = planPlotSetRouting(archD, "fit-letter");
  assert.equal(letterPlan.targetMedia.name, "Letter");
});

test("watermarkConfigForPlotProfile returns expected issue watermarks", () => {
  assert.equal(watermarkConfigForPlotProfile("none"), null);
  assert.equal(watermarkConfigForPlotProfile("for-construction")?.text, "FOR CONSTRUCTION");
  assert.equal(watermarkConfigForPlotProfile("bid-set")?.text, "BID SET");
});
