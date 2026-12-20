import { slopeMultiplier } from "./slope";
import { netArea } from "./cutouts";
/**
 * Takeoff quantities from measurement markups (Phase 2.3). Measurement markups
 * store only geometry (canonical PDF points); the real-world value is computed
 * here from the LIVE page/region calibration, so it's never stale when the scale
 * changes. The calibration is resolved by the caller at `measureAnchor(m)` so a
 * mark sitting inside a region Viewport (spec §9) picks up the region's scale.
 */
import type { Markup, Point } from "../scene/markup";
import type { ScaleCalibration } from "./calibration";
import { calibratedArea, calibratedDistance, calibratedPathLength } from "./calibration";
import { formatArea, formatLength } from "./format";
import type { Units } from "../settings/schema";
import { riseDropAddend } from "./riseDrop";

/** Whether a markup carries a measurement value. */
export function isMeasurement(m: Markup): boolean {
  return (
    m.type === "length" || m.type === "polylength" || m.type === "area" || m.type === "lengthdim"
  );
}

/** Average of a vertex list (label / scale-resolve anchor). */
function centroid(pts: Point[]): Point {
  if (pts.length === 0) return { x: 0, y: 0 };
  let sx = 0;
  let sy = 0;
  for (const p of pts) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / pts.length, y: sy / pts.length };
}

/** Raw (uncalibrated) path length in PDF points. */
function rawPathLength(pts: Point[]): number {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return total;
}

