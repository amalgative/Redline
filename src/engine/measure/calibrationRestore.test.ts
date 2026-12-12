import test from "node:test";
import assert from "node:assert/strict";
import { hasCalibrationState, type DocCalibration, type ScaleCalibration } from "./calibration.ts";
import { parseMarkupsPayload } from "../export/exportPdf.ts";

/**
 * A saved calibration is restored when it carries a scale ANYWHERE — including a
 * Viewport region with no document or page scale beside it.
 * ⚠ The live account is `tools/canvas-drive/probe-regionreopen.mjs`: 100'-0" before
 * the save, 139.6 pt after the reopen, on the code this test was written against.
 */

const S: ScaleCalibration = { scaleX: 0.5, scaleY: 0.5, isAnisotropic: false, unit: "foot" };
const REGION = { id: "r", page: 0, rect: { minX: 0, minY: 0, maxX: 10, maxY: 10 }, calibration: S };

test("⚠⚠ a document calibrated ONLY by a region has calibration to restore", () => {
  assert.equal(hasCalibrationState({ regions: [REGION], default: null, pages: {} }), true);
});

test("a document default, or a page override, still counts", () => {
  assert.equal(hasCalibrationState({ regions: [], default: S, pages: {} }), true);
  assert.equal(hasCalibrationState({ regions: [], default: null, pages: { 2: S } }), true);
});

test("an empty or absent calibration has nothing to restore", () => {
  assert.equal(hasCalibrationState({ regions: [], default: null, pages: {} }), false);
  assert.equal(hasCalibrationState(null), false);
  assert.equal(hasCalibrationState(undefined), false);
});

test("⚠ end to end through the SAVED payload: a regions-only document's region is read back AND restorable", () => {
  const saved = JSON.parse(JSON.stringify({
    version: 2, markups: [], layers: [], activeLayerId: null,
    calibration: { regions: [REGION], default: null, pages: {} } satisfies DocCalibration,
  }));
  const p = parseMarkupsPayload(saved);
  assert.ok(p, "the payload parses");
  assert.equal(p!.calibration.regions.length, 1, "the reader keeps the region");
  assert.equal(hasCalibrationState(p!.calibration), true, "and the restore condition accepts it");
});
