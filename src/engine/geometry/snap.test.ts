import { test } from "node:test";
import assert from "node:assert/strict";
import { guideLinesOf, snapPoint, snapPointsOf, snapTranslation, type SnapConfig, type SnapKind } from "./snap.ts";
import { markupBounds, type Markup, type Point } from "../scene/markup.ts";

/**
 * Snapping — **swept, not enumerated.**
 *
 * ## Why this file exists
 *
 * `snap.ts` is 230 lines of geometry that silently MOVES THE USER'S POINTS, it
 * is reached from two live `Viewport` call sites, and it shipped with no test at
 * all — the largest untested surface in the repo. Its failure mode is the worst
 * kind: a wrong snap does not throw, it produces a plausible coordinate, and the
 * markup is a few points from where the user aimed. Nothing else can catch that.
 *
 * ## The oracles, and why each is a sweep
 *
 * ⚠⚠ **Scale invariance is the headline.** Snapping is expressed in canonical
 * points and the caller divides a SCREEN-pixel tolerance by the live zoom
 * (`snap.ts`'s header: "expressed in SCREEN pixels and converted to canonical units by the
 * caller's zoom"; `Viewport.tsx`: `b.snapTolerance / scale`). The "screen pixels vs canonical points"
 * confusion has been **hand-caught five times in this repo** and has its own
 * standing oracle in `render/zoomInvariance.test.ts`. So: scale every input by
 * `k` and every output must scale by `k` EXACTLY. A list of expected
 * coordinates cannot ask that question; this asks it of the whole module at
 * once.
 *
 * ⚠ **Translation invariance separates the two families.** Markup and content
 * snapping must be translation-invariant — the geometry moves with the world.
 * Grid snapping must NOT be: the lattice is absolute, anchored at the origin.
 * Asserting both directions pins a distinction that is easy to break by
 * "simplifying" the grid branch, and that no single-case test states.
 *
 * ⚠ **"Never moves further than the tolerance"** is the module's own promise
 * (`snap.ts`'s header: "A snap never silently moves a point far: candidates beyond the
 * tolerance are …"). A sweep can check it over hundreds of configurations; an
 * example can only check it where its author looked.
 */

const base = {
  page: 0,
  layerId: null,
  author: "dev",
  createdAt: Date.UTC(2026, 6, 24, 12, 0, 0),
  subject: "Trade",
  strokeColor: "#ff3b30",
  strokeWidth: 2,
  strokeOpacity: 1,
  fillColor: null,
  fillOpacity: 0.2,
  lineStyle: "solid" as const,
};

/**
 * One markup of every shape `snapPointsOf`'s switch distinguishes, plus two that
 * fall to its `default` box branch.
 *
 * ⚠ The point of the list is COVERAGE OF THE SWITCH, not of the type union: the
 * default arm is where a new markup type lands silently, so it is represented
 * twice on purpose.
 */
const SAMPLES: Markup[] = [
  { ...base, id: "line-1", type: "line", x1: 20, y1: 30, x2: 160, y2: 130 },
  { ...base, id: "arrow-1", type: "arrow", x1: 10, y1: 10, x2: 90, y2: 70 },
  { ...base, id: "poly-1", type: "polyline", points: [{ x: 0, y: 0 }, { x: 40, y: 10 }, { x: 70, y: 55 }] },
  { ...base, id: "pgon-1", type: "polygon", points: [{ x: 5, y: 5 }, { x: 65, y: 5 }, { x: 35, y: 60 }] },
  { ...base, id: "pen-1", type: "pen", points: [{ x: 10, y: 10 }, { x: 40, y: 60 }, { x: 80, y: 20 }] },
  { ...base, id: "ell-1", type: "ellipse", cx: 300, cy: 400, rx: 40, ry: 25, angle: 0 },
  { ...base, id: "count-1", type: "count", x: 40, y: 40, width: 20, height: 20 },
  { ...base, id: "rect-1", type: "rectangle", x: 100, y: 200, width: 120, height: 60 },
  { ...base, id: "note-1", type: "note", x: 250, y: 250, width: 22, height: 22, content: "hi" },
] as Markup[];

const KINDS: readonly SnapKind[] = ["grid", "end", "mid", "center", "corner", "content"];
const cfg = (o: Partial<SnapConfig> = {}): SnapConfig => ({
  grid: false, markup: false, content: false, spacing: 0, tolerance: 10, ...o,
});

