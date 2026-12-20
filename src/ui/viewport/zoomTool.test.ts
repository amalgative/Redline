import assert from "node:assert/strict";
import { test } from "node:test";
import { computeZoomBoxFactor, cursorForTool, isZoomOutModifier, ZOOM_TOOL_STEP } from "./viewportHelpers";

test("isZoomOutModifier detects Alt, Ctrl, Meta, and Shift", () => {
  const none = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
  assert.equal(isZoomOutModifier(none), false);
  assert.equal(isZoomOutModifier({ ...none, altKey: true }), true);
  assert.equal(isZoomOutModifier({ ...none, ctrlKey: true }), true);
  assert.equal(isZoomOutModifier({ ...none, metaKey: true }), true);
  assert.equal(isZoomOutModifier({ ...none, shiftKey: true }), true);
});

test("cursorForTool reflects zoomOut modifier state", () => {
  assert.equal(cursorForTool("zoom", () => false, false), "zoom-in");
  assert.equal(cursorForTool("zoom", () => false, true), "zoom-out");
});

test("computeZoomBoxFactor zooms in normally and out when zoomOut is true", () => {
  const zoomIn = computeZoomBoxFactor(200, 150, 800, 600, false);
  assert.equal(zoomIn, 4);
  const zoomOut = computeZoomBoxFactor(200, 150, 800, 600, true);
  assert.ok(zoomOut <= 1 / ZOOM_TOOL_STEP);
  assert.ok(zoomOut > 0);
});
