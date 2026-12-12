/**
 * Measurement value formatting (spec §26). Turns a calibrated real-world value
 * into a display string per the user's Units settings: architectural feet-inch
 * fractions, engineering/decimal feet, decimal inches, or metric decimal.
 */
import type { Units } from "../settings/schema";
import type { ScaleCalibration } from "./calibration";
import { convertArea, convertLength, UNIT_SYMBOL, type RealUnit } from "./units";

/**
 * ⚠⚠ **Guarded against non-finite input, which used to CRASH THE EXPORT.**
 * `b === 0` is never true for `NaN`, so `gcd(NaN, 16)` recurses until the stack
 * dies — `RangeError: Maximum call stack size exceeded`, taking down the whole
 * save rather than reporting anything.
 *
 * ⚠ It is reachable from a THIRD-PARTY file, not just from a bug. A calibration
 * can come from an imported PDF's `/Measure` dictionary, and `UNIT_SYMBOL` maps
 * a fixed set of symbols; one it does not know yields `undefined`, the
 * conversion yields `NaN`, and the formatter is handed it. Found by passing an
 * invalid unit name while probing something else — which is exactly the shape a
 * foreign document arrives in.
 */
const gcd = (a: number, b: number): number =>
  !Number.isFinite(a) || !Number.isFinite(b) ? NaN : b === 0 ? a : gcd(b, a % b);

/**
 * Format a decimal inches value as an architectural fraction, e.g.
 * `6 3/8`, `6`, `7` (rolled over from 6 15/16 @ 1/16 → 7). No feet handling —
 * the caller composes feet + inches.
 */
export function floatToFractionalInch(inches: number, precision: number): { inches: number; text: string } {
  /**
   * ⚠⚠ A value that is not a number gets NO TEXT, rather than `NaN 1/16`.
   *
   * The rule this repo states for measurements everywhere else: *"a sheet
   * reading 40 SF where it means square metres is not recoverable by looking at
   * it"* — so drawing nothing beats drawing a confident wrong number, and
   * `NaN` on a takeoff is the most confident wrong number there is. The caller
   * treats an empty `text` as "no label".
   */
  if (!Number.isFinite(inches) || !Number.isFinite(precision) || precision <= 0) {
    return { inches: NaN, text: "" };
  }
  const whole = Math.floor(inches);
  let num = Math.round((inches - whole) * precision);
  let den = precision;
  let outInches = whole;
  if (num === den) {
    outInches += 1; // fraction rounded up to the next whole inch
    num = 0;
  }
  if (num === 0) return { inches: outInches, text: `${outInches}` };
  const g = gcd(num, den);
  return { inches: outInches, text: `${outInches} ${num / g}/${den / g}` };
}

/**
 * The fraction denominator to display at: the DOCUMENT's, when it states one,
 * else the user's setting.
 *
 * A drawing's own `/Measure` number format records the precision it was
 * authored at. Honouring it is the difference between reporting what the sheet
 * says and reporting more precision than it ever claimed — `4'-4 15/16"` for a
 * dimension the file itself calls `4'-5"`.
 */
const precisionFor = (u: Units, cal?: ScaleCalibration): number =>
  cal?.fractionalPrecision ?? u.fractionalPrecision;

/** Architectural feet-inches from a value in feet, e.g. `12'-6 3/8"`. */
function formatArchitectural(feet: number, u: Units, cal?: ScaleCalibration): string {
  const sign = feet < 0 ? "-" : "";
  const totalInches = Math.abs(feet) * 12;
  let ft = Math.floor(totalInches / 12);
  const remInches = totalInches - ft * 12;
  const frac = floatToFractionalInch(remInches, precisionFor(u, cal));
  let inchText = frac.text;
  if (frac.inches === 12) {
    // 11 x/y rounded up to a full foot
    ft += 1;
    inchText = "0";
  }
  return u.showUnits ? `${sign}${ft}'-${inchText}"` : `${sign}${ft}-${inchText}`;
}

/** The real-world display unit implied by the settings (for the value + symbol). */
function displayUnit(u: Units): RealUnit {
  if (u.system === "metric") return u.metricUnit;
  return u.imperialUnit === "inches" ? "inch" : "foot";
}

/** Short label for the LENGTH display unit implied by the settings (ft/in/m/pt). */
export function lengthUnitLabel(u: Units): string {
  if (u.system === "pixel") return "pt";
  return UNIT_SYMBOL[displayUnit(u)];
}

/** Short label for the AREA display unit implied by the settings (SF/m²/pt²). */
export function areaUnitLabel(u: Units): string {
  if (u.system === "pixel") return "pt²";
  if (u.system === "imperial") return "SF"; // AEC convention regardless of length style
  return `${UNIT_SYMBOL[u.metricUnit]}²`;
}

