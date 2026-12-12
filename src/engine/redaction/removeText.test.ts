import test from "node:test";
import assert from "node:assert/strict";
import { tokenize, operations, emit } from "./contentTokens.ts";
import { walk, type ShowOp } from "./textWalker.ts";
import { removeCoveredText, type Rect } from "./removeText.ts";
import type { FontMetrics } from "./fontMetrics.ts";

/**
 * ⚠ A fixed-width font, so every glyph is 0.5em and a rectangle's edge lands
 * where the arithmetic says it does. The point of these tests is the SPLIT and
 * the pen, not width resolution — `fontMetrics.test.ts` owns that.
 */
const FIXED: FontMetrics = { widthOf: () => 500, ascent: 1, descent: -0.3, singleByte: true };
const lookup = () => ({ ok: true as const, metrics: FIXED });

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);

/** Tokenize → walk → remove, the whole path, on a constructed stream. */
function run(stream: string, rects: Rect[]) {
  const src = bytes(stream);
  const ops = operations(tokenize(src));
  const w = walk(ops, lookup);
  assert.equal(w.ok, true, `the walker refused: ${(w as { reason?: string }).reason}`);
  return removeCoveredText(src, ops, (w as { shows: ShowOp[] }).shows, rects);
}

const okOf = (r: ReturnType<typeof run>) => {
  assert.equal(r.ok, true, `removal refused: ${(r as { reason?: string }).reason}`);
  return r as Extract<typeof r, { ok: true }>;
};

/*
 * At 10pt with a 0.5em font every glyph is 5pt wide, ascent 10pt, descent -3pt.
 * `BT /F1 10 Tf 100 200 Td (ABCDEF) Tj ET` puts A at x=100..105, B 105..110, …
 */
const SIX = "BT /F1 10 Tf 100 200 Td (ABCDEF) Tj ET";

test("a stream with no mark on it is returned BYTE-IDENTICAL", () => {
  const src = bytes(SIX);
  const r = okOf(run(SIX, [{ x0: 0, y0: 0, x1: 1, y1: 1 }]));
  assert.equal(r.opsRewritten, 0);
  assert.equal(r.glyphsRemoved, 0);
  assert.deepEqual([...r.bytes], [...src], "an untouched page must come back unchanged, to the byte");
});

test("⚠⚠ a PARTIALLY covered run is SPLIT — the covered glyphs go and the rest stay", () => {
  /* Covers C and D only: x 110..120. */
  const r = okOf(run(SIX, [{ x0: 110, y0: 190, x1: 120, y1: 210 }]));
  assert.equal(r.glyphsRemoved, 2);
  assert.equal(r.opsRewritten, 1);
  const out = text(r.bytes);
  assert.ok(out.includes("<4142>"), `AB should survive as hex, got: ${out}`);
  assert.ok(out.includes("<4546>"), `EF should survive as hex, got: ${out}`);
  assert.ok(!out.includes("ABCDEF"), "the original literal must not survive");
  assert.ok(!/43|44/.test(out.replace(/<[0-9a-f]*>/g, (m) => (m === "<4142>" || m === "<4546>" ? m : ""))), "C and D must not appear in any string");
});

test("⚠⚠ the survivors DO NOT MOVE — the removed glyphs leave a pen adjustment behind", () => {
  const r = okOf(run(SIX, [{ x0: 110, y0: 190, x1: 120, y1: 210 }]));
  /* Re-walk the RESULT and ask where E and F ended up. They must be where they
     were: E at 120, F at 125. This is the check that a redaction has not
     silently re-flowed the line it cut. */
  const ops2 = operations(tokenize(r.bytes));
  const w2 = walk(ops2, lookup);
  assert.equal(w2.ok, true);
  const glyphs = (w2 as { shows: { glyphs: { code: number; x0: number }[] }[] }).shows.flatMap((s) => s.glyphs);
  assert.deepEqual(glyphs.map((g) => g.code), [0x41, 0x42, 0x45, 0x46], "only A B E F should remain");
  const xs = glyphs.map((g) => Math.round(g.x0 * 100) / 100);
  assert.deepEqual(xs, [100, 105, 120, 125], "the survivors must sit exactly where they sat before the removal");
});

