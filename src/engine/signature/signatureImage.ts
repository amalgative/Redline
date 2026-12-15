/**
 * Making a signature IMAGE — the drawn/typed/imported picture you stamp on a page.
 *
 * ## ⚠⚠ THIS IS NOT A DIGITAL SIGNATURE, AND THE DISTINCTION IS THE PRODUCT'S
 *
 * What this builds is a **picture of a signature**: the Fill-&-Sign gesture, the
 * same thing Preview and Acrobat place. It proves nothing cryptographically and
 * must never be described as if it did. Real signing —
 * `redline.sign.digitalIds` — needs a certificate stack `RELEASE.md` defers as
 * "its own project", and the SIGNATURE FIELDS the Signatures panel already
 * places are a third, separate thing again.
 *
 * ▶ A placed signature is an ordinary `ImageMarkup`: a data-URL `src` in a box.
 * That is deliberate — it round-trips in the markup JSON and bakes into the PDF
 * on export through paths that already exist and are already tested, rather than
 * a private one nobody else exercises.
 */

/** A saved signature: the picture plus its natural size. */
export interface SavedSignature {
  id: string;
  /** What the list calls it — the typed text, or "Drawn"/the file's name. */
  label: string;
  /** Self-contained PNG data URL, so it needs nothing external to render. */
  src: string;
  /** Natural pixel size, for the placed aspect ratio. */
  w: number;
  h: number;
  /** Optional target height in PDF points (used when details lines sit under the mark). */
  placedHeight?: number;
}

export const SIGNATURE_TYPE_STYLES = [
  { id: "script", label: "Script", family: '"Snell Roundhand", "Segoe Script", "Brush Script MT", cursive', style: "normal" },
  { id: "serif", label: "Serif", family: 'Georgia, "Times New Roman", serif', style: "italic" },
  { id: "clean", label: "Print", family: '"Inter", "Segoe UI", system-ui, sans-serif', style: "normal" },
] as const;

export type SignatureTypeStyleId = (typeof SIGNATURE_TYPE_STYLES)[number]["id"];

export const SIGNATURE_INK_COLORS = [
  { label: "Black", value: "#000000" },
  { label: "Blue", value: "#1d4ed8" },
  { label: "Red", value: "#b91c1c" },
] as const;

export interface SignatureDetails {
  name?: string;
  title?: string;
  date?: string;
  reason?: string;
  location?: string;
}

