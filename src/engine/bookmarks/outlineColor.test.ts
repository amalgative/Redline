import { test } from "node:test";
import assert from "node:assert/strict";
import { componentsToHex, hexToComponents } from "./outlineColor.ts";

/**
 * §1516 bookmark colour, across its three encodings.
 *
 * ⚠⚠ The test that earns this file is the INVERSE sweep. Each direction looks
 * obviously right on its own; what a save-then-open depends on is that they
 * agree, and that is the assertion neither module could make while the two
 * halves lived in `exportPdf.ts` and `PdfJsRenderer.ts`.
 */

/* ── hex → PDF components ────────────────────────────────────────────────── */

test("§1516 hex becomes three 0..1 components", () => {
  assert.deepEqual(hexToComponents("#ff0000"), [1, 0, 0]);
  assert.deepEqual(hexToComponents("#000000"), [0, 0, 0]);
  assert.deepEqual(hexToComponents("#ffffff"), [1, 1, 1]);
});

test("⚠ the channel ORDER is red, green, blue", () => {
  // A swap survives every grey and every pure white/black, so it needs a colour
  // whose channels all differ.
  const c = hexToComponents("#102040");
  assert.ok(c);
  assert.ok(c[0] < c[1] && c[1] < c[2], `got ${c.join(",")}`);
});

test("⚠ components are rounded rather than written at full precision", () => {
  // 30/255 is 0.11764705882352941; a PDF does not need 17 digits of it.
  const c = hexToComponents("#1e1e1e");
  assert.ok(c);
  for (const v of c) assert.ok(String(v).length <= 6, `${v} is too long`);
});

test("⚠⚠ no colour and an unparseable colour both yield NULL, never black", () => {
  // Black is a real choice a user can make. Returning it as a fallback would
  // put an explicit [0 0 0] on every bookmark that has no colour at all.
  for (const bad of [undefined, "", "rebeccapurple", "#abc", "#12345", "not a colour"]) {
    assert.equal(hexToComponents(bad as string | undefined), null, `${bad} was accepted`);
  }
});

test("hex is accepted with or without the # and in either case", () => {
  assert.deepEqual(hexToComponents("FF0000"), [1, 0, 0]);
  assert.deepEqual(hexToComponents("  #Ff0000 "), [1, 0, 0]);
});

/* ── pdf.js components → hex ─────────────────────────────────────────────── */

test("§1516 pdf.js's 0..255 components become #rrggbb", () => {
  assert.equal(componentsToHex([200, 30, 30]), "#c81e1e");
  assert.equal(componentsToHex(new Uint8ClampedArray([0, 255, 0])), "#00ff00");
});

test("⚠ single-digit channels are zero-padded", () => {
  // Without the pad, [1,2,3] would produce "#123" — a valid-looking hex that is
  // a completely different colour.
  assert.equal(componentsToHex([1, 2, 3]), "#010203");
});

test("⚠⚠ black reads back as UNDEFINED, because pdf.js defaults absent /C to black", () => {
  // Documented as a deliberate loss: it drops a bookmark that really was black,
  // where the alternative paints every bookmark in every document we open.
  assert.equal(componentsToHex([0, 0, 0]), undefined);
});

test("⚠ a missing or short component array yields undefined", () => {
  for (const bad of [undefined, null, [], [1, 2]]) {
    assert.equal(componentsToHex(bad as number[] | undefined), undefined, `${bad} was accepted`);
  }
});

/* ── ⚠⚠ the inverse property, which is what a round trip needs ───────────── */

test("⚠⚠ hex → components → hex is the IDENTITY across the whole cube", () => {
  // Swept rather than spot-checked: a rounding error shows up on a handful of
  // channel values and misses every example anyone picks by hand.
  let checked = 0;
  for (let r = 0; r < 256; r += 1) {
    for (const [g, b] of [[0, 0], [r, 255], [255, r], [17, 238]] as const) {
      if (r === 0 && g === 0 && b === 0) continue; // black is documented as lossy
      const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
      const comps = hexToComponents(hex);
      assert.ok(comps, `${hex} did not parse`);
      // Back through the 0..255 form pdf.js reports.
      const back = componentsToHex(comps.map((v) => Math.round(v * 255)));
      assert.equal(back, hex, `${hex} round-tripped to ${back}`);
      checked++;
    }
  }
  assert.ok(checked > 1000, `only ${checked} colours swept`);
});
