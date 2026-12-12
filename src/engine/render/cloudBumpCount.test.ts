import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { cloudPolyline, cloudRadius, cloudStandoff, REVU_CLOUD_PITCH } from "./cloud.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * **The cloud bump COUNT — the half of Revu's cloud that pitch, standoff and
 * peak parity all left open.**
 *
 * ⚠⚠ `cloudRevu.test.ts` records the symptom: *"our per-edge bump COUNT does not
 * always equal Revu's (9 of 14 edges under `round`), and that — not the peak —
 * is the phase drift visible when the two are overlaid."* It was declined twice
 * because the only instrument available could not produce a whole number:
 * counting by Revu's three-`c`-per-bump cycle gives **19.67 and 17.67**, and one
 * cloud reads **zero**.
 *
 * ⚠⚠ **BOTH OF THOSE ARE ARTEFACTS OF THE INSTRUMENT, NOT OF REVU.**
 *
 * - The **zero** is a cloud whose `/AP` is `/MWFOForm Do` — its path lives in a
 *   nested Form XObject, so a scan that reads only the top-level stream finds no
 *   `c` at all. **The fixture has FIVE cloud-bordered annotations, not four**,
 *   and every measurement in `cloudRevu.test.ts` was made on four of them. ⚠ Its
 *   two non-vacuity guards say `>= 4`, so neither could ever have said so — *a
 *   guard must check both directions*. See the reconciliation test below: the
 *   fifth cloud AGREES with every closed number, so nothing already decided
 *   moves. It was luck, not design.
 * - The **fractions** are corner arcs. Three `c` per bump is the plain-edge
 *   cycle; a bump that straddles a vertex is SPLIT there and spends an extra
 *   one. `59 = 19 × 3 + 2`, `52 = 16 × 3 + 4`, `53 = 17 × 3 + 2`,
 *   `71 = 23 × 3 + 2`, `51 = 16 × 3 + 3`. **Dividing by three counts operators,
 *   not bumps.**
 *
 * So this file measures bumps GEOMETRICALLY — see {@link bumpApexes} — and the
 * answer it gives is an integer on every cloud, stable across the detector's own
 * knobs, and confirmed by a second, independent count taken from the operator
 * stream.
 */

/** Path-construction operators with their operands, in stream order. */
function pathOps(s: string): { op: string; a: number[] }[] {
  const out: { op: string; a: number[] }[] = [];
  let nums: number[] = [];
  for (const t of s.split(/\s+/)) {
    if (!t) continue;
    const f = Number(t);
    if (Number.isFinite(f) && /^[-+.\d]/.test(t)) { nums.push(f); continue; }
    if (["m", "l", "c", "v", "y", "h", "re"].includes(t)) out.push({ op: t, a: nums.slice() });
    nums = [];
  }
  return out;
}

/**
 * The drawing operators of an `/AP /N`, **following a nested Form XObject**.
 *
 * ⚠⚠ This is the line that finds the fifth cloud. `BB_test.pdf`'s "Architect"
 * revision cloud draws nothing itself — its stream is `/R0 gs /MWFOForm Do` —
 * and every earlier scan in this repo stopped there and reported it as a cloud
 * with no geometry.
 *
 * ⚠ Safe because the nested form's `/Matrix` is the identity and the outer one
 * is Revu's usual `BBox == Rect` with `[1 0 0 1 -x0 -y0]`, which the BBox→Rect
 * fit undoes: the coordinates in either stream ARE page coordinates. Verified on
 * the fixture — a form carrying a real transform would need one applied, and
 * this helper would have to grow one with it.
 */
function streamOps(n: unknown, depth = 0): { op: string; a: number[] }[] {
  if (!(n instanceof PDFRawStream)) return [];
  const ops = pathOps(Buffer.from(decodePDFRawStream(n).decode()).toString("latin1"));
  if (ops.some((o) => o.op === "c") || depth >= 4) return ops;
  const res = n.dict.lookup(PDFName.of("Resources"));
  const xo = res instanceof PDFDict ? res.lookup(PDFName.of("XObject")) : undefined;
  if (xo instanceof PDFDict) {
    for (const key of xo.keys()) {
      const got = streamOps(xo.lookup(key), depth + 1);
      if (got.length) return got;
    }
  }
  return ops;
}

type Cloud = { page: number; idx: number; subj: string; verts: [number, number][]; ops: { op: string; a: number[] }[] };

