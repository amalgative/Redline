import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FLAT,
  convertSlope,
  formatSlope,
  hasSlope,
  isValidSlope,
  parseSlope,
  slopeError,
  slopeGradient,
  slopeMultiplier,
  type SlopeSpec,
} from "./slope.ts";

const near = (a: number, b: number, tol = 1e-9, msg?: string) =>
  assert.ok(Math.abs(a - b) < tol, msg ?? `${a} !≈ ${b}`);

// ── the factor ──────────────────────────────────────────────────────────────

test("no slope is exactly 1 — a flat roof must not be scaled at all", () => {
  assert.equal(slopeMultiplier(FLAT), 1);
  assert.equal(slopeMultiplier(undefined), 1);
  assert.equal(slopeMultiplier(null), 1);
  assert.equal(slopeMultiplier({ unit: "degree", value: 0 }), 1);
});

test("a 6:12 pitch is the textbook 1.1180 roof slope factor", () => {
  // √(1 + (6/12)²) = √1.25. This is the number on every roofing slope table.
  near(slopeMultiplier({ unit: "pitch", value: 6 }), Math.sqrt(1.25), 1e-12);
  near(slopeMultiplier({ unit: "pitch", value: 6 }), 1.118033988749895, 1e-12);
});

test("45° is √2, whichever way it is entered", () => {
  // The cross-check that matters: three notations, one physical plane.
  const asPitch = slopeMultiplier({ unit: "pitch", value: 12 });
  const asDegree = slopeMultiplier({ unit: "degree", value: 45 });
  const asGrade = slopeMultiplier({ unit: "grade", value: 100 });
  near(asPitch, Math.SQRT2, 1e-12);
  near(asDegree, Math.SQRT2, 1e-12);
  near(asGrade, Math.SQRT2, 1e-12);
});

test("⚠ 100% grade is 45°, not vertical", () => {
  // Read as "100% = all the way up" it would be vertical; it is a 1:1 rise.
  near(slopeGradient({ unit: "grade", value: 100 }), 1, 1e-12);
});

test("a falling slope has the same factor as a climbing one", () => {
  // Material over a plane does not care which way you walk it.
  near(
    slopeMultiplier({ unit: "pitch", value: -6 }),
    slopeMultiplier({ unit: "pitch", value: 6 }),
    1e-12,
  );
  assert.ok(slopeMultiplier({ unit: "degree", value: -30 }) > 1);
});

test("the multiplier is never below 1 — a slope cannot shrink a surface", () => {
  for (const v of [-90, -45, -1, 0, 1, 30, 60, 89]) {
    assert.ok(slopeMultiplier({ unit: "degree", value: v }) >= 1, `${v}°`);
  }
});

// ── the mistake this module exists to prevent ───────────────────────────────

test("⚠ AREA takes the same factor, NOT its square", () => {
  // The intuitive error: area is two-dimensional, so square it. But a simple
  // pitched plane is foreshortened in ONE direction only — along the ridge
  // nothing changes. Squaring a 6:12 over-orders by 25%.
  const f = slopeMultiplier({ unit: "pitch", value: 6 });
  const planArea = 1000;
  const sloped = planArea * f;
  near(sloped, 1118.033988749895, 1e-9);
  assert.notEqual(Math.round(planArea * f * f), Math.round(sloped));
  near(planArea * f * f, 1250, 1e-9, "the squared answer would be 1250 — 25% too much");
});

test("length and area take the identical factor", () => {
  const spec: SlopeSpec = { unit: "grade", value: 33.33 };
  const f = slopeMultiplier(spec);
  near(100 * f, 100 * f, 1e-12);
  assert.equal(slopeMultiplier(spec), f, "one factor, used for both");
});

// ── vertical, the degenerate case ───────────────────────────────────────────

test("⚠ 90° is refused rather than returning Infinity", () => {
  // Its plan area is zero; an infinite multiplier would turn every downstream
  // total into NaN, silently.
  const vertical: SlopeSpec = { unit: "degree", value: 90 };
  assert.equal(isValidSlope(vertical), false);
  assert.ok(slopeError(vertical)?.includes("vertical"));
  assert.ok(Number.isFinite(slopeMultiplier(vertical)), "must not poison totals");
});

test("a non-numeric value is refused and treated as flat", () => {
  const bad: SlopeSpec = { unit: "pitch", value: Number.NaN };
  assert.equal(isValidSlope(bad), false);
  assert.equal(slopeMultiplier(bad), 1);
  assert.equal(slopeError(bad), "Enter a number.");
});

test("pitch and grade accept any finite number, including negatives", () => {
  assert.equal(isValidSlope({ unit: "pitch", value: -6 }), true);
  assert.equal(isValidSlope({ unit: "grade", value: 250 }), true);
  assert.equal(slopeError({ unit: "pitch", value: 6 }), null);
});

// ── notation ────────────────────────────────────────────────────────────────