/** Scale a markup's geometry by k about the origin — the same map a zoom applies. */
function scaleMarkup(m: Markup, k: number): Markup {
  const s = (v: number) => v * k;
  const o = { ...m } as Record<string, unknown>;
  for (const key of ["x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "rx", "ry", "width", "height"]) {
    if (typeof o[key] === "number") o[key] = s(o[key] as number);
  }
  if (Array.isArray(o.points)) o.points = (o.points as Point[]).map((p) => ({ x: s(p.x), y: s(p.y) }));
  return o as unknown as Markup;
}

const near = (a: number, b: number, msg: string) =>
  assert.ok(Math.abs(a - b) < 1e-9, `${msg}: got ${a}, want ${b}`);

// A deterministic spread of probe points — no Math.random, so a failure repeats.
const PROBES: Point[] = [];
for (let i = 0; i < 40; i++) PROBES.push({ x: (i * 37) % 311, y: (i * 53) % 227 });

test("⚠⚠ SCALE INVARIANCE — snapping at 2× must give exactly 2× the answer", () => {
  // The class hand-caught five times: a constant in SCREEN pixels that should
  // have been canonical points survives every fixed-zoom test and breaks the
  // moment the user zooms.
  for (const k of [0.25, 2, 7.5]) {
    for (const p of PROBES) {
      for (const c of [
        cfg({ markup: true }),
        cfg({ grid: true, spacing: 24 }),
        cfg({ content: true }),
        cfg({ markup: true, grid: true, spacing: 24 }),
      ]) {
        const content = [{ x: 100, y: 100 }, { x: 41, y: 88 }];
        const a = snapPoint(p, c, SAMPLES, content);
        const b = snapPoint(
          { x: p.x * k, y: p.y * k },
          { ...c, spacing: c.spacing * k, tolerance: c.tolerance * k },
          SAMPLES.map((m) => scaleMarkup(m, k)),
          content.map((q) => ({ x: q.x * k, y: q.y * k })),
        );
        assert.equal(b.snapped, a.snapped, `k=${k} at (${p.x},${p.y}) — snapped differs`);
        assert.equal(b.kind, a.kind, `k=${k} at (${p.x},${p.y}) — kind differs`);
        near(b.point.x, a.point.x * k, `k=${k} at (${p.x},${p.y}) x`);
        near(b.point.y, a.point.y * k, `k=${k} at (${p.x},${p.y}) y`);
      }
    }
  }
});

test("⚠ TRANSLATION INVARIANCE holds for markup/content — and must NOT for the grid", () => {
  const [tx, ty] = [13.5, -7.25];
  for (const p of PROBES) {
    const c = cfg({ markup: true, content: true });
    const content = [{ x: 100, y: 100 }];
    const a = snapPoint(p, c, SAMPLES, content);
    const b = snapPoint(
      { x: p.x + tx, y: p.y + ty },
      c,
      SAMPLES.map((m) => scaleMarkup(m, 1)).map((m) => translate(m, tx, ty)),
      content.map((q) => ({ x: q.x + tx, y: q.y + ty })),
    );
    assert.equal(b.snapped, a.snapped, `moving the world must not change WHETHER we snap at (${p.x},${p.y})`);
    if (a.snapped) {
      near(b.point.x, a.point.x + tx, "translated x");
      near(b.point.y, a.point.y + ty, "translated y");
    }
  }
  // ⚠ The grid is anchored at the origin, so translating the point alone MUST
  // change the answer. If this ever passes, the lattice has become relative and
  // "snap to grid" no longer means a fixed lattice.
  const g = cfg({ grid: true, spacing: 20, tolerance: 3 });
  const onLine = snapPoint({ x: 40, y: 40 }, g);
  const offLine = snapPoint({ x: 40 + 10, y: 40 + 10 }, g);
  assert.equal(onLine.snapped, true, "40 is on a 20pt lattice");
  assert.equal(offLine.snapped, false, "50 is 10 from the lattice, outside a 3pt tolerance");
});

function translate(m: Markup, tx: number, ty: number): Markup {
  const o = { ...m } as Record<string, unknown>;
  for (const key of ["x", "x1", "x2", "cx"]) if (typeof o[key] === "number") o[key] = (o[key] as number) + tx;
  for (const key of ["y", "y1", "y2", "cy"]) if (typeof o[key] === "number") o[key] = (o[key] as number) + ty;
  if (Array.isArray(o.points)) o.points = (o.points as Point[]).map((p) => ({ x: p.x + tx, y: p.y + ty }));
  return o as unknown as Markup;
}

test("⚠⚠ a snap NEVER moves a point further than the tolerance — the module's own promise", () => {
  for (const tol of [1, 5, 10, 40]) {
    for (const p of PROBES) {
      const c = cfg({ markup: true, content: true, grid: true, spacing: 17, tolerance: tol });
      const r = snapPoint(p, c, SAMPLES, [{ x: 100, y: 100 }, { x: 250, y: 260 }]);
      if (!r.snapped) continue;
      // ⚠ Per-AXIS for the grid (`snap.ts`: "PER-AXIS, not to the nearest intersection",
      // `hitX` / `hitY` each against `cfg.tolerance`), so the euclidean move can be
      // up to tol on each axis — bound each axis, not the hypotenuse.
      assert.ok(Math.abs(r.point.x - p.x) <= tol + 1e-9, `moved x by ${r.point.x - p.x} > tol ${tol}`);
      assert.ok(Math.abs(r.point.y - p.y) <= tol + 1e-9, `moved y by ${r.point.y - p.y} > tol ${tol}`);
    }
  }
});

test("⚠ the tolerance is a CLOSED disc — exactly at the radius still snaps", () => {
  const target: Markup[] = [{ ...base, id: "t", type: "count", x: 0, y: 0, width: 0, height: 0 } as Markup];
  const c = cfg({ markup: true, tolerance: 10 });
  // `d2 <= tol2` — the boundary is inclusive. Sweeping the boundary is how an
  // off-by-one between `<` and `<=` shows up at all.
  assert.equal(snapPoint({ x: 9.999, y: 0 }, c, target).snapped, true, "inside");
  assert.equal(snapPoint({ x: 10, y: 0 }, c, target).snapped, true, "exactly at the radius must snap");
  assert.equal(snapPoint({ x: 10.001, y: 0 }, c, target).snapped, false, "outside");
});

test("⚠⚠ the NEAREST candidate wins, and the answer does not depend on their order", () => {
  const mk = (id: string, x: number, y: number): Markup =>
    ({ ...base, id, type: "count", x, y, width: 0, height: 0 } as Markup);
  const far = mk("far", 8, 0);
  const nearM = mk("near", 3, 0);
  const c = cfg({ markup: true, tolerance: 10 });
  for (const order of [[far, nearM], [nearM, far]]) {
    const r = snapPoint({ x: 0, y: 0 }, c, order);
    near(r.point.x, 3, `order ${order.map((m) => m.id).join(",")} — the nearer target must win`);
  }
});

test("⚠⚠ markup and content BEAT the grid when both are in range — the documented precedence", () => {
  // `snap.ts`, on the grid: "available almost everywhere so it would otherwise always
  // shadow the more specific target" — a grid hit is nearly always in range, so if it could
  // shadow a markup hit the specific target would be unreachable.
  const target: Markup[] = [{ ...base, id: "t", type: "count", x: 3, y: 3, width: 0, height: 0 } as Markup];
  const c = cfg({ markup: true, grid: true, spacing: 10, tolerance: 8 });
  const r = snapPoint({ x: 1, y: 1 }, c, target);
  assert.equal(r.kind, "center", "expected the markup point (a count offers its centre), not the lattice");
  near(r.point.x, 3, "latched onto the markup");
  // …and with markup snapping off, the same point falls through to the grid.
  assert.equal(snapPoint({ x: 1, y: 1 }, { ...c, markup: false }, target).kind, "grid");
});

test("⚠ the grid latches PER AXIS — near a line without being near a crossing", () => {
  const c = cfg({ grid: true, spacing: 100, tolerance: 5 });
  // x is 2 from a grid line, y is 50 from one: X must snap and Y must not.
  const r = snapPoint({ x: 102, y: 150 }, c);
  assert.equal(r.snapped, true);
  near(r.point.x, 100, "x latched");
  near(r.point.y, 150, "y must be left exactly where it was");
});

test("⚠⚠ every source off = the point back UNTOUCHED, by identity not by value", () => {
  const p = { x: 12.5, y: 77.25 };
  const r = snapPoint(p, cfg(), SAMPLES, [{ x: 12, y: 77 }]);
  assert.equal(r.snapped, false);
  assert.equal(r.kind, null);
  assert.equal(r.point, p, "must return the SAME object — a copy hides an accidental mutation");
});

test("⚠⚠ snapPointsOf SWEEP: every sample yields finite, in-bounds points with declared kinds", () => {
  for (const m of SAMPLES) {
    const pts = snapPointsOf(m);
    assert.ok(pts.length > 0, `${m.id} (${m.type}) offers no snap points at all`);
    const b = markupBounds(m);
    for (const { p, kind } of pts) {
      assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y), `${m.id} yielded a non-finite point`);
      assert.ok(KINDS.includes(kind), `${m.id} yielded kind "${kind}", which is not a SnapKind`);
      // A characteristic point outside the markup's own bounds would drag a
      // snap to somewhere the user cannot see the geometry.
      assert.ok(p.x >= b.minX - 1e-9 && p.x <= b.maxX + 1e-9, `${m.id} point x=${p.x} outside [${b.minX},${b.maxX}]`);
      assert.ok(p.y >= b.minY - 1e-9 && p.y <= b.maxY + 1e-9, `${m.id} point y=${p.y} outside [${b.minY},${b.maxY}]`);
    }
  }
});

