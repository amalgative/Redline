import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LEGEND_CONFIG,
  isEmptyLegend,
  layoutLegend,
  type LegendConfig,
} from "./legendPlace.ts";
import type { Legend } from "./legend.ts";

/**
 * Placing a Dynamic Legend (§141).
 *
 * ⚠ The assertion that matters most is the Y-UP one. Canonical space is anchored
 * at the CropBox with Y increasing UPWARD (HANDOFF trap 3); reading it as screen
 * coordinates puts every "top" legend at the bottom of the sheet, which looks
 * like a placement bug rather than a space-conversion one — the same mistake
 * Batch Apply Stamp's anchors carry a warning about, and the one that shipped the
 * composed stitch render upside down.
 */

/** A fixed-width measurer, so the geometry is arithmetic rather than a guess. */
const measure = (text: string, fs: number) => text.length * fs * 0.5;

const legend = (n: number, hidden = 0): Legend => ({
  rows: Array.from({ length: n }, (_, i) => ({
    subject: `Subject ${i + 1}`,
    color: "#ff0000",
    count: i + 1,
    total: `${(i + 1) * 10} SF`,
  })),
  hiddenRows: hidden,
});

const cfg = (over: Partial<LegendConfig> = {}): LegendConfig => ({
  ...DEFAULT_LEGEND_CONFIG,
  enabled: true,
  ...over,
});

const PAGE = { width: 612, height: 792 };

test("⚠ Y-UP: a top anchor is the GREATER y, not the smaller", () => {
  const top = layoutLegend(legend(3), cfg({ anchor: "topRight" }), PAGE, measure);
  const bottom = layoutLegend(legend(3), cfg({ anchor: "bottomRight" }), PAGE, measure);
  assert.ok(top && bottom);
  if (!top || !bottom) return;
  assert.ok(
    top.y > bottom.y,
    `top (${top.y}) must sit above bottom (${bottom.y}) in canonical space`,
  );
  // And the top box's TOP edge is a margin below the page top.
  assert.equal(top.y + top.height, PAGE.height - DEFAULT_LEGEND_CONFIG.margin);
  assert.equal(bottom.y, DEFAULT_LEGEND_CONFIG.margin);
});

test("every anchor lands inside the page, margin respected", () => {
  const anchors = [
    "topLeft", "topCenter", "topRight",
    "midLeft", "center", "midRight",
    "bottomLeft", "bottomCenter", "bottomRight",
  ] as const;
  for (const anchor of anchors) {
    const box = layoutLegend(legend(4), cfg({ anchor }), PAGE, measure);
    assert.ok(box, `${anchor} produced nothing`);
    if (!box) continue;
    assert.ok(box.x >= 0 && box.y >= 0, `${anchor} escaped the page origin`);
    assert.ok(box.x + box.width <= PAGE.width + 1e-9, `${anchor} overflowed the width`);
    assert.ok(box.y + box.height <= PAGE.height + 1e-9, `${anchor} overflowed the height`);
  }
});

test("the box is as wide as its WIDEST row, so nothing is clipped", () => {
  const narrow = layoutLegend(legend(1), cfg(), PAGE, measure);
  const wide: Legend = {
    rows: [{ subject: "A very much longer subject name indeed", color: "#000", count: 1, total: "1 SF" }],
    hiddenRows: 0,
  };
  const wideBox = layoutLegend(wide, cfg(), PAGE, measure);
  assert.ok(narrow && wideBox);
  if (!narrow || !wideBox) return;
  assert.ok(wideBox.width > narrow.width);
});

test("⚠ rows beyond maxRows are counted, never silently dropped", () => {
  const box = layoutLegend(legend(10), cfg({ maxRows: 4 }), PAGE, measure);
  assert.ok(box);
  if (!box) return;
  assert.equal(box.rows.length, 4);
  assert.equal(box.hiddenRows, 6, "the other six must be announced");
});

test("hidden rows already reported by buildLegend are ADDED, not replaced", () => {
  // `buildLegend` caps too, so both counts are real and dropping either would
  // under-report what the sheet is not showing.
  const box = layoutLegend(legend(3, 5), cfg({ maxRows: 2 }), PAGE, measure);
  assert.ok(box);
  if (!box) return;
  assert.equal(box.hiddenRows, 6, "5 already hidden + 1 trimmed here");
});

test("an empty legend lays out nothing rather than an empty box", () => {
  assert.equal(layoutLegend({ rows: [], hiddenRows: 0 }, cfg(), PAGE, measure), null);
});

test("a taller legend is taller, and the title costs a line", () => {
  const withTitle = layoutLegend(legend(3), cfg({ title: "Legend" }), PAGE, measure);
  const without = layoutLegend(legend(3), cfg({ title: "" }), PAGE, measure);
  assert.ok(withTitle && without);
  if (!withTitle || !without) return;
  assert.ok(Math.abs(withTitle.height - without.height - withTitle.rowHeight) < 1e-9);
});

test("isEmptyLegend gates the export path", () => {
  assert.equal(isEmptyLegend(null), true);
  assert.equal(isEmptyLegend(undefined), true);
  assert.equal(isEmptyLegend(DEFAULT_LEGEND_CONFIG), true, "disabled by default");
  assert.equal(isEmptyLegend(cfg()), false);
});

test("⚠ the default is DISABLED — a legend must be asked for", () => {
  // It writes ink onto every exported sheet. Defaulting it on would silently
  // change what every existing document exports as.
  assert.equal(DEFAULT_LEGEND_CONFIG.enabled, false);
});
