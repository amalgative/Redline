import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas } from "@napi-rs/canvas";
import { drawStitchOverlay } from "./stitchOverlay.ts";
import { stripComments } from "../testing/stripComments.ts";
import { EMPTY_STITCH, setMatchlineStyle, setRegionStyle, type DocStitch } from "../pages/stitchDoc.ts";
import { DEFAULT_MATCHLINE_STYLE, DEFAULT_REGION_STYLE } from "../pages/stitchStyle.ts";

/**
 * STITCHING REGIONS AND MATCHLINES, ON THE SHEET — measured as INK.
 *
 * ⛔⛔ Until 2026-10-02 nothing drew them on the drawing at all. So, as with Space zones
 * (`spaceZone.test.ts`), there are two halves and the second is the one that was missing:
 * the overlay paints the right thing, **and the viewport actually calls it**.
 *
 * ⚠ Real pixels on a real canvas, not a recording of calls: the overlay goes through
 * `drawMarkup`, and what matters is what comes out the other side.
 */

const SIZE = 200;
const VP = { offsetX: 0, offsetY: 0, scale: 1 };
/** A region in the middle of the page and a matchline down its right-hand edge. */
const DOC: DocStitch = {
  ...EMPTY_STITCH,
  regions: [{ id: "r1", page: 0, points: [{ x: 40, y: 40 }, { x: 140, y: 40 }, { x: 140, y: 160 }, { x: 40, y: 160 }] }],
  matchlines: [{ id: "m1", page: 0, name: "Matchline 1", a: { x: 170, y: 40 }, b: { x: 170, y: 160 } }],
};

interface Ink { painted: number; drawn: number; count: (pred: (r: number, g: number, b: number, a: number) => boolean, box?: [number, number, number, number]) => number }

function paint(doc: DocStitch, page = 0, labels = false): Ink {
  const canvas = createCanvas(SIZE, SIZE);
  const ctx = canvas.getContext("2d") as unknown as CanvasRenderingContext2D;
  const drawn = drawStitchOverlay(ctx, doc, page, VP, { pageHeight: SIZE, labels });
  const d = (ctx as unknown as { getImageData(a: number, b: number, c: number, d: number): { data: Uint8ClampedArray } }).getImageData(0, 0, SIZE, SIZE).data;
  const count: Ink["count"] = (pred, box = [0, 0, SIZE, SIZE]) => {
    let n = 0;
    for (let y = box[1]; y < box[3]; y++) for (let x = box[0]; x < box[2]; x++) {
      const i = (y * SIZE + x) * 4;
      if (pred(d[i], d[i + 1], d[i + 2], d[i + 3])) n++;
    }
    return n;
  };
  return { painted: count((_r, _g, _b, a) => a > 0), drawn, count };
}

/** The matchline's corridor — x 164..176 — where no region ink can be. */
const LINE_BOX: [number, number, number, number] = [164, 30, 177, 170];
/** Well inside the region, clear of its outline. */
const INNER: [number, number, number, number] = [60, 60, 120, 140];
const strong = (_r: number, _g: number, _b: number, a: number) => a > 150;

test("⛔⛔ a region and a matchline put INK on the sheet — the thing that was absent", () => {
  const ink = paint(DOC);
  assert.equal(ink.drawn, 2, "the overlay reports what it painted");
  assert.ok(ink.painted > 1000, `almost nothing was painted (${ink.painted} px)`);
  // The region's wash covers its inside, lightly (fill opacity 0.1)…
  const inner = ink.count((_r, _g, _b, a) => a > 0, INNER);
  assert.equal(inner, 60 * 80, `the fill does not cover the region's inside (${inner})`);
  assert.equal(ink.count(strong, INNER), 0, "…and LIGHTLY: a region must not hide the drawing under it");
  // …its outline is firm, and blue.
  const edge = ink.count((r, _g, b, a) => a > 150 && b > 200 && r < 80, [36, 36, 145, 45]);
  assert.ok(edge > 80, `no firm outline along the region's top edge (${edge})`);
  // The matchline is in its own colour, in its own corridor, and DASHED: ink and gaps.
  const line = ink.count((r, _g, b, a) => a > 150 && r > 200 && b < 80, LINE_BOX);
  assert.ok(line > 60, `the matchline drew nothing (${line})`);
  const column = Array.from({ length: 120 }, (_, i) => ink.count(strong, [164, 40 + i, 177, 41 + i]) > 0);
  assert.ok(column.includes(true) && column.includes(false), "a dashed matchline has both ink and gaps along it");
});

