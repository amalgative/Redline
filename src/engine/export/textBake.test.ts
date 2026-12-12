import { test } from "node:test";
import { REVU_BASELINE_DROP_EM } from "./textLayout.ts";
import assert from "node:assert/strict";
import { TEXT_PAD } from "./textLayout.ts";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { opNames } from "../testing/pdfOps.ts";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * A baked text markup must land where the CANVAS draws it.
 *
 * ⚠⚠ It did not. `drawMarkup`'s text case iterated `content.split("\n")`, drew
 * every line at `m.x + 2`, and started at the box top — ignoring **wrapping**,
 * **`align`** and **`vAlign`** alike. The tell needed no text metrics at all:
 * exporting the same markup as `left`, `center`, and `center + middle` produced
 * **byte-identical output** every time.
 *
 * ⚠ It landed on the differentiating path. Every imported Revu tool-chest stamp
 * label is `align: "center"` + `vAlign: "middle"`, and R5 re-writes imported
 * annotations with our appearance on save — so every bubble's digit moved to the
 * top-left of its frame. `import/revuRoundTrip.test.ts` passes throughout,
 * because it checks counts and identity, not glyph placement. **A count-based
 * round-trip test cannot see a positioning bug.**
 *
 * ⚠ The oracle is **pdf.js text extraction**, deliberately not the pdf-lib
 * writer that produced the file: reading a position back with the same library
 * that wrote it would agree with itself no matter what was emitted.
 */

const BOX = { x: 100, y: 100, width: 120, height: 40 };
const SIZE = 12;

function mk(extra: Record<string, unknown> = {}): Markup {
  return {
    id: "t", page: 0, layerId: null, type: "text", ...BOX,
    content: "AB", fontFamily: "Helvetica", fontSize: SIZE, textColor: "#000000",
    bold: false, italic: false, underline: false,
    align: "left", lineHeight: 1.2,
    strokeColor: "#000000", strokeWidth: 1, strokeOpacity: 1,
    fillColor: null, fillOpacity: 1, lineStyle: "solid",
    author: "t", createdAt: 0, subject: "t", ...extra,
  } as unknown as Markup;
}

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 300]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** Flatten into page content, then read the glyph runs back with pdf.js. */
async function runs(m: Markup): Promise<{ str: string; x: number; y: number }[]> {
  const out = await exportAnnotatedPdf(await blank(), [m], { markupOutput: "content" });
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const tc = await (await doc.getPage(1)).getTextContent();
  await doc.loadingTask.destroy();
  return (tc.items as { str: string; transform: number[] }[])
    .filter((i) => i.str.trim())
    .map((i) => ({ str: i.str, x: +i.transform[4].toFixed(2), y: +i.transform[5].toFixed(2) }));
}

test("⚠⚠ align actually moves the baked text — left, centre and right differ", async () => {
  // The exact shape of the defect: these three used to be byte-identical.
  const l = await runs(mk({ align: "left" }));
  const c = await runs(mk({ align: "center" }));
  const r = await runs(mk({ align: "right" }));
  for (const [name, got] of [["left", l], ["center", c], ["right", r]] as const) {
    assert.equal(got.length, 1, `${name}: expected one run, got ${JSON.stringify(got)}`);
  }
  assert.ok(c[0].x > l[0].x + 1, `centre (${c[0].x}) is not right of left (${l[0].x})`);
  assert.ok(r[0].x > c[0].x + 1, `right (${r[0].x}) is not right of centre (${c[0].x})`);
  // Centre means CENTRED, not merely "further right": the run's midpoint sits on
  // the box's midpoint. Its width is recovered from the right-aligned run, which
  // by construction ends one pad in from the right edge.
  // ⚠ `TEXT_PAD`, not the literal `2` it used to be. That literal was the
  // constant this test exists to check, so adopting Revu's measured 4 turned it
  // red for the right reason and the wrong one at once — it read as "align
  // broke". A test that hard-codes the value it is asserting cannot survive a
  // deliberate change to it, and says nothing about why.
  const runW = (BOX.x + BOX.width - TEXT_PAD) - r[0].x;
  const mid = BOX.x + BOX.width / 2;
  assert.ok(Math.abs(c[0].x + runW / 2 - mid) < 1.5,
    `centred run midpoint ${(c[0].x + runW / 2).toFixed(2)} is not at the box midpoint ${mid}`);
  // …and left is exactly one pad in, unchanged from before the fix.
  assert.ok(Math.abs(l[0].x - (BOX.x + TEXT_PAD)) < 0.6, `left run at ${l[0].x}, expected ${BOX.x + TEXT_PAD}`);
});

