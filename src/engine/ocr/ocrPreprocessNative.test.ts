import test from "node:test";
import assert from "node:assert/strict";
import { tryNativeDeskew, tryNativeDespeckle, tryNativeDetectSkew } from "./ocrPreprocessNative.ts";

test("ocrPreprocessNative returns null outside Tauri", async () => {
  const img = { data: new Uint8ClampedArray(16 * 16 * 4).fill(255), width: 16, height: 16 };
  assert.equal(await tryNativeDetectSkew(img), null);
  assert.equal(await tryNativeDeskew(img, 1.5), null);
  assert.equal(await tryNativeDespeckle(img, 1), null);
});
