import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyAffine,
  determinant,
  invertAffine,
  isNearIdentity,
  registerFrom3Points,
  composeAffine,
  pointsFromRaster,
  rasterFromPoints,
  rasterAlign,
  alignmentTolerance,
  IDENTITY,
  type Affine,
} from "./registration.ts";
import type { Point } from "../scene/markup.ts";

/**
 * 3-point registration (§171).
 *
 * ⚠ The tests that matter are the ones that would catch a TRANSPOSED or
 * INVERTED matrix, because both produce a plausible-looking sheet that is wrong
 * — the same class of failure as the composed stitch render shipping mirrored.
 * So the checks are "this point lands exactly there", not "the numbers look
 * about right".
 */

const P = (x: number, y: number): Point => ({ x, y });
const TRI: [Point, Point, Point] = [P(0, 0), P(100, 0), P(0, 50)];

/** Push three points through a known matrix — the oracle for every case below. */
const through = (m: Affine, t: readonly [Point, Point, Point]): [Point, Point, Point] =>
  [applyAffine(m, t[0]), applyAffine(m, t[1]), applyAffine(m, t[2])];

const close = (a: number, b: number, tol = 1e-9) =>
  assert.ok(Math.abs(a - b) < tol, `${a} !== ${b}`);

const samePoint = (a: Point, b: Point, tol = 1e-9) => {
  close(a.x, b.x, tol);
  close(a.y, b.y, tol);
};

/** Recovering a KNOWN matrix from the points it produced. */
function recovers(name: string, m: Affine) {
  test(`recovers a ${name}`, () => {
    const r = registerFrom3Points(TRI, through(m, TRI));
    assert.ok(r.ok, `expected a transform, got ${JSON.stringify(r)}`);
    if (!r.ok) return;
    for (const k of ["a", "b", "c", "d", "e", "f"] as const) {
      close(r.result.transform[k], m[k], 1e-9);
    }
  });
}

recovers("pure translation", { a: 1, b: 0, c: 0, d: 1, e: 37, f: -12 });
recovers("uniform scale", { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 });
recovers("non-uniform scale", { a: 1.04, b: 0, c: 0, d: 0.97, e: 0, f: 0 });
recovers("rotation", {
  a: Math.cos(0.3), b: Math.sin(0.3), c: -Math.sin(0.3), d: Math.cos(0.3), e: 0, f: 0,
});
recovers("shear", { a: 1, b: 0, c: 0.15, d: 1, e: 0, f: 0 });
recovers("everything at once", { a: 1.02, b: 0.03, c: -0.04, d: 0.99, e: 12, f: -7 });

test("identical points give the identity", () => {
  const r = registerFrom3Points(TRI, TRI);
  assert.ok(r.ok);
  if (!r.ok) return;
  for (const k of ["a", "b", "c", "d", "e", "f"] as const) {
    close(r.result.transform[k], IDENTITY[k]);
  }
  assert.equal(isNearIdentity(r.result), true);
});

test("⚠ the transform maps each source point EXACTLY onto its target", () => {
  // The defining property, and the one that catches a transposed matrix: a
  // transpose still "looks like a transform" and still registers something.
  const from: [Point, Point, Point] = [P(10, 20), P(310, 35), P(25, 480)];
  const to: [Point, Point, Point] = [P(12, 19), P(315, 40), P(24, 489)];
  const r = registerFrom3Points(from, to);
  assert.ok(r.ok);
  if (!r.ok) return;
  for (let i = 0; i < 3; i++) {
    samePoint(applyAffine(r.result.transform, from[i]), to[i], 1e-8);
  }
});

test("⚠ a transposed matrix would NOT satisfy the above", () => {
  // Proves the previous test has teeth rather than passing on any matrix.
  const from: [Point, Point, Point] = [P(10, 20), P(310, 35), P(25, 480)];
  const to: [Point, Point, Point] = [P(12, 19), P(315, 40), P(24, 489)];
  const r = registerFrom3Points(from, to);
  assert.ok(r.ok);
  if (!r.ok) return;
  const t = r.result.transform;
  const transposed: Affine = { a: t.a, b: t.c, c: t.b, d: t.d, e: t.e, f: t.f };
  const landed = applyAffine(transposed, from[1]);
  assert.ok(
    Math.hypot(landed.x - to[1].x, landed.y - to[1].y) > 1e-6,
    "the transpose must miss, or the test above proves nothing",
  );
});

