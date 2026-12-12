/**
 * `spec_hard.md` §H4a — skew detection and correction.
 *
 * ⚠ **This is a PREREQUISITE, not an OCR sub-step.** §H4a: Tesseract's accuracy
 * collapses on skewed input, and the same code serves §H5 Scanner and improves
 * visual search on scans. §0.7 puts it at step 2 of the settled build order and
 * §0.6 calls it a cheapest-real-win, "needed by three others".
 *
 * ⚠ Pure TypeScript, no dependencies — it is meant to run in a worker alongside
 * the existing `search/matchWorker` and `compare/diffWorker`.
 */

/**
 * The subset of `ImageData` this module needs.
 *
 * ⚠ Declared structurally rather than importing the DOM type: this runs in a
 * worker and in `node --test`, and neither has `ImageData` as a global. A real
 * `ImageData` satisfies it.
 */
export interface Bitmap {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** Luminance of the pixel at `i` (a byte offset into RGBA data). */
const lum = (d: Uint8ClampedArray, i: number): number =>
  0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

/** §H4a's stated range: ±15°. */
export const MAX_SKEW_DEG = 15;
/** §H4a's stated resolution: 0.1° steps. */
export const SKEW_STEP_DEG = 0.1;

/**
 * Sobel gradient magnitude, thresholded to a binary edge map.
 *
 * Returns a flat `Uint8Array` of 0/1, one entry per pixel.
 *
 * ⚠ The threshold is relative to the image's own maximum gradient, not a fixed
 * number: a faint scan and a crisp vector render have wildly different absolute
 * gradients, and a constant would find every edge in one and none in the other.
 */
export function sobelEdges(img: Bitmap, relativeThreshold = 0.35): Uint8Array {
  const { width: w, height: h, data } = img;
  const out = new Uint8Array(w * h);
  const mag = new Float32Array(w * h);
  let max = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const at = (xx: number, yy: number) => lum(data, (yy * w + xx) * 4);
      const gx =
        -at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1) +
        at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1);
      const gy =
        -at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1) +
        at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1);
      const m = Math.hypot(gx, gy);
      mag[y * w + x] = m;
      if (m > max) max = m;
    }
  }
  if (max <= 0) return out;
  const cut = max * relativeThreshold;
  for (let i = 0; i < out.length; i++) out[i] = mag[i] >= cut ? 1 : 0;
  return out;
}

/**
 * Detected skew in degrees, positive = the image is rotated anticlockwise and
 * must be rotated by `-angle` to correct it. Returns 0 when nothing is found.
 *
 * Sobel → binary → Hough accumulator over θ, peak.
 *
 * ⚠⚠ **THE ACCUMULATOR IS RESTRICTED TO NEAR-HORIZONTAL LINES, AND §H4a SAYS
 * WHY.** *"On a construction drawing the dominant lines are the border and title
 * block, not text — that is an advantage (they are true horizontals) but it
 * means the accumulator must be restricted to near-horizontal θ or a strong
 * diagonal roof line wins."* A full-circle Hough on an architectural sheet finds
 * the roof pitch and reports it as skew.
 *
 * ⚠ A line's NORMAL is perpendicular to it, so a horizontal line accumulates at
 * θ = 90°. The search runs over θ ∈ [90−15, 90+15] and the skew reported is
 * `θpeak − 90`. Getting that offset wrong yields a confident 90° error.
 */
