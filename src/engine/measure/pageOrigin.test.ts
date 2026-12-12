import test from "node:test";
import assert from "node:assert/strict";
import { parsePrecisionInput, projectNextPoint, NO_ORIGIN_REASON, NO_PREVIOUS_POINT_REASON } from "./precisionInput.ts";
import { defaultOrigin, fromOriginCoords, toOriginCoords, originRefusal, type PageOrigin, type QuarterTurn } from "./pageOrigin.ts";
import { layoutPages } from "../viewport/pageLayout.ts";
import { pageRotationAffine, pageToScreen } from "../viewport/stackTransform.ts";
import { applyAffine } from "../viewport/pageRotation.ts";
import type { ViewportState } from "../viewport/ViewportTransform.ts";
import type { ScaleCalibration } from "./calibration.ts";
import { convertLength } from "./units.ts";

/**
 * `spec.md` §43.1 — a page origin, and coordinates typed from it.
 *
 * ⚠⚠ Same rule as `precisionInput.test.ts`: every case here is a WRONG ANSWER THAT
 * LOOKS RIGHT — a point placed exactly where a coordinate says, from the wrong
 * place, along the wrong axis, or at the wrong size. So assertions are on values,
 * and refusals are asserted as refusals.
 */

const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  assert.equal(r.ok, true, `expected ok, got: ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
};
const refused = <T extends { ok: boolean }>(r: T, why?: RegExp): void => {
  assert.equal(r.ok, false, `expected a refusal, got: ${JSON.stringify(r)}`);
  if (why) assert.match((r as unknown as { reason: string }).reason, why);
};
const close = (a: number, b: number, msg: string, tol = 1e-9) => assert.ok(Math.abs(a - b) < tol, `${msg}: ${a} ≠ ${b}`);

/** 0.5 ft per PDF point: 10 ft is 20 points. Distinct from 1, so a missing conversion shows. */
const CAL: ScaleCalibration = { scaleX: 0.5, scaleY: 0.5, isAnisotropic: false, unit: "foot" };
/** A civil profile: 0.5 ft/pt across, 0.05 ft/pt up. */
const ANISO: ScaleCalibration = { scaleX: 0.5, scaleY: 0.05, isAnisotropic: true, unit: "foot" };
const ORIGIN: PageOrigin = { point: { x: 100, y: 200 }, angleDeg: 0 };
const ORIGIN_90: PageOrigin = { point: { x: 100, y: 200 }, angleDeg: 90 };

/* ── the grammar: Draft spec §1.1 PLUS Redline §43.0 (owner, 2026-09-16) ──── */

test("absolute `10,20` is a point from the origin, in the fallback unit", () => {
  const r = ok(parsePrecisionInput("10,20", "foot"));
  assert.deepEqual(r.input, { kind: "absolute", x: 10, y: 20, unit: "foot" });
});

test("⚠ coordinates may be NEGATIVE and ZERO — unlike a distance", () => {
  assert.deepEqual(ok(parsePrecisionInput("-5,10", "foot")).input, { kind: "absolute", x: -5, y: 10, unit: "foot" });
  assert.deepEqual(ok(parsePrecisionInput("0,0", "foot")).input, { kind: "absolute", x: 0, y: 0, unit: "foot" });
  assert.deepEqual(ok(parsePrecisionInput("0,-7.25", "foot")).input, { kind: "absolute", x: 0, y: -7.25, unit: "foot" });
});

test("⚠ each component takes its OWN unit, converted to the fallback", () => {
  const r = ok(parsePrecisionInput(`12'-6",8'`, "foot"));
  assert.deepEqual(r.input, { kind: "absolute", x: 12.5, y: 8, unit: "foot" });
  const m = ok(parsePrecisionInput("3m,-400mm", "foot")).input as { x: number; y: number };
  close(m.x, convertLength(3, "meter", "foot"), "3 m in feet");
  close(m.y, -convertLength(400, "millimeter", "foot"), "-400 mm in feet");
});

test("Draft's angle override `<45` locks the direction only", () => {
  assert.deepEqual(ok(parsePrecisionInput("<45", "foot")).input, { kind: "polar", distance: null, unit: null, angleDeg: 45 });
  assert.deepEqual(ok(parsePrecisionInput("<-90", "foot")).input, { kind: "polar", distance: null, unit: null, angleDeg: -90 });
});

test("Draft's polar `@10<45` is a distance at an angle, from the previous vertex", () => {
  assert.deepEqual(ok(parsePrecisionInput("@10<45", "foot")).input, { kind: "polar", distance: 10, unit: "foot", angleDeg: 45 });
  assert.deepEqual(ok(parsePrecisionInput(`@12'-6"<30`, "foot")).input, { kind: "polar", distance: 12.5, unit: "foot", angleDeg: 30 });
});

