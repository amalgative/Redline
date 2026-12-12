import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { reflectMarkup, resizeMarkup, scaleMarkupToBounds, translateMarkup } from "./transform";
import { netArea, validCutouts } from "../measure/cutouts";

type Pt = { x: number; y: number };
type Ring = { points: Pt[]; cutouts: Pt[][] };
import type { Markup } from "./markup";

/**
 * **`translateMarkup` had no test file, and it moves everything a user moves.**
 *
 * ⚠⚠ It drives PASTE, ALIGN, DISTRIBUTE, page-shift and `markup.move` over
 * MCP, and it was silently leaving §645/§647 **voids** behind: measured
 * 2026-08-27, an area translated by (1000, 500) moved its outline and left the
 * cutout at (20, 20). **Not merely misplaced — `measure/cutouts.ts` IGNORES a
 * ring that is not wholly inside `points`, so the void stopped being
 * subtracted and the markup reported its FULL area.** A wrong quantity on a
 * bid, from a paste.
 *
 * ⚠⚠ **It was found by a DIFFERENT INSTRUMENT disagreeing**, which is the only
 * thing that has ever worked here. `pdfAnnots.ts` kept a second translate for
 * the appearance XObject, and the two lists disagreed in BOTH directions: that
 * one had `cutouts` and lacked `branchOrigins`, `leaderOrigins` and a
 * highlight's `anchorX`/`anchorY`. Neither was right, and each was the other's
 * proof. There is now ONE, and the exporter delegates to it.
 *
 * ⚠ **So this guard walks the RESULT rather than a list of field names.** A
 * name-keyed check can only ever match the names somebody remembered, which is
 * exactly what both implementations were.
 */
const MODEL_SRC = readFileSync(fileURLToPath(new URL("./markup.ts", import.meta.url)), "utf8");
const MODEL_TYPES = [...new Set([...MODEL_SRC.matchAll(/^ {2}type: "(\w+)";/gm)].map((m) => m[1]))];

const base = { id: "m", page: 0, layerId: null } as const;
const box = { x: 10, y: 20, width: 40, height: 30 };
const seg = { x1: 5, y1: 6, x2: 55, y2: 66 };
const pts = [{ x: 1, y: 2 }, { x: 30, y: 40 }, { x: 60, y: 15 }];

/**
 * One sample per markup type, with **every geometry field it can carry**
 * populated. ⚠ A field left out here is a field this guard cannot see, so the
 * optional ones — `waypoints`, `branches`, `branchOrigins`, `leaders`,
 * `leaderOrigins`, `cutouts`, `anchorX`/`anchorY` — are the point of it.
 */
const SAMPLES: Record<string, Record<string, unknown>> = {
  rectangle: { ...base, type: "rectangle", ...box },
  redaction: { ...base, type: "redaction", ...box },
  text: { ...base, type: "text", ...box, content: "t" },
  count: { ...base, type: "count", ...box },
  symbol: { ...base, type: "symbol", ...box },
  image: { ...base, type: "image", ...box, src: "data:," },
  // A 3D model window — box geometry like a rectangle, so every transform here
  // (translate, reflect, scale-to-bounds, grip resize) applies to it unchanged.
  model3d: { ...base, type: "model3d", ...box, carrier: "RichMedia" },
  legend: { ...base, type: "legend", ...box, scope: "page", title: "Legend", measurementsOnly: false, maxRows: 20 },
  note: { ...base, type: "note", ...box },
  flag: { ...base, type: "flag", ...box },
  highlight: { ...base, type: "highlight", ...box, anchorX: 12, anchorY: 22 },
  ellipse: { ...base, type: "ellipse", cx: 100, cy: 200, rx: 15, ry: 25 },
  line: { ...base, type: "line", ...seg },
  length: { ...base, type: "length", ...seg },
  lengthdim: { ...base, type: "lengthdim", ...seg, offset: 20 },
  arc: { ...base, type: "arc", ...seg, mx: 30, my: 36 },
  arrow: {
    ...base, type: "arrow", ...seg,
    waypoints: [{ x: 20, y: 21 }],
    branches: [[{ x: 70, y: 71 }, { x: 80, y: 81 }]],
    branchOrigins: [{ x: 90, y: 91 }],
  },
  callout: {
    ...base, type: "callout", ...box,
    leaders: [[{ x: 70, y: 71 }, { x: 80, y: 81 }]],
    leaderOrigins: [{ x: 90, y: 91 }],
  },
  polyline: { ...base, type: "polyline", points: pts },
  polygon: { ...base, type: "polygon", points: pts },
  pen: { ...base, type: "pen", points: pts },
  polylength: { ...base, type: "polylength", points: pts },
  area: { ...base, type: "area", points: pts, cutouts: [[{ x: 5, y: 5 }, { x: 9, y: 5 }, { x: 9, y: 9 }]] },
};

/**
 * Coordinate-looking scalars that are NOT positions.
 *
 * ⚠ An exemption is a claim, so it is a pair of radii and nothing else: an
 * ellipse's `rx`/`ry` describe its SIZE, and a translate that grew them would
 * be the opposite defect. `width`/`height` never match the x→y pairing rule.
 */
