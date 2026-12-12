import { docRegistry } from "../documents/registry";
import { rasterizeSheets, STITCH_RASTER_SCALE } from "../pages/stitchRaster";
import { resolvePageEntry, resolvePageLabel } from "../../state/pageModelStore";
import { blankSheetCanvas, encodeBytes, sheetFileName, type RasterMime } from "./rasterEncode";

/**
 * Export pages as images (Feature_list.md F13, `Menu ▸ File ▸ Export ▸ Image`).
 *
 * ⚠ **One file per sheet, not one file for the document.** A raster format has
 * no notion of pages, so "export 12 pages as PNG" is twelve files — and the
 * caller has to be told that before it picks a save target, not after.
 *
 * ⚠⚠ **Rendered through `rasterizeSheets`, the same off-screen path Copy Page
 * to Snapshot and the composed view use.** Not the on-screen canvases: those are
 * only as detailed as the current zoom and hold nothing that is scrolled out of
 * view, so an export driven from them would silently depend on where the user
 * happened to be looking. See `pages/pageSnapshot.ts` for the same reasoning.
 */

export interface RasterExportOptions {
  /** PNG or JPEG. ⚠ TIFF is not encodable in a browser canvas — `rasterEncode`. */
  mime: RasterMime;
  /** Device px per PDF point. Higher is sharper and much larger. */
  scale?: number;
  /** JPEG quality 0-1. Ignored for PNG. */
  quality?: number;
  /** §330's rule: a snapshot carries the markups unless asked not to. */
  includeMarkups?: boolean;
  /** Base name for the files, usually the document's. */
  baseName?: string;
  /** Source page labels, so files are named by SHEET rather than by index. */
  sourceLabels?: readonly (string | null)[] | null;
}

export interface ExportedFile {
  name: string;
  bytes: Uint8Array;
  /** The logical page it came from, so a caller can report per-sheet. */
  page: number;
}

export interface RasterExportResult {
  files: ExportedFile[];
  /**
   * Pages that produced nothing, with why.
   *
   * ⚠⚠ **Never silently dropped.** A blank inserted sheet and a page whose
   * source failed to render both yield no bytes, and those need different
   * answers from the user — the same rule `batch/cropNote` follows, and the
   * reason `page.setup` returns its refusals rather than counting them.
   */
  skipped: { page: number; reason: string }[];
}

/**
 * Render `pages` (logical indices) to image bytes, one file each.
 *
 * ⚠ A BLANK inserted sheet is exported as white paper at its own size rather
 * than skipped: it is a page of the document, and a user exporting "all pages"
 * who gets 11 files for 12 sheets has to work out which one is missing.
 */
export async function exportPagesAsImages(
  docId: string,
  pages: readonly number[],
  opts: RasterExportOptions,
): Promise<RasterExportResult> {
  const scale = opts.scale ?? STITCH_RASTER_SCALE;
  const includeMarkups = opts.includeMarkups ?? true;
  const ext = opts.mime === "image/jpeg" ? "jpg" : "png";
  const base = opts.baseName ?? "document";

  const files: ExportedFile[] = [];
  const skipped: { page: number; reason: string }[] = [];
  // ⚠ Sorted and deduplicated: a range like "3,1-2,3" must not write a file twice.
  const idx = [...new Set(pages)].sort((a, b) => a - b);
  if (!idx.length) return { files, skipped };

  const rasters = await rasterizeSheets(docId, idx, { includeMarkups, scale });
  const rt = docRegistry.get(docId);

  for (const page of idx) {
    const label = resolvePageLabel(docId, page, opts.sourceLabels ?? rt?.pageLabels);
    const name = sheetFileName(base, label, ext);
    const raster = rasters.get(page);

    if (raster) {
      const bytes = await encodeBytes(raster.bitmap, raster.widthPx, raster.heightPx, opts.mime, opts.quality);
      if (bytes) files.push({ name, bytes, page });
      else skipped.push({ page, reason: "the browser could not encode that image" });
      continue;
    }

    // No raster: either a synthesized blank sheet, or a render that failed.
    const entry = resolvePageEntry(docId, page);
    if (entry?.blank) {
      const canvas = blankSheetCanvas(entry.blank.width, entry.blank.height, scale);
      if (!canvas) {
        skipped.push({ page, reason: "no canvas context" });
        continue;
      }
      const bytes = await encodeBytes(canvas, canvas.width, canvas.height, opts.mime, opts.quality);
      if (bytes) files.push({ name, bytes, page });
      else skipped.push({ page, reason: "the browser could not encode that image" });
      continue;
    }
    skipped.push({ page, reason: "the page could not be rendered" });
  }

  return { files, skipped };
}

/**
 * One sentence about what an export did.
 *
 * ⚠⚠ A refusal and a no-op must not read the same — `batch/cropNote`'s rule.
 * "0 files" is true when no page was asked for and true when every page failed.
 */
export function describeRasterExport(r: RasterExportResult): string {
  const parts: string[] = [];
  if (r.files.length) parts.push(`${r.files.length} image${r.files.length === 1 ? "" : "s"}`);
  if (r.skipped.length) parts.push(`${r.skipped.length} skipped`);
  return parts.length ? parts.join(", ") : "nothing to export";
}
