/** An axis-aligned text box in canonical coordinates (min-corner + size). */
export interface TextBoxGeom {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The subset of a text markup this module needs to place its box. */
export interface TextBoxSubject extends TextBoxGeom {
  /** See `TextMarkup.vAlign` — "middle" marks an imported stamp's FRAME. */
  vAlign?: "top" | "middle";
}

/**
 * Where a text markup's box goes after its content changed.
 *
 * ## The defect this closes
 *
 * The owner reported that some stamps and tools moved a text box when something was added to it, and confirmed it was **a stamp /
 * symbol with a label**. It is neither the symbol markup nor the renderer: a
 * Revu **tool-chest stamp imports as a GROUP** — the glyph plus a `text` markup
 * for its label — and `import/pdfAnnotImport.ts` marks that label
 * `align: "center"` + `vAlign: "middle"` precisely because *"Revu composes it
 * centred in a box that FRAMES it"*.
 *
 * ⚠⚠ **Measured on `BB_test.pdf`, real Revu output.** Every grouped label
 * in it arrives framed and centred, and **none carries `autoSize`**:
 *
 * | label | frame (canonical pt) | font |
 * |---|---|---|
 * | `"1"` (a bubble) | 36.0 × 34.0 | 12 |
 * | `"A101"` | 11.0 × 17.8 | 15 |
 * | `"XX"` | 18.0 × 14.0 | 10.4 |
 * | `"test revision comment"` | 137.0 × 85.1 | 12 |
 *
 * The commit path then did three things to such a box, none of them wanted:
 *
 * 1. `autoSize = m.autoSize ?? true` — **absent defaulted to TRUE**, so the box
 *    was re-fitted to its text. A 36 × 34 bubble frame became whatever `"1"`
 *    measures (≈ 14 pt tall). The frame is the stamp's geometry, not the text's
 *    shrink-wrap.
 * 2. The re-anchor kept the box's **TOP-LEFT** fixed. For a box whose content is
 *    drawn from its CENTRE (`vAlign: "middle"` + `align: "center"`), a change of
 *    height moves the centre by half the delta and a change of width moves it
 *    sideways — so the digit drifts down-and-right out of its bubble as you type.
 * 3. The editor's minimum display width (`Math.max(80, …)`) was written back as
 *    the box width, so an 11 pt-wide `"A101"` frame widened to 80 pt on the
 *    first edit **even with no text change at all**.
 *
 * ## The rule
 *
 * A text markup carrying `vAlign: "middle"` **is** an imported stamp's frame —
 * nothing else sets that field, there is no UI for it — so editing its content
 * must not move or resize it. Its box is returned untouched and the renderer
 * re-centres the text inside it (`MarkupRenderer` already does, which is why
 * only the box needed fixing).
 *
 * Every other text markup keeps today's behaviour exactly: the **top edge** is
 * the fixed reference and the box grows downward, which is what a paragraph
 * should do.
 *
 * ⚠ A framed label whose text outgrows its frame **overflows rather than
 * resizing** — deliberately, and it is what Revu does with a fixed stamp box.
 * The box can still be resized with its grips; it just is not resized *by
 * typing*.
 */
export function placeEditedTextBox(
  old: TextBoxSubject,
  measured: { width: number; height: number },
  opts: { fit: boolean },
): TextBoxGeom {
  const kept = { x: old.x, y: old.y, width: old.width, height: old.height };
  // A framed, centre-composed label: the frame is geometry, not a text fit.
  if (old.vAlign === "middle") return kept;
  // A KEPT-SIZE box (click-dragged, fit-to-text off) is the size the user drew.
  // Editing its text changes neither its size nor, therefore, its position.
  //
  // ⚠ This also closes defect 3 above on ordinary text. The old commit read the
  // width back out of the EDITOR (`editor.widthPx / scale`), and the editor
  // floors its display width at 80 px so a narrow box stays usable to type in —
  // so any kept-size box narrower than 80 pt silently widened to 80 pt on every
  // edit. The height never had this problem because it was already carried
  // separately (`editor.boxHeight`); the width simply lacked its counterpart,
  // and that asymmetry WAS the bug. Taking both from the markup removes the
  // editor's display concerns from the geometry entirely.
  if (!opts.fit) return kept;
  // Fit-to-text: the TOP edge is fixed and the box extends downward. In
  // canonical (y-up) coordinates that means the min-corner drops as it grows.
  return {
    x: old.x,
    y: old.y + old.height - measured.height,
    width: measured.width,
    height: measured.height,
  };
}
