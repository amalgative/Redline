/**
 * How long an arrowhead is, in canonical points, for a given stroke width.
 *
 * ⚠⚠ ONE FUNCTION, SIX CALL SITES — three in `exportPdf.ts` (arrow, dimension
 * terminator, callout leader) and three in `MarkupRenderer.ts`. They carried the
 * formula separately, with three DIFFERENT floors (6 in the bake, 7 and 8 on the
 * canvas), so what you saw was never quite what was written. That is the
 * canvas-vs-bake divergence family `tools/bake-audit` exists to hunt; this
 * retires one instance of it by construction.
 *
 * ⚠⚠ THE RATIO IS REVU'S, MEASURED FROM ITS OWN APPEARANCE STREAMS.
 * `export/arrowHeadRevu.test.ts` measured `BB_test.pdf`: Revu's head is
 * **7.8 × the line width**, at a 30° half-angle. Ours was `max(6, sw × 3)` —
 * about 2.6× short at every real line width, and, because of the floor,
 * *longer* than Revu's on a hairline. The two happened to agree near 1 pt, which
 * is why it never looked obviously wrong.
 *
 * ⚠ NO FLOOR, deliberately. The old one existed to keep a hairline's head
 * visible, but it is what made a hairline disagree with Revu in the other
 * direction — and a floor applied in SCREEN pixels on the canvas (as two of the
 * three sites did) cannot agree with a floor applied in POINTS in the bake at
 * any zoom but one. Revu applies none.
 */
export const REVU_ARROW_HEAD_RATIO = 7.8;

/** Arrowhead length in canonical points for a stroke of `strokeWidth` points. */
export function arrowHeadLength(strokeWidth: number): number {
  return strokeWidth * REVU_ARROW_HEAD_RATIO;
}

/* ── the other two terminators ────────────────────────────────────────────── */

/**
 * A dimension line does not always end in an arrow. `length` carries
 * `tickStyle` (tick · dot · none) and `lengthdim` carries `dimEnd` (arrow ·
 * tick · dot · tick+arrow · tick+dash · none), and both are live dropdowns in
 * `PropertiesBar`.
 *
 * ⚠⚠ **THE BAKE READ NEITHER.** `tools/bake-audit` reports them as
 * `length tickStyle` and `lengthdim dimEnd`; a length measurement lost its end
 * ticks entirely in the saved file — at DEFAULT settings, not only when the
 * style was changed — and a dimension came out with arrows whatever terminator
 * you picked, including `none`. Both defects predate the arrowhead work and
 * were missed once by trusting the audit's "converged" table over its output.
 *
 * ⚠ THE RATIOS ARE NOT INVENTED. `lengthdim`'s canvas case already drew its
 * tick and slash at `head × 0.7`, and the `arrow` markup's dot arrowhead at
 * `head × 0.4`; both are lifted here rather than chosen. At a 1 pt stroke that
 * puts the tick's half-length at 5.46 pt against the 5 SCREEN PIXELS
 * `drawEndTick` used, and the dot at 3.12 pt against its 3 — so at zoom 1 and a
 * default stroke almost nothing moves on screen, and at every other zoom the
 * two paths now agree instead of drifting apart.
 *
 * ⚠ Screen pixels were the whole problem. A tick fixed at 5 px is a different
 * distance on the sheet at every zoom, so no constant written into the bake
 * could match it at more than one. This is the same defect the three arrowhead
 * floors were, and it is fixed the same way: canonical points, one definition,
 * both paths.
 */
export const DIM_TICK_RATIO = 0.7;

/** Dot radius as a fraction of the head — the `arrow` markup's own convention. */
export const DIM_DOT_RATIO = 0.4;

/** Half-length of a dimension end tick, in canonical points. The tick is drawn
 *  from `−half` to `+half` about the point, so its full length is twice this. */
export function dimTickHalfLength(strokeWidth: number): number {
  return arrowHeadLength(strokeWidth) * DIM_TICK_RATIO;
}

/** Radius of a dimension end dot, in canonical points. */
export function dimDotRadius(strokeWidth: number): number {
  return arrowHeadLength(strokeWidth) * DIM_DOT_RATIO;
}

/**
 * The 45° architectural SLASH, as a fraction of the head — **measured from
 * Revu**, unlike the two ratios above.
 *
 * ⚠⚠ `BB_test.pdf` page 1 carries a `/LineDimension` with
 * `/LE [/ClosedArrow /Slash]`, and its appearance stream draws the slash as
 * `(605.3484, 414.2376) → (600.8484, 409.7376) → (596.3484, 405.2376)` at
 * `/BS /W 1`. That is **±4.5 pt on each axis** about the dimension line's end —
 * and 4.5 is exactly `arrowHeadLength(1) × tan 30°`, the arrowhead's own
 * half-width. So Revu sizes the slash from the same geometry as the head:
 * half-length `head × tan30° × √2`, i.e. **0.8165 × head**.
 *
 * ⚠ It was 0.7 — `DIM_TICK_RATIO`, borrowed from our own canvas code — so our
 * slash was **14 % short**. The two are now separate constants because only one
 * of them is measured; folding the tick into this number would spread a real
 * measurement onto a shape nothing has measured.
 *
 * ⚠ Scales with stroke width BY CONSTRUCTION, since it is derived from
 * `arrowHeadLength`, which the fixture confirms at 7.8× on four separate
 * annotations. That is why this one needs no assumption and the witness
 * overshoot below does.
 */
export const DIM_SLASH_RATIO = Math.SQRT2 * Math.tan(Math.PI / 6);

/** Half-length of a dimension end slash, in canonical points. */
export function dimSlashHalfLength(strokeWidth: number): number {
  return arrowHeadLength(strokeWidth) * DIM_SLASH_RATIO;
}

/**
 * How far a dimension's EXTENSION (witness) line runs past the dimension line,
 * as a multiple of the stroke width.
 *
 * ⚠⚠ **Measured, but at one stroke width only.** Revu's two arrow-terminated
 * dimensions in `BB_test.pdf` both draw a 12.0 pt witness line at a 10.0 pt
 * offset, at `/BS /W 1` — an overshoot of exactly **2.0 pt**. Ours ran from the
 * measured point to the dimension line and stopped, with no overshoot at all,
 * so a dimension had no extension-line tails.
 *
 * ⚠⚠ **The scaling is an INFERENCE, not a measurement.** The fixture contains
 * no dimension at any other `/BS /W`, so nothing here distinguishes "2 pt fixed"
 * from "2 × W". It is written as a multiple of the stroke width because every
 * other Revu dimension constant this repo has measured scales that way — the
 * head at 7.8×, the slash at 4.5× per axis — and a lone fixed pt value beside
 * them would be the odd one out. **At W = 1 the two readings are identical**, so
 * this choice is invisible on the fixture that produced it; it shows up only on
 * a heavy line, where it is a one-character change if it turns out wrong.
 */
export const DIM_WITNESS_OVERSHOOT_RATIO = 2;

/** How far the witness line runs past the dimension line, in canonical points. */
export function dimWitnessOvershoot(strokeWidth: number): number {
  return strokeWidth * DIM_WITNESS_OVERSHOOT_RATIO;
}
