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

export function placedSize(w: number, h: number): { width: number; height: number } {
  if (!(w > 0) || !(h > 0)) return { width: SIGNATURE_PLACED_HEIGHT * 3, height: SIGNATURE_PLACED_HEIGHT };
  const height = SIGNATURE_PLACED_HEIGHT;
  const width = Math.min(SIGNATURE_MAX_WIDTH, height * (w / h));
  // ⚠ A very tall, narrow mark (an initial) must not come out hairline-thin.
  return { width: Math.max(2, width), height };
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
    makeCanvas: (w: number, h: number) => {
      getContext: (t: "2d") => CanvasRenderingContext2D | null;
      toDataURL: (type?: string) => string;
      width: number;
      height: number;
    };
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
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = opts.color ?? "#000000";
  for (const s of drawn) {
    ctx.beginPath();
    if (s.length === 1) {
      // ⚠ A single point draws nothing as a path — `lineCap: round` only caps a
      // segment that exists. Give it a zero-length line so a dot appears.
      ctx.moveTo(s[0].x - box.x, s[0].y - box.y);
      ctx.lineTo(s[0].x - box.x, s[0].y - box.y);
    } else {
      ctx.moveTo(s[0].x - box.x, s[0].y - box.y);
      for (let i = 1; i < s.length; i++) ctx.lineTo(s[i].x - box.x, s[i].y - box.y);
    }
    ctx.stroke();
  }
  return { src: canvas.toDataURL("image/png"), w: canvas.width, h: canvas.height };
}