/* ── Refusals ────────────────────────────────────────────────────────────── */

test("⚠ collinear SOURCE points are refused, not fudged", () => {
  // Three picks along one gridline is an easy mistake. They pin only the
  // direction along the line, so a solver that returned "something" would give a
  // sheet squashed to a stripe — which reads as a rendering bug, not a bad pick.
  const line: [Point, Point, Point] = [P(0, 0), P(50, 25), P(100, 50)];
  const r = registerFrom3Points(line, TRI);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.failure, "collinear");
});

test("⚠ collinear TARGET points are refused too", () => {
  const line: [Point, Point, Point] = [P(0, 0), P(50, 25), P(100, 50)];
  const r = registerFrom3Points(TRI, line);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.failure, "collinear");
});

test("coincident points are collinear by any reading, and refused", () => {
  const dup: [Point, Point, Point] = [P(5, 5), P(5, 5), P(5, 5)];
  assert.equal(registerFrom3Points(dup, TRI).ok, false);
});

test("collinearity is judged relative to the triangle's own size", () => {
  // A 1pt bow across a 4000pt sheet is a mis-click, not a triangle; a 1pt bow
  // across a 3pt triangle is a real one. A fixed epsilon gets one of these wrong.
  /* ⚠ This asserted `ok: true` for the 4000 pt case — the opposite of the sentence
     above it — because the guard compared an area with a length and passed
     anything not EXACTLY on a line. Both halves of the sentence are asserted now. */
  const huge: [Point, Point, Point] = [P(0, 0), P(4000, 0), P(2000, 1)];
  const r = registerFrom3Points(huge, TRI);
  assert.equal(r.ok ? "" : r.failure, "collinear", "a 1pt bow across 4000pt is a line");
  const small: [Point, Point, Point] = [P(0, 0), P(3, 0), P(1.5, 1)];
  assert.equal(registerFrom3Points(small, TRI).ok, true, "a 1pt bow across a 3pt triangle is a real triangle");
});

test("⚠⚠ three clicks along one line, ROUNDED THROUGH THE SCREEN, are still a line", () => {
  // The exact picks probe-registration recorded on 2026-09-16: the probe's line
  // (100,200) (250,350) (400,500), mapped to client pixels and back. |cross| is
  // ≈0.018 — the old guard's threshold was 0.0003, so this SOLVED as identity.
  const clicked: [Point, Point, Point] = [
    P(101.27651033184041, 200.31267574944013),
    P(250.81660426633755, 349.579814898463),
    P(400.3567769302219, 498.84691468279215),
  ];
  const r = registerFrom3Points(clicked, clicked);
  assert.equal(r.ok ? "" : r.failure, "collinear");
  /* CONTROL: the same scale of picks, bent into a real triangle, solves. */
  const bent: [Point, Point, Point] = [clicked[0], clicked[1], P(400, 300)];
  assert.equal(registerFrom3Points(bent, bent).ok, true, "a page-sized triangle must still solve");
});

/* ── Inversion, which resampling needs ───────────────────────────────────── */

test("⚠ invertAffine round-trips — resampling maps BACKWARDS", () => {
  // A resampler asks, per destination pixel, which source pixel lands there.
  // Handing it the forward transform gives a result wrong in a mirror-like way:
  // plausible, and only catchable by reading the drawing.
  const m: Affine = { a: 1.02, b: 0.03, c: -0.04, d: 0.99, e: 12, f: -7 };
  const inv = invertAffine(m);
  assert.ok(inv);
  if (!inv) return;
  for (const p of [P(0, 0), P(100, 40), P(-30, 512)]) {
    samePoint(applyAffine(inv, applyAffine(m, p)), p, 1e-8);
  }
});

test("a collapsing matrix has no inverse and says so", () => {
  assert.equal(invertAffine({ a: 1, b: 2, c: 2, d: 4, e: 0, f: 0 }), null);
  assert.equal(determinant({ a: 1, b: 2, c: 2, d: 4, e: 0, f: 0 }), 0);
});

/* ── What the user is shown ──────────────────────────────────────────────── */