test("⚠ relative offsets now take units and signs per component too", () => {
  assert.deepEqual(ok(parsePrecisionInput(`@12',-3`, "foot")).input, { kind: "offset", dx: 12, dy: -3, unit: "foot" });
});

test("⚠⚠ NOTHING REDLINE ACCEPTED BEFORE CHANGES MEANING — the superset's promise", () => {
  // Every §43.0 form, with the value it parsed to before this change (measured 2026-09-16).
  const before: Array<[string, unknown]> = [
    [`12'-6"`, { kind: "polar", distance: 12.5, unit: "foot", angleDeg: null }],
    ["24", { kind: "polar", distance: 24, unit: "foot", angleDeg: null }],
    ["@45", { kind: "polar", distance: null, unit: null, angleDeg: 45 }],
    ["@10,5", { kind: "offset", dx: 10, dy: 5, unit: "foot" }],
    [`12'-6" @ 30`, { kind: "polar", distance: 12.5, unit: "foot", angleDeg: 30 }],
    ["d=12'", { kind: "circle", of: "diameter", value: 12, unit: "foot" }],
  ];
  assert.ok(before.length >= 6);
  for (const [raw, want] of before) assert.deepEqual(ok(parsePrecisionInput(raw, "foot")).input, want, raw);
});

test("refusals: each malformed form is refused WITH A REASON, never guessed", () => {
  refused(parsePrecisionInput("10<45", "foot"), /@10<45/); // AutoCAD's absolute polar; not in either spec
  refused(parsePrecisionInput("10,20,30", "foot"), /two/); // 3D is Draft §16.2, not Redline
  refused(parsePrecisionInput(",5", "foot"));
  refused(parsePrecisionInput("10,", "foot"));
  refused(parsePrecisionInput("<", "foot"));
  refused(parsePrecisionInput("<abc", "foot"));
  refused(parsePrecisionInput("@-10<45", "foot"), /negative/); // a distance, not a coordinate
  refused(parsePrecisionInput("@10<", "foot"));
  refused(parsePrecisionInput("10,20 @ 30", "foot"));
});

/* ── projection ─────────────────────────────────────────────────────────── */

test("an absolute point lands from the origin, converted by the scale", () => {
  const r = ok(projectNextPoint(null, "10,20", CAL, "foot", { origin: ORIGIN }));
  assert.deepEqual(r.point, { x: 120, y: 240 }, "10 ft and 20 ft at 0.5 ft/pt are 20 and 40 points from (100,200)");
  assert.equal(r.angleDeg, null);
});

test("⚠ an absolute point is the ONE form a first vertex accepts", () => {
  ok(projectNextPoint(null, "0,0", CAL, "foot", { origin: ORIGIN }));
  for (const raw of ["@10,5", "@10<45", "24", "@45"]) {
    refused(projectNextPoint(null, raw, CAL, "foot", { origin: ORIGIN, currentAngleDeg: 0 }), new RegExp(NO_PREVIOUS_POINT_REASON.slice(0, 20)));
  }
});

test("⚠⚠ an absolute point with NO ORIGIN is refused — never read as relative", () => {
  refused(projectNextPoint({ x: 5, y: 5 }, "10,20", CAL, "foot"), new RegExp(NO_ORIGIN_REASON.slice(0, 20)));
  assert.match(NO_ORIGIN_REASON, /Set Origin/);
});

test("a rotated origin turns absolute, relative AND polar entries onto its axes", () => {
  close(ok(projectNextPoint(null, "10,0", CAL, "foot", { origin: ORIGIN_90 })).point.y, 220, "+X is page +Y");
  close(ok(projectNextPoint(null, "10,0", CAL, "foot", { origin: ORIGIN_90 })).point.x, 100, "and nothing across");
  const last = { x: 0, y: 0 };
  const off = ok(projectNextPoint(last, "@10,0", CAL, "foot", { origin: ORIGIN_90 })).point;
  close(off.x, 0, "offset x"); close(off.y, 20, "offset y");
  const pol = ok(projectNextPoint(last, "@10<0", CAL, "foot", { origin: ORIGIN_90 }));
  close(pol.point.x, 0, "polar x"); close(pol.point.y, 20, "polar y");
  assert.equal(pol.angleDeg, 90, "the echoed angle is the one on the PAGE");
});

test("⚠ with NO origin, relative and polar entries behave exactly as §43.0", () => {
  const last = { x: 0, y: 0 };
  assert.deepEqual(ok(projectNextPoint(last, "@10,5", CAL, "foot")).point, { x: 20, y: 10 });
  const p = ok(projectNextPoint(last, "@10<90", CAL, "foot")).point;
  close(p.x, 0, "x"); close(p.y, 20, "y");
});

