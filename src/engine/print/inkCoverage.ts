/**
 * Total Area Coverage (TAC) and CMYK ink estimation from rendered sheet pixels.
 * Used by Print Production / Output Preview to flag rich-black / over-saturated areas.
 */

export interface PlateChannelMetrics {
  meanPct: number;
  peakPct: number;
  coveredAreaPct: number;
}

export interface InkCoverageReport {
  avgC: number;
  avgM: number;
  avgY: number;
  avgK: number;
  maxTacPct: number;
  overLimitPct: number;
  limitPct: number;
  sampleCount: number;
  plateBreakdown?: Record<"c" | "m" | "y" | "k", PlateChannelMetrics>;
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
  let peakC = 0;
  let peakM = 0;
  let peakY = 0;
  let peakK = 0;
  let covC = 0;
  let covM = 0;
  let covY = 0;
  let covK = 0;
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
    if (c > peakC) peakC = c;
    if (m > peakM) peakM = m;
    if (y > peakY) peakY = y;
    if (k > peakK) peakK = k;
    if (c > 1) covC++;
    if (m > 1) covM++;
    if (y > 1) covY++;
    if (k > 1) covK++;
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
    plateBreakdown: {
      c: { meanPct: r1(sumC / samples), peakPct: r1(peakC), coveredAreaPct: r1((covC / samples) * 100) },
      m: { meanPct: r1(sumM / samples), peakPct: r1(peakM), coveredAreaPct: r1((covM / samples) * 100) },
      y: { meanPct: r1(sumY / samples), peakPct: r1(peakY), coveredAreaPct: r1((covY / samples) * 100) },
      k: { meanPct: r1(sumK / samples), peakPct: r1(peakK), coveredAreaPct: r1((covK / samples) * 100) },
    },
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

/**
 * Generate a transparent RGBA overlay highlighting pixels whose Total Area Coverage
 * (C+M+Y+K %) exceeds `limitPct` with a translucent magenta/red heatmap.
 * Pixels at or below `limitPct` remain fully transparent (`alpha = 0`).
 */
export function renderTacHeatmapOverlayRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  limitPct: number,
): Uint8ClampedArray {
  const total = Math.max(0, Math.floor(width) * Math.floor(height));
  const len = Math.min(total * 4, rgba.length - (rgba.length % 4));
  const out = new Uint8ClampedArray(len);
  const limit = Math.max(1, limitPct);

  for (let off = 0; off < len; off += 4) {
    const a = (rgba[off + 3] ?? 255) / 255;
    if (a <= 0.01) continue;
    const rIn = Math.round((rgba[off] ?? 255) * a + 255 * (1 - a));
    const gIn = Math.round((rgba[off + 1] ?? 255) * a + 255 * (1 - a));
    const bIn = Math.round((rgba[off + 2] ?? 255) * a + 255 * (1 - a));
    const { tac } = rgbToCmyk(rIn, gIn, bIn);
    if (tac > limit) {
      const overRatio = Math.min(1, (tac - limit) / Math.max(1, 400 - limit));
      out[off] = 255;
      out[off + 1] = Math.round(40 * (1 - overRatio));
      out[off + 2] = Math.round(210 * (1 - overRatio * 0.6));
      out[off + 3] = Math.round(110 + 95 * overRatio);
    }
  }
  return out;
}

export interface TrapRiskReport {
  sampledEdges: number;
  riskEdgeCount: number;
  riskPct: number;
  worstPair: string | null;
  suggestedTrapPt: number;
}

function dominantInk(c: number, m: number, y: number, k: number): "C" | "M" | "Y" | "K" | "Paper" {
  const peak = Math.max(c, m, y, k);
  if (peak < 10) return "Paper";
  if (k === peak && k >= 35) return "K";
  if (c === peak) return "C";
  if (m === peak) return "M";
  if (y === peak) return "Y";
  return "K";
}

function isTrapHazardPair(
  a: { c: number; m: number; y: number; k: number },
  b: { c: number; m: number; y: number; k: number },
  thresholdPct: number,
): string | null {
  const da = dominantInk(a.c, a.m, a.y, a.k);
  const db = dominantInk(b.c, b.m, b.y, b.k);
  if (da === db) return null;
  const diff = Math.abs(a.c - b.c) + Math.abs(a.m - b.m) + Math.abs(a.y - b.y) + Math.abs(a.k - b.k);
  if (diff < thresholdPct) return null;
  // Two strongly contrasting ink plates meeting (or rich ink knocking out of another plate).
  const aRich = a.c + a.m + a.y + a.k >= 45;
  const bRich = b.c + b.m + b.y + b.k >= 45;
  if (!aRich && !bRich) return null;
  if (da === "Paper" || db === "Paper") {
    const rich = da === "Paper" ? b : a;
    const inkName = da === "Paper" ? db : da;
    // Pure single-plate text/rules over paper need trapping less than multi-plate knockouts.
    const activePlates = [rich.c, rich.m, rich.y, rich.k].filter((v) => v >= 20).length;
    if (activePlates < 2) return null;
    return `${inkName}↔Paper`;
  }
  return da < db ? `${da}↔${db}` : `${db}↔${da}`;
}

