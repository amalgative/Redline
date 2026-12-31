import type { ContentSegment, SubpathBounds } from "../geometry/contentPoints.ts";
import { newId, type LineMarkup, type Point, type PolylengthMarkup } from "../scene/markup.ts";
import type { TextRun } from "../render/PdfRenderer.ts";
import type { DocCalibration } from "./calibration.ts";
import { resolveCalibration } from "./calibration.ts";
import { pointInPolygon } from "../spaces/spaces.ts";

export interface WallPartitionProposal {
  id: string;
  wallType: string;
  points: Point[];
  lengthPt: number;
  lengthFt: number;
  thicknessPt: number;
  wallHeightFt: number;
  areaSf: number;
}

export interface DetectPartitionOptions {
  pageSize?: { width: number; height: number } | null;
  minSegmentLengthPt?: number;
  minWallLengthPt?: number;
  minSeparationPt?: number;
  maxSeparationPt?: number;
  angleToleranceDeg?: number;
  tagSearchRadiusPt?: number;
  defaultWallHeightFt?: number;
  defaultWallType?: string;
}

const WALL_TYPE_TAG_RX =
  /\b(P\d+[A-Z]?|W\d+[A-Z]?|PTN-?\d+|WALL\s+TYPE\s+[A-Z0-9]+|[12]-?HR(?:\s+WALL)?|CMU\s*\d*"?)\b/i;

function dist(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function isBorderOrTitleblockSegment(
  a: Point,
  b: Point,
  pageSize: { width: number; height: number } | null | undefined,
): boolean {
  if (!pageSize || pageSize.width < 200 || pageSize.height < 200) return false;
  const w = pageSize.width;
  const h = pageSize.height;
  const marginX = Math.max(24, w * 0.035);
  const marginY = Math.max(24, h * 0.035);
  const dx = Math.abs(b.x - a.x);
  const dy = Math.abs(b.y - a.y);
  if (dx > w * 0.82 && dy < 4) return true;
  if (dy > h * 0.82 && dx < 4) return true;
  if (a.x <= marginX && b.x <= marginX) return true;
  if (a.x >= w - marginX && b.x >= w - marginX) return true;
  if (a.y <= marginY && b.y <= marginY) return true;
  if (a.y >= h - marginY && b.y >= h - marginY) return true;
  if (w > h * 1.15 && a.x >= w * 0.91 && b.x >= w * 0.91) return true;
  return false;
}

function polygonAreaPts2(poly: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

function bboxOf(pts: readonly Point[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function bboxesOverlap(
  a: { minX: number; minY: number; maxX: number; maxY: number },
  b: { minX: number; minY: number; maxX: number; maxY: number },
): boolean {
  return a.maxX >= b.minX && a.minX <= b.maxX && a.maxY >= b.minY && a.minY <= b.maxY;
}

function pointToSegmentDist(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-9) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

interface RawPair {
  a: Point;
  b: Point;
  angle: number;
  separationPt: number;
  lengthPt: number;
}

function normalizeAnglePi(dx: number, dy: number): number {
  let ang = Math.atan2(dy, dx);
  if (ang < 0) ang += Math.PI;
  if (ang >= Math.PI) ang -= Math.PI;
  return ang;
}

function angleDiffRad(a: number, b: number): number {
  const d = Math.abs(a - b);
  return Math.min(d, Math.PI - d);
}

/**
 * Detect parallel double-line interior wall partitions from CAD vector subpaths,
 * collapse each pair onto its true centerline, merge collinear segments, and
 * match nearby partition/wall-type tags (e.g. `P1`, `W2`, `1-HR`, `CMU 8"`).
 */
export function detectInteriorWallPartitions(
  subpaths: readonly SubpathBounds[],
  textRuns: readonly TextRun[],
  calibration: DocCalibration | null,
  page: number,
  opts: DetectPartitionOptions = {},
): WallPartitionProposal[] {
  const minSegLen = opts.minSegmentLengthPt ?? 14;
  const minWallLen = opts.minWallLengthPt ?? 16;
  const minSep = opts.minSeparationPt ?? 2;
  const maxSep = opts.maxSeparationPt ?? 14;
  const angleTolRad = ((opts.angleToleranceDeg ?? 4) * Math.PI) / 180;
  const tagRadius = opts.tagSearchRadiusPt ?? 72;
  const wallHeightFt = opts.defaultWallHeightFt ?? 10;
  const defaultWallType = opts.defaultWallType ?? "Partition";

  const segs: ContentSegment[] = [];
  for (const sp of subpaths) {
    const pts = sp.points ?? [];
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      if (dist(a, b) < minSegLen) continue;
      if (isBorderOrTitleblockSegment(a, b, opts.pageSize)) continue;
      segs.push({ a, b });
      if (segs.length >= 4000) break;
    }
    if (segs.length >= 4000) break;
  }

  // Extract normalized orientation + unit vectors for fast pairing
  const meta = segs.map((s) => {
    const dx = s.b.x - s.a.x;
    const dy = s.b.y - s.a.y;
    const len = Math.hypot(dx, dy);
    return {
      s,
      len,
      ux: dx / len,
      uy: dy / len,
      nx: -dy / len,
      ny: dx / len,
      angle: normalizeAnglePi(dx, dy),
      mx: (s.a.x + s.b.x) / 2,
      my: (s.a.y + s.b.y) / 2,
    };
  });

  const used = new Uint8Array(meta.length);
  const pairs: RawPair[] = [];

  for (let i = 0; i < meta.length; i++) {
    if (used[i]) continue;
    const A = meta[i]!;
    let bestJ = -1;
    let bestSep = Infinity;
    let bestOverlap: { a: Point; b: Point; len: number } | null = null;

    for (let j = i + 1; j < meta.length; j++) {
      if (used[j]) continue;
      const B = meta[j]!;
      if (angleDiffRad(A.angle, B.angle) > angleTolRad) continue;

      const dmx = B.mx - A.mx;
      const dmy = B.my - A.my;
      const perp = Math.abs(dmx * A.nx + dmy * A.ny);
      if (perp < minSep || perp > maxSep || perp >= bestSep) continue;

      // Project both segments onto A's axis
      const tA0 = 0;
      const tA1 = A.len;
      const tB0 = (B.s.a.x - A.s.a.x) * A.ux + (B.s.a.y - A.s.a.y) * A.uy;
      const tB1 = (B.s.b.x - A.s.a.x) * A.ux + (B.s.b.y - A.s.a.y) * A.uy;
      const bMin = Math.min(tB0, tB1);
      const bMax = Math.max(tB0, tB1);
      const ovStart = Math.max(tA0, bMin);
      const ovEnd = Math.min(tA1, bMax);
      const ovLen = ovEnd - ovStart;
      if (ovLen < minWallLen) continue;

      const signedPerp = dmx * A.nx + dmy * A.ny;
      const half = signedPerp / 2;
      const aPt = {
        x: A.s.a.x + ovStart * A.ux + half * A.nx,
        y: A.s.a.y + ovStart * A.uy + half * A.ny,
      };
      const bPt = {
        x: A.s.a.x + ovEnd * A.ux + half * A.nx,
        y: A.s.a.y + ovEnd * A.uy + half * A.ny,
      };
      bestJ = j;
      bestSep = perp;
      bestOverlap = { a: aPt, b: bPt, len: ovLen };
    }

    if (bestJ >= 0 && bestOverlap) {
      used[i] = 1;
      used[bestJ] = 1;
      pairs.push({
        a: bestOverlap.a,
        b: bestOverlap.b,
        angle: A.angle,
        separationPt: bestSep,
        lengthPt: bestOverlap.len,
      });
    }
  }

  // Merge collinear connected centerline pairs
  const merged: RawPair[] = [];
  const mergedUsed = new Uint8Array(pairs.length);
  for (let i = 0; i < pairs.length; i++) {
    if (mergedUsed[i]) continue;
    let cur = { ...pairs[i]! };
    mergedUsed[i] = 1;
    let changed = true;
    while (changed) {
      changed = false;
      for (let j = 0; j < pairs.length; j++) {
        if (mergedUsed[j]) continue;
        const p = pairs[j]!;
        if (angleDiffRad(cur.angle, p.angle) > angleTolRad) continue;
        if (Math.abs(cur.separationPt - p.separationPt) > 4) continue;
        const d1 = dist(cur.a, p.a);
        const d2 = dist(cur.a, p.b);
        const d3 = dist(cur.b, p.a);
        const d4 = dist(cur.b, p.b);
        const minEnd = Math.min(d1, d2, d3, d4);
        if (minEnd > 8) continue;

        const pts = [cur.a, cur.b, p.a, p.b];
        let bestPair: [Point, Point] = [cur.a, cur.b];
        let bestLen = -1;
        for (let u = 0; u < pts.length; u++) {
          for (let v = u + 1; v < pts.length; v++) {
            const d = dist(pts[u]!, pts[v]!);
            if (d > bestLen) {
              bestLen = d;
              bestPair = [pts[u]!, pts[v]!];
            }
          }
        }
        cur = {
          a: bestPair[0],
          b: bestPair[1],
          angle: cur.angle,
          separationPt: (cur.separationPt + p.separationPt) / 2,
          lengthPt: bestLen,
        };
        mergedUsed[j] = 1;
        changed = true;
      }
    }
    merged.push(cur);
  }

  // Extract wall-type candidate text runs
  const wallTags: { tag: string; x: number; y: number }[] = [];
  for (const r of textRuns) {
    const trimmed = r.str.trim();
    if (!trimmed || trimmed.length > 24) continue;
    const m = trimmed.match(WALL_TYPE_TAG_RX);
    if (!m) continue;
    wallTags.push({
      tag: m[1]!.toUpperCase().replace(/\s+/g, " "),
      x: r.x + r.width / 2,
      y: r.y + r.height / 2,
    });
  }

  const cal = calibration ? resolveCalibration(calibration, page) : null;
  const ftPerPt = cal && cal.scaleX > 0 ? cal.scaleX : 0;

  return merged
    .sort((a, b) => b.lengthPt - a.lengthPt)
    .slice(0, 80)
    .map((seg) => {
      let bestTag = defaultWallType;
      let bestTagDist = tagRadius;
      for (const wt of wallTags) {
        const d = pointToSegmentDist({ x: wt.x, y: wt.y }, seg.a, seg.b);
        if (d < bestTagDist) {
          bestTagDist = d;
          bestTag = wt.tag;
        }
      }
      const lengthFt = ftPerPt > 0 ? seg.lengthPt * ftPerPt : 0;
      const areaSf = lengthFt > 0 ? lengthFt * wallHeightFt : 0;
      return {
        id: newId(),
        wallType: bestTag,
        points: [seg.a, seg.b],
        lengthPt: seg.lengthPt,
        lengthFt,
        thicknessPt: seg.separationPt,
        wallHeightFt,
        areaSf,
      };
    });
}

/**
 * Convert detected wall partition proposals into calibrated `PolylengthMarkup`s
 * with `depth = wallHeightFt` and CSI `09` attribution.
 */
export function buildWallPartitionMarkups(
  proposals: readonly WallPartitionProposal[],
  page: number,
  author = "user",
  layerId: string | null = null,
): PolylengthMarkup[] {
  const now = Date.now();
  return proposals.map((p) => ({
    id: newId(),
    type: "polylength",
    page,
    layerId,
    points: p.points,
    closed: false,
    depth: p.wallHeightFt,
    subject: `Wall Partition — ${p.wallType}`,
    assemblyId: "wall-interior-metal",
    author,
    strokeColor: "#8b5cf6",
    fillColor: "transparent",
    strokeWidth: 2,
    strokeOpacity: 0.9,
    fillOpacity: 0,
    lineStyle: "solid",
    createdAt: now,
    custom: {
      wallType: p.wallType,
      csiDivision: "09",
      wallHeightFt: String(p.wallHeightFt),
      source: "wall-partition-trace",
    },
  }));
}

/**
 * Extract closed interior column/shaft/chase CAD rings whose vertices sit
 * strictly inside `roomPolygon` so `AreaMarkup.cutouts` subtracts them
 * automatically.
 */
export function extractRoomInteriorCutouts(
  roomPolygon: readonly Point[],
  subpaths: readonly SubpathBounds[],
  opts: { minFraction?: number; maxFraction?: number; minAreaPt2?: number; maxCutouts?: number } = {},
): Point[][] {
  if (roomPolygon.length < 3) return [];
  const roomArea = polygonAreaPts2(roomPolygon);
  if (roomArea <= 0) return [];
  const minFraction = opts.minFraction ?? 0.005;
  const maxFraction = opts.maxFraction ?? 0.25;
  const minAreaPt2 = opts.minAreaPt2 ?? 36;
  const maxCutouts = opts.maxCutouts ?? 12;

  const minAllowed = Math.max(minAreaPt2, roomArea * minFraction);
  const maxAllowed = roomArea * maxFraction;

  const candidates: { ring: Point[]; area: number; bbox: ReturnType<typeof bboxOf> }[] = [];

  for (const sp of subpaths) {
    const pts = sp.points ?? [];
    if (pts.length < 4 || pts.length > 17) continue;
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    if (dist(first, last) > 3) continue;

    const ring = pts.slice(0, -1).map((p) => ({ x: p.x, y: p.y }));
    if (ring.length < 3) continue;

    const area = polygonAreaPts2(ring);
    if (area < minAllowed || area > maxAllowed) continue;

    // Every vertex must sit strictly inside the room polygon
    const insideAll = ring.every((pt) => pointInPolygon(pt, roomPolygon));
    if (!insideAll) continue;

    candidates.push({ ring, area, bbox: bboxOf(ring) });
  }

  // Keep non-overlapping cutouts, largest first
  candidates.sort((a, b) => b.area - a.area);
  const accepted: { ring: Point[]; bbox: ReturnType<typeof bboxOf> }[] = [];
  for (const cand of candidates) {
    if (accepted.length >= maxCutouts) break;
    if (accepted.some((a) => bboxesOverlap(a.bbox, cand.bbox))) continue;
    accepted.push({ ring: cand.ring, bbox: cand.bbox });
  }

  return accepted.map((a) => a.ring);
}

/**
 * Emit subtle dashed visual opening-deduction tick markups along the longest
 * edges of `roomPolygon` so estimators can verify scheduled door/window
 * deductions right on the sheet.
 */
export function buildOpeningDeductionMarkers(
  roomPolygon: readonly Point[],
  openingCount: number,
  page: number,
  roomName: string,
  opts: { tickLengthPt?: number; author?: string; layerId?: string | null } = {},
): LineMarkup[] {
  const count = Math.min(8, Math.max(0, Math.round(openingCount)));
  if (count === 0 || roomPolygon.length < 3) return [];
  const tickLen = opts.tickLengthPt ?? 12;
  const author = opts.author ?? "user";
  const layerId = opts.layerId ?? null;
  const now = Date.now();

  const edges = roomPolygon
    .map((a, i) => {
      const b = roomPolygon[(i + 1) % roomPolygon.length]!;
      return { a, b, len: dist(a, b) };
    })
    .filter((e) => e.len >= tickLen * 1.5)
    .sort((x, y) => y.len - x.len);

  if (!edges.length) return [];

  const markers: LineMarkup[] = [];
  for (let k = 0; k < count; k++) {
    const edge = edges[k % edges.length]!;
    const slot = Math.floor(k / edges.length);
    const totalOnEdge = Math.ceil((count - (k % edges.length)) / edges.length);
    const t = (slot + 1) / (totalOnEdge + 1);
    const dx = edge.b.x - edge.a.x;
    const dy = edge.b.y - edge.a.y;
    const ux = dx / edge.len;
    const uy = dy / edge.len;
    const cx = edge.a.x + t * dx;
    const cy = edge.a.y + t * dy;
    const half = tickLen / 2;

    markers.push({
      id: newId(),
      type: "line",
      page,
      layerId,
      x1: cx - ux * half,
      y1: cy - uy * half,
      x2: cx + ux * half,
      y2: cy + uy * half,
      subject: `Opening Deduction — ${roomName}`,
      author,
      strokeColor: "#f97316",
      fillColor: "transparent",
      strokeWidth: 3,
      strokeOpacity: 0.85,
      fillOpacity: 0,
      lineStyle: "dashed",
      createdAt: now,
      custom: {
        openingDeduction: "true",
        roomName,
        csiDivision: "08",
      },
    });
  }

  return markers;
}
