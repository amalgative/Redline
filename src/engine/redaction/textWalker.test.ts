import test from "node:test";
import assert from "node:assert/strict";
import { tokenize, operations } from "./contentTokens.ts";
import { walk, intersects, multiply, IDENTITY, type GlyphBox } from "./textWalker.ts";
import type { FontMetrics, MetricsResult } from "./fontMetrics.ts";

/**
 * ⚠ Constructed streams, deliberately. The arithmetic is where this module's
 * errors live, and a real fixture pins one producer's habits rather than the
 * rules — a stream with `Tz`, a rise and a TJ kern in it is something you have
 * to write on purpose. The real-fixture check at the end is the CONTROL that
 * this agrees with a page that actually exists.
 */

/** Every glyph 500/1000 em wide, so a 10pt glyph advances exactly 5 units. */
const FIXED: FontMetrics = { widthOf: () => 500, ascent: 1, descent: -0.3, singleByte: true };
const ok = (): MetricsResult => ({ ok: true, metrics: FIXED });
const run = (src: string, lookup: (n: string) => MetricsResult = ok) =>
  walk(operations(tokenize(Buffer.from(src, "latin1"))), lookup);

const shows = (r: ReturnType<typeof walk>) => { assert.equal(r.ok, true, (r as { reason?: string }).reason ?? "walk refused"); return (r as { shows: import("./textWalker.ts").ShowOp[] }).shows; };

test("⚠ a glyph lands where Tm puts it, and the box uses the font's ascent and descent", () => {
  const s = shows(run("BT /F1 10 Tf 1 0 0 1 100 200 Tm (A) Tj ET"));
  assert.equal(s.length, 1);
  const g = s[0]!.glyphs[0]!;
  assert.equal(g.x0, 100);
  assert.equal(g.x1, 105, "500/1000 of a 10pt em is 5 units wide");
  assert.equal(g.y0, 197, "descent -0.3 × 10pt below the baseline");
  assert.equal(g.y1, 210, "ascent 1.0 × 10pt above it");
});

test("⚠⚠ glyphs advance — the second is not stacked on the first", () => {
  const g = shows(run("BT /F1 10 Tf 1 0 0 1 0 0 Tm (AB) Tj ET"))[0]!.glyphs;
  assert.equal(g.length, 2);
  assert.equal(g[0]!.x0, 0);
  assert.equal(g[1]!.x0, 5, "the second glyph starts one advance along");
});

test("⚠⚠ a TJ adjustment is SUBTRACTED — the wrong sign walks the line backwards", () => {
  const g = shows(run("BT /F1 10 Tf 1 0 0 1 0 0 Tm [(A) -1000 (B)] TJ ET"))[0]!.glyphs;
  /* -1000 thousandths of a 10pt em = +10 units, ON TOP of the 5-unit advance. */
  assert.equal(g[1]!.x0, 15, `a -1000 kern must move the pen FORWARD by 10; got x0=${g[1]!.x0}`);
});

test("⚠ character and word spacing both advance the pen, and word spacing only on code 32", () => {
  const a = shows(run("BT /F1 10 Tf 2 Tc 1 0 0 1 0 0 Tm (AB) Tj ET"))[0]!.glyphs;
  assert.equal(a[1]!.x0, 7, "5 advance + 2 char spacing");
  const b = shows(run("BT /F1 10 Tf 5 Tw 1 0 0 1 0 0 Tm ( A) Tj ET"))[0]!.glyphs;
  assert.equal(b[1]!.x0, 10, "the SPACE gets 5 advance + 5 word spacing; the A does not");
});

test("⚠ Tz scales horizontally — and it is a percentage, not a fraction", () => {
  const g = shows(run("BT /F1 10 Tf 200 Tz 1 0 0 1 0 0 Tm (AB) Tj ET"))[0]!.glyphs;
  assert.equal(g[0]!.x1, 10, "200% doubles the glyph's width");
  assert.equal(g[1]!.x0, 10, "and doubles the advance");
});

test("⚠ Ts raises the box without moving the pen", () => {
  const g = shows(run("BT /F1 10 Tf 4 Ts 1 0 0 1 0 100 Tm (A) Tj ET"))[0]!.glyphs;
  assert.equal(g[0]!.y1, 114, "ascent 10 + rise 4 above the baseline at y=100");
  assert.equal(g[0]!.x0, 0, "rise is vertical only");
});

test("⚠ T* and TD move by the leading; TD sets it from its own operand", () => {
  const a = shows(run("BT /F1 10 Tf 12 TL 1 0 0 1 0 100 Tm (A) Tj T* (B) Tj ET"));
  assert.equal(a[1]!.glyphs[0]!.y0, 100 - 12 - 3, "one leading down, then the descent");
  const b = shows(run("BT /F1 10 Tf 1 0 0 1 0 100 Tm (A) Tj 0 -20 TD (B) Tj T* (C) Tj ET"));
  assert.equal(b[2]!.glyphs[0]!.y0 - b[1]!.glyphs[0]!.y0, -20, "TD set the leading to 20, so T* moves 20 more");
});

