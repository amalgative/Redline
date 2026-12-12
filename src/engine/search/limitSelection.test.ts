import { test } from "node:test";
import assert from "node:assert/strict";
import { eraseSubpaths } from "./limitSelection.ts";
import { subpathsFromOperatorList } from "../geometry/contentPoints.ts";
import type { Gray } from "./visualMatch.ts";
import type { SubpathBounds } from "../geometry/contentPoints.ts";

/** All-paper raster. */
const paper = (w: number, h: number): Gray => ({
  data: new Float32Array(w * h).fill(255),
  width: w,
  height: h,
});

const ink = (img: Gray, x: number, y: number) => {
  img.data[y * img.width + x] = 0;
};
const at = (img: Gray, x: number, y: number) => img.data[y * img.width + x];

/** scale 1, page 100pt tall — so canonical (x, y) is raster (x, 100 - y). */
const OPTS = { scale: 1, heightPts: 100, radius: 1 };

const sub = (points: { x: number; y: number }[]): SubpathBounds => ({
  minX: Math.min(...points.map((p) => p.x)),
  minY: Math.min(...points.map((p) => p.y)),
  maxX: Math.max(...points.map((p) => p.x)),
  maxY: Math.max(...points.map((p) => p.y)),
  points,
});

// ── selective vertex keeping ────────────────────────────────────────────────

const OPS = { save: 1, restore: 2, transform: 3, constructPath: 4, moveTo: 10, lineTo: 11, curveTo: 12, curveTo2: 13, curveTo3: 14, rectangle: 15, closePath: 16 };
const path = (pathOps: number[], coords: number[]) => ({ fnArray: [OPS.constructPath], argsArray: [[pathOps, coords]] });

test("⚠ vertices are kept ONLY for subpaths meeting the selection", () => {
  // Keeping them for every subpath on a page with tens of thousands is how a
  // search option becomes a memory problem.
  const opList = {
    fnArray: [OPS.constructPath, OPS.constructPath],
    argsArray: [
      [[OPS.moveTo, OPS.lineTo], [0, 0, 10, 10]], // inside
      [[OPS.moveTo, OPS.lineTo], [900, 900, 910, 910]], // far away
    ],
  };
  const { subpaths } = subpathsFromOperatorList(opList, OPS, {
    keepVerticesIn: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
  });
  assert.equal(subpaths.length, 2);
  assert.ok(subpaths[0].points, "the one meeting the selection keeps its geometry");
  assert.equal(subpaths[1].points, undefined, "the distant one does not");
});

test("without a selection, no vertices are kept at all", () => {
  const { subpaths } = subpathsFromOperatorList(path([OPS.moveTo, OPS.lineTo], [0, 0, 5, 5]), OPS);
  assert.equal(subpaths[0].points, undefined);
});

test("a subpath merely CROSSING the selection keeps its geometry", () => {
  // This is the case the whole feature is for: a wall passing through the box.
  const { subpaths } = subpathsFromOperatorList(
    path([OPS.moveTo, OPS.lineTo], [-500, 50, 500, 50]),
    OPS,
    { keepVerticesIn: { minX: 0, minY: 0, maxX: 100, maxY: 100 } },
  );
  assert.ok(subpaths[0].points);
  assert.equal(subpaths[0].points!.length, 2);
});

test("vertices do not leak between subpaths", () => {
  const opList = {
    fnArray: [OPS.constructPath],
    argsArray: [[[OPS.moveTo, OPS.lineTo, OPS.moveTo, OPS.lineTo], [0, 0, 5, 5, 20, 20, 25, 25]]],
  };
  const { subpaths } = subpathsFromOperatorList(opList, OPS, {
    keepVerticesIn: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
  });
  assert.equal(subpaths.length, 2);
  assert.equal(subpaths[0].points!.length, 2);
  assert.equal(subpaths[1].points!.length, 2, "not four");
});

// ── erasing ─────────────────────────────────────────────────────────────────

test("a line is painted back to paper", () => {
  const img = paper(40, 40);
  for (let x = 5; x <= 30; x++) ink(img, x, 20); // raster row 20
  // Canonical y for raster row 20 on a 100pt page is 80.
  eraseSubpaths(img, [sub([{ x: 5, y: 80 }, { x: 30, y: 80 }])], OPTS);
  for (let x = 5; x <= 30; x++) assert.equal(at(img, x, 20), 255, `x=${x} survived`);
});

test("⚠ THE test: erasing a wall must not erase the symbol it crosses", () => {
  // A wall's bounding box covers the whole selection. Masking by bounds would
  // remove the very thing being searched for; erasing its geometry must not.
  const img = paper(60, 60);
  for (let x = 0; x < 60; x++) ink(img, x, 30); // the wall, raster row 30
  // The symbol: a small block well clear of the wall.
  for (let y = 5; y <= 12; y++) for (let x = 5; x <= 12; x++) ink(img, x, y);

  eraseSubpaths(img, [sub([{ x: 0, y: 70 }, { x: 59, y: 70 }])], OPTS); // row 30

  for (let x = 0; x < 60; x++) assert.equal(at(img, x, 30), 255, "the wall is gone");
  let symbolInk = 0;
  for (let y = 5; y <= 12; y++) for (let x = 5; x <= 12; x++) if (at(img, x, y) === 0) symbolInk++;
  assert.equal(symbolInk, 64, "every pixel of the symbol survives");
});

