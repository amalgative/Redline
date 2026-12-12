import type { Point } from "../scene/markup";

/**
 * The polyline that traces a revision cloud around `pts`: walk the path in
 * ~2r steps and emit an outward scalloped semicircle per step.
 *
 * Shared by the canvas renderer (screen space, y-DOWN) and the PDF exporter
 * (canonical space, y-UP) so a saved file can't drift from what was on screen.
 * The maths is space-agnostic with one exception: for an OPEN path the bumps
 * bulge to the left of travel, which mirrors between the two y conventions —
 * pass `side: -1` from a y-up caller to get the same visual side. Closed paths
 * bulge away from the centroid, which is orientation-independent.
 *
 * `r` is the nominal bump radius in the caller's own units (screen px on
 * canvas, canonical points on export).
 *
 * ⚠⚠ **THE FIT IS OVER THE WHOLE PATH, NOT EDGE BY EDGE — this is Revu's rule,
 * measured.** `render/cloudBumpCount.test.ts` locates every bump apex
 * geometrically and finds them running at ONE pitch around the entire closed
 * perimeter (circular tightness ≥ 0.9998), anchored with an apex on vertex 0. A
 * bump that reaches a vertex simply carries on around it.
 *
 * ⚠⚠ **THE NOMINAL BELOW IS NOT REVU'S, AND THIS IS THE HONEST NUMBER.** The
 * fit was closed on `BB_test.pdf`'s five clouds, where `round(perimeter / 14.6)`
 * matched all five — but those five are all convex, all a similar size, and each
 * one permits a wide band of nominals, so 14.6 sat inside all five by luck of
 * the sample. Six more clouds authored in Revu 20 across a range of vertex
 * angles (`BB_clouds.pdf`) bracket the nominal to **14.335 … 14.407**, and 14.6
 * is outside it. At 14.6 the rule is 8 of 11; at 14.37 it is 10 of 11.
 *
 * ⚠ **Not changed here — moving `REVU_CLOUD_PITCH` redraws every cloud in every
 * existing document for the fifth time**, and that is the owner's call, not a
 * session's. `render/cloudNominal.test.ts` holds the measurement so the decision
 * can be taken from a number.
 *
 * ⚠ This function used to fit `round(len / 2r)` bumps to EACH EDGE and reset the
 * phase at every vertex. The aggregate pitch matched and the per-cloud total was
 * right on four of five, so every guard stayed green — but 9 of 18 edges carried
 * a different bump count, and that was the phase drift visible whenever one of
 * our clouds was overlaid on a Revu one.
 *
 * ⚠⚠ **Adopted 2026-08-20 on the owner's call, and it REDRAWS EVERY REVISION
 * CLOUD IN EVERY EXISTING DOCUMENT** — the same cost the pitch, the standoff and
 * the peak each carried, and the fourth time that cost has been accepted
 * deliberately rather than incurred by accident.
 *
 * ⚠ **The OPEN-path case is an inference, not a measurement.** All five Revu
 * samples are closed `/Polygon`s, so there is no evidence at all for what Revu
 * does with a polyline cloud. Fitting the whole path length is applied there for
 * consistency — the "resets at every vertex" defect is identical in kind — and
 * is named as a rig target in `REVU_INTEROP.md`. ⚠ An open path anchors its
 * first apex at half a step in, not at the start: a bump centred on the first
 * point would spill half of itself off the end, which a closed path has nowhere
 * to do.
 */