test("⚠⚠ q/Q restores the TEXT state, not only the matrix", () => {
  const s = shows(run("BT /F1 10 Tf 1 0 0 1 0 0 Tm q /F1 40 Tf Q (A) Tj ET"));
  assert.equal(s[0]!.glyphs[0]!.x1, 5, "the 40pt size inside q/Q must not leak past Q");
});

test("⚠ cm composes into the CTM and moves the glyph", () => {
  const g = shows(run("q 1 0 0 1 50 60 cm BT /F1 10 Tf 1 0 0 1 0 0 Tm (A) Tj ET Q"))[0]!.glyphs;
  assert.equal(g[0]!.x0, 50);
  assert.equal(g[0]!.y0, 57);
});

test("⚠⚠ INVISIBLE TEXT (3 Tr) IS STILL LOCATED — it is what an OCR layer is made of", () => {
  const s = shows(run("BT /F1 10 Tf 3 Tr 1 0 0 1 0 0 Tm (secret) Tj ET"));
  assert.equal(s.length, 1, "a walker that skipped what it cannot see would leave the searchable text behind");
  assert.equal(s[0]!.renderMode, 3, "the mode is recorded");
  assert.equal(s[0]!.glyphs.length, 6, "every glyph is located");
});

test("⚠⚠ an unmeasurable font REFUSES THE WHOLE PAGE, not just that run", () => {
  const r = run("BT /Good 10 Tf 1 0 0 1 0 0 Tm (A) Tj /Bad 10 Tf (B) Tj ET", (n) =>
    n === "Bad" ? { ok: false, reason: "Type0 (CID) font — its widths are a /W array" } : ok());
  assert.equal(r.ok, false, "a page half-located is not a page half-redacted — it leaks in the half nobody looked at");
  assert.match((r as { reason: string }).reason, /Bad.*\/W array/);
});

test("⚠ a show operator before any Tf is refused rather than guessed at", () => {
  const r = run("BT 1 0 0 1 0 0 Tm (A) Tj ET");
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /before any Tf/);
});

test("⚠ intersects() is exclusive at the edges — a touching box does not overlap", () => {
  const g: GlyphBox = { code: 65, x0: 0, y0: 0, x1: 10, y1: 10, advance: 5 };
  assert.equal(intersects(g, { x0: 10, y0: 0, x1: 20, y1: 10 }), false, "edge-to-edge is not overlap");
  assert.equal(intersects(g, { x0: 9.9, y0: 0, x1: 20, y1: 10 }), true);
  assert.equal(intersects(g, { x0: -100, y0: -100, x1: 100, y1: 100 }), true, "fully enclosed");
});

test("⚠ multiply composes in PDF's order — m first, then n", () => {
  const translate: [number, number, number, number, number, number] = [1, 0, 0, 1, 10, 0];
  const scale: [number, number, number, number, number, number] = [2, 0, 0, 2, 0, 0];
  assert.deepEqual([...multiply(translate, scale)], [2, 0, 0, 2, 20, 0], "translate THEN scale scales the translation");
  assert.deepEqual([...multiply(scale, translate)], [2, 0, 0, 2, 10, 0], "scale THEN translate does not");
  assert.deepEqual([...multiply(IDENTITY, scale)], [...scale]);
});

test("⚠⚠ Tm is composed INTO the CTM, in that order — with neither matrix identity", () => {
  /*
   * ⚠⚠ **THIS TEST EXISTS BECAUSE A MUTANT SURVIVED EVERYTHING ELSE.** Swapping
   * `multiply(tm, ctm)` for `multiply(ctm, tm)` passed all fourteen tests above
   * AND the pdf.js cross-check on sample.pdf. Both were blind for the same
   * reason: composition order is unobservable when either matrix is the
   * identity or a pure translation, and in sample.pdf the `cm` closes before
   * `BT`, so the CTM at the text is the identity.
   *
   * Here the CTM SCALES and the text matrix TRANSLATES, which do not commute:
   * scale-then-translate puts the glyph at 10, translate-then-scale at 20. Get
   * this backwards on a page whose content is drawn inside a scaled form and
   * every glyph is located at the wrong place — a redaction that covers empty
   * paper and leaves the text.
   */
  const g = shows(run("q 2 0 0 2 0 0 cm BT /F1 10 Tf 1 0 0 1 10 0 Tm (A) Tj ET Q"))[0]!.glyphs;
  assert.equal(g[0]!.x0, 20, "the text matrix's translation must be SCALED by the CTM");
  assert.equal(g[0]!.x1, 30, "and so must the glyph's width: 5 units × 2");
});