test("⚠⚠ vAlign 'middle' lowers the block; 'top'/absent do not", async () => {
  const top = await runs(mk());
  const mid = await runs(mk({ vAlign: "middle" }));
  assert.equal(top.length, 1);
  assert.equal(mid.length, 1);
  assert.ok(mid[0].y < top[0].y - 1,
    `middle baseline ${mid[0].y} should sit below top baseline ${top[0].y} (canonical y-up)`);
  // A single line centred in the box: its baseline is `REVU_BASELINE_DROP_EM`
  // below the block top, and the block top is half the slack down from the box
  // top.
  // ⚠ The drop was a flat em (`- SIZE`) here, mirroring the code. It is Revu's
  // measured 0.928 now — see `textInsetRevu.test.ts` — and this expectation
  // reads the constant rather than restating it, so the next convention change
  // does not need two edits to stay honest.
  const lh = SIZE * 1.2;
  const expected =
    BOX.y + BOX.height - Math.max(2, (BOX.height - lh) / 2) - SIZE * REVU_BASELINE_DROP_EM;
  assert.ok(Math.abs(mid[0].y - expected) < 0.6,
    `middle baseline ${mid[0].y}, expected ~${expected.toFixed(2)}`);
});

test("⚠⚠ long text WRAPS to the box instead of running off it", async () => {
  const long = "the quick brown fox jumps over the lazy dog";
  const got = await runs(mk({ content: long }));
  assert.ok(got.length >= 3, `expected the text to wrap into runs, got ${got.length}`);
  // Every run must start inside the box and end inside it.
  for (const g of got) {
    assert.ok(g.x >= BOX.x - 0.5, `a run starts left of the box: ${JSON.stringify(g)}`);
    assert.ok(g.x <= BOX.x + BOX.width, `a run starts right of the box: ${JSON.stringify(g)}`);
  }
  // …and the whole string is still present, in order.
  assert.equal(got.map((g) => g.str.trim()).join(" ").replace(/\s+/g, " "), long);
});

test("⚠ an explicit newline still breaks a line, as it always did", async () => {
  const got = await runs(mk({ content: "one\ntwo" }));
  assert.equal(got.length, 2);
  assert.equal(got[0].str.trim(), "one");
  assert.equal(got[1].str.trim(), "two");
  assert.ok(got[1].y < got[0].y, "the second line is not below the first");
});

test("⚠ successive wrapped lines step down by exactly one line-height", async () => {
  // ⚠ Measured, not assumed: this string wraps to THREE lines in a 120 pt box at
  // 12 pt. An earlier draft used one that wraps to two and asserted three —
  // pdf.js also emits empty line-break items, which `runs()` filters out.
  const got = await runs(mk({ content: "the quick brown fox jumps over the lazy dog" }));
  assert.equal(got.length, 3, `expected 3 wrapped lines, got ${JSON.stringify(got)}`);
  const lh = SIZE * 1.2;
  for (let i = 1; i < got.length; i++) {
    assert.ok(Math.abs((got[i - 1].y - got[i].y) - lh) < 0.6,
      `line ${i} steps ${(got[i - 1].y - got[i].y).toFixed(2)}, expected ${lh}`);
  }
});

test("⚠⚠ hostile text survives the WRAP path, not just the draw", async () => {
  // The regression this fix introduced and `winAnsi.test.ts` caught: a
  // StandardFont throws on an unencodable character, and `widthOfTextAtSize`
  // reaches the font exactly like `drawText` does. Measuring raw content made a
  // Japanese markup unsavable again — the module's own `wrap()`-vs-`text()`
  // lesson, in a new call site. Kept local so the next edit here trips over it.
  const HOSTILE = "図面 → 改訂";
  for (const content of [HOSTILE, `${HOSTILE}\r\nCafé`, `${HOSTILE} ${HOSTILE} ${HOSTILE} ${HOSTILE}`]) {
    const m = mk({ content, width: 60 }); // narrow, so wrapping definitely runs
    const src = await blank();
    const out = await exportAnnotatedPdf(src, [m], { markupOutput: "content" });
    assert.ok(out.byteLength > 0, `export produced nothing for ${JSON.stringify(content)}`);
  }
});