/** Raw (uncalibrated) shoelace area in PDF points². */
function rawArea(pts: Point[]): number {
  const n = pts.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

/** A polylength's vertices, with the closing segment appended when closed. */
function pathPoints(pts: Point[], closed: boolean): Point[] {
  return closed && pts.length > 2 ? [...pts, pts[0]] : pts;
}

/**
 * The canonical point used to resolve a measurement's local scale (its
 * midpoint / centroid). Non-measurement markups return null.
 */
export function measureAnchor(m: Markup): Point | null {
  // A Diameter / Radius / Angle is an ordinary shape flagged as a measurement,
  // so it has no measurement TYPE to switch on — anchor off its geometry. This
  // is also the gate the viewport uses to decide a markup has a label at all.
  if (m.measureAs) {
    if (m.measureAs === "diameter" && m.type === "ellipse") return { x: m.cx, y: m.cy };
    const pts = "points" in m && Array.isArray(m.points) ? (m.points as Point[]) : [];
    if (m.measureAs === "angle" && pts.length >= 3) return pts[1];
    if (pts.length >= 2) return { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
    return null;
  }
  switch (m.type) {
    case "length":
    case "lengthdim":
      return { x: (m.x1 + m.x2) / 2, y: (m.y1 + m.y2) / 2 };
    case "polylength":
    case "area":
      return centroid(m.points);
    default:
      return null;
  }
}

export interface Measurement {
  kind: "length" | "area" | "angle";
  /** Value in `cal.unit` (length) / `cal.unit²` (area), or raw PDF points when
   *  uncalibrated. */
  value: number;
  /** False when no calibration resolved — `value` is raw points/points². */
  calibrated: boolean;
}

/**
 * Compute a markup's measurement from geometry + a resolved calibration.
 *
 * ⚠ A declared SLOPE (§966) scales the result here, in the one place every
 * consumer reads from — labels, the Markups List totals, exports and reports all
 * call this, so applying the factor anywhere else would give two different
 * numbers for the same markup.
 *
 * ⚠ Diameter / radius / angle do NOT come through here — `measurementLabel`
 * checks `interpretedMeasurement` first — and that is correct: those are
 * dimensions of a shape actually drawn, not the plan projection of a sloped
 * plane, so a declared pitch must not touch them. The `angle` guard below is
 * belt-and-braces for any future caller.
 */
export function computeMeasurement(m: Markup, cal: ScaleCalibration | undefined): Measurement | null {
  const base = computeMeasurementBase(m, cal);
  if (!base || base.kind === "angle") return base;
  const factor = slopeMultiplier(m.slope);
  const scaled = factor === 1 ? base : { ...base, value: base.value * factor };
  /**
   * §1061 Rise/Drop — *"will be added to the length total"*.
   *
   * ⚠⚠ **After the slope multiplier, and only on a LENGTH.** Slope converts a
   * plan distance into the true run of a sloping surface, so it multiplies the
   * measured geometry; a rise/drop is additional vertical pipe the drawing does
   * not contain at all. Multiplying it by the slope would apply a correction
   * for a slope it does not have.
   *
   * ⚠ Not applied to an area or a volume: §1061 is about material *"that runs
   * up or down"*, and there is no reading under which a vertical run adds to a
   * square footage.
   */
  const addend = scaled.kind === "length" ? riseDropAddend(m, scaled.calibrated) : 0;
  return addend === 0 ? scaled : { ...scaled, value: scaled.value + addend };
}

function computeMeasurementBase(m: Markup, cal: ScaleCalibration | undefined): Measurement | null {
  switch (m.type) {
    case "length":
    case "lengthdim": {
      const p1 = { x: m.x1, y: m.y1 };
      const p2 = { x: m.x2, y: m.y2 };
      return {
        kind: "length",
        value: cal ? calibratedDistance(p1, p2, cal) : Math.hypot(p2.x - p1.x, p2.y - p1.y),
        calibrated: !!cal,
      };
    }
    case "polylength": {
      const pts = pathPoints(m.points, m.closed);
      return {
        kind: "length",
        value: cal ? calibratedPathLength(pts, cal) : rawPathLength(pts),
        calibrated: !!cal,
      };
    }
    case "area": {
      // §645/§647 — the takeoff is the outer shape MINUS its voids. Subtracting
      // here, in the one place area is computed, is what makes the Markups List
      // totals, labels, exports and Volume all agree.
      const gross = cal ? calibratedArea(m.points, cal) : rawArea(m.points);
      if (!m.cutouts?.length) return { kind: "area", value: gross, calibrated: !!cal };
      // Ratio rather than a second calibrated pass: the cutouts are in the same
      // canonical space as `points`, so the scale cancels — and an anisotropic
      // civil scale then needs no special case.
      const raw = rawArea(m.points);
      const net = netArea(m.points, m.cutouts);
      const factor = raw > 1e-9 ? net / raw : 1;
      return { kind: "area", value: gross * factor, calibrated: !!cal };
    }
    default:
      return null;
  }
}

/**
 * Diameter / Radius / Angle — measurements that are an INTERPRETATION of an
 * ordinary shape rather than a shape of their own (see `Markup.measureAs`).
 *
 * Checked before the type switch above, because the same ellipse is a plain
 * ellipse without the flag and a diameter measurement with it.
 */
export function interpretedMeasurement(m: Markup, cal: ScaleCalibration | undefined): Measurement | null {
  switch (m.measureAs) {
    case "diameter":
      if (m.type !== "ellipse") return null;
      // The larger axis: a Revu Diameter is drawn on a circle, and for a
      // squashed ellipse the long axis is the one a reader would measure.
      return len(2 * Math.max(m.rx, m.ry), cal);
    case "radius": {
      // Drawn as a two-point path from the centre to the rim (Revu repeats the
      // first vertex to close it, so duplicates are dropped first).
      const pts = distinctPoints(m);
      if (pts.length < 2) return null;
      return len(Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y), cal);
    }
    case "angle": {
      // Three points; the angle is at the MIDDLE one. It is a ratio of lengths,
      // so it needs no calibration — an angle is the same at any scale.
      const pts = distinctPoints(m);
      if (pts.length < 3) return null;
      const [a, b, c] = pts;
      const v1 = { x: a.x - b.x, y: a.y - b.y };
      const v2 = { x: c.x - b.x, y: c.y - b.y };
      const n1 = Math.hypot(v1.x, v1.y);
      const n2 = Math.hypot(v2.x, v2.y);
      if (!(n1 > 1e-6) || !(n2 > 1e-6)) return null;
      const cos = Math.max(-1, Math.min(1, (v1.x * v2.x + v1.y * v2.y) / (n1 * n2)));
      return { kind: "angle", value: (Math.acos(cos) * 180) / Math.PI, calibrated: true };
    }
    default:
      return null;
  }
}

/** A length measurement, calibrated when we have a scale. */
const len = (pts: number, cal: ScaleCalibration | undefined): Measurement => ({
  kind: "length",
  value: cal ? pts * cal.scaleX : pts,
  calibrated: !!cal,
});

/** A shape's points with consecutive duplicates removed — Revu closes a radius
 *  path by repeating its first vertex, which would read as a zero-length leg. */
function distinctPoints(m: Markup): Point[] {
  const pts = "points" in m && Array.isArray(m.points) ? (m.points as Point[]) : [];
  const out: Point[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-6) out.push(p);
  }
  return out;
}

