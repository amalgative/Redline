import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { polyChain, type PolyMarkup, type PolyVertex } from "./markup.ts";
import { hitTestMarkup } from "../geometry/hitTest.ts";

/**
 * `polyChain` — the ONE answer to "what chain of points does this poly draw as".
 *
 * ## Why this exists before it does anything
 *
 * It is the identity today. It is the seam for §722 Convert Control Point
 * (`docs/CONTROL_POINT_COST.md`), which makes a vertex a corner *or an arc*: a
 * curved polyline's drawn chain becomes its flattened curve while `points`
 * stays the control vertices.
 *
 * ⚠⚠ **The hazard it removes is specific.** `polyline` and `pen` share one
 * `case` body in three files — `render/MarkupRenderer.ts`,
 * `export/exportPdf.ts`, `geometry/hitTest.ts`. The costing first said to SPLIT
 * all three, which would mean three duplicated bodies, and then a poly that
 * **draws curved and hit-tests straight** if one file were missed. Routing them
 * through one function makes that state unreachable: there is only one answer
 * to read.
 *
 * ⚠ A second copy of a rule is the defect this repo keeps paying for
 * (`TEXT_PAD`, and the `markupText` exclusion list on this same day). The
 * duplication remedy would have created one deliberately.
 */

const base = {
  page: 0,
  layerId: null,
  strokeColor: "#000000",
  strokeWidth: 1,
  strokeOpacity: 1,
  fillColor: null,
  fillOpacity: 1,
  lineStyle: "solid",
} as const;

const PTS = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 100 },
];

const poly = (type: string, extra: Record<string, unknown> = {}): PolyMarkup =>
  ({ ...base, id: `m-${type}`, type, points: PTS, ...extra }) as unknown as PolyMarkup;

/** Every type `PolyMarkup` covers — read from the union, not remembered. */
const POLY_TYPES = ["polyline", "polygon", "pen", "polylength", "area"] as const;

test("⚠ polyChain is the IDENTITY today — this commit changes no behaviour", () => {
  for (const t of POLY_TYPES) {
    const m = poly(t);
    assert.deepEqual(polyChain(m), PTS, `${t} must draw as its own vertices today`);
  }
});

test("⚠ the type list here matches the PolyMarkup union — a new poly type fails this", () => {
  // Remembering the list is how a sixth poly type would silently skip the seam.
  const model = readFileSync(fileURLToPath(new URL("./markup.ts", import.meta.url)), "utf8");
  const decl = model.slice(model.indexOf("export type PolyMarkup ="));
  // ⚠ Slice past the `=` first. Reading from the start of the declaration also
  // matches `PolyMarkup` itself and adds a phantom "poly" member — which is
  // exactly what this test caught on its first run.
  const union = decl.slice(decl.indexOf("=") + 1, decl.indexOf(";"));
  const named = [...union.matchAll(/(\w+)Markup/g)].map((m) => m[1].toLowerCase());
  assert.deepEqual(
    [...named].sort(),
    [...POLY_TYPES].sort(),
    "PolyMarkup's union and this file's POLY_TYPES have diverged",
  );
});

test("⚠⚠ every drawing site READS the seam — not `m.points` behind its back", () => {
  // ⚠ Checks the CALL FORM `polyChain(`, not the word: a `src.includes("polyChain")`
  // guard would pass on the doc comment that explains it, which is how the
  // row-menu guard was decoration twice (HANDOFF 2026-07-29).
  const files = {
    "../render/MarkupRenderer.ts": 2, // polyline/pen + polygon
    "../export/pdf/drawMarkup.ts": 4, // polyline/pen ×2 (cloud + lines), polygon ×2
    "../geometry/hitTest.ts": 3, // polyline/pen, polygon fill + chain
  };
  for (const [rel, min] of Object.entries(files)) {
    const src = readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
    const calls = (src.match(/polyChain\(/g) ?? []).length;
    assert.ok(
      calls >= min,
      `${rel} calls polyChain ${calls} time(s), expected >= ${min} — ` +
        "a site still reading m.points directly is a site that will not curve",
    );
  }
});

test("⚠⚠ hit-testing goes THROUGH the seam — proved by behaviour, not by grep", () => {
  // The load-bearing claim. If hitTest read `m.points` directly this still
  // passes; what makes it meaningful is the MUTATION recorded below — changing
  // polyChain's body must change this result. A grep cannot show that.
  const line = poly("polyline");
  // A point on the second segment (100,50) is on the chain; (300,300) is not.
  assert.equal(hitTestMarkup(line, { x: 100, y: 50 }, 2), true, "a point on the chain must hit");
  assert.equal(hitTestMarkup(line, { x: 300, y: 300 }, 2), false, "a far point must not hit");

  const filled = poly("polygon", { fillColor: "#ff0000" });
  assert.equal(hitTestMarkup(filled, { x: 60, y: 30 }, 2), true, "a filled polygon's interior is grabbable");
});

test("⚠ control vertices are NOT the drawn chain, and callers must not confuse them", () => {
  // After §722 these stop being the same array: `points` stays the control
  // vertices a grip drags, `polyChain` becomes the flattened curve. Grips,
  // vertex insert/remove and nearestPolyVertex must keep reading `points`.
  const m = poly("polyline");
  assert.equal(polyChain(m), m.points, "identity TODAY — and deliberately not guaranteed after §722");
});

/**
 * §722 — the arc half. Checked against an ANALYTIC oracle, not against the
 * module's own solver: (0,0) → (100,100) → (200,0) is the semicircle of radius
 * 100 centred on (100,0), which can be asserted with `hypot` and no shared code.
 * Testing `circleThrough` against `circleThrough` would prove only that it is
 * self-consistent.
 */
const ARC3 = (): PolyVertex[] => [
  { x: 0, y: 0 },
  { x: 100, y: 100, arc: true },
  { x: 200, y: 0 },
];

test("⚠⚠ an arc vertex CURVES the chain — every sample on the true circle", () => {
  const m = poly("polyline", { points: ARC3() });
  const chain = polyChain(m);
  assert.ok(chain.length > 10, `expected a flattened curve, got ${chain.length} points`);
  for (const q of chain) {
    assert.ok(
      Math.abs(Math.hypot(q.x - 100, q.y - 0) - 100) < 1e-6,
      `(${q.x}, ${q.y}) is not on the r=100 circle centred (100,0)`,
    );
  }
});

test("⚠ the curve BULGES — it is not the straight chord wearing more points", () => {
  // The control that makes the test above meaningful: a straight chain
  // resampled into 60 collinear points would satisfy nothing above, but a
  // reader should still see the bulge asserted outright.
  const chain = polyChain(poly("polyline", { points: ARC3() }));
  const peak = Math.max(...chain.map((q) => q.y));
  assert.ok(peak > 99, `the arc's apex is y=${peak}, expected ~100 — it is not curving`);
  const straight = polyChain(poly("polyline", { points: [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 200, y: 0 }] }));
  assert.equal(straight.length, 3, "without `arc` the same three points stay three points");
});

