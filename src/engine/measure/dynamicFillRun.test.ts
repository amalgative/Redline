import { test } from "node:test";
import assert from "node:assert/strict";
import {
  areaFromFill,
  canonicalToRaster,
  ringToCanonical,
  rasterToCanonical,
  spaceFromFill,
  gapClosePixels,
  FILL_SCALE,
  MAX_GAP_CLOSE_PTS,
  DEFAULT_GAP_CLOSE_PTS,
} from "./dynamicFillRun.ts";
import { DEFAULT_FILL_OPTIONS } from "./dynamicFill.ts";
import { DEFAULT_SETTINGS } from "../settings/schema.ts";
import type { Point } from "../scene/markup.ts";

/**
 * The runner's canvas half needs pdf.js and a DOM, so it isn't tested here. Its
 * COORDINATE half is pure, and is the part that silently produces a plausible
 * wrong answer — so that is what these cover.
 */

const HEIGHT = 300;
const SCALE = 2;

test("canonical → raster flips Y, and the flip is not the identity", () => {
  // Canonical is Y-UP from the CropBox; the raster is Y-DOWN from the top.
  assert.deepEqual(canonicalToRaster({ x: 10, y: 300 }, HEIGHT, SCALE), { x: 20, y: 0 });
  assert.deepEqual(canonicalToRaster({ x: 10, y: 0 }, HEIGHT, SCALE), { x: 20, y: 600 });
});

test("⚠ a seed near the TOP of the page maps to a LOW raster row", () => {
  // Getting this backwards seeds the fill mirrored about the page centre. On a
  // symmetric plan that finds *a* room — just the wrong one — which is why this
  // is asserted directionally rather than by a single value.
  const top = canonicalToRaster({ x: 0, y: 290 }, HEIGHT, SCALE);
  const bottom = canonicalToRaster({ x: 0, y: 10 }, HEIGHT, SCALE);
  assert.ok(top.y < bottom.y, `top ${top.y} should be above bottom ${bottom.y}`);
});

test("raster → canonical is the exact inverse", () => {
  for (const p of [{ x: 0, y: 0 }, { x: 137, y: 42 }, { x: 300, y: 300 }]) {
    const round = rasterToCanonical(canonicalToRaster(p, HEIGHT, SCALE), HEIGHT, SCALE);
    assert.ok(Math.abs(round.x - p.x) < 1e-9 && Math.abs(round.y - p.y) < 1e-9,
      `${JSON.stringify(p)} → ${JSON.stringify(round)}`);
  }
});

test("a whole ring maps, preserving vertex order", () => {
  const ring: Point[] = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 50 },
  ];
  const out = ringToCanonical(ring, HEIGHT, SCALE);
  assert.equal(out.length, 3);
  assert.deepEqual(out[0], { x: 0, y: 300 });
  assert.deepEqual(out[1], { x: 50, y: 300 });
  assert.deepEqual(out[2], { x: 50, y: 275 });
});

test("scale divides on the way back — a 2px/pt raster halves to points", () => {
  assert.deepEqual(rasterToCanonical({ x: 200, y: 0 }, HEIGHT, 2), { x: 100, y: 300 });
  assert.deepEqual(rasterToCanonical({ x: 200, y: 0 }, HEIGHT, 4), { x: 50, y: 300 });
});

// ── what a fill produces ────────────────────────────────────────────────────

const STYLE = {
  strokeColor: "#ff0000",
  strokeWidth: 2,
  strokeOpacity: 1,
  fillColor: "#ff000033",
  fillOpacity: 0.2,
  lineStyle: "solid" as const,
};

test("§1021 — the Area takes the caller's style verbatim and adds nothing", () => {
  // "Dynamic Fills have no properties of their own. Instead, they have the
  // properties of the measurement they are used to create."
  const poly: Point[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];
  const m = areaFromFill(poly, {
    page: 2,
    layerId: null,
    author: "dev",
    subject: "Area Measurement",
    style: STYLE,
  });
  assert.equal(m.type, "area");
  assert.equal(m.page, 2);
  assert.equal(m.author, "dev");
  assert.equal(m.subject, "Area Measurement", "not 'Dynamic Fill' — there is no such markup");
  assert.equal(m.strokeColor, STYLE.strokeColor);
  assert.equal(m.fillColor, STYLE.fillColor);
  assert.equal(m.lineStyle, "solid");
  assert.deepEqual(m.points, poly, "the polygon is carried through untouched");
});