/** Every cloud-bordered annotation in `path` that has both `/Vertices` and a path. */
async function revuClouds(path: string): Promise<Cloud[]> {
  const b = new Uint8Array(readFileSync(path));
  const doc = await PDFDocument.load(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  const out: Cloud[] = [];
  let page = 0;
  for (const p of doc.getPages()) {
    page++;
    const annots = p.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i, PDFDict);
      if (!a) continue;
      // /BE <</S /C>> is what makes it a CLOUD border rather than a plain shape.
      const be = a.lookup(PDFName.of("BE"));
      if (!(be instanceof PDFDict) || String(be.lookup(PDFName.of("S"))) !== "/C") continue;
      const vRaw = a.lookup(PDFName.of("Vertices"));
      if (!(vRaw instanceof PDFArray)) continue;
      const v: number[] = [];
      for (let k = 0; k < vRaw.size(); k++) v.push((vRaw.lookup(k) as unknown as { asNumber(): number }).asNumber());
      const verts: [number, number][] = [];
      for (let k = 0; k + 1 < v.length; k += 2) verts.push([v[k], v[k + 1]]);
      if (verts.length < 3) continue;
      const ap = a.lookup(PDFName.of("AP"));
      if (!(ap instanceof PDFDict)) continue;
      const ops = streamOps(ap.lookup(PDFName.of("N")));
      if (!ops.some((o) => o.op === "c")) continue;
      const subj = a.lookup(PDFName.of("Subj"));
      out.push({ page, idx: i, subj: String(subj ?? ""), verts, ops });
    }
  }
  return out;
}

/** Flatten `m`/`l`/`c` into points ON the curve. */
function flatten(ops: { op: string; a: number[] }[], steps: number): [number, number][] {
  const pts: [number, number][] = [];
  let cur: [number, number] | null = null;
  for (const { op, a } of ops) {
    if ((op === "m" || op === "l") && a.length >= 2) {
      cur = [a[a.length - 2], a[a.length - 1]];
      pts.push(cur);
    } else if (op === "c" && a.length >= 6 && cur) {
      const [p1x, p1y, p2x, p2y, p3x, p3y] = a.slice(-6);
      for (let s = 1; s <= steps; s++) {
        const u = s / steps, w = 1 - u;
        pts.push([
          w * w * w * cur[0] + 3 * w * w * u * p1x + 3 * w * u * u * p2x + u * u * u * p3x,
          w * w * w * cur[1] + 3 * w * w * u * p1y + 3 * w * u * u * p2y + u * u * u * p3y,
        ]);
      }
      cur = [p3x, p3y];
    }
  }
  return pts;
}

/** Nearest point on the closed polygon: distance, edge index, perimeter arc-length. */
function projectOnPolygon(verts: [number, number][], p: [number, number]) {
  let best = { d: Infinity, edge: -1, s: 0 };
  let acc = 0;
  for (let k = 0; k < verts.length; k++) {
    const A = verts[k], B = verts[(k + 1) % verts.length];
    const dx = B[0] - A[0], dy = B[1] - A[1];
    const L2 = dx * dx + dy * dy, L = Math.sqrt(L2);
    const t = L2 ? Math.max(0, Math.min(1, ((p[0] - A[0]) * dx + (p[1] - A[1]) * dy) / L2)) : 0;
    const d = Math.hypot(p[0] - (A[0] + t * dx), p[1] - (A[1] + t * dy));
    if (d < best.d) best = { d, edge: k, s: acc + t * L };
    acc += L;
  }
  return best;
}

function edgeLens(verts: [number, number][]): number[] {
  return verts.map((A, k) => {
    const B = verts[(k + 1) % verts.length];
    return Math.hypot(B[0] - A[0], B[1] - A[1]);
  });
}

const sum = (x: number[]) => x.reduce((a, b) => a + b, 0);
const median = (x: number[]) => [...x].sort((a, b) => a - b)[Math.floor(x.length / 2)];

/** Prominence-gated extrema of a 1-D signal, alternating. */
function extrema(d: number[], prom: number): { i: number; kind: "min" | "max" }[] {
  const out: { i: number; kind: "min" | "max" }[] = [];
  let dir = 0;
  let ext = 0;
  for (let i = 1; i < d.length; i++) {
    if (dir === 1) {
      if (d[i] >= d[ext]) ext = i;
      else if (d[ext] - d[i] > prom) { out.push({ i: ext, kind: "max" }); dir = -1; ext = i; }
    } else if (dir === -1) {
      if (d[i] <= d[ext]) ext = i;
      else if (d[i] - d[ext] > prom) { out.push({ i: ext, kind: "min" }); dir = 1; ext = i; }
    } else if (d[i] - d[ext] > prom) { dir = 1; ext = i; }
    else if (d[ext] - d[i] > prom) { dir = -1; ext = i; }
    else if (d[i] <= d[ext]) ext = i;
  }
  return out;
}