test("a fully covered run is removed entirely, and STILL leaves the pen where it was", () => {
  const r = okOf(run(SIX, [{ x0: 90, y0: 190, x1: 140, y1: 210 }]));
  assert.equal(r.glyphsRemoved, 6);
  const out = text(r.bytes);
  assert.ok(!/[A-F]{2}/.test(out.replace(/\bTf\b|\bTd\b|\bTJ\b|\bBT\b|\bET\b/g, "")), `no run should survive: ${out}`);
  /* Adding text after it must land where it would have. */
  const ops2 = operations(tokenize(r.bytes));
  const w2 = walk(ops2, lookup);
  assert.equal(w2.ok, true);
  assert.equal((w2 as { shows: { glyphs: unknown[] }[] }).shows.flatMap((s) => s.glyphs).length, 0);
});

test("⚠ a TJ's OWN adjustments survive a split, folded into the pen move rather than duplicated", () => {
  /* `[(AB) -200 (CD)] TJ` — the -200 is a 2pt gap at 10pt. Cover C only. */
  const stream = "BT /F1 10 Tf 100 200 Td [(AB) -200 (CD)] TJ ET";
  const r = okOf(run(stream, [{ x0: 112, y0: 190, x1: 116, y1: 210 }]));
  assert.equal(r.glyphsRemoved, 1);
  const ops2 = operations(tokenize(r.bytes));
  const w2 = walk(ops2, lookup);
  assert.equal(w2.ok, true);
  const glyphs = (w2 as { shows: { glyphs: { code: number; x0: number }[] }[] }).shows.flatMap((s) => s.glyphs);
  assert.deepEqual(glyphs.map((g) => g.code), [0x41, 0x42, 0x44], "A B and D survive; C goes");
  /* A 100, B 105, gap 2pt → C would be 112, so D is 117. */
  assert.deepEqual(glyphs.map((g) => Math.round(g.x0 * 100) / 100), [100, 105, 117], "D must keep the position the producer's own kerning gave it");
});

test("⚠ character and word spacing are carried into the adjustment", () => {
  /* Tc 2 makes each advance 7pt: A 100, B 107, C 114. Cover B alone. */
  const stream = "BT /F1 10 Tf 2 Tc 100 200 Td (ABC) Tj ET";
  const r = okOf(run(stream, [{ x0: 108, y0: 190, x1: 112, y1: 210 }]));
  assert.equal(r.glyphsRemoved, 1);
  const w2 = walk(operations(tokenize(r.bytes)), lookup);
  assert.equal(w2.ok, true);
  const glyphs = (w2 as { shows: { glyphs: { code: number; x0: number }[] }[] }).shows.flatMap((s) => s.glyphs);
  assert.deepEqual(glyphs.map((g) => g.code), [0x41, 0x43]);
  assert.deepEqual(glyphs.map((g) => Math.round(g.x0 * 100) / 100), [100, 114], "C must not slide left by B's advance PLUS its letter spacing");
});

test("⚠⚠ a quote operator keeps its LINE MOVE when it is rewritten", () => {
  /* `'` shows on the next line. Cover one glyph and the line move must survive,
     or every following line climbs by one leading. */
  const stream = "BT /F1 10 Tf 12 TL 100 200 Td (XY) ' ET";
  /* After T*, the baseline is 188. Cover X: x 100..105 at y 188. */
  const r = okOf(run(stream, [{ x0: 100, y0: 185, x1: 105, y1: 195 }]));
  assert.equal(r.glyphsRemoved, 1);
  assert.ok(text(r.bytes).includes("T*"), `the line move must be re-emitted: ${text(r.bytes)}`);
  const w2 = walk(operations(tokenize(r.bytes)), lookup);
  assert.equal(w2.ok, true);
  const glyphs = (w2 as { shows: { glyphs: { code: number; x0: number; y0: number }[] }[] }).shows.flatMap((s) => s.glyphs);
  assert.deepEqual(glyphs.map((g) => g.code), [0x59], "only Y survives");
  assert.equal(Math.round(glyphs[0]!.x0), 105, "Y stays in its column");
  assert.ok(glyphs[0]!.y0 < 190, "Y stays on the line the ' moved to");
});

