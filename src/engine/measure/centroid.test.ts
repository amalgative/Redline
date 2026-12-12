import { test } from "node:test";
import assert from "node:assert/strict";
import type { Point } from "../scene/markup";
import { areaCentroid, ringCentroid } from "./centroid.ts";
import { cutoutProblem, netArea, pointInRing } from "./cutouts.ts";

/**
 * §978 Show Centroid — the geometric centre of an area measurement.
 *
 * ## The oracle is DIFFERENT MATHEMATICS, not a second shoelace
 *
 * `scene/measureLabelBase.test.ts` already contains a shoelace `areaCentroid`
 * written from the definition. Reusing that shape here would prove only that
 * two transcriptions of one formula agree — the "our reader agrees with our
 * writer" trap `fdf.ts` records (rule 74).
 *
 * So the oracle below is **grid sampling**: lay a fine lattice over the shape,
 * keep the points that are inside the outer ring and outside every valid hole,
 * and average them. That is the centroid's *definition* (the mean position of
 * the region) rather than its closed form, it knows nothing about winding or
 * signed area, and it validates the composite hole arithmetic independently.
 * Its error is bounded by the lattice pitch, so the tolerances below are
 * deliberately loose where it is the judge and exact where analysis is.
 */
const P = (pts: [number, number][]): Point[] => pts.map(([x, y]) => ({ x, y }));

/** Mean position of the region, by lattice sampling. The independent oracle. */
function sampledCentroid(outer: readonly Point[], holes: readonly (readonly Point[])[] = [], steps = 400): Point {
  const xs = outer.map((p) => p.x);
  const ys = outer.map((p) => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const y0 = Math.min(...ys), y1 = Math.max(...ys);
  let n = 0, sx = 0, sy = 0;
  for (let i = 0; i < steps; i++) {
    for (let j = 0; j < steps; j++) {
      const p = { x: x0 + ((i + 0.5) * (x1 - x0)) / steps, y: y0 + ((j + 0.5) * (y1 - y0)) / steps };
      if (!pointInRing(p, outer)) continue;
      if (holes.some((h) => pointInRing(p, h))) continue;
      n++; sx += p.x; sy += p.y;
    }
  }
  assert.ok(n > 500, `oracle collected only ${n} samples — it cannot judge anything`);
  return { x: sx / n, y: sy / n };
}

const near = (a: Point | null, b: Point, tol: number, what: string) => {
  assert.ok(a, `${what}: got null`);
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) <= tol,
    `${what}: (${a.x.toFixed(4)}, ${a.y.toFixed(4)}) vs (${b.x.toFixed(4)}, ${b.y.toFixed(4)})`);
};

const SQUARE = P([[0, 0], [12, 0], [12, 12], [0, 12]]);

test("a square's centroid is its centre", () => {
  near(ringCentroid(SQUARE), { x: 6, y: 6 }, 1e-9, "square");
});

/**
 * ⚠⚠ THE HEADLINE CASE, and the reason this module exists.
 *
 * `measureLabelBase.test.ts` measured that adding ONE COLLINEAR VERTEX to this
 * square moves the vertex mean by 1.00 — a point that changes the shape not at
 * all. The real centroid cannot move, because the region did not.
 */
test("⚠⚠ a collinear vertex changes the shape not at all, so it must not move the centroid", () => {
  const withExtra = P([[0, 0], [6, 0], [12, 0], [12, 12], [0, 12]]);
  near(ringCentroid(withExtra), { x: 6, y: 6 }, 1e-9, "square + collinear vertex");

  // The vertex mean — what `centroidOf` returns — DOES move. Pinned here so the
  // difference is visible in one place rather than argued about.
  const mean = (p: Point[]) => ({ x: p.reduce((s, q) => s + q.x, 0) / p.length, y: p.reduce((s, q) => s + q.y, 0) / p.length });
  assert.equal(mean(SQUARE).x, 6);
  assert.equal(mean(withExtra).x, 6);
  assert.equal(mean(withExtra).y, 4.8, "the vertex mean moves in y — 6 → 4.8 — on an unchanged shape");
});

test("a triangle is the one shape where the vertex mean IS the centroid", () => {
  const t = P([[0, 0], [9, 0], [0, 9]]);
  near(ringCentroid(t), { x: 3, y: 3 }, 1e-9, "triangle");
});

test("⚠ winding does not change the answer — the signed area cancels", () => {
  const ccw = ringCentroid(SQUARE);
  const cw = ringCentroid([...SQUARE].reverse());
  near(cw, ccw as Point, 1e-9, "reversed winding");

  const L = P([[0, 0], [12, 0], [12, 4], [4, 4], [4, 12], [0, 12]]);
  near(ringCentroid([...L].reverse()), ringCentroid(L) as Point, 1e-9, "reversed L");
});

test("a ring enclosing no area has no centre", () => {
  assert.equal(ringCentroid(P([[0, 0], [1, 1]])), null, "two points");
  assert.equal(ringCentroid(P([[0, 0], [1, 1], [2, 2]])), null, "collinear");
  assert.equal(ringCentroid([]), null, "empty");
  assert.equal(areaCentroid(P([[0, 0], [1, 1], [2, 2]])), null, "collinear, via areaCentroid");
});

test("⚠ an L-shape lands where sampling says, not where the vertex mean does", () => {
  const L = P([[0, 0], [12, 0], [12, 4], [4, 4], [4, 12], [0, 12]]);
  near(ringCentroid(L), sampledCentroid(L), 0.05, "L vs oracle");

  const mean = { x: L.reduce((s, q) => s + q.x, 0) / L.length, y: L.reduce((s, q) => s + q.y, 0) / L.length };
  assert.ok(Math.hypot(mean.x - (ringCentroid(L) as Point).x, mean.y - (ringCentroid(L) as Point).y) > 0.7,
    "if the vertex mean agreed here, this shape could not tell the two apart");
});

