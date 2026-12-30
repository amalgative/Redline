import type { Point } from "../scene/markup";
import { applyMatrix, mapRect, type Matrix } from "../export/pageTransform";

/**
 * Vector-geometry extraction for SNAP TO CONTENT — the drawing's own line ends
 * and corners, so a takeoff can latch onto the actual drawing rather than an
 * arbitrary grid.
 *
 * pdf.js hands us a page's content stream as an operator list. Path coordinates
 * in that list are in the stream's *current* space, so replaying the transform
 * stack (save / restore / transform) is mandatory — without it, anything drawn
 * inside a transformed block lands in the wrong place. The accumulated CTM maps
 * a path point into PDF user space, which IS our canonical space (points, Y-up,
 * origin bottom-left), so no further conversion is needed.
 *
 * Only ANCHOR points are kept: path move/line vertices, curve endpoints and
 * rectangle corners. Bezier control points are deliberately dropped — they
 * usually sit off the drawn curve, so snapping to them would feel haunted.
 */

/** A 2x3 affine [a, b, c, d, e, f] — pdf.js supplies these, and
 *  `export/pageTransform` uses the identical shape, so there is one type. */
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** m1 ∘ m2 — apply m2 first, then m1 (pdf.js `transform` composition order). */
function mul(m1: Matrix, m2: Matrix): Matrix {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

const apply = (m: Matrix, x: number, y: number): Point => ({
  x: m[0] * x + m[2] * y + m[4],
  y: m[1] * x + m[3] * y + m[5],
});

/**
 * Hard ceiling on points kept per page. A dense architectural sheet can carry
 * hundreds of thousands of path vertices; past a few tens of thousands the extra
 * points add nothing a user can aim at, and the memory is real. Hitting the cap
 * is reported so the caller can say so rather than silently degrading.
 */
export const MAX_CONTENT_POINTS = 60_000;

export interface ContentSegment {
  a: Point;
  b: Point;
}

export interface ContentPoints {
  points: Point[];
  segments?: ContentSegment[];
  /** True when extraction stopped at MAX_CONTENT_POINTS. */
  truncated: boolean;
}

/**
 * Walk a page's operator list and collect its path anchor points.
 * `ops` is pdf.js's `OPS` enum, passed in so this module stays free of a direct
 * pdfjs import (and testable with a stub).
 */
/**
 * Put a `constructPath`'s arguments into ONE shape, whichever pdf.js produced
 * them.
 *
 * ## ⚠⚠ pdf.js 6 CHANGED THE LAYOUT, and silently
 *
 *   4.x  args -> [ opsArray, coordsArray, bbox ]   global OPS codes, flat coords
 *   6.x  args -> [ paintOp,  [subpath...], bbox ]  DrawOPS codes INTERLEAVED
 *
 * Under 6 the old reading finds `args[0]` is a number rather than an array and
 * bails at the `Array.isArray(pathOps)` guard — so snapping collects **no
 * points at all**, on every page, with no error anywhere. The feature simply
 * stops, which is the worst way for it to break.
 *
 * ## ⚠ THE TWO OPCODE SETS ARE DIFFERENT NUMBERINGS
 *
 * `args[0]` in 4.x holds entries from the exported `OPS` enum (moveTo is 13).
 * The subpath opcodes in 6.x are a separate, compact set — pdf.js calls it
 * `DrawOPS` internally: `{moveTo:0, lineTo:1, curveTo:2, quadraticCurveTo:3,
 * closePath:4}`. Comparing one against the other never matches and never
 * throws.
 *
 * ⚠ `DrawOPS` is NOT exported, so it cannot be imported; the mapping below is
 * measured (see `engine/testing/pdfOps.ts`) and corroborated against pdf.js's
 * own `makePathFromDrawOPS`.
 *
 * ✅ The mapping is exact, which is why both walkers below are untouched:
 * `quadraticCurveTo` carries 4 coordinates with the endpoint last, precisely
 * like the `curveTo2`/`curveTo3` branch that already existed. There is no 6.x
 * counterpart to `rectangle` — a rectangle arrives as move/line/line/line/close.
 */
function normalizePathArgs(
  args: unknown,
  ops: Record<string, number>,
): { pathOps: number[]; coords: number[] } | null {
  const a = args as [unknown, unknown] | undefined;
  if (!a) return null;

  // 4.x — already the shape the walkers expect.
  if (Array.isArray(a[0])) {
    const coords = a[1];
    if (!coords) return null;
    return { pathOps: a[0] as number[], coords: Array.from(coords as ArrayLike<number>) };
  }

  // 6.x — `a[0]` is the paint operator, `a[1]` an array of subpaths.
  if (typeof a[0] !== "number" || !Array.isArray(a[1])) return null;
  const DRAW = [ops.moveTo, ops.lineTo, ops.curveTo, ops.curveTo2, ops.closePath];
  const ARITY = [2, 2, 6, 4, 0];
  const pathOps: number[] = [];
  const coords: number[] = [];
  for (const sub of a[1] as ArrayLike<number>[]) {
    const d = Array.from(sub as ArrayLike<number>);
    let i = 0;
    while (i < d.length) {
      const op = d[i];
      const n = ARITY[op];
      /*
       * ⚠ An unrecognised opcode STOPS this subpath rather than advancing by a
       * guess. Walking on with a wrong arity does not produce garbage that
       * looks like garbage — it produces numbers that look exactly like
       * coordinates, and snapping would offer the user points that are not on
       * the page.
       */
      if (n === undefined) break;
      pathOps.push(DRAW[op]);
      for (let k = 0; k < n; k++) coords.push(d[i + 1 + k]);
      i += 1 + n;
    }
  }
  return { pathOps, coords };
}

export function pointsFromOperatorList(
  opList: { fnArray: number[]; argsArray: unknown[] },
  ops: Record<string, number>,
): ContentPoints {
  const out: Point[] = [];
  let ctm: Matrix = IDENTITY;
  const stack: Matrix[] = [];
  let truncated = false;

  // Dedupe at 0.01pt — content streams re-emit the same vertex constantly
  // (every subpath close, every stroke-then-fill), and duplicates cost memory
  // without adding a single new place to snap.
  const seen = new Set<string>();
  const push = (p: Point): boolean => {
    if (out.length >= MAX_CONTENT_POINTS) {
      truncated = true;
      return false;
    }
    const key = `${Math.round(p.x * 100)},${Math.round(p.y * 100)}`;
    if (seen.has(key)) return true;
    seen.add(key);
    out.push(p);
    return true;
  };

  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i] as unknown;

    if (fn === ops.save) {
      stack.push(ctm);
      continue;
    }
    if (fn === ops.restore) {
      ctm = stack.pop() ?? IDENTITY;
      continue;
    }
    if (fn === ops.transform) {
      const m = args as Matrix;
      if (Array.isArray(m) && m.length === 6) ctm = mul(ctm, m);
      continue;
    }
    if (fn === ops.constructPath) {
      const norm = normalizePathArgs(args, ops);
      if (!norm) continue;
      const { pathOps, coords } = norm;
      let c = 0;
      for (const po of pathOps) {
        if (po === ops.moveTo || po === ops.lineTo) {
          if (!push(apply(ctm, coords[c], coords[c + 1]))) return { points: out, truncated };
          c += 2;
        } else if (po === ops.curveTo) {
          // Two control points then the endpoint — keep only the endpoint.
          if (!push(apply(ctm, coords[c + 4], coords[c + 5]))) return { points: out, truncated };
          c += 6;
        } else if (po === ops.curveTo2 || po === ops.curveTo3) {
          if (!push(apply(ctm, coords[c + 2], coords[c + 3]))) return { points: out, truncated };
          c += 4;
        } else if (po === ops.rectangle) {
          const [x, y, w, h] = [coords[c], coords[c + 1], coords[c + 2], coords[c + 3]];
          for (const [px, py] of [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]) {
            if (!push(apply(ctm, px, py))) return { points: out, truncated };
          }
          c += 4;
        } else if (po === ops.closePath) {
          // No coordinates.
        }
      }
    }
  }
  return { points: out, truncated };
}

