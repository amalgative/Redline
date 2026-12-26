import test from "node:test";
import assert from "node:assert/strict";
import { diffRasters } from "./pixelDiff";
import { diffRastersAsync } from "./diffWorker";
import { tryNativeDiffRasters } from "./compareNative";

test("compareNative returns null in non-Tauri environments and matches pure-TS diffRasters", async () => {
  const w = 80;
  const h = 80;
  const aData = new Float32Array(w * h).fill(255);
  const bData = new Float32Array(w * h).fill(255);
  for (let y = 10; y < 26; y++) {
    for (let x = 10; x < 26; x++) {
      aData[y * w + x] = 0;
      bData[y * w + x] = 0;
    }
  }
  for (let y = 50; y < 62; y++) {
    for (let x = 50; x < 62; x++) {
      bData[y * w + x] = 0;
    }
  }
  const a = { width: w, height: h, data: aData };
  const b = { width: w, height: h, data: bData };

  assert.equal(await tryNativeDiffRasters(a, b, {}), null);
  assert.deepEqual(await diffRastersAsync(a, b, {}), diffRasters(a, b, {}));
});
