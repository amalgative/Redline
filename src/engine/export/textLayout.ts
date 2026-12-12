import {
  lineFontSize, measureRuns, resolvedRunsOf, runsText, wrapSpans,
  type ResolvedTextStyle, type SpanBox, type StyledRun,
} from "../scene/textSpan";
import { winAnsiSafe } from "./winAnsi";

/**
 * Where a baked text box's glyphs actually land, and how far past its edges.
 *
 * ⚠⚠ **This exists because the answer was needed in TWO places that must not
 * disagree.** `bakeTextBlock` draws the lines; `pdfAnnots` has to size the
 * annotation's `/Rect` and its appearance `/BBox` around them. A second copy of
 * the line-placement arithmetic would let the box and the ink drift, and the
 * symptom of that is text clipped in the file that was visible on screen — the
 * exact defect this module was written to close.
 *
 * ⚠ The layout mirrors `MarkupRenderer`'s canvas text path, wrapper included:
 * `wrapSpans` is shared with the canvas, handed PDF metrics. That is what keeps
 * the two from drifting, for the same reason `cloudPolyline` is shared.
 *
 * ⚠⚠ **`wrapSpans` REPLACED `wrapText` HERE AND ON THE CANVAS TOGETHER**, when
 * per-run typography arrived (`scene/textSpan.ts`). It is the same greedy
 * algorithm over styled runs, and `textSpan.wrap.test.ts` pins it against
 * `wrapText` itself so the two cannot drift by a word.
 */

/** The text-box fields the layout reads. Mirrors `exportPdf`'s `BakedTextBox`.
 *
 * ⚠ It extends {@link SpanBox}, so the per-run style fields (`fontFamily`,
 * `textColor`, `bold`, `italic`, `underline`, `spans`) come from there. They are
 * optional on that interface because a run inherits whatever the box has — a
 * caller handing only the old fields gets exactly the old layout. */
export interface TextLayoutBox extends SpanBox {
  x: number;
  y: number;
  width: number;
  height: number;
  content: string;
  fontSize: number;
  lineHeight: number;
  align: "left" | "center" | "right";
  vAlign?: "top" | "middle";
}

/**
 * The text box's horizontal inset, in canonical points.
 *
 * ⚠⚠ **MEASURED FROM REVU, 2026-08-20 — it was 2 and Revu's is 4.** Owner's call,
 * as an appearance-parity change. `export/textPadRevu.test.ts` holds the
 * measurement: nine left-aligned Revu text boxes, across font sizes **8, 12 and
 * 24** and box widths **27 to 264**, with and without `/RD`, with and without a
 * border, all inset `4.00 + borderWidth`.
 *
 * ⚠ **The font size is the part that needed a fixture.** Every clean sample in
 * `BB_test.pdf` is 12 pt, so 4 could have been `fontSize / 3`; boxes were
 * authored in Revu 20 at 8 and 24 to find out, and the inset does not move.
 *
 * ⚠ Shared with the CANVAS (`MarkupRenderer`), which held its own literal `2`.
 * That copy is why this is imported there rather than repeated — the arrowhead /
 * cloud / flag-caption family, four of which paid out in the two days before
 * this.
 *
 * ⚠ **NOT modelled: Revu CLAMPS on a narrow box.** Four 11 pt-wide boxes inset
 * 1.00 rather than 4.00, because 4 + 4 of 11 leaves nothing for a 15 pt glyph.
 * The clamp's rule is not measured — only that it exists — so it is named here
 * rather than guessed at. ⚠ And one Flag caption insets 5.00 against every other
 * sample's 4.00; a Flag is a different tool and may simply pad differently.
 */
export const TEXT_PAD = 4;

/** One styled piece of a drawn line. Every run on a line shares the line's
 *  baseline `y`; `x` is where this piece starts. */
export interface TextRun {
  /** The sanitised string actually drawn — never the pre-`winAnsiSafe` text. */
  text: string;
  x: number;
  width: number;
  style: ResolvedTextStyle;
}

/** One drawn line: its BASELINE start in canonical (y-up) space, and its width.
 *
 * ⚠ `text` / `x` / `width` are unchanged and still describe the WHOLE line —
 * `pdfAnnots` sizes the annotation around them and never needed to know about
 * runs. ⚠⚠ **`runs` is ADDITIVE, and for a box with no per-run styling it is a
 * ONE-element array whose `text`, `x` and `width` equal the line's own.** That
 * is the property `textLayout.spans.test.ts` asserts, and it is what makes this
 * change provably a no-op for every document written before spans existed. */
