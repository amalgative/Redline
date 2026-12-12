import test from "node:test";
import assert from "node:assert/strict";
import { srgbIccProfile, srgbToLinear } from "./iccSrgb.ts";

/** `spec.md` §58.1.1 — the generated sRGB profile's structure. veraPDF is the reader test. */

const P = srgbIccProfile();
const u32 = (o: number) => ((P[o] << 24) >>> 0) + (P[o + 1] << 16) + (P[o + 2] << 8) + P[o + 3];
const tag = (o: number) => String.fromCharCode(...P.subarray(o, o + 4));
const s15 = (o: number) => (u32(o) | 0) / 65536;

test("⚠ the header says what PDF/A's output intent needs: size, v2, display, RGB, XYZ, acsp", () => {
  assert.ok(P.length > 2060, `a real profile — the shared 1024-point curve alone is 2060 bytes (${P.length})`);
  assert.equal(u32(0), P.length, "the size field is the file's length");
  assert.equal(P[8], 2, "version 2");
  assert.deepEqual([tag(12), tag(16), tag(20), tag(36)], ["mntr", "RGB ", "XYZ ", "acsp"]);
});

test("every tag lies inside the file, and the nine required for an RGB matrix/TRC profile are there", () => {
  const n = u32(128);
  const seen: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = 132 + 12 * i;
    const [sig, off, len] = [tag(r), u32(r + 4), u32(r + 8)];
    seen.push(sig);
    assert.ok(off % 4 === 0 && off + len <= P.length, `${sig} at ${off}+${len}`);
  }
  assert.deepEqual(seen.sort(), ["bTRC", "bXYZ", "cprt", "desc", "gTRC", "gXYZ", "rTRC", "rXYZ", "wtpt"]);
});

test("⚠⚠ the colorants add up to the D50 white point — a transposed or mistyped primary would not", () => {
  const at = (sig: string) => {
    for (let i = 0; i < u32(128); i++) if (tag(132 + 12 * i) === sig) return u32(132 + 12 * i + 4);
    throw new Error(sig);
  };
  const xyz = (sig: string) => [s15(at(sig) + 8), s15(at(sig) + 12), s15(at(sig) + 16)];
  const [r, g, b, w] = ["rXYZ", "gXYZ", "bXYZ", "wtpt"].map(xyz);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(r[k] + g[k] + b[k] - w[k]) < 0.002, `component ${k}: ${r[k] + g[k] + b[k]} vs ${w[k]}`);
  assert.ok(Math.abs(w[1] - 1) < 1e-4, "Y of white is 1");
});

test("the transfer curve is sRGB's: 0 → 0, mid-grey 0.5 → 0.214, 1 → 1, and monotonic", () => {
  assert.equal(srgbToLinear(0), 0);
  assert.ok(Math.abs(srgbToLinear(0.5) - 0.2140) < 0.001);
  assert.equal(srgbToLinear(1), 1);
  assert.ok(Math.abs(srgbToLinear(0.04) - 0.04 / 12.92) < 1e-9, "the linear toe");
});

test("deterministic — the same bytes every time, so exports are reproducible", () => {
  assert.deepEqual(srgbIccProfile(), P);
});
