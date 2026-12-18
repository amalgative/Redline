/**
 * Compare Documents — the pixel-difference core (Feature_list.md §275, §172).
 *
 * Two rasters of the same sheet go in; a list of rectangular regions where they
 * disagree comes out, which the runner turns into revision clouds. Everything
 * here is plain typed-array maths over `Gray` images so it can be tested without
 * a canvas — the same split `visualMatch.ts` uses, and for the same reason.
 *
 * ## Why a naive XOR is useless, and what replaces it
 *
 * Comparing two plots of a drawing pixel-by-pixel lights up **every line in the
 * document**. Nothing needs to have changed: the two rasterizations antialias
 * edges differently, and a half-point of registration error puts every stroke
 * one pixel off. The difference image is then a perfect wireframe of the
 * drawing, which tells you nothing.
 *
 * So a pixel is not "changed" because the other image disagrees *at that pixel*;
 * it is changed because the other image has **no ink anywhere within
 * `tolerance` pixels of it**. That is a morphological test — `A ∧ ¬dilate(B)` —
 * and it is the whole trick:
 *
 * - An antialiased edge is within a pixel of the real edge → not a difference.
 * - A stroke shifted by two pixels is still covered → not a difference.
 * - A line that *moved across the sheet*, or a note that was deleted, has no
 *   ink near it in the other plot → a difference.
 *
 * `tolerance` is therefore the single most important number here: it is how much
 * misregistration to forgive, in pixels of the compare raster, and it trades
 * missed hairline moves against noise.
 *
 * ## Direction matters
 *
 * The test is asymmetric, so it runs both ways. Ink in the old plot with nothing
 * near it in the new one was **removed**; ink in the new plot with nothing near
 * it in the old one was **added**. Both land in the same cluster when they are
 * in the same place, because a modified detail is one thing to review, not two
 * overlapping clouds.
 */

import type { Gray } from "../search/visualMatch";
import type { Affine } from "./registration";

/** A binary ink mask: 1 = ink, 0 = paper. Row-major, `width * height`. */
export type Mask = Uint8Array;

/** One region where the two rasters disagree, in pixels of the FIRST raster. */
export interface DiffRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Pixels present only in the second raster. */
  added: number;
  /** Pixels present only in the first raster. */
  removed: number;
  /** `"changed"` when the region holds both — a detail that was redrawn. */
  kind: "added" | "removed" | "changed";
}

export interface DiffOptions {
  /**
   * Grey level below which a pixel counts as ink, 0…255. Paper is 255 and
   * linework is 0; the default sits high enough to keep light hatching and
   * screened text, which are real content and are routinely what changed.
   */
  inkThreshold: number;
  /**
   * How far ink may move and still be "the same ink", in raster pixels. Below
   * ~1 every antialiased edge is a difference; far above it a genuinely moved
   * line hides inside its own tolerance.
   */
  tolerance: number;
  /** Cluster grid, in pixels. Clusters are found on this grid, not per pixel. */
  cell: number;
  /**
   * How far apart two changed areas may be and still be ONE region, in raster
   * pixels. This is what makes a revised detail a single cloud instead of a
   * cloud per stroke — and, set too high, what merges two unrelated notes into
   * a cloud around half the sheet.
   *
   * It is stated as a DISTANCE rather than as the dilation radius it becomes,
   * because the radius grows from both sides: a radius of 3 cells on an 8px grid
   * joins things 48px apart, which is not what "gap: 3" reads as.
   */
  gap: number;
  /** Discard clusters holding fewer changed pixels than this. */
  minPixels: number;
  /** Largest translation to correct automatically, in raster pixels. 0 = off. */
  maxShift: number;
  /**
   * §171 — an explicit registration, in RASTER PIXELS, mapping a pixel of the
   * ORIGINAL's frame to the pixel of the REVISED that belongs there.
   *
   * ⚠ **Already in raster space, and already in that direction.** This module is
   * pure and knows nothing about points, page heights or Y-up; the caller
   * converts with `registration.rasterAlign` — see the warning there about what
   * a point-space transform does when applied to pixels.
   *
   * ⚠ When present, `maxShift`'s automatic offset search is SKIPPED rather than
   * combined. Auto-alignment answers "how far did this drift"; a registration is
   * the user stating the correspondence, and letting the estimator nudge it
   * afterwards would silently overrule them by up to `maxShift` pixels.
   */
  align?: Affine;
  /**
   * Cap on regions returned. A comparison of two unrelated sheets produces
   * thousands, which is not a review — it is a stalled application. When the cap
   * bites, the LARGEST regions are kept and `truncated` says so.
   */
  maxRegions: number;
}