/** Axis-aligned bounds of one drawn object, in the same space as the points. */
export interface SubpathBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  /**
   * The subpath's vertices — present only when `keepVerticesIn` was given and
   * this subpath's bounds meet that rectangle.
   *
   * ⚠ Kept selectively on purpose. Bounds are enough to DECIDE that an object
   * leaves the selection, but not to ERASE it: a long wall's bounding box
   * covers the symbol you picked, so masking by bounds would delete the very
   * thing being searched for. Erasing needs the real geometry — and keeping it
   * for every subpath on a page holding tens of thousands of them is how a
   * search option becomes a memory problem. The selection is small, so this is
   * a fixed, tiny cost.
   */
  points?: Point[];
}

export interface ContentSubpaths {
  subpaths: SubpathBounds[];
  truncated: boolean;
}

/**
 * The same walk as {@link pointsFromOperatorList}, but grouped into SUBPATHS.
 *
 * ## Why this exists
 *
 * Snapping wants a flat cloud of vertices and does not care which object a
 * vertex belongs to. **Limit by Selection (§1394) cares about nothing else** —
 * it filters out "vector objects that extend out of the selection rectangle",
 * which is a question about objects, and a point list cannot answer it. That is
 * exactly why the feature sat deferred with the reason "the raster matcher has
 * no object model".
 *
 * ⚠ A subpath is bounded, not kept as vertices. The question is only whether an
 * object leaves a rectangle, and a bounding box answers it in constant space —
 * a page can hold tens of thousands of subpaths, and keeping every vertex of
 * each is how you turn a search option into a memory problem.
 *
 * ⚠ Bounds are CONSERVATIVE for curves: a Bezier's endpoint is used, not its
 * true extrema. A curve bulging past its endpoints therefore reads as slightly
 * smaller than it is, so a shape that only just leaves the selection may be
 * judged inside. That errs toward KEEPING content, which is the safe direction:
 * wrongly deleting part of the symbol you are searching for is worse than
 * leaving a stray line in it.
 */