export function calculateSkewAngle(gray: Bitmap): number {
  const { width: w, height: h } = gray;
  if (w < 8 || h < 8) return 0;
  const edges = sobelEdges(gray);

  const steps = Math.round((2 * MAX_SKEW_DEG) / SKEW_STEP_DEG) + 1;
  const sin = new Float64Array(steps);
  const cos = new Float64Array(steps);
  for (let t = 0; t < steps; t++) {
    // θ measured from +x, centred on 90° (the normal of a horizontal line).
    const deg = 90 - MAX_SKEW_DEG + t * SKEW_STEP_DEG;
    const rad = (deg * Math.PI) / 180;
    sin[t] = Math.sin(rad);
    cos[t] = Math.cos(rad);
  }

  const diag = Math.ceil(Math.hypot(w, h));
  const rhoOffset = diag;
  const rhoCount = 2 * diag + 1;
  // ⚠ One accumulator row per θ, allocated once. A 2-D array of arrays here was
  // measurably slower and no clearer.
  const acc = new Int32Array(steps * rhoCount);

  // ⚠ Subsample edge pixels on large rasters. A 5000×4000 scan has millions of
  // edge points and 301 θ steps; the peak is a statistical property and does not
  // need every point. The stride is derived from the count so behaviour does not
  // change with image size, only cost.
  let edgeCount = 0;
  for (let i = 0; i < edges.length; i++) edgeCount += edges[i];
  if (edgeCount === 0) return 0;
  const stride = Math.max(1, Math.floor(edgeCount / 60_000));

  let seen = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!edges[y * w + x]) continue;
      if (seen++ % stride !== 0) continue;
      for (let t = 0; t < steps; t++) {
        const rho = Math.round(x * cos[t] + y * sin[t]) + rhoOffset;
        acc[t * rhoCount + rho]++;
      }
    }
  }

  // ⚠ Score a θ by the SUM OF SQUARES of its rho bins, not by its single tallest
  // bin. One very long line would win on peak height alone; squaring rewards a θ
  // at which MANY strong lines align, which is what a page's skew actually is.
  let bestT = -1;
  let bestScore = -1;
  for (let t = 0; t < steps; t++) {
    let score = 0;
    const base = t * rhoCount;
    for (let r = 0; r < rhoCount; r++) {
      const v = acc[base + r];
      score += v * v;
    }
    if (score > bestScore) {
      bestScore = score;
      bestT = t;
    }
  }
  if (bestT < 0) return 0;
  return Number((-MAX_SKEW_DEG + bestT * SKEW_STEP_DEG).toFixed(4));
}

/**
 * Rotate `img` by `deg` about its centre with bilinear sampling, keeping the
 * original dimensions.
 *
 * ⚠ Samples the SOURCE for each destination pixel (inverse mapping). Forward
 * mapping leaves unwritten holes, which on a scan read as white speckle — and
 * would then be "removed" by despeckle, compounding the error.
 *
 * ⚠ Pixels that map outside the source become opaque WHITE rather than
 * transparent: this is a scanned page, and a transparent corner composited over
 * a dark UI would look like content.
 */
export function rotateBilinear(img: Bitmap, deg: number): Bitmap {
  const { width: w, height: h, data } = img;
  const out = new Uint8ClampedArray(w * h * 4);
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Inverse rotation: where in the SOURCE does this destination pixel come from?
      const dx = x - cx;
      const dy = y - cy;
      const sx = c * dx + s * dy + cx;
      const sy = -s * dx + c * dy + cy;
      const o = (y * w + x) * 4;
      if (sx < 0 || sy < 0 || sx > w - 1 || sy > h - 1) {
        out[o] = out[o + 1] = out[o + 2] = 255;
        out[o + 3] = 255;
        continue;
      }
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(x0 + 1, w - 1);
      const y1 = Math.min(y0 + 1, h - 1);
      const fx = sx - x0;
      const fy = sy - y0;
      for (let ch = 0; ch < 4; ch++) {
        const p00 = data[(y0 * w + x0) * 4 + ch];
        const p10 = data[(y0 * w + x1) * 4 + ch];
        const p01 = data[(y1 * w + x0) * 4 + ch];
        const p11 = data[(y1 * w + x1) * 4 + ch];
        const top = p00 + (p10 - p00) * fx;
        const bot = p01 + (p11 - p01) * fx;
        out[o + ch] = top + (bot - top) * fy;
      }
    }
  }
  return { data: out, width: w, height: h };
}