test("⚠ snapPointsOf is SCALE-EQUIVARIANT — the same points, moved by k", () => {
  for (const m of SAMPLES) {
    const a = snapPointsOf(m);
    const b = snapPointsOf(scaleMarkup(m, 3));
    assert.equal(b.length, a.length, `${m.id} changed its point COUNT under scale`);
    for (let i = 0; i < a.length; i++) {
      assert.equal(b[i].kind, a[i].kind, `${m.id} point ${i} changed kind under scale`);
      near(b[i].p.x, a[i].p.x * 3, `${m.id} point ${i} x`);
      near(b[i].p.y, a[i].p.y * 3, `${m.id} point ${i} y`);
    }
  }
});

test("⚠⚠ snapTranslation adjusts the DRAG by at most the tolerance, on both axes", () => {
  const movers = [SAMPLES[7]]; // the rectangle
  const targets: Markup[] = [{ ...base, id: "t", type: "count", x: 400, y: 400, width: 0, height: 0 } as Markup];
  for (const tol of [2, 10, 30]) {
    for (const p of PROBES) {
      const c = cfg({ markup: true, grid: true, spacing: 25, tolerance: tol });
      const r = snapTranslation(movers, p.x, p.y, c, targets, []);
      assert.ok(Math.abs(r.dx - p.x) <= tol + 1e-9, `dx corrected by ${r.dx - p.x}, tol ${tol}`);
      assert.ok(Math.abs(r.dy - p.y) <= tol + 1e-9, `dy corrected by ${r.dy - p.y}, tol ${tol}`);
      if (r.kind === null) {
        assert.equal(r.dx, p.x, "no snap must pass the translation through UNCHANGED");
        assert.equal(r.dy, p.y);
        assert.equal(r.at, null);
      }
    }
  }
});