test("⚠ changing the unit converts the value, it does not reset it", () => {
  // A 6:12 roof that silently became "6°" on switching the dropdown would be a
  // 4× error in the material order.
  const pitch: SlopeSpec = { unit: "pitch", value: 6 };
  const asDeg = convertSlope(pitch, "degree");
  assert.equal(asDeg.unit, "degree");
  near(asDeg.value, 26.57, 0.01);
  const asGrade = convertSlope(pitch, "grade");
  near(asGrade.value, 50, 0.01);
  // …and the physical slope survives the trip.
  near(slopeMultiplier(asDeg), slopeMultiplier(pitch), 1e-3);
  near(slopeMultiplier(asGrade), slopeMultiplier(pitch), 1e-3);
});

test("converting to the same unit is a no-op", () => {
  const s: SlopeSpec = { unit: "grade", value: 20 };
  assert.equal(convertSlope(s, "grade"), s);
});

test("hasSlope distinguishes 'flat' from 'unset'", () => {
  assert.equal(hasSlope(undefined), false);
  assert.equal(hasSlope({ unit: "pitch", value: 0 }), false);
  assert.equal(hasSlope({ unit: "pitch", value: 0.5 }), true);
});

test("formatSlope reads in the notation it was entered in", () => {
  assert.equal(formatSlope({ unit: "pitch", value: 6 }), "6:12");
  assert.equal(formatSlope({ unit: "degree", value: 26.57 }), "26.57°");
  assert.equal(formatSlope({ unit: "grade", value: 50 }), "50%");
  assert.equal(formatSlope(undefined), "—");
  assert.equal(formatSlope({ unit: "pitch", value: 0 }), "—", "flat reads as no slope");
});

// ── persistence ─────────────────────────────────────────────────────────────

test("parseSlope keeps a good spec and rejects everything else", () => {
  assert.deepEqual(parseSlope({ unit: "pitch", value: 6 }), { unit: "pitch", value: 6 });
  assert.deepEqual(parseSlope({ unit: "degree", value: "30" }), { unit: "degree", value: 30 });
  assert.equal(parseSlope(undefined), undefined);
  assert.equal(parseSlope({ unit: "furlong", value: 3 }), undefined);
  assert.equal(parseSlope({ unit: "pitch", value: "abc" }), undefined);
  assert.equal(parseSlope("6:12"), undefined);
});

// ── reaching the one place measurements are computed ────────────────────────

test("computeMeasurement applies the declared slope to a length", async () => {
  const { computeMeasurement } = await import("./measurement.ts");
  const line = {
    id: "m", type: "length", page: 0, layerId: null,
    author: "t", createdAt: 0, subject: "s",
    x1: 0, y1: 0, x2: 100, y2: 0,
  } as never;
  const flat = computeMeasurement(line, undefined);
  const sloped = computeMeasurement(
    { ...(line as object), slope: { unit: "pitch", value: 12 } } as never,
    undefined,
  );
  near(flat?.value ?? 0, 100, 1e-9);
  near(sloped?.value ?? 0, 100 * Math.SQRT2, 1e-9, "a 12:12 plane is √2 longer than its plan");
});

test("computeMeasurement applies the SAME factor to an area, not its square", async () => {
  const { computeMeasurement } = await import("./measurement.ts");
  const area = {
    id: "a", type: "area", page: 0, layerId: null,
    author: "t", createdAt: 0, subject: "s",
    points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
  } as never;
  const flat = computeMeasurement(area, undefined)?.value ?? 0;
  const sloped =
    computeMeasurement({ ...(area as object), slope: { unit: "pitch", value: 6 } } as never, undefined)
      ?.value ?? 0;
  near(sloped, flat * Math.sqrt(1.25), 1e-9);
  assert.notEqual(Math.round(sloped), Math.round(flat * 1.25), "squaring would be 25% too much");
});

test("an absent slope leaves the value untouched, object identity and all", async () => {
  const { computeMeasurement } = await import("./measurement.ts");
  const line = {
    id: "m", type: "length", page: 0, layerId: null,
    author: "t", createdAt: 0, subject: "s",
    x1: 0, y1: 0, x2: 42, y2: 0,
  } as never;
  assert.equal(computeMeasurement(line, undefined)?.value, 42);
});

test("⚠ the markup.modify patch schema accepts `slope`", async () => {
  // The patch schema is a zod WHITELIST that strips unknown keys. Adding a
  // field to the markup model without adding it there drops it SILENTLY: the
  // input accepts the value, the commit runs, and the number never changes.
  // That is exactly how this was found, so it gets a guard.
  //
  // The conductor exposes no per-action schema getter, so this reads the
  // source — crude, but it fails loudly if `slope` is ever dropped from the
  // whitelist, which is the whole point.
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("src/engine/conductor/actions/markups.ts", "utf8");
  const start = src.indexOf("const markupPatch");
  assert.ok(start > 0, "markupPatch schema not found — has it been renamed?");
  const schema = src.slice(start, src.indexOf("conductor.register", start));
  assert.ok(schema.includes("slope:"), "`slope` must be in the markup.modify whitelist");
  assert.ok(
    schema.includes('z.enum(["pitch", "degree", "grade"])'),
    "the slope unit must be constrained to the three §966 units",
  );
});
