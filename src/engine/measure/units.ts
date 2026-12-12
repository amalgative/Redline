/**
 * Real-world unit conversion for the measurement/takeoff engine (spec §26).
 * Everything reduces to meters as the base, so any unit converts to any other.
 */

export type RealUnit =
  | "inch"
  | "foot"
  | "yard"
  | "mile"
  | "millimeter"
  | "centimeter"
  | "meter"
  | "kilometer";

/**
 * A PDF `/Measure` number-format unit symbol → our unit.
 *
 * Revu writes `(')` for feet and `(")` for inches in the `/U` of a measure
 * dictionary; metric sheets use the usual abbreviations. An unknown symbol
 * returns undefined so the caller leaves the document uncalibrated rather than
 * guessing a scale — a wrong scale silently mis-states every quantity.
 */
export const REAL_UNIT_BY_SYMBOL: Record<string, RealUnit> = {
  "'": "foot",
  ft: "foot",
  feet: "foot",
  '"': "inch",
  in: "inch",
  yd: "yard",
  mi: "mile",
  mm: "millimeter",
  cm: "centimeter",
  m: "meter",
  km: "kilometer",
};

/** Meters per one of each unit (the base for all conversions). */
export const UNIT_TO_METERS: Record<RealUnit, number> = {
  inch: 0.0254,
  foot: 0.3048,
  yard: 0.9144,
  mile: 1609.344,
  millimeter: 0.001,
  centimeter: 0.01,
  meter: 1,
  kilometer: 1000,
};

/** Short symbol for a unit (length). Area appends ² at the call site. */
export const UNIT_SYMBOL: Record<RealUnit, string> = {
  inch: '"',
  foot: "'",
  yard: "yd",
  mile: "mi",
  millimeter: "mm",
  centimeter: "cm",
  meter: "m",
  kilometer: "km",
};

/** Convert a length value between units. */
export function convertLength(value: number, from: RealUnit, to: RealUnit): number {
  if (from === to) return value;
  return (value * UNIT_TO_METERS[from]) / UNIT_TO_METERS[to];
}

/** Convert an area value (unit²) between units. */
export function convertArea(value: number, from: RealUnit, to: RealUnit): number {
  if (from === to) return value;
  const k = UNIT_TO_METERS[from] / UNIT_TO_METERS[to];
  return value * k * k;
}
