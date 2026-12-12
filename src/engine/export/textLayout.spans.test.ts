import { test } from "node:test";
import assert from "node:assert/strict";
import { inkOverflowPast, layoutTextBlock, TEXT_PAD, type TextLayoutBox } from "./textLayout.ts";
import type { ResolvedTextStyle } from "../scene/textSpan.ts";

/**
 * `textLayout.ts` under per-run typography (`scene/textSpan.ts`).
 *
 * ⚠⚠ **The first test here is the whole backward-compatibility claim, stated as
 * something a machine can check.** Every text markup in every saved document
 * carries no `spans`, so if a span-less box lays out to exactly one run per line
 * whose `text`, `x` and `width` are the line's own, then `bakeTextBlock`'s
 * per-run loop draws the same one `drawText` the old whole-line code did, at the
 * same place, with the same font. Nothing about the old path survives to be
 * compared against directly — it was replaced — so this identity is what stands
 * in for it.
 *
 * ⚠ `export/textInsetRevu.test.ts` carries the other half: it pins the SOURCE of
 * the centring and baseline expressions and shows the algebra reducing to the
 * pre-spans formulas when nothing overrides the size.
 */

/** Width per character with a kerning term — see `scene/textSpan.test.ts` for
 *  why a flat additive measure cannot see what this file asserts. */
const measure = (s: string, st: ResolvedTextStyle): number =>
  s.length ? (s.length * 10 - (s.length - 1) * 2) * (st.fontSize / 12) : 0;

const box = (over: Partial<TextLayoutBox> = {}): TextLayoutBox => ({
  x: 100,
  y: 200,
  width: 220,
  height: 80,
  content: "the quick brown fox jumps",
  fontFamily: "Helvetica",
  fontSize: 12,
  textColor: "#123456",
  bold: false,
  italic: false,
  underline: false,
  lineHeight: 1.15,
  align: "left",
  ...over,
});

test("⚠⚠⚠ a box with NO `spans` gives exactly ONE run per line, identical to the line", () => {
  let lines = 0;
  for (const align of ["left", "center", "right"] as const) {
    for (const vAlign of [undefined, "middle" as const]) {
      for (const content of ["one line", "wrap me please because I am long", "a\n\nb"]) {
        const out = layoutTextBlock(box({ align, vAlign, content }), measure);
        for (const l of out) {
          lines++;
          assert.equal(l.runs.length, 1, `${content} @ ${align}: ${l.runs.length} runs, not 1`);
          assert.equal(l.runs[0].text, l.text);
          assert.equal(l.runs[0].x, l.x);
          assert.equal(l.runs[0].width, l.width);
          assert.equal(l.fontSize, 12, "a line with no size override is the box's size");
          assert.deepEqual(l.runs[0].style, {
            fontFamily: "Helvetica", fontSize: 12, textColor: "#123456",
            bold: false, italic: false, underline: false, strike: false,
          });
        }
      }
    }
  }
  // ⚠ Anti-vacuity: the assertions above are inside a loop that could be empty.
  assert.ok(lines >= 20, `only ${lines} lines laid out — the sweep is not exercising the layout`);
});

test("⚠ the block height is the SUM of the line heights, not the count times one", () => {
  // Two lines, the second carrying an 18 pt run. Old arithmetic would give
  // 2 × 12 × 1.15; the right answer is (12 + 18) × 1.15.
  const m = box({
    content: "ab\ncd",
    width: 400,
    spans: [{ text: "ab\nc" }, { text: "d", fontSize: 18 }],
  });
  const out = layoutTextBlock(m, measure);
  assert.equal(out.length, 2);
  assert.equal(out[0].fontSize, 12);
  assert.equal(out[1].fontSize, 18, "the line's size is its tallest run's");
  // Row tops are `TEXT_PAD` then `TEXT_PAD + 12*1.15`; baselines drop by the
  // LINE's own size, so the gap between the two baselines is 12*1.15 + 6*DROP.
  const drop = 0.928;
  const gap = out[0].y - out[1].y;
  assert.ok(Math.abs(gap - (12 * 1.15 + (18 - 12) * drop)) < 1e-9, `baseline gap ${gap}`);
});

test("⚠⚠ a bigger run is MEASURED bigger — a /Rect sized off the box font would clip it", () => {
  const plain = layoutTextBlock(box({ content: "abcd", width: 400 }), measure);
  const mixed = layoutTextBlock(
    box({ content: "abcd", width: 400, spans: [{ text: "ab" }, { text: "cd", fontSize: 24 }] }),
    measure,
  );
  assert.equal(mixed[0].runs.length, 2);
  assert.ok(mixed[0].width > plain[0].width, "the 24 pt run did not widen the line");
  // Runs are laid left to right with no gap and no overlap.
  assert.equal(mixed[0].runs[0].x, mixed[0].x);
  assert.equal(mixed[0].runs[1].x, mixed[0].runs[0].x + mixed[0].runs[0].width);
  assert.ok(
    Math.abs(mixed[0].runs[0].width + mixed[0].runs[1].width - mixed[0].width) < 1e-9,
    "the run widths do not add up to the line width",
  );
});

test("⚠⚠ ink overflow uses the LINE's font size, not the box's", () => {
  // A 40 pt run in a 12 pt box: the descender hangs further and the ascent
  // reaches higher than the box figure would report.
  const m = box({
    content: "big",
    width: 400,
    height: 14,
    spans: [{ text: "big", fontSize: 40 }],
  });
  const lines = layoutTextBlock(m, measure);
  const bounds = { minX: m.x, minY: m.y, maxX: m.x + m.width, maxY: m.y + m.height };
  const over = inkOverflowPast(bounds, lines, m.fontSize);
  assert.ok(over.bottom > 12 * 0.25, `bottom ${over.bottom} is the BOX's descender, not the run's`);
  // The same lines re-measured as if every line were 12 pt understate it — which
  // is exactly the reading this test exists to refuse.
  const asIf12 = inkOverflowPast(bounds, lines.map((l) => ({ ...l, fontSize: 12 })), 12);
  assert.ok(over.bottom > asIf12.bottom, "the fixture cannot distinguish the two readings");
});

test("⚠ a run the encoder empties is dropped, and its ROW is still spent", () => {
  // `winAnsiSafe` strips the control character; the blank paragraph keeps its row
  // so the line after it does not slide up.
  const m = box({ content: "a\n\nb", width: 400 });
  const out = layoutTextBlock(m, measure);
  assert.deepEqual(out.map((l) => l.text), ["a", "b"]);
  const lh = 12 * 1.15;
  assert.ok(Math.abs(out[0].y - out[1].y - 2 * lh) < 1e-9, "the emptied line did not spend its row");
  assert.equal(out[0].x, m.x + TEXT_PAD);
});
