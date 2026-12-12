import type { Point } from "../scene/markup";

/**
 * 3-point page registration (Feature_list.md §171).
 *
 * *"3-point page registration (align skewed/scaled sheets for comparison)"*
 *
 * Compare (§275) and Overlay (§277) both refuse to rescale a sheet, and say so:
 * stretching one plot onto another silently falsifies every measurement taken
 * across the result. But two plots of the same drawing at different scales, or a
 * scanned sheet that went through the feeder crooked, ARE the same drawing — and
 * refusing to compare them is only right while there is no way to say how they
 * correspond. This is that way: the user names three points that are the same
 * place on both sheets, and the transform follows from them.
 *
 * ## Why three
 *
 * Two points give a similarity (translation, rotation, uniform scale) — enough
 * for a crooked scan, not enough for a sheet plotted at a different scale in X
 * than in Y, or one that skewed as it fed. Three points give a full AFFINE, which
 * is exactly the family of distortions a flatbed, a plotter or a photocopier
 * produce. Four or more would be a least-squares fit over an over-determined
 * system; that is a real refinement, and deliberately not done here, because the
 * spec says three and a fit would quietly average away a mis-clicked point
 * instead of showing the user that they mis-clicked it.
 *
 * ⚠ **This module is pure and knows nothing about rasters.** It maps points to
 * points. `pixelDiff.ts` applies the result while resampling, and the numbers it
 * is given are in whatever space the caller chose — see `Affine`.
 */

/**
 * A 2-D affine map, row-major:
 *
 *     x' = a·x + c·y + e
 *     y' = b·x + d·y + f
 *
 * ⚠ Same component ORDER as a canvas/PDF matrix `[a b c d e f]`, on purpose —
 * this gets handed to `setTransform` and to pdf-lib, and a module with its own
 * convention would be one transposition away from a plausible wrong answer.
 */
