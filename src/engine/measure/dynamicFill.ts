/**
 * Dynamic Fill — the raster core (Feature_list.md §649, §1021-1022).
 *
 * "Automatically creates Spaces and measurement markups from any shape on the
 * content layer of a drawing." You click inside a room; it works out where the
 * walls are and hands back the polygon they enclose.
 *
 * Pure typed-array work over a raster, so it is testable without a canvas —
 * the split `search/visualMatch.ts` and `compare/pixelDiff.ts` both use.
 *
 * ## Three steps, and why none of them can be skipped
 *
 * 1. **Flood fill** from the seed, stopping at ink. This finds the *set of
 *    pixels* enclosed by the linework.
 * 2. **Trace** the boundary of that set. A filled region is not a polygon, and
 *    a measurement needs an ordered ring of vertices, not a bitmap.
 * 3. **Simplify** the ring. A traced boundary has one vertex per boundary pixel
 *    — a modest room is ~4,000 of them. That is not a takeoff markup, it is a
 *    staircase with an area; it would be unusable to edit, slow to render, and
 *    enormous to save. Douglas-Peucker collapses it to the handful of corners a
 *    human would have clicked.
 *
 * ## The leak problem, which is the whole difficulty
 *
 * Drawings are not watertight. A doorway, a dimension line crossing a wall, or
 * a hairline gap where two walls meet all let the fill escape into the rest of
 * the sheet — and a fill that leaks doesn't fail, it silently returns the whole
 * drawing as one "room". So the fill is BOUNDED (`maxFraction`): if it covers
 * more of the page than a room plausibly could, it reports a leak rather than
 * an answer. `gapClose` dilates the ink first, sealing gaps up to that many
 * pixels, which is the cheap fix for the common case.
 */

import type { Gray } from "../search/visualMatch";
import type { Point } from "../scene/markup";

export interface FillOptions {
  /** Grey level below which a pixel is ink (a wall), 0…255. */
  inkThreshold: number;
  /**
   * Seal gaps up to this many pixels before filling, by thickening the ink.
   *
   * A doorway is a deliberate gap and a hairline join is an accidental one; the
   * fill cannot tell them apart, and both leak. Thickening the walls first is
   * the cheap fix. ⚠ It also shrinks the region by the same amount, which is
   * why `outset` exists.
   */
  gapClose: number;
  /**
   * Push the traced boundary back out by this many pixels.
   *
   * `gapClose` thickens the walls inward, so without this the measured area is
   * short by the wall thickness all the way round — a systematic under-read on
   * every single fill, which is worse than noise because it looks plausible.
   * Defaults to matching `gapClose`.
   */
  outset: number;
  /** Douglas-Peucker tolerance in pixels. */
  simplify: number;
  /**
   * Give up if the fill covers more than this fraction of the page.
   *
   * ⚠ Not a performance guard. A leak through a doorway returns the whole sheet
   * as one region, and its area is a plausible-looking number — the failure is
   * silent unless something refuses it.
   */
  maxFraction: number;
  /** Ignore a fill smaller than this many pixels (a click on a stray mark). */
  minPixels: number;
}

/**
 * The widest gap Gap Close may be asked to seal, in POINTS.
 *
 * ⚠ Not an arbitrary slider range. Swept against a real scanned architectural
 * sheet (24×36", `/Rotate 270`, 2 px/pt): at 1pt and 2pt the enclosed regions
 * are rooms, and at 6pt the dilation merges the plan into a single 9.2M-pixel
 * blob that is still UNDER `maxFraction` — so it comes back as a confident,
 * plausible, completely wrong area rather than a `leaked` refusal. The cap is
 * where the guard stops covering for the setting.
 */
export const MAX_GAP_CLOSE_PTS = 4;

