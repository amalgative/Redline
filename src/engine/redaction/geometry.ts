/**
 * The geometry §179 needs to decide what a mark covers.
 *
 * ⚠ Extracted when `removeImages.ts` needed the same overlap predicates
 * `removePaths.ts` already had. **A second copy in a different SHAPE is
 * invisible to a search for the first** — the repeated lesson in this codebase's
 * rule 7 — and these are exactly the functions where a sign error is silent.
 *
 * Everything here works in PAGE space. Callers transform into it and back.
 */
import type { Matrix } from "./textWalker.ts";
import type { Rect } from "./removeText.ts";

/** Map a point through an affine matrix. PDF's row-vector convention. */
export const applyMatrix = (m: Matrix, x: number, y: number): [number, number] => [
  m[0] * x + m[2] * y + m[4],
  m[1] * x + m[3] * y + m[5],
];

/**
 * Invert an affine matrix, or `null` if it is degenerate.
 *
 * ⚠ A degenerate CTM collapses the page to a line and nothing can be placed on
 * it. Refusing beats dividing by ~0 and emitting coordinates of `Infinity`.
 */
export function invertMatrix(m: Matrix): Matrix | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  return [
    m[3] / det,
    -m[1] / det,
    -m[2] / det,
    m[0] / det,
    (m[2] * m[5] - m[3] * m[4]) / det,
    (m[1] * m[4] - m[0] * m[5]) / det,
  ];
}

/**
 * The parameter interval of `p0→p1` lying INSIDE `r`, or `null`.
 *
 * Liang–Barsky. ⚠ Touching an edge is not being inside — the comparison matches
 * `intersects()` in `textWalker`, so a mark's edge treats ink and glyphs alike.
 */
export function insideInterval(x0: number, y0: number, x1: number, y1: number, r: Rect): [number, number] | null {
  let t0 = 0;
  let t1 = 1;
  const p = [-(x1 - x0), x1 - x0, -(y1 - y0), y1 - y0];
  const q = [x0 - r.x0, r.x1 - x0, y0 - r.y0, r.y1 - y0];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      /* Parallel to this edge: outside it means the whole segment is out. */
      if (q[i]! < 0) return null;
      continue;
    }
    const t = q[i]! / p[i]!;
    if (p[i]! < 0) { if (t > t1) return null; if (t > t0) t0 = t; }
    else { if (t < t0) return null; if (t < t1) t1 = t; }
  }
  if (t1 <= t0) return null;
  return [t0, t1];
}

/** Subtract `[a,b]` from a sorted list of disjoint intervals. */
export function subtractSpan(spans: [number, number][], a: number, b: number): [number, number][] {
  const out: [number, number][] = [];
  for (const [s, e] of spans) {
    if (b <= s || a >= e) { out.push([s, e]); continue; }
    if (a > s) out.push([s, Math.min(a, e)]);
    if (b < e) out.push([Math.max(b, s), e]);
  }
  return out.filter(([s, e]) => e - s > 1e-9);
}

/**
 * Is a point inside this polygon? Ray casting.
 *
 * ⚠⚠ **A FILL'S INK IS NOT ON ITS OUTLINE, AND NEITHER IS AN IMAGE'S.** A mark
 * dropped in the MIDDLE of a filled shape or a placed image crosses none of its
 * edges, so an edge-intersection test alone reports "does not meet the mark" and
 * leaves it — a redaction over a solid region that removes nothing and reports
 * success. Found by a fill's own test on its first run.
 */
export function polygonContains(pts: readonly [number, number][], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i]!;
    const [xj, yj] = pts[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * Does a closed polygon overlap a rectangle at all?
 *
 * Three ways it can, and all three are needed: an edge crosses the rectangle ·
 * the rectangle sits wholly inside the polygon · the polygon sits wholly inside
 * the rectangle. ⚠ Checking only the first misses a mark placed in the middle of
 * a large shape; checking only the second misses a small shape inside a mark.
 */
export function polygonMeetsRect(pts: readonly [number, number][], r: Rect): boolean {
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    if (insideInterval(a[0], a[1], b[0], b[1], r)) return true;
  }
  /* The rectangle inside the polygon — its centre is enough once no edge crosses. */
  if (polygonContains(pts, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2)) return true;
  /* The polygon inside the rectangle. */
  return pts.some(([x, y]) => x > r.x0 && x < r.x1 && y > r.y0 && y < r.y1);
}

/**
 * Format a GENERATED number for a content stream, or `null` if unsafe to write.
 *
 * ⚠ `toFixed` switches to exponent notation above 1e21 and PDF has none, so a
 * number that large would emit a token no reader can parse. The bound is far
 * tighter on purpose: a coordinate outside it means the arithmetic upstream
 * produced nonsense, and rule 1 says refuse.
 */
export function formatNumber(v: number): string | null {
  if (!Number.isFinite(v) || Math.abs(v) > 1e9) return null;
  let s = v.toFixed(4);
  if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s === "-0" ? "0" : s;
}
