import type { Gray } from "../search/visualMatch";
import { estimateOffset, inkMask } from "./pixelDiff";

export interface SlipSheetPair {
  curPage: number;
  curLabel: string;
  newPage: number;
  newLabel: string;
  matchedBy: "label" | "index";
}

export interface SlipSheetPlanSummary {
  pairs: SlipSheetPair[];
  unmatchedNewPages: number;
  untouchedCurPages: number;
}

/**
 * Compute page replacement pairs between the current PDF and an incoming revision.
 * Shared between Plan Room check-in execution and the pre-check-in visual diff preview.
 */
export function planSlipSheetPairs(
  curLabels: readonly (string | null | undefined)[],
  curCount: number,
  newLabels: readonly (string | null | undefined)[],
  newCount: number,
  matchByLabel: boolean,
): SlipSheetPlanSummary {
  const origMap = new Map<string, number>();
  for (let i = 0; i < curCount; i++) {
    const norm = curLabels[i]?.trim().toLowerCase();
    if (norm && !origMap.has(norm)) origMap.set(norm, i);
  }

  const pairs: SlipSheetPair[] = [];
  const usedTargets = new Set<number>();
  let unmatchedNewPages = 0;

  for (let rIdx = 0; rIdx < newCount; rIdx++) {
    const rRaw = newLabels[rIdx]?.trim();
    const rNorm = rRaw?.toLowerCase();
    const mapped = matchByLabel && rNorm ? origMap.get(rNorm) : undefined;
    const targetPage = mapped !== undefined ? mapped : (rIdx < curCount ? rIdx : -1);
    if (targetPage >= 0 && !usedTargets.has(targetPage)) {
      usedTargets.add(targetPage);
      const cRaw = curLabels[targetPage]?.trim();
      pairs.push({
        curPage: targetPage,
        curLabel: cRaw || `p.${targetPage + 1}`,
        newPage: rIdx,
        newLabel: rRaw || `p.${rIdx + 1}`,
        matchedBy: mapped !== undefined ? "label" : "index",
      });
    } else {
      unmatchedNewPages++;
    }
  }

  return {
    pairs,
    unmatchedNewPages,
    untouchedCurPages: Math.max(0, curCount - usedTargets.size),
  };
}

export type SlipSheetDiffMode = "overlay" | "sideBySide" | "swipe";

export interface VisualDiffImage {
  width: number;
  height: number;
  rgba: Uint8ClampedArray<ArrayBuffer>;
  addedPixels: number;
  removedPixels: number;
  unchangedPixels: number;
  changedPct: number;
  offset: { dx: number; dy: number };
}

/**
 * Downsample a grayscale raster to fit within `maxDim` on its long side so
 * modal preview `<canvas>` painting stays fast even on large E-size sheets.
 */
export function downsampleGray(src: Gray, maxDim = 900): Gray {
  const longSide = Math.max(src.width, src.height);
  if (longSide <= maxDim || longSide === 0) return src;
  const scale = maxDim / longSide;
  const w = Math.max(1, Math.round(src.width * scale));
  const h = Math.max(1, Math.round(src.height * scale));
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(src.height - 1, Math.floor((y * src.height) / h));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(src.width - 1, Math.floor((x * src.width) / w));
      out[y * w + x] = src.data[sy * src.width + sx]!;
    }
  }
  return { width: w, height: h, data: out };
}

/**
 * Compose an RGBA diff preview from two grayscale page rasters without
 * mutating or detaching caller buffers.
 *
 * - `overlay`: red = removed old ink, blue = added new ink, soft gray = unchanged ink.
 * - `sideBySide`: left = old sheet (tinted warm when removed), right = new sheet (tinted blue when added).
 */
