import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_LEGEND_OPTIONS, buildLegend } from "./legend.ts";
import type { Markup } from "../scene/markup.ts";
import type { Units } from "../settings/schema.ts";

/**
 * Uncalibrated throughout unless a test says otherwise: the totals then come
 * back in raw points, which keeps the arithmetic checkable by hand while still
 * exercising the real `computeMeasurement` path.
 */

const UNITS = { system: "imperial" } as unknown as Units;

const base = {
  page: 0, layerId: null, author: "t", createdAt: 0,
  strokeColor: "#ff0000", strokeWidth: 1, strokeOpacity: 1,
  fillColor: null, fillOpacity: 0.2, lineStyle: "solid" as const,
};

const len = (id: string, subject: string, x2: number, over: object = {}): Markup =>
  ({ ...base, id, subject, type: "length", x1: 0, y1: 0, x2, y2: 0, ...over }) as unknown as Markup;

const areaSq = (id: string, subject: string, side: number, over: object = {}): Markup =>
  ({
    ...base, id, subject, type: "area",
    points: [{ x: 0, y: 0 }, { x: side, y: 0 }, { x: side, y: side }, { x: 0, y: side }],
    ...over,
  }) as unknown as Markup;

const note = (id: string, subject: string, over: object = {}): Markup =>
  ({ ...base, id, subject, type: "note", x: 0, y: 0, width: 20, height: 20, content: "n", ...over }) as unknown as Markup;

// ── grouping ────────────────────────────────────────────────────────────────

test("one row per subject, with a count", () => {
  const { rows } = buildLegend(
    [len("a", "Wall", 10), len("b", "Wall", 20), areaSq("c", "Slab", 10)],
    undefined,
    UNITS,
  );
  assert.equal(rows.length, 2);
  const wall = rows.find((r) => r.subject === "Wall")!;
  assert.equal(wall.count, 2);
});

test("lengths in a subject are SUMMED — the point of a legend", () => {
  const { rows } = buildLegend([len("a", "Wall", 10), len("b", "Wall", 30)], undefined, UNITS);
  assert.equal(rows[0].total, "40.0 pt");
});

test("areas are summed too", () => {
  const { rows } = buildLegend([areaSq("a", "Slab", 10), areaSq("b", "Slab", 20)], undefined, UNITS);
  assert.equal(rows[0].total, "500.0 pt²", "100 + 400");
});

test("⚠ a subject holding BOTH lengths and areas reports both", () => {
  // Picking one would quietly discard half the takeoff for that subject.
  const { rows } = buildLegend([len("a", "Mixed", 10), areaSq("b", "Mixed", 10)], undefined, UNITS);
  assert.equal(rows[0].total, "10.0 pt · 100.0 pt²");
});

test("markups that measure nothing get a count and no total", () => {
  const { rows } = buildLegend([note("a", "Comment"), note("b", "Comment")], undefined, UNITS);
  assert.equal(rows[0].count, 2);
  assert.equal(rows[0].total, null, "a note has no quantity to invent");
});

test("a blank subject is labelled rather than left empty", () => {
  const { rows } = buildLegend([len("a", "", 10), len("b", "   ", 20)], undefined, UNITS);
  assert.equal(rows.length, 1, "blank and whitespace are the same bucket");
  assert.equal(rows[0].subject, "(no subject)");
});

// ── what the legend must not do ─────────────────────────────────────────────

test("⚠ hidden markups are excluded — the legend matches what is on the sheet", () => {
  const { rows } = buildLegend(
    [len("a", "Wall", 10), len("b", "Wall", 90, { hidden: true })],
    undefined,
    UNITS,
  );
  assert.equal(rows[0].count, 1);
  assert.equal(rows[0].total, "10.0 pt", "a hidden 90 must not be in the total");
});

test("⚠ the total comes through computeMeasurement, so SLOPE is already in it", () => {
  // A legend that recomputed geometry itself would disagree with the label on
  // the very same markup.
  const flat = buildLegend([len("a", "Roof", 100)], undefined, UNITS).rows[0].total;
  const sloped = buildLegend(
    [len("a", "Roof", 100, { slope: { unit: "pitch", value: 12 } })],
    undefined,
    UNITS,
  ).rows[0].total;
  assert.equal(flat, "100.0 pt");
  assert.equal(sloped, `${(100 * Math.SQRT2).toFixed(1)} pt`);
});

test("⚠ CUTOUTS are already in the area total too", () => {
  const gross = buildLegend([areaSq("a", "Slab", 100)], undefined, UNITS).rows[0].total;
  const net = buildLegend(
    [areaSq("a", "Slab", 100, {
      cutouts: [[{ x: 10, y: 10 }, { x: 20, y: 10 }, { x: 20, y: 20 }, { x: 10, y: 20 }]],
    })],
    undefined,
    UNITS,
  ).rows[0].total;
  assert.equal(gross, "10000.0 pt²");
  assert.equal(net, "9900.0 pt²");
});

// ── presentation ────────────────────────────────────────────────────────────

test("the swatch is the commonest colour in a mixed row", () => {
  const { rows } = buildLegend(
    [
      len("a", "Wall", 10, { strokeColor: "#0000ff" }),
      len("b", "Wall", 10, { strokeColor: "#0000ff" }),
      len("c", "Wall", 10, { strokeColor: "#ff0000" }),
    ],
    undefined,
    UNITS,
  );
  assert.equal(rows[0].color, "#0000ff");
});

test("biggest groups come first — a legend is read for what dominates", () => {
  const { rows } = buildLegend(
    [len("a", "Few", 10), len("b", "Many", 10), len("c", "Many", 10), len("d", "Many", 10)],
    undefined,
    UNITS,
  );
  assert.deepEqual(rows.map((r) => r.subject), ["Many", "Few"]);
});

test("ties break alphabetically, so the order is stable between renders", () => {
  const { rows } = buildLegend([len("a", "Zed", 10), len("b", "Alpha", 10)], undefined, UNITS);
  assert.deepEqual(rows.map((r) => r.subject), ["Alpha", "Zed"]);
});

test("measurementsOnly drops the rows with nothing to total", () => {
  const ms = [len("a", "Wall", 10), note("b", "Comment")];
  assert.equal(buildLegend(ms, undefined, UNITS).rows.length, 2);
  const only = buildLegend(ms, undefined, UNITS, { measurementsOnly: true });
  assert.deepEqual(only.rows.map((r) => r.subject), ["Wall"]);
});

test("⚠ maxRows reports what it hid rather than silently truncating", () => {
  const ms = Array.from({ length: 8 }, (_, i) => len(`m${i}`, `S${i}`, 10));
  const l = buildLegend(ms, undefined, UNITS, { maxRows: 3 });
  assert.equal(l.rows.length, 3);
  assert.equal(l.hiddenRows, 5, "the overlay can say '+5 more' instead of lying");
});

test("nothing on the page is an empty legend, not a crash", () => {
  const l = buildLegend([], undefined, UNITS);
  assert.deepEqual(l.rows, []);
  assert.equal(l.hiddenRows, 0);
});

test("defaults keep every row and cap at a readable height", () => {
  assert.equal(DEFAULT_LEGEND_OPTIONS.measurementsOnly, false);
  assert.equal(DEFAULT_LEGEND_OPTIONS.maxRows, 20);
});
