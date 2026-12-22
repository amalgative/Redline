import test from "node:test";
import assert from "node:assert/strict";
import { effectiveOrtho, NO_SCALE_REASON, orthoAngle, parseDistance, parsePrecisionInput, projectNextPoint } from "./precisionInput.ts";
import type { ScaleCalibration } from "./calibration.ts";

/**
 * §138 / §43.0 — Sketch to Scale's parser and projection.
 *
 * ⚠⚠ **EVERY TEST HERE IS ABOUT A WRONG ANSWER THAT LOOKS RIGHT.** A mis-parse
 * does not throw: it draws a line of exactly the kind asked for, at the wrong
 * length, on a drawing somebody builds from. So the assertions are on VALUES,
 * and the refusals are asserted as refusals rather than as "not a crash".
 */

const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  assert.equal(r.ok, true, `expected ok, got: ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
};

/* ── distances ───────────────────────────────────────────────────────────── */

/**
 * ⚠⚠⚠ THE ONE MOST LIKELY TO SHIP WRONG. `12'-6"` is twelve feet six inches —
 * 12.5. Every other reading is a plausible number: 12.6 (the dash eaten, out by
 * 1.2 inches), 11.5 (the dash as subtraction), or 6 (the feet dropped).
 */
test("⚠⚠⚠ 12'-6\" is 12.5 feet — the dash is a SEPARATOR, not a minus", () => {
  const r = ok(parseDistance(`12'-6"`, "foot"));
  assert.equal(r.value, 12.5);
  assert.equal(r.unit, "foot");
  assert.notEqual(r.value, 12.6, "the dash was eaten and the inches read as a decimal");
  assert.notEqual(r.value, 11.5, "the dash was read as subtraction");
});

test("⚠ the same value written the other legal ways agrees exactly", () => {
  for (const form of [`12'6"`, `12' 6"`, `12'-6`]) {
    assert.equal(ok(parseDistance(form, "foot")).value, 12.5, `${form} must be 12.5 ft`);
  }
});

test("⚠ a single value carries its own unit", () => {
  assert.deepEqual(ok(parseDistance("10.5'", "meter")), { ok: true, value: 10.5, unit: "foot" });
  assert.deepEqual(ok(parseDistance("3.8m", "foot")), { ok: true, value: 3.8, unit: "meter" });
  assert.deepEqual(ok(parseDistance("400mm", "foot")), { ok: true, value: 400, unit: "millimeter" });
  assert.deepEqual(ok(parseDistance(`6"`, "foot")), { ok: true, value: 6, unit: "inch" });
});

test("⚠⚠ a BARE number takes the active unit — which the field must be showing", () => {
  assert.deepEqual(ok(parseDistance("400", "millimeter")), { ok: true, value: 400, unit: "millimeter" });
  assert.deepEqual(ok(parseDistance("400", "foot")), { ok: true, value: 400, unit: "foot" });
});

/* ── refusals: the whole safety argument ─────────────────────────────────── */

test("⚠⚠⚠ `12-6` is REFUSED — feet-and-inches to one reader, subtraction to another", () => {
  const r = parseDistance("12-6", "foot");
  assert.equal(r.ok, false, "an unmarked pair must never be guessed at");
});

test("⚠⚠ an unknown unit is refused, NOT read as a bare number", () => {
  const r = parseDistance("400furlongs", "foot");
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.reason, /not a unit/i);
});

test("⚠ a negative distance is refused and says what to do instead", () => {
  const r = parseDistance("-5'", "foot");
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.reason, /angle/i, "it must point at the way to go backwards");
});

test("⚠⚠ inches of 12 or more are refused rather than normalised", () => {
  // Normalising would accept 12'-18" as 13'-6" — a value the user never wrote.
  const r = parseDistance(`12'-18"`, "foot");
  assert.equal(r.ok, false);
});

test("⚠ empty input is refused with an example, not a bare failure", () => {
  const r = parseDistance("   ", "foot");
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.reason, /12'-6"|400mm/);
});

