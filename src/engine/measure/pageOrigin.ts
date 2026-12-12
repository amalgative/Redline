import type { Point } from "../scene/markup";
import type { ScaleCalibration } from "./calibration";

/**
 * `spec.md` §43.1 — a page origin: the fixed point typed coordinates are measured
 * from, and the direction its +X runs.
 *
 * ⚠ Everything here is in two spaces and the whole job is not mixing them up:
 * PAGE space (PDF points, the calibration's `scaleX`/`scaleY` apply along its axes)
 * and ORIGIN space (real units in `cal.unit`, along the origin's own axes). A value
 * handed across without conversion is a point in the right place on the wrong sheet.
 */
export interface PageOrigin {
  /**
   * Where 0,0 is, in **CANONICAL page coordinates** — the space `screenToCanon` and
   * `canonToScreen` work in, which is what the Viewport stores and what `resolveOrigin`
   * is looked up with.
   *
   * ⚠⚠ **CORRECTED 2026-09-18: this said "in PDF points on the page", and on an
   * UNROTATED page that is the same thing — which is why it read correctly for as long
   * as it did.** They part company the moment a page carries a `/Rotate`, and FHES
   * carries 90 and 270. A reader who trusted the old sentence and converted PDF→canonical
   * on the way in would put every origin on a rotated sheet in the wrong place, and the
   * arithmetic would look right at every step.
   * ▶ The invariant that makes rotation safe is that the origin is STORED and LOOKED UP
   * in the same space, and that space is canonical. Nothing here converts.
   */
  point: Point;
  /**
   * The direction of +X, degrees counter-clockwise from the page's +x axis.
   * +Y is this rotated 90° counter-clockwise. ⚠ Stored in PAGE terms: the command
   * that sets it is where a page's `/Rotate` is accounted for, so "along the sheet
   * as displayed" is decided once, where the user can see it.
   */
  angleDeg: number;
}

/**
 * ⚠ A rotation this small is no rotation. An origin set along a line that is
 * horizontal to within floating-point noise must not trip the anisotropic refusal
 * below, which would tell the user their perfectly level origin is "rotated".
 */
const ANGLE_EPSILON_DEG = 1e-9;

function isRotated(origin: PageOrigin): boolean {
  const a = ((origin.angleDeg % 360) + 360) % 360;
  return a > ANGLE_EPSILON_DEG && 360 - a > ANGLE_EPSILON_DEG;
}

/**
 * Why this origin cannot be used on this calibration, or null when it can.
 *
 * ⚠ Exported so Set Origin refuses at the moment of setting — with the same words
 * the projection would use later — rather than accepting an origin every typed
 * coordinate then refuses.
 */
export function originRefusal(origin: PageOrigin, cal: ScaleCalibration): string | null {
  if (!(cal.scaleX > 0) || !(cal.scaleY > 0)) {
    /* ⚠ A coordinate in PDF points is not what anyone asked for, and falling back
       to one would place every typed point at the wrong size. §43.1.1. */
    return "This sheet has no scale yet — set one before setting an origin.";
  }
  if (isRotated(origin) && cal.scaleX !== cal.scaleY) {
    /* ⚠⚠ A stretched (anisotropic) sheet has one scale ACROSS the page and another
       UP it. Along any other direction, a real length is not a single number of
       points, so a rotated origin cannot be honoured — only approximated, which is
       the silent wrong answer this module exists to refuse. */
    return "This sheet is stretched (a different scale across and up), so its origin must run along the sheet — set it without a direction.";
  }
  return null;
}

/**
 * Coordinates from the origin (real units in `cal.unit`, along its axes) → a point
 * on the page.
 *
 * ⚠⚠ ROTATE IN REAL SPACE, THEN CONVERT EACH AXIS WITH ITS OWN SCALE — the order
 * `projectNextPoint` already follows for anisotropic sheets. Converting first and
 * rotating points would be wrong on any sheet where the scales differ; the
 * refusal above keeps rotation off those sheets, and this order keeps the
 * arithmetic honest where it is allowed.
 */