const NOT_A_POSITION = new Set(["rx", "ry"]);

/** Every `{x, y}` object in the tree, by path. */
function points(v: unknown, path = "", out: Record<string, { x: number; y: number }> = {}) {
  if (Array.isArray(v)) v.forEach((e, i) => points(e, `${path}[${i}]`, out));
  else if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.x === "number" && typeof o.y === "number" && path) out[path] = { x: o.x, y: o.y };
    for (const [k, e] of Object.entries(o)) if (e && typeof e === "object") points(e, `${path}.${k}`, out);
  }
  return out;
}

/** Root-level `x`/`y` scalar pairs — `x1`/`y1`, `cx`/`cy`, `anchorX`/`anchorY`. */
function scalarPairs(m: Record<string, unknown>): string[] {
  return Object.keys(m).filter((k) => {
    if (NOT_A_POSITION.has(k)) return false;
    const y = k.includes("X") ? k.replace("X", "Y") : k.replace(/x/, "y");
    return y !== k && typeof m[k] === "number" && typeof m[y] === "number";
  });
}

const DX = 1000;
const DY = 500;

test("⚠⚠ every markup type has a sample — a type with none is guarded by nothing", () => {
  const missing = MODEL_TYPES.filter((t) => !(t in SAMPLES)).sort();
  assert.deepEqual(missing, [], `markup types with no sample here: ${missing.join(", ")}`);
  assert.ok(MODEL_TYPES.length > 15, `the type scan found ${MODEL_TYPES.length} — it has stopped matching`);

  /**
   * ⚠⚠ **The vacuity control for both guards below, and it belongs HERE rather
   * than inside them.** A type carries its geometry as nested `{x,y}` (a
   * polyline) or as root scalars (a rectangle) or both (an arrow) — so neither
   * guard can demand its own category be non-empty per type without failing on
   * a legitimate sample. What must never be true is a sample with NO geometry,
   * which would sail through both while proving nothing.
   */
  for (const [type, sample] of Object.entries(SAMPLES)) {
    const n = Object.keys(points(sample)).length + scalarPairs(sample).length;
    assert.ok(n > 0, `${type}: the sample carries no geometry, so both guards below pass on it vacuously`);
  }

  // And the two categories must BOTH be exercised somewhere, or one guard is dead.
  const anyPoints = Object.values(SAMPLES).some((m) => Object.keys(points(m)).length > 0);
  const anyScalars = Object.values(SAMPLES).some((m) => scalarPairs(m).length > 0);
  assert.ok(anyPoints && anyScalars, "one of the two geometry guards is exercised by no sample at all");
});

test("⚠⚠ EVERY coordinate a markup carries moves — the cutouts defect, as an invariant", () => {
  for (const [type, sample] of Object.entries(SAMPLES)) {
    const before = points(sample);
    const after = points(translateMarkup(sample as unknown as Markup, DX, DY) as unknown as object);
    // ⚠ NOT asserted non-empty per type: a rectangle's geometry is root
    // scalars and carries no nested {x,y} at all. Vacuity is guarded once, in
    // the sample test above, where each type must have SOME geometry.
    assert.deepEqual(
      Object.keys(after).sort(),
      Object.keys(before).sort(),
      `${type}: translating changed WHICH points exist`,
    );
    for (const p of Object.keys(before)) {
      assert.deepEqual(
        after[p],
        { x: before[p].x + DX, y: before[p].y + DY },
        `${type}${p} did not move — it stays where it was while the rest of the markup moves`,
      );
    }
  }
});

test("⚠ and every coordinate SCALAR moves too — x1/y1, cx/cy, anchorX/anchorY", () => {
  for (const [type, sample] of Object.entries(SAMPLES)) {
    const out = translateMarkup(sample as unknown as Markup, DX, DY) as unknown as Record<string, number>;
    // ⚠ Likewise not per type — a polyline is points and nothing else.
    const pairs = scalarPairs(sample);
    for (const xk of pairs) {
      const yk = xk.includes("X") ? xk.replace("X", "Y") : xk.replace(/x/, "y");
      assert.equal(out[xk], (sample[xk] as number) + DX, `${type}.${xk} did not move`);
      assert.equal(out[yk], (sample[yk] as number) + DY, `${type}.${yk} did not move`);
    }
  }
});

test("⚠ an ellipse's RADII are not positions and must not move", () => {
  const out = translateMarkup(SAMPLES.ellipse as unknown as Markup, DX, DY) as unknown as Record<string, number>;
  assert.equal(out.rx, 15, "translating grew the ellipse");
  assert.equal(out.ry, 25, "translating grew the ellipse");
});

test("⚠ absent stays ABSENT — a move must not add an empty cutout list", () => {
  const bare = { ...base, type: "area", points: pts };
  const out = translateMarkup(bare as unknown as Markup, 1, 1) as unknown as object;
  assert.ok(!("cutouts" in out), "an area that never had a void gained the key on a move");
});

