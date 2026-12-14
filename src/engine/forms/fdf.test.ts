import { test } from "node:test";
import assert from "node:assert/strict";
import { fdfToFieldValues, formFdf, parseFdf, pdfEscape, pdfName, pdfString } from "./fdf.ts";
import type { FormField } from "./forms.ts";

/**
 * FDF — §601 Import Data, and §603's FDF output.
 *
 * ⚠⚠ **These tests prove this reader agrees with this writer, and nothing
 * more.** No FDF from Acrobat or Revu exists in `fixtures/`, so interop is
 * UNVERIFIED — see the module header and `docs/TODO.md` F8. The cases below are
 * therefore written against the FORMAT's rules (escapes, BOMs, `/Kids`) rather
 * than against "what our writer happens to emit", which is the only way a
 * self-round-trip can say anything at all.
 */

const f = (over: Partial<FormField> = {}): FormField => ({
  id: "a", name: "Field", type: "text", page: 0,
  x: 0, y: 0, width: 10, height: 10,
  value: "", readOnly: false, required: false, hidden: false,
  ...over,
} as FormField);

/* ── escaping, where a writer corrupts a file ────────────────────────────── */

test("⚠⚠ the BACKSLASH is escaped first, or an escaped paren gains a stray one", () => {
  /**
   * Escaping `(` first turns it into `\(`, and a later backslash pass turns
   * THAT into `\\(` — a literal backslash and an unbalanced paren, which ends
   * the string early and corrupts the rest of the file.
   */
  assert.equal(pdfEscape("a\\b"), "a\\\\b");
  assert.equal(pdfEscape("("), "\\(");
  assert.equal(pdfEscape("\\("), "\\\\\\(");
});

test("⚠ parens and newlines are escaped", () => {
  assert.equal(pdfEscape("(x)"), "\\(x\\)");
  assert.equal(pdfEscape("a\nb"), "a\\nb");
  assert.equal(pdfEscape("a\r\nb"), "a\\r\\nb");
});

test("⚠⚠ non-ASCII becomes a UTF-16BE hex string WITH the BOM", () => {
  // Without FEFF a reader decodes the bytes as PDFDocEncoding and a name in any
  // non-Latin script becomes mojibake — silently, since every byte is valid.
  const s = pdfString("Å");
  assert.ok(s.startsWith("<FEFF"), s);
  assert.ok(s.includes("00C5"), s);
});

test("⚠ plain ASCII stays a readable literal string", () => {
  // Otherwise every FDF this writes is unreadable in an editor for no reason.
  assert.equal(pdfString("Ada"), "(Ada)");
});

test("⚠ a name escapes the delimiters that would end it", () => {
  assert.equal(pdfName("Yes"), "/Yes");
  assert.ok(pdfName("a/b").includes("#2f"), pdfName("a/b"));
});

/* ── the round trip ──────────────────────────────────────────────────────── */

const roundTrip = (fields: FormField[]) => parseFdf(formFdf(fields));

test("§603/§601 a value survives the write and the read", () => {
  const out = roundTrip([f({ name: "Name", value: "Ada Lovelace" })]);
  assert.deepEqual(out, [{ name: "Name", value: "Ada Lovelace", valueIsName: false }]);
});

test("⚠⚠ a value containing PARENTHESES survives — balanced and unbalanced", () => {
  // `(a (b) c)` is legal unescaped and nests; a reader that stopped at the
  // first `)` truncates the value and then parses the rest of the file as
  // garbage.
  for (const v of ["Rev (A)", "smile :)", "((", "))", "a (b) c"]) {
    const out = roundTrip([f({ value: v })]);
    assert.equal(out[0]?.value, v, `lost: ${v}`);
  }
});

test("⚠ a value containing a BACKSLASH survives", () => {
  for (const v of ["C:\\Drawings\\A-101", "a\\\\b", "\\"]) {
    assert.equal(roundTrip([f({ value: v })])[0]?.value, v, `lost: ${v}`);
  }
});

test("⚠ newlines and tabs survive", () => {
  const v = "line one\nline two\tend";
  assert.equal(roundTrip([f({ value: v })])[0]?.value, v);
});

test("⚠⚠ non-ASCII survives, which is what the BOM is for", () => {
  for (const v of ["Ångström", "日本語", "Ø", "— em dash —"]) {
    assert.equal(roundTrip([f({ value: v })])[0]?.value, v, `lost: ${v}`);
  }
});

