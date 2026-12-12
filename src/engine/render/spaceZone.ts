import type { Space } from "../spaces/spaces";
import { pdfToScreen, type ViewportState } from "../viewport/ViewportTransform";

/**
 * Paint a Space's zone on the sheet — **defect 25**.
 *
 * ⚠⚠ **`Space.color` was stored, paletted, persisted to the `.amed`,
 * round-tripped through the exported PDF, and read by NOTHING.** ✅ Measured on
 * the ink: the drawn zone's box held white paper, the red markup, and not one
 * pixel of `#2e9e4f`. Its docstring said *"Fill used to shade the zone on the
 * sheet"*; its palette was commented *"distinguishable when several rooms sit
 * side by side"*. **A field with a palette and a docstring is not a rendered
 * thing** — the exporter took `spaces` only to resolve hyperlinks that target
 * one by name.
 *
 * ⚠ §137 is the whole spec entry — *"spaces (visual rooms/zones for
 * auto-tagging markups)"* — so this was never a spec gap to close; it was dead
 * weight to delete or build. **The owner ruled BUILD, 2026-08-14.**
 *
 * ⚠⚠ **Canvas only. It is deliberately NOT baked into the export**, and that is
 * the same question §1255 was stuck on for two sessions. A Space is this repo's
 * own concept: nothing outside this app can interpret one, so shading it into an
 * issued PDF would put a green wash over a drawing for readers who have no way
 * to know what it means or turn it off. §1255 went the other way for the exact
 * opposite reason — its stamp exists precisely to inform someone reading the
 * PDF elsewhere.
 *
 * ⚠ Drawn UNDER the markups (first call in the markup layer), at
 * {@link ZONE_FILL_ALPHA}. A zone that obscures the drawing under it turns a
 * takeoff aid into something a user has to switch off to work, which is how a
 * feature ends up unused and then deleted as dead weight a second time.
 */

/** Fill opacity for a zone. ⚠ Low on purpose — see the note above. */
export const ZONE_FILL_ALPHA = 0.12;
/** The boundary is drawn firmer than the fill so a zone reads as a zone. */
export const ZONE_STROKE_ALPHA = 0.55;

export interface SpaceZoneOptions {
  /** Screen-space y for the page's coordinate flip (the layer's source height). */
  pageHeight: number;
  /** Draw the name at the zone's first vertex. Off for a thumbnail-sized view. */
  labels?: boolean;
}

/**
 * Draw every Space on `page`, in the same page→screen space the markup layer
 * uses, in list order (later spaces sit over earlier ones, as the panel lists
 * them).
 *
 * ⚠ Returns the number of zones actually painted. A caller that draws nothing
 * and reports nothing is exactly how this field stayed invisible for eleven
 * sessions, and the tests assert on it.
 */
export function drawSpaceZones(
  ctx: CanvasRenderingContext2D,
  spaces: readonly Space[],
  page: number,
  vp: ViewportState,
  opts: SpaceZoneOptions,
): number {
  const mine = spaces.filter((s) => s.page === page && s.points.length >= 3);
  if (!mine.length) return 0;
  ctx.save();
  let drawn = 0;
  for (const s of mine) {
    const pts = s.points.map((p) => pdfToScreen(vp, opts.pageHeight, p.x, p.y));
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();
    ctx.globalAlpha = ZONE_FILL_ALPHA;
    ctx.fillStyle = s.color;
    ctx.fill();
    ctx.globalAlpha = ZONE_STROKE_ALPHA;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    if (opts.labels !== false) {
      // Top-left of the zone, not the first vertex: a polygon drawn clockwise
      // from the bottom-right would otherwise label itself off in a corner.
      const x = Math.min(...pts.map((p) => p.x));
      const y = Math.min(...pts.map((p) => p.y));
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = s.color;
      ctx.font = "11px sans-serif";
      ctx.fillText(s.name, x + 4, y + 13);
    }
    drawn++;
  }
  ctx.restore();
  return drawn;
}