test('⚠⚠ a `"` operator keeps its word and char spacing AND its line move', () => {
  const stream = 'BT /F1 10 Tf 12 TL 100 200 Td 1.5 2.5 (PQ) " ET';
  const r = okOf(run(stream, [{ x0: 100, y0: 185, x1: 105, y1: 195 }]));
  const out = text(r.bytes);
  assert.ok(out.includes("Tw"), `word spacing must be re-emitted: ${out}`);
  assert.ok(out.includes("Tc"), `char spacing must be re-emitted: ${out}`);
  assert.ok(out.includes("T*"), `the line move must be re-emitted: ${out}`);
  /* ⚠ Sliced from the original, so the producer's own formatting is intact. */
  assert.ok(out.includes("1.5 Tw"), `the aw operand must be sliced verbatim, got: ${out}`);
  assert.ok(out.includes("2.5 Tc"), `the ac operand must be sliced verbatim, got: ${out}`);
});

test('⚠⚠ a MALFORMED `"` REFUSES rather than emitting an unparseable stream', () => {
  /*
   * ⚠ This test exists because the well-formed one above found it. An extra
   * operand before the operator used to make the rewrite emit `(3 4) Tw` — a
   * STRING where `Tw` takes a number — so the page reported a successful
   * redaction and produced a content stream no reader can parse. Refusing is
   * the rule-1 answer: an unreadable construct is not a construct to guess at.
   */
  const stream = 'BT /F1 10 Tf 12 TL 100 200 Td (3 4) 1.5 2.5 (PQ) " ET';
  const src = bytes(stream);
  const ops = operations(tokenize(src));
  const w = walk(ops, lookup);
  assert.equal(w.ok, true);
  const r = removeCoveredText(src, ops, (w as { shows: ShowOp[] }).shows, [{ x0: 0, y0: 0, x1: 1000, y1: 1000 }]);
  assert.equal(r.ok, false, "a four-operand quote operator must refuse, not guess which operands are the spacings");
  assert.match((r as { reason: string }).reason, /cannot be redacted/);
});

test("⚠⚠ INVISIBLE text (3 Tr) is removed like any other — it is what an OCR layer is made of", () => {
  const stream = "BT /F1 10 Tf 3 Tr 100 200 Td (SECRET) Tj ET";
  const r = okOf(run(stream, [{ x0: 90, y0: 190, x1: 140, y1: 210 }]));
  assert.equal(r.glyphsRemoved, 6, "render mode 3 must not exempt a glyph from removal");
  assert.ok(!text(r.bytes).includes("SECRET"));
});

test("⚠ operations that are not text are passed through untouched", () => {
  const stream = "0 0 1 RG 5 w 10 10 m 90 90 l S\nBT /F1 10 Tf 100 200 Td (AB) Tj ET";
  const r = okOf(run(stream, [{ x0: 90, y0: 190, x1: 140, y1: 210 }]));
  const out = text(r.bytes);
  assert.ok(out.includes("0 0 1 RG 5 w 10 10 m 90 90 l S"), `path operators must survive verbatim: ${out}`);
});