test("⚠ an emoji (a surrogate pair) survives", () => {
  // A naive UTF-16 writer emits one unit for a codepoint above 0xFFFF and the
  // character is lost or replaced.
  const v = "ok 🛠";
  assert.equal(roundTrip([f({ value: v })])[0]?.value, v);
});

test("⚠ the FIELD NAME round-trips too, escapes and all", () => {
  const out = roundTrip([f({ name: "Section (A)\\B", value: "x" })]);
  assert.equal(out[0]?.name, "Section (A)\\B");
});

/* ── checkboxes are NAMES, not strings ───────────────────────────────────── */

test("⚠⚠ a checkbox is written as a NAME, not a string", () => {
  // A viewer shown `(Yes)` where it expects `/Yes` renders an unchecked box.
  const fdf = formFdf([f({ name: "Agree", type: "checkbox", value: "true" })]);
  assert.ok(fdf.includes("/V/Yes"), fdf);
  assert.ok(!fdf.includes("(Yes)"), fdf);
});

test("⚠ an unchecked box is /Off, the PDF-standard name", () => {
  assert.ok(formFdf([f({ name: "Agree", type: "checkbox", value: "false" })]).includes("/V/Off"));
});

test("⚠ the parser reports that a value WAS a name", () => {
  const out = parseFdf(formFdf([f({ name: "Agree", type: "checkbox", value: "true" })]));
  assert.equal(out[0].valueIsName, true);
  assert.equal(out[0].value, "Yes");
});

/* ── ⚠⚠ /Kids, the trap that applies values to the wrong field ───────────── */

test("⚠⚠ /Kids flattens to the FULLY-QUALIFIED name", () => {
  /**
   * A parent `(address)` with a kid `(city)` is the field `address.city`.
   * Returning `city` applies the value to the wrong field — or to none — and
   * reports success either way.
   */
  const fdf =
    "%FDF-1.2\n1 0 obj\n<</FDF<</Fields[<</T(address)/Kids[<</T(city)/V(Leeds)>>" +
    "<</T(post)/V(LS1)>>]>>]>>>>\nendobj\ntrailer\n<</Root 1 0 R>>\n%%EOF";
  assert.deepEqual(
    parseFdf(fdf).map((x) => `${x.name}=${x.value}`),
    ["address.city=Leeds", "address.post=LS1"],
  );
});

test("⚠ nested /Kids two deep still qualifies fully", () => {
  const fdf =
    "<</FDF<</Fields[<</T(a)/Kids[<</T(b)/Kids[<</T(c)/V(x)>>]>>]>>]>>";
  assert.equal(parseFdf(fdf)[0]?.name, "a.b.c");
});

/* ── reading other people's escapes ──────────────────────────────────────── */

test("⚠⚠ OCTAL escapes decode, and stop at THREE digits", () => {
  // `\0501` is "(" then "1". Reading greedily shifts every character after it.
  assert.equal(parseFdf("<</Fields[<</T(a)/V(\\0501)>>]>>")[0].value, "(1");
  assert.equal(parseFdf("<</Fields[<</T(a)/V(\\101)>>]>>")[0].value, "A");
});

test("⚠ a backslash before a newline is a line CONTINUATION, not a character", () => {
  assert.equal(parseFdf("<</Fields[<</T(a)/V(one\\\ntwo)>>]>>")[0].value, "onetwo");
});

test("⚠ a HEX string value is read, and an odd digit count is padded", () => {
  // <414> is "A" followed by 0x40 — the spec pads the final digit with 0.
  assert.equal(parseFdf("<</Fields[<</T(a)/V<4142>>>]>>")[0].value, "AB");
  assert.equal(parseFdf("<</Fields[<</T(a)/V<414>>>]>>")[0].value, "A@");
});

test("⚠ a hex string WITH a BOM decodes as UTF-16BE", () => {
  assert.equal(parseFdf("<</Fields[<</T(a)/V<FEFF00C5>>>]>>")[0].value, "Å");
});

test("⚠ #xx escapes in a NAME decode", () => {
  assert.equal(parseFdf("<</Fields[<</T(a)/V/O#66f>>]>>")[0].value, "Off");
});

/* ── the guards ──────────────────────────────────────────────────────────── */

test("⚠⚠ a file that is not an FDF yields NOTHING rather than throwing", () => {
  // The input is a file the user picked; "no form data in it" is a message.
  for (const junk of ["", "hello", "%PDF-1.7\n...", "<</NotFields[]>>"]) {
    assert.deepEqual(parseFdf(junk), []);
  }
});

