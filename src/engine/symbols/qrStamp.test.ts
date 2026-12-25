import test from "node:test";
import assert from "node:assert/strict";
import { buildQrStampDataUrl, buildQrStampSvg, encodeQrMatrix } from "./qrStamp";

test("encodeQrMatrix produces expected versions, sizes, finder & timing patterns", () => {
  const small = encodeQrMatrix("A-101");
  assert.equal(small.version, 1);
  assert.equal(small.size, 21);

  const med = encodeQrMatrix("amalgative://open?kind=planroom&id=PR-12345");
  assert.ok(med.version >= 2 && med.version <= 6);
  assert.equal(med.size, 17 + med.version * 4);

  // Top-left finder pattern border & center check.
  for (let i = 0; i < 7; i++) {
    assert.equal(small.modules[0]![i], true);
    assert.equal(small.modules[6]![i], true);
    assert.equal(small.modules[i]![0], true);
    assert.equal(small.modules[i]![6], true);
  }
  assert.equal(small.modules[3]![3], true);
  assert.equal(small.modules[1]![1], false);

  // Alternating horizontal timing pattern on row 6.
  for (let c = 8; c < small.size - 8; c++) {
    assert.equal(small.modules[6]![c], c % 2 === 0);
  }
  // Fixed dark module at (size - 8, 8).
  assert.equal(small.modules[small.size - 8]![8], true);
});

test("encodeQrMatrix rejects empty or oversized payloads", () => {
  assert.throws(() => encodeQrMatrix(""), /empty/i);
  assert.throws(() => encodeQrMatrix("   "), /empty/i);
  assert.throws(() => encodeQrMatrix("x".repeat(120)), /too long/i);
});

test("buildQrStampSvg and buildQrStampDataUrl escape captions and return valid SVG data URLs", () => {
  const svg = buildQrStampSvg({ payload: "https://redline.amalgative.com/s/A1", caption: "Sheet A1 & <Rev>" });
  assert.ok(svg.startsWith("<svg "));
  assert.ok(svg.includes("Sheet A1 &amp; &lt;Rev&gt;"));
  const url = buildQrStampDataUrl({ payload: "A-101" });
  assert.ok(url.startsWith("data:image/svg+xml;charset=utf-8,"));
});