/**
 * **EVERY geometry transform, judged by the function that decides whether the
 * void counts.**
 *
 * ⚠⚠ **`cutouts` were added and NOT ONE transform learned about them.** All
 * four dropped them — measured 2026-08-27, each leaving the ring at (20, 20)
 * while the outline moved, flipped, scaled or resized away from it.
 *
 * ⚠⚠ **The oracle is `validCutouts`, not a coordinate comparison, because
 * validity is the property that carries the MONEY.** A ring left behind is not
 * wholly inside `points` any more, so it is IGNORED at compute time — the
 * opening stops being subtracted and the markup reports its FULL area. Judging
 * "did the numbers change" would pass a transform that moved the ring somewhere
 * wrong but still inside; judging validity asks the question the takeoff asks.
 *
 * ⚠ `netArea` is checked too, as the thing a user would actually read: an
 * opening must still be missing from the total afterwards.
 */
const AREA_WITH_VOID = {
  ...base,
  type: "area",
  points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
  /**
   * ⚠ Deliberately OFF-CENTRE and non-square. A void symmetric about the
   * reflection axis maps onto itself, so a transform that forgot it entirely
   * would still produce the right answer — the fixture would be hiding the
   * defect, exactly as `sample.pdf` once made an un-rastered sheet unreachable.
   */
  cutouts: [[{ x: 10, y: 15 }, { x: 35, y: 15 }, { x: 35, y: 30 }, { x: 10, y: 30 }]],
};

const TRANSFORMS: Record<string, (m: Markup) => Markup> = {
  translateMarkup: (m) => translateMarkup(m, 1000, 500),
  reflectMarkup: (m) => reflectMarkup(m, "v", 50),
  scaleMarkupToBounds: (m) => scaleMarkupToBounds(m, { width: 200, height: 200 }),
  resizeMarkup: (m) => resizeMarkup(m, "se", { x: 200, y: 200 }),
};

test("⚠⚠ every transform moves the VOID by exactly the map it moved the OUTLINE by", () => {
  /**
   * ⚠⚠ **`validCutouts` alone is NOT a sufficient oracle here, and finding that
   * out cost two mutants that failed to fire.** A symmetric void reflects onto
   * itself, and scaling ENLARGES the outline, so a void left completely
   * untransformed is still "wholly inside" and still reads as valid. Both
   * mutants passed against it. **A guard that a wrong implementation satisfies
   * is not a guard** — the same rule the `dashArray` and `8,-8` notes state
   * elsewhere in this repo.
   *
   * ⚠ So the oracle is derived from the markup's OWN outline. Every transform
   * here is axis-aligned (translate, reflect, scale-to-bounds, resize), so it
   * is `x' = a·x + b`, `y' = c·y + d` — and a, b, c, d can be SOLVED from two
   * outline corners before and after. The void must then obey the same map. It
   * needs no per-transform expected coordinates and cannot drift from what the
   * transform actually does.
   */
  const src = AREA_WITH_VOID as unknown as Markup & Ring;
  assert.equal(validCutouts(src.points, src.cutouts).length, 1, "the sample's void is not valid to begin with");

  for (const [name, op] of Object.entries(TRANSFORMS)) {
    const out = op(src) as unknown as { points: Pt[]; cutouts?: Pt[][] };
    assert.ok(out.cutouts?.length, `${name} dropped the cutouts array entirely`);

    // Solve the map from the outline. The sample is a square, so corner 0 and
    // corner 2 differ in BOTH axes — enough for both scales and both offsets.
    const [p0, , p2] = src.points;
    const [q0, , q2] = out.points;
    const a = (q2.x - q0.x) / (p2.x - p0.x);
    const c = (q2.y - q0.y) / (p2.y - p0.y);
    const b = q0.x - a * p0.x;
    const d = q0.y - c * p0.y;
    assert.ok(Number.isFinite(a) && Number.isFinite(c) && a !== 0 && c !== 0, `${name}: the outline map is degenerate`);

    src.cutouts[0].forEach((pt, i) => {
      const got = out.cutouts![0][i];
      assert.ok(
        Math.abs(got.x - (a * pt.x + b)) < 1e-9 && Math.abs(got.y - (c * pt.y + d)) < 1e-9,
        `${name}: void corner ${i} is at (${got.x}, ${got.y}) but the outline's own map puts it at ` +
          `(${a * pt.x + b}, ${c * pt.y + d}) — the opening no longer matches the shape it is cut from`,
      );
    });

    // And the property that carries the money: still subtracted from the total.
    assert.equal(
      validCutouts(out.points, out.cutouts).length,
      1,
      `${name} left the void outside the shape — it is IGNORED, so the markup reports its FULL area`,
    );
    assert.ok(
      netArea(out.points, out.cutouts) < netArea(out.points, []),
      `${name}: the opening is no longer subtracted from the total`,
    );
  }
});

test("⚠ and an area with NO void gains none from any transform", () => {
  const bare = { ...base, type: "area", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] };
  for (const [name, op] of Object.entries(TRANSFORMS)) {
    assert.ok(!("cutouts" in (op(bare as unknown as Markup) as object)), `${name} added an empty cutouts key`);
  }
});
