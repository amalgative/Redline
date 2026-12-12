import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PAPER_UNITS,
  SCALE_GROUPS,
  SCALE_PRESETS,
  customToPreset,
  presetForCal,
  scaleFromDefinition,
  visibleScalePresets,
} from "./scalePresets.ts";
import { calibratedDistance } from "./calibration.ts";

/**
 * The preloaded drawing scales — **swept against their own labels**, not
 * enumerated against numbers I copied out of the module.
 *
 * ## Why this file exists at all
 *
 * `scalePresets.ts` shipped with 46 scales, two importers and **no test**. It is
 * the highest consequence-per-line module in the untested set: every takeoff
 * quantity in the app is a length in points multiplied by one of these numbers,
 * so a wrong constant here is not a wrong pixel — it is a wrong quantity on an
 * invoice, produced confidently, with every other test green.
 *
 * ## ⚠⚠ The oracle is the LABEL, which is what makes this a sweep
 *
 * An enumerated test (`assert.equal(SCALE_PRESETS[5].cal.scaleX, 0.0555…)`) can
 * only fail on what its author remembered, and its expected values would be
 * copied from the same code it is checking — so a typo in the source becomes a
 * typo in the test and the pair agree forever.
 *
 * Here every preset carries its scale **twice**: once as prose a surveyor can
 * read (`1/4" = 1'-0"`) and once as a number. Those are independent, so each can
 * check the other, and the check runs over ALL of them rather than a chosen few.
 * `arch('1/5" = 1\'-0"', 1 / 4)` — a plausible copy-paste slip in a list of
 * fourteen near-identical lines — fails here and is invisible to any test that
 * asserts the number alone.
 *
 * ⚠ `scaleX` is REAL UNITS PER POINT (`calibration.ts`: "Real `unit`s per PDF point along X"), so the assertion is
 * "measuring N points of paper yields exactly the real distance the label
 * promises", run through `calibratedDistance` — the same function the takeoff
 * engine uses. Testing the field directly would prove the constant and not the
 * path.
 */

const IN = 72;

/** Inches of paper from an architectural label: `3/16"`, `1-1/2"`, `3"`. */
function paperInches(label: string): number | null {
  const m = /^(\d+)?(?:-)?(?:(\d+)\/(\d+))?"\s*=\s*1'-0"$/.exec(label);
  if (!m) return null;
  const whole = m[1] ? Number(m[1]) : 0;
  const frac = m[2] && m[3] ? Number(m[2]) / Number(m[3]) : 0;
  const total = whole + frac;
  return total > 0 ? total : null;
}

/** Feet from an engineering label: `1" = 50'`. */
function engFeet(label: string): number | null {
  const m = /^1"\s*=\s*(\d+)'$/.exec(label);
  return m ? Number(m[1]) : null;
}

/** n from a metric label: `1:200`. */
function metricRatio(label: string): number | null {
  const m = /^1:(\d+)$/.exec(label);
  return m ? Number(m[1]) : null;
}

/** Length of a horizontal run of `pts` points, in the calibration's own unit. */
function realFor(pts: number, cal: (typeof SCALE_PRESETS)[number]["cal"]): number {
  return calibratedDistance({ x: 0, y: 0 }, { x: pts, y: 0 }, cal);
}

const near = (a: number, b: number, msg: string) =>
  assert.ok(Math.abs(a - b) < 1e-9, `${msg}: got ${a}, want ${b}`);

test("⚠⚠ EVERY architectural preset measures what its own label promises", () => {
  const arch = SCALE_PRESETS.filter((p) => p.group === "Architectural");
  let checked = 0;
  for (const p of arch) {
    const inches = paperInches(p.label);
    if (inches === null) continue; // the full-size entry, checked separately below
    // The label says: this many inches of paper IS one foot. So measuring that
    // many inches' worth of points must return exactly 1 foot.
    near(realFor(inches * IN, p.cal), 1, `${p.label} — ${inches}in of paper should be 1 foot`);
    assert.equal(p.cal.unit, "foot", `${p.label} is an imperial architectural scale`);
    checked++;
  }
  // Suspect the probe: a parser that matched nothing would make this vacuous.
  assert.equal(checked, 13, `parsed ${checked} architectural labels, expected 13 + full size`);
});

