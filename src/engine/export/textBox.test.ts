import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { opNames, rawOpNames, colorArg } from "../testing/pdfOps.ts";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * A text box's FILL and BORDER, and a highlight's optional outline, must bake.
 *
 * ⚠⚠ Neither did. The bake's `text` case called `bakeTextBlock` and nothing
 * else, so a filled or framed text markup saved as bare glyphs; and `highlight`
 * drew a bare `drawRectangle` with no border props.
 *
 * ⚠ The border one is a live interop path, and `MarkupRenderer`'s own comment
 * had already named the failure — *"Revu's Text Box and Keynote tools are
 * FreeText annotations with a real `/BS` width, and drawing only the glyphs
 * dropped the frame the user actually sees"*. That was written about the
 * CANVAS, fixed there, and left standing in the bake. **A fix applied to one
 * side of a pair is half a fix**, which is the whole premise of
 * `tools/bake-audit`.
 *
 * ⚠ `boxed` is opt-in and the bake honours that, deliberately: every existing
 * text markup carries a `strokeWidth`, so keying the border off width alone
 * would make every text markup in every saved file sprout a frame.
 */


async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 300]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

const BASE = {
  id: "m", page: 0, layerId: null,
  strokeColor: "#ff0000", strokeWidth: 3, strokeOpacity: 1,
  fillColor: null as string | null, fillOpacity: 1, lineStyle: "solid",
  author: "t", createdAt: 0, subject: "t",
};
const TEXT = {
  type: "text", x: 40, y: 40, width: 200, height: 80, content: "Boxed",
  fontFamily: "Helvetica", fontSize: 14, textColor: "#000000",
  bold: false, italic: false, underline: false, align: "left", lineHeight: 1.2,
};

async function raw(extra: Record<string, unknown>): Promise<{ names: string[]; fills: string[] }> {
  const m = { ...BASE, ...extra } as unknown as Markup;
  const out = await exportAnnotatedPdf(await blank(), [m], { markupOutput: "content" });
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const page = await doc.getPage(1);
  const list = await page.getOperatorList();
  /* ⚠⚠ pdf.js 6 folds the PAINT OPERATOR into `constructPath`'s first argument
     instead of emitting `stroke`/`fill` as their own entries in `fnArray`.
     Reading names straight off `fnArray` therefore counts ZERO strokes and
     zero fills for a shape that draws perfectly — it reads as the feature
     being broken. `opNames` unfolds it, and behaves the same on 4.x. */
  const names = opNames(pdfjs as never, list as never);
  /* ⚠⚠ A SECOND list, index-aligned with argsArray. `names` is longer —
     opNames inserts the folded paint op — so using it to index arguments
     reads the wrong operator's args. This file did exactly that and passed. */
  const aligned = rawOpNames(pdfjs as never, list as never);
  const fills: string[] = [];
  for (let i = 0; i < names.length; i++) {
    // ⚠ pdf.js hands these back as an ARRAY-LIKE OBJECT (`{"0":255,"1":255,"2":0}`),
    // not an array. `JSON.stringify` on it produces `{"0":255,…}`, so a naive
    // `.includes("1")` matches the KEY and a `/\[0,0,0\]/` guard never fires —
    // which is exactly how the "highlight loses its colour" mutant first
    // survived. Read the values.
    /* ⚠ `colorArg`, not `Object.values(...).join(",")`: pdf.js 6 passes ONE CSS
       string where 4 passed three components, and the naive read yields
       "#ffff00" where the assertion expects "255,255,0" — reporting a black
       fill that never happened. */
    if (aligned[i] === "setFillRGBColor") {
      const c = colorArg(list.argsArray[i]);
      if (c) fills.push(c);
    }
  }
  await doc.loadingTask.destroy();
  return { names, fills };
}

const ops = async (e: Record<string, unknown>) => (await raw(e)).names;
const n = (xs: string[], k: string) => xs.filter((x) => x === k).length;

test("⚠ the probe is not vacuous — a plain text markup already emits glyph ops", async () => {
  const plain = await ops(TEXT);
  assert.ok(plain.includes("showText") || plain.includes("showSpacedText"),
    `no text was drawn at all: ${plain.join(" ")}`);
});