test("⚠⚠ snapTranslation is SCALE INVARIANT too — a drag at 2× corrects by 2×", () => {
  const movers = [SAMPLES[7]];
  const targets: Markup[] = [{ ...base, id: "t", type: "count", x: 210, y: 245, width: 0, height: 0 } as Markup];
  const k = 4;
  for (const p of PROBES) {
    const c = cfg({ markup: true, grid: true, spacing: 25, tolerance: 10 });
    const a = snapTranslation(movers, p.x, p.y, c, targets, []);
    const b = snapTranslation(
      movers.map((m) => scaleMarkup(m, k)),
      p.x * k, p.y * k,
      { ...c, spacing: c.spacing * k, tolerance: c.tolerance * k },
      targets.map((m) => scaleMarkup(m, k)),
      [],
    );
    assert.equal(b.kind, a.kind, `kind differs at (${p.x},${p.y})`);
    near(b.dx, a.dx * k, `dx at (${p.x},${p.y})`);
    near(b.dy, a.dy * k, `dy at (${p.x},${p.y})`);
  }
});

test("⚠ snapTranslation with nothing enabled, or nothing moving, is a pass-through", () => {
  const movers = [SAMPLES[7]];
  for (const args of [
    { m: movers, c: cfg() },
    { m: [] as Markup[], c: cfg({ markup: true, grid: true, spacing: 10 }) },
  ]) {
    const r = snapTranslation(args.m, 3.5, -2.25, args.c, SAMPLES, []);
    assert.deepEqual({ dx: r.dx, dy: r.dy, kind: r.kind, at: r.at }, { dx: 3.5, dy: -2.25, kind: null, at: null });
  }
});