test("⚠ the full-size preset really is 1:1 — the one arch label that is not X\" = 1'-0\"", () => {
  const full = SCALE_PRESETS.find((p) => p.label.includes("full size"));
  assert.ok(full, "the full-size preset is gone");
  // 1:1 means one PDF point of paper is one PDF point of real length, and a
  // point is 1/72 inch by definition. Expressed in feet: 1/(72*12).
  near(realFor(IN, full.cal), 1 / 12, '1" of paper at full size is 1 inch = 1/12 foot');
  assert.equal(full.name, '1" = 1"', "the short name is what the status bar shows");
});

test("⚠⚠ EVERY engineering preset measures what its own label promises", () => {
  const eng = SCALE_PRESETS.filter((p) => p.group === "Engineering");
  let checked = 0;
  for (const p of eng) {
    const feet = engFeet(p.label);
    assert.ok(feet !== null, `unparseable engineering label: ${p.label}`);
    // 1 inch of paper = N feet real.
    near(realFor(IN, p.cal), feet, `${p.label} — 1in of paper should be ${feet} feet`);
    assert.equal(p.cal.unit, "foot");
    checked++;
  }
  assert.equal(checked, 12, `swept ${checked} engineering presets`);
});

test("⚠⚠ EVERY metric preset is the ratio its own label states", () => {
  const metric = SCALE_PRESETS.filter((p) => p.group === "Metric");
  let checked = 0;
  const MM_PER_PT = 25.4 / 72;
  for (const p of metric) {
    const n = metricRatio(p.label);
    assert.ok(n !== null, `unparseable metric label: ${p.label}`);
    // 1:n — one unit of paper is n units real, whatever the unit. One point of
    // paper is therefore n points of real length, reported in millimetres.
    near(realFor(1, p.cal), n * MM_PER_PT, `${p.label} — 1pt of paper should be ${n}pt real`);
    assert.equal(p.cal.unit, "millimeter");
    checked++;
  }
  assert.equal(checked, 20, `swept ${checked} metric presets`);
});

test("⚠ every preset is swept by exactly one of the three groups above — none is unchecked", () => {
  // The three sweeps above are keyed on `group`. A preset with a fourth group
  // string, or a typo'd one, would be silently checked by nothing.
  const counted = SCALE_PRESETS.filter((p) => SCALE_GROUPS.includes(p.group as (typeof SCALE_GROUPS)[number]));
  assert.equal(counted.length, SCALE_PRESETS.length, "a preset's group is outside SCALE_GROUPS");
  assert.equal(SCALE_PRESETS.length, 46, `the list is ${SCALE_PRESETS.length} long — update the per-group counts above with it`);
});

test("⚠⚠ every preset is isotropic, positive and finite — a zero scale reports every takeoff as 0", () => {
  for (const p of SCALE_PRESETS) {
    assert.ok(Number.isFinite(p.cal.scaleX) && p.cal.scaleX > 0, `${p.label} has scaleX ${p.cal.scaleX}`);
    assert.equal(p.cal.scaleY, p.cal.scaleX, `${p.label} is a plan scale — X and Y must match`);
    assert.equal(p.cal.isAnisotropic, false, `${p.label} must not claim a separate Y scale`);
  }
});

test("⚠⚠ ids and names are unique — a duplicate NAME silently shadows in presetForCal", () => {
  const ids = SCALE_PRESETS.map((p) => p.id);
  const names = SCALE_PRESETS.map((p) => p.name);
  assert.equal(new Set(ids).size, ids.length, "duplicate preset id — hiding one would hide both");
  // `presetForCal` matches on NAME, so two presets sharing one makes the second
  // unreachable: pick it in the dropdown and the panel shows the first.
  assert.equal(new Set(names).size, names.length, "duplicate preset name — presetForCal would resolve to the wrong scale");
});

test("⚠⚠ every preset ROUND-TRIPS through presetForCal — the dropdown must show what was picked", () => {
  for (const p of SCALE_PRESETS) {
    const found = presetForCal(p.cal);
    assert.equal(found?.id, p.id, `${p.label} does not find itself — the panel would show a different scale`);
  }
  assert.equal(presetForCal(null), undefined);
  assert.equal(presetForCal({ scaleX: 1, scaleY: 1, isAnisotropic: false, unit: "foot" }), undefined, "an unnamed calibration is a custom one, not a preset");
});