export function fromOriginCoords(real: { x: number; y: number }, origin: PageOrigin, cal: ScaleCalibration): Point {
  const t = (origin.angleDeg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  const along = { x: real.x * c - real.y * s, y: real.x * s + real.y * c };
  return { x: origin.point.x + along.x / cal.scaleX, y: origin.point.y + along.y / cal.scaleY };
}

/**
 * A point on the page → coordinates from the origin: what the status bar shows.
 *
 * ⚠ The exact inverse of {@link fromOriginCoords}, and tested as one both directly
 * and through the typed path — the readout is only worth showing if typing what it
 * says puts the cursor back where it was.
 */
export function toOriginCoords(p: Point, origin: PageOrigin, cal: ScaleCalibration): { x: number; y: number } {
  const rx = (p.x - origin.point.x) * cal.scaleX;
  const ry = (p.y - origin.point.y) * cal.scaleY;
  const t = (origin.angleDeg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  return { x: rx * c + ry * s, y: -rx * s + ry * c };
}

/** A page's total quarter-turn, as `PageBox.rotate` carries it (baked `/Rotate` + Rotate View). */
export type QuarterTurn = 0 | 90 | 180 | 270;

/**
 * §43.1.1 — the DEFAULT origin for a page or a Viewport: **the lower-left corner
 * of the sheet as the user sees it**, with +X along the sheet.
 *
 * Owner, 2026-09-20: an origin can be set within each scale region and per page, defaulting to the sheet's lower left.
 * Lower-left is also PDF user space's own origin and drafting convention, and it
 * agrees with `plan.md` §3.2's Y-up.
 *
 * ⚠⚠ **THIS IS A PROPOSED VALUE, NOT A FALLBACK.** Nothing calls it on a page that
 * has no origin — §43.1.2 still REFUSES an absolute coordinate there. It is what
 * the "Lower Left" action in the Measurements panel and the Set Origin tool put on
 * the page, visibly and undoably, so a typed `20,10` never lands anywhere the user
 * has not first been shown. See §43.1.6 for why.
 *
 * ⚠⚠ **"LOWER LEFT" IS A DISPLAY FACT AND `rect` IS CANONICAL, SO THEY DISAGREE ON
 * A ROTATED PAGE.** Canonical space is the page's own unrotated source space —
 * `screenToCanon` inverts the rotation affine BEFORE mapping — so on a `/Rotate 90`
 * sheet the corner the user calls "lower left" is canonical (maxX, minY), not the
 * canonical minimum of both. Picking `{minX, minY}` unconditionally puts the origin
 * at a corner the user is not looking at on every rotated sheet in a set, and the
 * arithmetic downstream stays perfectly self-consistent while it does it. The table
 * below is cross-checked against `rotationAffine` itself in `pageOrigin.test.ts`,
 * because a second derivation of a rotation convention is a second chance to get it
 * backwards.
 *
 * ⚠ `angleDeg === rotate` is not a coincidence worth compressing away: +X must run
 * along the sheet as displayed, and a page turned by `r` turns its own +x by `r`.
 *
 * ⚠ For a Viewport pass **the region's own rect**, never the page's. Inside a region
 * only that region's origin applies (`CalibrationRegion.origin`), so an origin at the
 * sheet's corner measured at the region's scale is exactly the coordinate that is
 * "neither" which §43.1.1 refuses.
 */
export function defaultOrigin(
  rect: { minX: number; minY: number; maxX: number; maxY: number },
  rotate: QuarterTurn = 0,
): PageOrigin {
  const r = ((((rotate % 360) + 360) % 360) as QuarterTurn) || 0;
  const { minX, minY, maxX, maxY } = rect;
  const point =
    r === 90
      ? { x: maxX, y: minY }
      : r === 180
        ? { x: maxX, y: maxY }
        : r === 270
          ? { x: minX, y: maxY }
          : { x: minX, y: minY };
  return { point, angleDeg: r };
}
