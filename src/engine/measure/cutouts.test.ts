import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CUTOUT_PROBLEM_TEXT,
  ELLIPSE_SEGMENTS,
  cutoutProblem,
  ellipseRing,
  ellipseSamplingError,
  netArea,
  pointInRing,
  ringArea,
  validCutouts,
} from "./cutouts.ts";
import type { Point } from "../scene/markup.ts";

/** An axis-aligned rectangle ring. */
const rect = (x: number, y: number, w: number, h: number): Point[] => [
  { x, y },
  { x: x + w, y },
  { x: x + w, y: y + h },
  { x, y: y + h },
];

const SLAB = rect(0, 0, 100, 100); // 10,000 units²
const near = (a: number, b: number, tol = 1e-6, msg?: string) =>
  assert.ok(Math.abs(a - b) < tol, msg ?? `${a} !≈ ${b}`);

// ── the basics ──────────────────────────────────────────────────────────────

test("ringArea is unsigned, so winding cannot flip a takeoff negative", () => {
  const cw = rect(0, 0, 10, 5);
  near(ringArea(cw), 50);
  near(ringArea([...cw].reverse()), 50);
});

test("a degenerate ring has no area", () => {
  assert.equal(ringArea([]), 0);
  assert.equal(ringArea([{ x: 0, y: 0 }, { x: 1, y: 1 }]), 0);
});

test("pointInRing counts the boundary as inside", () => {
  // A window drawn snapped to the end of a wall shares vertices with it; a
  // strict test would reject exactly the case users draw most carefully.
  assert.equal(pointInRing({ x: 50, y: 50 }, SLAB), true);
  assert.equal(pointInRing({ x: 0, y: 0 }, SLAB), true, "a shared vertex is inside");
  assert.equal(pointInRing({ x: 150, y: 50 }, SLAB), false);
});

// ── subtraction ─────────────────────────────────────────────────────────────

test("a stair opening comes off the slab", () => {
  const opening = rect(20, 20, 10, 10); // 100
  near(netArea(SLAB, [opening]), 10000 - 100);
});

test("several voids all come off", () => {
  near(netArea(SLAB, [rect(10, 10, 10, 10), rect(50, 50, 20, 20)]), 10000 - 100 - 400);
});

test("no cutouts leaves the gross area exactly alone", () => {
  assert.equal(netArea(SLAB), ringArea(SLAB));
  assert.equal(netArea(SLAB, []), 10000);
});

// ── the refusals, each of which would otherwise be a wrong number ───────────

test("⚠ a cutout OUTSIDE the shape is refused, not subtracted", () => {
  // Subtracting it removes area that was never there. The total stays plausible
  // — just too small — and nobody spots it on a large sheet.
  const away = rect(200, 200, 10, 10);
  assert.equal(cutoutProblem(SLAB, away), "outside");
  assert.equal(netArea(SLAB, [away]), 10000, "the gross area is untouched");
});

test("⚠ a cutout CROSSING the boundary is refused", () => {
  // Only the part inside is a void; subtracting all of it takes away area that
  // isn't there.
  const straddling = rect(90, 40, 40, 20);
  assert.equal(cutoutProblem(SLAB, straddling), "crossing");
  assert.equal(netArea(SLAB, [straddling]), 10000);
});

test("⚠ OVERLAPPING cutouts are refused — the shared part would go twice", () => {
  const a = rect(10, 10, 40, 40);
  const b = rect(30, 30, 40, 40); // overlaps a
  assert.equal(cutoutProblem(SLAB, b, [a]), "overlapping");
  // Only the first is applied, so the answer is right rather than doubly short.
  near(netArea(SLAB, [a, b]), 10000 - 1600);
});

test("⚠ a cutout fully inside another is also refused", () => {
  const big = rect(10, 10, 50, 50);
  const small = rect(20, 20, 10, 10);
  assert.equal(cutoutProblem(SLAB, small, [big]), "overlapping");
  near(netArea(SLAB, [big, small]), 10000 - 2500);
});

test("a degenerate cutout is refused", () => {
  assert.equal(cutoutProblem(SLAB, [{ x: 1, y: 1 }, { x: 2, y: 2 }]), "degenerate");
  assert.equal(cutoutProblem(SLAB, [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 1 }]), "degenerate",
    "three collinear points enclose nothing");
});

test("touching cutouts are allowed — sharing an edge is not overlapping", () => {
  const a = rect(10, 10, 20, 20);
  const b = rect(30, 10, 20, 20); // shares the edge x=30
  assert.equal(cutoutProblem(SLAB, b, [a]), null);
  near(netArea(SLAB, [a, b]), 10000 - 400 - 400);
});

test("every problem has text that says what goes wrong", () => {
  for (const k of ["degenerate", "outside", "crossing", "overlapping"] as const) {
    assert.ok(CUTOUT_PROBLEM_TEXT[k].length > 20, k);
  }
});

// ── robustness of the stored state ──────────────────────────────────────────

