import type { Matchline } from "../pages/stitch";
import type { StitchRegion } from "../pages/stitchDoc";
import { matchlineStyle, stitchOverlayMarkups } from "../pages/stitchStyle";
import { pdfToScreen, type ViewportState } from "../viewport/ViewportTransform";
import { drawMarkup } from "./MarkupRenderer";

/**
 * Draw a page's stitching regions and matchlines ON THE SHEET.
 *
 * ⛔⛔ **Nothing did this until 2026-10-02.** `Viewport.tsx` never read the stitching store:
 * a region you had just dragged, and a matchline you had just drawn, showed up as a row in
 * the panel and an outline in the panel's own preview — and nowhere on the drawing. The
 * audit that day recorded "their appearance is not configurable"; there was no appearance
 * to configure. `engine/pages/stitchStyle.ts` has the rest.
 *
 * ⚠ Drawn through `drawMarkup`, with ephemeral markups — one renderer for a dash, a hatch,
 * an opacity and the width-0 rule, whether the thing is a rectangle or a region.
 * ⚠⚠ **Canvas only, like Space zones, and for their reason**: a region is an instruction
 * for building a view, in this app's own vocabulary. Baked into an issued PDF it would be a
 * blue wash over the drawing that no other reader can interpret or turn off.
 * ⚠ Returns how many items were painted. A caller that draws nothing and reports nothing
 * is how this stayed invisible; the tests assert on the number.
 */
export interface StitchOverlayOptions {
  /** Screen-space y for the page's coordinate flip (the layer's source height). */
  pageHeight: number;
  /** Draw each matchline's NAME beside it. Off for a thumbnail-sized view. */
  labels?: boolean;
}

export function drawStitchOverlay(
  ctx: CanvasRenderingContext2D,
  doc: { regions: readonly StitchRegion[]; matchlines: readonly Matchline[] },
  page: number,
  vp: ViewportState,
  opts: StitchOverlayOptions,
): number {
  const items = stitchOverlayMarkups(doc, page);
  if (!items.length) return 0;
  ctx.save();
  for (const m of items) drawMarkup(ctx, m, vp, opts.pageHeight);
  if (opts.labels !== false) {
    for (const ml of doc.matchlines) {
      if (ml.page !== page) continue;
      const s = matchlineStyle(ml);
      // ⚠ The name goes with the LINE: a matchline switched off (width or opacity 0) has
      // no label either, or a name would float over the sheet attached to nothing.
      if (s.strokeWidth === 0 || s.strokeOpacity === 0) continue;
      const a = pdfToScreen(vp, opts.pageHeight, ml.a.x, ml.a.y);
      const b = pdfToScreen(vp, opts.pageHeight, ml.b.x, ml.b.y);
      ctx.globalAlpha = Math.max(0.6, s.strokeOpacity);
      ctx.fillStyle = s.strokeColor;
      ctx.font = "11px sans-serif";
      ctx.fillText(ml.name, (a.x + b.x) / 2 + 6, (a.y + b.y) / 2 - 6);
    }
  }
  ctx.restore();
  return items.length;
}
