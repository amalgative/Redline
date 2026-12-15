import {
  isEmptyHeaderFooter,
  slotsForPage,
  type HeaderCtx,
  type HeaderFooterConfig,
} from "../headers/headers";
import { pdfToScreen, type ViewportState } from "../viewport/ViewportTransform";
import {
  appliesToPage as watermarkAppliesToPage,
  isEmptyWatermark,
  type WatermarkConfig,
} from "../watermark/watermark";
import { smartInvertColor } from "./smartInvert";

/** Clip the canvas context to the sheet rectangle `[0..pageWidth] × [0..pageHeight]`. */
function clipSheet(
  ctx: CanvasRenderingContext2D,
  vp: ViewportState,
  pageWidth: number,
  pageHeight: number,
): void {
  const tl = pdfToScreen(vp, pageHeight, 0, pageHeight);
  const br = pdfToScreen(vp, pageHeight, pageWidth, 0);
  ctx.beginPath();
  ctx.rect(
    Math.min(tl.x, br.x),
    Math.min(tl.y, br.y),
    Math.abs(br.x - tl.x),
    Math.abs(br.y - tl.y),
  );
  ctx.clip();
}

/**
 * Draw configured headers and footers onto the live viewport canvas in the
 * page's displayed frame (`pageWidth` × `pageHeight`).
 */
export function drawHeaderFooterCanvas(
  ctx: CanvasRenderingContext2D,
  cfg: HeaderFooterConfig | null | undefined,
  headerCtx: HeaderCtx,
  vp: ViewportState,
  pageWidth: number,
  pageHeight: number,
  opts?: { invert?: boolean },
): void {
  if (isEmptyHeaderFooter(cfg)) return;
  const slots = slotsForPage(cfg!, headerCtx);
  if (!slots.length) return;

  const fontPx = cfg!.fontSize * vp.scale;
  if (fontPx < 0.5) return;

  ctx.save();
  clipSheet(ctx, vp, pageWidth, pageHeight);
  ctx.font = `${fontPx}px Helvetica, Arial, sans-serif`;
  ctx.fillStyle = opts?.invert ? smartInvertColor(cfg!.color) : cfg!.color;

  for (const s of slots) {
    const canX =
      s.slot === "left"
        ? cfg!.margin
        : s.slot === "right"
          ? pageWidth - cfg!.margin
          : pageWidth / 2;
    const canY = s.band === "header" ? pageHeight - cfg!.margin : cfg!.margin;
    const pt = pdfToScreen(vp, pageHeight, canX, canY);
    ctx.textAlign = s.slot === "left" ? "left" : s.slot === "right" ? "right" : "center";
    ctx.textBaseline = s.band === "header" ? "top" : "alphabetic";
    ctx.fillText(s.text, pt.x, pt.y);
  }
  ctx.restore();
}

/**
 * Draw a configured watermark onto the live viewport canvas in the page's
 * displayed frame (`pageWidth` × `pageHeight`).
 */
export function drawWatermarkCanvas(
  ctx: CanvasRenderingContext2D,
  cfg: WatermarkConfig | null | undefined,
  pageIndex: number,
  vp: ViewportState,
  pageWidth: number,
  pageHeight: number,
  opts?: { invert?: boolean },
): void {
  if (isEmptyWatermark(cfg) || !watermarkAppliesToPage(cfg!, pageIndex)) return;
  const text = cfg!.text.trim();
  if (!text) return;

  const fontPx = cfg!.fontSize * vp.scale;
  if (fontPx < 0.5) return;

  const center = pdfToScreen(vp, pageHeight, pageWidth / 2, pageHeight / 2);

  ctx.save();
  clipSheet(ctx, vp, pageWidth, pageHeight);
  ctx.translate(center.x, center.y);
  if (cfg!.rotation) ctx.rotate((-cfg!.rotation * Math.PI) / 180);
  ctx.globalAlpha = Math.max(0, Math.min(1, cfg!.opacity));
  ctx.font = `${fontPx}px Helvetica, Arial, sans-serif`;
  ctx.fillStyle = opts?.invert ? smartInvertColor(cfg!.color) : cfg!.color;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 0, 0);
  ctx.restore();
}
