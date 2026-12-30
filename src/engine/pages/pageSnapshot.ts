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

export interface CropPixelRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  outW: number;
  outH: number;
}

/**
 * Convert a canonical PDF Y-up rectangle into a top-down pixel crop box,
 * clamping to the raster bounds and downscaling so the longest side is at most
 * `maxDim` px.
 */
export function computeCropPixelRect(
  rect: { minX: number; minY: number; maxX: number; maxY: number },
  widthPx: number,
  heightPx: number,
  scale: number,
  maxDim = 1536,
): CropPixelRect | null {
  if (
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx) ||
    !Number.isFinite(scale) ||
    widthPx <= 0 ||
    heightPx <= 0 ||
    scale <= 0
  ) {
    return null;
  }
  const heightPt = heightPx / scale;
  const rMinX = Math.min(rect.minX, rect.maxX);
  const rMaxX = Math.max(rect.minX, rect.maxX);
  const rMinY = Math.min(rect.minY, rect.maxY);
  const rMaxY = Math.max(rect.minY, rect.maxY);

  const clampX = (v: number) => Math.max(0, Math.min(widthPx, v));
  const clampY = (v: number) => Math.max(0, Math.min(heightPx, v));
  const sx = clampX(Math.floor(rMinX * scale));
  const ex = clampX(Math.ceil(rMaxX * scale));
  const sy = clampY(Math.floor((heightPt - rMaxY) * scale));
  const ey = clampY(Math.ceil((heightPt - rMinY) * scale));
  const sw = ex - sx;
  const sh = ey - sy;
  if (sw < 2 || sh < 2) return null;

  const cap = Math.max(64, maxDim);
  const ratio = Math.min(1, cap / Math.max(sw, sh));
  const outW = Math.max(1, Math.round(sw * ratio));
  const outH = Math.max(1, Math.round(sh * ratio));
  return { sx, sy, sw, sh, outW, outH };
}

/**
 * Render a high-DPI rectangular crop of a logical page as a PNG data URL
 * (canonical Y-up PDF points). Ideal for sending dense legends, wall types,
 * or schedules to AI without losing sharpness to full-sheet downscaling.
 */
export async function pageRegionSnapshotDataUrl(
  docId: string,
  page: number,
  rect: { minX: number; minY: number; maxX: number; maxY: number },
  opts: { includeMarkups?: boolean; scale?: number; maxDim?: number } = {},
): Promise<string | null> {
  const scale = opts.scale ?? 2.5;
  const includeMarkups = opts.includeMarkups ?? true;
  const maxDim = opts.maxDim ?? 1536;

  let source: CanvasImageSource | null = null;
  let widthPx = 0;
  let heightPx = 0;
  let effScale = scale;

  const rasters = await rasterizeSheets(docId, [page], { includeMarkups, scale });
  const raster = rasters.get(page);
  if (raster) {
    source = raster.bitmap;
    widthPx = raster.widthPx;
    heightPx = raster.heightPx;
    effScale = raster.scale;
  } else {
    const entry = resolvePageEntry(docId, page);
    if (!entry?.blank) return null;
    const canvas = blankSheetCanvas(entry.blank.width, entry.blank.height, scale);
    if (!canvas) return null;
    source = canvas;
    widthPx = canvas.width;
    heightPx = canvas.height;
    effScale = scale;
  }

  const crop = computeCropPixelRect(rect, widthPx, heightPx, effScale, maxDim);
  if (!crop || !source) return null;
  const out = document.createElement("canvas");
  out.width = crop.outW;
  out.height = crop.outH;
  const ctx = out.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, crop.outW, crop.outH);
  ctx.drawImage(
    source,
    crop.sx,
    crop.sy,
    crop.sw,
    crop.sh,
    0,
    0,
    crop.outW,
    crop.outH,
  );
  return out.toDataURL("image/png");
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