export function cloudPolyline(pts: Point[], closed: boolean, r: number, side: 1 | -1 = 1): Point[] {
  if (pts.length < 2) return [];
  const path = closed ? [...pts, pts[0]] : pts;
  let cx = 0;
  let cy = 0;
  if (closed) {
    for (const p of pts) {
      cx += p.x;
      cy += p.y;
    }
    cx /= pts.length;
    cy /= pts.length;
  }
  /**
   * The path as segments with their own outward normal and their start position
   * in PATH arc-length.
   *
   * ⚠ Degenerate segments are dropped HERE rather than skipped in the drawing
   * loop, so arc-length is measured along exactly the segments the bumps are
   * later placed on. ⚠ **The narrower reason it is load-bearing:** `at()` falls
   * back to the LAST segment for a position at the very end of the path, and
   * that fallback is not covered by its `t < seg.at + seg.len` test — so an OPEN
   * path whose final two points coincide would land on a segment whose `ux` is
   * `0 / 0` and emit a `NaN` point. `cloudBumpCount.test.ts` holds both cases,
   * and the note there records that an earlier version of THIS comment claimed
   * a phase shift that cannot happen.
   */
  type Seg = { x: number; y: number; ux: number; uy: number; nx: number; ny: number; len: number; at: number };
  const segs: Seg[] = [];
  let total = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const A = path[i];
    const B = path[i + 1];
    const dx = B.x - A.x;
    const dy = B.y - A.y;
    const len = Math.hypot(dx, dy);
    if (len < 0.5) continue;
    const ux = dx / len;
    const uy = dy / len;
    let nx = -uy * (closed ? 1 : side);
    let ny = ux * (closed ? 1 : side);
    if (closed) {
      // Outward is away from the centroid, decided at this segment's OWN
      // midpoint — the normal is constant along a segment, so this is one test
      // per edge rather than one per bump.
      const mx = A.x + dx / 2 - cx;
      const my = A.y + dy / 2 - cy;
      if (nx * mx + ny * my < 0) {
        nx = -nx;
        ny = -ny;
      }
    }
    segs.push({ x: A.x, y: A.y, ux, uy, nx, ny, len, at: total });
    total += len;
  }
  if (!segs.length) return [];

  const n = Math.max(1, Math.round(total / (r * 2)));
  const step = total / n;
  const standoff = cloudStandoff(r);

  /**
   * ⚠⚠ **THE BUMP IS DRAWN IN UNROLLED SPACE — (distance ALONG the path,
   * height ABOVE it) — and mapped back point by point.** That is what lets a
   * bump cross a vertex: the arc simply changes which segment's normal it is
   * lifted from, and comes out bent around the corner.
   *
   * ⚠ For a bump that lies entirely within one segment this is arithmetically
   * the same construction as before — an arc of radius `r` centred on the
   * path point at the apex, lifted by `standoff`, spanning `2r` of path. Only
   * the placement changed. The corner case is the new behaviour, and it is the
   * one Revu's own streams show: its apex height is constant to **0.002 pt**
   * within a cloud INCLUDING on bumps that straddle a vertex, which a rigid arc
   * translated along one edge's normal cannot produce.
   *
   * ⚠ The `2r` span against a `step` pitch means adjacent scallops gap or
   * overlap slightly. Revu has the same property (its per-edge step measures
   * 12.05–15.37 against the same nominal 14.6) — see `cloudRevu.test.ts`.
   */
  const norm = (s: number) => (closed ? ((s % total) + total) % total : Math.max(0, Math.min(total, s)));
  const segOf = (t: number) => {
    for (let i = 0; i < segs.length; i++) if (t < segs[i].at + segs[i].len) return i;
    return segs.length - 1;
  };
  const at = (t: number, h: number, i: number): Point => {
    const g = segs[i];
    const d = Math.max(0, Math.min(g.len, t - g.at));
    return { x: g.x + g.ux * d + g.nx * h, y: g.y + g.uy * d + g.ny * h };
  };

  /**
   * ⚠⚠ **THE ROUNDED CORNER, AND RENDERING IS THE ONLY THING THAT FOUND IT
   * MISSING.** Lifting each sample along its OWN segment's normal is right in
   * the middle of an edge and wrong at a vertex: the normal turns by the
   * exterior angle in no distance at all, so two consecutive samples either side
   * of a corner land far apart and the band **folds into a spike**. On the
   * fixture's 20.6° needle vertex that produced a zigzag where Revu draws a
   * smooth, almost circular bump — every test in the suite green, found by
   * rasterising the round trip and overlaying it on Revu's own page.
   *
   * The offset of a polygon is not the polygon's points lifted; at a convex
   * vertex it carries a circular ARC of radius `h` sweeping the exterior angle.
   * So when a bump crosses a vertex, the normal is swept rather than switched.
   *
   * ⚠ The sweep consumes no arc-length, so it cannot move any bump's placement
   * — the count and the phase measured off Revu are untouched by it. And `h` is
   * constant across the sweep, so it adds no apex and no cusp: the band's
   * distance from the polygon through a corner is exactly the `h` it arrived
   * with.
   *
   * ⚠ **Only where the corner is CONVEX to the band.** At a reflex vertex the
   * two offsets converge instead of diverging and there is no wedge to fill —
   * inserting one there would loop the band back on itself. `turn * handed < 0`
   * is that test: `turn` is the sign of the path's turn, `handed` the fixed side
   * the normal sits on, and they disagree exactly when the band is on the
   * OUTSIDE of the turn.
   */
  const wedge = (out: Point[], before: number, after: number, h: number) => {
    const A = segs[before];
    const B = segs[after];
    const turn = A.ux * B.uy - A.uy * B.ux;
    const handed = A.ux * A.ny - A.uy * A.nx;
    if (turn * handed >= 0) return;
    const d = Math.atan2(A.nx * B.ny - A.ny * B.nx, A.nx * B.nx + A.ny * B.ny);
    if (Math.abs(d) < 1e-6) return;
    // ⚠ 15° a step, so a 159° needle gets eleven and a 90° corner six. The
    // sweep is a real arc, not a chamfer — one segment across it would read as
    // a cut corner at any zoom that matters.
    const steps = Math.max(1, Math.ceil(Math.abs(d) / (Math.PI / 12)));
    for (let q = 0; q <= steps; q++) {
      const a = d * (q / steps);
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      out.push({ x: B.x + (A.nx * cos - A.ny * sin) * h, y: B.y + (A.nx * sin + A.ny * cos) * h });
    }
  };

  const out: Point[] = [];
  const SEG = 8;
  for (let j = 0; j < n; j++) {
    /**
     * ⚠⚠ **A CLOSED PATH ANCHORS AN APEX ON VERTEX 0.** Measured on all five of
     * Revu's clouds: the phase offset from the first vertex is −0.06 … +0.08 pt.
     * An open path cannot — half of that first bump would hang off the end — so
     * it centres its first apex half a step in, which is what the per-edge
     * version did on every edge.
     */
    const apex = closed ? j * step : (j + 0.5) * step;
    let prevT = -1;
    let prevI = -1;
    let prevH = 0;
    for (let k = 0; k <= SEG; k++) {
      // φ sweeps π → 0, so the arc runs FORWARD along the path and its height
      // is `standoff + r·sin φ` — never below the standoff, so the bump always
      // bulges outward without needing a direction test.
      const phi = Math.PI * (1 - k / SEG);
      const t = norm(apex + r * Math.cos(phi));
      const h = standoff + r * Math.sin(phi);
      const i = segOf(t);
      if (prevI >= 0 && i !== prevI) {
        // Forward distance travelled since the last sample, and the vertices
        // passed on the way — more than one when a segment is shorter than the
        // sample spacing, which is why this walks rather than assuming one.
        const span = closed ? ((t - prevT + total) % total) || total : t - prevT;
        let w = prevI;
        while (w !== i) {
          const nxt = (w + 1) % segs.length;
          const gap = closed ? ((segs[nxt].at - prevT + total) % total) : segs[nxt].at - prevT;
          wedge(out, w, nxt, span > 0 ? prevH + ((h - prevH) * gap) / span : h);
          w = nxt;
        }
      }
      out.push(at(t, h, i));
      prevT = t;
      prevI = i;
      prevH = h;
    }
  }
  return out;
}

