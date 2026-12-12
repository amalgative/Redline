import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_MATCHLINE_STYLE,
  DEFAULT_REGION_STYLE,
  HATCH_SCALE_MAX,
  HATCH_SCALE_MIN,
  LINE_WIDTH_MAX,
  matchlineStyle,
  regionStyle,
  resolveStitchStyle,
  stitchOverlayMarkups,
  storedStitchStyle,
} from "./stitchStyle.ts";
import { EMPTY_STITCH, parseDocStitch, setMatchlineStyle, setRegionStyle, type DocStitch } from "./stitchDoc.ts";

/**
 * How a stitching region or matchline LOOKS — `Feature_list.md` §1762-1785.
 *
 * This file pins the MODEL: what a stored style resolves to, what is stored, and what the
 * renderer is handed. That anything is DRAWN is `render/stitchOverlay.test.ts` (real ink)
 * and `tools/canvas-drive/probe-stitching.mjs` (the sheet, with real drags).
 */

const SQUARE = [{ x: 10, y: 10 }, { x: 60, y: 10 }, { x: 60, y: 50 }, { x: 10, y: 50 }];
const DOC: DocStitch = {
  ...EMPTY_STITCH,
  regions: [{ id: "r1", page: 0, points: SQUARE }, { id: "r2", page: 1, points: SQUARE }],
  matchlines: [{ id: "m1", page: 0, name: "Matchline 1", a: { x: 60, y: 10 }, b: { x: 60, y: 50 } }],
};

test("an untouched item has the default look, and stores NOTHING", () => {
  assert.deepEqual(regionStyle({}), DEFAULT_REGION_STYLE);
  assert.deepEqual(matchlineStyle({}), DEFAULT_MATCHLINE_STYLE);
  assert.equal(storedStitchStyle(DEFAULT_REGION_STYLE, DEFAULT_REGION_STYLE), undefined);
  // ⚠ Setting an item BACK to the default removes its `style` key entirely — an untouched
  // file must stay byte-for-byte what it was, and "Reset" must really be a reset.
  const changed = setRegionStyle(DOC, "r1", { ...DEFAULT_REGION_STYLE, strokeColor: "#ff0000" });
  assert.deepEqual(changed.regions[0].style, { strokeColor: "#ff0000" }, "only the difference is stored");
  const back = setRegionStyle(changed, "r1", { ...DEFAULT_REGION_STYLE });
  assert.ok(!("style" in back.regions[0]), "a region reset to the default still carried a style key");
  assert.equal(changed.regions[1].style, undefined, "⚠ the OTHER region was restyled too");
});

test("⛔ every number is clamped at the ONE reader — a hand-edited file cannot reach the canvas raw", () => {
  const s = resolveStitchStyle(
    { strokeWidth: 9999, strokeOpacity: 40, fillOpacity: -3, hatch: "diagonal", hatchScale: 99 },
    DEFAULT_REGION_STYLE,
  );
  assert.equal(s.strokeWidth, LINE_WIDTH_MAX);
  assert.equal(s.strokeOpacity, 1);
  assert.equal(s.fillOpacity, 0);
  assert.equal(s.hatchScale, HATCH_SCALE_MAX);
  assert.equal(resolveStitchStyle({ hatch: "diagonal", hatchScale: 0.01 }, DEFAULT_REGION_STYLE).hatchScale, HATCH_SCALE_MIN);
  // Not numbers at all: the default stands, field by field.
  const junk = resolveStitchStyle({ strokeWidth: Number.NaN, strokeOpacity: "1", fillOpacity: null, hatchScale: Number.POSITIVE_INFINITY }, DEFAULT_REGION_STYLE);
  assert.equal(junk.strokeWidth, DEFAULT_REGION_STYLE.strokeWidth);
  assert.equal(junk.strokeOpacity, DEFAULT_REGION_STYLE.strokeOpacity);
  assert.equal(junk.fillOpacity, DEFAULT_REGION_STYLE.fillOpacity);
  assert.equal(junk.hatchScale, undefined);
});