/**
 * Defaults are stated for the compare raster's 2 px/pt, so they are readable as
 * drawing distances: tolerance 2px = 1pt of registration slack, gap 20px = 10pt,
 * which is about the spacing inside one revised dimension string and well under
 * the spacing between two unrelated notes.
 */
export const DEFAULT_DIFF_OPTIONS: DiffOptions = {
  inkThreshold: 200,
  tolerance: 2,
  cell: 4,
  gap: 20,
  minPixels: 12,
  maxShift: 24,
  maxRegions: 400,
};

export interface DiffResult {
  regions: DiffRegion[];
  /** Translation applied to the second raster to register it, in pixels. */
  offset: { dx: number; dy: number };
  /** Totals BEFORE `maxRegions` truncation, so a capped run still reports honestly. */
  addedPixels: number;
  removedPixels: number;
  /** True when `maxRegions` dropped regions that were really found. */
  truncated: boolean;
  /** How many regions were dropped by the cap. */
  droppedRegions: number;
}

/** Grey image → ink mask. */
export function inkMask(img: Gray, threshold: number): Mask {
  const out = new Uint8Array(img.width * img.height);
  for (let i = 0; i < out.length; i++) out[i] = img.data[i] < threshold ? 1 : 0;
  return out;
}

/**
 * Chebyshev (square) dilation by `r`, done as two 1-D passes.
 *
 * A max filter is separable, so a horizontal sweep followed by a vertical one
 * gives the square structuring element for the price of two linear passes —
 * which matters, because the sheets this runs on are tens of megapixels.
 *
 * Each 1-D pass is a two-sweep nearest-ink distance rather than a sliding
 * window: forward for the nearest ink to the left, backward for the nearest to
 * the right, then keep the pixel if either is within `r`. That is O(n) and
 * independent of `r`.
 */
export function dilate(mask: Mask, width: number, height: number, r: number): Mask {
  if (r <= 0) return mask.slice();
  const horiz = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let last = -1e9;
    for (let x = 0; x < width; x++) {
      if (mask[row + x]) last = x;
      horiz[row + x] = x - last <= r ? 1 : 0;
    }
    let next = 1e9;
    for (let x = width - 1; x >= 0; x--) {
      if (mask[row + x]) next = x;
      if (next - x <= r) horiz[row + x] = 1;
    }
  }
  const out = new Uint8Array(mask.length);
  const lastRow = new Int32Array(width).fill(-1e9);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (horiz[row + x]) lastRow[x] = y;
      if (y - lastRow[x]! <= r) out[row + x] = 1;
    }
  }
  const nextRow = new Int32Array(width).fill(1e9);
  for (let y = height - 1; y >= 0; y--) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (horiz[row + x]) nextRow[x] = y;
      if (nextRow[x]! - y <= r) out[row + x] = 1;
    }
  }
  return out;
}

/** Ink at (x, y) of `mask`, with anything outside the image read as paper. */
function at(mask: Mask, width: number, height: number, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= width || y >= height) return 0;
  return mask[y * width + x];
}

/**
 * The translation of `b` onto `a` that puts the most ink on top of ink.
 *
 * Two plots of the same sheet from the same CAD system usually register exactly,
 * but a re-plot, a scan, or a different page box shifts everything by a few
 * points — and an unregistered compare clouds the entire drawing, which reads as
 * "the tool is broken" rather than "the pages are offset".
 *
 * Ink overlap is the score because a drawing is nearly all white: overlapping
 * *paper* is free and tells you nothing, while overlapping ink only happens when
 * the linework lines up. The search runs on a downsampled pair (ink is dilated
 * first so a stroke survives the downsample) and is deliberately bounded — this
 * corrects registration, it does not go looking for the page somewhere else.
 *
 * ⚠ **The answer is quantized to `step`**, so up to `step / 2` pixels of offset
 * survive registration. That is deliberate rather than unfinished: refining to
 * the exact pixel means scoring shifts on the full-resolution masks, which is
 * ~81 passes over a 26-megapixel sheet, and the residual is already inside the
 * default `tolerance`. Raising `step` past `2 × tolerance` would NOT be safe.
 */