export interface Affine {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export const IDENTITY: Affine = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** Map a point through `m`. */
export function applyAffine(m: Affine, p: Point): Point {
  return { x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f };
}

/** `m`'s determinant — zero means it collapses the plane and cannot be inverted. */
export function determinant(m: Affine): number {
  return m.a * m.d - m.b * m.c;
}

/**
 * The inverse of `m`, or null when it has none.
 *
 * ⚠ Needed because resampling works BACKWARDS: for each destination pixel it
 * asks which source pixel lands there. Handing the forward transform to a
 * resampler produces a result that is wrong in a way that looks like a mirror
 * — plausible, and only detectable by reading the drawing.
 */
export function invertAffine(m: Affine): Affine | null {
  const det = determinant(m);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  return {
    a: m.d / det,
    b: -m.b / det,
    c: -m.c / det,
    d: m.a / det,
    e: (m.c * m.f - m.d * m.e) / det,
    f: (m.b * m.e - m.a * m.f) / det,
  };
}

/** Twice the signed area of the triangle — zero when the points are collinear. */
function cross(p: readonly Point[]): number {
  return (
    (p[1].x - p[0].x) * (p[2].y - p[0].y) - (p[2].x - p[0].x) * (p[1].y - p[0].y)
  );
}

/**
 * Why a registration could not be computed. Each needs a different fix, so they
 * are distinguished rather than collapsed into "invalid points".
 */
export type RegistrationFailure =
  /** The three points on one sheet lie on a line (or coincide). */
  | "collinear"
  /** The resulting transform collapses the sheet — degenerate targets. */
  | "degenerate";

export interface RegistrationResult {
  transform: Affine;
  /**
   * What the transform DOES, for the dialog to show before anyone trusts it.
   *
   * ⚠ Reported because a registration is a claim about two drawings, and the
   * user is the only one who can say whether "this revision is 4% larger and
   * rotated 1.7°" is a plot difference or three mis-clicked points. A silent
   * transform that quietly rescales a sheet is precisely what Compare's refusal
   * to rescale exists to prevent.
   */
  scaleX: number;
  scaleY: number;
  /** Rotation in DEGREES, counter-clockwise. */
  rotationDeg: number;
  /** Shear in DEGREES — departure from square, which a skewed scan shows as. */
  shearDeg: number;
}

/**
 * The affine taking `from` onto `to`, given three corresponding points each.
 *
 * `from[i]` is the same place on the drawing as `to[i]`. The result maps the
 * `from` sheet's coordinates into the `to` sheet's.
 *
 * ⚠ **Collinear points are REFUSED, not fudged.** Three points on a line pin
 * only the direction along it, so the transform across it is arbitrary — a
 * solver that returned "something" would produce a sheet squashed to a stripe,
 * which looks like a rendering bug rather than a bad pick. Clicking three points
 * along one gridline is an easy mistake to make.
 */
export function registerFrom3Points(
  from: readonly [Point, Point, Point],
  to: readonly [Point, Point, Point],
): { ok: true; result: RegistrationResult } | { ok: false; failure: RegistrationFailure } {
  const d0 = cross(from);
  const d1 = cross(to);
  // A tolerance relative to the triangle's own size, so it holds on a sheet
  // measured in points and on a raster measured in pixels alike.
  /*
   * ⚠⚠ AREA AGAINST AREA. `cross` is twice the triangle's area (pt²), so it is
   * compared with `span²`. It was compared with `span × 1e-6` — an area against a
   * LENGTH — which caught only mathematically exact collinearity: three clicks
   * along one line come back through screen-pixel rounding with |cross| ≈ 0.018
   * against a threshold of 0.0003, and solved as a transform (measured
   * 2026-09-16, probe-registration). The probe had passed only because the page's
   * position happened to round onto the line; moving the page 30 px (07e40369)
   * stopped that.
   *
   * `|cross| / span²` is roughly the triangle's height over its extent. Below
   * 1% the picks pin almost nothing across the line — a 1 pt pick error across a
   * 3 pt height is a third of the sheet's scale in that direction — so it is
   * refused as collinear rather than solved into a squashed sheet.
   * ⚠ No floor on `span`: exactly coincident points give 0 ≤ 0 and are refused,
   * and a tiny but well-shaped triangle is judged by its SHAPE, leaving collapse
   * of scale to the `degenerate` check below.
   */
  const COLLINEAR_RATIO = 1e-2;
  const span = (p: readonly Point[]) =>
    Math.max(
      Math.abs(p[1].x - p[0].x),
      Math.abs(p[1].y - p[0].y),
      Math.abs(p[2].x - p[0].x),
      Math.abs(p[2].y - p[0].y),
    );
  const flat = (area2: number, p: readonly Point[]) => Math.abs(area2) <= span(p) ** 2 * COLLINEAR_RATIO;
  if (flat(d0, from) || flat(d1, to)) {
    return { ok: false, failure: "collinear" };
  }

  // Solve for the 2×3 matrix directly: the system splits into two independent
  // 3×3s (one per output axis) sharing the same coefficient matrix, whose
  // determinant is `d0` — already computed and already known non-zero.
  const [p0, p1, p2] = from;
  const [q0, q1, q2] = to;

  const solve = (r0: number, r1: number, r2: number): [number, number, number] => {
    // Cramer's rule over [[x0,y0,1],[x1,y1,1],[x2,y2,1]] · [k1,k2,k3] = [r0,r1,r2]
    const det = d0;
    const k1 =
      (r0 * (p1.y - p2.y) + r1 * (p2.y - p0.y) + r2 * (p0.y - p1.y)) / det;
    const k2 =
      (r0 * (p2.x - p1.x) + r1 * (p0.x - p2.x) + r2 * (p1.x - p0.x)) / det;
    const k3 =
      (r0 * (p1.x * p2.y - p2.x * p1.y) +
        r1 * (p2.x * p0.y - p0.x * p2.y) +
        r2 * (p0.x * p1.y - p1.x * p0.y)) /
      det;
    return [k1, k2, k3];
  };

  const [a, c, e] = solve(q0.x, q1.x, q2.x);
  const [b, d, f] = solve(q0.y, q1.y, q2.y);
  const transform: Affine = { a, b, c, d, e, f };

  if (!Object.values(transform).every(Number.isFinite) || Math.abs(determinant(transform)) < 1e-12) {
    return { ok: false, failure: "degenerate" };
  }

  return { ok: true, result: { transform, ...describeAffine(transform) } };
}

/**
 * Split a transform into the numbers a human can judge.
 *
 * ⚠ QR-style decomposition: the first basis vector's length is the X scale and
 * its angle the rotation; the Y scale is the area divided by the X scale, and
 * the shear is what is left. This is the decomposition that reads correctly for
 * a scan — rotate, then stretch, then skew — rather than one that hides a
 * rotation inside two scales.
 */
export function describeAffine(m: Affine): Omit<RegistrationResult, "transform"> {
  const scaleX = Math.hypot(m.a, m.b);
  const rotation = Math.atan2(m.b, m.a);
  const det = determinant(m);
  const scaleY = scaleX === 0 ? 0 : det / scaleX;
  // Shear: the angle between the mapped axes, minus the right angle they had.
  const shear = scaleX === 0 ? 0 : Math.atan2(m.a * m.c + m.b * m.d, scaleX * scaleX);
  const deg = (r: number) => (r * 180) / Math.PI;
  return {
    scaleX,
    scaleY,
    rotationDeg: deg(rotation),
    shearDeg: deg(shear),
  };
}

/**
 * Is this registration close enough to "nothing" to be worth telling the user
 * it changed nothing?
 *
 * ⚠ Not used to SKIP the transform — a 0.1% correction is still the correction
 * they asked for. It exists so a dialog can say "these sheets already align"
 * rather than presenting three decimal places of noise as a finding.
 */
export function isNearIdentity(r: RegistrationResult, tol = 1e-3): boolean {
  return (
    Math.abs(r.scaleX - 1) < tol &&
    Math.abs(r.scaleY - 1) < tol &&
    Math.abs(r.rotationDeg) < tol * 100 &&
    Math.abs(r.shearDeg) < tol * 100
  );
}

/**
 * `m` after `n` — the transform that applies `n` first, then `m`.
 *
 * ⚠ Order is the usual matrix one and the usual source of silent error:
 * `compose(a, b)` is NOT `compose(b, a)`, and both type-check.
 */
export function composeAffine(m: Affine, n: Affine): Affine {
  return {
    a: m.a * n.a + m.c * n.b,
    b: m.b * n.a + m.d * n.b,
    c: m.a * n.c + m.c * n.d,
    d: m.b * n.c + m.d * n.d,
    e: m.a * n.e + m.c * n.f + m.e,
    f: m.b * n.e + m.d * n.f + m.f,
  };
}

/**
 * Raster pixel → canonical point, for a sheet `heightPts` tall rendered at
 * `scale` px per point.
 *
 * ⚠ **This is where a registration goes wrong silently.** A transform solved
 * from points the user clicked is in CANONICAL space — Y-UP, anchored at the
 * CropBox (HANDOFF trap 3). A resampler works in RASTER space — Y-DOWN, `scale`
 * times bigger. Applying one in the other's space produces a transform that is
 * mirrored AND off by the scale factor, which on a symmetric drawing still looks
 * like a registration. Use {@link rasterAlign} rather than doing it by hand.
 */
export function pointsFromRaster(scale: number, heightPts: number): Affine {
  return { a: 1 / scale, b: 0, c: 0, d: -1 / scale, e: 0, f: heightPts };
}

/** Canonical point → raster pixel; the inverse of {@link pointsFromRaster}. */
export function rasterFromPoints(scale: number, heightPts: number): Affine {
  return { a: scale, b: 0, c: 0, d: -scale, e: 0, f: scale * heightPts };
}

/**
 * A point-space transform, expressed in raster pixels.
 *
 * `pts` maps FROM the `from` sheet's canonical space TO the `to` sheet's. The
 * result maps `from`'s raster pixels to `to`'s raster pixels — which is the form
 * a resampler needs, since it asks "which source pixel lands on this
 * destination pixel".
 *
 * ⚠ The two sheets are converted with their OWN heights. Reusing one height for
 * both is correct only while the sheets are the same size — which is exactly the
 * case registration exists to handle, so it would pass every simple test and
 * fail on the real job.
 */
export function rasterAlign(
  pts: Affine,
  scale: number,
  from: { heightPts: number },
  to: { heightPts: number },
): Affine {
  return composeAffine(
    rasterFromPoints(scale, to.heightPts),
    composeAffine(pts, pointsFromRaster(scale, from.heightPts)),
  );
}

/**
 * How much extra diff tolerance a registration costs, in raster pixels.
 *
 * ⚠ **A registration is not free, and the cost lands exactly where the user
 * clicked.** Resampling the revised sheet is nearest-neighbour on an ink mask,
 * so consecutive destination pixels read source samples `1/scale` apart: at a
 * 0.8 alignment that is 1.25px, and an edge can land that far from where the
 * unregistered raster put it. With the default tolerance of 2 the result was
 * three clouds sitting precisely on the three registration MARKS — correct, and
 * baffling, because they are the features the user aligned on.
 *
 * So the tolerance grows by one source-sample step. ⚠ It is returned rather than
 * applied silently: `runCompare` uses it AND reports it, so the dialog can say
 * "raised to 3.3 to absorb the 1.25× alignment" instead of quietly becoming less
 * sensitive than the user asked for. **One formula, used by both**, or the number
 * shown and the number used drift apart.
 *
 * ⚠ The smaller axis governs. A registration that scales X and Y differently
 * costs the worse of the two everywhere, because a diagonal edge is sampled by
 * both.
 */
export function alignmentTolerance(
  base: number,
  r: Omit<RegistrationResult, "transform">,
): number {
  const s = Math.min(Math.abs(r.scaleX), Math.abs(r.scaleY));
  if (!Number.isFinite(s) || s <= 0) return base;
  return base + 1 / s;
}