// ── The CALLOUT case bakes through the same helper ───────────────────────────
// ⚠⚠ It had its own copy of the identical defect. The canvas has always shared
// one `drawTextGlyphs` between Text and Callout; the bake kept two, so fixing
// the text case alone left this one silently wrong — "two separate call sites in
// one module" for the third time in this file's history.

function callout(extra: Record<string, unknown> = {}): Markup {
  return {
    id: "c", page: 0, layerId: null, type: "callout", ...BOX,
    content: "AB", fontFamily: "Helvetica", fontSize: SIZE, textColor: "#000000",
    bold: false, italic: false, underline: false,
    align: "left", lineHeight: 1.2,
    leaders: [[{ x: 40, y: 40 }]], leaderEnd: "arrow",
    strokeColor: "#000000", strokeWidth: 1, strokeOpacity: 1,
    fillColor: null, fillOpacity: 1, lineStyle: "solid",
    author: "t", createdAt: 0, subject: "c", ...extra,
  } as unknown as Markup;
}

test("⚠⚠ a CALLOUT's text honours align too — it had its own broken copy", async () => {
  const l = await runs(callout({ align: "left" }));
  const c = await runs(callout({ align: "center" }));
  const r = await runs(callout({ align: "right" }));
  assert.equal(l.length, 1, `left: ${JSON.stringify(l)}`);
  assert.ok(c[0].x > l[0].x + 1, `centre (${c[0].x}) is not right of left (${l[0].x})`);
  assert.ok(r[0].x > c[0].x + 1, `right (${r[0].x}) is not right of centre (${c[0].x})`);
});

test("⚠⚠ …and WRAPS, instead of running one line off the box", async () => {
  const long = "the quick brown fox jumps over the lazy dog";
  const got = await runs(callout({ content: long }));
  assert.equal(got.length, 3, `expected 3 wrapped lines, got ${JSON.stringify(got)}`);
  assert.equal(got.map((g) => g.str.trim()).join(" ").replace(/\s+/g, " "), long);
});

test("⚠ text and callout bake IDENTICALLY for the same box and content", async () => {
  // The invariant that makes a third copy impossible to reintroduce quietly:
  // both cases go through one helper, so their glyph runs must coincide.
  const t = await runs(mk({ align: "center", vAlign: "middle", content: "one two three four five" }));
  const c = await runs(callout({ align: "center", vAlign: "middle", content: "one two three four five" }));
  assert.deepEqual(c, t, "the callout and text bakes have diverged again");
});

test("⚠⚠ underline is BAKED — the canvas drew it and the file did not", async () => {
  // A different oracle again: an underline is a PATH, so pdf.js's text
  // extraction cannot see it. Count the stroke operators instead, the way
  // `polygonFill.test.ts` counts fills.
  const opsFor = async (m: Markup): Promise<string[]> => {
    const out = await exportAnnotatedPdf(await blank(), [m], { markupOutput: "content" });
    const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
    const ol = await (await doc.getPage(1)).getOperatorList();
    await doc.loadingTask.destroy();
    /* ⚠⚠ pdf.js 6 folds the PAINT OPERATOR into `constructPath`'s first argument
       instead of emitting `stroke`/`fill` as their own entries in `fnArray`.
       Reading names straight off `fnArray` therefore counts ZERO strokes and
       zero fills for a shape that draws perfectly — it reads as the feature
       being broken. `opNames` unfolds it, and behaves the same on 4.x. */
    return opNames(pdfjs as never, ol as never);
  };
  const strokes = (ops: string[]) =>
    ops.filter((o) => o === "stroke" || o === "closeStroke" || o === "eoFillStroke" || o === "fillStroke").length;

  const plain = await opsFor(mk({ content: "one two three four five", underline: false }));
  const under = await opsFor(mk({ content: "one two three four five", underline: true }));
  assert.ok(strokes(under) > strokes(plain),
    `underline added no stroke: ${strokes(plain)} -> ${strokes(under)}`);
  // One rule per WRAPPED line, not one for the whole string.
  const lines = (await runs(mk({ content: "one two three four five" }))).length;
  assert.ok(lines >= 2, "the fixture stopped wrapping — the count below proves nothing");
  assert.equal(strokes(under) - strokes(plain), lines,
    `expected one underline per wrapped line (${lines})`);
});