export interface TextLine {
  text: string;
  x: number;
  /** Baseline y. pdf-lib positions text from its baseline, one em below the top
   *  of the line. */
  y: number;
  width: number;
  /**
   * The largest font size drawn on this line — its line height, baseline drop
   * and descender all come from it, not from the box's `fontSize`.
   *
   * ⚠ Equal to the box's `fontSize` on any line with no per-run size override,
   * which is every line of every pre-spans document.
   */
  fontSize: number;
  runs: TextRun[];
}

/**
 * How far below the line's top the BASELINE sits, in ems.
 *
 * ⚠⚠ MEASURED FROM REVU, not chosen. `export/textInsetRevu.test.ts` solves the
 * first baseline out of every vertically-centred text box in
 * `BB_test.pdf`: all of them land on 0.9280 to four decimals across five
 * font sizes, so this is the constant itself rather than a fit. It is
 * essentially Helvetica's own ascent + descent (0.718 + 0.207 = 0.925) — Revu
 * drops the baseline by the font's real height.
 *
 * ⚠ This was a flat `1` — a round em — which put our text `0.072 × fontSize`
 * LOWER than Revu's: 0.86 pt at 12 pt, 1.30 pt at 18 pt. Systematic, sub-point,
 * and the closest match of any convention measured against the fixture.
 *
 * ⚠ THE CANVAS DOES NOT USE THIS, and that is a pre-existing difference this
 * change does not claim to close: `MarkupRenderer` draws with
 * `textBaseline = "top"`, so the browser places the baseline from the font's own
 * metrics rather than from a constant. The two paths agreeing is the
 * `tools/bake-audit` question, not this one.
 */
export const REVU_BASELINE_DROP_EM = 0.928;

/**
 * Lay out one text box's lines.
 *
 * `measure` returns the width of a string at the box's font size — it must be
 * the SAME font the caller will draw with, or the alignment lands off.
 *
 * ⚠ Lines the sanitiser emptied are dropped, not kept as zero-width entries:
 * `bakeTextBlock` skips them too, and an empty line contributes no ink, so
 * counting it toward the drawn extent would inflate the box around nothing.
 */
export function layoutTextBlock(
  m: TextLayoutBox,
  measure: (s: string, style: ResolvedTextStyle) => number,
  /** §62.3 — what the drawing font can draw. `winAnsiSafe` for a StandardFont;
   *  an EMBEDDED face keeps every character (`TextFonts.safe`). ⚠ Merged 2026-09-21:
   *  §24 made measurement per-RUN and §62.3 made this sanitiser a PARAMETER; neither
   *  branch had the other. Glyph coverage per FONT is decided later, inside
   *  `fonts.runs`, so one block-wide sanitiser is correct here — the export passes
   *  `dropControls`, which drops control characters in every font. */
  safe: (s: string) => string = winAnsiSafe,
): TextLine[] {
  // ⚠ The wrap measures SANITISED text, as it always has — a glyph the encoder
  // will drop must not widen the line it was never drawn on.
  const wrapMeasure = (s: string, style: ResolvedTextStyle) => measure(safe(s), style);
  const lines = wrapSpans(resolvedRunsOf(m), wrapMeasure, Math.max(1, m.width - TEXT_PAD * 2));
  // ⚠⚠ Per-line, not one `lh` for the block: a line carrying an 18 pt run is
  // taller than one carrying only 9 pt. With no size overrides every entry is
  // `fontSize * lineHeight` and the total is `lines.length * lh` — the old
  // arithmetic exactly.
  const heights = lines.map((l) => lineFontSize(l, m.fontSize) * m.lineHeight);
  const total = heights.reduce((a, b) => a + b, 0);
  // "middle" centres the block in the box; anything else hangs it from the top.
  // ⚠ The `max(TEXT_PAD, …)` floor is the canvas's, and it is why a block taller
  // than its box overflows DOWNWARD rather than centring and spilling both ways.
  const blockTop = m.vAlign === "middle" ? Math.max(TEXT_PAD, (m.height - total) / 2) : TEXT_PAD;

  const out: TextLine[] = [];
  let rowTop = blockTop;
  lines.forEach((line, i) => {
    const fs = lineFontSize(line, m.fontSize);
    const top = rowTop;
    // ⚠ Advanced BEFORE the empty-line drop: a line the sanitiser emptied still
    // occupies its row, which is what `i * lh` used to do for the blank `<p>` a
    // deliberate empty paragraph produces.
    rowTop += heights[i];
    // Runs the sanitiser emptied are dropped, not kept as zero-width entries:
    // `bakeTextBlock` skips them too, and an empty run contributes no ink, so
    // counting it toward the drawn extent would inflate the box around nothing.
    const kept: StyledRun[] = [];
    for (const r of line.runs) {
      const t = safe(r.text);
      if (t) kept.push({ text: t, style: r.style });
    }
    const text = runsText(kept);
    if (!text) return;
    // Measured on what is actually DRAWN, so a line the sanitiser shortened
    // still centres on itself rather than on the text it used to be.
    const width = measureRuns(kept, measure);
    const x =
      m.align === "center" ? m.x + (m.width - width) / 2
      : m.align === "right" ? m.x + m.width - TEXT_PAD - width
      : m.x + TEXT_PAD;
    // Canonical is y-UP: the box top is `m.y + m.height`, the block starts
    // `top` below it, and the baseline is `REVU_BASELINE_DROP_EM` further down.
    const y = m.y + m.height - top - fs * REVU_BASELINE_DROP_EM;
    let at = x;
    const runs: TextRun[] = kept.map((r) => {
      const w = measure(r.text, r.style);
      const rx = at;
      at += w;
      return { text: r.text, x: rx, width: w, style: r.style };
    });
    out.push({ text, x, y, width, fontSize: fs, runs });
  });
  return out;
}