/**
 * **THE BUMP-BOUNDARY DETECTOR.** Apexes of a scalloped band around a closed
 * polygon, located by geometry rather than by counting operators.
 *
 * A bump is an outward bulge; its apex is a local maximum of distance-to-polygon
 * and its boundaries are the cusps either side. So: flatten the band, take that
 * distance signal, and count its maxima.
 *
 * ⚠⚠ **TWO STAGES, BECAUSE ONE THRESHOLD CANNOT DO THE JOB — measured, on the
 * cloud that broke the one-stage version.** `BB_test.pdf` page 3 has a triangle
 * with a **20.6° interior angle**. The band wraps that needle, and the wrap
 * produces a local maximum that is NOT a bump, flanked by two shallow dips
 * (5.18 and 5.73 pt where a real cusp is 1.89). A single prominence gate has to
 * be above 3.7 to reject it and below 3.7 to keep the real apex on the far side
 * of that shallow cusp — there is no such number, and the one-stage count on
 * that cloud read **18 at prominence 1.5, 17 at 2–3 and 16 at 4**.
 *
 * The corner artefact is separable on HEIGHT, not on prominence: it peaks at
 * **7.44** where every genuine apex of that cloud is **8.85**. So stage 1 is
 * deliberately over-sensitive, and stage 2 keeps only what is as tall as the
 * band's own apexes. The count then holds at 17 across every setting tried.
 *
 * ⚠ The median in stage 2 is the band's own, so this asserts nothing about how
 * tall a bump "should" be — it would work on a band of any amplitude. It does
 * assume genuine apexes OUTNUMBER artefacts, which holds at 17 against 1 and is
 * why the tolerance is stated as a fraction of nothing: `tol` is absolute, in
 * points, and must stay below the 1.41 pt gap it is separating.
 */
function bumpApexes(
  verts: [number, number][],
  pts: [number, number][],
  { prom = 0.5, tol = 0.5 } = {},
): { d: number; edge: number; s: number }[] {
  let pr = pts.map((p) => projectOnPolygon(verts, p));
  /**
   * ⚠ Rotate so the scan STARTS at the deepest cusp — a bump boundary.
   *
   * ⚠⚠ **THIS LINE CHANGES NOTHING ON THE FIXTURE, AND I NEARLY SHIPPED IT
   * SAYING IT DID.** Removing it deliberately left all nine tests green: Revu's
   * five paths all begin MID-BUMP, and a bump entered halfway still reaches its
   * apex before the scan ends, so nothing is lost. My first note here claimed
   * the opposite and no test could have contradicted it.
   *
   * It is kept because the case it guards is real and merely absent from this
   * fixture — a path that begins ON an apex splits that apex across the two ends
   * of a linear scan, and neither half is ever confirmed. So it is now
   * EXERCISED rather than asserted: the rotation-invariance test below starts
   * the scan at every apex of every cloud, and that test fails without this
   * line. ⚠ Page 4's second cloud also does not close — its path stops 3.25 pt
   * short of its start — which is why the array is never treated as a ring.
   */
  let g = 0;
  for (let i = 1; i < pr.length; i++) if (pr[i].d < pr[g].d) g = i;
  pr = pr.slice(g).concat(pr.slice(0, g));
  const d = pr.map((x) => x.d);
  const cand = extrema(d, prom).filter((e) => e.kind === "max");
  if (!cand.length) return [];
  const h = median(cand.map((e) => d[e.i]));
  return cand.filter((e) => Math.abs(d[e.i] - h) <= tol).map((e) => pr[e.i]);
}

const FLATTEN_STEPS = 40;
const apexesOf = (c: Cloud) => bumpApexes(c.verts, flatten(c.ops, FLATTEN_STEPS));

/* ── the instrument, before anything measured with it is believed ─────────── */