test("⚠ the probe set is not vacuous — these sweeps must actually be snapping", () => {
  // Every sweep above is conditional on `snapped`; if nothing ever snapped they
  // would all pass while checking nothing. This is the control.
  const c = cfg({ markup: true, grid: true, spacing: 17, tolerance: 10 });
  const hits = PROBES.filter((p) => snapPoint(p, c, SAMPLES, [{ x: 100, y: 100 }]).snapped).length;
  assert.ok(hits > 10, `only ${hits}/${PROBES.length} probes snapped — the sweeps are near-vacuous`);
  const kinds = new Set(PROBES.map((p) => snapPoint(p, c, SAMPLES, [{ x: 100, y: 100 }]).kind).filter(Boolean));
  assert.ok(kinds.size >= 2, `only exercised kinds: ${[...kinds].join(", ")}`);
});

/* ── §533's second behaviour: GUIDELINES ──────────────────────────────────── */

/**
 * ⚠⚠ **The defining property, and the only one that separates a guideline from
 * the point snapping this module already had:** a point that aligns with an edge
 * it is nowhere near still snaps. Every test above probes near the geometry;
 * these probe FAR ALONG a line and nowhere near any of its points, which is
 * exactly where the old module returned the point untouched.
 */
const GUIDE_RECT = { ...base, id: "g-rect", type: "rectangle", x: 100, y: 200, width: 120, height: 60 } as Markup;

test("⚠⚠ a point far beyond an edge's ends still snaps to that edge's LINE", () => {
  // The rectangle's bottom edge is y = 200, spanning x 100…220. Probe at x = 900:
  // ten sheet-widths past its end, aligned to within 3 points.
  const res = snapPoint({ x: 900, y: 203 }, cfg({ markup: true }), [GUIDE_RECT]);
  assert.equal(res.kind, "guide", "an aligned point beyond the edge did not find its guideline");
  near(res.point.y, 200, "the guide put it on the edge's line");
  near(res.point.x, 900, "and moved it ONLY perpendicular — a guide constrains one axis, not two");
  assert.ok(res.guide, "the result must carry the line, because §533 says the app SHOWS it");
});

test("⚠ …and the guideline it reports is the EDGE it came from, not a fresh axis", () => {
  const res = snapPoint({ x: 900, y: 203 }, cfg({ markup: true }), [GUIDE_RECT]);
  const g = res.guide!;
  // Both endpoints must lie on y = 200 and be two corners of the rectangle.
  near(g.a.y, 200, "guide start is on the edge");
  near(g.b.y, 200, "guide end is on the edge");
  assert.ok(
    Math.abs(g.a.x - g.b.x) > 1e-9,
    "a guideline needs two DISTINCT points or it has no direction to draw",
  );
});

test("⚠⚠ a characteristic POINT beats a guideline through it", () => {
  /**
   * The ordering this exists to pin. A corner lies ON two of its own
   * guidelines, at distance ZERO — so if guides were consulted first, no corner,
   * midpoint or centre could ever be hit again and every snap in the app would
   * silently become a guide snap.
   */
  const res = snapPoint({ x: 101, y: 201 }, cfg({ markup: true }), [GUIDE_RECT]);
  assert.equal(res.kind, "corner", `near a corner the snap must be the corner, got ${res.kind}`);
});

test("⚠ a guideline beats the GRID, for the same reason a point beats the grid", () => {
  // Aligned with the rectangle's left edge (x = 100) and also within reach of a
  // 24-pt lattice. Real drawing geometry wins over a lattice that is everywhere.
  const res = snapPoint({ x: 103, y: 900 }, cfg({ markup: true, grid: true, spacing: 24 }), [GUIDE_RECT]);
  assert.equal(res.kind, "guide", `expected the edge's line to win over the grid, got ${res.kind}`);
  near(res.point.x, 100, "snapped onto the left edge's line");
});

test("⚠ the tolerance bounds a guide like everything else", () => {
  const c = cfg({ markup: true, tolerance: 10 });
  assert.equal(snapPoint({ x: 900, y: 209 }, c, [GUIDE_RECT]).kind, "guide", "9 pt away is inside 10");
  assert.equal(snapPoint({ x: 900, y: 211 }, c, [GUIDE_RECT]).snapped, false, "11 pt away is outside 10");
});