/**
 * Track 7A+: scan adjacent horizontal & vertical pixels for high-contrast CMYK plate
 * transitions where press misregistration can reveal white knockout gaps or color halos.
 */
export function analyzeTrapAndKnockoutRisks(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  thresholdPct = 85,
): TrapRiskReport {
  const w = Math.max(0, Math.floor(width));
  const h = Math.max(0, Math.floor(height));
  if (w < 2 || h < 2 || rgba.length < w * h * 4) {
    return { sampledEdges: 0, riskEdgeCount: 0, riskPct: 0, worstPair: null, suggestedTrapPt: 0.15 };
  }

  const pairCounts = new Map<string, number>();
  let sampledEdges = 0;
  let riskEdgeCount = 0;
  const sampleAt = (x: number, y: number) => {
    const off = (y * w + x) * 4;
    const a = (rgba[off + 3] ?? 255) / 255;
    const r = Math.round((rgba[off] ?? 255) * a + 255 * (1 - a));
    const g = Math.round((rgba[off + 1] ?? 255) * a + 255 * (1 - a));
    const b = Math.round((rgba[off + 2] ?? 255) * a + 255 * (1 - a));
    return rgbToCmyk(r, g, b);
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const cur = sampleAt(x, y);
      if (x + 1 < w) {
        sampledEdges++;
        const pair = isTrapHazardPair(cur, sampleAt(x + 1, y), thresholdPct);
        if (pair) {
          riskEdgeCount++;
          pairCounts.set(pair, (pairCounts.get(pair) ?? 0) + 1);
        }
      }
      if (y + 1 < h) {
        sampledEdges++;
        const pair = isTrapHazardPair(cur, sampleAt(x, y + 1), thresholdPct);
        if (pair) {
          riskEdgeCount++;
          pairCounts.set(pair, (pairCounts.get(pair) ?? 0) + 1);
        }
      }
    }
  }

  let worstPair: string | null = null;
  let worstCount = 0;
  for (const [pair, count] of pairCounts.entries()) {
    if (count > worstCount) {
      worstPair = pair;
      worstCount = count;
    }
  }
  const riskPct = sampledEdges > 0 ? Math.round((riskEdgeCount / sampledEdges) * 1000) / 10 : 0;
  const suggestedTrapPt = riskPct >= 2 ? 0.25 : riskPct >= 0.5 ? 0.2 : 0.15;
  return { sampledEdges, riskEdgeCount, riskPct, worstPair, suggestedTrapPt };
}

/**
 * Render an RGBA trap/knockout hazard overlay marking high-contrast plate edges in
 * crisp amber-cyan so prepress operators can spot misregistration risks at a glance.
 */
export function renderTrapOverlayRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  thresholdPct = 85,
): Uint8ClampedArray {
  const w = Math.max(0, Math.floor(width));
  const h = Math.max(0, Math.floor(height));
  const out = new Uint8ClampedArray(w * h * 4);
  if (w < 2 || h < 2 || rgba.length < w * h * 4) return out;

  const sampleAt = (x: number, y: number) => {
    const off = (y * w + x) * 4;
    const a = (rgba[off + 3] ?? 255) / 255;
    const r = Math.round((rgba[off] ?? 255) * a + 255 * (1 - a));
    const g = Math.round((rgba[off + 1] ?? 255) * a + 255 * (1 - a));
    const b = Math.round((rgba[off + 2] ?? 255) * a + 255 * (1 - a));
    return rgbToCmyk(r, g, b);
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const cur = sampleAt(x, y);
      const rightHazard = x + 1 < w && isTrapHazardPair(cur, sampleAt(x + 1, y), thresholdPct) !== null;
      const downHazard = y + 1 < h && isTrapHazardPair(cur, sampleAt(x, y + 1), thresholdPct) !== null;
      if (rightHazard || downHazard) {
        const off = (y * w + x) * 4;
        out[off] = 0;
        out[off + 1] = 225;
        out[off + 2] = 255;
        out[off + 3] = 220;
      }
    }
  }
  return out;
}