test("two fills get distinct ids", () => {
  const poly: Point[] = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }];
  const base = { page: 0, layerId: null, author: "a", subject: "s", style: STYLE };
  assert.notEqual(areaFromFill(poly, base).id, areaFromFill(poly, base).id);
});

test("a Space carries the same boundary and its own name and colour", () => {
  const poly: Point[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];
  const s = spaceFromFill(poly, 3, "Room 101", "#00ff00");
  assert.equal(s.page, 3);
  assert.equal(s.name, "Room 101");
  assert.equal(s.color, "#00ff00");
  assert.deepEqual(s.points, poly);
});

test("Gap Close converts POINTS to the engine's raster pixels", () => {
  assert.equal(gapClosePixels(0), 0);
  assert.equal(gapClosePixels(1), FILL_SCALE);
  assert.equal(gapClosePixels(2), 2 * FILL_SCALE);
});

test("⚠ the shipped default must still be the engine's own default", () => {
  // The control has to start life as a no-op. If these drift apart, every
  // existing fill silently changes area the day the setting is introduced —
  // and the drawings that would show it are the ones nobody re-measures.
  assert.equal(
    gapClosePixels(DEFAULT_GAP_CLOSE_PTS),
    DEFAULT_FILL_OPTIONS.gapClose,
    "the default Gap Close in points must land on DEFAULT_FILL_OPTIONS.gapClose",
  );
});

test("⚠ the SETTINGS default and the engine default are the same number", () => {
  // schema.ts cannot import dynamicFillRun (pdf.js would follow it into
  // settings), so the two bounds are written out twice. This is the only thing
  // stopping them drifting — if it fails, change the schema, not this.
  assert.equal(
    DEFAULT_SETTINGS.behavior.dynamicFillGapClose,
    DEFAULT_GAP_CLOSE_PTS,
    "BehaviorObject.dynamicFillGapClose's .catch() must equal DEFAULT_GAP_CLOSE_PTS",
  );
});

test("Gap Close is clamped rather than trusted", () => {
  // Past MAX_GAP_CLOSE_PTS the dilation merges a whole floor plan into one blob
  // that still passes maxFraction — a confident wrong area, not a refusal.
  assert.equal(gapClosePixels(999), MAX_GAP_CLOSE_PTS * FILL_SCALE);
  assert.equal(gapClosePixels(-5), 0, "a negative gap must not invert the mask");
});

test("⚠ a non-finite Gap Close falls back to the default, not to zero", () => {
  // Math.min/Math.max propagate NaN instead of clamping it. Unguarded, NaN
  // reaches dilateMask, every radius comparison is false, and the walls never
  // thicken — the control would look set and do nothing. Falling back to 0
  // would be the same silence; the default is the honest recovery.
  const fallback = gapClosePixels(DEFAULT_GAP_CLOSE_PTS);
  assert.equal(gapClosePixels(Number.NaN), fallback);
  assert.equal(gapClosePixels(Number.POSITIVE_INFINITY), fallback);
});

test("§649 — one fill yields BOTH an Area and a Space, on the same boundary", () => {
  // "Automatically creates Spaces and measurement markups from any shape on the
  // content layer of a drawing." Only the measurement half was wired for two
  // sessions: spaceFromFill existed, was tested, and was called by nobody.
  const poly: Point[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  const area = areaFromFill(poly, {
    page: 4,
    layerId: null,
    author: "dev",
    subject: "Area Measurement",
    style: STYLE,
  });
  const space = spaceFromFill(poly, 4, "Space 1", "#00ff00");

  assert.equal(area.page, space.page, "both must land on the page that was clicked");
  // ⚠ The SAME boundary, not a recomputed one. A Space whose outline drifted
  // from the Area it was born with would tag markups by a shape that nothing on
  // the sheet actually draws.
  assert.deepEqual(space.points, area.points);
});