/* ── commands ────────────────────────────────────────────────────────────── */

test("a distance and an angle together", () => {
  const r = ok(parsePrecisionInput(`12'-6" @30`, "foot"));
  assert.deepEqual(r.input, { kind: "polar", distance: 12.5, unit: "foot", angleDeg: 30 });
});

test("⚠ an angle alone, and a NEGATIVE angle, are both commands", () => {
  assert.deepEqual(ok(parsePrecisionInput("@45", "foot")).input, { kind: "polar", distance: null, unit: null, angleDeg: 45 });
  assert.deepEqual(ok(parsePrecisionInput("@-90", "foot")).input, { kind: "polar", distance: null, unit: null, angleDeg: -90 });
});

/**
 * ⚠⚠⚠ ONE KEYSTROKE APART, AND THEY MEAN DIFFERENT THINGS. `@10,5` is an
 * offset; `@10.5` is an angle. Anyone who writes decimals with a comma — most of
 * Europe — types the first and means the second. It cannot be settled from the
 * text, so the rule is fixed here and the field must show what was understood.
 */
test("⚠⚠⚠ @10,5 is an OFFSET and @10.5 is an ANGLE", () => {
  assert.deepEqual(ok(parsePrecisionInput("@10,5", "foot")).input, { kind: "offset", dx: 10, dy: 5, unit: "foot" });
  assert.deepEqual(ok(parsePrecisionInput("@10.5", "foot")).input, { kind: "polar", distance: null, unit: null, angleDeg: 10.5 });
});

test("⚠ a length before an offset is refused — the offset already carries it", () => {
  assert.equal(parsePrecisionInput(`12' @10,5`, "foot").ok, false);
});

test("⚠⚠ d= and r= are kept apart — confusing them is a factor of two", () => {
  assert.deepEqual(ok(parsePrecisionInput("d=12'", "foot")).input, { kind: "circle", of: "diameter", value: 12, unit: "foot" });
  assert.deepEqual(ok(parsePrecisionInput("r=5m", "foot")).input, { kind: "circle", of: "radius", value: 5, unit: "meter" });
});

test("⚠ a malformed angle is refused, not read as zero", () => {
  const r = parsePrecisionInput("12' @abc", "foot");
  assert.equal(r.ok, false, "@abc must not become 0° — that draws due east");
});

/* ── ortho ───────────────────────────────────────────────────────────────── */

test("orthoAngle snaps to the nearest quarter turn, including negatives", () => {
  assert.equal(orthoAngle(30), 0);
  assert.equal(orthoAngle(46), 90);
  assert.equal(orthoAngle(-46), -90);
  assert.equal(orthoAngle(181), 180);
});

/* ── projection ──────────────────────────────────────────────────────────── */

/** 1 PDF point = 2 feet. */
const CAL: ScaleCalibration = { scaleX: 2, scaleY: 2, isAnisotropic: false, unit: "foot" };
const P0 = { x: 100, y: 100 };

test("a distance at 0° moves along +x, converted by the scale", () => {
  const r = ok(projectNextPoint(P0, `12' @0`, CAL, "foot"));
  assert.equal(r.point.x, 106, "12 feet at 2 ft per point is 6 points");
  assert.equal(r.point.y, 100);
});

test("⚠ the input's own unit is honoured, not the fallback", () => {
  // 24 inches = 2 feet = 1 point.
  const r = ok(projectNextPoint(P0, `24" @0`, CAL, "meter"));
  assert.ok(Math.abs(r.point.x - 101) < 1e-9, `expected 101, got ${r.point.x}`);
});

/**
 * ⚠⚠⚠ THE ANISOTROPIC TRAP. `scaleX` and `scaleY` differ on a civil profile.
 * Converting the distance ONCE and then splitting it by cos/sin draws the right
 * LENGTH in the wrong SHAPE — and every measurement afterwards reports it
 * correctly, so nothing downstream contradicts it.
 */
