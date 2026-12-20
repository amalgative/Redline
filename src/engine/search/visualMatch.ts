/**
 * Visual search matching (Feature_list.md §1376-1400).
 *
 * Finds repeated graphical symbols on a sheet — the door tags, receptacles and
 * sprinkler heads a takeoff is counting. Everything here is plain typed-array
 * maths over grayscale rasters so it can be tested without a canvas; the caller
 * supplies pixels and decides how they were produced.
 *
 * ## Why zero-mean normalized cross-correlation
 *
 * A drawing is nearly all white. Plain difference metrics (SAD/SSD) score
 * "mostly white" regions as excellent matches, so a blank patch of paper beats a
 * real symbol and the results fill with noise. ZNCC subtracts each window's own
 * mean and divides by its standard deviation, so it measures *shape agreement*
 * and is blind to overall lightness — and a flat region has zero variance, which
 * is rejected outright rather than scoring 1.0.
 *
 * ## Two stages, because a sheet is enormous
 *
 * A 36×24" sheet at 150 dpi is ~19 megapixels; scoring a 40×40 template at every
 * pixel is ~30 billion multiply-adds. So: score a coarse pyramid level first,
 * keep candidates above a slack threshold, and re-score only those at full
 * resolution. Same answers, ~2 orders of magnitude less work.
 */

/** A single-channel image. */
export interface Gray {
  data: Float32Array;
  width: number;
  height: number;
}

export interface Match {
  /** Top-left of the match, in full-resolution pixels of the searched image. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** ZNCC score in [-1, 1]; 1 is identical. */
  score: number;
  /** Degrees the template was rotated by to produce this match. */
  rotation: number;
}

/** An RGB colour to match against, with how far off a pixel may be. */
export interface ColorFilter {
  r: number;
  g: number;
  b: number;
  /** Allowed RGB distance, 0…441 (the diagonal of the colour cube). */
  tolerance: number;
}

/**
 * RGBA → a single channel keyed on COLOUR rather than lightness (§1394).
 *
 * Pixels within `tolerance` of the filter colour become 0 (ink); everything else
 * becomes 255 (paper). Two symbols with identical geometry but different colours
 * — the same device drawn in red for demo and green for new — stop matching each
 * other, which is the whole point of the option.
 *
 * The output is deliberately near-binary: after filtering, *shape* is all that's
 * left to correlate, which is what makes it more selective than luma.
 */
export function toColorMask(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  filter: ColorFilter,
): Gray {
  const data = new Float32Array(width * height);
  const tol = Math.max(1, filter.tolerance);
  for (let i = 0, p = 0; i < data.length; i++, p += 4) {
    const dr = rgba[p] - filter.r;
    const dg = rgba[p + 1] - filter.g;
    const db = rgba[p + 2] - filter.b;
    const dist = Math.sqrt(dr * dr + dg * dg + db * db);
    // Soft edge over the last 25% of the tolerance, so antialiased strokes don't
    // shred into speckle at the boundary.
    data[i] = dist <= tol * 0.75 ? 0 : dist >= tol ? 255 : ((dist - tol * 0.75) / (tol * 0.25)) * 255;
  }
  return { data, width, height };
}

/**
 * The most saturated colour in a region — the sensible default for the colour
 * filter, because a symbol's ink is what distinguishes it from the paper and the
 * black linework around it.
 */
export function dominantColor(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): ColorFilter {
  let best = { r: 0, g: 0, b: 0 };
  let bestSat = -1;
  for (let p = 0; p < width * height * 4; p += 4) {
    const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    // Saturation, but bias against near-white so paper never wins.
    const sat = max === 0 ? 0 : (max - min) / max;
    const score = sat * (1 - min / 255);
    if (score > bestSat) {
      bestSat = score;
      best = { r, g, b };
    }
  }
  // A region with no colour at all (pure black linework on white) → match ink.
  if (bestSat <= 0.02) return { r: 0, g: 0, b: 0, tolerance: 120 };
  return { ...best, tolerance: 90 };
}