test("⚠⚠ a mark that covers NOTHING removes nothing, even on a page full of text", () => {
  /* The can't-fail check this file could easily have been: if removal were
     unconditional, every test above would still pass. This is the control. */
  const r = okOf(run(SIX, [{ x0: 500, y0: 500, x1: 550, y1: 550 }]));
  assert.equal(r.glyphsRemoved, 0);
  assert.equal(r.opsRewritten, 0);
  assert.deepEqual([...r.bytes], [...bytes(SIX)]);
});

test("⚠ a zero font size REFUSES rather than dividing by it", () => {
  const stream = "BT /F1 0 Tf 100 200 Td (AB) Tj ET";
  const src = bytes(stream);
  const ops = operations(tokenize(src));
  const w = walk(ops, lookup);
  assert.equal(w.ok, true);
  /* At size 0 every glyph box is degenerate, so cover the point itself. */
  const shows = (w as { shows: { glyphs: unknown[]; size: number }[] }).shows;
  assert.equal(shows[0]!.size, 0, "the walker should report the zero size");
  const r = removeCoveredText(src, ops, shows as never, [{ x0: 0, y0: 0, x1: 1000, y1: 1000 }]);
  if (r.ok) {
    /* A zero-size glyph has a zero-area box, which `intersects` excludes, so
       nothing is covered and an untouched stream is the correct answer. */
    assert.equal(r.glyphsRemoved, 0, "either it refuses, or it removes nothing — never a silent divide");
  } else {
    assert.match(r.reason, /cannot be redacted/);
  }
});

test("the emitted stream is still tokenizable, and round-trips", () => {
  const r = okOf(run(SIX, [{ x0: 110, y0: 190, x1: 120, y1: 210 }]));
  const toks = tokenize(r.bytes);
  assert.deepEqual([...emit(toks, r.bytes)], [...r.bytes], "a rewritten stream must satisfy the tokenizer's own round-trip");
});

/**
 * ⚠⚠ **THE OUTCOME IS PINNED HERE; THE EXPLICIT LENGTH CHECK IS NOT.**
 *
 * A multi-byte show whose string has an odd byte count must refuse. Two separate
 * things enforce that, and this test pins the RESULT rather than either
 * mechanism:
 *
 * 1. `textWalker` refuses first, so through `applyRedactions` the rewriter is
 *    never even reached with such a string.
 * 2. Inside the rewriter, the trailing lone byte assembles to `NaN`, and the
 *    `glyph.code !== code` comparison then fails — `NaN` matches nothing.
 *
 * ⚠⚠⚠ **SO THE REWRITER'S OWN `bytes.length % stride` CHECK IS REDUNDANT, AND
 * THIS TEST FIRST CLAIMED TO PROVE OTHERWISE.** Its earlier comment said it
 * reached that guard directly; the mutant that deletes the guard passes this
 * test anyway, because the refusal arrives from (2). **A refusal for the wrong
 * reason is luck, not safety** — and a test whose comment names a guard it is
 * not pinning is the same mistake one level up. Both are corrected rather than
 * deleted: the outcome is worth guarding, and the redundancy is worth recording.
 */
test("⚠⚠⚠ a multi-byte show whose string has an ODD byte count REFUSES", () => {
  const stream = "BT /F1 10 Tf 100 200 Td (abc) Tj ET";
  const src = bytes(stream);
  const ops = operations(tokenize(src));
  const w = walk(ops, lookup);
  assert.equal(w.ok, true, "the single-byte walk should succeed — this test replaces its result");
  const shows = (w as { shows: ShowOp[] }).shows;
  assert.equal(shows.length, 1);

  /* ⚠ Declare the SAME operation multi-byte, leaving its three-byte string in
     place. The walker would have refused; the rewriter must too. */
  const forged: ShowOp[] = [{ ...shows[0]!, singleByte: false }];
  const r = removeCoveredText(src, ops, forged, [{ x0: 0, y0: 0, x1: 1000, y1: 1000 }]);
  assert.equal(r.ok, false, "three bytes cannot be split into two-byte codes, and guessing shifts every code");
});
