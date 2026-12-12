/**
 * Encoding a rendered sheet to image bytes — the ONE owner.
 *
 * ⚠ `pages/pageSnapshot.ts` had its own private `toPng` for Copy Page to
 * Snapshot, and Export as Image needs the same operation with a different MIME
 * and a quality. Two copies of "draw a `CanvasImageSource` onto a canvas of the
 * stated size over white, then encode" is rule 7's shape — the second one is
 * where the white-paper fill goes missing and a transparent PNG pastes as a
 * black rectangle. `pageSnapshot` delegates here.
 */

/** What a browser canvas can actually encode. */
export type RasterMime = "image/png" | "image/jpeg";

/**
 * ⚠⚠ **TIFF IS NOT HERE, AND THAT IS DELIBERATE.** The Menu Bar's stub read
 * *"Image (PNG / JPEG / TIFF)…"*, but `HTMLCanvasElement.toBlob` encodes PNG,
 * JPEG and WebP and nothing else — there is no TIFF encoder in the browser and
 * none bundled. Offering TIFF and silently writing a PNG is `docs/TODO.md`'s F11
 * defect; offering it and failing at save time is worse. The menu item names the
 * formats it can produce, and `docs/TODO.md` F13 records what TIFF would cost
 * (a bundled encoder, ~200 KB, for a format Revu writes mainly for scanners).
 */
export const RASTER_FORMATS: readonly { mime: RasterMime; ext: string; label: string }[] = [
  { mime: "image/png", ext: "png", label: "PNG — lossless, large" },
  { mime: "image/jpeg", ext: "jpg", label: "JPEG — smaller, lossy" },
];

/**
 * Draw `bitmap` onto a canvas of exactly `widthPx × heightPx` and encode it.
 *
 * ⚠ **White first, always.** The sheet raster paints its own paper, but a source
 * that drew nothing would otherwise encode as a TRANSPARENT PNG — which most
 * applications paste as a black rectangle. JPEG has no alpha at all and would
 * come out black outright.
 *
 * ⚠ `widthPx`/`heightPx` are passed rather than read off the bitmap:
 * `CanvasImageSource` is a union and some members carry no numeric size (see
 * `PageRaster`'s own note).
 */
export function drawToCanvas(
  bitmap: CanvasImageSource,
  widthPx: number,
  heightPx: number,
): HTMLCanvasElement | null {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(widthPx));
  canvas.height = Math.max(1, Math.round(heightPx));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/**
 * A blank sheet as white paper, at `widthPt × heightPt` scaled by `scale`.
 *
 * ⚠ An inserted blank page has no source to rasterize, so `rasterizeSheets`
 * skips it — and "no raster" then means both "blank sheet" and "render failed",
 * which need different answers. Both `pageSnapshot` and `exportRaster` hit that
 * fork; this is the one place that answers the first half of it.
 */
export function blankSheetCanvas(widthPt: number, heightPt: number, scale: number): HTMLCanvasElement | null {
  const w = Math.max(1, Math.round(widthPt * scale));
  const h = Math.max(1, Math.round(heightPt * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  return canvas;
}

/** A rendered sheet as a data URL (the clipboard's shape). */
export function encodeDataUrl(
  bitmap: CanvasImageSource,
  widthPx: number,
  heightPx: number,
  mime: RasterMime = "image/png",
  quality?: number,
): string | null {
  const canvas = drawToCanvas(bitmap, widthPx, heightPx);
  return canvas ? canvas.toDataURL(mime, quality) : null;
}

/**
 * A rendered sheet as file bytes.
 *
 * ⚠ Through `toBlob`, not `toDataURL` + base64-decode: the data-URL round trip
 * costs a third more memory at exactly the size where it hurts, and an ARCH E
 * sheet at 2× is tens of megabytes before encoding.
 */
export async function encodeBytes(
  bitmap: CanvasImageSource,
  widthPx: number,
  heightPx: number,
  mime: RasterMime = "image/png",
  quality?: number,
): Promise<Uint8Array | null> {
  const canvas = drawToCanvas(bitmap, widthPx, heightPx);
  if (!canvas) return null;
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality));
  if (!blob) return null;
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * A filename for one exported sheet.
 *
 * ⚠ Uses the page's LABEL when it has one, so a drawing set exports as
 * `bid-set-A-101.png` rather than `bid-set-page-7.png` — the sheet number is what
 * an estimator files by, and it is the whole reason `page.setLabels` exists.
 * ⚠ Sanitised: a label like `A-101 / DETAIL` is a path separator on every OS.
 */
export function sheetFileName(base: string, label: string, ext: string): string {
  const safeBase = base.replace(/\.[a-z0-9]+$/i, "").replace(/[/\\:*?"<>|]/g, "-").trim() || "document";
  const safeLabel = String(label).replace(/[/\\:*?"<>|]/g, "-").trim() || "page";
  return `${safeBase}-${safeLabel}.${ext}`;
}
