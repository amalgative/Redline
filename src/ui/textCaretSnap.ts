/**
 * Where a text drag (Text Select, Highlight, Select Redact) is anchored and
 * extended — decided by GEOMETRY, never by the text layer's DOM order.
 *
 * ## ⚠⚠⚠ THE DEFECT THIS EXISTS FOR — measured 2026-09-27
 *
 * Highlight dragged over "GENERAL NOTES" on a plotted ARCH D sheet (Draft's
 * plotter, `amalgative.com/tools/redline-hero/A-101 Ground Floor Plan.pdf`)
 * marked text in the TITLE BLOCK — "CANAL BRANCH LIBRARY" for the owner, "Library,
 * community room a…" and a spray of 68 unrelated runs in the probe's first drags.
 *
 * ▶ Not a coordinate transform. pdf.js placed every span correctly (the
 * heading's span sat exactly over its glyphs; `getTextContent` agreed with the
 * content stream), no run was duplicated, and no run is rotated. The CTM IS
 * non-identity here — every run is `1 0 0 1 x y cm` around an IDENTITY `Tm` —
 * and pdf.js handles it; checked, not assumed.
 *
 * ▶ The cause is what a caret API returns BETWEEN runs. Over the layer's
 * background, `caretPositionFromPoint` / `caretRangeFromPoint` answer with the
 * layer DIV and a CHILD OFFSET — and the browser picks that offset from the
 * layer's IN-FLOW content, which is pdf.js's `<br>` end-of-line markers stacked
 * as 13 px line boxes from the top of the layer. The spans are absolutely
 * positioned and play no part. So the answer is "the 13th child", chosen by how
 * far down the layer the pointer is, and the 13th child can be any run on the
 * sheet. Measured at 36 % on that sheet: 1.5 pt under the heading's baseline
 * resolved to child 13, which is the title block.
 *
 * ▶ Why THIS PDF: every run the plotter writes ends in `T*`, so pdf.js marks
 * 103 of its 207 runs `hasEOL` and the layer carries 103 `<br>`s — 1,339 px of
 * line boxes over a 1,728 px sheet, so almost every gap on the page maps to
 * SOME run. Every committed fixture has two text runs and one `<br>`.
 * And at a fitted ARCH D sheet a 10 pt heading is 3.6 px tall on screen, so a
 * drag "over" it very often starts or ends in the gap.
 *
 * ⚠ `Viewport.tsx`'s own note said the DIV answer was harmless ("the selection
 * keeps extending there too"). It kept extending — to the wrong place.
 *
 * ## The rule
 *
 * A caret the browser placed INSIDE a run's text is kept only if that run is
 * the NEAREST one to the pointer. Anything else — the layer DIV, or a text
 * caret in some other run — is replaced by the nearest run BY DISTANCE, or
 * refused if no run is within reach. Refusing is
 * safe: the drag keeps the extent it already had.
 *
 * Pure: rects in, decision out. `Viewport.tsx` owns the DOM half.
 */

/** A run's on-screen box, client px. */
export interface RunRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * The floor of the reach, in SCREEN px. A heading 3.6 px tall on a fitted ARCH
 * D sheet must still be reachable by a pointer that is a few px off it —
 * aiming at text that small is how the defect was met.
 */
export const MIN_REACH_PX = 8;

/** Two distances this close are the same distance — sub-pixel layout noise. */
const TIE_PX = 0.5;

/** Distance from a point to a rect, 0 inside it. */
export function distToRect(r: RunRect, x: number, y: number): number {
  const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
  const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
  return Math.hypot(dx, dy);
}

/**
 * How far from a run a pointer may be and still mean it: one line of the run's
 * own height, never less than `MIN_REACH_PX`. Scales with zoom, because the
 * rect does.
 */
export function reachOf(r: RunRect, minPx = MIN_REACH_PX): number {
  return Math.max(minPx, r.bottom - r.top);
}

export type CaretDecision =
  /** Keep the browser's caret — it is in the run nearest the pointer. */
  | { kind: "browser" }
  /**
   * Use run `index`. Ask the caret API again at (`x`, `y`) — a point clamped
   * INSIDE that run — and if even that misses the run's text, fall back to its
   * `side`.
   */
  | { kind: "snap"; index: number; x: number; y: number; side: "start" | "end" }
  /** No run is near: there is no text here to anchor or extend to. */
  | { kind: "none" };

/**
 * Decide where the caret for a pointer at (`x`, `y`) belongs.
 *
 * @param rects every run on the layer under the pointer, in any order
 * @param browserRun the index into `rects` of the run whose TEXT the browser's
 *   caret landed in, or `null` when it landed anywhere else (the layer DIV)
 */
export function decideCaret(
  rects: readonly RunRect[],
  browserRun: number | null,
  x: number,
  y: number,
  minPx = MIN_REACH_PX,
): CaretDecision {
  let best = -1;
  let bestD = Infinity;
  let bestDy = Infinity;
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (!(r.right > r.left) || !(r.bottom > r.top)) continue; // an empty run is no target
    const d = distToRect(r, x, y);
    if (d > reachOf(r, minPx)) continue;
    // ⚠ Ties go to the run on the pointer's LINE: at equal distance, the one
    // it is vertically nearer is the one the user is reading along.
    const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    if (d < bestD || (d === bestD && dy < bestDy)) {
      best = i;
      bestD = d;
      bestDy = dy;
    }
  }
  if (best < 0) return { kind: "none" };
  /**
   * The browser's run is kept only if it is ALSO the nearest (to within
   * `TIE_PX`). "Within reach" alone would let a run 7 px away beat one 1 px
   * away just because the browser named it first — the same kind of
   * non-positional answer this module exists to overrule.
   * ⚠ A version of the probe once blamed this line for a mark on the note line
   * under the heading. It was the PROBE: `d.pageBox()` mis-mapped by ~1 px and
   * aimed at a point measured 2.25 px from the note line and 2.40 px from the
   * heading, so marking the note line was the correct answer.
   */
  if (browserRun != null && rects[browserRun]) {
    if (distToRect(rects[browserRun], x, y) <= bestD + TIE_PX) return { kind: "browser" };
  }
  const r = rects[best];
  // Clamp INSIDE the run (half a px in), on its vertical centre line.
  const cx = Math.min(Math.max(x, r.left + 0.5), r.right - 0.5);
  const cy = (r.top + r.bottom) / 2;
  return { kind: "snap", index: best, x: cx, y: cy, side: x <= (r.left + r.right) / 2 ? "start" : "end" };
}