export function estimateOffset(
  a: Mask,
  b: Mask,
  width: number,
  height: number,
  maxShift: number,
  step = 4,
): { dx: number; dy: number } {
  if (maxShift <= 0) return { dx: 0, dy: 0 };
  const f = Math.max(1, Math.round(step));
  const sw = Math.max(1, Math.floor(width / f));
  const sh = Math.max(1, Math.floor(height / f));
  // Dilate before downsampling: a one-pixel line sampled every f pixels is
  // mostly missed, and a scoring function fed empty masks has no maximum.
  const ad = shrink(dilate(a, width, height, f - 1), width, height, f, sw, sh);
  const bd = shrink(dilate(b, width, height, f - 1), width, height, f, sw, sh);
  const range = Math.max(1, Math.round(maxShift / f));

  let bestX = 0;
  let bestY = 0;
  let bestScore = -1;
  for (let sy = -range; sy <= range; sy++) {
    for (let sx = -range; sx <= range; sx++) {
      let score = 0;
      for (let y = 0; y < sh; y++) {
        const ty = y + sy;
        if (ty < 0 || ty >= sh) continue;
        const arow = y * sw;
        const brow = ty * sw;
        for (let x = 0; x < sw; x++) {
          const tx = x + sx;
          if (tx < 0 || tx >= sw) continue;
          if (ad[arow + x] && bd[brow + tx]) score++;
        }
      }
      // Ties keep the SMALLER shift: with no evidence either way, not moving the
      // page is the honest answer.
      const closer = Math.abs(sx) + Math.abs(sy) < Math.abs(bestX) + Math.abs(bestY);
      if (score > bestScore || (score === bestScore && closer)) {
        bestScore = score;
        bestX = sx;
        bestY = sy;
      }
    }
  }
  if (bestScore <= 0) return { dx: 0, dy: 0 };
  return { dx: bestX * f, dy: bestY * f };
}

/** Downsample a mask by `f`, keeping a cell that holds any ink. */
function shrink(mask: Mask, width: number, height: number, f: number, sw: number, sh: number): Mask {
  const out = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      let hit = 0;
      for (let dy = 0; dy < f && !hit; dy++) {
        const sy = y * f + dy;
        if (sy >= height) break;
        for (let dx = 0; dx < f; dx++) {
          const sx = x * f + dx;
          if (sx >= width) break;
          if (mask[sy * width + sx]) {
            hit = 1;
            break;
          }
        }
      }
      out[y * sw + x] = hit;
    }
  }
  return out;
}

/**
 * Compare two rasters.
 *
 * Everything is expressed in `a`'s pixel frame; `b` is read through the
 * estimated offset, and where `b` has no pixel at all it reads as paper — so a
 * page that is genuinely shorter shows its missing strip as removed content
 * rather than being silently ignored.
 */
export function diffRasters(a: Gray, b: Gray, options: Partial<DiffOptions> = {}): DiffResult {
  const opt = { ...DEFAULT_DIFF_OPTIONS, ...options };
  const width = a.width;
  const height = a.height;

  const inkA = inkMask(a, opt.inkThreshold);
  const inkBRaw = inkMask(b, opt.inkThreshold);

  // Register in a common frame first: resample b into a's frame, so every later
  // step is a plain same-size comparison and the offset exists in one place.
  // ⚠ A registration REPLACES the offset search — see `DiffOptions.align`. The
  // reported offset is then zero, because the correspondence is the transform,
  // not a translation, and `regionsToClouds` is given the same transform.
  const sameDims = b.width === width && b.height === height;
  const offset = opt.align
    ? { dx: 0, dy: 0 }
    : estimateOffset(
        inkA,
        sameDims ? inkBRaw : resampleInto(inkBRaw, b.width, b.height, width, height, 0, 0),
        width,
        height,
        opt.maxShift,
      );
  const inkB =
    !opt.align && sameDims && offset.dx === 0 && offset.dy === 0
      ? inkBRaw
      : resampleInto(inkBRaw, b.width, b.height, width, height, offset.dx, offset.dy, opt.align);

  const dilA = dilate(inkA, width, height, opt.tolerance);
  const dilB = dilate(inkB, width, height, opt.tolerance);

  const removed = new Uint8Array(inkA.length);
  const added = new Uint8Array(inkA.length);
  let removedPixels = 0;
  let addedPixels = 0;
  for (let i = 0; i < inkA.length; i++) {
    if (inkA[i] && !dilB[i]) {
      removed[i] = 1;
      removedPixels++;
    }
    if (inkB[i] && !dilA[i]) {
      added[i] = 1;
      addedPixels++;
    }
  }

  const regions = cluster(added, removed, width, height, opt);
  // Reading order down the sheet, so the Markups List runs the way someone reads
  // a drawing rather than in whatever order the label pass happened to assign.
  regions.sort((p, q) => p.y - q.y || p.x - q.x);

  let truncated = false;
  let droppedRegions = 0;
  let kept = regions;
  if (regions.length > opt.maxRegions) {
    const bySize = [...regions].sort((p, q) => q.added + q.removed - (p.added + p.removed));
    const keep = new Set(bySize.slice(0, opt.maxRegions));
    kept = regions.filter((r) => keep.has(r));
    truncated = true;
    droppedRegions = regions.length - kept.length;
  }

  return { regions: kept, offset, addedPixels, removedPixels, truncated, droppedRegions };
}