test("⚠ the chain still STARTS and ENDS on the real vertices", () => {
  const chain = polyChain(poly("polyline", { points: ARC3() }));
  assert.deepEqual({ x: chain[0].x, y: chain[0].y }, { x: 0, y: 0 });
  // ⚠ Not `.at(-1)` — tsconfig.test.json targets a lib without it, and the APP
  // config excludes test files so `tsc -p tsconfig.json` never sees this.
  const last = chain[chain.length - 1];
  assert.deepEqual({ x: last.x, y: last.y }, { x: 200, y: 0 });
});

test("⚠⚠ polyChain does NOT mutate the markup — `points` stays the control vertices", () => {
  const pts = ARC3();
  const m = poly("polyline", { points: pts });
  polyChain(m);
  assert.equal(m.points.length, 3, "the control vertices must survive being drawn");
  assert.deepEqual(m.points, pts);
});

test("⚠ collinear points degrade to a straight line, not an error", () => {
  // A vertex marked as an arc but dragged into line with its neighbours IS a
  // straight line. Throwing, or emitting NaN, would put a defect on the sheet.
  const chain = polyChain(poly("polyline", { points: [
    { x: 0, y: 0 }, { x: 50, y: 50, arc: true }, { x: 100, y: 100 },
  ] }));
  for (const q of chain) {
    assert.ok(Number.isFinite(q.x) && Number.isFinite(q.y), `non-finite point (${q.x}, ${q.y})`);
  }
  assert.equal(chain.length, 3, "collinear falls back to the two straight segments");
});

test("⚠⚠ on an OPEN chain the last vertex cannot arc — there is no third point", () => {
  const chain = polyChain(poly("polyline", { points: [
    { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 200, y: 100, arc: true },
  ] }));
  assert.equal(chain.length, 3, "an endpoint marked `arc` stays a corner rather than inventing a neighbour");
});

test("⚠ a POLYGON wraps — its closing seam is a real segment, not an edge case", () => {
  const m = poly("polygon", { points: [
    { x: 0, y: 0 }, { x: 200, y: 0 }, { x: 100, y: 100, arc: true },
  ] });
  const chain = polyChain(m);
  assert.ok(chain.length > 3, "the arc vertex on a closed shape must still curve");
  // ⚠ The first vertex must appear ONCE. The renderer calls closePath, so
  // emitting it twice doubles the seam — invisible on screen, a duplicate
  // vertex in every exporter.
  const firstAgain = chain.filter((q) => q.x === 0 && q.y === 0).length;
  assert.equal(firstAgain, 1, "the polygon's start vertex is emitted twice — closePath will double it");
});

test("⚠⚠ the CURVE reaches the hit-test — a click on the bulge hits nothing straight", () => {
  // The whole point of the seam, proved end to end. (100, 100) is the arc's
  // apex; on the straight chord through (0,0)→(200,0) it is 100pt away.
  const curved = poly("polyline", { points: ARC3() });
  const straight = poly("polyline", { points: [{ x: 0, y: 0 }, { x: 200, y: 0 }] });
  assert.equal(hitTestMarkup(curved, { x: 100, y: 100 }, 3), true, "the apex of the arc must be grabbable");
  assert.equal(hitTestMarkup(straight, { x: 100, y: 100 }, 3), false, "control: the chord is nowhere near it");
});

test("⚠⚠ no two CONSECUTIVE points in the chain are identical", () => {
  /**
   * ⚠ Added because a mutation SURVIVED: making `arcInterior` emit its own
   * endpoints (`k = 0; k <= steps`) duplicated the join points and every test
   * above still passed — the duplicates sit on the circle, the endpoints are
   * still right, the bulge is still there. Nothing counted them.
   *
   * A duplicate is a zero-length segment: some stroke joins render it as a pip,
   * and every exporter writes it into `/Vertices` verbatim. It is invisible on
   * screen and permanent in the file, which is the worst combination.
   */
  for (const m of [
    poly("polyline", { points: ARC3() }),
    poly("polygon", { points: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 100, y: 100, arc: true }] }),
  ]) {
    const chain = polyChain(m);
    for (let i = 1; i < chain.length; i++) {
      const a = chain[i - 1];
      const b = chain[i];
      assert.ok(
        Math.hypot(b.x - a.x, b.y - a.y) > 1e-9,
        `${m.type}: points ${i - 1} and ${i} are the same point (${a.x}, ${a.y}) — a zero-length segment`,
      );
    }
  }
});
