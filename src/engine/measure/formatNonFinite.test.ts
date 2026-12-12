import { test } from "node:test";
import assert from "node:assert/strict";
import {
  floatToFractionalInch, formatArea, formatLength, formatVolume, formatWallArea,
} from "./format.ts";
import type { ScaleCalibration } from "./calibration.ts";
import type { Units } from "../settings/schema.ts";

/**
 * **A measurement that is not a number must produce NOTHING — and must not take
 * the export down on the way.**
 *
 * ⚠⚠ **`gcd` recursed for ever on `NaN`.** `const gcd = (a, b) => b === 0 ? a :
 * gcd(b, a % b)` terminates for integers; `b === 0` is never true for `NaN`, so
 * `gcd(NaN, 16)` recursed until the stack died — `RangeError: Maximum call stack
 * size exceeded`, killing the whole save rather than reporting anything. Found
 * by passing an invalid unit name while probing something else, which is exactly
 * the shape a foreign document arrives in.
 *
 * ⚠⚠ **And the survivors printed `NaN`.** Every formatter ends in `.toFixed()`,
 * and `NaN.toFixed(2)` is the string `"NaN"` — so a bad scale put **`NaN'-"`**
 * and **`NaN SF`** onto a drawing, baked into the ink. The repo already forbids
 * exactly this for the legend and for `/Measure`: *"a sheet reading 40 SF where
 * it means square metres is not recoverable by looking at it."* `NaN SF` is
 * worse, because it is not even wrong in a way you could correct.
 *
 * ⚠ **How reachable is it?** `App.tsx` adopts a scale from an imported PDF only
 * when `REAL_UNIT_BY_SYMBOL` recognises the symbol (`if (unit)`), so the ordinary
 * path is already guarded and this is defence in depth rather than a live bug.
 * It is worth having anyway: these are pure functions with no such guarantee
 * about their callers, and the failure modes are a crash and a lie.
 */

const CAL: ScaleCalibration = {
  scaleX: 0.25, scaleY: 0.25, isAnisotropic: false, unit: "foot",
} as ScaleCalibration;

const U = {
  system: "imperial", imperialUnit: "feet-inches", metricUnit: "millimeter",
  fractionalPrecision: 16, decimalPlaces: 2, showUnits: true,
} as Units;

test("⚠⚠ a NaN length does not hang the formatter — gcd used to recurse for ever", () => {
  // Without the guard this throws RangeError rather than failing an assertion,
  // which is the point: the old behaviour was a crash, not a wrong answer.
  assert.equal(floatToFractionalInch(NaN, 16).text, "", "NaN inches must yield no text");
  assert.equal(floatToFractionalInch(Infinity, 16).text, "", "Infinity must yield no text");
  assert.equal(floatToFractionalInch(5.5, 0).text, "", "a zero denominator is not a precision");
});

test("⚠ …and the ordinary case still works — the guard must not swallow real values", () => {
  // The non-vacuity check. A guard that returned "" for everything would make
  // every assertion above pass and silently delete every measurement label.
  assert.equal(floatToFractionalInch(6.375, 16).text, "6 3/8");
  assert.equal(floatToFractionalInch(6.9375, 16).inches, 6, "6 15/16 keeps its whole inches");
  assert.equal(floatToFractionalInch(7, 16).text, "7", "an exact inch needs no fraction");
});

test("⚠⚠ no formatter ever emits the string NaN", () => {
  /**
   * All four, because `.toFixed()` is at the end of all four and each was
   * reachable: a length, an area, a volume (area × depth) and a wall area
   * (length × height). A takeoff reading `NaN SF` is the worst output this
   * subsystem can produce.
   */
  const bad = [NaN, Infinity, -Infinity];
  for (const v of bad) {
    assert.equal(formatLength(v, CAL, U), "", `formatLength(${v})`);
    assert.equal(formatArea(v, CAL, U), "", `formatArea(${v})`);
    assert.equal(formatVolume(v, 2, CAL, U), "", `formatVolume(${v})`);
    assert.equal(formatWallArea(v, 2, CAL, U), "", `formatWallArea(${v})`);
  }
  // A non-finite SECOND argument counts too — depth and height are user input.
  assert.equal(formatVolume(10, NaN, CAL, U), "", "a NaN depth must not print");
  assert.equal(formatWallArea(10, Infinity, CAL, U), "", "an infinite height must not print");
  // …and a broken CALIBRATION, which is where a foreign /Measure lands.
  const broken = { ...CAL, scaleX: NaN } as ScaleCalibration;
  assert.equal(formatLength(10, broken, U), "", "a NaN scale must not print a number");
});

test("⚠ the real values still format — this suite is not just asserting emptiness", () => {
  assert.notEqual(formatLength(10, CAL, U), "", "a valid length stopped formatting");
  assert.notEqual(formatArea(10, CAL, U), "", "a valid area stopped formatting");
  assert.notEqual(formatVolume(10, 2, CAL, U), "", "a valid volume stopped formatting");
  assert.notEqual(formatWallArea(10, 2, CAL, U), "", "a valid wall area stopped formatting");
  assert.match(formatArea(10, CAL, U), /SF/, "square feet is the AEC convention");
});