test("⚠⚠ the JOIN: scaleFromDefinition reproduces every architectural preset exactly", () => {
  // Two independent paths to the same number — the preset table and the custom
  // "(A) = (B)" entry. Both feed `calibrationFromReference`, but through
  // different arithmetic, and a user typing 1/4 in = 1 ft must land exactly
  // where the preset does or the two disagree on one drawing.
  let checked = 0;
  for (const p of SCALE_PRESETS.filter((x) => x.group === "Architectural")) {
    const inches = paperInches(p.label);
    if (inches === null) continue;
    const built = scaleFromDefinition(inches, "inch", 1, "foot");
    assert.ok(built, `${p.label} could not be rebuilt from its definition`);
    near(built.scaleX, p.cal.scaleX, `${p.label} — custom entry disagrees with the preset`);
    checked++;
  }
  assert.equal(checked, 13);
});

test("⚠ scaleFromDefinition refuses what it cannot represent rather than returning a 0 scale", () => {
  assert.equal(scaleFromDefinition(0, "inch", 1, "foot"), null, "zero paper distance");
  assert.equal(scaleFromDefinition(1, "inch", 0, "foot"), null, "zero real distance");
  assert.equal(scaleFromDefinition(-1, "inch", 1, "foot"), null, "negative paper distance");
  assert.equal(scaleFromDefinition(1, "furlong", 1, "foot"), null, "unknown paper unit");
  // ⚠ A silent 0 here is the dangerous failure: every measurement on the sheet
  // reports 0 with no error anywhere.
});

test("⚠ every PAPER_UNITS entry converts correctly — these multiply the custom entry", () => {
  const by = (v: string) => PAPER_UNITS.find((u) => u.value === v)!;
  near(by("inch").pt, 72, "72 points per inch");
  near(by("point").pt, 1, "1 point per point");
  near(by("millimeter").pt, 72 / 25.4, "points per mm");
  // cm must be exactly ten mm — the two are derived separately in the module.
  near(by("centimeter").pt, by("millimeter").pt * 10, "1cm is 10mm");
  assert.equal(new Set(PAPER_UNITS.map((u) => u.value)).size, PAPER_UNITS.length);
});

test("⚠⚠ hiding sweeps: hiding each preset in turn removes EXACTLY that one", () => {
  // A `hidden` id that matched loosely (prefix, substring) would take siblings
  // with it — `metric:1` and `metric:100` share a prefix, and `arch:1" = 1'-0"`
  // is a substring of nothing but looks like it could be.
  for (const p of SCALE_PRESETS) {
    const left = visibleScalePresets([p.id], []);
    assert.equal(left.length, SCALE_PRESETS.length - 1, `hiding ${p.id} removed ${SCALE_PRESETS.length - left.length}`);
    assert.ok(!left.some((x) => x.id === p.id), `${p.id} survived being hidden`);
  }
});

test("⚠ custom scales append under their own group and are never hidden by a built-in id", () => {
  const custom = { id: "c1", name: "Site plan", scaleX: 0.5, scaleY: 0.5, isAnisotropic: false, unit: "foot" };
  const all = visibleScalePresets([], [custom]);
  assert.equal(all.length, SCALE_PRESETS.length + 1);
  const last = all[all.length - 1];
  assert.equal(last.group, "Custom", "custom scales sort last, under My scales");
  assert.equal(last.id, "custom:c1", "namespaced so a custom id can never collide with a built-in");
  // Hiding every built-in must still leave the custom one.
  const onlyCustom = visibleScalePresets(SCALE_PRESETS.map((p) => p.id), [custom]);
  assert.deepEqual(onlyCustom.map((p) => p.id), ["custom:c1"]);
});

test("⚠ an anisotropic custom scale survives customToPreset — civil profiles depend on it", () => {
  const c = { id: "x", name: "Profile", scaleX: 0.5, scaleY: 5, isAnisotropic: true, unit: "foot" };
  const p = customToPreset(c);
  assert.equal(p.cal.scaleX, 0.5);
  assert.equal(p.cal.scaleY, 5, "the exaggerated vertical scale must not be flattened to X");
  assert.equal(p.cal.isAnisotropic, true);
});

test("⚠ preset names stay short — the status bar shows `name`, not `label`", () => {
  // The module's own reason for having both fields (scalePresets.ts:19-21). The
  // full-size entry is the case that motivated it.
  for (const p of SCALE_PRESETS) {
    assert.ok(p.name.length <= 16, `${p.id} name "${p.name}" is ${p.name.length} chars — it will overflow the status bar`);
    assert.ok(p.name.length > 0, `${p.id} has an empty name`);
  }
});
