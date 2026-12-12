import type { LineStyle, MarkupStyle } from "../scene/markup";

/**
 * The dash pattern a markup actually draws — **one definition, both paths.**
 *
 * ⚠⚠ **The five arrays were written out TWICE**: `applyLineDash` in
 * `MarkupRenderer` and `dashArrayFor` in `pdfAnnots`. They agreed, which is what
 * "latent" means — the arrowhead floors, the cloud radius, the flag caption and
 * `TEXT_PAD` were all latent right up until one side moved. Consolidated here
 * before adding anything to them.
 *
 * ⚠⚠ **AND A FOREIGN DASH IS NOW CARRIED VERBATIM.** The importer snaps a file's
 * dash array to the nearest of our five names, and the exporter then wrote OUR
 * array — so a Revu drawing came back with different ink. Measured on
 * `fixtures/BB_dashes.pdf`, all six of Revu's styles changed, and two of them
 * **collapsed onto the same array**:
 *
 * ```
 *   [2,2]      → [1.5,3]         [4,3,2,3]  → [6,3,1.5,3]  ┐ two distinct Revu
 *   [3,3]      → [6,4]           [8,4,4,4]  → [6,3,1.5,3]  ┘ lines, one of ours
 *   [4,4]      → [6,4]           [4,3,16,3] → [12,4,1.5,4]
 * ```
 *
 * That is rule R5 failing — *we must not eat what we can model* — rather than a
 * convention we merely do not share. `dashArray` is the model's way of saying
 * "this is the ink, verbatim", and it costs existing files nothing: absent means
 * behave exactly as before.
 */

/** Our named line styles → the canonical-point dash pattern each draws. */
const NAMED: Readonly<Record<string, readonly number[]>> = Object.freeze({
  dashed: [6, 4],
  dotted: [1.5, 3],
  dashdot: [6, 3, 1.5, 3],
  longdash: [12, 5],
  longdashdot: [12, 4, 1.5, 4],
  // ⚠ Long-short — two DASHES, no dot. See `LineStyle` for why these are our
  // proportions rather than Revu's `[8 4 4 4]`.
  dashdash: [12, 4, 6, 4],
});

/**
 * The pattern a NAMED style draws, in canonical points, or `undefined` for a
 * style that is not dashed (`solid`, `cloud`).
 *
 * ⚠ These are OURS and are deliberately not Revu's. Aligning them re-renders
 * markups already issued in customer files, which is a decision recorded in
 * `dashRevuMeasured.test.ts` and not this module's to take.
 */
export function namedDash(style: LineStyle, dashScale = 1): number[] | undefined {
  const d = NAMED[style];
  return d ? d.map((n) => n * dashScale) : undefined;
}

/**
 * The pattern this markup draws — a carried `dashArray` if it has one, else its
 * named style's.
 *
 * ⚠⚠ **`dashArray` WINS, and that is why setting `lineStyle` must clear it.** A
 * dropdown that changes the style while the carried array keeps drawing would be
 * a control that does nothing, which is this repo's §H7 rule inverted.
 *
 * ⚠ `dashScale` multiplies BOTH. It is the user's own knob, so a foreign dash
 * scales like any other; leaving it out would make the control dead on exactly
 * the markups that came from somewhere else.
 */
export function effectiveDash(
  m: Pick<MarkupStyle, "lineStyle" | "dashScale" | "dashArray">,
): number[] | undefined {
  const s = m.dashScale ?? 1;
  if (m.dashArray?.length && m.dashArray.some((n) => n > 0)) return m.dashArray.map((n) => n * s);
  return namedDash(m.lineStyle, s);
}

/**
 * Is `d` exactly what `style` would have drawn anyway?
 *
 * ⚠ Used on IMPORT to decide whether to carry the array at all. Our own files
 * would otherwise gain a redundant key on every dashed markup — and a key that
 * repeats what the enum already says is one more thing to keep in step.
 */
export function isNamedDash(style: LineStyle, d: readonly number[] | undefined): boolean {
  const named = NAMED[style];
  if (!named || !d) return false;
  return named.length === d.length && named.every((n, i) => Math.abs(n - d[i]) < 0.001);
}