test("⚠⚠ MALFORMED input TERMINATES — it must not hang the parser", () => {
  /**
   * ⚠ This is not hypothetical. `<</Fields[<</T(a)/V<4142>>>]>>` — a perfectly
   * ordinary hex value — hung the first version **forever**, and it took two
   * bugs to do it: the dict scanner ate the hex string's closing `>` as half of
   * the dict's `>>`, leaving an unterminated hex; and that token then reported
   * `end: 0`, so the caller walked BACKWARDS and looped.
   *
   * ⚠ A parser whose input is a file the user picked cannot have an input that
   * hangs it, so the cases below are deliberately broken rather than merely
   * unusual. Node's test runner has no per-assertion timeout, so this asserts
   * on elapsed time — the only way a hang shows up as a FAILURE and not as a
   * suite that never finishes.
   */
  const nasty = [
    "<</Fields[<</T(a)/V<4142>>>]>>",
    "<</Fields[<</T(a)/V<41",          // unterminated hex
    "<</Fields[<</T(a)/V(unclosed",     // unterminated literal
    "<</Fields[<</T(a)",                // unterminated dict
    "<</Fields[",                       // unterminated array
    "<</Fields[<</T(a)/Kids[<</T(b)",   // unterminated nested
    "<</Fields" + "[".repeat(200),
    "<</Fields[<</T(" + "(".repeat(200),
  ];
  const started = Date.now();
  for (const s of nasty) parseFdf(s);
  const ms = Date.now() - started;
  assert.ok(ms < 2000, `parsing malformed input took ${ms}ms — it is looping`);
});

test("⚠ a well-formed hex value is read correctly, not merely survived", () => {
  // The termination test above passes on a parser that gives up; this is the
  // other half — the same input must still produce the right answer.
  assert.equal(parseFdf("<</Fields[<</T(a)/V<4142>>>]>>")[0]?.value, "AB");
});

test("⚠ a field with no /V is skipped, not exported as empty", () => {
  assert.deepEqual(parseFdf("<</Fields[<</T(a)>>]>>"), []);
});

test("⚠ /F names the source document, so the data can be reunited with it", () => {
  assert.ok(formFdf([f({ value: "x" })], "A-101.pdf").includes("/F(A-101.pdf)"));
});

/* ── mapping onto a real form ────────────────────────────────────────────── */

test("⚠⚠ any name that is not /Off means CHECKED", () => {
  /**
   * The "on" name is whatever the widget's appearance dictionary calls it and
   * is very often not `Yes` — treating only `Yes` as checked silently drops
   * every checkbox in a form authored by anything but us.
   */
  const fields = [f({ name: "Agree", type: "checkbox" })];
  for (const on of ["Yes", "On", "1", "Approved"]) {
    const { values } = fdfToFieldValues([{ name: "Agree", value: on, valueIsName: true }], fields);
    assert.equal(values.Agree, "true", `${on} read as unchecked`);
  }
  const { values } = fdfToFieldValues([{ name: "Agree", value: "Off", valueIsName: true }], fields);
  assert.equal(values.Agree, "false");
});

test("⚠ names the document does not have are reported, not passed on", () => {
  // The user picked a file for another form: that is ONE message, not thirty
  // separate skips from the writer.
  const { values, unknown } = fdfToFieldValues(
    [
      { name: "Known", value: "x", valueIsName: false },
      { name: "Ghost", value: "y", valueIsName: false },
    ],
    [f({ name: "Known" })],
  );
  assert.deepEqual(Object.keys(values), ["Known"]);
  assert.deepEqual(unknown, ["Ghost"]);
});

test("⚠ a text field's value passes through untouched", () => {
  const { values } = fdfToFieldValues(
    [{ name: "Field", value: "Off", valueIsName: false }],
    [f({ name: "Field", type: "text" })],
  );
  assert.equal(values.Field, "Off", "a text field holding the word Off is not a checkbox");
});

test("⚠⚠ a radio group exports and imports its option name, not boolean true/Yes", () => {
  const fdf = formFdf([f({ name: "Plan", type: "radio", value: "Enterprise" })]);
  assert.match(fdf, /\/V\/Enterprise/);
  const { values } = fdfToFieldValues(
    [{ name: "Plan", value: "Enterprise", valueIsName: true }],
    [f({ name: "Plan", type: "radio" })],
  );
  assert.equal(values.Plan, "Enterprise");
  const { values: cleared } = fdfToFieldValues(
    [{ name: "Plan", value: "Off", valueIsName: true }],
    [f({ name: "Plan", type: "radio" })],
  );
  assert.equal(cleared.Plan, "");
});