export function composeVisualDiffRgba(
  oldGrayInput: Gray,
  newGrayInput: Gray,
  opts: { mode?: SlipSheetDiffMode; threshold?: number; maxDim?: number; autoAlign?: boolean; maxShift?: number } = {},
): VisualDiffImage {
  const mode = opts.mode ?? "overlay";
  const threshold = opts.threshold ?? 210;
  const maxDim = opts.maxDim ?? 840;
  const oldGray = downsampleGray(oldGrayInput, maxDim);
  const newGray = downsampleGray(newGrayInput, maxDim);

  const w = Math.max(oldGray.width, newGray.width);
  const h = Math.max(oldGray.height, newGray.height);

  let offset = { dx: 0, dy: 0 };
  if (opts.autoAlign) {
    const oldSrcMask = inkMask(oldGray, threshold);
    const newSrcMask = inkMask(newGray, threshold);
    const padToFrame = (src: Uint8Array, sw: number, sh: number): Uint8Array => {
      if (sw === w && sh === h) return src;
      const out = new Uint8Array(w * h);
      for (let y = 0; y < sh; y++) {
        out.set(src.subarray(y * sw, y * sw + sw), y * w);
      }
      return out;
    };
    const maxShift = opts.maxShift ?? Math.max(8, Math.round(Math.min(w, h) * 0.04));
    offset = estimateOffset(
      padToFrame(oldSrcMask, oldGray.width, oldGray.height),
      padToFrame(newSrcMask, newGray.width, newGray.height),
      w,
      h,
      maxShift,
    );
  }

  let addedPixels = 0;
  let removedPixels = 0;
  let unchangedPixels = 0;

  const sampleNew = (x: number, y: number): number => {
    const nx = x + offset.dx;
    const ny = y + offset.dy;
    return nx >= 0 && ny >= 0 && nx < newGray.width && ny < newGray.height
      ? newGray.data[ny * newGray.width + nx]!
      : 255;
  };

  if (mode === "sideBySide") {
    const gap = 8;
    const outW = w * 2 + gap;
    const buf = new ArrayBuffer(outW * h * 4);
    const rgba = new Uint8ClampedArray(buf);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const oldVal = x < oldGray.width && y < oldGray.height ? oldGray.data[y * oldGray.width + x]! : 255;
        const newVal = sampleNew(x, y);
        const oldInk = oldVal < threshold;
        const newInk = newVal < threshold;
        if (oldInk && !newInk) removedPixels++;
        else if (newInk && !oldInk) addedPixels++;
        else if (oldInk && newInk) unchangedPixels++;

        const leftOff = (y * outW + x) * 4;
        if (oldInk && !newInk) {
          rgba[leftOff] = 217;
          rgba[leftOff + 1] = 45;
          rgba[leftOff + 2] = 45;
        } else {
          rgba[leftOff] = oldVal;
          rgba[leftOff + 1] = oldVal;
          rgba[leftOff + 2] = oldVal;
        }
        rgba[leftOff + 3] = 255;

        const rightOff = (y * outW + (w + gap + x)) * 4;
        if (newInk && !oldInk) {
          rgba[rightOff] = 36;
          rgba[rightOff + 1] = 107;
          rgba[rightOff + 2] = 217;
        } else {
          rgba[rightOff] = newVal;
          rgba[rightOff + 1] = newVal;
          rgba[rightOff + 2] = newVal;
        }
        rgba[rightOff + 3] = 255;
      }
      for (let gx = w; gx < w + gap; gx++) {
        const off = (y * outW + gx) * 4;
        rgba[off] = 200;
        rgba[off + 1] = 204;
        rgba[off + 2] = 212;
        rgba[off + 3] = 255;
      }
    }
    const inkUnion = addedPixels + removedPixels + unchangedPixels;
    return {
      width: outW,
      height: h,
      rgba,
      addedPixels,
      removedPixels,
      unchangedPixels,
      changedPct: inkUnion > 0 ? ((addedPixels + removedPixels) / inkUnion) * 100 : 0,
      offset,
    };
  }

  const buf = new ArrayBuffer(w * h * 4);
  const rgba = new Uint8ClampedArray(buf);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const oldVal = x < oldGray.width && y < oldGray.height ? oldGray.data[y * oldGray.width + x]! : 255;
      const newVal = sampleNew(x, y);
      const oldInk = oldVal < threshold;
      const newInk = newVal < threshold;
      const off = (y * w + x) * 4;
      if (oldInk && !newInk) {
        removedPixels++;
        rgba[off] = 217;
        rgba[off + 1] = 45;
        rgba[off + 2] = 45;
      } else if (newInk && !oldInk) {
        addedPixels++;
        rgba[off] = 36;
        rgba[off + 1] = 107;
        rgba[off + 2] = 217;
      } else if (oldInk && newInk) {
        unchangedPixels++;
        rgba[off] = 115;
        rgba[off + 1] = 115;
        rgba[off + 2] = 120;
      } else {
        rgba[off] = 255;
        rgba[off + 1] = 255;
        rgba[off + 2] = 255;
      }
      rgba[off + 3] = 255;
    }
  }
  const inkUnion = addedPixels + removedPixels + unchangedPixels;
  return {
    width: w,
    height: h,
    rgba,
    addedPixels,
    removedPixels,
    unchangedPixels,
    changedPct: inkUnion > 0 ? ((addedPixels + removedPixels) / inkUnion) * 100 : 0,
    offset,
  };
}

/**
 * Render an interactive before/after swipe curtain comparing `oldGray` (left of
 * `splitFraction`) against `newGray` (right of `splitFraction`) with a crisp divider line.
 */
export function composeSwipeDiffRgba(
  oldGray: Gray,
  newGray: Gray,
  splitFraction: number,
  opts?: { maxDim?: number },
): VisualDiffImage {
  const maxDim = opts?.maxDim ?? 900;
  const gOld = downsampleGray(oldGray, maxDim);
  const gNew = downsampleGray(newGray, maxDim);
  const w = Math.max(gOld.width, gNew.width);
  const h = Math.max(gOld.height, gNew.height);
  const split = Math.max(0, Math.min(1, Number.isFinite(splitFraction) ? splitFraction : 0.5));
  const cutX = Math.max(0, Math.min(w - 1, Math.round(w * split)));

  const buf = new ArrayBuffer(w * h * 4);
  const rgba = new Uint8ClampedArray(buf);
  let addedPixels = 0;
  let removedPixels = 0;
  let unchangedPixels = 0;
  const threshold = 210;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const oldVal = x < gOld.width && y < gOld.height ? gOld.data[y * gOld.width + x]! : 255;
      const newVal = x < gNew.width && y < gNew.height ? gNew.data[y * gNew.width + x]! : 255;
      const oldInk = oldVal < threshold;
      const newInk = newVal < threshold;
      if (oldInk && !newInk) removedPixels++;
      else if (newInk && !oldInk) addedPixels++;
      else if (oldInk && newInk) unchangedPixels++;

      const off = (y * w + x) * 4;
      if (x === cutX) {
        rgba[off] = 229;
        rgba[off + 1] = 72;
        rgba[off + 2] = 77;
        rgba[off + 3] = 255;
      } else {
        const v = x < cutX ? oldVal : newVal;
        rgba[off] = v;
        rgba[off + 1] = v;
        rgba[off + 2] = v;
        rgba[off + 3] = 255;
      }
    }
  }
  const inkUnion = addedPixels + removedPixels + unchangedPixels;
  return {
    width: w,
    height: h,
    rgba,
    addedPixels,
    removedPixels,
    unchangedPixels,
    changedPct: inkUnion > 0 ? ((addedPixels + removedPixels) / inkUnion) * 100 : 0,
    offset: { dx: 0, dy: 0 },
  };
}