test("⚠⚠ a repeated vertex must not reach the arc-length map", () => {
  /**
   * ⚠⚠ **This test exists because a mutation found nothing — twice.** Turning
   * the `len < 0.5` filter off changed no result: not one of the fixture's five
   * polygons has a degenerate segment, so on that evidence the line is
   * indistinguishable from a comment.
   *
   * ⚠⚠ **AND MY FIRST ATTEMPT AT THIS TEST ALSO FOUND NOTHING — the comment I
   * had written beside the filter was wrong.** It claimed a dropped segment
   * would put "every bump after it out of phase". It cannot: a zero-length
   * segment adds zero to the arc-length either way, and `at()` selects a segment
   * with `t < seg.at + seg.len`, which a zero-length one can never satisfy. A
   * square with a repeated vertex draws identically with the filter on or off.
   *
   * What the filter actually prevents is narrower and real: `at()` falls back to
   * the LAST segment for a position at the very end of the path, and that
   * fallback is not guarded by the `<` test. An OPEN path whose final two points
   * coincide therefore lands on a segment whose `ux` is `0 / 0`, and one point
   * of the band comes out `NaN`. Measured: exactly one, at `t === total`.
   *
   * ⚠ Both cases are asserted — the invariance because it is worth pinning, and
   * the open one because it is the case that fails. ⚠ No fixture: this runs in a
   * clone, unlike everything else in this file.
   */
  const r = cloudRadius(undefined);
  const square = [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 90 }, { x: 0, y: 90 }];
  const clean = cloudPolyline(square, true, r, 1);
  assert.ok(clean.length / 9 >= 8, `only ${clean.length / 9} bumps — too few to show a phase shift`);
  assert.ok(clean.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)), "the clean square did not draw");

  // a repeated vertex anywhere in a CLOSED path changes nothing at all
  const repeats: [string, { x: number; y: number }[]][] = [
    ["mid", [square[0], square[1], square[1], square[2], square[3]]],
    ["first", [square[0], square[0], square[1], square[2], square[3]]],
    ["last", [square[0], square[1], square[2], square[3], square[3]]],
  ];
  for (const [where, pts] of repeats) {
    const got = cloudPolyline(pts, true, r, 1);
    assert.equal(got.length, clean.length, `a vertex repeated at ${where} changed the bump count`);
    for (let i = 0; i < clean.length; i++) {
      assert.ok(Math.abs(clean[i].x - got[i].x) < 1e-9 && Math.abs(clean[i].y - got[i].y) < 1e-9,
        `a vertex repeated at ${where} moved point ${i}`);
    }
  }

  // ⚠ and the case the filter is really for: an OPEN path ending in a repeat
  const open = cloudPolyline([square[0], square[1], square[2], square[3], square[3]], false, r, 1);
  assert.ok(open.length > 0, "the open path drew nothing");
  assert.ok(open.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)),
    `${open.filter((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y)).length} point(s) of an open path ending in a repeated vertex are not finite`);
});

test("⚠⚠ the fixture has FIVE cloud-bordered annotations — the fifth hides in a Form XObject", { skip: NO_BB }, async () => {
  /**
   * ⚠⚠ `cloudRevu.test.ts` measures four, and both of its non-vacuity guards
   * are `>= 4`, so neither can report the one it is missing. This is the same
   * hole in the other direction that this codebase's house rules name: **a
   * guard that only checks "at least" cannot see a sample it never collected.**
   *
   * Pinned as EXACTLY five: a sixth cloud reaching the fixture store must fail
   * here and be looked at, because every number in this file is a measurement
   * of these five and of nothing else.
   */
  const cs = await revuClouds(BB_TEST);
  assert.equal(cs.length, 5, `expected the fixture's five cloud-bordered annotations, found ${cs.length}`);
  // ⚠ And the fifth must really be the nested one — otherwise this test passes
  // on five ordinary clouds and the XObject path is unexercised again.
  const nested = cs.filter((c) => c.subj.includes("Architect"));
  assert.equal(nested.length, 1, "the Form-XObject cloud ('Architect') is no longer being found");
  assert.ok(nested[0].ops.filter((o) => o.op === "c").length > 40,
    "the nested cloud yielded no curve operators — streamOps stopped following the Do");
});

test("⚠⚠ the DETECTOR reads a band whose apexes are known by CONSTRUCTION — ours", { skip: NO_BB }, async () => {
  /**
   * ⚠⚠ **This is the test that makes every Revu number below meaningful.** A
   * detector tuned until it agrees with Revu proves nothing; this one is handed
   * OUR band, drawn on Revu's own polygons, where the answer is not a
   * measurement at all — `cloudPolyline` puts apex `j` at `j · perimeter / n`,
   * and that arithmetic is re-derived here rather than imported, so it can
   * disagree with the implementation.
   *
   * ⚠⚠ **It checks WHERE each apex is, not how many landed on each edge.** The
   * per-edge histogram was the first version and it is brittle for a reason
   * worth keeping: an apex sitting exactly ON a vertex is equidistant from the
   * two edges meeting there, so which one it counts toward is a tie broken by
   * whichever edge the projection happens to test first — a fact about the
   * measuring tool, not about the cloud. Comparing arc-length positions is
   * strictly stronger AND has no tie: it pins all n apexes to 0.05 pt instead of
   * pinning n buckets.
   */
  const r = cloudRadius(undefined);
  for (const c of await revuClouds(BB_TEST)) {
    const perim = sum(edgeLens(c.verts));
    const n = Math.max(1, Math.round(perim / (2 * r)));
    const step = perim / n;
    const line = cloudPolyline(c.verts.map(([x, y]) => ({ x, y })), true, r, 1);
    const got = bumpApexes(c.verts, line.map((p) => [p.x, p.y]));
    assert.equal(got.length, n, `p${c.page}#${c.idx}: read ${got.length} apexes from a band built with ${n}`);
    const want = Array.from({ length: n }, (_, j) => j * step);
    for (const s of got.map((a) => a.s).sort((a, b) => a - b).map((v, j) => Math.abs(v - want[j]))) {
      assert.ok(s < 0.05, `p${c.page}#${c.idx}: an apex is ${s.toFixed(3)}pt from where it was constructed`);
    }
  }
});

