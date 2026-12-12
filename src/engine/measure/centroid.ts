import type { Point } from "../scene/markup";
import { ringArea, ringArea2, validCutouts } from "./cutouts";

/**
 * The GEOMETRIC CENTRE of an area measurement — Feature_list.md §978:
 *
 * > Show Centroid: When enabled, shows the geometric center of the measurement.
 *
 * ## ⚠⚠ This is NOT `measureLabelBase`'s centroid, and the difference is the point
 *
 * `scene/markup.ts`'s private `centroidOf` is the **vertex MEAN** — the average
 * of the corner coordinates. As a *label anchor* that is defensible and it is
 * deliberately pinned by `scene/measureLabelBase.test.ts`: it always lands
 * inside the hull, and "fixing" it would silently move the label on every area
 * markup in every saved file.
 *
 * As a *centroid* it is simply wrong, and not by a rounding margin. The vertex
 * mean is a property of where you happened to click, not of the shape:
 *
 *   - Adding one **collinear** vertex to a square — a point that changes the
 *     shape not at all — moves the vertex mean by 1.00 on a 12×12 square.
 *   - A jogged corridor is out by 5.00.
 *
 * Drawing that point and labelling it the centroid would put a wrong position
 * on screen **in a takeoff tool**, which is the failure `measureLabelBase.test`
 * exists to prevent. So this module computes the real thing, and nothing here
 * touches `centroidOf`.
 *
 * ## ⚠⚠ The voids are part of the shape
 *
 * An `AreaMarkup` carries cutouts (§645, §647) — a stair opening, a window, a
 * lightwell. The centre of a slab with a stair hole in it is **not** the centre
 * of the slab's outline, and a marker that ignored the voids would sit
 * somewhere the measurement does not describe while the AREA NUMBER printed
 * beside it accounted for them. Two readings of one shape, disagreeing on
 * screen, is worse than not drawing it at all.
 *
 * ⚠ So the hole rule here is `validCutouts` — **the same function `netArea`
 * uses**, not a second spelling of it. An invalid cutout (outside, crossing,
 * overlapping, degenerate) is IGNORED by the area and must therefore be ignored
 * by the centre, or the marker and the number disagree about the same void.
 *
 * ## Limits, stated rather than discovered
 *
 * - A ring with **zero area** (fewer than three points, or all points
 *   collinear) has no geometric centre and returns `null`. Callers draw
 *   nothing. Falling back to the vertex mean here would reintroduce exactly the
 *   wrong point this module exists to avoid.
 * - A **self-intersecting** ring gets the signed-area-weighted answer, which
 *   can lie outside the visible figure. That matches the area, which is also
 *   signed-area based, so the two stay consistent; it is not a shape a takeoff
 *   should contain.
 * - Holes whose area equals the outer area leave no net shape, so `null`.
 */

/**
 * Area centroid of one ring, shoelace-weighted. `null` when the ring encloses
 * no area.
 *
 * ⚠ Uses the SIGNED area (`ringArea2`), and must: the sign cancels between the
 * numerator and the denominator, so the result is winding-independent. Taking
 * `Math.abs` of the area while leaving the moment signed would mirror the
 * centroid through the origin for a clockwise ring.
 */
export function ringCentroid(ring: readonly Point[]): Point | null {
  if (ring.length < 3) return null;
  const a2 = ringArea2(ring);
  if (Math.abs(a2) < 1e-9) return null;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    const f = p.x * q.y - q.x * p.y;
    cx += (p.x + q.x) * f;
    cy += (p.y + q.y) * f;
  }
  // 6·(signed area) = 3·a2 — the sign carried by `a2` cancels the one in the moments.
  return { x: cx / (3 * a2), y: cy / (3 * a2) };
}

/**
 * Geometric centre of an area measurement: the outer ring minus its VALID
 * cutouts, area-weighted. `null` when there is no positive net area.
 *
 * The composite rule is the standard one — subtract each hole's moment:
 *
 *     C = (A_outer·C_outer − Σ A_hole·C_hole) / (A_outer − Σ A_hole)
 *
 * with UNSIGNED areas, so a hole wound the same way as its outer ring still
 * subtracts. ⚠ `ringCentroid` already made each centre winding-independent,
 * which is what lets the weights here be unsigned without the two disagreeing.
 */
export function areaCentroid(
  outer: readonly Point[],
  cutouts: readonly (readonly Point[])[] = [],
): Point | null {
  const outerC = ringCentroid(outer);
  if (!outerC) return null;
  const outerA = ringArea(outer);
  if (outerA <= 1e-9) return null;

  let netA = outerA;
  let mx = outerA * outerC.x;
  let my = outerA * outerC.y;
  for (const hole of validCutouts(outer, cutouts)) {
    const c = ringCentroid(hole);
    if (!c) continue;
    const a = ringArea(hole);
    netA -= a;
    mx -= a * c.x;
    my -= a * c.y;
  }
  // ⚠ Matches `netArea`'s clamp: holes can consume the whole shape, and a
  // near-zero denominator would throw the marker to infinity rather than fail.
  if (netA <= 1e-9) return null;
  return { x: mx / netA, y: my / netA };
}

/**
 * Half-length of the centroid mark's arms, in **CANONICAL PDF POINTS**.
 *
 * ⚠⚠ Canonical, deliberately, and not screen pixels. The mark is drawn by two
 * paths — `render/MarkupRenderer.ts` onto the canvas and `export/exportPdf.ts`
 * into the page — and this repo has already paid four defects for two export
 * paths reasoning separately about one artifact. A screen-pixel size cannot be
 * reproduced by the bake at all: the dimension-line overshoot was `4` screen
 * pixels and **the bake had none**, which is the same bug waiting to be
 * rewritten here.
 *
 * ⚠ The cost is honest and small: at a far-out zoom the mark shrinks with the
 * drawing instead of staying legible. That is the correct trade for a takeoff
 * annotation, where the mark means *this exact point* — a fixed-size glyph
 * would cover a larger and larger real area as you zoom out, which is the
 * opposite of what a centroid marker is for.
 */
export const CENTROID_MARK_PT = 6;

/**
 * The centroid mark as line segments in canonical space — a cross.
 *
 * Returned as geometry rather than drawn, so the canvas and the bake render
 * *the same definition* in their own coordinate systems and cannot drift.
 */
export function centroidMarkArms(c: Point, half: number = CENTROID_MARK_PT): [Point, Point][] {
  return [
    [{ x: c.x - half, y: c.y }, { x: c.x + half, y: c.y }],
    [{ x: c.x, y: c.y - half }, { x: c.x, y: c.y + half }],
  ];
}
