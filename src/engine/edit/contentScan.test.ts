import { test } from "node:test";
import assert from "node:assert/strict";
import { scanShowStrings } from "./contentScan.ts";

/**
 * The scanner's job is to find text operands and — just as importantly — to
 * NEVER mistake binary image data for one. These tests lean on the nasty cases,
 * because the failure mode is a corrupted page rather than a wrong answer.
 */

const bytes = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));
const text = (r: { bytes: number[] }) => String.fromCharCode(...r.bytes);

test("a plain Tj is found with its font", () => {
  const r = scanShowStrings(bytes("BT /F1 12 Tf (SHEET A-101) Tj ET"));
  assert.equal(r.length, 1);
  assert.equal(text(r[0]), "SHEET A-101");
  assert.equal(r[0].font, "F1");
  assert.equal(r[0].op, "Tj");
});

test("every string in a TJ array is found", () => {
  const r = scanShowStrings(bytes("BT /F2 9 Tf [(A) -120 (B) -120 (C)] TJ ET"));
  assert.deepEqual(r.map(text), ["A", "B", "C"]);
  assert.ok(r.every((x) => x.font === "F2"));
});

test("the byte range points exactly at the operand", () => {
  const src = "BT /F1 12 Tf (HELLO) Tj ET";
  const [r] = scanShowStrings(bytes(src));
  assert.equal(src.slice(r.start, r.end), "(HELLO)", "start/end bracket the literal");
});

test("escaped parens do not end the string", () => {
  const [r] = scanShowStrings(bytes("BT /F1 12 Tf (a\\(b\\)c) Tj ET"));
  assert.equal(text(r), "a(b)c");
});

test("balanced nested parens are handled without escapes", () => {
  const [r] = scanShowStrings(bytes("BT /F1 12 Tf (outer (inner) done) Tj ET"));
  assert.equal(text(r), "outer (inner) done");
});

test("octal escapes collapse to one byte", () => {
  const [r] = scanShowStrings(bytes("BT /F1 12 Tf (A\\101B) Tj ET"));
  assert.equal(text(r), "AAB", "\\101 is 'A'");
});

test("a backslash-newline continuation joins the line", () => {
  const [r] = scanShowStrings(bytes("BT /F1 12 Tf (AB\\\nCD) Tj ET"));
  assert.equal(text(r), "ABCD");
});

test("a hex string decodes to bytes", () => {
  const [r] = scanShowStrings(bytes("BT /F1 12 Tf <48656C6C6F> Tj ET"));
  assert.equal(text(r), "Hello");
  assert.equal(r.hex, true);
});

test("an odd hex digit count pads with zero", () => {
  const [r] = scanShowStrings(bytes("BT /F1 12 Tf <414> Tj ET"));
  assert.deepEqual(r.bytes, [0x41, 0x40]);
});

test("a dictionary << >> is not read as a hex string", () => {
  const r = scanShowStrings(bytes("<< /Type /Foo >> BT /F1 12 Tf (X) Tj ET"));
  assert.deepEqual(r.map(text), ["X"], "only the real operand");
});

test("inline image data is skipped entirely", () => {
  // The image bytes spell out something that looks exactly like a text operator.
  const src = "q BI /W 2 /H 2 /BPC 8 /CS /G ID (Tj) Tj junk EI Q BT /F1 12 Tf (REAL) Tj ET";
  const r = scanShowStrings(bytes(src));
  assert.deepEqual(r.map(text), ["REAL"], "nothing from inside the image");
});

test("' and \" are recognised as show operators", () => {
  const r = scanShowStrings(bytes("BT /F1 12 Tf (one) ' 1 2 (two) \" ET"));
  assert.deepEqual(r.map(text), ["one", "two"]);
  assert.deepEqual(r.map((x) => x.op), ["'", '"']);
});

test("the font in force follows Tf changes", () => {
  const r = scanShowStrings(bytes("BT /F1 12 Tf (a) Tj /F2 10 Tf (b) Tj ET"));
  assert.deepEqual(r.map((x) => x.font), ["F1", "F2"]);
});

test("a string that is not a text operand is not reported", () => {
  // A string operand consumed by a non-show operator (here a marked-content tag).
  const r = scanShowStrings(bytes("/Span << /ActualText (ignored) >> BDC BT /F1 12 Tf (kept) Tj ET EMC"));
  assert.deepEqual(r.map(text), ["kept"]);
});

test("comments are ignored", () => {
  const r = scanShowStrings(bytes("% (not text) Tj\nBT /F1 12 Tf (yes) Tj ET"));
  assert.deepEqual(r.map(text), ["yes"]);
});

test("an empty stream yields nothing", () => {
  assert.deepEqual(scanShowStrings(new Uint8Array()), []);
});