test("⚠⚠ the detector's answer does NOT move with the detector's own knobs", { skip: NO_BB }, async () => {
  /**
   * ⚠ The one-stage version failed exactly here — 18 / 17 / 16 on one cloud as
   * the prominence gate moved. A count that depends on a number typed above it
   * is an impression with a decimal point.
   *
   * ⚠ `tol` is swept only up to 1.0: at 2.0 the 1.41 pt gap between the corner
   * artefact and a real apex is inside the tolerance and the artefact returns.
   * That is the detector working as described, not a failure — and it is why
   * `tol` is documented with the gap it has to stay under.
   */
  const cs = await revuClouds(BB_TEST);
  const baseline = cs.map((c) => apexesOf(c).length);
  assert.deepEqual(baseline, [19, 16, 17, 23, 16], "the pinned per-cloud bump counts moved");
  for (const prom of [0.25, 0.5, 1, 2, 3]) {
    for (const tol of [0.2, 0.5, 1]) {
      for (const steps of [8, 24, 64]) {
        const got = cs.map((c) => bumpApexes(c.verts, flatten(c.ops, steps), { prom, tol }).length);
        assert.deepEqual(got, baseline,
          `prom=${prom} tol=${tol} steps=${steps} gave [${got}], not [${baseline}]`);
      }
    }
  }
});

test("⚠⚠ the count does not depend on WHERE Revu started the path", { skip: NO_BB }, async () => {
  /**
   * ⚠⚠ **This test exists because a mutation found nothing.** Deleting the
   * detector's seam rotation left every other test in this file green, which
   * makes that line indistinguishable from a comment — the *"a check that
   * cannot fail reads as coverage"* rule, arriving as unexercised code instead
   * of an unexercised assertion.
   *
   * The reason it survived is that all five of Revu's paths begin mid-bump. So
   * this starts the scan where they do not: at each apex in turn, which is the
   * one position that splits a bump across both ends of a linear scan.
   *
   * ⚠ Rotating the sample array is not the same as re-authoring the path — for
   * page 4's unclosed cloud it moves the 3.25 pt gap into the middle of the
   * scan. That is the harsher case, not a softer one, and the count still holds.
   */
  for (const c of await revuClouds(BB_TEST)) {
    const pts = flatten(c.ops, FLATTEN_STEPS);
    const want = bumpApexes(c.verts, pts).length;
    const d = pts.map((p) => projectOnPolygon(c.verts, p).d);
    // every apex, plus a spread of arbitrary offsets — the apexes are the case
    // that matters, the offsets are there so this is not three special points.
    const starts = new Set<number>();
    for (const e of extrema(d, 2)) if (e.kind === "max") starts.add(e.i);
    for (let k = 1; k < 8; k++) starts.add(Math.floor((k * pts.length) / 8));
    for (const g of starts) {
      const rot = pts.slice(g).concat(pts.slice(0, g));
      assert.equal(bumpApexes(c.verts, rot).length, want,
        `p${c.page}#${c.idx}: starting the scan at sample ${g} changed the count`);
    }
  }
});

test("⚠⚠ a SECOND, independent count from the operator stream agrees on all five", { skip: NO_BB }, async () => {
  /**
   * Not `c / 3` — that is the count that produced 19.67. This one takes each
   * `c` ENDPOINT, measures its distance to the polygon, and counts the local
   * minima of that sequence: a bump boundary is a boundary whether or not the
   * bump either side spent three operators or four.
   *
   * ⚠ It shares the projection with the geometric detector and nothing else —
   * no flattening, no prominence, no height gate. Two instruments that fail
   * differently agreeing on five clouds is the evidence; one instrument swept
   * across its own settings is not.
   */
  for (const c of await revuClouds(BB_TEST)) {
    const ends = c.ops.filter((o) => o.op === "c").map((o) => [o.a[4], o.a[5]] as [number, number]);
    const d = ends.map((p) => projectOnPolygon(c.verts, p).d);
    let cusps = 0;
    for (let i = 0; i < d.length; i++) {
      const a = d[(i - 1 + d.length) % d.length], b = d[i], z = d[(i + 1) % d.length];
      if (b < a && b < z) cusps++;
    }
    assert.equal(cusps, apexesOf(c).length,
      `p${c.page}#${c.idx}: operator-stream boundaries ${cusps}, geometric apexes ${apexesOf(c).length}`);
  }
});

/* ── what the instrument then says ────────────────────────────────────────── */

