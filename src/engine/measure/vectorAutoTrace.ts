import { segmentsFromSubpaths, type ContentSegment, type SubpathBounds } from "../geometry/contentPoints";
import { newId, type AreaMarkup, type Point, type PolylengthMarkup } from "../scene/markup";
import type { DocCalibration } from "./calibration";
import { resolveCalibration } from "./calibration";

function polylineLength(points: readonly Point[]): number {
  let total = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    total += Math.hypot(points[i + 1]!.x - points[i]!.x, points[i + 1]!.y - points[i]!.y);
  }
  return total;
}

function areaOf(points: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

function formatLength(lengthPt: number, calibration: DocCalibration | null, page: number): string {
  const cal = calibration ? resolveCalibration(calibration, page) : null;
  if (cal && cal.scaleX > 0) {
    const val = lengthPt * cal.scaleX;
    return `${val.toFixed(1)} ${cal.unit}`;
  }
  return `${Math.round(lengthPt)} pt`;
}

function formatArea(areaPt2: number, calibration: DocCalibration | null, page: number): string {
  const cal = calibration ? resolveCalibration(calibration, page) : null;
  if (cal && cal.scaleX > 0 && cal.scaleY > 0) {
    const val = areaPt2 * cal.scaleX * cal.scaleY;
    return `${val.toFixed(1)} sq ${cal.unit}`;
  }
  return `${Math.round(areaPt2)} sq pt`;
}

export type VectorTraceMode = "auto" | "polylength" | "area";

export interface VectorTraceOptions {
  /** Maximum distance (pt) from seed point to initial vector segment. Default 24. */
  pickTolerancePt?: number;
  /** Maximum endpoint gap (pt) bridged when chaining connected CAD segments. Default 6. */
  connectTolerancePt?: number;
  /** Ignore segments shorter than this length (pt) to filter text/hatch noise. Default 8. */
  minSegmentLengthPt?: number;
  /** Maximum segments chained in a single trace. Default 400. */
  maxSegments?: number;
  /** Collinear simplification epsilon (pt). Default 0.75. */
  simplifyEpsilonPt?: number;
  /** Close polygon when start/end endpoints are within this gap (pt). Default 10. */
  closeTolerancePt?: number;
  /** Force open polylength, closed area, or auto-detect from loop closure. */
  mode?: VectorTraceMode;
}

export interface VectorTraceResult {
  id: string;
  points: Point[];
  isClosed: boolean;
  recommendedKind: "polylength" | "area";
  segmentCount: number;
  lengthPt: number;
  areaPt2: number;
  bounds: { x: number; y: number; width: number; height: number };
  label: string;
}

function dist(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function pointToSegmentDistance(p: Point, seg: ContentSegment): number {
  const dx = seg.b.x - seg.a.x;
  const dy = seg.b.y - seg.a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-9) return dist(p, seg.a);
  const t = Math.max(0, Math.min(1, ((p.x - seg.a.x) * dx + (p.y - seg.a.y) * dy) / len2));
  return Math.hypot(p.x - (seg.a.x + t * dx), p.y - (seg.a.y + t * dy));
}

function perpDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return dist(p, a);
  return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len;
}

/** Remove nearly collinear intermediate vertices along a traced CAD chain. */
function simplifyTracedPolyline(points: readonly Point[], epsilonPt = 0.75): Point[] {
  if (points.length <= 2) return points.map((p) => ({ x: p.x, y: p.y }));
  const out: Point[] = [{ x: points[0]!.x, y: points[0]!.y }];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = out[out.length - 1]!;
    const cur = points[i]!;
    const next = points[i + 1]!;
    if (perpDistance(cur, prev, next) > epsilonPt) {
      out.push({ x: cur.x, y: cur.y });
    }
  }
  const last = points[points.length - 1]!;
  if (dist(out[out.length - 1]!, last) > 0.1) out.push({ x: last.x, y: last.y });
  return out;
}

function boundsOf(points: readonly Point[]): { x: number; y: number; width: number; height: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, width: 0, height: 0 };
  return { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
}