/** RGBA bytes → grayscale, using perceptual luma weights. */
export function toGray(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Gray {
  const data = new Float32Array(width * height);
  for (let i = 0, p = 0; i < data.length; i++, p += 4) {
    data[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }
  return { data, width, height };
}

/**
 * Partition a large sheet raster into overlapping tiles so visual template matching
 * stays responsive and memory-bounded on oversized engineering drawings.
 */
export function tileGridForImage(
  width: number,
  height: number,
  tileSize = 1536,
  overlap = 128,
): { x: number; y: number; w: number; h: number }[] {
  const W = Math.max(1, Math.floor(width));
  const H = Math.max(1, Math.floor(height));
  const T = Math.max(64, Math.floor(tileSize));
  const O = Math.max(0, Math.min(T - 1, Math.floor(overlap)));
  const step = Math.max(1, T - O);
  const tiles: { x: number; y: number; w: number; h: number }[] = [];
  for (let y = 0; y < H; y += step) {
    const h = Math.min(T, H - y);
    for (let x = 0; x < W; x += step) {
      const w = Math.min(T, W - x);
      tiles.push({ x, y, w, h });
      if (x + w >= W) break;
    }
    if (y + h >= H) break;
  }
  return tiles;
}

/** Box-average downsample by an integer factor (≥1). */
export function downsample(img: Gray, factor: number): Gray {
  if (factor <= 1) return img;
  const width = Math.max(1, Math.floor(img.width / factor));
  const height = Math.max(1, Math.floor(img.height / factor));
  const data = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0, n = 0;
      for (let dy = 0; dy < factor; dy++) {
        const sy = y * factor + dy;
        if (sy >= img.height) break;
        for (let dx = 0; dx < factor; dx++) {
          const sx = x * factor + dx;
          if (sx >= img.width) break;
          sum += img.data[sy * img.width + sx];
          n++;
        }
      }
      data[y * width + x] = n ? sum / n : 0;
    }
  }
  return { data, width, height };
}

/**
 * Summed-area tables of an image and of its squares.
 *
 * ## Why
 *
 * The coarse pass evaluates a window at every position, and the naive ZNCC walks
 * that window THREE times: once for its sum, then again for the numerator and
 * the denominator. Two of those three exist only to get the window's mean and
 * standard deviation — and a summed-area table answers both in constant time,
 * from four lookups, whatever the window size.
 *
 * That leaves one pass for the numerator, so the coarse pass does roughly a
 * third of the arithmetic it used to. It matters most exactly where it hurts:
 * a real ARCH-E drawing sheet is ~26M pixels at the match raster scale, 13.7×
 * a letter page.
 *
 * ## Why only the coarse pass uses it
 *
 * Two Float64 tables over a full-resolution CAD sheet would be ~420MB. The
 * coarse pass runs on the DOWNSAMPLED image (÷4 → ~26MB), which is affordable,
 * and it is also the part that scales with the page area. Refinement touches
 * only a few thousand bounded positions, so it keeps the direct path.
 */
export interface Integral {
  /** (width+1) × (height+1), row 0 and column 0 are zero. */
  sum: Float64Array;
  sumSq: Float64Array;
  width: number;
  height: number;
}

export function integralImage(img: Gray): Integral {
  const { width, height, data } = img;
  const w1 = width + 1;
  const sum = new Float64Array(w1 * (height + 1));
  const sumSq = new Float64Array(w1 * (height + 1));
  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    let rowSqSum = 0;
    const src = y * width;
    const cur = (y + 1) * w1;
    const prev = y * w1;
    for (let x = 0; x < width; x++) {
      const v = data[src + x];
      rowSum += v;
      rowSqSum += v * v;
      sum[cur + x + 1] = sum[prev + x + 1] + rowSum;
      sumSq[cur + x + 1] = sumSq[prev + x + 1] + rowSqSum;
    }
  }
  return { sum, sumSq, width, height };
}

/** Sum over the w×h window whose top-left is (x, y), from a table. */
const boxSum = (t: Float64Array, stride: number, x: number, y: number, w: number, h: number): number =>
  t[(y + h) * stride + x + w] - t[y * stride + x + w] - t[(y + h) * stride + x] + t[y * stride + x];

/**
 * A template with its mean already subtracted.
 *
 * Centring the TEMPLATE once removes the per-pixel subtraction from the inner
 * loop: since Σ(I−mean)(T−tplMean) expands to Σ I·(T−tplMean) — the mean terms
 * cancel because Σ(T−tplMean) is zero by construction — the numerator is a
 * plain multiply-accumulate against this array.
 */