/** ── cutouts ─────────────────────────────────────────────────────────────── */

test("a centred hole leaves the centre where it was", () => {
  const hole = P([[5, 5], [7, 5], [7, 7], [5, 7]]);
  near(areaCentroid(SQUARE, [hole]), { x: 6, y: 6 }, 1e-9, "centred hole");
});

test("⚠⚠ an off-centre hole pushes the centre AWAY from it — checked against sampling", () => {
  const hole = P([[1, 1], [4, 1], [4, 4], [1, 4]]);
  const got = areaCentroid(SQUARE, [hole]);
  near(got, sampledCentroid(SQUARE, [hole]), 0.05, "off-centre hole vs oracle");
  assert.ok((got as Point).x > 6 && (got as Point).y > 6,
    "a void in the lower-left must move the centre up and right");
});

test("two holes compose, and the result still matches sampling", () => {
  const holes = [P([[1, 1], [3, 1], [3, 3], [1, 3]]), P([[8, 8], [11, 8], [11, 11], [8, 11]])];
  near(areaCentroid(SQUARE, holes), sampledCentroid(SQUARE, holes), 0.05, "two holes vs oracle");
});

/**
 * ⚠⚠ The centre and the AREA must ignore the same voids.
 *
 * `netArea` drops an invalid cutout rather than subtracting it. If the centroid
 * used a different rule, a drawing would show a marker that disagreed with the
 * number printed beside it — two readings of one shape.
 */
test("⚠⚠ an INVALID cutout is ignored by the centre exactly as it is by the area", () => {
  const outside = P([[20, 20], [22, 20], [22, 22], [20, 22]]);
  assert.equal(netArea(SQUARE, [outside]), netArea(SQUARE, []), "control: the area already ignores it");
  near(areaCentroid(SQUARE, [outside]), { x: 6, y: 6 }, 1e-9, "an outside cutout must not move the centre");

  const crossing = P([[10, 10], [16, 10], [16, 16], [10, 16]]);
  assert.equal(netArea(SQUARE, [crossing]), netArea(SQUARE, []), "control: crossing is refused too");
  near(areaCentroid(SQUARE, [crossing]), { x: 6, y: 6 }, 1e-9, "a crossing cutout must not move the centre");
});

test("⚠ the second of two overlapping cutouts is dropped by BOTH, so they still agree", () => {
  const a = P([[1, 1], [5, 1], [5, 5], [1, 5]]);
  const b = P([[3, 3], [7, 3], [7, 7], [3, 7]]); // overlaps `a` — refused
  assert.equal(netArea(SQUARE, [a, b]), netArea(SQUARE, [a]), "control: the area keeps only the first");
  near(areaCentroid(SQUARE, [a, b]), areaCentroid(SQUARE, [a]) as Point, 1e-9, "the centre keeps only the first too");
});

/**
 * ⚠⚠ **MEASURED: the zero-net-area branch is NOT REACHABLE through this path,
 * and that is a result rather than a gap.**
 *
 * `areaCentroid` clamps at `netA <= 1e-9`, mirroring `netArea`'s `Math.max(0,…)`.
 * Trying to reach it shows why neither clamp fires: a cutout identical to the
 * outer ring is refused as **"crossing"**, and so is one that merely shares an
 * edge — so no *valid* void can ever consume the shape. `netArea(S,[S])` is
 * `144`, not `0`.
 *
 * ⚠ The clamps stay. They are the guard for a STORED document whose rings a
 * later edit made degenerate, and a near-zero denominator throws the marker to
 * infinity rather than failing visibly. But this test records that they are
 * **defensive, not exercised** — rule 12: a branch nothing can reach needs a
 * different answer from a branch that is merely untested, and pretending this
 * one is covered would be the vacuous-guard shape all over again.
 */
test("⚠⚠ no VALID cutout can consume the shape — the clamp is defensive, and unreached", () => {
  assert.equal(cutoutProblem(SQUARE, SQUARE), "crossing", "an identical ring is refused, not subtracted");
  const halfSharingAnEdge = P([[0, 0], [12, 0], [12, 6], [0, 6]]);
  assert.equal(cutoutProblem(SQUARE, halfSharingAnEdge), "crossing", "sharing an edge is refused too");

  // So both readings agree, and both are the UNCUT shape.
  assert.equal(netArea(SQUARE, [SQUARE]), netArea(SQUARE, []), "the area is unchanged");
  near(areaCentroid(SQUARE, [SQUARE]), { x: 6, y: 6 }, 1e-9, "and so is the centre");

  // The reachable extreme instead: a large void strictly inside, leaving a thin
  // frame. Valid, tiny net area, and the centre is still finite and central.
  const almostAll = P([[0.05, 0.05], [11.95, 0.05], [11.95, 11.95], [0.05, 11.95]]);
  assert.equal(cutoutProblem(SQUARE, almostAll), null, "strictly inside is accepted");
  near(areaCentroid(SQUARE, [almostAll]), { x: 6, y: 6 }, 1e-6, "a thin frame is still centred");
});

test("⚠ vacuity control — the oracle and the module can DISAGREE", () => {
  // If this passed, every comparison above would be meaningless.
  const L = P([[0, 0], [12, 0], [12, 4], [4, 4], [4, 12], [0, 12]]);
  assert.ok(Math.hypot(sampledCentroid(L).x - 6, sampledCentroid(L).y - 6) > 1,
    "sampling must not return the bounding-box centre for every shape");
});
