import type { Gray } from "../search/visualMatch";
import type { Point } from "../scene/markup";
import {
  DEFAULT_FILL_OPTIONS,
  INK_EDGE_PX,
  dilateMask,
  outsetRing,
  simplifyRing,
  traceBoundary,
} from "./dynamicFill";

export interface AutoRoomSegmentOptions {
  /** Grey level below which a pixel is ink (wall), 0..255. */
  inkThreshold: number;
  /** Seal doorway/hairline gaps up to this many raster pixels. */
  gapClose: number;
  /** Push traced boundary outward by this many pixels (defaults to gapClose + INK_EDGE_PX). */
  outset?: number;
  /** Douglas-Peucker simplification tolerance in pixels. */
  simplify: number;
  /** Discard any region larger than this fraction of the page. */
  maxRoomFraction: number;
  /** Discard tiny noise/text cavities smaller than this many pixels. */
  minRoomPixels: number;
  /** Maximum number of rooms returned, sorted by descending area. */
  maxRooms: number;
  /** Minimum solidity (area / boundingBoxArea) to reject thin titleblock slivers. */
  minSolidity: number;
}

export interface SegmentedRoom {
  polygon: Point[];
  pixels: number;
  bbox: [number, number, number, number];
  openingGaps: number;
}

export const DEFAULT_AUTO_ROOM_OPTIONS: AutoRoomSegmentOptions = {
  inkThreshold: DEFAULT_FILL_OPTIONS.inkThreshold,
  gapClose: 2,
  simplify: 1.5,
  maxRoomFraction: 0.32,
  minRoomPixels: 2400,
  maxRooms: 60,
  minSolidity: 0.18,
};

/**
 * Pure-TS single-pass O(W×H) floor-plan room segmentation mirroring Rust's
 * `dynamic_fill::segment_rooms_from_ink`.
 */
export function segmentFloorPlanRooms(
  img: Gray,
  options: Partial<AutoRoomSegmentOptions> = {},
): SegmentedRoom[] {
  const { width, height } = img;
  if (width < 16 || height < 16 || img.data.length !== width * height) return [];

  const inkThreshold = options.inkThreshold ?? DEFAULT_AUTO_ROOM_OPTIONS.inkThreshold;
  const gapClose = options.gapClose ?? DEFAULT_AUTO_ROOM_OPTIONS.gapClose;
  const outset = options.outset ?? gapClose + INK_EDGE_PX;
  const simplify = options.simplify ?? DEFAULT_AUTO_ROOM_OPTIONS.simplify;
  const maxFraction = Math.min(0.95, Math.max(0.02, options.maxRoomFraction ?? DEFAULT_AUTO_ROOM_OPTIONS.maxRoomFraction));
  const minPixels = Math.max(64, options.minRoomPixels ?? DEFAULT_AUTO_ROOM_OPTIONS.minRoomPixels);
  const maxRooms = Math.min(200, Math.max(1, options.maxRooms ?? DEFAULT_AUTO_ROOM_OPTIONS.maxRooms));
  const minSolidity = Math.min(0.95, Math.max(0.05, options.minSolidity ?? DEFAULT_AUTO_ROOM_OPTIONS.minSolidity));
  const maxPixels = Math.floor(width * height * maxFraction);

  const len = width * height;
  const rawInk = new Uint8Array(len);
  for (let i = 0; i < len; i++) rawInk[i] = img.data[i]! < inkThreshold ? 1 : 0;
  const ink = gapClose > 0 ? dilateMask(rawInk, width, height, gapClose) : rawInk;

  const visited = new Uint8Array(len);
  const stack: number[] = [];

  interface Comp {
    pixels: number[];
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    openingGaps: number;
  }
  const comps: Comp[] = [];

  for (let start = 0; start < len; start++) {
    if (ink[start] || visited[start]) continue;
    visited[start] = 1;
    stack.length = 0;
    stack.push(start);

    const pts: number[] = [];
    let touchesBorder = false;
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    let gapPixels = 0;

    while (stack.length > 0) {
      const i = stack.pop()!;
      const x = i % width;
      const y = (i / width) | 0;
      if (x === 0 || y === 0 || x + 1 === width || y + 1 === height) touchesBorder = true;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      pts.push(i);

      const checkNbr = (j: number) => {
        if (!ink[j]) {
          if (!visited[j]) {
            visited[j] = 1;
            stack.push(j);
          }
        } else if (!rawInk[j]) {
          gapPixels++;
        }
      };

      if (x > 0) checkNbr(i - 1);
      if (x + 1 < width) checkNbr(i + 1);
      if (y > 0) checkNbr(i - width);
      if (y + 1 < height) checkNbr(i + width);
    }

    if (touchesBorder) continue;
    const count = pts.length;
    if (count < minPixels || count > maxPixels) continue;
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    if (bw < 16 || bh < 16) continue;
    const solidity = count / (bw * bh);
    if (solidity < minSolidity) continue;

    const gapClusterSpan = Math.max(6, Math.max(1, gapClose) * 4);
    const openingGaps =
      gapPixels >= gapClusterSpan
        ? Math.min(12, Math.max(1, Math.floor(gapPixels / (gapClusterSpan * 2))))
        : 0;

    comps.push({ pixels: pts, minX, minY, maxX, maxY, openingGaps });
  }

  comps.sort((a, b) => b.pixels.length - a.pixels.length);
  if (comps.length > maxRooms) comps.length = maxRooms;

  const out: SegmentedRoom[] = [];
  for (const c of comps) {
    const bw = c.maxX - c.minX + 1;
    const bh = c.maxY - c.minY + 1;
    const pad = 1;
    const lw = bw + pad * 2;
    const lh = bh + pad * 2;
    const localMask = new Uint8Array(lw * lh);
    for (let k = 0; k < c.pixels.length; k++) {
      const idx = c.pixels[k]!;
      const x = (idx % width) - c.minX + pad;
      const y = ((idx / width) | 0) - c.minY + pad;
      localMask[y * lw + x] = 1;
    }
    const ring = traceBoundary(localMask, lw, lh);
    const simplified = simplifyRing(ring, simplify);
    if (simplified.length < 3) continue;
    const poly = outset > 0 ? outsetRing(simplified, outset) : simplified;
    const ox = c.minX - pad;
    const oy = c.minY - pad;
    for (const p of poly) {
      p.x += ox;
      p.y += oy;
    }
    out.push({
      polygon: poly,
      pixels: c.pixels.length,
      bbox: [c.minX, c.minY, bw, bh],
      openingGaps: c.openingGaps,
    });
  }

  return out;
}

/**
 * Estimate the fraction of wall perimeter occupied by doorway/window openings
 * (capped at 35% so small closets never go negative).
 */
export function detectOpeningDeductionRatio(
  room: Pick<SegmentedRoom, "openingGaps">,
  perimeterPts: number,
  doorWidthPts = 21.6, // 3 ft at 1/8" = 1'-0" scale (9 pt/ft * 3 * 0.8)
): number {
  if (room.openingGaps <= 0 || perimeterPts <= 0) return 0;
  const raw = (room.openingGaps * doorWidthPts) / perimeterPts;
  return Math.min(0.35, Math.max(0, Number(raw.toFixed(3))));
}
