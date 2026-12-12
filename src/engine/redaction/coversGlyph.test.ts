/**
 * `covers()` — the rule that stopped a one-line redaction eating the line below.
 *
 * ⚠⚠ **THE NUMBERS HERE ARE MEASURED, NOT INVENTED.** They are page 1 of the owner's
 * `testing01.pdf` (11 pt HelveticaNeue, `/Ascent 952`, `/Descent -213`), walked
 * by this module's own `walk()` on 2026-09-08:
 *
 *     line pitch                    12.00 pt
 *     glyph box, declared metrics   12.81 pt   (708.3 … 721.1 on line 1)
 *     glyph box, clamped fallback   14.30 pt   ← what shipped
 *     Select-Redact mark            13.00 pt
 *
 * The band is TALLER than the leading either way, so consecutive lines' boxes
 * overlap and a mark sized to one line always grazes its neighbours. That graze
 * is what `intersects()` called "covered", and applying it deleted the next
 * line — behind a dialog that says the change cannot be undone.
 *
 * ▶ Rule 17: the first test pins the DEFECT (the old predicate says yes), so the
 * fix is a change from a measured state rather than an assertion of intent.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { covers, intersects, type GlyphBox } from "./textWalker.ts";

/** Line 1 of the paragraph — the line the mark is drawn on. */
const LINE_1: GlyphBox = { code: 65, advance: 6, x0: 100, x1: 110, y0: 708.3, y1: 721.1, baseY: 710.63 };
/** Line 2, 12 pt below it — the line that must SURVIVE. */
const LINE_2: GlyphBox = { code: 66, advance: 6, x0: 100, x1: 110, y0: 696.3, y1: 709.1, baseY: 698.63 };
/** The 13 pt Select-Redact mark over line 1, as the app produces it. */
const MARK = { x0: 90, x1: 500, y0: 708.4, y1: 721.4 };

test("⚠ PINS THE DEFECT: the old predicate calls the NEXT line covered", () => {
  // 0.7 pt of graze out of a 12.8 pt box — 5%, and it deleted the line.
  assert.equal(intersects(LINE_2, MARK), true);
});

test("the marked line is covered", () => {
  assert.equal(covers(LINE_1, MARK), true);
});

test("⚠⚠ THE FIX: the line below is NOT covered", () => {
  assert.equal(covers(LINE_2, MARK), false);
});

test("a glyph the mark does not reach horizontally is never covered", () => {
  assert.equal(covers({ ...LINE_1, x0: 600, x1: 610 }, MARK), false);
});

test("a mark nowhere near the glyph is not covered", () => {
  assert.equal(covers(LINE_1, { x0: 90, x1: 500, y0: 100, y1: 120 }), false);
});

/**
 * ⚠⚠ The leak guard, and the reason this is not merely a 50% rule. A Rectangle
 * Redact dragged across the BOTTOM of a line covers under half of each glyph
 * while sitting squarely on the ink; a height-fraction test alone would leave
 * that text in the file under a black box.
 */
test("⚠⚠ a mark over the bottom of a line covers it — it contains the baseline", () => {
  const bottomBand = { x0: 90, x1: 500, y0: 705.0, y1: 712.0 }; // 7 pt of a 12.8 pt box = 55%…
  const shallow = { x0: 90, x1: 500, y0: 709.0, y1: 712.0 }; // …and this is only 23%
  assert.ok(shallow.y1 - shallow.y0 < (LINE_1.y1 - LINE_1.y0) * 0.5, "the shallow band must be under half");
  assert.equal(covers(LINE_1, bottomBand), true);
  assert.equal(covers(LINE_1, shallow), true, "contains the baseline 710.63, so it is on this line");
});

/**
 * ## ⚠⚠⚠ THE TOP BAND — THE ASYMMETRY, AND IT IS DELIBERATE
 *
 * The Linux session asked, 2026-09-10, whether the 45-55% neighbourhood is
 * untested territory: the only real-document evidence is a graze at **4.5%**, a
 * wide margin BELOW the threshold, and nothing measured the margin above.
 *
 * ▶ It is tested here, and the answer is that the two sides are NOT symmetric —
 * on purpose. A mark over the BOTTOM of a line covers it at any depth (the test
 * above: 23% still counts) because it contains the baseline. A mark over the TOP
 * has no baseline to reach and falls entirely to the fraction rule.
 *
 * ⚠⚠ **AND THAT IS RIGHT, because the glyph BOX is not where the INK is.** The
 * box runs ascent to descent; the ink of ordinary lower-case text sits between
 * the baseline and the x-height, in the LOWER part of that band. A mark covering
 * the top 49% is sitting over the ascender space — mostly empty — and the words
 * are still legible underneath it. Cutting there would be removing text the user
 * can plainly see is not covered.
 *
 * ⚠ So the threshold is not a tuned number in the middle of a grey zone: below
 * it the mark is over whitespace, above it the mark is over ink, and the
 * baseline clause catches the one case where a shallow mark IS over the ink.
 */
test("⚠⚠⚠ a mark over the TOP of a line: 49% leaves it, 51% takes it", () => {
  const height = LINE_1.y1 - LINE_1.y0;
  /* Bands hanging from the top of the glyph box, so neither reaches the
     baseline at 710.63 — the fraction rule alone decides. */
  const topBand = (fraction: number) => ({
    x0: 90,
    x1: 500,
    y0: LINE_1.y1 - height * fraction,
    y1: LINE_1.y1 + 3,
  });
  const under = topBand(0.49);
  const over = topBand(0.51);
  /* ⚠ The control on the FIXTURE, not just the answer: if either band happened
     to contain the baseline, this would be testing the other clause entirely. */
  assert.ok(under.y0 > LINE_1.baseY!, `the 49% band reaches the baseline — it is not a top band`);
  assert.ok(over.y0 > LINE_1.baseY!, `the 51% band reaches the baseline — it is not a top band`);

  assert.equal(covers(LINE_1, under), false, "49% of the band, all of it above the ink — the words are still readable");
  assert.equal(covers(LINE_1, over), true, "51% reaches down into the ink");

  /**
   * ⚠⚠ **THE ASYMMETRY, ASSERTED SIDE BY SIDE** — a band of the SAME depth
   * covers when it hangs from the bottom and does not when it hangs from the
   * top. Without this the two clauses look like a rule and an exception rather
   * than one idea: *is the mark over the ink?*
   */
  const bottom49 = { x0: 90, x1: 500, y0: LINE_1.y0 - 3, y1: LINE_1.y0 + height * 0.49 };
  assert.ok(bottom49.y1 > LINE_1.baseY!, "the bottom band must reach the baseline for this to be the point");
  assert.equal(covers(LINE_1, bottom49), true, "the same depth, from below, IS over the ink");
});

test("without a baseline, the height rule alone decides", () => {
  const noBase: GlyphBox = { ...LINE_1, baseY: undefined };
  assert.equal(covers(noBase, MARK), true, "still ~99% covered");
  assert.equal(covers({ ...LINE_2, baseY: undefined }, MARK), false, "still only a 5% graze");
});

test("a zero-height box falls back to contact", () => {
  const flat: GlyphBox = { code: 32, advance: 3, x0: 100, x1: 110, y0: 710, y1: 710 };
  assert.equal(covers(flat, MARK), true);
});