/**
 * The extra outset that puts the traced ring on the INK EDGE rather than one
 * pixel inside it, in raster pixels.
 *
 * ⚠⚠ A FLOOD FILL STOPS AT THE FIRST INK PIXEL, so the boundary it traces is
 * one pixel INSIDE the wall — every fill under-read by that, all the way round.
 * Measured against `sample.pdf`'s own content stream (a 171.36 × 110.88
 * rectangle stroked `2 w`): the clear area inside the ink is 18439.9 pt² and the
 * fill reported 18120.3, an implied inset of 1.15 raster px at `FILL_SCALE` 2.
 *
 * ⚠ The error is proportional to PERIMETER, so it grew as rooms got smaller:
 * ~1.7% on that rectangle, under 1% on a large room, ~4% on a closet. It looked
 * like nothing on a big plan, which is why it survived.
 *
 * ⚠ ONE pixel, not the measured 1.15. The whole pixel is the flood's stop-short
 * and is exactly correctable; the remaining ~0.15 is the antialiased fringe
 * reading as ink a shade early, which depends on the sheet's own rendering and
 * is 0.075 pt — chasing it would be fitting to one fixture.
 *
 * ⚠ The owner's decision, 2026-08-04: a fill reports the INSIDE FACE of the
 * wall — the clear span of the room — not the wall centreline.
 */
export const INK_EDGE_PX = 1;

export const DEFAULT_FILL_OPTIONS: FillOptions = {
  inkThreshold: 200,
  gapClose: 2,
  outset: 2,
  simplify: 1.5,
  maxFraction: 0.6,
  minPixels: 64,
};

export type FillFailure = "seed-on-ink" | "leaked" | "too-small" | "out-of-bounds";

export interface FillResult {
  /** Boundary ring in raster pixels, or null when `failure` is set. */
  polygon: Point[] | null;
  /** Filled pixel count — the area, before any scale is applied. */
  pixels: number;
  failure: FillFailure | null;
}

/** Ink mask: 1 = wall. */
function inkMask(img: Gray, threshold: number): Uint8Array {
  const m = new Uint8Array(img.width * img.height);
  for (let i = 0; i < m.length; i++) m[i] = img.data[i] < threshold ? 1 : 0;
  return m;
}

/**
 * Chebyshev dilation by `r`, as two 1-D nearest-ink sweeps (O(n), independent
 * of `r`). Same approach as `compare/pixelDiff.ts`.
 */
export function dilateMask(mask: Uint8Array, width: number, height: number, r: number): Uint8Array {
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
  for (let x = 0; x < width; x++) {
    let last = -1e9;
    for (let y = 0; y < height; y++) {
      if (horiz[y * width + x]) last = y;
      out[y * width + x] = y - last <= r ? 1 : 0;
    }
    let next = 1e9;
    for (let y = height - 1; y >= 0; y--) {
      if (horiz[y * width + x]) next = y;
      if (next - y <= r) out[y * width + x] = 1;
    }
  }
  return out;
}

/**
 * 4-connected flood fill from `seed`, stopping at ink.
 *
 * ⚠ **4-connected, not 8.** An 8-connected fill squeezes through a diagonal
 * pair of wall pixels — the exact configuration an antialiased 45° wall
 * produces — so it leaks on precisely the drawings that look fine.
 *
 * Iterative with an explicit stack: a recursive fill blows the JS stack on a
 * region of any real size.
 */
export function floodFill(
  ink: Uint8Array,
  width: number,
  height: number,
  seed: { x: number; y: number },
  limit: number,
): { mask: Uint8Array; pixels: number; hitLimit: boolean } {
  const mask = new Uint8Array(ink.length);
  const sx = Math.round(seed.x);
  const sy = Math.round(seed.y);
  if (sx < 0 || sy < 0 || sx >= width || sy >= height) return { mask, pixels: 0, hitLimit: false };
  const start = sy * width + sx;
  if (ink[start]) return { mask, pixels: 0, hitLimit: false };

  const stack = [start];
  mask[start] = 1;
  let pixels = 0;
  while (stack.length) {
    const i = stack.pop() as number;
    pixels++;
    if (pixels > limit) return { mask, pixels, hitLimit: true };
    const x = i % width;
    const y = (i / width) | 0;
    if (x > 0) push(i - 1);
    if (x < width - 1) push(i + 1);
    if (y > 0) push(i - width);
    if (y < height - 1) push(i + width);
  }
  function push(j: number) {
    if (!mask[j] && !ink[j]) {
      mask[j] = 1;
      stack.push(j);
    }
  }
  return { mask, pixels, hitLimit: false };
}