export interface Centered {
  data: Float32Array;
  width: number;
  height: number;
  sd: number;
}

export function centerTemplate(tpl: Gray): Centered {
  const { mean, sd } = stats(tpl);
  const data = new Float32Array(tpl.data.length);
  for (let i = 0; i < data.length; i++) data[i] = tpl.data[i] - mean;
  return { data, width: tpl.width, height: tpl.height, sd };
}

/**
 * ZNCC of a pre-centred template against an integral-image-backed window.
 *
 * Numerically identical to {@link znccAt} up to floating-point rounding; the
 * test suite pins them together so the fast path can't silently drift from the
 * definition.
 */
export function znccIntegral(
  img: Gray,
  ii: Integral,
  tpl: Centered,
  ox: number,
  oy: number,
): number {
  if (ox < 0 || oy < 0 || ox + tpl.width > img.width || oy + tpl.height > img.height) return -1;
  if (tpl.sd < FLAT_SD) return -1;

  const stride = ii.width + 1;
  const n = tpl.width * tpl.height;
  const s = boxSum(ii.sum, stride, ox, oy, tpl.width, tpl.height);
  const sq = boxSum(ii.sumSq, stride, ox, oy, tpl.width, tpl.height);
  const mean = s / n;
  // Clamped: catastrophic cancellation on a near-uniform window can drive this
  // a hair below zero, and a NaN here would poison the whole result set.
  const variance = Math.max(0, sq / n - mean * mean);
  const sd = Math.sqrt(variance);
  if (sd < FLAT_SD) return -1;

  let num = 0;
  for (let y = 0; y < tpl.height; y++) {
    let ii2 = (oy + y) * img.width + ox;
    let ti = y * tpl.width;
    for (let x = 0; x < tpl.width; x++) num += img.data[ii2 + x] * tpl.data[ti + x];
  }
  return num / (n * sd * tpl.sd);
}

/** Mean and standard deviation of a whole image. */
function stats(img: Gray): { mean: number; sd: number } {
  let sum = 0;
  for (let i = 0; i < img.data.length; i++) sum += img.data[i];
  const mean = sum / img.data.length;
  let acc = 0;
  for (let i = 0; i < img.data.length; i++) {
    const d = img.data[i] - mean;
    acc += d * d;
  }
  return { mean, sd: Math.sqrt(acc / img.data.length) };
}

/** Variance floor below which a patch is considered featureless. Blank paper has
 *  a tiny non-zero sd from antialiasing; this keeps it out of the results. */
const FLAT_SD = 1.5;

/**
 * ZNCC of `tpl` against `img` at (ox, oy). Returns -1 for an out-of-bounds or
 * featureless window rather than a misleadingly high score.
 */
export function znccAt(img: Gray, tpl: Gray, tplMean: number, tplSd: number, ox: number, oy: number): number {
  if (ox < 0 || oy < 0 || ox + tpl.width > img.width || oy + tpl.height > img.height) return -1;
  if (tplSd < FLAT_SD) return -1;

  let sum = 0;
  for (let y = 0; y < tpl.height; y++) {
    let ii = (oy + y) * img.width + ox;
    for (let x = 0; x < tpl.width; x++) sum += img.data[ii + x];
  }
  const n = tpl.width * tpl.height;
  const mean = sum / n;

  let num = 0, den = 0;
  for (let y = 0; y < tpl.height; y++) {
    let ii = (oy + y) * img.width + ox;
    let ti = y * tpl.width;
    for (let x = 0; x < tpl.width; x++) {
      const d = img.data[ii + x] - mean;
      num += d * (tpl.data[ti + x] - tplMean);
      den += d * d;
    }
  }
  const sd = Math.sqrt(den / n);
  if (sd < FLAT_SD) return -1;
  return num / (n * sd * tplSd);
}

/**
 * Rotate a template by `deg` (nearest-neighbour, into a square big enough to
 * hold any rotation). Corners that fall outside the source are filled with the
 * template's mean, so the padding is neutral to ZNCC rather than a black frame
 * the correlation would try to match.
 */