test("⚠ the decomposition reports what the transform DOES, for a human to judge", () => {
  // A registration is a claim about two drawings, and only the user can say
  // whether "4% larger and rotated 1.7°" is a plot difference or a mis-click.
  const scale = 1.04;
  const angle = 0.03; // ~1.72°
  const m: Affine = {
    a: scale * Math.cos(angle),
    b: scale * Math.sin(angle),
    c: -scale * Math.sin(angle),
    d: scale * Math.cos(angle),
    e: 0,
    f: 0,
  };
  const r = registerFrom3Points(TRI, through(m, TRI));
  assert.ok(r.ok);
  if (!r.ok) return;
  close(r.result.scaleX, scale, 1e-9);
  close(r.result.scaleY, scale, 1e-9);
  close(r.result.rotationDeg, (angle * 180) / Math.PI, 1e-7);
  close(r.result.shearDeg, 0, 1e-7);
  assert.equal(isNearIdentity(r.result), false, "a 4% rescale is NOT 'already aligned'");
});

test("shear is reported separately from rotation, or a skewed scan reads as turned", () => {
  const r = registerFrom3Points(TRI, through({ a: 1, b: 0, c: 0.2, d: 1, e: 0, f: 0 }, TRI));
  assert.ok(r.ok);
  if (!r.ok) return;
  close(r.result.rotationDeg, 0, 1e-7);
  assert.ok(r.result.shearDeg > 10, `expected a real shear, got ${r.result.shearDeg}`);
});

test("a sub-thousandth correction reads as 'already aligned'", () => {
  const r = registerFrom3Points(TRI, through({ ...IDENTITY, a: 1.0001 }, TRI));
  assert.ok(r.ok);
  if (r.ok) assert.equal(isNearIdentity(r.result), true);
});

/* ── Composition and the raster/point space change ───────────────────────── */

test("⚠ composeAffine applies the RIGHT one first, and is not symmetric", () => {
  const scale2: Affine = { a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 };
  const move: Affine = { a: 1, b: 0, c: 0, d: 1, e: 10, f: 0 };
  // scale after move: (1,0) → (11,0) → (22,0)
  samePoint(applyAffine(composeAffine(scale2, move), P(1, 0)), P(22, 0));
  // move after scale: (1,0) → (2,0) → (12,0)
  samePoint(applyAffine(composeAffine(move, scale2), P(1, 0)), P(12, 0));
});

test("point↔raster conversions round-trip, including the Y flip", () => {
  const s = 2;
  const h = 792;
  const toPts = pointsFromRaster(s, h);
  const toPx = rasterFromPoints(s, h);
  // Raster origin is the sheet's TOP-LEFT; canonical origin is the BOTTOM-left.
  samePoint(applyAffine(toPts, P(0, 0)), P(0, 792), 1e-9);
  samePoint(applyAffine(toPts, P(0, h * s)), P(0, 0), 1e-9);
  for (const p of [P(0, 0), P(100, 40), P(1224, 1584)]) {
    samePoint(applyAffine(toPx, applyAffine(toPts, p)), p, 1e-8);
  }
});

test("⚠⚠ rasterAlign carries a point-space transform into pixels correctly", () => {
  // The oracle: take a known point-space map, a known source PIXEL, convert that
  // pixel to points by hand, map it, convert back — and check rasterAlign agrees.
  const s = 2;
  const from = { heightPts: 800 };
  const to = { heightPts: 400 };
  const pts: Affine = { a: 1.5, b: 0, c: 0, d: 1.5, e: 20, f: -10 };

  const px = rasterAlign(pts, s, from, to);
  for (const srcPx of [P(0, 0), P(300, 120), P(50, 1599)]) {
    const inPts = applyAffine(pointsFromRaster(s, from.heightPts), srcPx);
    const mapped = applyAffine(pts, inPts);
    const expected = applyAffine(rasterFromPoints(s, to.heightPts), mapped);
    samePoint(applyAffine(px, srcPx), expected, 1e-7);
  }
});

test("⚠ rasterAlign uses each sheet's OWN height — the case registration is FOR", () => {
  // Reusing one height for both is correct only while the sheets are the same
  // size, so it passes every simple test and fails on the real job.
  const s = 2;
  const same = rasterAlign(IDENTITY, s, { heightPts: 800 }, { heightPts: 800 });
  for (const k of ["a", "b", "c", "d", "e", "f"] as const) close(same[k], IDENTITY[k], 1e-9);

  const differing = rasterAlign(IDENTITY, s, { heightPts: 800 }, { heightPts: 400 });
  assert.ok(
    Math.abs(differing.f) > 1,
    `differing heights must shift the frame, got f=${differing.f}`,
  );
});

