import type { SignatureAppearanceTemplate } from "../settings/schema";
import type { SignAppearancePayload } from "../../ipc/commands";

export type GraphicLayout = SignatureAppearanceTemplate["graphicLayout"];

export interface AppearanceDraft {
  name: string;
  graphicId: string;
  graphicLayout: GraphicLayout;
  showName: boolean;
  showDate: boolean;
  showReason: boolean;
  showLocation: boolean;
  showLabels: boolean;
  showBorder: boolean;
}

export const DEFAULT_APPEARANCE: AppearanceDraft = {
  name: "Standard Signature",
  graphicId: "",
  graphicLayout: "left",
  showName: true,
  showDate: true,
  showReason: true,
  showLocation: true,
  showLabels: true,
  showBorder: true,
};

export function templateToDraft(t: SignatureAppearanceTemplate | null | undefined): AppearanceDraft {
  if (!t) return { ...DEFAULT_APPEARANCE };
  return {
    name: t.name,
    graphicId: t.graphicId,
    graphicLayout: t.graphicLayout,
    showName: t.showName,
    showDate: t.showDate,
    showReason: t.showReason,
    showLocation: t.showLocation,
    showLabels: t.showLabels,
    showBorder: t.showBorder,
  };
}

export function formatDisplayDate(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`
  );
}

export function appearanceLines(opts: {
  draft: AppearanceDraft;
  signerName: string;
  dateText: string;
  reason: string;
  location: string;
}): Array<{ bold: boolean; text: string }> {
  const { draft, signerName, dateText, reason, location } = opts;
  const out: Array<{ bold: boolean; text: string }> = [];
  if (draft.showName && signerName.trim()) {
    out.push({ bold: true, text: signerName.trim() });
  }
  if (draft.showDate && dateText.trim()) {
    out.push({
      bold: false,
      text: draft.showLabels ? `Date: ${dateText.trim()}` : dateText.trim(),
    });
  }
  if (draft.showReason && reason.trim()) {
    out.push({
      bold: false,
      text: draft.showLabels ? `Reason: ${reason.trim()}` : reason.trim(),
    });
  }
  if (draft.showLocation && location.trim()) {
    out.push({
      bold: false,
      text: draft.showLabels ? `Location: ${location.trim()}` : location.trim(),
    });
  }
  return out;
}

export function computeAppearanceRegions(opts: {
  width: number;
  height: number;
  hasGraphic: boolean;
  hasText: boolean;
  layout: GraphicLayout;
}): {
  imgBox: { x: number; y: number; w: number; h: number } | null;
  textBox: { x: number; y: number; w: number; h: number } | null;
} {
  const { width, height, hasGraphic, hasText, layout } = opts;
  const pad = Math.min(8, Math.max(2.5, Math.min(width, height) * 0.06));
  const ix = pad;
  const iy = pad;
  const iw = Math.max(4, width - pad * 2);
  const ih = Math.max(4, height - pad * 2);
  const full = { x: ix, y: iy, w: iw, h: ih };

  if (hasGraphic && (!hasText || layout === "only")) {
    return { imgBox: full, textBox: null };
  }
  if (hasGraphic && hasText && layout === "background") {
    return { imgBox: full, textBox: full };
  }
  if (hasGraphic && hasText && layout === "top") {
    const gh = ih * 0.5;
    const gap = Math.max(2, ih * 0.06);
    const th = Math.max(4, ih - gh - gap);
    return {
      imgBox: { x: ix, y: iy, w: iw, h: gh },
      textBox: { x: ix, y: iy + gh + gap, w: iw, h: th },
    };
  }
  if (hasGraphic && hasText) {
    const gw = iw * 0.42;
    const gap = Math.max(3, iw * 0.04);
    const tw = Math.max(10, iw - gw - gap);
    return {
      imgBox: { x: ix, y: iy, w: gw, h: ih },
      textBox: { x: ix + gw + gap, y: iy, w: tw, h: ih },
    };
  }
  if (hasText) {
    return { imgBox: null, textBox: full };
  }
  return { imgBox: null, textBox: null };
}

function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(out);
}

export interface RasterizedGraphic {
  width: number;
  height: number;
  rgbBase64: string;
  alphaBase64?: string;
}

/**
 * Decode a PNG/data-URL graphic on a bounded offscreen canvas and extract raw
 * sRGB + optional alpha planes for direct embedding as a PDF Image XObject.
 */
export async function rasterizeGraphicForPdf(
  dataUrl: string,
  maxW = 200,
  maxH = 100,
): Promise<RasterizedGraphic | null> {
  if (!dataUrl || typeof document === "undefined") return null;
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("signature graphic could not be loaded"));
    img.src = dataUrl;
  });
  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  if (!natW || !natH) return null;

  const scale = Math.min(1, maxW / natW, maxH / natH);
  const width = Math.max(1, Math.round(natW * scale));
  const height = Math.max(1, Math.round(natH * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);

  const px = width * height;
  const rgb = new Uint8Array(px * 3);
  const alpha = new Uint8Array(px);
  let hasTransparency = false;
  for (let i = 0; i < px; i++) {
    const o = i * 4;
    const a = data[o + 3] ?? 255;
    // Un-premultiply? Browser ImageData is non-premultiplied RGBA; composite faint
    // dark strokes onto white RGB where alpha > 0? Keeping raw RGB + alpha SMask
    // preserves edge anti-aliasing over any PDF background cleanly.
    rgb[i * 3] = data[o] ?? 0;
    rgb[i * 3 + 1] = data[o + 1] ?? 0;
    rgb[i * 3 + 2] = data[o + 2] ?? 0;
    alpha[i] = a;
    if (a < 255) hasTransparency = true;
  }
  return {
    width,
    height,
    rgbBase64: bytesToBase64(rgb),
    ...(hasTransparency ? { alphaBase64: bytesToBase64(alpha) } : {}),
  };
}

export async function buildSignAppearancePayload(opts: {
  page: number;
  rect: [number, number, number, number];
  draft: AppearanceDraft;
  graphicDataUrl?: string;
}): Promise<SignAppearancePayload> {
  const { page, rect, draft, graphicDataUrl } = opts;
  const raster = graphicDataUrl ? await rasterizeGraphicForPdf(graphicDataUrl) : null;
  return {
    page,
    rect,
    showName: draft.showName,
    showDate: draft.showDate,
    showReason: draft.showReason,
    showLocation: draft.showLocation,
    showLabels: draft.showLabels,
    showBorder: draft.showBorder,
    graphicLayout: draft.graphicLayout,
    ...(raster
      ? {
          graphicWidth: raster.width,
          graphicHeight: raster.height,
          graphicRgbBase64: raster.rgbBase64,
          graphicAlphaBase64: raster.alphaBase64,
        }
      : {}),
  };
}

/**
 * Compute bounded live-preview canvas dimensions matching the target box's
 * aspect ratio so square seals or tall stamps preview proportionally.
 */
export function previewCanvasSize(boxW: number, boxH: number): { width: number; height: number } {
  if (!(boxW > 1 && boxH > 1)) return { width: 360, height: 112 };
  const maxW = 360;
  const maxH = 180;
  const scale = Math.min(maxW / boxW, maxH / boxH);
  return {
    width: Math.max(140, Math.min(maxW, Math.round(boxW * scale))),
    height: Math.max(72, Math.min(maxH, Math.round(boxH * scale))),
  };
}

/**
 * Render a live preview on a 2D canvas matching `pdf/sign.rs`'s `/AP /N` layout.
 */
export function drawAppearancePreview(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  opts: {
    draft: AppearanceDraft;
    signerName: string;
    dateText: string;
    reason: string;
    location: string;
    graphicImg?: HTMLImageElement | null;
  },
): void {
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);

  if (opts.draft.showBorder) {
    ctx.strokeStyle = "#385780";
    ctx.lineWidth = 1;
    ctx.strokeRect(1.5, 1.5, Math.max(1, width - 3), Math.max(1, height - 3));
  }

  const lines = appearanceLines({
    draft: opts.draft,
    signerName: opts.signerName || "Signer Name",
    dateText: opts.dateText,
    reason: opts.reason,
    location: opts.location,
  });

  const img = opts.graphicImg && opts.graphicImg.complete && opts.graphicImg.naturalWidth > 0 ? opts.graphicImg : null;
  const regions = computeAppearanceRegions({
    width,
    height,
    hasGraphic: !!img,
    hasText: lines.length > 0,
    layout: opts.draft.graphicLayout,
  });

  if (regions.imgBox && img) {
    const b = regions.imgBox;
    const scale = Math.min(b.w / img.naturalWidth, b.h / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    const dx = b.x + (b.w - dw) * 0.5;
    const dy = b.y + (b.h - dh) * 0.5;
    ctx.save();
    if (opts.draft.graphicLayout === "background") ctx.globalAlpha = 0.25;
    ctx.drawImage(img, dx, dy, dw, dh);
    ctx.restore();
  }

  if (regions.textBox && lines.length > 0) {
    const t = regions.textBox;
    const maxChars = Math.max(1, ...lines.map((l) => l.text.length));
    const baseFs = Math.max(7, Math.min(14, t.h / (lines.length * 1.28), t.w / (maxChars * 0.52)));
    const lineH = baseFs * 1.26;
    const totalH = lineH * lines.length;
    let y = t.y + Math.max(0, (t.h - totalH) * 0.5) + baseFs * 0.85;

    ctx.fillStyle = "#192333";
    ctx.textBaseline = "alphabetic";
    for (const line of lines) {
      const fs = line.bold ? Math.min(15, baseFs * 1.1) : baseFs;
      ctx.font = `${line.bold ? "700" : "400"} ${fs.toFixed(1)}px system-ui, sans-serif`;
      let shown = line.text;
      while (shown.length > 4 && ctx.measureText(shown).width > t.w) {
        shown = shown.slice(0, -2) + "…";
      }
      ctx.fillText(shown, t.x, y, t.w);
      y += lineH;
    }
  }
}