test("⚠ anisotropic, unrotated: each axis converts with its OWN scale", () => {
  const aniso0: PageOrigin = { point: { x: 0, y: 0 }, angleDeg: 0 };
  assert.deepEqual(ok(projectNextPoint(null, "10,10", ANISO, "foot", { origin: aniso0 })).point, { x: 20, y: 200 });
});

test("⚠ a ROTATED origin on an ANISOTROPIC sheet is refused, not approximated", () => {
  refused(projectNextPoint(null, "10,10", ANISO, "foot", { origin: ORIGIN_90 }), /anisotropic|stretched/i);
  refused(originRefusal(ORIGIN_90, ANISO) ? { ok: false, reason: originRefusal(ORIGIN_90, ANISO)! } : { ok: true });
  assert.equal(originRefusal(ORIGIN, ANISO), null, "an UNROTATED origin is fine on a stretched sheet");
  assert.equal(originRefusal(ORIGIN_90, CAL), null, "and a rotated one is fine on an even one");
});

test("⚠ an origin with no calibration is refused", () => {
  const none: ScaleCalibration = { scaleX: 0, scaleY: 0, isAnisotropic: false, unit: "foot" };
  assert.ok(originRefusal(ORIGIN, none));
});

/* ── the readout: page point → coordinates, and back ──────────────────────── */

test("⚠⚠ readout and entry are inverses — what the status bar says is what typing it gives", () => {
  const cases: Array<[PageOrigin, ScaleCalibration]> = [
    [ORIGIN, CAL],
    [ORIGIN_90, CAL],
    [{ point: { x: -37.5, y: 812.25 }, angleDeg: 33.7 }, CAL],
    [{ point: { x: 10, y: 10 }, angleDeg: 0 }, ANISO],
  ];
  let checked = 0;
  for (const [origin, cal] of cases) {
    for (const p of [{ x: 0, y: 0 }, { x: 612, y: 792 }, { x: 123.4, y: -56.7 }]) {
      const real = toOriginCoords(p, origin, cal);
      const back = fromOriginCoords(real, origin, cal);
      close(back.x, p.x, `x round trip ${JSON.stringify({ origin, p })}`);
      close(back.y, p.y, `y round trip ${JSON.stringify({ origin, p })}`);
      // and through the TYPED path, as a user would copy the readout into the field.
      // ⚠ Formatted as a readout would be: `${n}` can print 6.1e-15 after a rotation,
      // which nobody types and the parser rightly refuses.
      const typed = ok(projectNextPoint(null, `${real.x.toFixed(10)},${real.y.toFixed(10)}`, cal, cal.unit, { origin })).point;
      close(typed.x, p.x, "typed x", 1e-6); close(typed.y, p.y, "typed y", 1e-6);
      checked++;
    }
  }
  assert.equal(checked, 12, "every case ran");
});

test("the origin itself reads 0,0", () => {
  const r = toOriginCoords(ORIGIN_90.point, ORIGIN_90, CAL);
  close(r.x, 0, "x"); close(r.y, 0, "y");
});

/* ── §43.1.6 the default origin: the lower-left corner AS DISPLAYED ───────── */

/**
 * ⚠⚠ **THE ORACLE IS `rotationAffine`, NOT A SECOND DERIVATION.** `defaultOrigin`'s
 * table says which canonical corner a user calls "lower left" on a turned sheet.
 * Restating that from the rotation matrices by hand would be the same reasoning
 * twice, and a convention written backwards twice agrees with itself. So the check
 * below MEASURES it: it maps all four canonical corners through the transform the
 * Viewport actually draws with (`pageToScreen` + `pageRotationAffine`, which is
 * exactly `canonToScreen`) and asserts the corner `defaultOrigin` chose is the one
 * lowest and leftmost ON SCREEN.
 *
 * ⚠ The page is 612 × 792 and the region rect is 100,50 → 400,300 — **asymmetric in
 * both axes and off the diagonal**, so a build that confused x with y cannot pass.
 * A square page, or a rect like 0,0 → 300,300, makes the 90° and 270° cases
 * indistinguishable from each other and the mutation an identity.
 */
const QUARTERS: QuarterTurn[] = [0, 90, 180, 270];

/** `canonToScreen`, assembled from the same two parts `Viewport.tsx` assembles it from. */
function canonToScreenFor(layout: ReturnType<typeof layoutPages>, x: number, y: number) {
  const s = pageToScreen(VP_T, layout, 0, x, y)!;
  const aff = pageRotationAffine(VP_T, layout, 0);
  return aff ? applyAffine(aff, s.x, s.y) : s;
}
const VP_T: ViewportState = { scale: 1.37, offsetX: -84.5, offsetY: 213.25 };

