import type { Point } from "../scene/markup";

/**
 * Area / volume cutouts (Feature_list.md §645, §647, §143).
 *
 * > Polygon Cutout: Removes a polygonal area from an existing Area or Volume
 * > measurement.
 * > Ellipse Cutout: Removes an elliptical area from an existing Area or Volume
 * > measurement.
 *
 * A slab with a stair opening, a wall with a window, a roof with a lightwell:
 * the takeoff is the outer shape MINUS the voids. Pure geometry, so the rules
 * below are unit-tested rather than discovered on a bid.
 *
 * ## One representation for both tools
 *
 * An ellipse cutout is stored as a polygon ring, sampled from the ellipse. That
 * means one subtraction path, one serialization, one set of invariants — and the
 * sampling error is bounded and reported (`ELLIPSE_SEGMENTS`) rather than being
 * an invisible difference between two code paths.
 *
 * ## ⚠ A cutout that isn't inside the shape is REFUSED, not subtracted
 *
 * Subtracting a void that lies outside the outer boundary removes area that was
 * never there. The total stays plausible — it is just too small — and on a large
 * sheet nobody spots it. Worse, enough of them drive the area negative. So
 * placement is validated and a bad cutout is reported with a reason, never
 * quietly applied.
 */

/** How many segments an ellipse cutout is sampled into. */
export const ELLIPSE_SEGMENTS = 64;

/** Signed area ×2 of a ring; sign follows winding. */
export function ringArea2(ring: readonly Point[]): number {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s;
}

/** Unsigned area of a ring, in the caller's units². */
export function ringArea(ring: readonly Point[]): number {
  return ring.length < 3 ? 0 : Math.abs(ringArea2(ring)) / 2;
}

/**
 * Is `p` inside `ring`? Ray casting, boundary counted as inside.
 *
 * ⚠ Boundary-inclusive on purpose: a cutout drawn snapped to the outer edge —
 * a window at the end of a wall — shares vertices with it, and a strict test
 * would reject exactly the case users draw most carefully.
 */
export function pointInRing(p: Point, ring: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    // On a vertex or (near enough) on an edge counts as inside.
    if (Math.abs(a.x - p.x) < 1e-9 && Math.abs(a.y - p.y) < 1e-9) return true;
    if (
      (a.y > p.y) !== (b.y > p.y) &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

/** Do segments a1→a2 and b1→b2 properly cross (shared endpoints don't count)? */
function segmentsCross(a1: Point, a2: Point, b1: Point, b2: Point): boolean {
  const d = (p: Point, q: Point, r: Point) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = d(b1, b2, a1);
  const d2 = d(b1, b2, a2);
  const d3 = d(a1, a2, b1);
  const d4 = d(a1, a2, b2);
  // Strict signs only: touching at a vertex is allowed (see `pointInRing`).
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}

/** Does any edge of `a` cross any edge of `b`? */
function ringsCross(a: readonly Point[], b: readonly Point[]): boolean {
  for (let i = 0; i < a.length; i++) {
    const a1 = a[i];
    const a2 = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      if (segmentsCross(a1, a2, b[j], b[(j + 1) % b.length])) return true;
    }
  }
  return false;
}

export type CutoutProblem = "degenerate" | "outside" | "crossing" | "overlapping";

export const CUTOUT_PROBLEM_TEXT: Record<CutoutProblem, string> = {
  degenerate: "A cutout needs at least three points and a non-zero area.",
  outside: "That cutout is outside the measurement — it would subtract area that isn't there.",
  crossing:
    "That cutout crosses the measurement's boundary. Only the part inside would be a void, and subtracting all of it would take away area that isn't there.",
  overlapping:
    "That cutout overlaps another one. The shared part would be subtracted twice, making the total too small.",
};

/**
 * Can `candidate` be subtracted from `outer`, given the cutouts already there?
 *
 * Returns null when it is fine. ⚠ Every rejection is a case where subtracting
 * anyway yields a WRONG NUMBER that still looks reasonable — which is why they
 * are refused with a reason rather than clamped.
 */
export function cutoutProblem(
  outer: readonly Point[],
  candidate: readonly Point[],
  existing: readonly (readonly Point[])[] = [],
): CutoutProblem | null {
  if (candidate.length < 3 || ringArea(candidate) <= 1e-9) return "degenerate";
  if (ringsCross(candidate, outer)) return "crossing";
  if (!candidate.every((p) => pointInRing(p, outer))) return "outside";
  for (const other of existing) {
    if (other.length < 3) continue;
    if (ringsCross(candidate, other)) return "overlapping";
    // Fully contained one way or the other is still a double subtraction.
    if (candidate.every((p) => pointInRing(p, other))) return "overlapping";
    if (other.every((p) => pointInRing(p, candidate))) return "overlapping";
  }
  return null;
}

/** Only the cutouts that are safe to subtract, in order. */
export function validCutouts(
  outer: readonly Point[],
  cutouts: readonly (readonly Point[])[],
): Point[][] {
  const kept: Point[][] = [];
  for (const c of cutouts) {
    // ⚠ Deep copy. `[...c]` copies the array but SHARES the Point objects, so a
    // later edit to one markup's cutout would silently move another's. These
    // rings get stored on markups, where that aliasing is a real hazard.
    if (!cutoutProblem(outer, c, kept)) kept.push(c.map((p) => ({ x: p.x, y: p.y })));
  }
  return kept;
}

/**
 * Net area of `outer` with `cutouts` removed, in the caller's units².
 *
 * ⚠ Invalid cutouts are IGNORED rather than subtracted, and the result is
 * clamped at 0. Both matter: a stored document can carry a cutout that a later
 * edit to the outer shape moved outside it, and a negative area would propagate
 * into volume and into every total that sums it.
 */
export function netArea(
  outer: readonly Point[],
  cutouts: readonly (readonly Point[])[] = [],
): number {
  const gross = ringArea(outer);
  if (!cutouts.length) return gross;
  let holes = 0;
  for (const c of validCutouts(outer, cutouts)) holes += ringArea(c);
  return Math.max(0, gross - holes);
}

/**
 * An ellipse as a ring (§647).
 *
 * `angle` is the canonical CCW rotation, matching `EllipseMarkup.angle`, so a
 * rotated ellipse cutout lands where the user drew it rather than axis-aligned.
 */
export function ellipseRing(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  angle = 0,
  segments = ELLIPSE_SEGMENTS,
): Point[] {
  const n = Math.max(8, Math.floor(segments));
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const x = rx * Math.cos(t);
    const y = ry * Math.sin(t);
    out.push({ x: cx + x * cos - y * sin, y: cy + x * sin + y * cos });
  }
  return out;
}

/**
 * How much a sampled ellipse under-reports the true ellipse area, as a fraction.
 *
 * Exposed so the UI can state the error rather than implying the number is
 * exact: an inscribed n-gon is always slightly SMALLER than its ellipse, so a
 * cutout sampled this way subtracts slightly too little — the takeoff errs
 * generous, which is the safe direction for ordering material.
 */
export function ellipseSamplingError(segments = ELLIPSE_SEGMENTS): number {
  const n = Math.max(8, Math.floor(segments));
  // Area of an inscribed regular n-gon relative to its circle: (n/2π)·sin(2π/n).
  return 1 - (n / (2 * Math.PI)) * Math.sin((2 * Math.PI) / n);
}
