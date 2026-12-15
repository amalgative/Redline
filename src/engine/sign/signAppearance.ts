import type { SignatureAppearanceTemplate } from "../settings/schema";
import type { SignAppearancePayload } from "../../ipc/commands";

export type GraphicLayout = SignatureAppearanceTemplate["graphicLayout"];

export interface AppearanceDraft {
  name: string;
  graphicId: string;
  graphicLayout: GraphicLayout;
  showName: boolean;
  showDn: boolean;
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
  showDn: true,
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
    showDn: t.showDn ?? true,
    showDate: t.showDate,
    showReason: t.showReason,
    showLocation: t.showLocation,
    showLabels: t.showLabels,
    showBorder: t.showBorder,
  };
}

export function formatDisplayDate(d: Date = new Date(), opts?: { utc?: boolean }): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  if (opts?.utc) {
    return (
      `${d.getUTCFullYear()}.${pad(d.getUTCMonth() + 1)}.${pad(d.getUTCDate())} ` +
      `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}+00'00'`
    );
  }
  const offsetMin = -d.getTimezoneOffset();
  const absMin = Math.abs(offsetMin);
  const tz =
    offsetMin === 0
      ? "+00'00'"
      : `${offsetMin >= 0 ? "+" : "-"}${pad(Math.floor(absMin / 60))}'${pad(absMin % 60)}'`;
  return (
    `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${tz}`
  );
}