test("⚠⚠ a text box's FILL bakes — it saved as bare glyphs before", async () => {
  const plain = await ops(TEXT);
  const filled = await ops({ ...TEXT, fillColor: "#00ff00" });
  assert.equal(n(plain, "fill") + n(plain, "fillStroke"), 0, "an unfilled text box painted a rectangle");
  assert.ok(n(filled, "fill") + n(filled, "fillStroke") >= 1, `fillColor drew nothing: ${filled.join(" ")}`);
});

test("⚠⚠ a BOXED text markup bakes its border", async () => {
  const plain = await ops(TEXT);
  const boxed = await ops({ ...TEXT, boxed: true });
  assert.ok(
    n(boxed, "stroke") + n(boxed, "fillStroke") > n(plain, "stroke") + n(plain, "fillStroke"),
    `boxed drew no frame: ${boxed.join(" ")}`,
  );
});

test("⚠ the border is OPT-IN — strokeWidth alone must not draw one", async () => {
  // Every existing text markup carries a strokeWidth and has never drawn a
  // frame. Keying off width would retro-fit a border onto every one of them.
  const thin = await ops({ ...TEXT, strokeWidth: 1 });
  const fat = await ops({ ...TEXT, strokeWidth: 12 });
  assert.deepEqual(fat, thin, "strokeWidth alone changed the output — the border is not opt-in");
});

test("⚠ noStroke suppresses a boxed border, as it does on the canvas", async () => {
  const boxed = await ops({ ...TEXT, boxed: true });
  const off = await ops({ ...TEXT, boxed: true, noStroke: true });
  assert.notDeepEqual(off, boxed, "noStroke did not suppress the frame");
});

test("⚠ a zero strokeWidth draws no frame even when boxed", async () => {
  // The canvas guards `m.strokeWidth > 0`. Without it pdf-lib is asked for a
  // zero-width border, which is a hairline in most viewers rather than nothing.
  const boxed = await ops({ ...TEXT, boxed: true });
  const zero = await ops({ ...TEXT, boxed: true, strokeWidth: 0 });
  assert.notDeepEqual(zero, boxed, "strokeWidth 0 still drew a frame");
});

/**
 * ⚠ **`!m.noStroke` in the `boxed` expression is REDUNDANT and a mutant
 * deleting it survives.** `borderProps` — shared with every other box case —
 * already resolves to no border when `noStroke` is set, so the extra clause
 * changes nothing. It is kept because it makes the condition read the same as
 * the canvas's (`m.boxed && !m.noStroke && m.strokeWidth > 0`), and the two
 * agreeing by inspection is the point of this whole file. Labelled rather than
 * given a test that cannot fail.
 */

test("⚠⚠ a highlight's optional OUTLINE bakes", async () => {
  // The canvas draws one whenever `noStroke` is off and "honours the line style
  // + width like any box"; the bake drew a bare fill.
  const hl = { type: "highlight", x: 40, y: 40, width: 200, height: 60 };
  const plain = await ops({ ...hl, fillColor: "#ffff00" });
  const noOutline = await ops({ ...hl, fillColor: "#ffff00", noStroke: true });
  assert.notDeepEqual(plain, noOutline, "noStroke made no difference — no outline is being drawn");
  assert.ok(n(plain, "fillStroke") + n(plain, "stroke") >= 1, `no outline op: ${plain.join(" ")}`);
});

test("⚠ a highlight still FILLS, in ITS OWN COLOUR, when its outline is off", async () => {
  // The fill is the whole point of a highlight; suppressing the border must not
  // suppress the marker.
  // ⚠ The COLOUR is asserted, not just the presence of a fill op: a mutant that
  // dropped `color:` from the rectangle survived a count-only check, because
  // pdf-lib then defaults to BLACK — which still fills, and turns every
  // highlight into a redaction bar.
  const off = await raw({ type: "highlight", x: 40, y: 40, width: 200, height: 60, fillColor: "#ffff00", noStroke: true });
  assert.ok(n(off.names, "fill") + n(off.names, "fillStroke") >= 1,
    `noStroke removed the highlight itself: ${off.names.join(" ")}`);
  assert.ok(off.fills.length > 0, "no fill colour was set at all — this assertion is vacuous");
  // ⚠ The question is unchanged — "is any fill NOT black?" — only the encoding
  // is. `colorArg` normalises both pdf.js shapes to `#rrggbb`, so a black fill
  // is exactly `#000000` and the mutant this line was written for (dropping
  // `color:` so pdf-lib defaults to black) still fails it.
  assert.ok(off.fills.some((f) => f !== "#000000"),
    `the highlight filled in black, not its own colour: ${off.fills.join(" | ")}`);
});
