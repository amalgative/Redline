import test from "node:test";
import assert from "node:assert/strict";
import { matchTemplate, type Gray } from "./visualMatch.ts";
import { matchTemplateAsync } from "./matchWorker.ts";
import { tryNativeMatchTemplate } from "./visualMatchNative.ts";

function drawCross(img: Gray, ox: number, oy: number): void {
  for (let i = 2; i < 14; i++) {
    img.data[(oy + 8) * img.width + (ox + i)] = 0;
    img.data[(oy + i) * img.width + (ox + 8)] = 0;
  }
}

test("tryNativeMatchTemplate returns null outside Tauri", async () => {
  const img: Gray = { data: new Float32Array(32 * 32).fill(255), width: 32, height: 32 };
  const tpl: Gray = { data: new Float32Array(16 * 16).fill(255), width: 16, height: 16 };
  const res = await tryNativeMatchTemplate(img, tpl, { sensitivity: 0.8, rotations: false });
  assert.equal(res, null);
});

test("matchTemplateAsync matches pure-TS matchTemplate outside Tauri", async () => {
  const img: Gray = { data: new Float32Array(96 * 96).fill(255), width: 96, height: 96 };
  const tpl: Gray = { data: new Float32Array(16 * 16).fill(255), width: 16, height: 16 };
  drawCross(tpl, 0, 0);
  drawCross(img, 12, 16);
  drawCross(img, 64, 56);

  const opts = { sensitivity: 0.9, rotations: false, coarse: 2, limit: 100, maxCandidates: 500 };
  const fast = await matchTemplateAsync(img, tpl, opts);
  const pure = matchTemplate(img, tpl, opts);
  assert.deepEqual(fast, pure);
  assert.equal(fast.length, 2);
});