test("⚠ one bad value does not cost the rest of the style", () => {
  const s = resolveStitchStyle({ strokeColor: "red; drop table", lineStyle: "wavy", hatch: "plaid", fillColor: "#00FF00", strokeWidth: 3 }, DEFAULT_REGION_STYLE);
  assert.equal(s.strokeColor, DEFAULT_REGION_STYLE.strokeColor, "a colour that is not #rrggbb is refused — it lands in a canvas style");
  assert.equal(s.lineStyle, DEFAULT_REGION_STYLE.lineStyle);
  assert.equal(s.hatch, undefined, "a hatch this build does not know is no hatch, not a crash");
  assert.equal(s.fillColor, "#00ff00", "…while the good values beside them are kept");
  assert.equal(s.strokeWidth, 3);
  // Not an object at all.
  for (const raw of [null, undefined, "blue", 7, []]) assert.deepEqual(resolveStitchStyle(raw, DEFAULT_REGION_STYLE), DEFAULT_REGION_STYLE);
});

test("⛔ 'switched OFF' survives a save — no fill, no hatch and no highlight are values, not absences", () => {
  // The default region HAS a fill. Turning it off must not come back on at the next open.
  const off = storedStitchStyle({ ...DEFAULT_REGION_STYLE, fillColor: null }, DEFAULT_REGION_STYLE);
  assert.deepEqual(off, { fillColor: null });
  assert.equal(resolveStitchStyle(JSON.parse(JSON.stringify(off)), DEFAULT_REGION_STYLE).fillColor, null);
  // A hatch and Highlight turned on, then off again, against a base that has neither.
  const on = { ...DEFAULT_REGION_STYLE, hatch: "cross" as const, highlight: true };
  const stored = storedStitchStyle(on, DEFAULT_REGION_STYLE)!;
  assert.deepEqual(stored, { hatch: "cross", highlight: true });
  const reread = resolveStitchStyle(JSON.parse(JSON.stringify(stored)), DEFAULT_REGION_STYLE);
  assert.equal(reread.hatch, "cross");
  assert.equal(reread.highlight, true);
  assert.equal(storedStitchStyle({ ...on, hatch: undefined, highlight: undefined }, DEFAULT_REGION_STYLE), undefined, "off again is the default again");
});

test("⛔ a MATCHLINE is a line — no fill, no hatch, no highlight, no revision cloud, whatever is stored", () => {
  const s = matchlineStyle({ style: { fillColor: "#00ff00", fillOpacity: 1, hatch: "cross", hatchScale: 2, highlight: true, lineStyle: "cloud", strokeColor: "#123456" } });
  assert.equal(s.fillColor, null);
  assert.equal(s.fillOpacity, 0);
  assert.ok(!("hatch" in s) && !("hatchScale" in s) && !("highlight" in s));
  assert.equal(s.lineStyle, DEFAULT_MATCHLINE_STYLE.lineStyle, "a cloud is an outline for a closed shape");
  assert.equal(s.strokeColor, "#123456", "…and what a line CAN have is kept");
  // The store's writer stores the difference from the MATCHLINE default.
  const d = setMatchlineStyle(DOC, "m1", { ...DEFAULT_MATCHLINE_STYLE, strokeWidth: 4 });
  assert.deepEqual(d.matchlines[0].style, { strokeWidth: 4 });
});

test("the renderer is handed a polygon per region and a line per matchline — this page's only, regions first", () => {
  const items = stitchOverlayMarkups(DOC, 0) as unknown as Record<string, unknown>[];
  assert.deepEqual(items.map((m) => [m.type, m.id]), [["polygon", "stitch:region:r1"], ["line", "stitch:matchline:m1"]]);
  assert.equal(stitchOverlayMarkups(DOC, 1).length, 1, "page 2 has one region and no matchline");
  assert.equal(stitchOverlayMarkups(DOC, 7).length, 0);
  const [poly, line] = items;
  assert.equal(poly.strokeColor, DEFAULT_REGION_STYLE.strokeColor);
  assert.equal(poly.fillColor, DEFAULT_REGION_STYLE.fillColor);
  assert.deepEqual([line.x1, line.y1, line.x2, line.y2], [60, 10, 60, 50], "endpoints as drawn — never normalised (stitch.ts joins START to START)");
  assert.equal(line.lineStyle, "dashed");
  // ⚠ A region with fewer than three points encloses nothing and is not handed over.
  assert.equal(stitchOverlayMarkups({ regions: [{ id: "x", page: 0, points: SQUARE.slice(0, 2) }], matchlines: [] }, 0).length, 0);
});