/**
 * ⚠⚠ **REVU FITS THE PERIMETER. WE FIT EACH EDGE.** That, and not the peak, is
 * the phase drift seen when the two are overlaid.
 *
 * ⚠⚠ **AND THE SECOND HALF OF THAT SENTENCE — "the count is `round(perimeter /
 * 14.6)`, five of five, exactly" — WAS AN ARTEFACT OF THIS FIXTURE.** Six more
 * clouds were authored in Revu 20 the same day, across a range of vertex angles
 * (`BB_clouds.pdf`), and the rule breaks on two of them. The FIT is confirmed
 * and strengthened; the NOMINAL is not 14.6. See `cloudNominal.test.ts`.
 *
 * ⚠ These five are all convex, all of a similar size, and their counts each
 * permit a wide band of nominals — so 14.6 sat inside all five and looked
 * settled. *A sample that cannot separate two hypotheses will agree with
 * whichever one you brought.*
 *
 * Measured on all five clouds:
 *
 * ```
 *   cloud                perim    bumps   round(perim/14.6)   drawn pitch
 *   Revision Callout    272.90      19            19            14.363
 *   Architect           235.82      16            16            14.739
 *   Cloud+ p3           250.87      17            17            14.757
 *   Cloud p4            333.97      23            23            14.520
 *   Cloud+ p4           235.64      16            16            14.727
 * ```
 *
 * Five of five, exactly. And the apexes are spaced uniformly around the WHOLE
 * closed perimeter — circular tightness ≥ 0.9998 against a single pitch — with
 * **an apex sitting on vertex 0** (offset −0.06 … +0.08 pt), rather than the
 * phase resetting at each vertex the way ours does.
 */
test("⚠ on THIS fixture the count is round(perimeter / 14.6) — and that is not the rule", { skip: NO_BB }, async () => {
  /**
   * ⚠⚠ **KEPT AS A RECORD OF HOW THIS FIXTURE BEHAVES, NOT AS REVU'S RULE.**
   * The title used to read *"Revu's bump count is round(PERIMETER / pitch)"* and
   * it was wrong in the second half: `BB_clouds.pdf` has clouds where the same
   * expression is off by one in both directions. `cloudNominal.test.ts` carries
   * what the wider sample actually says.
   */
  const cs = await revuClouds(BB_TEST);
  for (const c of cs) {
    const perim = sum(edgeLens(c.verts));
    const n = apexesOf(c).length;
    assert.equal(n, Math.max(1, Math.round(perim / REVU_CLOUD_PITCH)),
      `p${c.page}#${c.idx}: ${n} bumps on a ${perim.toFixed(2)}pt perimeter`);
  }
  /**
   * ⚠ Non-vacuity, and it is not decoration: on a shape whose perimeter happens
   * to divide evenly, per-edge and per-perimeter fitting give the same answer
   * and this test would pass against either. At least one cloud must be a case
   * where our own per-edge rule DISAGREES, or nothing here is being tested.
   */
  const r = cloudRadius(undefined);
  const disagree = cs.filter((c) =>
    sum(edgeLens(c.verts).map((x) => Math.max(1, Math.round(x / (2 * r))))) !== apexesOf(c).length);
  assert.ok(disagree.length >= 1, "no cloud where per-edge and per-perimeter differ — this comparison is vacuous");
});

test("⚠ `ceil` is excluded ON THIS FIXTURE — the two rules permit disjoint nominals", { skip: NO_BB }, async () => {
  /**
   * ⚠⚠ **The counts alone cannot name the nominal; they can only bracket it, and
   * that is enough.** For `n = round(perim / P)` to hold on all five clouds,
   * `P` must lie in **14.335 … 14.751**. For `n = ceil(perim / P)`, `P` must lie
   * in **14.757 … 15.161**. The two windows do not overlap, so one nominal
   * cannot satisfy both rules — and the shipped nominal, 14.6, measured
   * independently from the DRAWN pitch in `cloudRevu.test.ts`, is inside the
   * first and outside the second.
   *
   * ⚠ What this does NOT say: that Revu rounds. A Revu that used `ceil` with a
   * nominal near 14.9 would produce these same five counts. Separating those
   * needs clouds authored at chosen perimeters on the reference VM, and it is
   * recorded as not done. It does not block the decision below, because both
   * candidates fit the PERIMETER and neither fits per edge.
   */
  const cs = await revuClouds(BB_TEST);
  const roundLo: number[] = [], roundHi: number[] = [], ceilLo: number[] = [], ceilHi: number[] = [];
  for (const c of cs) {
    const perim = sum(edgeLens(c.verts));
    const n = apexesOf(c).length;
    roundLo.push(perim / (n + 0.5)); roundHi.push(perim / (n - 0.5));
    ceilLo.push(perim / n); ceilHi.push(perim / (n - 1));
  }
  const rLo = Math.max(...roundLo), rHi = Math.min(...roundHi);
  const cLo = Math.max(...ceilLo), cHi = Math.min(...ceilHi);
  assert.ok(rLo < rHi && cLo < cHi, "one of the two windows is empty — the bracketing is degenerate");
  assert.ok(rHi <= cLo, `the windows overlap (${rHi.toFixed(3)} vs ${cLo.toFixed(3)}) — the rules are no longer separable`);
  assert.ok(REVU_CLOUD_PITCH >= rLo && REVU_CLOUD_PITCH <= rHi,
    `the shipped nominal ${REVU_CLOUD_PITCH} is outside the round window ${rLo.toFixed(3)}–${rHi.toFixed(3)}`);
  assert.ok(REVU_CLOUD_PITCH < cLo || REVU_CLOUD_PITCH > cHi,
    `the shipped nominal ${REVU_CLOUD_PITCH} also satisfies ceil — this test proves nothing`);
});

