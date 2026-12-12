import type { CountStyle, Point } from "../scene/markup";

/**
 * The five styled count markers, as geometry — **one definition, both paths.**
 *
 * ⚠⚠ **Why this module exists.** `exportPdf.ts`'s flatten path drew
 * `page.drawCircle(…)` for EVERY count and never read `countStyle` at all, so a
 * takeoff of checkmarks, crosses, squares, stars or triangles **flattened to a
 * field of identical dots**. The shape IS the tally — that is the whole point of
 * a styled count — so this was not a cosmetic loss: two different counts became
 * indistinguishable in the saved file. Found 2026-08-19 while giving
 * `zoomInvariance.test.ts` a sample for the branch.
 *
 * ⚠ The obvious repair was to copy the five shapes into the bake. This repo has
 * paid for that four times — `arrowHead.ts`'s header (*"ONE FUNCTION, SIX CALL
 * SITES ... with three DIFFERENT floors"*), the dimension terminators, the cloud
 * radius and the flag caption, the last two on the same day as this. **A shape
 * written out twice is a shape that will differ.** So the geometry lives here
 * and both paths consume it.
 *
 * ⚠⚠ **The points are Y-DOWN**, which is the canvas's convention AND
 * `drawSvgPath`'s — pdf-lib's path coordinates run down from their anchor, as
 * `exportPdf.ts` notes in two places. That is the one reason no flip is needed
 * anywhere, and it is worth stating because `cloudPolyline` next door DOES need
 * one: it is shared between two spaces that disagree, and this is shared between
 * two that happen to agree.
 *
 * ⚠ Transcribed from the canvas's existing numbers verbatim rather than
 * re-derived, so the screen cannot move by a rounding while a "shared" module
 * lands.
 */

/** One stroked subpath of a glyph: offsets from the marker centre, y-DOWN. */
export interface GlyphSubpath {
  points: Point[];
  /** Close the path back to its first point (square, triangle, star). */
  closed: boolean;
}

/**
 * The glyph's subpaths for a marker of radius `r`.
 *
 * ⚠⚠ **THE INHERITED CLAIM WAS "every style is sized to fit the same circle",
 * AND IT IS FALSE.** Measured at `r = 10`, the furthest point of each style:
 *
 * ```
 *   checkmark 11.011   triangle 10.000   cross 9.899   square 9.899   star 9.500
 * ```
 *
 * The checkmark reaches **10% OUTSIDE `r`**, and the spread across the five is
 * 16%. The sentence came from the canvas's original comment and nobody had put a
 * number to it.
 *
 * ⚠ **Not changed** — only the claim. Re-proportioning the glyphs would move
 * every count in every existing document to make a docstring true, which is the
 * wrong way round; and the looseness has never been reported as a problem.
 * `export/countStyleBake.test.ts` pins the measured reaches so the spread cannot
 * widen without somebody deciding to widen it.
 */
export function countGlyphSubpaths(style: Exclude<CountStyle, "dot">, r: number): GlyphSubpath[] {
  switch (style) {
    case "checkmark":
      return [{ closed: false, points: [
        { x: -r * 0.8, y: 0 },
        { x: -r * 0.2, y: r * 0.65 },
        { x: r * 0.85, y: -r * 0.7 },
      ] }];
    // ⚠ TWO subpaths. A cross drawn as one polyline adds a stroke up the middle.
    case "cross":
      return [
        { closed: false, points: [{ x: -r * 0.7, y: -r * 0.7 }, { x: r * 0.7, y: r * 0.7 }] },
        { closed: false, points: [{ x: r * 0.7, y: -r * 0.7 }, { x: -r * 0.7, y: r * 0.7 }] },
      ];
    case "square":
      return [{ closed: true, points: [
        { x: -r * 0.7, y: -r * 0.7 },
        { x: r * 0.7, y: -r * 0.7 },
        { x: r * 0.7, y: r * 0.7 },
        { x: -r * 0.7, y: r * 0.7 },
      ] }];
    case "triangle":
      return [{ closed: true, points: [
        { x: 0, y: -r * 0.85 },
        { x: r * 0.8, y: r * 0.6 },
        { x: -r * 0.8, y: r * 0.6 },
      ] }];
    case "star": {
      const spikes = 5;
      const points: Point[] = [];
      for (let i = 0; i < spikes * 2; i++) {
        const rad = i % 2 ? r * 0.42 : r * 0.95;
        const t = (Math.PI / spikes) * i - Math.PI / 2;
        points.push({ x: Math.cos(t) * rad, y: Math.sin(t) * rad });
      }
      return [{ closed: true, points }];
    }
  }
}

/**
 * The glyph's stroke width in the caller's own units.
 *
 * ⚠ Shared for the same reason the shapes are. The canvas multiplies the result
 * by the zoom; the bake uses it as points. ⚠ NOT the disc's contrast ring, which
 * is a separate 1.5 three lines away in `MarkupRenderer` and is deliberately
 * device-space — the bake draws no ring, so it never becomes ink.
 */
export function countGlyphWidth(strokeWidth: number): number {
  return Math.max(1.5, strokeWidth);
}

/** The subpaths as an SVG path string — what `page.drawSvgPath` takes. */
export function countGlyphSvgPath(style: Exclude<CountStyle, "dot">, r: number): string {
  return countGlyphSubpaths(style, r)
    .map((sp) => sp.points.map((p, i) => `${i ? "L" : "M"} ${p.x} ${p.y}`).join(" ") + (sp.closed ? " Z" : ""))
    .join(" ");
}