export function appearanceLines(opts: {
  draft: AppearanceDraft;
  signerName: string;
  dn?: string;
  dateText: string;
  reason: string;
  location: string;
}): Array<{ bold: boolean; text: string }> {
  const { draft, signerName, dn, dateText, reason, location } = opts;
  const out: Array<{ bold: boolean; text: string }> = [];
  if (draft.showName && signerName.trim()) {
    out.push({ bold: true, text: signerName.trim() });
  }
  if (draft.showDn && dn?.trim()) {
    out.push({
      bold: false,
      text: draft.showLabels ? `DN: ${dn.trim()}` : dn.trim(),
    });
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

export interface DigitalSignatureLayout {
  leftNameBox: { x: number; y: number; w: number; h: number } | null;
  dividerX: number | null;
  imgBox: { x: number; y: number; w: number; h: number } | null;
  textBox: { x: number; y: number; w: number; h: number } | null;
  lines: Array<{ bold: boolean; text: string }>;
}

/**
 * Compute Adobe/Bluebeam-style two-column Digital ID layout when no custom
 * image graphic is active and both the signer name and at least one metadata
 * line (date/time, reason, location) are shown: large bold Digital ID on the
 * left, `Digitally signed by` + Date/Time + metadata right beside it on the right.
 */
export function buildDigitalSignatureLayout(opts: {
  width: number;
  height: number;
  draft: AppearanceDraft;
  signerName: string;
  dn?: string;
  dateText: string;
  reason: string;
  location: string;
  hasGraphic: boolean;
}): DigitalSignatureLayout {
  const name = opts.signerName.trim();
  const detailLines = appearanceLines({
    draft: { ...opts.draft, showName: false },
    signerName: name,
    dn: opts.dn,
    dateText: opts.dateText,
    reason: opts.reason,
    location: opts.location,
  });

  if (!opts.hasGraphic && opts.draft.showName && name && detailLines.length > 0 && opts.width >= 90) {
    const pad = Math.min(8, Math.max(2.5, Math.min(opts.width, opts.height) * 0.06));
    const ix = pad;
    const iy = pad;
    const iw = Math.max(20, opts.width - pad * 2);
    const ih = Math.max(10, opts.height - pad * 2);
    const gap = Math.max(4, iw * 0.045);
    const leftW = Math.max(16, iw * 0.41);
    const rightW = Math.max(20, iw - leftW - gap);
    const rightLines = opts.draft.showLabels
      ? [{ bold: false, text: `Digitally signed by ${name}` }, ...detailLines]
      : detailLines;
    return {
      leftNameBox: { x: ix, y: iy, w: leftW, h: ih },
      dividerX: ix + leftW + gap * 0.5,
      imgBox: null,
      textBox: { x: ix + leftW + gap, y: iy, w: rightW, h: ih },
      lines: rightLines,
    };
  }

  const lines = appearanceLines({
    draft: opts.draft,
    signerName: name,
    dn: opts.dn,
    dateText: opts.dateText,
    reason: opts.reason,
    location: opts.location,
  });
  const regions = computeAppearanceRegions({
    width: opts.width,
    height: opts.height,
    hasGraphic: opts.hasGraphic,
    hasText: lines.length > 0,
    layout: opts.draft.graphicLayout,
  });
  return {
    leftNameBox: null,
    dividerX: null,
    imgBox: regions.imgBox,
    textBox: regions.textBox,
    lines,
  };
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
    showDn: draft.showDn,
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

function estimateLineWidthEm(text: string, bold: boolean): number {
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (" !',.:;Iijl|".includes(ch)) w += 0.28;
    else if ("()[]frt-/".includes(ch)) w += 0.34;
    else if ("1Jcksvxyz".includes(ch)) w += 0.5;
    else if ("MWmw".includes(ch)) w += 0.83;
    else if ("@%".includes(ch)) w += 0.92;
    else if (ch >= "A" && ch <= "Z") w += 0.69;
    else w += 0.56;
  }
  return Math.max(0.5, bold ? w * 1.07 : w);
}

function wrapTextToWidth(text: string, maxWidth: number, fontSize: number, bold: boolean): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (estimateLineWidthEm(trimmed, bold) * fontSize <= maxWidth) return [trimmed];

  const words = trimmed.split(/\s+/);
  const out: string[] = [];
  let cur = "";
  for (const word of words) {
    if (!cur) {
      if (estimateLineWidthEm(word, bold) * fontSize <= maxWidth) {
        cur = word;
      } else {
        // Hard-break an overlong unbroken token across lines
        let chunk = "";
        for (const ch of word) {
          if (chunk && estimateLineWidthEm(chunk + ch, bold) * fontSize > maxWidth) {
            out.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        cur = chunk;
      }
      continue;
    }
    const candidate = `${cur} ${word}`;
    if (estimateLineWidthEm(candidate, bold) * fontSize <= maxWidth) {
      cur = candidate;
    } else {
      out.push(cur);
      if (estimateLineWidthEm(word, bold) * fontSize <= maxWidth) {
        cur = word;
      } else {
        let chunk = "";
        for (const ch of word) {
          if (chunk && estimateLineWidthEm(chunk + ch, bold) * fontSize > maxWidth) {
            out.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        cur = chunk;
      }
    }
  }
  if (cur) out.push(cur);
  return out;
}

function truncateToWidth(text: string, maxWidth: number, fontSize: number, bold: boolean): string {
  if (estimateLineWidthEm(text, bold) * fontSize <= maxWidth) return text;
  const ellW = estimateLineWidthEm("...", bold) * fontSize;
  if (maxWidth <= ellW) return text.slice(0, 1);
  let out = text;
  while (out.length > 1 && estimateLineWidthEm(out + "...", bold) * fontSize > maxWidth) {
    out = out.slice(0, -1);
  }
  return out + "...";
}

/**
 * Word-wrap appearance lines to fit inside `boxW x boxH`, stepping font size
 * down in 0.5pt increments. Prefer keeping single metadata lines (`Digitally
 * signed by`, `Date:`, `Reason:`, `Location:`) unbroken down to 5.5pt so long
 * `DN:` strings wrap cleanly beside them without orphan words on short lines.
 */
export function fitWrappedAppearanceLines(
  lines: ReadonlyArray<{ bold: boolean; text: string }>,
  boxW: number,
  boxH: number,
  opts?: { maxFs?: number; minFs?: number },
): { fontSize: number; lineHeight: number; lines: Array<{ bold: boolean; text: string }> } {
  const maxFs = opts?.maxFs ?? 11.5;
  const minFs = opts?.minFs ?? 4.5;
  if (lines.length === 0 || boxW <= 2 || boxH <= 2) {
    return { fontSize: minFs, lineHeight: minFs * 1.24, lines: [] };
  }

  const singleLineFloor = Math.max(minFs, 5.5);
  for (let fs = maxFs; fs >= singleLineFloor - 0.001; fs -= 0.5) {
    const actualFs = Math.max(singleLineFloor, fs);
    const wrapped: Array<{ bold: boolean; text: string }> = [];
    let brokeShortLine = false;
    for (const line of lines) {
      const lineFs = line.bold ? Math.min(maxFs + 1.5, actualFs * 1.08) : actualFs;
      const parts = wrapTextToWidth(line.text, boxW, lineFs, line.bold);
      if (parts.length > 1 && !line.text.startsWith("DN: ")) {
        brokeShortLine = true;
        break;
      }
      for (const p of parts) wrapped.push({ bold: line.bold, text: p });
    }
    const lineH = actualFs * 1.24;
    if (!brokeShortLine && wrapped.length * lineH <= boxH + 0.5) {
      return { fontSize: actualFs, lineHeight: lineH, lines: wrapped };
    }
  }

  for (let fs = maxFs; fs >= minFs - 0.001; fs -= 0.5) {
    const actualFs = Math.max(minFs, fs);
    const wrapped: Array<{ bold: boolean; text: string }> = [];
    for (const line of lines) {
      const lineFs = line.bold ? Math.min(maxFs + 1.5, actualFs * 1.08) : actualFs;
      const parts = wrapTextToWidth(line.text, boxW, lineFs, line.bold);
      for (const p of parts) wrapped.push({ bold: line.bold, text: p });
    }
    const lineH = actualFs * 1.24;
    if (wrapped.length * lineH <= boxH + 0.5) {
      return { fontSize: actualFs, lineHeight: lineH, lines: wrapped };
    }
  }

  const lineH = minFs * 1.24;
  const wrapped: Array<{ bold: boolean; text: string }> = [];
  for (const line of lines) {
    const lineFs = line.bold ? Math.min(maxFs + 1.5, minFs * 1.08) : minFs;
    for (const p of wrapTextToWidth(line.text, boxW, lineFs, line.bold)) {
      wrapped.push({ bold: line.bold, text: p });
    }
  }
  const maxRows = Math.max(1, Math.floor(boxH / lineH));
  if (wrapped.length <= maxRows) {
    return { fontSize: minFs, lineHeight: lineH, lines: wrapped };
  }
  const clipped = wrapped.slice(0, maxRows);
  const last = clipped[clipped.length - 1];
  const lastFs = last.bold ? Math.min(maxFs + 1.5, minFs * 1.08) : minFs;
  clipped[clipped.length - 1] = {
    bold: last.bold,
    text: truncateToWidth(last.text.replace(/\.\.\.$/, "") + "...", boxW, lastFs, last.bold),
  };
  return { fontSize: minFs, lineHeight: lineH, lines: clipped };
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

/** Split a Digital ID display name into at most two balanced lines when wider than `boxW`. */
export function splitDisplayNameLines(name: string, maxLines = 2): string[] {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1 || maxLines <= 1) return [name.trim()];
  if (name.trim().length <= 16) return [name.trim()];
  let bestIdx = 1;
  let bestDiff = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(" ");
    const b = words.slice(i).join(" ");
    const diff = Math.abs(a.length - b.length);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return [words.slice(0, bestIdx).join(" "), words.slice(bestIdx).join(" ")];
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
    dn?: string;
    dateText: string;
    reason: string;
    location: string;
    graphicImg?: HTMLImageElement | null;
  },
): void {
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);

  const img = opts.graphicImg && opts.graphicImg.complete && opts.graphicImg.naturalWidth > 0 ? opts.graphicImg : null;
  const layout = buildDigitalSignatureLayout({
    width,
    height,
    draft: opts.draft,
    signerName: opts.signerName || "Signer Name",
    dn: opts.dn,
    dateText: opts.dateText,
    reason: opts.reason,
    location: opts.location,
    hasGraphic: !!img,
  });

  // Subtle Amalgative Redline vector AR emblem behind text (unless custom background graphic)
  if (!(img && opts.draft.graphicLayout === "background")) {
    const wmSize = Math.min(width * 0.85, height * 0.85);
    const s = wmSize / 100;
    const ox = (width - wmSize) * 0.5;
    const oy = (height - wmSize) * 0.5;
    ctx.save();
    ctx.globalAlpha = 0.14;
    // Mirror Y into Y-down canvas coordinates from Y-up 0..100 emblem box
    ctx.save();
    ctx.translate(ox - 6 * s, oy + wmSize);
    ctx.scale(s, -s);
    ctx.fillStyle = "#ef4444";
    ctx.beginPath();
    ctx.rect(54, 23.5, 12, 53);
    ctx.moveTo(66, 76.5);
    ctx.lineTo(78, 76.5);
    ctx.bezierCurveTo(87, 76.5, 94.25, 69.2, 94.25, 60.25);
    ctx.bezierCurveTo(94.25, 51.3, 87, 44, 78, 44);
    ctx.lineTo(66, 44);
    ctx.closePath();
    ctx.moveTo(66, 64.5);
    ctx.lineTo(78, 64.5);
    ctx.bezierCurveTo(80.3, 64.5, 82.25, 62.6, 82.25, 60.25);
    ctx.bezierCurveTo(82.25, 57.9, 80.3, 56, 78, 56);
    ctx.lineTo(66, 56);
    ctx.closePath();
    ctx.fill("evenodd");
    ctx.beginPath();
    ctx.moveTo(65.32, 48);
    ctx.lineTo(77.32, 48);
    ctx.lineTo(94, 23.5);
    ctx.lineTo(82, 23.5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.translate(ox + 6 * s, oy + wmSize);
    ctx.scale(s, -s);
    ctx.fillStyle = "#475569";
    ctx.beginPath();
    ctx.moveTo(6, 23.5);
    ctx.lineTo(54, 76.5);
    ctx.lineTo(54, 23.5);
    ctx.lineTo(42, 23.5);
    ctx.lineTo(42, 45.4);
    ctx.lineTo(22.2, 23.5);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.restore();
  }

  if (opts.draft.showBorder) {
    ctx.strokeStyle = "#385780";
    ctx.lineWidth = 1;
    ctx.strokeRect(1.5, 1.5, Math.max(1, width - 3), Math.max(1, height - 3));
  }

  if (layout.imgBox && img) {
    const b = layout.imgBox;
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

  if (layout.leftNameBox) {
    const lb = layout.leftNameBox;
    const displayLines = splitDisplayNameLines(opts.signerName || "Signer Name");
    const maxChars = Math.max(1, ...displayLines.map((l) => l.length));
    const fs = Math.max(8, Math.min(18, lb.h / (displayLines.length * 1.35), lb.w / (maxChars * 0.58)));
    const lh = fs * 1.22;
    const totalH = lh * displayLines.length;
    let ly = lb.y + Math.max(0, (lb.h - totalH) * 0.5) + fs * 0.85;
    ctx.fillStyle = "#111827";
    ctx.textBaseline = "alphabetic";
    ctx.font = `700 ${fs.toFixed(1)}px system-ui, sans-serif`;
    for (const line of displayLines) {
      let shown = line;
      while (shown.length > 3 && ctx.measureText(shown).width > lb.w) {
        shown = shown.slice(0, -2) + "…";
      }
      ctx.fillText(shown, lb.x, ly, lb.w);
      ly += lh;
    }
  }

  if (layout.dividerX !== null && layout.textBox) {
    ctx.save();
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.moveTo(layout.dividerX, layout.textBox.y + 2);
    ctx.lineTo(layout.dividerX, layout.textBox.y + layout.textBox.h - 2);
    ctx.stroke();
    ctx.restore();
  }

  if (layout.textBox && layout.lines.length > 0) {
    const t = layout.textBox;
    const fitted = fitWrappedAppearanceLines(layout.lines, t.w, t.h, { maxFs: 12.5, minFs: 5.5 });
    const baseFs = fitted.fontSize;
    const lineH = fitted.lineHeight;
    const totalH = lineH * fitted.lines.length;
    let y = t.y + Math.max(0, (t.h - totalH) * 0.5) + baseFs * 0.85;

    ctx.fillStyle = "#192333";
    ctx.textBaseline = "alphabetic";
    for (const line of fitted.lines) {
      const fs = line.bold ? Math.min(14, baseFs * 1.1) : baseFs;
      ctx.font = `${line.bold ? "700" : "400"} ${fs.toFixed(1)}px system-ui, sans-serif`;
      ctx.fillText(line.text, t.x, y, t.w);
      y += lineH;
    }
  }
}
