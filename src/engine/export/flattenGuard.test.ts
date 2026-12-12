import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { opNames } from "../testing/pdfOps.ts";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { Markup, MarkupType } from "../scene/markup.ts";

/**
 * One markup the draw path cannot handle must not sink the whole save.
 *
 * ⚠⚠ The ANNOTATIONS path has said so for a while — `pdfAnnots.ts`'s
 * `buildAppearance` wraps its draw and degrades to "no appearance", with a
 * comment saying exactly that. The CONTENT (flatten) path had **no guard at
 * all**: a single throw escaped `exportAnnotatedPdf` and the document could not
 * be saved in any form. The two paths disagreed about a rule one of them had
 * already written down.
 *
 * ⚠ Latent, not live: all 21 types in the model bake ink from a well-formed
 * stub. The throwing fixture below is deliberately MALFORMED — a `lengthdim`
 * with no `offset`, which makes `lengthDimPoints` return NaN and pdf-lib's
 * `drawLine` reject it. That is the cheapest honest way to reach the path.
 */

const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function stub(type: MarkupType, extra: Record<string, unknown> = {}): Markup {
  return {
    id: `m-${type}`, page: 0, layerId: null, type,
    x: 40, y: 40, width: 120, height: 60,
    x1: 40, y1: 40, x2: 160, y2: 100, mx: 100, my: 70,
    cx: 100, cy: 70, rx: 50, ry: 25, angle: 0, offset: 20,
    points: [{ x: 40, y: 40 }, { x: 160, y: 40 }, { x: 100, y: 140 }],
    content: "hello", leaders: [[{ x: 20, y: 20 }]], leaderEnd: "arrow",
    fontSize: 12, lineHeight: 1.2, textColor: "#111111", symbolId: "north-arrow",
    bold: false, italic: false, underline: false, align: "left",
    src: PNG, label: "L",
    strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 1, lineStyle: "solid",
    author: "t", createdAt: 0, subject: type, ...extra,
  } as unknown as Markup;
}

/** A markup whose geometry is NaN — `drawLine` rejects it. */
const BROKEN = stub("lengthdim", { id: "broken", offset: undefined });

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([300, 200]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}


async function inkOps(out: Uint8Array): Promise<number> {
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const ol = await (await doc.getPage(1)).getOperatorList();
  await doc.loadingTask.destroy();
  const ink = new Set(["stroke", "closeStroke", "fill", "eoFill", "fillStroke", "eoFillStroke",
    "closeFillStroke", "closeEOFillStroke", "showText", "showSpacedText", "paintImageXObject"]);
  /* ⚠⚠ pdf.js 6 folds the PAINT OPERATOR into `constructPath`'s first argument
     instead of emitting `stroke`/`fill` as their own entries in `fnArray`.
     Reading names straight off `fnArray` therefore counts ZERO strokes and
     zero fills for a shape that draws perfectly — it reads as the feature
     being broken. `opNames` unfolds it, and behaves the same on 4.x. */
  return opNames(pdfjs as never, ol as never).filter((o) => ink.has(o)).length;
}

const flatten = (ms: Markup[]) =>
  blank().then((b) => exportAnnotatedPdf(b, ms, { markupOutput: "content" }));

test("⚠ the broken fixture really does throw when drawn — else nothing below is tested", async () => {
  // Suspect the fixture first: if `drawLine` stopped rejecting NaN, every
  // assertion here would pass on a path that was never exercised.
  const { drawMarkup, embedTextFonts } = await import("./exportPdf.ts");
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 200]);
  const fonts = await embedTextFonts(doc, []);
  assert.throws(() => drawMarkup(page, BROKEN, fonts), /NaN|number/i,
    "the malformed lengthdim no longer throws — pick another way to reach the path");
});

test("⚠⚠ a markup that cannot be drawn does not sink the flatten export", async () => {
  const out = await flatten([stub("rectangle", { id: "a" }), BROKEN, stub("ellipse", { id: "b" })]);
  assert.ok(out.byteLength > 0, "the export produced nothing");
});

test("⚠⚠ …and every OTHER markup still bakes — it is not an all-or-nothing bail", async () => {
  // The distinction that matters: catching the throw around the whole LOOP
  // would also pass the test above while silently dropping the markups after
  // the bad one.
  const good = await inkOps(await flatten([stub("rectangle", { id: "a" }), stub("ellipse", { id: "b" })]));
  const mixed = await inkOps(await flatten([stub("rectangle", { id: "a" }), BROKEN, stub("ellipse", { id: "b" })]));
  assert.ok(good > 0, "the control drew nothing");
  assert.equal(mixed, good, `expected the two good markups to bake regardless (${good}), got ${mixed}`);
});

test("⚠ a markup AFTER the broken one is not lost", async () => {
  // Ordering matters: the bad markup first, so anything that bails on the loop
  // loses both of the others.
  const only = await inkOps(await flatten([stub("ellipse", { id: "b" })]));
  const after = await inkOps(await flatten([BROKEN, stub("ellipse", { id: "b" })]));
  assert.equal(after, only, "the markup after the broken one was dropped");
});

test("⚠⚠ an undrawable markup is REPORTED, not merely survived", async () => {
  // The gap this closes: the guard above stops one bad markup sinking the save,
  // but a flatten that silently drops a markup reads as success — and flatten is
  // the one operation whose evidence is gone afterwards, because the markup has
  // left the scene and is not in the page either.
  const seen: Markup[] = [];
  const src = await blank();
  await exportAnnotatedPdf(
    src,
    [stub("rectangle", { id: "a" }), BROKEN, stub("ellipse", { id: "b" })],
    {
      markupOutput: "content",
      onUndrawable: (m) => seen.push(m),
    },
  );
  assert.deepEqual(seen.map((m) => m.id), ["broken"], "the sink did not name the bad markup");
});

test("⚠ a healthy export reports NOTHING — the sink is not noise", async () => {
  // Or "it reported something" would pass on an implementation that fires for
  // every markup, and the report would mean nothing.
  const seen: Markup[] = [];
  const src = await blank();
  await exportAnnotatedPdf(
    src,
    [stub("rectangle", { id: "a" }), stub("ellipse", { id: "b" })],
    {
      markupOutput: "content",
      onUndrawable: (m) => seen.push(m),
    },
  );
  assert.deepEqual(seen, []);
});
