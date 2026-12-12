import type { RenderedPage } from "./PdfRenderer";

/**
 * Synthesized blank sheet raster (an inserted blank page has no source PDF page).
 * White fill in canonical page-point dimensions; `renderScale` device-px/point so
 * it stays crisp like a real page raster. Consumed by the Viewport + Pages panel
 * exactly like a {@link RenderedPage} from the renderer.
 */
export function makeBlankPage(width: number, height: number, renderScale = 1): RenderedPage {
  const scale = Math.max(0.1, renderScale);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(width * scale));
  canvas.height = Math.max(1, Math.ceil(height * scale));
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  return { bitmap: canvas, width, height, renderScale: scale };
}

/** A blank-page thumbnail Blob (white PNG) for the Pages panel cache. */
export function makeBlankThumb(width: number, height: number, targetWidthPx: number): Promise<Blob> {
  const scale = width > 0 ? targetWidthPx / width : 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(width * scale));
  canvas.height = Math.max(1, Math.ceil(height * scale));
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("blank thumb toBlob failed"))), "image/png"),
  );
}
