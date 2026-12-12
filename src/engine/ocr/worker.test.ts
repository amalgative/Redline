import { test } from "node:test";
import { stripComments } from "../testing/stripComments.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { detectSkewAsync, deskewAsync, despeckleAsync } from "./worker.ts";
import { calculateSkewAngle, rotateBilinear, type Bitmap } from "./deskew.ts";
import { removeSpeckles } from "./despeckle.ts";

/**
 * `spec_hard.md` §H4d lists `worker.ts` under §H4a, alongside `deskew.ts` and
 * `despeckle.ts`.
 *
 * ⚠⚠ **THESE TESTS EXERCISE THE FALLBACK, NOT THE WORKER — and that is the
 * point.** `Worker` does not exist under `node --test`, so every call here takes
 * the synchronous path. That is precisely the path most likely to rot unnoticed:
 * it only runs when the worker is unavailable, which never happens in the app
 * the developer is looking at. `search/matchWorker.ts` states the same reason.
 * The worker half is thin by construction and is asserted to stay that way
 * below.
 */

const blank = (w: number, h: number): Bitmap => ({
  data: new Uint8ClampedArray(w * h * 4).fill(255),
  width: w,
  height: h,
});

const set = (b: Bitmap, x: number, y: number) => {
  if (x < 0 || y < 0 || x >= b.width || y >= b.height) return;
  const o = (Math.round(y) * b.width + Math.round(x)) * 4;
  b.data[o] = b.data[o + 1] = b.data[o + 2] = 0;
  b.data[o + 3] = 255;
};

function ruled(w: number, h: number, deg: number): Bitmap {
  const b = blank(w, h);
  const t = Math.tan((deg * Math.PI) / 180);
  for (let k = 1; k <= 6; k++) {
    const y0 = (k * h) / 7;
    for (let x = 0; x < w; x++) {
      set(b, x, y0 + (x - w / 2) * t);
      set(b, x, y0 + (x - w / 2) * t + 1);
    }
  }
  return b;
}

test("⚠ there is NO Worker here — so every test below is the fallback path", () => {
  assert.equal(typeof Worker, "undefined", "a Worker appeared; these tests no longer cover the fallback");
});

test("⚠ detectSkewAsync falls back to the same answer the sync path gives", async () => {
  const img = ruled(300, 220, 3);
  assert.equal(await detectSkewAsync(img), calculateSkewAngle(img));
});

test("⚠ deskewAsync falls back identically", async () => {
  const img = ruled(160, 120, 0);
  const viaClient = await deskewAsync(img, 5);
  const direct = rotateBilinear(img, 5);
  assert.deepEqual(Array.from(viaClient.data), Array.from(direct.data));
});

test("⚠⚠ despeckleAsync does not default maxSize itself — the ONE default is §H4a's", async () => {
  // Two defaults would drift, and the one that mattered would be whichever path
  // happened to run. A 2px mark must survive through the client exactly as it
  // does through `removeSpeckles`.
  const b = blank(30, 30);
  set(b, 5, 5);
  set(b, 20, 20);
  set(b, 21, 20);
  const viaClient = await despeckleAsync(b);
  assert.deepEqual(
    { removed: viaClient.removed, erased: viaClient.pixelsErased },
    { removed: removeSpeckles(b).removed, erased: removeSpeckles(b).pixelsErased },
  );
  assert.equal(viaClient.removed, 1, "the 2px mark was erased — a second default crept in");

  const src = readFileSync(fileURLToPath(new URL("./worker.ts", import.meta.url)), "utf8");
  assert.ok(
    !/maxSize\s*=\s*\d/.test(src),
    "worker.ts now defaults maxSize itself — that is a second copy of §H4a's `1`",
  );
});

test("⚠⚠ the INPUT is never transferred — undo depends on the caller keeping it", async () => {
  // §H4a requires despeckle to be an explicit document operation WITH UNDO, and
  // undo restores the image the operation started from. `matchWorker` transfers
  // its input; doing that here would detach the buffer undo needs, silently, and
  // only for users who press Ctrl-Z.
  const b = blank(40, 40);
  set(b, 7, 7);
  const before = Array.from(b.data);
  await despeckleAsync(b);
  await deskewAsync(b, 2);
  await detectSkewAsync(b);
  assert.equal(b.data.byteLength, 40 * 40 * 4, "the input buffer was detached");
  assert.deepEqual(Array.from(b.data), before, "the input was mutated or emptied");

  // And the client must not be posting a transfer list for the input.
  const src = readFileSync(fileURLToPath(new URL("./worker.ts", import.meta.url)), "utf8");
  assert.match(src, /w\.postMessage\(build\(id\)\);/, "postMessage grew a transfer list — check the input is not in it");
});

test("⚠ the worker half stays THIN — every decision lives in the pure modules", () => {
  // `visualMatch.worker.ts` states the rule: "nothing here should acquire logic
  // worth testing, because a worker is the most awkward place in the codebase to
  // test." This pins it rather than trusting it.
  const src = readFileSync(fileURLToPath(new URL("./preprocess.worker.ts", import.meta.url)), "utf8");
  const body = stripComments(src);
  assert.ok(body.split("\n").filter((l) => l.trim()).length < 60, "the worker grew a body worth testing");
  for (const forbidden of ["for (", "while (", "Math.hypot", "Math.atan"]) {
    assert.ok(!body.includes(forbidden), `the worker contains '${forbidden}' — that belongs in a pure module`);
  }
});
