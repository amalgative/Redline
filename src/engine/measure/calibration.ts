/**
 * Scale calibration + calibrated geometry (spec §26). Raw geometry is in PDF
 * points (canonical space, plan.md §3); a `ScaleCalibration` maps points to
 * real-world units. Calibration is stored PER PAGE (AEC sets mix scales across
 * sheets) — see `state/calibrationStore` — and shaped so per-region "Viewports"
 * (spec §9) can layer on later.
 */
import type { Bounds, Point } from "./../scene/markup";
import type { PageOrigin } from "./pageOrigin";
import { convertLength, type RealUnit } from "./units";

export interface ScaleCalibration {
  /** Optional label, e.g. "Standard Arch D", "Civil Profile". */
  name?: string;
  /** Real `unit`s per PDF point along X (e.g. 0.2 ft/pt for 1"=5'). */
  scaleX: number;
  /** Real `unit`s per PDF point along Y. Equals scaleX unless anisotropic. */
  scaleY: number;
  /** X and Y scales differ (civil profiles with exaggerated vertical scale). */
  isAnisotropic: boolean;
  /** The real-world unit scaleX/scaleY are expressed in. */
  unit: RealUnit;
  /**
   * Fraction denominator this sheet's measurements display at (2…64), when the
   * DOCUMENT specifies one — overriding the user's `units.fractionalPrecision`.
   *
   * A PDF's `/Measure` number format carries the precision it was authored at,
   * not just the scale: Revu writes `/F /F /D 4` for quarter-inch fractions.
   * Ignoring it made us render `4'-4 15/16"` where the file itself says
   * `4'-5"` — the same measurement, reported to a precision the drawing never
   * claimed. Absent for a sheet we calibrated ourselves, which then follows the
   * user's setting as before.
   */
  fractionalPrecision?: number;
}

/**
 * A rectangular region on a sheet with its own local scale ("Viewport", spec
 * §9) — e.g. a detail or section drawn at a different scale than the sheet.
 * `rect` is canonical PDF points (Y-up). A measurement inside it uses `calibration`.
 */
export interface CalibrationRegion {
  id: string;
  page: number; // 0-based
  rect: Bounds;
  calibration: ScaleCalibration;
  /**
   * §43.1 — this Viewport's own origin, measured in ITS scale.
   * ⚠ Inside a region only this one applies. The page's origin is NOT a fallback
   * here: it is a point measured at the PAGE's scale, and combining it with this
   * region's scale would give coordinates that are neither.
   */
  origin?: PageOrigin;
}

/**
 * A document's calibration cascade: per-region Viewports, a set-wide default,
 * and per-page overrides. Resolution is most-specific-first
 * (region → page → set); see calibrationStore.
 */
export interface DocCalibration {
  /** Per-region local scales (Viewports), checked first when a point is given. */
  regions: CalibrationRegion[];
  /** Applied to any page without its own scale. */
  default: ScaleCalibration | null;
  /** Per-page overrides, by 0-based page index. */
  pages: Record<number, ScaleCalibration>;
  /**
   * §43.1 — per-page origins, by 0-based page index. Optional so every file saved
   * before origins existed loads unchanged.
   * ⚠ Keyed by page like `pages`, so everything that remaps or copies pages must
   * carry it — `remapCalibration` and `cloneCalibration` below are the one place
   * each, and are tested for exactly that. ⚠ There is no set-wide origin (§43.1.1).
   */
  origins?: Record<number, PageOrigin>;
}

/** Whether a canonical point falls inside a region's rect. */
export function regionContains(r: CalibrationRegion, page: number, x: number, y: number): boolean {
  return (
    r.page === page && x >= r.rect.minX && x <= r.rect.maxX && y >= r.rect.minY && y <= r.rect.maxY
  );
}

/**
 * Topmost region (last added wins on overlap) containing a canonical point.
 *
 * ⚠ Lifted out of `state/calibrationStore` so the EXPORT path can resolve the
 * same cascade without reaching into a store. The store now delegates here —
 * there is one implementation, not two, which matters because a `/Measure`
 * dictionary written from a different cascade than the on-screen label is a
 * saved file that disagrees with the screen.
 */
export function regionAt(
  dc: DocCalibration,
  page: number,
  pt?: { x: number; y: number },
): CalibrationRegion | undefined {
  if (!pt) return undefined;
  for (let i = dc.regions.length - 1; i >= 0; i--) {
    if (regionContains(dc.regions[i], page, pt.x, pt.y)) return dc.regions[i];
  }
  return undefined;
}

/** Effective calibration for a (page[, point]): region → page → set default. */
export function resolveCalibration(
  dc: DocCalibration | null | undefined,
  page: number,
  point?: { x: number; y: number },
): ScaleCalibration | undefined {
  if (!dc) return undefined;
  return regionAt(dc, page, point)?.calibration ?? dc.pages[page] ?? dc.default ?? undefined;
}

/**
 * The origin in force at a (page[, point]) — §43.1.1.
 *
 * ⚠⚠ A point inside a Viewport gets THAT region's origin or none — never the
 * page's (see `CalibrationRegion.origin`). Returning the page origin there would
 * give a coordinate measured from one place at another place's scale.
 */
