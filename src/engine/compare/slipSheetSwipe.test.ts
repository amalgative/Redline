import { test } from "node:test";
import assert from "node:assert/strict";
import { composeSwipeDiffRgba } from "./slipSheetPreview.ts";

test("composeSwipeDiffRgba renders old left, new right, and crisp divider at splitFraction", () => {
  const w = 10;
  const h = 4;
  // Old is dark (40), new is light (220).
  const oldGray = { width: w, height: h, data: new Float32Array(w * h).fill(40) };
  const newGray = { width: w, height: h, data: new Float32Array(w * h).fill(220) };
  const img = composeSwipeDiffRgba(oldGray, newGray, 0.5);
  assert.equal(img.width, w);
  assert.equal(img.height, h);
  // Left pixel (x=1) matches old gray (40).
  const leftOff = (1 * w + 1) * 4;
  assert.equal(img.rgba[leftOff], 40);
  // Right pixel (x=8) matches new gray (220).
  const rightOff = (1 * w + 8) * 4;
  assert.equal(img.rgba[rightOff], 220);
  // Divider at x=5 is crimson accent (229, 72, 77).
  const divOff = (1 * w + 5) * 4;
  assert.equal(img.rgba[divOff], 229);
  assert.equal(img.rgba[divOff + 1], 72);
  assert.equal(img.rgba[divOff + 2], 77);
});
