import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeQrMatrix, qrToSvgPath } from "./qrCode.ts";

test("encodeQrMatrix produces valid finder patterns and version sizes", () => {
  const small = encodeQrMatrix("HELLO");
  assert.ok(small);
  assert.equal(small.size, 21);
  assert.equal(small.modules.length, 21 * 21);

  // Top-left finder corners and center must be dark
  const at = (m: { size: number; modules: boolean[] }, r: number, c: number) => m.modules[r * m.size + c];
  assert.equal(at(small, 0, 0), true);
  assert.equal(at(small, 0, 6), true);
  assert.equal(at(small, 6, 0), true);
  assert.equal(at(small, 3, 3), true);
  assert.equal(at(small, 1, 1), false);

  // Typical universal Huddle link fits cleanly in Versions 3–6
  const url = "https://redline.amalgative.com/open/huddle?server=https%3A%2F%2Freview.firm.example%3A8788&code=ABCD-EFGH-JKMN";
  const med = encodeQrMatrix(url);
  assert.ok(med);
  assert.ok(med.size >= 29 && med.size <= 57, `expected v3–v10 size, got ${med.size}`);

  // Version 10 max boundary
  const big = encodeQrMatrix("x".repeat(271));
  assert.ok(big);
  assert.equal(big.size, 57);

  // Oversized payload returns null cleanly
  assert.equal(encodeQrMatrix("x".repeat(300)), null);
});

test("qrToSvgPath emits compact horizontal run-length SVG path commands", () => {
  const m = encodeQrMatrix("https://redline.amalgative.com/open/planroom?code=1234");
  assert.ok(m);
  const d = qrToSvgPath(m);
  assert.match(d, /^M\d+,\d+h\d+v1h-\d+z/);
  assert.ok(d.length > 100);
});