test("⚠ the net area is clamped at zero", () => {
  // A stored document can carry a cutout that a later edit to the outer shape
  // invalidated; a negative area would propagate into volume and every total.
  const whole = rect(0, 0, 100, 100);
  assert.ok(netArea(SLAB, [whole]) >= 0);
});

test("validCutouts keeps the good ones in order and drops the rest", () => {
  const good1 = rect(10, 10, 10, 10);
  const bad = rect(500, 500, 5, 5);
  const good2 = rect(60, 60, 10, 10);
  const kept = validCutouts(SLAB, [good1, bad, good2]);
  assert.equal(kept.length, 2);
  near(ringArea(kept[0]), 100);
  near(ringArea(kept[1]), 100);
});

test("validCutouts copies, so the caller's rings cannot be mutated later", () => {
  const c = rect(10, 10, 10, 10);
  const kept = validCutouts(SLAB, [c]);
  kept[0][0].x = 999;
  assert.equal(c[0].x, 10);
});

// ── ellipse cutouts (§647) ──────────────────────────────────────────────────

test("an ellipse ring approximates the true area, slightly UNDER", () => {
  // Inscribed, so it under-subtracts — the takeoff errs generous, which is the
  // safe direction when ordering material.
  const ring = ellipseRing(50, 50, 20, 10);
  const truth = Math.PI * 20 * 10;
  const got = ringArea(ring);
  assert.ok(got < truth, "an inscribed polygon must be smaller than its ellipse");
  assert.ok(truth - got < truth * 0.002, `error ${(1 - got / truth) * 100}% too large`);
});

test("the sampling error is reported rather than implied to be zero", () => {
  const err = ellipseSamplingError(ELLIPSE_SEGMENTS);
  assert.ok(err > 0 && err < 0.002, `${err}`);
  const ring = ellipseRing(0, 0, 10, 10);
  near(ringArea(ring), Math.PI * 100 * (1 - err), 1e-6);
});

test("a rotated ellipse cutout lands where it was drawn", () => {
  // Rotation must not change the area, only the orientation.
  const flat = ellipseRing(50, 50, 30, 10, 0);
  const turned = ellipseRing(50, 50, 30, 10, Math.PI / 2);
  near(ringArea(flat), ringArea(turned), 1e-6);
  const wide = Math.max(...flat.map((p) => p.x)) - Math.min(...flat.map((p) => p.x));
  const tall = Math.max(...turned.map((p) => p.y)) - Math.min(...turned.map((p) => p.y));
  near(wide, tall, 1e-6, "a quarter turn swaps the extents");
  assert.ok(wide > 55, "and the long axis really is long");
});

test("an ellipse cutout subtracts from a slab like any other ring", () => {
  const hole = ellipseRing(50, 50, 10, 10);
  assert.equal(cutoutProblem(SLAB, hole), null);
  near(netArea(SLAB, [hole]), 10000 - ringArea(hole));
});

test("an ellipse cutout hanging off the edge is refused too", () => {
  assert.equal(cutoutProblem(SLAB, ellipseRing(95, 50, 20, 10)), "crossing");
});

// ── reaching the single compute path ────────────────────────────────────────

const areaMarkup = (points: Point[], cutouts?: Point[][]) =>
  ({
    id: "a", type: "area", page: 0, layerId: null,
    author: "t", createdAt: 0, subject: "s", points, ...(cutouts ? { cutouts } : {}),
  }) as never;

test("computeMeasurement subtracts the voids", async () => {
  const { computeMeasurement } = await import("./measurement.ts");
  const gross = computeMeasurement(areaMarkup(SLAB), undefined)?.value ?? 0;
  const net = computeMeasurement(areaMarkup(SLAB, [rect(20, 20, 10, 10)]), undefined)?.value ?? 0;
  near(gross, 10000);
  near(net, 9900);
});

test("an invalid cutout does not change the number", async () => {
  // Editing the outer shape can invalidate a cutout that was fine when drawn.
  const { computeMeasurement } = await import("./measurement.ts");
  const v = computeMeasurement(areaMarkup(SLAB, [rect(500, 500, 10, 10)]), undefined)?.value ?? 0;
  near(v, 10000);
});

test("⚠ cutouts and slope compose — the void comes off before the pitch goes on", async () => {
  // Order matters for the material order: you buy sloped surface for the NET
  // area, not the gross.
  const { computeMeasurement } = await import("./measurement.ts");
  const m = { ...(areaMarkup(SLAB, [rect(20, 20, 10, 10)]) as object), slope: { unit: "pitch", value: 12 } };
  const v = computeMeasurement(m as never, undefined)?.value ?? 0;
  near(v, 9900 * Math.SQRT2, 1e-6);
});

test("⚠ the markup.modify patch schema accepts `cutouts`", async () => {
  // The same zod whitelist that silently swallowed `slope`. A field on the model
  // but not in that schema is stripped without a word.
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("src/engine/conductor/actions/markups.ts", "utf8");
  const start = src.indexOf("const markupPatch");
  const schema = src.slice(start, src.indexOf("conductor.register", start));
  assert.ok(schema.includes("cutouts:"), "`cutouts` must be in the markup.modify whitelist");
});