test("⚠⚠ Revu's apexes run at ONE pitch around the whole perimeter, anchored on vertex 0", { skip: NO_BB }, async () => {
  /**
   * The structural claim, stated so it can fail. If Revu reset the phase at each
   * vertex the way we do, apex spacing would break at every corner and the
   * circular fit would come apart.
   *
   * ⚠ Apexes whose projection lands exactly ON a vertex are dropped from the
   * anchor fit. At a convex corner an entire wedge of the plane projects to the
   * vertex, so such an apex reports `s = 0` wherever it actually sits and would
   * manufacture the anchor this test is checking for. The remaining 14–22 per
   * cloud carry it on their own.
   */
  for (const c of await revuClouds(BB_TEST)) {
    const L = edgeLens(c.verts);
    const perim = sum(L);
    const ap = apexesOf(c);
    const pitch = perim / ap.length;
    const vs: number[] = [];
    L.reduce((acc, x) => { vs.push(acc); return acc + x; }, 0);
    const clean = ap.filter((a) => vs.every((v) => Math.min(Math.abs(a.s - v), perim - Math.abs(a.s - v)) > 1e-6));
    assert.ok(clean.length >= ap.length - 2, `p${c.page}#${c.idx}: too many apexes sit on a vertex to fit a phase`);
    let sx = 0, sy = 0;
    for (const a of clean) { const t = (2 * Math.PI * a.s) / pitch; sx += Math.cos(t); sy += Math.sin(t); }
    const tightness = Math.hypot(sx, sy) / clean.length;
    let off = ((Math.atan2(sy, sx) / (2 * Math.PI)) * pitch + pitch) % pitch;
    if (off > pitch / 2) off -= pitch;
    assert.ok(tightness > 0.999,
      `p${c.page}#${c.idx}: apex spacing is not one uniform pitch (tightness ${tightness.toFixed(4)})`);
    assert.ok(Math.abs(off) < 0.2,
      `p${c.page}#${c.idx}: the band is not anchored on vertex 0 (offset ${off.toFixed(3)}pt)`);
  }
});

test("✅ CLOSED — our bumps land where Revu's do, on all 18 edges", { skip: NO_BB }, async () => {
  /**
   * ⚠⚠ **The gap this file was written to measure, closed on the owner's call
   * 2026-08-20.** It was **9 of 18 edges** while `cloudPolyline` fitted each
   * edge and reset the phase at every vertex; it is 0 now that it fits the whole
   * perimeter and anchors an apex on vertex 0.
   *
   * ⚠ The old figure was recorded as 9 of **14** in `cloudRevu.test.ts` — same
   * ratio, four clouds, because the fifth was invisible to that scan.
   *
   * ⚠⚠ **BOTH SIDES ARE MEASURED HERE, by the same detector, every run.** Revu's
   * per-edge column is not a rule of Revu's — it is where a uniformly-pitched
   * band's apexes happen to fall relative to the vertices. Asserting our
   * arithmetic against a number typed above it would prove only that someone
   * typed it correctly once.
   */
  const r = cloudRadius(undefined);
  let edges = 0, differ = 0, totalsDiffer = 0;
  for (const c of await revuClouds(BB_TEST)) {
    const revu = new Array(c.verts.length).fill(0);
    for (const a of apexesOf(c)) revu[a.edge]++;
    const line = cloudPolyline(c.verts.map(([x, y]) => ({ x, y })), true, r, 1);
    const ours = new Array(c.verts.length).fill(0);
    for (const a of bumpApexes(c.verts, line.map((p) => [p.x, p.y]))) ours[a.edge]++;
    for (let k = 0; k < ours.length; k++) { edges++; if (ours[k] !== revu[k]) differ++; }
    if (sum(ours) !== sum(revu)) totalsDiffer++;
  }
  assert.equal(edges, 18, `expected 18 edges across the five clouds, counted ${edges}`);
  assert.equal(differ, 0, `${differ} of ${edges} edges no longer carry Revu's bump count`);
  assert.equal(totalsDiffer, 0, `${totalsDiffer} clouds no longer carry Revu's bump total`);
});