/** Read `src` (its own size) into a `dw × dh` frame, shifted by (dx, dy). */
function resampleInto(
  src: Mask,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
  dx: number,
  dy: number,
  /** §171 — when given, replaces the translation entirely (see `DiffOptions.align`). */
  align?: Affine,
): Mask {
  const out = new Uint8Array(dw * dh);
  if (align) {
    for (let y = 0; y < dh; y++) {
      for (let x = 0; x < dw; x++) {
        // ⚠ Nearest-neighbour on an INK MASK, deliberately. The mask is already
        // 0/1, so interpolating would invent grey that the threshold has just
        // removed — and a half-lit pixel is not "half changed".
        const sx = align.a * x + align.c * y + align.e;
        const sy = align.b * x + align.d * y + align.f;
        out[y * dw + x] = at(src, sw, sh, Math.round(sx), Math.round(sy));
      }
    }
    return out;
  }
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      out[y * dw + x] = at(src, sw, sh, x + dx, y + dy);
    }
  }
  return out;
}

/**
 * Changed pixels → rectangular regions.
 *
 * Clustering happens on a coarse CELL grid rather than per pixel. Two reasons,
 * and the second is the one that matters: a cell grid makes connected-component
 * labelling cheap on a 26-megapixel sheet, and it means a cluster is a *region
 * of the drawing* rather than a stroke — a revised door schedule should be one
 * cloud, not forty.
 *
 * `gap` is applied by dilating the hot-cell grid before labelling but taking the
 * bounding boxes from the ORIGINAL hot cells. So the gap decides what merges,
 * and never inflates the box around something that did not change.
 */
function cluster(
  added: Mask,
  removed: Mask,
  width: number,
  height: number,
  opt: DiffOptions,
): DiffRegion[] {
  const cell = Math.max(1, Math.round(opt.cell));
  const cw = Math.ceil(width / cell);
  const ch = Math.ceil(height / cell);
  const hot = new Uint8Array(cw * ch);
  const cellAdded = new Int32Array(cw * ch);
  const cellRemoved = new Int32Array(cw * ch);

  for (let y = 0; y < height; y++) {
    const cy = (y / cell) | 0;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!added[i] && !removed[i]) continue;
      const c = cy * cw + ((x / cell) | 0);
      if (added[i]) cellAdded[c]++;
      if (removed[i]) cellRemoved[c]++;
      hot[c] = 1;
    }
  }

  // The reach is shared between the two sides that have to meet, hence the ÷2.
  const grown = dilate(hot, cw, ch, Math.max(0, Math.round(opt.gap / (2 * cell))));
  const visited = new Uint8Array(cw * ch);
  const stack: number[] = [];
  const regions: DiffRegion[] = [];

  for (let start = 0; start < grown.length; start++) {
    if (!grown[start] || visited[start]) continue;
    visited[start] = 1;
    stack.length = 0;
    stack.push(start);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let a = 0;
    let r = 0;
    while (stack.length) {
      const c = stack.pop() as number;
      const cx = c % cw;
      const cy = (c / cw) | 0;
      // The BOX comes from cells that really changed; the walk spreads through
      // grown cells. A grown-only cell has no counts, so it cannot pad the box.
      if (hot[c]) {
        if (cx < minX) minX = cx;
        if (cy < minY) minY = cy;
        if (cx > maxX) maxX = cx;
        if (cy > maxY) maxY = cy;
        a += cellAdded[c];
        r += cellRemoved[c];
      }
      for (let ny = cy - 1; ny <= cy + 1; ny++) {
        if (ny < 0 || ny >= ch) continue;
        for (let nx = cx - 1; nx <= cx + 1; nx++) {
          if (nx < 0 || nx >= cw) continue;
          const n = ny * cw + nx;
          if (grown[n] && !visited[n]) {
            visited[n] = 1;
            stack.push(n);
          }
        }
      }
    }
    if (a + r < opt.minPixels || minX === Infinity) continue;
    regions.push({
      x: minX * cell,
      y: minY * cell,
      width: Math.min(width, (maxX + 1) * cell) - minX * cell,
      height: Math.min(height, (maxY + 1) * cell) - minY * cell,
      added: a,
      removed: r,
      kind: a && r ? "changed" : a ? "added" : "removed",
    });
  }
  return regions;
}