/**
 * Trace the outer boundary of a filled mask (Moore neighbourhood, clockwise).
 *
 * Returns one vertex per boundary pixel — deliberately raw. Simplification is a
 * separate step so it can be tuned, and tested, without touching the trace.
 *
 * ⚠ Only the OUTER boundary. A room with a column in it comes back as the room,
 * with the column's area still counted. Holes would need a second pass and a
 * polygon model with rings, which `AreaMarkup` (a single point list) does not
 * have — so this is a real limitation, not an oversight.
 */
export function traceBoundary(
  mask: Uint8Array,
  width: number,
  height: number,
): Point[] {
  // Topmost-then-leftmost filled pixel: guaranteed to be on the outer boundary.
  let start = -1;
  for (let i = 0; i < mask.length && start < 0; i++) if (mask[i]) start = i;
  if (start < 0) return [];

  const at = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x] === 1;

  // Clockwise from the west, the standard Moore ordering.
  const N8 = [
    [-1, 0], [-1, -1], [0, -1], [1, -1],
    [1, 0], [1, 1], [0, 1], [-1, 1],
  ];

  const sx = start % width;
  const sy = (start / width) | 0;
  const out: Point[] = [{ x: sx, y: sy }];
  let cx = sx;
  let cy = sy;
  let dir = 0;
  // A boundary can revisit a pixel legitimately (a one-pixel isthmus), so the
  // stop condition is returning to the START in the same direction, plus a hard
  // cap — an unterminated trace would hang the app on a malformed mask.
  const cap = width * height * 4 + 16;
  for (let step = 0; step < cap; step++) {
    let moved = false;
    for (let k = 0; k < 8; k++) {
      const d = (dir + k) % 8;
      const nx = cx + N8[d][0];
      const ny = cy + N8[d][1];
      if (at(nx, ny)) {
        cx = nx;
        cy = ny;
        // Back up so the search resumes just behind where we came from,
        // otherwise the trace cuts corners and misses concave detail.
        dir = (d + 6) % 8;
        out.push({ x: cx, y: cy });
        moved = true;
        break;
      }
    }
    if (!moved) break; // isolated pixel
    if (cx === sx && cy === sy) break;
  }
  return out;
}

/** Perpendicular distance from `p` to the segment `a`–`b`. */
function segDist(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Douglas-Peucker on an open chain. */
function simplifyChain(pts: Point[], tol: number): Point[] {
  if (pts.length < 3) return pts.slice();
  let maxD = -1;
  let idx = 0;
  const a = pts[0];
  const b = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const d = segDist(pts[i], a, b);
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD <= tol) return [a, b];
  const left = simplifyChain(pts.slice(0, idx + 1), tol);
  const right = simplifyChain(pts.slice(idx), tol);
  return [...left.slice(0, -1), ...right];
}

/**
 * Simplify a closed ring.
 *
 * ⚠ Split at the two most distant-ish points rather than running Douglas-Peucker
 * on the raw ring: DP anchors its first and last points, so on a closed ring it
 * would pin an arbitrary boundary pixel as a permanent vertex and, worse, could
 * collapse the whole ring to that one point.
 */
export function simplifyRing(ring: Point[], tol: number): Point[] {
  if (ring.length < 4) return ring.slice();
  // Drop the duplicated closing point if present.
  const pts =
    ring.length > 1 &&
    ring[0].x === ring[ring.length - 1].x &&
    ring[0].y === ring[ring.length - 1].y
      ? ring.slice(0, -1)
      : ring.slice();
  if (pts.length < 4) return pts;

  // Anchor on the point farthest from pts[0]; those two are almost certainly
  // real corners, so neither anchor is an artefact.
  let far = 0;
  let farD = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i].x - pts[0].x, pts[i].y - pts[0].y);
    if (d > farD) {
      farD = d;
      far = i;
    }
  }
  const first = simplifyChain(pts.slice(0, far + 1), tol);
  const second = simplifyChain([...pts.slice(far), pts[0]], tol);
  const merged = [...first.slice(0, -1), ...second.slice(0, -1)];
  return merged.length >= 3 ? merged : pts;
}

/** Signed area ×2 of a ring; positive is counter-clockwise. */
export function ringArea2(ring: readonly Point[]): number {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s;
}