export function subpathsFromOperatorList(
  opList: { fnArray: number[]; argsArray: unknown[] },
  ops: Record<string, number>,
  options: {
    /** Keep vertices for subpaths meeting this rectangle — see `points`. */
    keepVerticesIn?: { minX: number; minY: number; maxX: number; maxY: number };
  } = {},
): ContentSubpaths {
  const keep = options.keepVerticesIn;
  const subpaths: SubpathBounds[] = [];
  // Vertices are collected for EVERY subpath and discarded at flush unless the
  // finished bounds meet the selection, so peak cost is one subpath's worth
  // rather than the page's.
  let pts: Point[] = [];
  let ctm: Matrix = IDENTITY;
  const stack: Matrix[] = [];
  let truncated = false;
  let cur: SubpathBounds | null = null;

  const extend = (p: Point) => {
    if (!cur) cur = { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y };
    else {
      if (p.x < cur.minX) cur.minX = p.x;
      if (p.y < cur.minY) cur.minY = p.y;
      if (p.x > cur.maxX) cur.maxX = p.x;
      if (p.y > cur.maxY) cur.maxY = p.y;
    }
    if (keep) pts.push(p);
  };
  const flush = () => {
    if (cur) {
      if (
        keep &&
        pts.length > 1 &&
        cur.minX <= keep.maxX &&
        cur.maxX >= keep.minX &&
        cur.minY <= keep.maxY &&
        cur.maxY >= keep.minY
      ) {
        cur.points = pts;
      }
      subpaths.push(cur);
    }
    cur = null;
    pts = [];
  };

  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i] as unknown;
    if (fn === ops.save) {
      stack.push(ctm);
      continue;
    }
    if (fn === ops.restore) {
      ctm = stack.pop() ?? IDENTITY;
      continue;
    }
    if (fn === ops.transform) {
      const m = args as Matrix;
      if (Array.isArray(m) && m.length === 6) ctm = mul(ctm, m);
      continue;
    }
    if (fn !== ops.constructPath) continue;
    const norm = normalizePathArgs(args, ops);
    if (!norm) continue;
    const { pathOps, coords } = norm;
    let c = 0;
    for (const po of pathOps) {
      if (subpaths.length >= MAX_CONTENT_POINTS) {
        truncated = true;
        return { subpaths, truncated };
      }
      if (po === ops.moveTo) {
        // A moveTo STARTS a new subpath — that is what separates two objects
        // drawn inside one path construction.
        flush();
        extend(apply(ctm, coords[c], coords[c + 1]));
        c += 2;
      } else if (po === ops.lineTo) {
        extend(apply(ctm, coords[c], coords[c + 1]));
        c += 2;
      } else if (po === ops.curveTo) {
        extend(apply(ctm, coords[c + 4], coords[c + 5]));
        c += 6;
      } else if (po === ops.curveTo2 || po === ops.curveTo3) {
        extend(apply(ctm, coords[c + 2], coords[c + 3]));
        c += 4;
      } else if (po === ops.rectangle) {
        // A rectangle is a complete subpath in one operator.
        flush();
        const [x, y, w, h] = [coords[c], coords[c + 1], coords[c + 2], coords[c + 3]];
        for (const [px, py] of [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]) {
          extend(apply(ctm, px, py));
        }
        flush();
        c += 4;
      } else if (po === ops.closePath) {
        if (keep && pts.length > 1) pts.push(pts[0]!);
      }
    }
    flush();
  }
  flush();
  return { subpaths, truncated };
}