test("⚠⚠ SCALE INVARIANCE holds for guides too — at 2× the answer is exactly 2×", () => {
  // The headline oracle of this file, applied to the new source. A tolerance
  // that leaked screen pixels into the projection would pass at 1× and fail here.
  for (const k of [0.25, 2, 7.5]) {
    const a = snapPoint({ x: 900, y: 203 }, cfg({ markup: true }), [GUIDE_RECT]);
    const b = snapPoint(
      { x: 900 * k, y: 203 * k },
      cfg({ markup: true, tolerance: 10 * k }),
      [scaleMarkup(GUIDE_RECT, k)],
    );
    assert.equal(b.kind, a.kind, `kind changed at k=${k}`);
    near(b.point.x, a.point.x * k, `x at k=${k}`);
    near(b.point.y, a.point.y * k, `y at k=${k}`);
  }
});

test("⚠ VACUITY CONTROL — with markup snapping off there are no guides at all", () => {
  // Without this the tests above would pass on a module that snapped
  // unconditionally, which is a different feature and a worse one.
  const res = snapPoint({ x: 900, y: 203 }, cfg({ markup: false, grid: true, spacing: 24 }), [GUIDE_RECT]);
  assert.notEqual(res.kind, "guide", "a guide appeared while Snap to Markup was OFF");
});

test("⚠⚠ an ELLIPSE contributes no guideline, and that is the decision not an oversight", () => {
  /**
   * An ellipse has no straight edge. Offering its bounding box would snap the
   * user to a rectangle that is drawn NOWHERE and that they cannot see — the
   * guideline would run through empty paper. A `count` marker is a point and is
   * excluded for the same reason. Pinned so that "add the bbox, it's easy" fails
   * here rather than shipping.
   */
  const ell = SAMPLES.find((m) => m.type === "ellipse")!;
  assert.equal(guideLinesOf(ell).length, 0, "an ellipse offered a guideline");
  const cnt = SAMPLES.find((m) => m.type === "count")!;
  assert.equal(guideLinesOf(cnt).length, 0, "a count marker offered a guideline");
});

test("⚠ a ZERO-LENGTH edge contributes no guideline — it has no direction", () => {
  // Without the guard the projection divides by zero and returns NaN, which is a
  // "snap" to nowhere: the point does not move somewhere wrong, it stops being a
  // number at all.
  const degenerate = { ...base, id: "z", type: "polyline", points: [{ x: 10, y: 10 }, { x: 10, y: 10 }] } as Markup;
  assert.equal(guideLinesOf(degenerate).length, 0, "a zero-length span offered a guideline");
  const res = snapPoint({ x: 10, y: 12 }, cfg({ markup: true }), [degenerate]);
  assert.ok(Number.isFinite(res.point.x) && Number.isFinite(res.point.y), "a degenerate edge produced NaN");
});

test("⚠ every sample markup's guidelines are finite and have direction", () => {
  // A sweep over the whole switch rather than the shapes its author remembered —
  // the default arm is where a new markup type lands silently.
  for (const m of SAMPLES) {
    for (const g of guideLinesOf(m)) {
      for (const v of [g.a.x, g.a.y, g.b.x, g.b.y]) {
        assert.ok(Number.isFinite(v), `${m.id} produced a non-finite guideline`);
      }
      assert.ok(
        Math.hypot(g.b.x - g.a.x, g.b.y - g.a.y) > 1e-9,
        `${m.id} produced a zero-length guideline`,
      );
    }
  }
});

test("⚠ a DRAG can latch onto a guideline, and reports the line it used", () => {
  // `snapTranslation` routes through `snapPoint`, so guides arrive for free —
  // but "for free" is a claim, and the drag path carries the guide separately.
  const mover = { ...base, id: "mv", type: "rectangle", x: 900, y: 203, width: 20, height: 20 } as Markup;
  const res = snapTranslation([mover], 0, 0, cfg({ markup: true }), [GUIDE_RECT]);
  assert.equal(res.kind, "guide", `expected the drag to find the edge's line, got ${res.kind}`);
  assert.ok(res.guide, "the drag result must carry the guideline for the caller to draw");
  near(res.dy, -3, "the drag was corrected onto y = 200 and no further");
});
