/**
 * Slope multipliers for sloped takeoff (Feature_list.md §966, §1031, §143).
 *
 * > Slope: Describes the slope ratio for the measurement, allowing for accurate
 * > calculations of materials over a sloped plane. To set a slope, select a unit
 * > of measure for it (Pitch, Degree, or Grade) and enter the value in the
 * > corresponding field.
 *
 * A roof is drawn in PLAN. The area you measure off the sheet is its horizontal
 * projection, not the surface you have to buy shingles for — the real surface is
 * longer up the slope by a factor this module computes. Estimators call the
 * result the "roof slope factor", and getting it wrong under-orders material on
 * every sloped job.
 *
 * ## ⚠ This is not `measurement.ts`'s `slopeOf`
 *
 * `slopeOf` measures the gradient OF A DRAWN LINE — a civil profile where the
 * drawing itself is a section and the rise is on the page. This is the opposite:
 * the drawing shows no slope at all, and the user DECLARES the pitch of the
 * plane the measurement lies on. One is measured, the other is asserted; they
 * must not be wired to each other.
 *
 * ## The maths, and why area is not squared
 *
 * All three units reduce to a gradient `t = tan θ`:
 *
 * - **Pitch** — rise per **12** of run, the imperial roofing convention. "6"
 *   means 6-in-12, so `t = 6/12`.
 * - **Degree** — the angle directly, `t = tan(θ)`.
 * - **Grade** — rise as a PERCENTAGE of run, `t = grade/100`. A 100% grade is
 *   45°, which surprises people who read it as "vertical".
 *
 * The multiplier is then `√(1 + t²)` = `1 / cos θ`.
 *
 * ⚠ **Area takes the SAME factor, not its square.** A simple pitched plane is
 * foreshortened in one direction only — the eaves-to-ridge direction — while the
 * length along the ridge is unaffected. Squaring it (the intuitive mistake,
 * since area is two-dimensional) over-orders by the factor again: a 6:12 roof
 * would come out 25% too big.
 */

export type SlopeUnit = "pitch" | "degree" | "grade";

export interface SlopeSpec {
  unit: SlopeUnit;
  /** Rise per 12 (pitch), degrees (degree), or percent (grade). */
  value: number;
}

/** No slope — a flat plane, multiplier exactly 1. */
export const FLAT: SlopeSpec = Object.freeze({ unit: "pitch", value: 0 }) as SlopeSpec;

export const SLOPE_UNITS: { id: SlopeUnit; label: string; hint: string }[] = [
  { id: "pitch", label: "Pitch", hint: "Rise per 12 of run — 6 means 6:12." },
  { id: "degree", label: "Degree", hint: "The angle from horizontal, in degrees." },
  { id: "grade", label: "Grade", hint: "Rise as a percent of run — 100% is 45°." },
];

/**
 * The gradient `tan θ` a spec describes.
 *
 * ⚠ A degree value at or past 90 is a vertical plane, whose projected area is
 * zero and whose multiplier is infinite. Rather than returning Infinity and
 * poisoning every downstream total with NaN, it is clamped just under vertical
 * and the UI refuses the input — see `isValidSlope`.
 */
export function slopeGradient(spec: SlopeSpec): number {
  if (!Number.isFinite(spec.value)) return 0;
  switch (spec.unit) {
    case "pitch":
      return spec.value / 12;
    case "grade":
      return spec.value / 100;
    case "degree": {
      const deg = Math.max(-89.9, Math.min(89.9, spec.value));
      return Math.tan((deg * Math.PI) / 180);
    }
  }
}

/**
 * The factor a plan quantity is multiplied by to give the sloped quantity.
 *
 * Always ≥ 1: a slope can only make the real surface longer than its plan
 * projection, so a negative rise (a fall) has the same factor as the climb.
 */
export function slopeMultiplier(spec: SlopeSpec | undefined | null): number {
  if (!spec) return 1;
  const t = slopeGradient(spec);
  if (!Number.isFinite(t)) return 1;
  return Math.sqrt(1 + t * t);
}

/** Whether a typed value is usable. The UI shows why when it isn't. */
export function isValidSlope(spec: SlopeSpec): boolean {
  if (!Number.isFinite(spec.value)) return false;
  if (spec.unit === "degree") return Math.abs(spec.value) < 90;
  // A pitch or grade is a ratio; any finite number is meaningful, though a
  // negative one is just the same plane falling the other way.
  return true;
}

/** Why a value was refused, for the field's hint. */
export function slopeError(spec: SlopeSpec): string | null {
  if (!Number.isFinite(spec.value)) return "Enter a number.";
  if (spec.unit === "degree" && Math.abs(spec.value) >= 90)
    return "A slope of 90° is vertical — its plan area is zero, so it cannot be scaled.";
  return null;
}

/** True when the spec would change any quantity at all. */
export function hasSlope(spec: SlopeSpec | undefined | null): boolean {
  return !!spec && Number.isFinite(spec.value) && Math.abs(slopeGradient(spec)) > 1e-9;
}

/** How the slope reads in the Properties panel and the Markups List. */
export function formatSlope(spec: SlopeSpec | undefined | null): string {
  if (!hasSlope(spec)) return "—";
  const s = spec as SlopeSpec;
  const n = Math.round(s.value * 100) / 100;
  switch (s.unit) {
    case "pitch":
      return `${n}:12`;
    case "degree":
      return `${n}°`;
    case "grade":
      return `${n}%`;
  }
}

/**
 * The same slope expressed in another unit, for switching the dropdown.
 *
 * ⚠ Converts the VALUE rather than resetting it. Changing the unit is a change
 * of notation, not of the roof — a 6:12 roof that silently became "6°" when the
 * user looked at it in degrees would be a 4× error in the material order.
 */
export function convertSlope(spec: SlopeSpec, to: SlopeUnit): SlopeSpec {
  if (spec.unit === to) return spec;
  const t = slopeGradient(spec);
  switch (to) {
    case "pitch":
      return { unit: "pitch", value: round2(t * 12) };
    case "grade":
      return { unit: "grade", value: round2(t * 100) };
    case "degree":
      return { unit: "degree", value: round2((Math.atan(t) * 180) / Math.PI) };
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Parse a persisted slope, or undefined when there isn't a usable one. */
export function parseSlope(raw: unknown): SlopeSpec | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const unit = o.unit;
  if (unit !== "pitch" && unit !== "degree" && unit !== "grade") return undefined;
  const value = Number(o.value);
  if (!Number.isFinite(value)) return undefined;
  return { unit, value };
}