test("⚠ the Y-flip is applied — erasing near the page TOP clears a LOW raster row", () => {
  // Getting this backwards erases a mirrored band, which on a symmetric sheet
  // looks like it worked.
  const img = paper(20, 20);
  for (let x = 0; x < 20; x++) ink(img, x, 2);
  eraseSubpaths(img, [sub([{ x: 0, y: 98 }, { x: 19, y: 98 }])], { ...OPTS, heightPts: 100 });
  assert.equal(at(img, 10, 2), 255, "row 2 is canonical y=98, near the top");
});

test("a wider radius erases more, so a thick line can be fully removed", () => {
  const thin = paper(20, 20);
  const thick = paper(20, 20);
  for (const img of [thin, thick]) for (let y = 8; y <= 12; y++) for (let x = 0; x < 20; x++) ink(img, x, y);
  eraseSubpaths(thin, [sub([{ x: 0, y: 90 }, { x: 19, y: 90 }])], { ...OPTS, radius: 0 });
  eraseSubpaths(thick, [sub([{ x: 0, y: 90 }, { x: 19, y: 90 }])], { ...OPTS, radius: 3 });
  const left = (img: Gray) => [...img.data].filter((v) => v === 0).length;
  assert.ok(left(thick) < left(thin), "a wider stroke removes more of the line");
  assert.equal(left(thick), 0, "radius 3 clears a 5px line entirely");
});

test("a diagonal is erased without gaps", () => {
  const img = paper(40, 40);
  for (let i = 0; i < 30; i++) ink(img, i + 5, i + 5);
  eraseSubpaths(img, [sub([{ x: 5, y: 95 }, { x: 34, y: 66 }])], { ...OPTS, radius: 1 });
  let survivors = 0;
  for (let i = 0; i < 30; i++) if (at(img, i + 5, i + 5) === 0) survivors++;
  assert.equal(survivors, 0, "a whole-pixel walk would leave a dotted line behind");
});

test("a subpath with no kept vertices is skipped", () => {
  const img = paper(20, 20);
  ink(img, 10, 10);
  eraseSubpaths(img, [{ minX: 0, minY: 0, maxX: 20, maxY: 20 }], OPTS);
  assert.equal(at(img, 10, 10), 0, "nothing to erase without geometry");
});

test("erasing outside the raster does not throw or wrap", () => {
  const img = paper(10, 10);
  ink(img, 0, 0);
  eraseSubpaths(img, [sub([{ x: -500, y: 500 }, { x: 500, y: 500 }])], OPTS);
  assert.equal(at(img, 0, 0), 0, "an off-raster line touches nothing");
});

// ── erasing the CROPPED TEMPLATE rather than the shared page raster ─────────

test("⚠ originX/originY put the erase on the CROP, not the full page", () => {
  // The template is cropped out of the full-page raster, and `runVisualSearch`
  // reuses that same raster as the source page's own scan. Erasing without the
  // crop origin writes at full-page coordinates — which on a template taken from
  // the middle of a sheet is off the edge of the crop entirely, so nothing is
  // erased and the intruder stays in the template.
  const crop = paper(20, 20);
  // A wall at canonical y=70 running across, on a page 100pt tall → raster row 30.
  // The crop starts at raster (40, 25), so inside the crop that is row 5.
  eraseSubpaths(
    crop,
    [sub([{ x: 40, y: 70 }, { x: 59, y: 70 }])],
    { ...OPTS, radius: 0, originX: 40, originY: 25 },
  );
  assert.equal(at(crop, 0, 5), 255, "row 5 of the crop is where that wall lands");
  assert.equal(at(crop, 19, 5), 255);
});

test("the same subpath WITHOUT an origin misses the crop completely", () => {
  // The bug this guards: coordinates that look plausible and land nowhere.
  const crop = paper(20, 20);
  for (let i = 0; i < crop.data.length; i++) crop.data[i] = 0; // all ink
  eraseSubpaths(crop, [sub([{ x: 40, y: 70 }, { x: 59, y: 70 }])], { ...OPTS, radius: 0 });
  let cleared = 0;
  for (let i = 0; i < crop.data.length; i++) if (crop.data[i] === 255) cleared++;
  assert.equal(cleared, 0, "without an origin the stroke is outside the crop and erases nothing");
});

test("origin defaults to (0,0), so a full-page erase is unchanged", () => {
  const a = paper(60, 100);
  const b = paper(60, 100);
  const s = [sub([{ x: 5, y: 80 }, { x: 30, y: 80 }])];
  eraseSubpaths(a, s, OPTS);
  eraseSubpaths(b, s, { ...OPTS, originX: 0, originY: 0 });
  assert.deepEqual(Array.from(a.data), Array.from(b.data));
});