export function localSignatureDate(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatSignatureDetailLines(
  details: SignatureDetails,
): Array<{ bold: boolean; text: string }> {
  const out: Array<{ bold: boolean; text: string }> = [];
  const name = details.name?.trim();
  const title = details.title?.trim();
  const date = details.date?.trim();
  const reason = details.reason?.trim();
  const location = details.location?.trim();
  if (name) out.push({ bold: true, text: name });
  if (title) out.push({ bold: false, text: title });
  if (date) out.push({ bold: false, text: `Date: ${date}` });
  if (reason) out.push({ bold: false, text: `Reason: ${reason}` });
  if (location) out.push({ bold: false, text: `Location: ${location}` });
  return out;
}

/** A stroke, in canvas pixels. One continuous pen-down..pen-up run. */
export type Stroke = { x: number; y: number }[];

/** The tightest box containing every point, padded. `null` when nothing drawn. */
export function strokeBounds(
  strokes: readonly Stroke[],
  pad = 0,
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of strokes) {
    for (const p of s) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

/**
 * A single dot is a legitimate signature mark (a full stop, an i), but it has
 * zero width and height — so a box built from it alone cannot be drawn into.
 *
 * ⚠ Returns the box GROWN to a minimum, rather than refusing: refusing would
 * silently discard a stroke the user made.
 */
export function usableBox(
  b: { minX: number; minY: number; maxX: number; maxY: number },
  min = 1,
): { x: number; y: number; w: number; h: number } {
  const w = Math.max(min, b.maxX - b.minX);
  const h = Math.max(min, b.maxY - b.minY);
  return { x: b.minX, y: b.minY, w, h };
}

/**
 * The size to place a signature at, in canonical points.
 *
 * ⚠⚠ Height-led, not width-led, and that is what makes it feel right. Signatures
 * vary enormously in aspect ratio — a long name is three times the width of a
 * monogram — and sizing by width would place one tiny and the other enormous. A
 * handwritten signature on paper is about 12-18pt tall whatever its length, so
 * the HEIGHT is fixed and the width follows the image's own ratio.
 *
 * ⚠ Clamped, because a near-flat scribble (a single horizontal line) would
 * otherwise compute a width of several thousand points and paper the sheet.
 */
export const SIGNATURE_PLACED_HEIGHT = 24;
export const SIGNATURE_MAX_WIDTH = 320;

export function placedSize(
  w: number,
  h: number,
  targetHeight: number = SIGNATURE_PLACED_HEIGHT,
): { width: number; height: number } {
  const height = targetHeight > 0 ? targetHeight : SIGNATURE_PLACED_HEIGHT;
  if (!(w > 0) || !(h > 0)) return { width: height * 3, height };
  const width = Math.min(SIGNATURE_MAX_WIDTH, height * (w / h));
  // ⚠ A very tall, narrow mark (an initial) must not come out hairline-thin.
  return { width: Math.max(2, width), height };
}

export function signatureBlockPlacedHeight(detailLineCount: number): number {
  if (detailLineCount <= 0) return SIGNATURE_PLACED_HEIGHT;
  return Math.min(84, SIGNATURE_PLACED_HEIGHT + 8 + detailLineCount * 9);
}

export interface SignatureCanvas {
  getContext: (t: "2d") => CanvasRenderingContext2D | null;
  toDataURL: (type?: string) => string;
  width: number;
  height: number;
}

export type SignatureMarkInput =
  | {
      mode: "typed";
      text: string;
      styleId?: SignatureTypeStyleId;
      color?: string;
    }
  | {
      mode: "strokes";
      strokes: readonly Stroke[];
      color?: string;
      lineWidth?: number;
    }
  | {
      mode: "graphic";
      w: number;
      h: number;
      draw: (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) => void;
    };

function paintStrokes(
  ctx: CanvasRenderingContext2D,
  drawn: readonly Stroke[],
  boxX: number,
  boxY: number,
  ox: number,
  oy: number,
  lineWidth: number,
  color: string,
): void {
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = color;
  for (const s of drawn) {
    ctx.beginPath();
    if (s.length === 1) {
      // ⚠ A single point draws nothing as a path — `lineCap: round` only caps a
      // segment that exists. Give it a zero-length line so a dot appears.
      const px = ox + s[0].x - boxX;
      const py = oy + s[0].y - boxY;
      ctx.moveTo(px, py);
      ctx.lineTo(px, py);
    } else {
      ctx.moveTo(ox + s[0].x - boxX, oy + s[0].y - boxY);
      for (let i = 1; i < s.length; i++) {
        ctx.lineTo(ox + s[i].x - boxX, oy + s[i].y - boxY);
      }
    }
    ctx.stroke();
  }
}

/**
 * Draw the Amalgative Redline vector AR emblem centered at `(cx, cy)` as a
 * subtle background watermark behind an e-signature (`viewBox 0 0 100 100`).
 */
function drawRedlineWatermark(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
): void {
  if (!(size > 0)) return;
  ctx.save?.();
  ctx.translate?.(cx - size / 2, cy - size / 2);
  ctx.scale?.(size / 100, size / 100);
  ctx.globalAlpha = 0.14;

  // Inner "R" from redline.svg: outer translate(6,0) + inner translate(-12,0) = (-6,0).
  ctx.save?.();
  ctx.translate?.(-6, 0);
  ctx.fillStyle = "#ef4444";
  ctx.beginPath();
  // Stem
  ctx.moveTo(54, 23.5);
  ctx.lineTo(66, 23.5);
  ctx.lineTo(66, 76.5);
  ctx.lineTo(54, 76.5);
  ctx.closePath();
  // Outer bowl (clockwise)
  ctx.moveTo(66, 23.5);
  ctx.lineTo(78, 23.5);
  ctx.arc(78, 39.75, 16.25, -Math.PI / 2, Math.PI / 2, false);
  ctx.lineTo(66, 56);
  ctx.closePath();
  // Inner bowl hole (counterclockwise so both nonzero & evenodd punch it cleanly)
  ctx.moveTo(66, 44);
  ctx.lineTo(78, 44);
  ctx.arc(78, 39.75, 4.25, Math.PI / 2, -Math.PI / 2, true);
  ctx.lineTo(66, 35.5);
  ctx.closePath();
  ctx.fill();

  // Overlapping leg
  ctx.beginPath();
  ctx.moveTo(65.32, 52);
  ctx.lineTo(77.32, 52);
  ctx.lineTo(94, 76.5);
  ctx.lineTo(82, 76.5);
  ctx.closePath();
  ctx.fill();
  ctx.restore?.();

  // Reference "A" on top (slate tint so it reads clearly on white paper behind dark ink).
  ctx.save?.();
  ctx.translate?.(6, 0);
  ctx.fillStyle = "#475569";
  ctx.beginPath();
  ctx.moveTo(6, 76.5);
  ctx.lineTo(54, 23.5);
  ctx.lineTo(54, 76.5);
  ctx.lineTo(42, 76.5);
  ctx.lineTo(42, 54.6);
  ctx.lineTo(22.2, 76.5);
  ctx.closePath();
  ctx.fill();
  ctx.restore?.();

  ctx.restore?.();
}

/**
 * Render a visual Fill & Sign e-signature PNG, optionally stacked above a divider
 * and formatted signer details (name, title, date, reason, location), with an
 * optional Amalgative Redline vector emblem watermark behind the signature.
 *
 * Uses a canvas factory so it is callable in both browser DOM and Node tests.
 */
export function renderSignatureBlock(opts: {
  mark: SignatureMarkInput;
  details?: SignatureDetails;
  watermark?: boolean;
  makeCanvas: (w: number, h: number) => SignatureCanvas;
}): { src: string; w: number; h: number; placedHeight: number } | null {
  const probe = opts.makeCanvas(1, 1).getContext("2d");
  if (!probe) return null;

  const pad = 8;
  const scale = 2;
  const detailLines = opts.details ? formatSignatureDetailLines(opts.details) : [];

  let markW = 0;
  let markH = 0;
  let drawMark: (ctx: CanvasRenderingContext2D) => void;

  const mark = opts.mark;
  if (mark.mode === "typed") {
    const text = mark.text.trim();
    if (!text) return null;
    const styleId = mark.styleId;
    const chosen =
      SIGNATURE_TYPE_STYLES.find((s) => s.id === styleId) ?? SIGNATURE_TYPE_STYLES[0];
    const font = `${chosen.style === "italic" ? "italic " : ""}36px ${chosen.family}`;
    probe.font = font;
    const m = probe.measureText?.(text);
    const ascent = m?.actualBoundingBoxAscent || 28;
    const descent = m?.actualBoundingBoxDescent || 10;
    markW = Math.ceil(m?.width || text.length * 18);
    markH = Math.ceil(ascent + descent);
    const ink = mark.color ?? "#000000";
    drawMark = (ctx) => {
      ctx.font = font;
      ctx.fillStyle = ink;
      ctx.textBaseline = "alphabetic";
      ctx.fillText(text, pad, pad + ascent);
    };
  } else if (mark.mode === "strokes") {
    const lineWidth = mark.lineWidth ?? 2.5;
    const strokePad = Math.ceil(lineWidth * 2);
    const drawn = mark.strokes.filter((s) => s.length > 0);
    if (!drawn.length) return null;
    const b = strokeBounds(drawn, strokePad);
    if (!b) return null;
    const box = usableBox(b, Math.max(1, lineWidth));
    markW = Math.ceil(box.w);
    markH = Math.ceil(box.h);
    const ink = mark.color ?? "#000000";
    drawMark = (ctx) => paintStrokes(ctx, drawn, box.x, box.y, pad, pad, lineWidth, ink);
  } else {
    const { w, h, draw } = mark;
    if (!(w > 0) || !(h > 0)) return null;
    if (detailLines.length > 0) {
      const fit = Math.min(1, 220 / w, 48 / h);
      markW = Math.max(12, Math.round(w * fit));
      markH = Math.max(12, Math.round(h * fit));
    } else {
      const fit = w > 360 || h > 96 ? Math.min(1, 360 / w, 96 / h) : 1;
      markW = Math.max(12, Math.round(w * fit));
      markH = Math.max(12, Math.round(h * fit));
    }
    drawMark = (ctx) => draw(ctx, pad, pad, markW, markH);
  }

  let maxDetailW = 0;
  const detailFontBold = '600 11px "Inter", "Segoe UI", system-ui, sans-serif';
  const detailFontNorm = '400 10px "Inter", "Segoe UI", system-ui, sans-serif';
  for (const line of detailLines) {
    probe.font = line.bold ? detailFontBold : detailFontNorm;
    const w = probe.measureText?.(line.text)?.width ?? line.text.length * 5.6;
    if (w > maxDetailW) maxDetailW = Math.ceil(w);
  }

  const contentW = Math.max(markW, maxDetailW, detailLines.length > 0 ? 140 : 0);
  const dividerGap = detailLines.length > 0 ? 5 : 0;
  const dividerH = detailLines.length > 0 ? 1 : 0;
  const textGap = detailLines.length > 0 ? 5 : 0;
  const lineStep = 13;
  const detailsH = detailLines.length > 0 ? dividerGap + dividerH + textGap + detailLines.length * lineStep : 0;

  const logicalW = Math.ceil(contentW + pad * 2);
  const logicalH = Math.ceil(markH + detailsH + pad * 2);

  const canvas = opts.makeCanvas(logicalW * scale, logicalH * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.scale?.(scale, scale);
  if (opts.watermark) {
    const wmSize = Math.max(28, Math.min(logicalW - pad * 2, logicalH - pad * 2) * 0.92);
    drawRedlineWatermark(ctx, logicalW / 2, logicalH / 2, wmSize);
  }
  drawMark(ctx);

  if (detailLines.length > 0) {
    const ruleY = pad + markH + dividerGap;
    ctx.fillStyle = "#64748b";
    ctx.fillRect(pad, ruleY, contentW, dividerH);
    let y = ruleY + dividerH + textGap + 9;
    ctx.textBaseline = "alphabetic";
    for (const line of detailLines) {
      ctx.font = line.bold ? detailFontBold : detailFontNorm;
      ctx.fillStyle = line.bold ? "#0f172a" : "#334155";
      ctx.fillText(line.text, pad, y);
      y += lineStep;
    }
  }

  return {
    src: canvas.toDataURL("image/png"),
    w: canvas.width,
    h: canvas.height,
    placedHeight: signatureBlockPlacedHeight(detailLines.length),
  };
}

/**
 * Render strokes to a trimmed PNG data URL.
 *
 * ⚠ TRIMMED to the ink, not the pad the user drew in. An untrimmed canvas
 * carries its empty margins into the placed box, so the signature lands looking
 * small and off-centre inside a much larger invisible rectangle — and the
 * selection handles grab that rectangle, not the name.
 *
 * ⚠ Takes the canvas factory so it is callable from a test with no DOM.
 * Returns `null` when nothing was drawn — an empty signature is not a signature.
 */
export function strokesToPng(
  strokes: readonly Stroke[],
  opts: {
    lineWidth?: number;
    color?: string;
    /** Padding around the ink, in canvas px. */
    pad?: number;
    makeCanvas: (w: number, h: number) => SignatureCanvas;
  },
): { src: string; w: number; h: number } | null {
  const lineWidth = opts.lineWidth ?? 2.5;
  const pad = opts.pad ?? Math.ceil(lineWidth * 2);
  const drawn = strokes.filter((s) => s.length > 0);
  if (!drawn.length) return null;
  const b = strokeBounds(drawn, pad);
  if (!b) return null;
  const box = usableBox(b, Math.max(1, lineWidth));
  const canvas = opts.makeCanvas(Math.ceil(box.w), Math.ceil(box.h));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  paintStrokes(ctx, drawn, box.x, box.y, 0, 0, lineWidth, opts.color ?? "#000000");
  return { src: canvas.toDataURL("image/png"), w: canvas.width, h: canvas.height };
}