/**
 * §1394 — subpaths from PDF USER space into CANONICAL space.
 *
 * `subpathsFromOperatorList` replays the content stream from the identity
 * matrix, so what it returns is user space; the selection the user dragged is
 * canonical. On a page with a non-origin CropBox or its own `/Rotate` the two
 * differ, and without this the erased strokes land somewhere the symbol isn't —
 * quietly deleting a piece of unrelated drawing and leaving the intruder in
 * place. Same correction `getPageVectorPoints` applies to snap points.
 *
 * ⚠ Bounds go through {@link mapRect} rather than being mapped corner-to-corner;
 * see the warning there for why two corners is wrong under `/Rotate`.
 */
export function subpathsToCanonical(
  subpaths: readonly SubpathBounds[],
  m: Matrix,
): SubpathBounds[] {
  return subpaths.map((s) => {
    const b = mapRect(m, s);
    // Vertices are kept only for the subpaths that met the selection, so this
    // maps a handful of points, not the page's tens of thousands.
    return s.points
      ? { ...b, points: s.points.map((p) => applyMatrix(m, p.x, p.y)) }
      : b;
  });
}

/**
 * §1394 — the subpaths that leave `rect`, i.e. the ones Limit by Selection
 * filters out of the template.
 *
 * ⚠ "Extends out of" means ANY part outside, not "entirely outside". A wall line
 * crossing the symbol you picked is precisely the case the option exists for,
 * and it is half inside.
 */
export function subpathsOutside(
  subpaths: readonly SubpathBounds[],
  rect: { minX: number; minY: number; maxX: number; maxY: number },
): SubpathBounds[] {
  return subpaths.filter(
    (s) => s.minX < rect.minX || s.minY < rect.minY || s.maxX > rect.maxX || s.maxY > rect.maxY,
  );
}

/**
 * A uniform-bucket spatial index over page content points.
 *
 * A page can hold tens of thousands of points and `near()` runs on every
 * pointer move, so a linear scan is not an option — bucketing by the query
 * radius keeps each lookup to a handful of cells.
 */
export class PointIndex {
  private readonly cells = new Map<string, Point[]>();
  private readonly cell: number;

  constructor(points: readonly Point[], cellSize = 24) {
    this.cell = Math.max(1, cellSize);
    for (const p of points) {
      const k = this.key(p.x, p.y);
      const bucket = this.cells.get(k);
      if (bucket) bucket.push(p);
      else this.cells.set(k, [p]);
    }
  }

  private key(x: number, y: number): string {
    return `${Math.floor(x / this.cell)},${Math.floor(y / this.cell)}`;
  }

