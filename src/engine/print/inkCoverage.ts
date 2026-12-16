/**
 * Total Area Coverage (TAC) and CMYK ink estimation from rendered sheet pixels.
 * Used by Print Production / Output Preview to flag rich-black / over-saturated areas.
 */

export interface InkCoverageReport {
  avgC: number;
  avgM: number;
  avgY: number;
  avgK: number;
  maxTacPct: number;
  overLimitPct: number;
  limitPct: number;
  sampleCount: number;
}

/** Convert an opaque sRGB byte triple `(r, g, b)` to device-agnostic CMYK + TAC percentages (`0..100`, `tac` `0..400`). */
export function rgbToCmyk(r: number, g: number, b: number): { c: number; m: number; y: number; k: number; tac: number } {
  const rn = Math.max(0, Math.min(255, r)) / 255;
  const gn = Math.max(0, Math.min(255, g)) / 255;
  const bn = Math.max(0, Math.min(255, b)) / 255;
  const k = 1 - Math.max(rn, gn, bn);
  if (k >= 1 - 1e-6) {
    return { c: 0, m: 0, y: 0, k: 100, tac: 100 };
  }
  const denom = 1 - k;
  const c = ((denom - rn) / denom) * 100;
  const m = ((denom - gn) / denom) * 100;
  const y = ((denom - bn) / denom) * 100;
  const kPct = k * 100;
  return { c, m, y, k: kPct, tac: c + m + y + kPct };
}

/**
 * Sample RGBA pixels across a rendered page image and report average CMYK ink channels
 * alongside peak and over-limit Total Area Coverage (TAC).
 */
export function analyzeInkCoverage(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  limitPct = 300,
  maxSamples = 16000,
): InkCoverageReport {
  const totalPixels = Math.max(0, Math.floor(width) * Math.floor(height));
  if (totalPixels === 0 || rgba.length < 4) {
    return { avgC: 0, avgM: 0, avgY: 0, avgK: 0, maxTacPct: 0, overLimitPct: 0, limitPct, sampleCount: 0 };
  }
  const available = Math.min(totalPixels, Math.floor(rgba.length / 4));
  const step = Math.max(1, Math.floor(available / Math.max(1, maxSamples)));
  let sumC = 0;
  let sumM = 0;
  let sumY = 0;
  let sumK = 0;
  let maxTac = 0;
  let over = 0;
  let samples = 0;

  for (let i = 0; i < available; i += step) {
    const off = i * 4;
    const a = (rgba[off + 3] ?? 255) / 255;
    // Composite translucent pixels over white paper (255, 255, 255).
    const r = Math.round((rgba[off] ?? 255) * a + 255 * (1 - a));
    const g = Math.round((rgba[off + 1] ?? 255) * a + 255 * (1 - a));
    const b = Math.round((rgba[off + 2] ?? 255) * a + 255 * (1 - a));
    const { c, m, y, k, tac } = rgbToCmyk(r, g, b);
    sumC += c;
    sumM += m;
    sumY += y;
    sumK += k;
    if (tac > maxTac) maxTac = tac;
    if (tac > limitPct) over++;
    samples++;
  }

  const r1 = (n: number) => Math.round(n * 10) / 10;
  return {
    avgC: r1(sumC / samples),
    avgM: r1(sumM / samples),
    avgY: r1(sumY / samples),
    avgK: r1(sumK / samples),
    maxTacPct: r1(maxTac),
    overLimitPct: r1((over / samples) * 100),
    limitPct,
    sampleCount: samples,
  };
}

export interface PlateVisibility {
  c: boolean;
  m: boolean;
  y: boolean;
  k: boolean;
}

/**
 * Render an RGBA plate separation, overprint simulation, and optional TAC warning
 * heatmap preview buffer from rendered sheet pixels.
 */
export function renderPlatePreviewRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  opts: {
    plates: PlateVisibility;
    overprint?: boolean;
    highlightTacLimit?: number | null;
  },
): Uint8ClampedArray {
  const total = Math.max(0, Math.floor(width) * Math.floor(height));
  const len = Math.min(total * 4, rgba.length - (rgba.length % 4));
  const out = new Uint8ClampedArray(len);
  const limit = opts.highlightTacLimit && opts.highlightTacLimit > 0 ? opts.highlightTacLimit : null;
  const overprint = !!opts.overprint;
  const { c: showC, m: showM, y: showY, k: showK } = opts.plates;

  for (let off = 0; off < len; off += 4) {
    const a = (rgba[off + 3] ?? 255) / 255;
    const rIn = Math.round((rgba[off] ?? 255) * a + 255 * (1 - a));
    const gIn = Math.round((rgba[off + 1] ?? 255) * a + 255 * (1 - a));
    const bIn = Math.round((rgba[off + 2] ?? 255) * a + 255 * (1 - a));
    const { c, m, y, k, tac } = rgbToCmyk(rIn, gIn, bIn);

    if (limit !== null && tac > limit) {
      out[off] = 255;
      out[off + 1] = 0;
      out[off + 2] = 220;
      out[off + 3] = 255;
      continue;
    }

    const cn = showC ? c / 100 : 0;
    const mn = showM ? m / 100 : 0;
    const yn = showY ? y / 100 : 0;
    const kn = showK ? k / 100 : 0;

    // Under overprint simulation, dark black ink slightly multiplies over underlying process inks.
    const kFactor = overprint && kn > 0.05 && cn + mn + yn > 0.15 ? 1 - Math.min(1, kn * 1.15) : 1 - kn;
    out[off] = Math.round(255 * (1 - cn) * kFactor);
    out[off + 1] = Math.round(255 * (1 - mn) * kFactor);
    out[off + 2] = Math.round(255 * (1 - yn) * kFactor);
    out[off + 3] = 255;
  }
  return out;
}