/** How far the drawn glyphs reach past each edge of the author's box. All four
 *  are ≥ 0; every zero means "the text fits on that side". */
export interface TextInkOverflow {
  left: number;
  bottom: number;
  right: number;
  top: number;
}

export const NO_OVERFLOW: TextInkOverflow = { left: 0, bottom: 0, right: 0, top: 0 };

/**
 * How far a text block's ink escapes the box it is measured against.
 *
 * ⚠ **Measured against arbitrary bounds, not the text box.** For a Text markup
 * the two are the same, but a CALLOUT's bounds already enclose its leader and
 * frame, so ink that escapes the text box may sit comfortably inside them.
 * Asking the wrong question there inflates an annotation around nothing.
 *
 * ⚠⚠ **The DESCENDER is counted, and leaving it out is the subtle version of
 * the same bug.** A baseline inside the box still hangs `g`, `y` and `p` below
 * it, so a box sized to the last baseline clips the tails off the final line —
 * which reads as a font problem rather than a box problem. `0.25 em` is
 * Helvetica's own descent, rounded up.
 *
 * ⚠ Horizontal overflow is real too, and comes from a single word longer than
 * the box: `wrapText` never breaks inside a word, so it emits one over-wide
 * line rather than hyphenating.
 */
export function inkOverflowPast(
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  lines: readonly TextLine[],
  fontSize: number,
): TextInkOverflow {
  if (!lines.length) return NO_OVERFLOW;
  let left = 0, bottom = 0, right = 0, top = 0;
  for (const l of lines) {
    // ⚠ The LINE's own size, not the box's — a line carrying a 24 pt run hangs
    // its descender further and reaches higher than the box's 12 pt would say,
    // and a box sized off the box figure clips it. `?? fontSize` is for a
    // hand-built `TextLine` in a test rather than for anything this module
    // produces.
    const fs = l.fontSize ?? fontSize;
    const descent = fs * 0.25;
    left = Math.max(left, bounds.minX - l.x);
    right = Math.max(right, l.x + l.width - bounds.maxX);
    bottom = Math.max(bottom, bounds.minY - (l.y - descent));
    top = Math.max(top, l.y + fs - bounds.maxY);
  }
  return {
    left: Math.max(0, left), bottom: Math.max(0, bottom),
    right: Math.max(0, right), top: Math.max(0, top),
  };
}

/** True when nothing escaped — the common case, and worth not paying for. */
export function fits(o: TextInkOverflow): boolean {
  return !o.left && !o.bottom && !o.right && !o.top;
}
