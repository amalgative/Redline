import { test } from "node:test";
import assert from "node:assert/strict";
import { DESCENT_RATIO, textMarkupsForCheckedHits } from "./textMarkupChecked.ts";
import type { SearchHit } from "./textSearch.ts";
import type { TextMarkupStyle } from "../scene/markup.ts";

/**
 * §1426-1432 — Highlight / Underline / Squiggly / Strikethrough Checked.
 *
 * ⚠ Swept across all four styles rather than checked on one, per the file this
 * feature already burned once: `xfdf.ts`'s `StrikeOut` mapping round-tripped
 * wrong while the other three were fine, and a single-style test would have
 * passed.
 */

const ALL: TextMarkupStyle[] = ["highlight", "underline", "strikeout", "squiggly"];

const hit = (over: Partial<SearchHit> = {}): SearchHit =>
  ({
    id: "h1", docId: "d", page: 0, source: "page", match: "A-101", snippet: "A-101",
    snippetStart: 0, snippetEnd: 5,
    rects: [{ minX: 10, minY: 20, maxX: 60, maxY: 32 }],
    bounds: { minX: 10, minY: 20, maxX: 60, maxY: 32 },
    ...over,
  }) as unknown as SearchHit;

const run = (hits: SearchHit[], style: TextMarkupStyle = "highlight") =>
  textMarkupsForCheckedHits(hits, style, "L1", (i) => `m${i}`, 1000);

test("§1426 — one markup per hit, on the hit's own page and rect", () => {
  const { markups } = run([hit()]);
  assert.equal(markups.length, 1);
  const m = markups[0] as unknown as Record<string, number | string>;
  assert.equal(m.page, 0);
  assert.equal(m.x, 10);
  assert.equal(m.width, 50);
  // ⚠ The horizontal extent is the run's; the vertical is NOT — the box reaches
  // below the run's own bottom, which is the baseline. The test below owns that.
  assert.equal((m.y as number) + (m.height as number), 32, "the box still tops out at the run's cap line");
  assert.equal(m.layerId, "L1");
});

test("⚠⚠ the quad reaches BELOW the baseline, or the decorations sit in the letters", () => {
  /**
   * A search rect stops at the BASELINE: `getPageTextRuns` builds a run at
   * `y = transform[5]` with `height` the em, so `minY` IS the baseline and the
   * rect holds no descender. A text-markup quad means descender-to-ascender
   * everywhere else — it is what our own importer reads out of a Revu file, and
   * what the renderer's 0.92/0.55 placement fractions are written against.
   *
   * ⚠⚠ The bug this pins, measured on canvas before the fix: the underline for
   * "Sheet" on sample.pdf p1 landed 6.5px ABOVE a baseline 50px below the cap
   * line — it read as a strikethrough — and the squiggly rode across the glyph
   * bottoms. Nothing was wrong with the renderer; the two producers of a
   * text-markup box disagreed about what the box meant.
   *
   * ⚠ Asserted as a RATIO of the run height, not as 14.4. The constant is the
   * thing under test; a literal here would restate the code and go on passing if
   * someone changed it to zero.
   */
  const RUN = { minY: 20, maxY: 32 };
  const runHeight = RUN.maxY - RUN.minY;
  for (const style of ALL) {
    const [m] = run([hit()], style).markups as unknown as Record<string, number>[];
    assert.equal(m.y + m.height, RUN.maxY, `${style}: the top of the box moved`);
    assert.ok(m.y < RUN.minY, `${style}: the box stops at the baseline — descenders fall outside it`);
    assert.equal(
      +((RUN.minY - m.y) / runHeight).toFixed(4),
      DESCENT_RATIO,
      `${style}: descent allowance is not ${DESCENT_RATIO} of the run height`,
    );
    // The anchor must follow the box, or the markup exports centred on a box it
    // no longer occupies.
    assert.equal(m.anchorY, m.y + m.height / 2, `${style}: anchorY did not follow the box`);
  }
});