/**
 * Human-readable dimension label for a measurement markup (or null for a
 * non-measurement markup). Uncalibrated marks fall back to raw PDF points so the
 * mark still reads.
 */
export function measurementLabel(
  m: Markup,
  cal: ScaleCalibration | undefined,
  units: Units,
): string | null {
  const interpreted = interpretedMeasurement(m, cal);
  if (interpreted) {
    // An angle is unitless — never formatted as a length, and never "pt".
    if (interpreted.kind === "angle") return `${interpreted.value.toFixed(2)}°`;
    return interpreted.calibrated && cal
      ? formatLength(interpreted.value, cal, units)
      : `${interpreted.value.toFixed(1)} pt`;
  }
  const meas = computeMeasurement(m, cal);
  if (!meas) return null;
  if (!meas.calibrated || !cal) {
    const v = meas.value.toFixed(1);
    return meas.kind === "area" ? `${v} pt²` : `${v} pt`;
  }
  return meas.kind === "area" ? formatArea(meas.value, cal, units) : formatLength(meas.value, cal, units);
}

/**
 * Per-segment length labels for a Multi-Length / Perimeter markup, in segment
 * order (including the closing segment when closed). Null for other types.
 * Recomputed from the live calibration like the overall label.
 */
export function segmentLabels(
  m: Markup,
  cal: ScaleCalibration | undefined,
  units: Units,
): string[] | null {
  if (m.type !== "polylength") return null;
  const pts = pathPoints(m.points, m.closed);
  const mult = slopeMultiplier(m.slope);
  const out: string[] = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const v = (cal ? calibratedDistance(a, b, cal) : Math.hypot(b.x - a.x, b.y - a.y)) * mult;
    out.push(cal ? formatLength(v, cal, units) : `${v.toFixed(1)} pt`);
  }
  return out;
}

/** The two endpoints of a straight linear markup (length / lengthdim), else null. */
function linearEndpoints(m: Markup): { a: Point; b: Point } | null {
  if (m.type === "length" || m.type === "lengthdim") {
    return { a: { x: m.x1, y: m.y1 }, b: { x: m.x2, y: m.y2 } };
  }
  return null;
}

/**
 * Signed real-world VERTICAL component of a linear markup (rise > 0, drop < 0),
 * in `cal.unit`. Uses `scaleY` so it's correct on anisotropic civil profiles.
 * Null for non-linear or uncalibrated markups.
 */
export function riseOf(m: Markup, cal: ScaleCalibration | undefined): number | null {
  const e = linearEndpoints(m);
  if (!e || !cal) return null;
  return (e.b.y - e.a.y) * cal.scaleY;
}

/** Real-world horizontal RUN (≥ 0) of a linear markup, in `cal.unit` (scaleX). */
export function runOf(m: Markup, cal: ScaleCalibration | undefined): number | null {
  const e = linearEndpoints(m);
  if (!e || !cal) return null;
  return Math.abs(e.b.x - e.a.x) * cal.scaleX;
}

/**
 * Slope of a linear markup as a fraction (rise / run) — unitless, so scale units
 * cancel. Null when the run is ~0 (vertical) or the markup isn't linear.
 */
export function slopeOf(m: Markup, cal: ScaleCalibration | undefined): number | null {
  const rise = riseOf(m, cal);
  const run = runOf(m, cal);
  if (rise == null || run == null || run < 1e-9) return null;
  return rise / run;
}