test("⚠ alignmentTolerance charges one source-sample step, on the WORSE axis", () => {
  // A registration resamples nearest-neighbour, so consecutive destination
  // pixels read source samples 1/scale apart — and an edge can land that far
  // from where the unregistered raster put it.
  const at = (sx: number, sy: number) =>
    alignmentTolerance(2, { scaleX: sx, scaleY: sy, rotationDeg: 0, shearDeg: 0 });

  close(at(1, 1), 3, 1e-9);
  close(at(0.8, 0.8), 2 + 1.25, 1e-9);
  // Anisotropic: the smaller axis governs, because a diagonal edge is sampled
  // by both and pays the worse of the two.
  close(at(0.5, 1), 4, 1e-9);
  close(at(1, 0.5), 4, 1e-9);
  // Upscaling costs less than downscaling — it invents no gaps.
  assert.ok(at(2, 2) < at(1, 1));
});

test("a nonsense scale leaves the tolerance alone rather than exploding it", () => {
  const r = { scaleX: 0, scaleY: 0, rotationDeg: 0, shearDeg: 0 };
  assert.equal(alignmentTolerance(2, r), 2);
});

/**
 * ⚠⚠⚠ **`collinear` AND `degenerate` ARE DELIBERATELY DISTINGUISHED AND NOTHING
 * TESTED IT.** `RegistrationFailure`'s own docstring says *"Each needs a
 * different fix, so they are distinguished rather than collapsed into 'invalid
 * points'"* — and the 2026-09-03 coverage report found the UI sentence for the
 * degenerate case had **never rendered**, which is what sent anyone looking.
 *
 * ## ⚠⚠ Why the UI sentence cannot render, stated as a measurement
 *
 * The collinear guard tests **both** point sets by SHAPE (|cross| against span²,
 * 2026-09-16 — it was span × 1e-6 with a floor of 1, which compared an area with a
 * length), so every flat set a user can CLICK is refused as collinear first. Reaching
 * `degenerate` needs a source triangle spanning ~1e6 against a target spanning
 * ~1e-3 — **a ratio of about 1e9** — which no pair of clicks on a page measured
 * in points can produce.
 *
 * ⚠ So the branch is dead by REACH, not by construction, and it was NOT deleted:
 * unlike the two dead strings removed the same day, an input exists. **This test
 * is where the distinction lives now**, at the level where it is reachable — and
 * it fails if the two are ever collapsed into one failure.
 */
test("⚠⚠ collinear and degenerate are different refusals, and only one is clickable", () => {
  const tri = (s: number): [Point, Point, Point] => [
    { x: 0, y: 0 },
    { x: s, y: 0 },
    { x: 0, y: s },
  ];
  const line: [Point, Point, Point] = [
    { x: 100, y: 200 },
    { x: 250, y: 350 },
    { x: 400, y: 500 },
  ];

  /* Everything a user can click that collapses — either side — is COLLINEAR. */
  for (const [from, to, why] of [
    [tri(300), line, "a line on the target sheet"],
    [line, tri(300), "a line on the source sheet"],
    [line, line, "a line on both"],
  ] as const) {
    const r = registerFrom3Points(from, to);
    assert.equal(r.ok, false, why);
    assert.equal(r.ok ? "" : r.failure, "collinear", `${why} should be collinear`);
  }

  /**
   * ⚠ And `degenerate` is real — the check is not vacuous. It takes a span ratio
   * of ~1e9, which is why no click can reach it.
   */
  const deg = registerFrom3Points(tri(1e6), tri(1e-3));
  assert.equal(deg.ok, false);
  assert.equal(deg.ok ? "" : deg.failure, "degenerate", "the degenerate branch is unreachable in this build");

  /* ⚠ THE CONTROL: an ordinary pair of page-sized triangles still SOLVES, so the
     guards above are refusing collapse rather than refusing everything. */
  assert.equal(registerFrom3Points(tri(300), tri(240)).ok, true, "an ordinary pair must still solve");
});