test("⚠⚠ ONE MARKUP PER RECT — a wrapped match must not span the gap", () => {
  // The failure this prevents: a term broken across two lines becomes a single
  // box covering both lines AND the blank between them, so an underline runs
  // through empty space and a strikeout crosses text that never matched.
  const wrapped = hit({
    rects: [
      { minX: 400, minY: 100, maxX: 460, maxY: 112 },
      { minX: 10, minY: 80, maxX: 40, maxY: 92 },
    ],
  });
  const { markups } = run([wrapped]);
  assert.equal(markups.length, 2, "the two runs were merged into one box");
  /**
   * ⚠ Asserted as "one box per run, each sitting on its own run" rather than as
   * the pair [80, 100]. Those literals were the runs' `minY` copied straight
   * through, so the assertion only ever restated the assignment — and it broke
   * the moment the box gained its descent allowance, for a change that has
   * nothing to do with what this test is for. Two boxes that never span the gap
   * is the property; the exact y is the other test's business.
   */
  const tops = markups.map((m) => (m as unknown as { y: number; height: number })).map((m) => m.y + m.height);
  assert.deepEqual(tops.sort((a, b) => a - b), [92, 112], "each box tops out on its own run");
  const [lower, upper] = markups
    .map((m) => m as unknown as { y: number; height: number })
    .sort((a, b) => a.y - b.y);
  assert.ok(
    lower.y + lower.height <= upper.y,
    "a box reaches into the other line — the wrapped match was merged after all",
  );
});

test("⚠⚠ every style is TEXT-ANCHORED — without it they export as squares", () => {
  // anchorX/anchorY/maxWidth are what `isTextAnchored` reads to choose
  // /Highlight over /Square. Missing them, the feature looks right on screen
  // and writes a region annotation into every file it produces.
  for (const style of ALL) {
    const [m] = run([hit()], style).markups as unknown as Record<string, number>[];
    assert.equal(typeof m.anchorX, "number", `${style}: no anchorX`);
    assert.equal(typeof m.anchorY, "number", `${style}: no anchorY`);
    assert.equal(typeof m.maxWidth, "number", `${style}: no maxWidth`);
    assert.equal(m.maxWidth, m.width, `${style}: maxWidth must be the run's width`);
  }
});

test("each style tags itself, and highlight stays ABSENT", () => {
  for (const style of ALL) {
    const [m] = run([hit()], style).markups as unknown as Record<string, string>[];
    assert.equal(m.type, "highlight", `${style}: wrong model type`);
    // Absent for highlight so one applied here is indistinguishable from one
    // drawn by hand — the model's own default.
    assert.equal(m.textStyle, style === "highlight" ? undefined : style);
  }
});

test("⚠ a highlight is a WASH; the other three are STROKES", () => {
  // An underline drawn as a filled box blacks out the text it underlines.
  const [h] = run([hit()], "highlight").markups as unknown as Record<string, unknown>[];
  assert.equal(h.fillOpacity, 1);
  assert.equal(h.noStroke, true);
  for (const style of ["underline", "strikeout", "squiggly"] as const) {
    const [m] = run([hit()], style).markups as unknown as Record<string, unknown>[];
    assert.equal(m.fillColor, null, `${style} would fill its box`);
    assert.equal(m.fillOpacity, 0, `${style} would fill its box`);
    assert.notEqual(m.noStroke, true, `${style} must draw its line`);
  }
});

test("⚠ a hit found in ANOTHER MARKUP's text is skipped and counted", () => {
  // Marking it would put a text markup over a markup's glyphs, which drift the
  // moment that markup moves.
  const r = run([hit(), hit({ id: "h2", source: "markup", markupId: "x" })]);
  assert.equal(r.markups.length, 1);
  assert.equal(r.skippedMarkupHits, 1);
});

test("⚠ a hit with no geometry, or a degenerate rect, is skipped and counted", () => {
  // A zero-width run puts an unselectable markup in the list.
  const r = run([
    hit({ id: "a", rects: [] }),
    hit({ id: "b", rects: [{ minX: 10, minY: 20, maxX: 10, maxY: 32 }] }),
    hit({ id: "c" }),
  ]);
  assert.equal(r.markups.length, 1, "only the good hit produced a markup");
  assert.equal(r.skippedNoGeometry, 2);
});

test("ids come from the injected factory and are unique across rects", () => {
  // Two markups sharing an id is two the scene cannot tell apart.
  const { markups } = run([hit({ rects: [
    { minX: 0, minY: 0, maxX: 10, maxY: 10 },
    { minX: 20, minY: 0, maxX: 30, maxY: 10 },
  ] }), hit({ id: "h2" })]);
  const ids = markups.map((m) => (m as unknown as { id: string }).id);
  assert.deepEqual(ids, ["m0", "m1", "m2"]);
  assert.equal(new Set(ids).size, ids.length);
});

test("nothing checked yields nothing, and reports nothing skipped", () => {
  assert.deepEqual(run([]), { markups: [], skippedMarkupHits: 0, skippedNoGeometry: 0 });
});
