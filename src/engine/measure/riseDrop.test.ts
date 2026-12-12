import { test } from "node:test";
import assert from "node:assert/strict";
import { riseDropAddend, setDepth, setRiseDrop } from "./riseDrop.ts";
import { computeMeasurement, riseOf } from "./measurement.ts";
import type { Markup } from "../scene/markup.ts";
import type { ScaleCalibration } from "./calibration.ts";

/**
 * §1061 Rise/Drop.
 *
 * ⚠⚠ **The first costing of this row called it a display toggle, because
 * `riseOf` already existed.** It is not the same thing, and the test below says
 * so in code rather than in prose: `riseOf` is derived from the drawn geometry,
 * §1061 is typed by a person and the geometry cannot know it.
 */

const cal = { scaleX: 2, scaleY: 2, unit: "ft" } as unknown as ScaleCalibration;
const line = (extra: Record<string, unknown> = {}) =>
  ({ id: "l", type: "length", page: 0, layerId: null, author: "t", createdAt: 0, subject: "S",
     strokeColor: "#000", strokeWidth: 1, strokeOpacity: 1, fillColor: null, fillOpacity: 1,
     lineStyle: "solid", x1: 0, y1: 0, x2: 10, y2: 0, ...extra }) as unknown as Markup;

test("⚠⚠ §1061 is NOT §966 — the typed value and the derived one are different numbers", () => {
  // A horizontal run in plan: the geometry has NO vertical component at all…
  const m = line({ riseDrop: 8 });
  assert.equal(riseOf(m, cal), 0, "the drawn geometry rises by nothing — it is a plan view");
  // …and yet the takeoff rises 8, because a riser is a dot in plan.
  assert.equal(computeMeasurement(m, cal)?.value, 20 + 8);
});

test("the rise is ADDED to the length total", () => {
  assert.equal(computeMeasurement(line(), cal)?.value, 20, "control: the bare length");
  assert.equal(computeMeasurement(line({ riseDrop: 5 }), cal)?.value, 25);
});

test("⚠ a DROP is negative and shortens the total", () => {
  assert.equal(computeMeasurement(line({ riseDrop: -5 }), cal)?.value, 15,
    "a negative rise/drop was ignored or made positive");
});

/**
 * ⚠⚠ Slope multiplies the DRAWN geometry; a rise/drop is pipe the drawing does
 * not contain. Applying the multiplier to it would correct a vertical run for a
 * slope it does not have.
 */
test("⚠⚠ the rise is added AFTER the slope multiplier, not before", () => {
  const sloped = line({ riseDrop: 10, slope: { unit: "grade", value: 100 } });
  const plain = computeMeasurement(line({ slope: { unit: "grade", value: 100 } }), cal)!.value;
  assert.equal(computeMeasurement(sloped, cal)?.value, plain + 10,
    "the rise was scaled by the slope");
  assert.ok(plain > 20, "control: the slope really does multiply the drawn length");
});

/**
 * ⚠⚠ The value is a real-world quantity in the markup's own unit. An
 * uncalibrated length is in raw canvas points, and adding one to the other
 * yields a number that is neither — silently, on a takeoff that reaches a bid.
 */
test("⚠⚠ an UNCALIBRATED measurement does not add it — that would mix units", () => {
  const raw = computeMeasurement(line({ riseDrop: 5 }), undefined);
  assert.equal(raw?.value, 10, "a real-world rise was added to a length in points");
  assert.equal(raw?.calibrated, false);
  // ⚠ Stored anyway, so calibrating the sheet later counts it without re-entry.
  assert.equal(riseDropAddend(line({ riseDrop: 5 }), true), 5);
  assert.equal(riseDropAddend(line({ riseDrop: 5 }), false), 0);
});

test("⚠ it does not touch an AREA — a vertical run adds no square footage", () => {
  const area = { ...line(), id: "a", type: "area",
    points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
    riseDrop: 7 } as unknown as Markup;
  const withRise = computeMeasurement(area, cal)?.value;
  const without = computeMeasurement({ ...area, riseDrop: undefined } as Markup, cal)?.value;
  assert.equal(withRise, without, "a rise/drop changed an area measurement");
});

/** ── the exclusion (§1059 and §1061 each name the other) ─────────────────── */

test("⚠⚠ setting a rise CLEARS the depth, and setting a depth clears the rise", () => {
  assert.deepEqual(setRiseDrop(8), { riseDrop: 8, depth: undefined });
  assert.deepEqual(setDepth(3), { depth: 3, riseDrop: undefined });
});

test("⚠ zero and null REMOVE the field rather than storing a zero", () => {
  // A rise of 0 is not a rise; storing it would make "has a rise/drop" true for
  // a markup that has none, and the properties bar would show the exclusion
  // biting on a value nobody set.
  assert.deepEqual(setRiseDrop(0), { riseDrop: undefined });
  assert.deepEqual(setRiseDrop(null), { riseDrop: undefined });
  assert.deepEqual(setDepth(0), { depth: undefined });
  // ⚠ And clearing one must NOT clear the other — that is a removal, not a swap.
  assert.ok(!("depth" in setRiseDrop(0)), "clearing a rise also cleared the depth");
});

test("⚠ a non-finite value contributes nothing", () => {
  assert.equal(riseDropAddend(line({ riseDrop: NaN }), true), 0);
  assert.equal(riseDropAddend(line({ riseDrop: Infinity }), true), 0);
});