  /** Every indexed point within `radius` of `p` (unsorted). */
  near(p: Point, radius: number): Point[] {
    const span = Math.max(1, Math.ceil(radius / this.cell));
    const cx = Math.floor(p.x / this.cell);
    const cy = Math.floor(p.y / this.cell);
    const r2 = radius * radius;
    const out: Point[] = [];
    for (let gx = cx - span; gx <= cx + span; gx++) {
      for (let gy = cy - span; gy <= cy + span; gy++) {
        const bucket = this.cells.get(`${gx},${gy}`);
        if (!bucket) continue;
        for (const q of bucket) {
          const dx = q.x - p.x;
          const dy = q.y - p.y;
          if (dx * dx + dy * dy <= r2) out.push(q);
        }
      }
    }
    return out;
  }

  get size(): number {
    let n = 0;
    for (const b of this.cells.values()) n += b.length;
    return n;
  }
}

/** Exact crossing point between two finite line segments, or null if parallel / non-overlapping. */
export function segmentIntersection(s1: ContentSegment, s2: ContentSegment): Point | null {
  const x1 = s1.a.x, y1 = s1.a.y, x2 = s1.b.x, y2 = s1.b.y;
  const x3 = s2.a.x, y3 = s2.a.y, x4 = s2.b.x, y4 = s2.b.y;
  const den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(den) < 1e-6) return null;
  const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den;
  const u = -((x1 - x2) * (y1 - y3) - (y1 - y2) * (x1 - x3)) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { x: x1 + t * (x2 - x1), y: y1 + t * (y2 - y1) };
}

/** Extract bounded straight segments from extracted subpaths for intersection snapping. */
export function segmentsFromSubpaths(subpaths: readonly SubpathBounds[], maxSegments = 20_000): ContentSegment[] {
  const out: ContentSegment[] = [];
  for (const sp of subpaths) {
    const pts = sp.points ?? [];
    for (let i = 0; i + 1 < pts.length; i++) {
      if (out.length >= maxSegments) return out;
      const a = pts[i]!;
      const b = pts[i + 1]!;
      if (Math.hypot(b.x - a.x, b.y - a.y) < 0.1) continue;
      out.push({ a, b });
    }
  }
  return out;
}

/** Spatial grid bucket index over line segments for fast near-cursor intersection queries. */
export class SegmentIndex {
  private readonly cells = new Map<string, ContentSegment[]>();
  private readonly cell: number;

  constructor(segments: readonly ContentSegment[], cellSize = 48) {
    this.cell = Math.max(4, cellSize);
    for (const seg of segments) {
      const minX = Math.floor(Math.min(seg.a.x, seg.b.x) / this.cell);
      const maxX = Math.floor(Math.max(seg.a.x, seg.b.x) / this.cell);
      const minY = Math.floor(Math.min(seg.a.y, seg.b.y) / this.cell);
      const maxY = Math.floor(Math.max(seg.a.y, seg.b.y) / this.cell);
      if ((maxX - minX + 1) * (maxY - minY + 1) > 64) continue;
      for (let gx = minX; gx <= maxX; gx++) {
        for (let gy = minY; gy <= maxY; gy++) {
          const k = `${gx},${gy}`;
          const b = this.cells.get(k);
          if (b) b.push(seg);
          else this.cells.set(k, [seg]);
        }
      }
    }
  }

  near(p: Point, radius: number, maxOut = 32): ContentSegment[] {
    const span = Math.max(1, Math.ceil(radius / this.cell));
    const cx = Math.floor(p.x / this.cell);
    const cy = Math.floor(p.y / this.cell);
    const seen = new Set<ContentSegment>();
    const out: ContentSegment[] = [];
    for (let gx = cx - span; gx <= cx + span; gx++) {
      for (let gy = cy - span; gy <= cy + span; gy++) {
        const bucket = this.cells.get(`${gx},${gy}`);
        if (!bucket) continue;
        for (const s of bucket) {
          if (seen.has(s)) continue;
          seen.add(s);
          out.push(s);
          if (out.length >= maxOut) return out;
        }
      }
    }
    return out;
  }
}