test("⚠ the OPEN path fits the whole path too — and NOTHING measured says it should", () => {
  /**
   * ⚠⚠ **THIS PINS AN INFERENCE, AND SAYS SO IN ITS OWN TITLE.** All five Revu
   * samples are closed `/Polygon`s. There is no Revu evidence anywhere for what
   * a polyline cloud does, so the open branch fits the whole path length for
   * consistency with the closed one — the "resets at every vertex" defect is
   * identical in kind — and not because anything was measured.
   *
   * ⚠ It is pinned anyway: an unmeasured behaviour that also has no test is one
   * nobody can tell from a bug. What it must NOT read as is parity.
   *
   * ⚠ **Two segments of 50 units, deliberately near-straight.** The fixture's
   * own polygons are the wrong instrument here: an open band bulges to one fixed
   * side, so at a corner turning INTO that side the offset converges and those
   * bumps overlap each other — real offset behaviour, and it hides an apex from
   * any height-based count. A gentle turn has no overlap, so the count is the
   * only thing being measured. ⚠ Found by an earlier version of this test
   * reading 11 bumps where 13 were drawn.
   *
   * Per-edge would give `round(50/14.6) × 2 = 6`; the whole path gives
   * `round(100/14.6) = 7`. ⚠ No fixture — this runs in a clone.
   */
  const r = cloudRadius(undefined);
  const a = 6 * (Math.PI / 180); // 6° off straight: a corner, with no overlap
  const pts = [
    { x: 0, y: 0 },
    { x: 50, y: 0 },
    { x: 50 + 50 * Math.cos(a), y: 50 * Math.sin(a) },
  ];
  const perEdge = 2 * Math.max(1, Math.round(50 / (2 * r)));
  const whole = Math.max(1, Math.round((50 + 50) / (2 * r)));
  assert.notEqual(perEdge, whole, "the two rules agree on this path — the test is vacuous");

  const peak = cloudStandoff(r) + r;
  const band = cloudPolyline(pts, false, r, 1);
  let bumps = 0;
  let above = false;
  for (const q of band) {
    let best = Infinity;
    for (let k = 0; k + 1 < pts.length; k++) {
      const A = pts[k], B = pts[k + 1];
      const dx = B.x - A.x, dy = B.y - A.y, L2 = dx * dx + dy * dy;
      const u = L2 ? Math.max(0, Math.min(1, ((q.x - A.x) * dx + (q.y - A.y) * dy) / L2)) : 0;
      best = Math.min(best, Math.hypot(q.x - (A.x + u * dx), q.y - (A.y + u * dy)));
    }
    if (!above && best > peak * 0.9) { bumps++; above = true; }
    else if (above && best < peak * 0.9) above = false;
  }
  assert.equal(bumps, whole, `the open path drew ${bumps} bumps: whole-path says ${whole}, per-edge ${perEdge}`);
});

test("⚠⚠ the fifth cloud CONFIRMS the four closed numbers — nothing already decided moves", { skip: NO_BB }, async () => {
  /**
   * ⚠⚠ **A measurement made on four of five samples is not wrong; it is
   * unverified.** `cloudRevu.test.ts` closed the pitch, the standoff, the peak
   * and the amplitude without ever seeing the "Architect" cloud. This checks the
   * one that was missed against the ranges those decisions were made from, so a
   * reader knows whether the fifth would have changed any of them.
   *
   * It would not: pitch 14.739 inside 14.6 ± 0.6, cusp 1.89 inside 1.1–2.0, peak
   * 8.84 inside 8.4–9.1. ⚠ That is luck. Had it disagreed, three closed
   * decisions would have rested on a sample that excluded the disagreeing case.
   */
  const c = (await revuClouds(BB_TEST)).find((x) => x.subj.includes("Architect"));
  assert.ok(c, "the Form-XObject cloud is no longer in the fixture");
  const perim = sum(edgeLens(c.verts));
  const ap = apexesOf(c);
  const pitch = perim / ap.length;
  assert.ok(Math.abs(pitch - REVU_CLOUD_PITCH) <= 0.6,
    `the fifth cloud's pitch ${pitch.toFixed(3)} is outside 14.6 ± 0.6 — the closed pitch decision excluded it`);
  const d = flatten(c.ops, FLATTEN_STEPS).map((p) => projectOnPolygon(c.verts, p).d);
  const peak = Math.max(...d), cusp = Math.min(...d);
  assert.ok(cusp >= 1.1 && cusp <= 2.0, `the fifth cloud's cusp ${cusp.toFixed(2)}pt is outside the closed 1.1–2.0`);
  assert.ok(peak >= 8.4 && peak <= 9.1, `the fifth cloud's peak ${peak.toFixed(2)}pt is outside the closed 8.4–9.1`);
});