test("⛔ §1783 — a line width of 0 draws NO line: outline-off for a region, nothing at all for a matchline", () => {
  const d = setMatchlineStyle(setRegionStyle(DOC, "r1", { ...DEFAULT_REGION_STYLE, strokeWidth: 0 }), "m1", { ...DEFAULT_MATCHLINE_STYLE, strokeWidth: 0 });
  const items = stitchOverlayMarkups(d, 0) as unknown as Record<string, unknown>[];
  // ⚠ The renderer clamps a stroke to half a pixel, so 0 must be SAID as outline off…
  assert.deepEqual(items.map((m) => m.type), ["polygon"], "a zero-width matchline was still handed to the renderer");
  assert.equal(items[0].noStroke, true);
  // …and the control: at any real width it is not.
  assert.equal((stitchOverlayMarkups(DOC, 0)[0] as unknown as Record<string, unknown>).noStroke, undefined);
  // An invisible LINE opacity is the same answer for a matchline.
  const clear = setMatchlineStyle(DOC, "m1", { ...DEFAULT_MATCHLINE_STYLE, strokeOpacity: 0 });
  assert.equal(stitchOverlayMarkups(clear, 0).filter((m) => m.type === "line").length, 0);
});

test("a hatch and Highlight ride on the FILL — with no fill, neither is drawn", () => {
  const hatched = setRegionStyle(DOC, "r1", { ...DEFAULT_REGION_STYLE, hatch: "diagonal", hatchScale: 1.5, highlight: true });
  const m = stitchOverlayMarkups(hatched, 0)[0] as unknown as Record<string, unknown>;
  assert.equal(m.hatch, "diagonal");
  assert.equal(m.hatchScale, 1.5);
  assert.equal(m.blend, "multiply", "Highlight is the multiply blend the highlighter uses");
  const hollow = setRegionStyle(DOC, "r1", { ...DEFAULT_REGION_STYLE, fillColor: null, hatch: "diagonal" });
  const h = stitchOverlayMarkups(hollow, 0)[0] as unknown as Record<string, unknown>;
  assert.equal(h.fillColor, null);
  assert.equal(h.hatch, undefined, "a hatch over no fill has nothing to be drawn in");
});

test("⚠ the saved file's `style` is kept only when it is an OBJECT — and still not trusted", () => {
  const parsed = parseDocStitch({
    regions: [
      { id: "a", page: 0, points: SQUARE, style: { strokeColor: "#abcdef", strokeWidth: 500 } },
      { id: "b", page: 0, points: SQUARE, style: "blue" },
      { id: "c", page: 0, points: SQUARE, style: ["#ff0000"] },
    ],
    matchlines: [{ id: "m", page: 0, name: "M", a: { x: 0, y: 0 }, b: { x: 1, y: 1 }, style: { strokeWidth: 3 } }],
  })!;
  assert.deepEqual(parsed.regions[0].style, { strokeColor: "#abcdef", strokeWidth: 500 }, "an object is carried as it was written");
  assert.equal(regionStyle(parsed.regions[0]).strokeWidth, LINE_WIDTH_MAX, "…and clamped where it is READ");
  assert.ok(!("style" in parsed.regions[1]) && !("style" in parsed.regions[2]), "a string or an array in that slot was kept");
  assert.deepEqual(parsed.matchlines[0].style, { strokeWidth: 3 });
  // A file written before any of this has no style at all, and reads as before.
  assert.ok(!("style" in parseDocStitch({ regions: [{ id: "a", page: 0, points: SQUARE }], matchlines: [] })!.regions[0]));
});