test("⚠⚠⚠ an anisotropic scale converts each axis with its OWN scale", () => {
  const aniso: ScaleCalibration = { scaleX: 2, scaleY: 4, isAnisotropic: true, unit: "foot" };
  const r = ok(projectNextPoint(P0, `12' @90`, aniso, "foot"));
  // Straight up: 12 ft at 4 ft/pt = 3 points, NOT the 6 that scaleX would give.
  assert.ok(Math.abs(r.point.y - 103) < 1e-9, `expected 103, got ${r.point.y}`);
  assert.ok(Math.abs(r.point.x - 100) < 1e-9);
});

test("⚠ ortho snaps the angle before projecting", () => {
  const r = ok(projectNextPoint(P0, `12' @30`, CAL, "foot", { ortho: true }));
  assert.ok(Math.abs(r.point.y - 100) < 1e-9, "30° must become 0°");
  assert.ok(Math.abs(r.point.x - 106) < 1e-9);
});

test("⚠ a distance with no angle follows the direction already being drawn", () => {
  const r = ok(projectNextPoint(P0, `12'`, CAL, "foot", { currentAngleDeg: 90 }));
  assert.ok(Math.abs(r.point.y - 106) < 1e-9, `expected 106, got ${r.point.y}`);
});

test("⚠⚠ an UNCALIBRATED sheet is refused, never drawn at 1:1", () => {
  const none: ScaleCalibration = { scaleX: 0, scaleY: 0, isAnisotropic: false, unit: "foot" };
  const r = projectNextPoint(P0, `12' @0`, none, "foot");
  assert.equal(r.ok, false, "dividing by a zero scale yields Infinity, or a silent 1:1 drawing");
  if (!r.ok) assert.match(r.reason, /scale/i);
});

test("⚠ an angle with no distance places no point, and SAYS so", () => {
  const r = projectNextPoint(P0, "@45", CAL, "foot");
  assert.equal(r.ok, false, "returning `last` would look like a point that did not move");
});

test("⚠ a circle command places no point either", () => {
  assert.equal(projectNextPoint(P0, "d=12'", CAL, "foot").ok, false);
});

test("⚠ a parse failure surfaces from projectNextPoint with its own reason", () => {
  const r = projectNextPoint(P0, "12-6", CAL, "foot");
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.reason, /not a distance/i);
});

/* ── ortho as a mode Shift inverts ───────────────────────────────────────── */

/**
 * ⚠⚠ the owner's ruling, 2026-09-01: a persistent toggle with Shift as a TEMPORARY
 * OVERRIDE. The override is an INVERSION, not an enable — and the difference is
 * invisible in the common case, which is why it is pinned.
 */
test("⚠⚠ Shift INVERTS ortho — it does not merely enable it", () => {
  assert.equal(effectiveOrtho(false, false), false, "off, no shift — free");
  assert.equal(effectiveOrtho(false, true), true, "off + shift — constrained, as every drawing app does");
  assert.equal(effectiveOrtho(true, false), true, "on — constrained hands-free, which is the point of a mode");
  assert.equal(
    effectiveOrtho(true, true),
    false,
    "⚠ ON + shift must FREE the angle. An OR reads identically in the first three rows and " +
      "is wrong here — the one case where the user is stuck in a mode mid-gesture",
  );
});

/* ── the direction a distance follows, and the one it must not invent ────── */

/**
 * ⚠⚠⚠ **THIS IS THE DEFECT THAT SHIPPED IN STEP 4, AND NOTHING COULD SEE IT.**
 * `projectNextPoint` defaulted a missing direction to `0`, the Viewport passed
 * no `currentAngleDeg` at all, and the field told the user the segment would run
 * *"along the current direction"* while every distance-only command drew DUE
 * EAST. Measured before it was changed: `12'` with no options landed at
 * (106, 100) — six points to the right of an anchor the user was aiming north
 * from. **A line of exactly the length asked for, pointing somewhere nobody
 * chose.** The file already refused `@abc` for that reason three tests up; the
 * same hazard came in through the option nobody passed.
 */