/**
 * Push a ring outward by `d` pixels, along each vertex's angle bisector.
 *
 * Compensates for `gapClose` having thickened the walls inward. Not a general
 * polygon offset — it does not handle self-intersection on a sharp reflex
 * corner — but `d` here is 1-3 pixels against a room-sized ring, where that
 * cannot arise.
 */
export function outsetRing(ring: Point[], d: number): Point[] {
  if (d === 0 || ring.length < 3) return ring.slice();
  // Direction matters: the bisector has to point AWAY from the interior, and
  // which way that is depends on the ring's winding.
  const sign = ringArea2(ring) > 0 ? 1 : -1;
  const n = ring.length;
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const p = ring[i];
    const prev = ring[(i - 1 + n) % n];
    const next = ring[(i + 1) % n];
    // Outward normals of the two adjacent edges, averaged.
    const n1 = normal(prev, p, sign);
    const n2 = normal(p, next, sign);
    let nx = n1.x + n2.x;
    let ny = n1.y + n2.y;
    const len = Math.hypot(nx, ny);
    if (len < 1e-9) {
      out.push({ x: p.x, y: p.y });
      continue;
    }
    nx /= len;
    ny /= len;
    out.push({ x: p.x + nx * d, y: p.y + ny * d });
  }
  return out;
}

function normal(a: Point, b: Point, sign: number): Point {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: (dy / len) * sign, y: (-dx / len) * sign };
}

/**
 * The whole operation: seed point → boundary polygon in raster pixels.
 *
 * Failures are NAMED rather than returned as an empty polygon, because the
 * caller has to say something different for each: clicking on a wall, a leak
 * through a doorway, and a click on a speck are three different mistakes with
 * three different fixes.
 */
export function dynamicFill(
  img: Gray,
  seed: { x: number; y: number },
  options: Partial<FillOptions> = {},
): FillResult {
  const opt = { ...DEFAULT_FILL_OPTIONS, ...options };
  // ⚠ `outset` TRACKS `gapClose` unless the caller names it. FillOptions has
  // always documented this ("Defaults to matching gapClose"), but the spread
  // above only made it true at the defaults, where both happen to be 2. Raising
  // gapClose alone left outset behind, and the boundary then came back short by
  // the difference all the way round — a systematic under-read that looks
  // entirely plausible, which is exactly what `outset` exists to prevent. It
  // went unnoticed because nothing passed options until Gap Close became a
  // control; `0` is a real value, so the test is `undefined`, not falsiness.
  if (options.outset === undefined) opt.outset = opt.gapClose + INK_EDGE_PX;
  const { width, height } = img;
  if (seed.x < 0 || seed.y < 0 || seed.x >= width || seed.y >= height) {
    return { polygon: null, pixels: 0, failure: "out-of-bounds" };
  }

  const raw = inkMask(img, opt.inkThreshold);
  const ink = opt.gapClose > 0 ? dilateMask(raw, width, height, opt.gapClose) : raw;

  // Seeding on ink is the commonest mistake (clicking a wall or a label), and
  // it is worth its own message rather than "nothing happened".
  const si = Math.round(seed.y) * width + Math.round(seed.x);
  if (ink[si]) return { polygon: null, pixels: 0, failure: "seed-on-ink" };

  const limit = Math.floor(width * height * opt.maxFraction);
  const { mask, pixels, hitLimit } = floodFill(ink, width, height, seed, limit);
  if (hitLimit) return { polygon: null, pixels, failure: "leaked" };
  if (pixels < opt.minPixels) return { polygon: null, pixels, failure: "too-small" };

  const ring = traceBoundary(mask, width, height);
  const simplified = simplifyRing(ring, opt.simplify);
  if (simplified.length < 3) return { polygon: null, pixels, failure: "too-small" };
  const outset = opt.outset > 0 ? outsetRing(simplified, opt.outset) : simplified;
  return { polygon: outset, pixels, failure: null };
}

/** Human-readable reason, for the status line. */
export const FILL_FAILURE_TEXT: Record<FillFailure, string> = {
  "seed-on-ink": "That point is on a line. Click inside an enclosed area.",
  leaked:
    "The fill escaped the area — there is probably a gap in the boundary (a doorway, or a line that doesn't quite meet). Raise Gap Close, or close the gap and try again.",
  "too-small": "That area is too small to measure. Click inside a larger enclosed area.",
  "out-of-bounds": "That point is outside the page.",
};
