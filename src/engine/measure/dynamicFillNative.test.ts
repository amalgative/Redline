import test from "node:test";
import assert from "node:assert/strict";
import { dynamicFill } from "./dynamicFill.ts";
import { dynamicFillFast, tryNativeDynamicFill } from "./dynamicFillNative.ts";

test("tryNativeDynamicFill returns null outside Tauri", async () => {
  const img = { data: new Float32Array(40 * 40).fill(255), width: 40, height: 40 };
  assert.equal(await tryNativeDynamicFill(img, { x: 20, y: 20 }), null);
});

test("dynamicFillFast matches pure-TS dynamicFill outside Tauri", async () => {
  const w = 120;
  const h = 100;
  const data = new Float32Array(w * h).fill(255);
  for (let x = 20; x <= 90; x++) {
    data[20 * w + x] = 0;
    data[80 * w + x] = 0;
  }
  for (let y = 20; y <= 80; y++) {
    data[y * w + 20] = 0;
    data[y * w + 90] = 0;
  }
  const img = { data, width: w, height: h };
  const opts = { gapClose: 2, simplify: 1.5 };
  assert.deepEqual(
    await dynamicFillFast(img, { x: 55, y: 50 }, opts),
    dynamicFill(img, { x: 55, y: 50 }, opts),
  );
});