test("⚠⚠⚠ a distance with NO direction is refused, never drawn due east", () => {
  const r = projectNextPoint(P0, `12'`, CAL, "foot");
  assert.equal(r.ok, false, "0° is a direction the user did not choose");
  if (!r.ok) assert.match(r.reason, /direction/i);
});

test("⚠ ortho constrains the direction being DRAWN, not only a typed angle", () => {
  const r = ok(projectNextPoint(P0, `12'`, CAL, "foot", { currentAngleDeg: 80, ortho: true }));
  assert.equal(r.angleDeg, 90, "80° aimed by hand becomes a right angle");
  assert.ok(Math.abs(r.point.x - 100) < 1e-9, `expected x 100, got ${r.point.x}`);
});

/**
 * ⚠⚠ **THE RESULT REPORTS THE ANGLE USED, NOT THE ANGLE TYPED.** The field
 * echoes what it understood, and with ortho on `12' @45` draws at 90° — so an
 * echo built from the PARSE says "at 45°" and is contradicted by the segment
 * that appears. The projection is the only thing that knows, so it says.
 */
test("⚠⚠ the result carries the EFFECTIVE angle, after ortho", () => {
  assert.equal(ok(projectNextPoint(P0, `12' @45`, CAL, "foot", { ortho: true })).angleDeg, 90);
  assert.equal(ok(projectNextPoint(P0, `12' @45`, CAL, "foot")).angleDeg, 45);
});

test("an offset reports no angle — it names its displacement outright", () => {
  assert.equal(ok(projectNextPoint(P0, "@10,5", CAL, "foot")).angleDeg, null);
});

/* ── zero ────────────────────────────────────────────────────────────────── */

/**
 * ⚠⚠ Zero parses, projects, and lands the next point ON the last one — where
 * every `make*` helper returns null for the degenerate geometry and the tool
 * cancels. Measured on `line`, `length` and `rectangle`: no markup committed,
 * the first point lost with it, and **nothing said**. A silent no-op is the one
 * outcome this feature must not have.
 */
test("⚠⚠ a zero distance is refused rather than drawn as nothing", () => {
  for (const t of ["0", "0mm", `0'-0"`, "0'"]) {
    const r = parseDistance(t, "foot");
    assert.equal(r.ok, false, `${t} must be refused`);
    if (!r.ok) assert.match(r.reason, /more than zero/i);
  }
  assert.equal(parsePrecisionInput("0 @45", "foot").ok, false);
});

test("⚠ an offset may still have a zero component — @10,0 is due east and means it", () => {
  const r = ok(parsePrecisionInput("@10,0", "foot"));
  assert.equal(r.input.kind === "offset" && r.input.dy, 0);
});

/**
 * ⚠ One wording, one place. The FIELD must be able to say this before Enter is
 * pressed — it can see that no calibration resolved without calling the
 * projection at all — and two copies of a refusal are two things to keep true.
 */
test("the uncalibrated refusal the UI shows is the one the projection gives", () => {
  const none: ScaleCalibration = { scaleX: 0, scaleY: 0, isAnisotropic: false, unit: "foot" };
  const r = projectNextPoint(P0, `12' @0`, none, "foot");
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, NO_SCALE_REASON);
});

test("polar angle syntax accepts optional degree suffix while keeping bare 10<45 refused", () => {
  const a = ok(parsePrecisionInput("@12'-6\"<45", "foot"));
  assert.equal(a.input.kind, "polar");
  if (a.input.kind === "polar") {
    assert.equal(a.input.distance, 12.5);
    assert.equal(a.input.angleDeg, 45);
  }
  const b = ok(parsePrecisionInput("@10<30°", "foot"));
  assert.equal(b.input.kind === "polar" && b.input.angleDeg, 30);
  const c = ok(parsePrecisionInput("<45deg", "foot"));
  assert.equal(c.input.kind === "polar" && c.input.angleDeg, 45);
  assert.equal(parsePrecisionInput("10<45", "foot").ok, false);
});