/** The real length unit that Depth/Volume are expressed in (feet / metres). */
export function displayLengthUnit(u: Units): RealUnit {
  return u.system === "metric" ? u.metricUnit : "foot";
}

/** Short label for the VOLUME display unit implied by the settings (CF/m³). */
export function volumeUnitLabel(u: Units): string {
  if (u.system === "metric") return `${UNIT_SYMBOL[u.metricUnit]}³`;
  return "CF"; // cubic feet — AEC convention
}

/**
 * Format a volume given a calibrated area (in `cal.unit²`) and a depth (in the
 * display length unit). Converts the area to the display unit², multiplies by
 * depth, and labels CF (imperial) / <unit>³ (metric).
 */
export function formatVolume(areaInCalUnit2: number, depth: number, cal: ScaleCalibration, u: Units): string {
  if (unusable(areaInCalUnit2, cal) || !Number.isFinite(depth)) return NO_VALUE;
  const target = displayLengthUnit(u);
  const areaDisp = convertArea(areaInCalUnit2, cal.unit, target); // display unit²
  const vol = areaDisp * depth; // display unit³
  const text = vol.toFixed(u.decimalPlaces);
  return u.showUnits ? `${text} ${volumeUnitLabel(u)}` : text;
}

/**
 * Format a wall area = a linear length (in `cal.unit`) × a height (in the display
 * length unit). Converts the length to the display unit, multiplies by height,
 * and labels SF (imperial) / <unit>² (metric).
 */
export function formatWallArea(lengthInCalUnit: number, height: number, cal: ScaleCalibration, u: Units): string {
  if (unusable(lengthInCalUnit, cal) || !Number.isFinite(height)) return NO_VALUE;
  const target = displayLengthUnit(u);
  const lenDisp = convertLength(lengthInCalUnit, cal.unit, target); // display unit
  const area = lenDisp * height; // display unit²
  const text = area.toFixed(u.decimalPlaces);
  return u.showUnits ? `${text} ${areaUnitLabel(u)}` : text;
}

/**
 * ⚠⚠ **A measurement that is not a number gets NO TEXT.**
 *
 * Every formatter below ends in `.toFixed()`, and `NaN.toFixed(2)` is the string
 * `"NaN"` — so a bad scale used to put **`NaN'-"`** and **`NaN SF`** on a
 * drawing, baked into the ink where nobody can tell what it was meant to say.
 * That is the failure this codebase already forbids in as many words for the
 * legend and for `/Measure`: *"a sheet reading 40 SF where it means square
 * metres is not recoverable by looking at it"*. `NaN SF` is worse.
 *
 * ⚠ An empty string is the caller's signal for "no label", the same as an
 * uncalibrated sheet. Silence is the honest output when there is no number.
 */
const NO_VALUE = "";
const unusable = (v: number, cal: ScaleCalibration): boolean =>
  !Number.isFinite(v) || !Number.isFinite(cal.scaleX);

/**
 * Format a length. `value` is in `cal.unit`; the result is converted to the
 * user's display unit and styled. Pixel/uncalibrated systems fall back to raw
 * points (the caller passes the point length as `value` with a pixel unit).
 */
export function formatLength(value: number, cal: ScaleCalibration, u: Units): string {
  if (unusable(value, cal)) return NO_VALUE;
  if (u.system === "pixel") {
    return u.showUnits ? `${value.toFixed(u.decimalPlaces)} pt` : value.toFixed(u.decimalPlaces);
  }
  const target = displayUnit(u);
  const v = convertLength(value, cal.unit, target);
  if (u.system === "imperial" && u.imperialUnit === "feet-inches") return formatArchitectural(v, u, cal);
  const sym = UNIT_SYMBOL[target];
  const text = v.toFixed(u.decimalPlaces);
  return u.showUnits ? `${text}${sym === "'" || sym === '"' ? sym : " " + sym}` : text;
}

/** Format an area. `value` is in `cal.unit²`. Imperial areas render as SF/SI. */
export function formatArea(value: number, cal: ScaleCalibration, u: Units): string {
  if (unusable(value, cal)) return NO_VALUE;
  if (u.system === "pixel") {
    return u.showUnits ? `${value.toFixed(u.decimalPlaces)} pt²` : value.toFixed(u.decimalPlaces);
  }
  if (u.system === "imperial") {
    // Square feet ("SF") is the AEC convention regardless of the length style.
    const sf = convertArea(value, cal.unit, "foot");
    const text = sf.toFixed(u.decimalPlaces);
    return u.showUnits ? `${text} SF` : text;
  }
  const target = u.metricUnit;
  const v = convertArea(value, cal.unit, target);
  const text = v.toFixed(u.decimalPlaces);
  return u.showUnits ? `${text} ${UNIT_SYMBOL[target]}²` : text;
}