test("⚠⚠ the default origin is the DISPLAYED lower-left corner — measured against the real rotation affine", () => {
  let checked = 0;
  for (const rotate of QUARTERS) {
    // `PageSize` takes PRESENTED dims; the source sheet is 612 × 792 either way.
    const presented = rotate === 90 || rotate === 270 ? { width: 792, height: 612 } : { width: 612, height: 792 };
    const layout = layoutPages([{ ...presented, rotate }], { mode: "single", page: 0 });
    const box = layout.boxes[0];
    assert.deepEqual(
      { w: box.sourceWidth, h: box.sourceHeight },
      { w: 612, h: 792 },
      "the canonical sheet is the same one at every rotation — the fixture, not the claim",
    );

    const rect = { minX: 0, minY: 0, maxX: box.sourceWidth, maxY: box.sourceHeight };
    const got = defaultOrigin(rect, rotate);

    // The four canonical corners, on screen, through the transform the canvas draws with.
    const corners = [
      { x: rect.minX, y: rect.minY },
      { x: rect.maxX, y: rect.minY },
      { x: rect.maxX, y: rect.maxY },
      { x: rect.minX, y: rect.maxY },
    ].map((c) => ({ c, s: canonToScreenFor(layout, c.x, c.y) }));
    // Screen y grows DOWNWARD, so "lowest on screen" is the LARGEST y.
    const maxY = Math.max(...corners.map((e) => e.s.y));
    const bottom = corners.filter((e) => e.s.y > maxY - 1e-6);
    assert.equal(bottom.length, 2, `a quarter-turned sheet has exactly two corners on its bottom edge (rotate ${rotate})`);
    const wantCorner = bottom.reduce((a, b) => (b.s.x < a.s.x ? b : a)).c;
    assert.deepEqual(got.point, wantCorner, `rotate ${rotate}: the displayed lower-left corner`);

    // …and +X must run to the RIGHT on screen, along the sheet.
    const o = canonToScreenFor(layout, got.point.x, got.point.y);
    const t = (got.angleDeg * Math.PI) / 180;
    const ahead = canonToScreenFor(layout, got.point.x + 50 * Math.cos(t), got.point.y + 50 * Math.sin(t));
    assert.ok(ahead.x - o.x > 1, `rotate ${rotate}: +X runs rightward on screen (${ahead.x - o.x})`);
    assert.ok(Math.abs(ahead.y - o.y) < 1e-6, `rotate ${rotate}: +X runs ALONG the sheet, not up or down it`);
    checked++;
  }
  assert.equal(checked, 4, "every rotation ran — an empty loop is a vacuous pass");
});

test("a Viewport's default is the lower-left of ITS OWN rect, never the sheet's", () => {
  // ⚠ Asymmetric and off-origin on purpose: a build that reached for the page box
  // instead would return a corner of 0,0 → 612,792 and be caught by every row.
  const rect = { minX: 100, minY: 50, maxX: 400, maxY: 300 };
  assert.deepEqual(defaultOrigin(rect, 0), { point: { x: 100, y: 50 }, angleDeg: 0 });
  assert.deepEqual(defaultOrigin(rect, 90), { point: { x: 400, y: 50 }, angleDeg: 90 });
  assert.deepEqual(defaultOrigin(rect, 180), { point: { x: 400, y: 300 }, angleDeg: 180 });
  assert.deepEqual(defaultOrigin(rect, 270), { point: { x: 100, y: 300 }, angleDeg: 270 });
});

test("the default origin reads 0,0 at itself, and a typed coordinate lands from it", () => {
  const o = defaultOrigin({ minX: 0, minY: 0, maxX: 612, maxY: 792 }, 0);
  const r = toOriginCoords(o.point, o, CAL);
  close(r.x, 0, "x at the origin"); close(r.y, 0, "y at the origin");
  // 0.5 ft/pt, so 10 ft × 20 ft is 20 × 40 points UP AND RIGHT from the corner.
  const p = ok(projectNextPoint(null, "10,20", CAL, "foot", { origin: o })).point;
  close(p.x, 20, "typed x"); close(p.y, 40, "typed y");
});

test("⚠ the default is a PROPOSAL, not a fallback: with no origin set, an absolute coordinate is still REFUSED", () => {
  // §43.1.2's refusal is what this whole decision turns on — if `defaultOrigin`
  // ever becomes an implicit fallback, this is the test that has to be deleted first.
  refused(projectNextPoint(null, "20,10", CAL, "foot", {}), /origin/i);
  refused(projectNextPoint(null, "20,10", CAL, "foot", { origin: null }), /origin/i);
  assert.equal(NO_ORIGIN_REASON.includes("Set Origin"), true, "and the refusal names the tool that fixes it");
});
