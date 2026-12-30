import type { VisualHit } from "../search/visualSearch";
import type { AutoCountCropAttachment } from "./autoCountProposal";

/**
 * Crop a rectangular region from a rendered PDF page canvas (canonical PDF
 * points converted via `pageWidthPt` / `pageHeightPt`) into a compact PNG data URL
 * for vision-assisted auto-count verification.
 */
export function cropCanvasRegionDataUrl(
  canvas: HTMLCanvasElement,
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  pageWidthPt: number,
  pageHeightPt: number,
  opts: { padPt?: number; maxEdgePx?: number } = {},
): string | null {
  if (!canvas.width || !canvas.height || pageWidthPt <= 0 || pageHeightPt <= 0) {
    return null;
  }
  const pad = opts.padPt ?? 6;
  const maxEdge = opts.maxEdgePx ?? 160;
  const sx = canvas.width / pageWidthPt;
  const sy = canvas.height / pageHeightPt;

  const x0 = Math.max(0, (bounds.minX - pad) * sx);
  const x1 = Math.min(canvas.width, (bounds.maxX + pad) * sx);
  // Canonical PDF space is Y-up; canvas space is Y-down.
  const y0 = Math.max(0, (pageHeightPt - (bounds.maxY + pad)) * sy);
  const y1 = Math.min(canvas.height, (pageHeightPt - (bounds.minY - pad)) * sy);
  const sw = x1 - x0;
  const sh = y1 - y0;
  if (sw < 2 || sh < 2) return null;

  const scale = Math.min(1, maxEdge / Math.max(sw, sh));
  const dw = Math.max(16, Math.round(sw * scale));
  const dh = Math.max(16, Math.round(sh * scale));

  const out = document.createElement("canvas");
  out.width = dw;
  out.height = dh;
  const ctx = out.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, dw, dh);
  ctx.drawImage(canvas, x0, y0, sw, sh, 0, 0, dw, dh);
  return out.toDataURL("image/png");
}

/**
 * Build crop attachments for a set of borderline visual hits using an already
 * rendered page canvas map. Hits on unrendered pages are cleanly skipped.
 */
export function buildAutoCountCropsFromCanvases(
  hits: readonly VisualHit[],
  canvasForPage: (page: number) => { canvas: HTMLCanvasElement; widthPt: number; heightPt: number } | null,
  maxCrops = 12,
): AutoCountCropAttachment[] {
  const out: AutoCountCropAttachment[] = [];
  for (const h of hits) {
    if (out.length >= maxCrops) break;
    const entry = canvasForPage(h.page);
    if (!entry) continue;
    const url = cropCanvasRegionDataUrl(entry.canvas, h.bounds, entry.widthPt, entry.heightPt);
    if (!url) continue;
    out.push({
      hitId: h.id,
      page: h.page,
      score: h.score,
      dataUrl: url,
      mediaType: "image/png",
    });
  }
  return out;
}