function filterCadSegments(subpaths: readonly SubpathBounds[], minLenPt: number): ContentSegment[] {
  const raw = segmentsFromSubpaths(subpaths, 20_000);
  const out: ContentSegment[] = [];
  const seen = new Set<string>();
  for (const seg of raw) {
    if (dist(seg.a, seg.b) < minLenPt) continue;
    const ax = Math.round(seg.a.x * 2);
    const ay = Math.round(seg.a.y * 2);
    const bx = Math.round(seg.b.x * 2);
    const by = Math.round(seg.b.y * 2);
    const key = ax < bx || (ax === bx && ay <= by) ? `${ax},${ay}:${bx},${by}` : `${bx},${by}:${ax},${ay}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(seg);
  }
  return out;
}

function chainFromSegmentIndex(
  segments: readonly ContentSegment[],
  seedIdx: number,
  usedGlobal: Set<number>,
  connectTol: number,
  maxSegments: number,
): { points: Point[]; usedIndices: number[] } {
  const used = new Set<number>([seedIdx]);
  const seed = segments[seedIdx]!;
  const chain: Point[] = [{ x: seed.a.x, y: seed.a.y }, { x: seed.b.x, y: seed.b.y }];

  const extendEndpoint = (atEnd: boolean): boolean => {
    const tip = atEnd ? chain[chain.length - 1]! : chain[0]!;
    const prev = atEnd ? chain[chain.length - 2]! : chain[1]!;
    const dirX = tip.x - prev.x;
    const dirY = tip.y - prev.y;
    const dirLen = Math.hypot(dirX, dirY) || 1;
    const ux = dirX / dirLen;
    const uy = dirY / dirLen;

    let bestIdx = -1;
    let bestNext: Point | null = null;
    let bestScore = Infinity;

    for (let i = 0; i < segments.length; i++) {
      if (used.has(i) || usedGlobal.has(i)) continue;
      const seg = segments[i]!;
      const da = dist(tip, seg.a);
      const db = dist(tip, seg.b);
      const d = Math.min(da, db);
      if (d > connectTol) continue;
      const candidateNext = da <= db ? seg.b : seg.a;
      const nx = candidateNext.x - tip.x;
      const ny = candidateNext.y - tip.y;
      const nLen = Math.hypot(nx, ny);
      if (nLen < 1e-3) continue;
      // Prefer tighter endpoint join and smoother continuation (straight/90° CAD turns over acute spikes).
      const dot = (ux * nx + uy * ny) / nLen;
      const turnPenalty = (1 - dot) * 2.5;
      const score = d + turnPenalty;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
        bestNext = candidateNext;
      }
    }

    if (bestIdx < 0 || !bestNext) return false;
    used.add(bestIdx);
    if (atEnd) chain.push({ x: bestNext.x, y: bestNext.y });
    else chain.unshift({ x: bestNext.x, y: bestNext.y });
    return true;
  };

  while (used.size < maxSegments) {
    const grewEnd = extendEndpoint(true);
    const grewStart = used.size < maxSegments ? extendEndpoint(false) : false;
    if (!grewEnd && !grewStart) break;
  }

  return { points: chain, usedIndices: [...used] };
}

function finalizeTrace(
  id: string,
  rawPoints: readonly Point[],
  segmentCount: number,
  opts: VectorTraceOptions,
  calibration: DocCalibration | null,
  page: number,
): VectorTraceResult {
  const closeTol = opts.closeTolerancePt ?? 10;
  const simplifyEps = opts.simplifyEpsilonPt ?? 0.75;
  const first = rawPoints[0]!;
  const last = rawPoints[rawPoints.length - 1]!;
  const isClosed = rawPoints.length >= 4 && dist(first, last) <= closeTol;
  const cleaned = simplifyTracedPolyline(isClosed ? rawPoints.slice(0, -1) : rawPoints, simplifyEps);
  const finalPts = cleaned.length >= 2 ? cleaned : rawPoints.slice(0, 2);

  const closedLoop = isClosed && finalPts.length >= 3;
  const recommendedKind: "polylength" | "area" =
    opts.mode === "area"
      ? "area"
      : opts.mode === "polylength"
        ? "polylength"
        : closedLoop
          ? "area"
          : "polylength";

  const lengthPt = closedLoop
    ? polylineLength([...finalPts, finalPts[0]!])
    : polylineLength(finalPts);
  const areaPt2 = finalPts.length >= 3 ? Math.abs(areaOf(finalPts)) : 0;
  const label =
    recommendedKind === "area" && areaPt2 > 0
      ? formatArea(areaPt2, calibration, page)
      : formatLength(lengthPt, calibration, page);

  return {
    id,
    points: finalPts,
    isClosed: closedLoop,
    recommendedKind,
    segmentCount,
    lengthPt,
    areaPt2,
    bounds: boundsOf(finalPts),
    label,
  };
}

/**
 * 1-click Vector-Native Auto-Trace: locates the nearest PDF vector segment to
 * `seed` and greedily chains connected CAD segments into a calibrated wall,
 * pipe, duct, or closed boundary contour.
 */
export function traceVectorFromPoint(
  subpaths: readonly SubpathBounds[],
  seed: Point,
  opts: VectorTraceOptions & { calibration?: DocCalibration | null; page?: number } = {},
): VectorTraceResult | null {
  const minLen = opts.minSegmentLengthPt ?? 8;
  const pickTol = opts.pickTolerancePt ?? 24;
  const connectTol = opts.connectTolerancePt ?? 6;
  const maxSegs = opts.maxSegments ?? 400;

  const segments = filterCadSegments(subpaths, minLen);
  if (segments.length === 0) return null;

  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = 0; i < segments.length; i++) {
    const d = pointToSegmentDistance(seed, segments[i]!);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  if (bestIdx < 0 || bestDist > pickTol) return null;

  const { points, usedIndices } = chainFromSegmentIndex(segments, bestIdx, new Set<number>(), connectTol, maxSegs);
  return finalizeTrace(
    `vtrace-${bestIdx}`,
    points,
    usedIndices.length,
    opts,
    opts.calibration ?? null,
    opts.page ?? 0,
  );
}

/**
 * Scan a page's PDF vector geometry offline and return the top traceable CAD
 * polylines / closed boundaries (ranked by total length) for 1-click takeoff.
 */
export function tracePageVectorCandidates(
  subpaths: readonly SubpathBounds[],
  opts: VectorTraceOptions & {
    calibration?: DocCalibration | null;
    page?: number;
    maxCandidates?: number;
    minTotalLengthPt?: number;
  } = {},
): VectorTraceResult[] {
  const minLen = opts.minSegmentLengthPt ?? 10;
  const connectTol = opts.connectTolerancePt ?? 6;
  const maxSegs = opts.maxSegments ?? 300;
  const maxCandidates = opts.maxCandidates ?? 12;
  const minTotalLengthPt = opts.minTotalLengthPt ?? 48;

  const segments = filterCadSegments(subpaths, minLen);
  if (segments.length === 0) return [];

  // Sort seed candidates longest-first so major walls/boundaries claim their chains first.
  const order = segments
    .map((s, idx) => ({ idx, len: dist(s.a, s.b) }))
    .sort((a, b) => b.len - a.len);

  const usedGlobal = new Set<number>();
  const results: VectorTraceResult[] = [];

  for (const entry of order) {
    if (usedGlobal.has(entry.idx)) continue;
    const { points, usedIndices } = chainFromSegmentIndex(segments, entry.idx, usedGlobal, connectTol, maxSegs);
    for (const u of usedIndices) usedGlobal.add(u);

    const trace = finalizeTrace(
      `vtrace-${results.length + 1}`,
      points,
      usedIndices.length,
      opts,
      opts.calibration ?? null,
      opts.page ?? 0,
    );
    if (trace.lengthPt < minTotalLengthPt) continue;
    results.push(trace);
    if (results.length >= maxCandidates * 3) break;
  }

  return results.sort((a, b) => b.lengthPt - a.lengthPt).slice(0, maxCandidates);
}

/** Convert a traced vector chain into a calibrated Redline `PolylengthMarkup` or `AreaMarkup`. */
export function buildAutoTraceMarkup(
  trace: VectorTraceResult,
  opts: {
    page: number;
    author: string;
    layerId?: string | null;
    subject?: string;
    color?: string;
    kindOverride?: "polylength" | "area";
    assemblyId?: string;
  },
): PolylengthMarkup | AreaMarkup {
  const kind = opts.kindOverride ?? trace.recommendedKind;
  const now = Date.now();
  const color = opts.color ?? (kind === "area" ? "#0d9488" : "#2563eb");
  const base = {
    id: newId(),
    page: opts.page,
    layerId: opts.layerId ?? null,
    author: opts.author,
    createdAt: now,
    strokeColor: color,
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: kind === "area" ? color : null,
    fillOpacity: kind === "area" ? 0.16 : 0,
    lineStyle: "solid" as const,
    subject: opts.subject ?? (kind === "area" ? "Auto-Traced Area" : "Auto-Traced Run"),
    comments: `Auto-traced (${trace.segmentCount} segments, ${trace.label})`,
    ...(opts.assemblyId ? { assemblyId: opts.assemblyId } : {}),
    custom: {
      source: "vector-auto-trace",
      segmentCount: String(trace.segmentCount),
      label: trace.label,
    },
  };

  if (kind === "area" && trace.points.length >= 3) {
    return {
      ...base,
      type: "area",
      points: trace.points.map((p) => ({ x: p.x, y: p.y })),
    };
  }

  return {
    ...base,
    type: "polylength",
    closed: trace.isClosed,
    points: trace.points.map((p) => ({ x: p.x, y: p.y })),
  };
}