export function rotateTemplate(tpl: Gray, deg: number): Gray {
  const d = ((deg % 360) + 360) % 360;
  if (d === 0) return tpl;

  const rad = (d * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  // Axis-aligned bounds of the rotated rectangle.
  const width = Math.max(1, Math.round(Math.abs(tpl.width * cos) + Math.abs(tpl.height * sin)));
  const height = Math.max(1, Math.round(Math.abs(tpl.width * sin) + Math.abs(tpl.height * cos)));

  const { mean } = stats(tpl);
  const data = new Float32Array(width * height).fill(mean);
  const scx = (tpl.width - 1) / 2, scy = (tpl.height - 1) / 2;
  const dcx = (width - 1) / 2, dcy = (height - 1) / 2;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Inverse-map the destination pixel back into the source.
      const dx = x - dcx, dy = y - dcy;
      const sx = Math.round(scx + dx * cos + dy * sin);
      const sy = Math.round(scy - dx * sin + dy * cos);
      if (sx < 0 || sy < 0 || sx >= tpl.width || sy >= tpl.height) continue;
      data[y * width + x] = tpl.data[sy * tpl.width + sx];
    }
  }
  return { data, width, height };
}

/** The rotations §1391 specifies. */
export const ROTATIONS = [0, 45, 90, 135, 180, 225, 270];

export interface MatchOptions {
  /**
   * §1388 — 0 (loose, more false positives) … 1 (strict). Mapped onto a ZNCC
   * threshold: even a perfect visual match rarely exceeds ~0.95 after
   * rasterization, so the usable band is 0.5–0.95 rather than 0–1.
   */
  sensitivity: number;
  /** §1391 — try all seven rotations rather than 0 only. */
  rotations: boolean;
  /** Coarse-pass downsample factor. */
  coarse?: number;
  /** Cap on returned matches, so a pathological sheet can't hang the panel. */
  limit?: number;
  /** Cap on coarse candidates refined per rotation — bounds the cost of a loose
   *  sensitivity. See the note at the refinement loop. */
  maxCandidates?: number;
}

/** Sensitivity → ZNCC threshold. */
export const thresholdFor = (sensitivity: number): number =>
  0.5 + 0.45 * Math.max(0, Math.min(1, sensitivity));

/**
 * Find every place `template` occurs in `image`.
 *
 * Coarse pass on a downsampled pyramid level, then full-resolution refinement of
 * the survivors, then non-maximum suppression so one symbol yields one result.
 */
export function matchTemplate(image: Gray, template: Gray, opts: MatchOptions): Match[] {
  const threshold = thresholdFor(opts.sensitivity);
  const limit = opts.limit ?? 2000;
  const angles = opts.rotations ? ROTATIONS : [0];
  const out: Match[] = [];

  // The downsampled image and its tables depend only on the factor, not on the
  // template's angle — so seven rotations reused one set instead of rebuilding
  // it seven times over a 26M-pixel sheet.
  const pyramid = new Map<number, { img: Gray; ii: Integral }>();
  const levelFor = (factor: number) => {
    let level = pyramid.get(factor);
    if (!level) {
      const img = downsample(image, factor);
      level = { img, ii: integralImage(img) };
      pyramid.set(factor, level);
    }
    return level;
  };

  for (const angle of angles) {
    const tpl = rotateTemplate(template, angle);
    if (tpl.width > image.width || tpl.height > image.height) continue;

    const factor = Math.max(1, Math.min(opts.coarse ?? 4, Math.floor(Math.min(tpl.width, tpl.height) / 4) || 1));
    const { img: smallImg, ii } = levelFor(factor);
    const smallTpl = centerTemplate(downsample(tpl, factor));
    const ft = stats(tpl);
    if (ft.sd < FLAT_SD) continue; // a blank template matches everything; refuse it

    // Coarse pass: a slack threshold, because downsampling blurs detail away and
    // a strict cut here would drop true matches before they can be refined.
    const coarseCut = threshold - 0.2;
    let cands: { x: number; y: number; s: number }[] = [];
    for (let y = 0; y + smallTpl.height <= smallImg.height; y++) {
      for (let x = 0; x + smallTpl.width <= smallImg.width; x++) {
        const s = znccIntegral(smallImg, ii, smallTpl, x, y);
        if (s >= coarseCut) cands.push({ x, y, s });
      }
    }

    // A loose sensitivity lets the coarse cut admit an enormous number of
    // candidates — measured at ~90s+ for a 10-page document at sensitivity 0.5,
    // because each survivor costs (2·factor+1)² full-resolution correlations.
    // Refine only the most promising, which bounds the work without changing the
    // answer in practice: a real match scores near the top of the coarse pass.
    const maxCandidates = opts.maxCandidates ?? 3000;
    if (cands.length > maxCandidates) {
      cands = cands.sort((a, b) => b.s - a.s).slice(0, maxCandidates);
    }

    // Refine each candidate at full resolution, searching the neighbourhood the
    // downsample made ambiguous.
    for (const c of cands) {
      let best = -1, bx = 0, by = 0;
      const x0 = c.x * factor, y0 = c.y * factor;
      for (let dy = -factor; dy <= factor; dy++) {
        for (let dx = -factor; dx <= factor; dx++) {
          const s = znccAt(image, tpl, ft.mean, ft.sd, x0 + dx, y0 + dy);
          if (s > best) { best = s; bx = x0 + dx; by = y0 + dy; }
        }
      }
      if (best >= threshold) {
        out.push({ x: bx, y: by, width: tpl.width, height: tpl.height, score: best, rotation: angle });
      }
    }
  }

  return suppressOverlaps(out).slice(0, limit);
}

