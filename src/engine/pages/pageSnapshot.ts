import { resolvePageEntry } from "../../state/pageModelStore";
import { rasterizeSheets, STITCH_RASTER_SCALE } from "./stitchRaster";
import { blankSheetCanvas, encodeDataUrl } from "../export/rasterEncode";

/**
 * Copy Page to Snapshot (Feature_list.md §1879).
 *
 * §330 defines what a Snapshot IS in this app: *"Copies content (and markups …)
 * from the PDF to the clipboard, from which it can be pasted into a Snapshot
 * markup or another program."* So this is a page-scoped form of the Capture
 * tool, not a Snapshot **View** — §1634's flag/link action that zooms to a
 * rectangle. ⚠ The word means both things in the spec and both are built here;
 * `engine/flags/flags.ts` owns the other one.
 *
 * ⚠⚠ **Deliberately NOT `Viewport.captureRegion`, and that is the whole design
 * decision.** That function composites the on-screen raster/wash/markup canvases,
 * which is exactly right for the Capture tool — the user drags a rectangle over
 * what they can see. For a PAGE it is wrong twice over: the result is only as
 * detailed as the current zoom (a page at Fit gives a thumbnail-resolution
 * snapshot), and anything scrolled outside the viewport is **not in those
 * canvases at all**, so a snapshot taken while zoomed in would come back
 * cropped to the visible sliver with no indication anything was missing.
 *
 * `rasterizeSheets` renders off-screen from the source at a fixed scale and can
 * draw the markups into the sheet, so the answer does not depend on where the
 * user happened to be looking. It is the same path the composed/stitched view
 * uses, which is the point — one owner for "rasterize a sheet with its ink".
 */

/** Device px per PDF point for a page snapshot — the composed view's scale. */
export const SNAPSHOT_SCALE = STITCH_RASTER_SCALE;

/**
 * Render one logical page to a PNG data URL.
 *
 * `includeMarkups` is §330's *Include Markups in Snapshots*; `false` is §336's
 * Snapshot Content (the PDF content only).
 *
 * Returns null when the page cannot be rendered at all — the caller reports it
 * rather than putting a blank image on the clipboard, which would look like the
 * page itself was empty.
 */
export async function pageSnapshotDataUrl(
  docId: string,
  page: number,
  opts: { includeMarkups?: boolean; scale?: number } = {},
): Promise<string | null> {
  const scale = opts.scale ?? SNAPSHOT_SCALE;
  const includeMarkups = opts.includeMarkups ?? true;

  /**
   * ⚠ A blank sheet has no source to rasterize, so `rasterizeSheets` skips it
   * and would hand back an empty map — indistinguishable here from a render
   * that failed. An inserted blank page IS white paper, and copying it should
   * put white paper on the clipboard, so it is drawn directly at its own size.
   * ⚠ Its markups are drawn by the same path below only if there is one, which
   * there is not — so they are drawn here too. A blank page is a page people
   * draw on; that is what it is for.
   */
  const entry = resolvePageEntry(docId, page);
  if (entry?.blank) {
    const rasters = await rasterizeSheets(docId, [page], { includeMarkups, scale });
    const only = rasters.get(page);
    if (only) return toPng(only.bitmap, only.widthPx, only.heightPx);
    const canvas = blankSheetCanvas(entry.blank.width, entry.blank.height, scale);
    return canvas ? canvas.toDataURL("image/png") : null;
  }

  const rasters = await rasterizeSheets(docId, [page], { includeMarkups, scale });
  const raster = rasters.get(page);
  if (!raster) return null;
  return toPng(raster.bitmap, raster.widthPx, raster.heightPx);
}

/**
 * A `PageRaster`'s bitmap as a PNG data URL.
 *
 * ⚠⚠ **Delegates to `export/rasterEncode` — this used to be its own copy.**
 * Export as Image needs the same operation with a different MIME, and two
 * copies of "draw onto a canvas of the stated size over WHITE, then encode" is
 * rule 7's shape: the second one is where the white fill goes missing and a
 * transparent PNG pastes as a black rectangle. One owner.
 */
function toPng(bitmap: CanvasImageSource, widthPx: number, heightPx: number): string | null {
  return encodeDataUrl(bitmap, widthPx, heightPx, "image/png");
}