test("nothing on the page, nothing painted — and the count says so", () => {
  const ink = paint(DOC, 3);
  assert.equal(ink.drawn, 0);
  assert.equal(ink.painted, 0);
  assert.equal(paint(EMPTY_STITCH).drawn, 0);
});

test("⛔ the appearance is what is DRAWN: colour, width 0, no fill", () => {
  // Colour: a green region outline, not the default blue.
  const green = paint(setRegionStyle(DOC, "r1", { ...DEFAULT_REGION_STYLE, strokeColor: "#00c000", fillColor: null }));
  assert.ok(green.count((r, g, b, a) => a > 150 && g > 150 && r < 80 && b < 80, [36, 36, 145, 45]) > 80, "the outline is not green");
  assert.equal(green.count((_r, _g, _b, a) => a > 0, INNER), 0, "fill switched off, and the inside is still painted");

  // §1783 — width 0: no outline at all, the fill alone.
  const noLine = paint(setRegionStyle(DOC, "r1", { ...DEFAULT_REGION_STYLE, strokeWidth: 0 }));
  assert.equal(noLine.count(strong, [36, 36, 145, 45]), 0, "a width of 0 still drew an outline — the renderer's half-pixel clamp");
  assert.equal(noLine.count((_r, _g, _b, a) => a > 0, INNER), 60 * 80, "…and the fill is untouched");

  // A matchline at width 0 is not drawn, and takes its NAME with it.
  const hidden = paint(setMatchlineStyle(DOC, "m1", { ...DEFAULT_MATCHLINE_STYLE, strokeWidth: 0 }), 0, true);
  assert.equal(hidden.count((_r, _g, _b, a) => a > 0, [162, 0, SIZE, SIZE]), 0, "a hidden matchline left ink, or its label, on the sheet");
  // …while a visible one is labelled when asked.
  const labelled = paint(DOC, 0, true).count(strong, [178, 60, SIZE, 140]);
  const bare = paint(DOC, 0, false).count(strong, [178, 60, SIZE, 140]);
  assert.ok(labelled > bare, `the matchline's name was not drawn (${labelled} vs ${bare})`);
});

test("a wider, solid, opaque matchline really is wider and unbroken", () => {
  const thick = paint(setMatchlineStyle(DOC, "m1", { ...DEFAULT_MATCHLINE_STYLE, strokeWidth: 8, lineStyle: "solid" }));
  const thin = paint(DOC);
  assert.ok(thick.count(strong, LINE_BOX) > 3 * thin.count(strong, LINE_BOX), "the width did not reach the canvas");
  const rows = Array.from({ length: 110 }, (_, i) => thick.count(strong, [164, 45 + i, 177, 46 + i]) > 0);
  assert.ok(rows.every(Boolean), "a SOLID matchline has gaps in it");
});

test("⛔⛔ and something CALLS it — the viewport draws the overlay, under the markups", () => {
  /*
   * ⚠ The half that was missing. A perfect overlay nobody calls is exactly where this
   * feature was. Source wiring, with comments stripped so a mention cannot satisfy it.
   */
  const src = stripComments(readFileSync(join(fileURLToPath(new URL("../../ui", import.meta.url)), "Viewport.tsx"), "utf8"));
  const call = src.indexOf("drawStitchOverlay(ctx, stitchOf(docIdRef.current), pg, pvp, { pageHeight: mh })");
  assert.ok(call > 0, "Viewport.tsx no longer draws the stitching overlay");
  assert.ok(src.lastIndexOf("useStitchStore.getState().showOnSheet", call) > 0 && call - src.lastIndexOf("useStitchStore.getState().showOnSheet", call) < 200, "…behind the Show on sheet switch");
  assert.match(src, /useStitchStore\.subscribe\(\(\) => drawMarkupsRef\.current\(\)\)/, "a change in the panel would not repaint the sheet");
  // ⚠ UNDER the markups: it must come before the calibration regions and the markup loop,
  // in the same block that draws the Space zones first.
  const zones = src.indexOf("drawSpaceZones(ctx");
  assert.ok(zones > 0 && call > zones && call - zones < 600, "the overlay is no longer drawn beside the Space zones, first in the layer");
});