/**
 * Non-maximum suppression: one symbol produces many near-identical hits (and one
 * per rotation for a symmetric symbol). Keep the best of each overlapping
 * cluster, so the count in the results equals the count on the sheet.
 */
export function suppressOverlaps(matches: Match[], overlapRatio = 0.3): Match[] {
  const kept: Match[] = [];
  for (const m of [...matches].sort((a, b) => b.score - a.score)) {
    if (!kept.some((k) => overlaps(k, m) > overlapRatio)) kept.push(m);
  }
  return kept.sort((a, b) => a.y - b.y || a.x - b.x);
}

/** Intersection over the smaller area — robust when rotations differ in size. */
function overlaps(a: Match, b: Match): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.min(a.width * a.height, b.width * b.height);
}

/**
 * Compute ZNCC similarity in `[-1, 1]` between two grayscale patches using
 * nearest-neighbor resampling when dimensions differ.
 */
export function scorePatchZncc(a: Gray, b: Gray): number {
  const w = Math.max(1, Math.min(a.width, b.width));
  const h = Math.max(1, Math.min(a.height, b.height));
  const n = w * h;
  let sumA = 0;
  let sumB = 0;
  const sa = new Float32Array(n);
  const sb = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const ay = Math.min(a.height - 1, Math.floor((y * a.height) / h));
    const by = Math.min(b.height - 1, Math.floor((y * b.height) / h));
    for (let x = 0; x < w; x++) {
      const ax = Math.min(a.width - 1, Math.floor((x * a.width) / w));
      const bx = Math.min(b.width - 1, Math.floor((x * b.width) / w));
      const va = a.data[ay * a.width + ax] ?? 0;
      const vb = b.data[by * b.width + bx] ?? 0;
      const idx = y * w + x;
      sa[idx] = va;
      sb[idx] = vb;
      sumA += va;
      sumB += vb;
    }
  }
  const meanA = sumA / n;
  const meanB = sumB / n;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < n; i++) {
    const da = sa[i]! - meanA;
    const db = sb[i]! - meanB;
    num += da * db;
    denA += da * da;
    denB += db * db;
  }
  const den = Math.sqrt(denA * denB);
  return den < 1e-6 ? 0 : num / den;
}

/**
 * Reject candidate visual hits whose patch resembles any user-marked negative
 * example closely enough (within `margin` of or exceeding the positive score).
 */
export function rejectNegativeMatches<T extends { score: number; patch?: Gray }>(
  hits: readonly T[],
  negatives: readonly Gray[],
  margin = 0.04,
): { kept: T[]; rejectedCount: number } {
  if (!negatives.length) return { kept: [...hits], rejectedCount: 0 };
  const kept: T[] = [];
  let rejectedCount = 0;
  for (const hit of hits) {
    if (!hit.patch) {
      kept.push(hit);
      continue;
    }
    let bad = false;
    for (const neg of negatives) {
      if (scorePatchZncc(hit.patch, neg) >= hit.score - margin) {
        bad = true;
        break;
      }
    }
    if (bad) rejectedCount++;
    else kept.push(hit);
  }
  return { kept, rejectedCount };
}