/**
 * Revu's revision-cloud bump PITCH, in canonical points.
 *
 * ⚠⚠ MEASURED FROM REVU'S OWN APPEARANCE STREAMS, not chosen:
 * `render/cloudRevu.test.ts` reads every cloud-bordered annotation in
 * `BB_test.pdf` and takes the endpoint[k]→endpoint[k+3] cycle. The
 * fixture's clouds sit between 14.52 and 14.73 pt — Revu fits a whole number of
 * bumps to each segment, so the pitch stretches slightly per segment.
 */
export const REVU_CLOUD_PITCH = 14.37;

/**
 * Bump radius for a markup's cloud outline in canonical points (no zoom).
 *
 * ⚠ A bump spans `pitch = 2r`. This was `max(4, 8 × dashScale)` — a 16 pt pitch,
 * consistently ~10% wider than Revu's, recorded as a decision until the owner
 * asked for parity. The floor moved with the nominal (both scaled by 7.3/8) so
 * that it still engages at the same `dashScale` it always did; changing only the
 * nominal would have quietly moved that threshold too.
 */
/**
 * How far the scalloped band stands OFF the polygon it clouds, for a bump of
 * radius `r`.
 *
 * ⚠⚠ MEASURED, then closed on the owner's call. Revu's cusps sit **1.18–1.89 pt**
 * outside the vertex polygon and its peaks **8.62–8.86**; ours sat at 0 and
 * 7.30. Taking the mean cusp against our 7.3 pt radius gives **≈0.2 r**, and
 * `render/cloudRevu.test.ts` holds the measurement.
 *
 * ⚠ **PROPORTIONAL TO `r`, AND THAT PART IS INFERRED — Revu gave one sample.**
 * The fixture's clouds are all at the default scale, so the measurement cannot
 * say whether Revu's standoff is a constant or scales with the bump. Made
 * proportional so the cloud stays the same SHAPE under `dashScale`: a constant
 * would swallow a quarter-scale cloud (radius 3.65) and vanish on a double one.
 * If a differently-scaled Revu cloud ever reaches the fixture store, this is the
 * assumption to check first.
 */
export function cloudStandoff(r: number): number {
  return r * 0.2;
}

export function cloudRadius(dashScale: number | undefined): number {
  const nominal = REVU_CLOUD_PITCH / 2;
  return Math.max(nominal / 2, nominal * (dashScale ?? 1));
}