export function resolveOrigin(
  dc: DocCalibration | null | undefined,
  page: number,
  point?: { x: number; y: number },
): { origin: PageOrigin; scope: "region" | "page" } | null {
  if (!dc) return null;
  const region = regionAt(dc, page, point);
  if (region) return region.origin ? { origin: region.origin, scope: "region" } : null;
  const o = dc.origins?.[page];
  return o ? { origin: o, scope: "page" } : null;
}

/**
 * A copy for an undo snapshot.
 *
 * ⚠⚠ SPREAD FIRST, THEN DEEPEN. The copy this replaced listed `default`, `pages`
 * and `regions` by name, so any field added later — `origins` was the first — was
 * silently DROPPED by every undo of a page operation. Starting from `...dc` means
 * a new field survives by default and only needs listing here to be copied deep.
 */
export function cloneCalibration(dc: DocCalibration): DocCalibration {
  return {
    ...dc,
    pages: { ...dc.pages },
    regions: dc.regions.map((r) => ({ ...r })),
    ...(dc.origins ? { origins: { ...dc.origins } } : {}),
  };
}

/**
 * Move a document's calibration with its pages: reorder, insert, delete.
 * `remap(old)` gives a page's new index, or null when the page is gone.
 *
 * ⚠ Lifted out of `pageCommands.applyModel` so the per-page ORIGINS are remapped
 * in the same function as the per-page SCALES they are measured at — an origin
 * left on index 4 after its sheet moved to 2 is a coordinate on the wrong sheet.
 */
export function remapCalibration(dc: DocCalibration, remap: (old: number) => number | null): DocCalibration {
  const byPage = <T>(rec: Record<number, T>): Record<number, T> => {
    const out: Record<number, T> = {};
    for (const [k, v] of Object.entries(rec)) {
      const np = remap(Number(k));
      if (np !== null) out[np] = v;
    }
    return out;
  };
  const regions = dc.regions
    .map((r) => {
      const np = remap(r.page);
      return np === null ? null : { ...r, page: np };
    })
    .filter((r): r is CalibrationRegion => r !== null);
  return {
    ...dc,
    pages: byPage(dc.pages),
    regions,
    ...(dc.origins ? { origins: byPage(dc.origins) } : {}),
  };
}

/**
 * Does a saved calibration carry anything worth restoring?
 *
 * ⚠⚠ ALL THREE places a scale can live — the document default, a page's override,
 * AND a Viewport region. `App.tsx` used to ask about the first two only, so a
 * document calibrated only by a region (`addRegion` touches neither of the others)
 * reopened UNCALIBRATED, every measurement in the region silently back to points,
 * while the file still held the region. Measured 2026-09-16: 100'-0" before the
 * save, 139.6 pt after the reopen.
 */
export function hasCalibrationState(dc: DocCalibration | null | undefined): boolean {
  return !!dc && (!!dc.default || Object.keys(dc.pages).length > 0 || dc.regions.length > 0);
}

/** Build an isotropic calibration from a known page distance and its real length. */
export function calibrationFromReference(
  pointsDistance: number,
  realDistance: number,
  unit: RealUnit,
  name?: string,
): ScaleCalibration {
  const scale = pointsDistance > 0 ? realDistance / pointsDistance : 0;
  return { name, scaleX: scale, scaleY: scale, isAnisotropic: false, unit };
}

/**
 * Merge a single-axis measurement into an existing calibration: set the measured
 * axis to `scale` (real units per PDF point) and PRESERVE the other axis (unit-
 * converted into `unit`). With no prior calibration the other axis is seeded to
 * the same value (isotropic). Used to build anisotropic (civil-profile) scales by
 * measuring a horizontal reference then a vertical one — see the calibration UX.
 */
export function mergeAxisScale(
  cur: ScaleCalibration | undefined,
  axis: "x" | "y",
  scale: number,
  unit: RealUnit,
  name?: string,
): ScaleCalibration {
  const other = cur ? convertLength(axis === "x" ? cur.scaleY : cur.scaleX, cur.unit, unit) : scale;
  const scaleX = axis === "x" ? scale : other;
  const scaleY = axis === "y" ? scale : other;
  return { name, scaleX, scaleY, isAnisotropic: Math.abs(scaleX - scaleY) > 1e-9, unit };
}

/** Real-world distance between two canonical points (anisotropic-aware). */
export function calibratedDistance(p1: Point, p2: Point, cal: ScaleCalibration): number {
  const dx = (p2.x - p1.x) * cal.scaleX;
  const dy = (p2.y - p1.y) * cal.scaleY;
  return Math.hypot(dx, dy);
}

/** Total real-world length of a polyline path (sum of segments). */
export function calibratedPathLength(points: Point[], cal: ScaleCalibration): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += calibratedDistance(points[i - 1], points[i], cal);
  return total;
}

/** Real-world area of a closed polygon (shoelace on scaled coordinates). */
export function calibratedArea(points: Point[], cal: ScaleCalibration): number {
  const n = points.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    sum += a.x * cal.scaleX * (b.y * cal.scaleY) - b.x * cal.scaleX * (a.y * cal.scaleY);
  }
  return Math.abs(sum) / 2;
}
