import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { createCanvas } from "@napi-rs/canvas";
import { renderDiff, renderMarkup } from "../testing/canvasHarness.ts";
import { exportAnnotatedPdf } from "../export/exportPdf.ts";
import type { Markup } from "../scene/markup.ts";
import type { CustomLineStyle } from "../palettes/lineStyleSets.ts";
import { LINE_STYLABLE } from "../palettes/lineStylePath.ts";

/**
 * §725's application clause — a markup drawn with a custom LINE style's snapshot. The two
 * renderers and the annotation appearance are asked about the SAME page points: two rails
 * 3 pt either side of the line, a tie every 10 pt, and blank between them.
 */

const RAIL: CustomLineStyle = {
  id: "rail", name: "Railroad",
  elements: [
    { kind: "line", id: "a", dash: [], width: 1, offset: 3 },
    { kind: "line", id: "b", dash: [], width: 1, offset: -3 },
    { kind: "vector", id: "t", points: [[0, -4], [0, 4]], interval: 10, offset: 0, closed: false },
  ],
};
const BASE = { page: 0, layerId: null, strokeColor: "#000000", strokeWidth: 1, strokeOpacity: 1, fillColor: null, fillOpacity: 1, lineStyle: "solid", author: "t", createdAt: 0, subject: "s" };
/** A horizontal line along y = 100 from x 40 to 240: ties at x 45, 55 … 235. */
const line = (extra: Record<string, unknown> = {}): Markup => ({ ...BASE, id: "l", type: "line", x1: 40, y1: 100, x2: 240, y2: 100, ...extra }) as never;
const SIZE = { width: 300, height: 220, pageHeight: 220 };

test("⚠⚠⚠ on screen: two rails either side and ties every 10 pt — and NOT the plain line between the rails", () => {
  const r = renderMarkup(line({ customLine: RAIL }), SIZE);
  assert.equal(r.inkNear(100, 103, 0), true, "the upper rail");
  assert.equal(r.inkNear(100, 97, 0), true, "the lower rail");
  assert.equal(r.inkNear(105, 100, 0), true, "a tie at x 105");
  assert.equal(r.inkNear(100, 100, 0), false, "⚠ no plain line down the middle — the style REPLACES the outline");
  const plain = renderMarkup(line(), SIZE);
  assert.equal(plain.inkNear(100, 100, 0), true, "the control: without the style the plain line IS there");
});

test("⚠⚠ every type in LINE_STYLABLE (shapes, arrows, measurements) draws the style", () => {
  const shapes: Record<string, Record<string, unknown>> = {
    line: { x1: 40, y1: 100, x2: 240, y2: 100 },
    polyline: { points: [{ x: 40, y: 60 }, { x: 140, y: 160 }, { x: 240, y: 60 }] },
    polygon: { points: [{ x: 40, y: 40 }, { x: 240, y: 40 }, { x: 140, y: 180 }] },
    rectangle: { x: 40, y: 40, width: 200, height: 140 },
    ellipse: { cx: 140, cy: 110, rx: 100, ry: 70, angle: 0 },
    arrow: { x1: 40, y1: 100, x2: 240, y2: 100, arrowHead: "arrow" },
    length: { x1: 40, y1: 100, x2: 240, y2: 100, tickStyle: "tick" },
    polylength: { points: [{ x: 40, y: 60 }, { x: 140, y: 160 }, { x: 240, y: 60 }], closed: false },
    area: { points: [{ x: 40, y: 40 }, { x: 240, y: 40 }, { x: 140, y: 180 }], cutouts: [[{ x: 110, y: 60 }, { x: 170, y: 60 }, { x: 140, y: 100 }]] },
    lengthdim: { x1: 40, y1: 80, x2: 240, y2: 80, offset: 25, dimEnd: "arrow" },
  };
  assert.deepEqual([...LINE_STYLABLE].sort(), Object.keys(shapes).sort(), "the test covers exactly the set");
  for (const [type, geo] of Object.entries(shapes)) {
    const on = { ...BASE, id: type, type, ...geo, customLine: RAIL } as never as Markup;
    const off = { ...BASE, id: type, type, ...geo } as never as Markup;
    assert.ok(renderDiff(on, off, SIZE).inkCount() > 0, `${type} draws the style`);
  }
  const textBox = { ...BASE, id: "tx", type: "text", x: 40, y: 80, width: 120, height: 40, text: "Note", boxed: true } as never as Markup;
  assert.equal(renderDiff({ ...(textBox as object), customLine: RAIL } as never, textBox, SIZE).inkCount(), 0, "an unstylable type keeps its built-in style");
});

test("custom line styles on arrow & measurements keep arrowheads, rails, and no double-rotation in canvas and PDF", async () => {
  const arrowM = { ...BASE, id: "arr1", type: "arrow", x1: 40, y1: 100, x2: 240, y2: 100, arrowHead: "arrow", customLine: RAIL } as never as Markup;
  const rArrow = renderMarkup(arrowM, SIZE);
  assert.equal(rArrow.inkNear(100, 103, 0), true, "arrow upper rail");
  assert.equal(rArrow.inkNear(100, 97, 0), true, "arrow lower rail");
  assert.equal(rArrow.inkNear(236, 100, 0), true, "arrowhead preserved at tip");
  assert.equal(rArrow.inkNear(100, 100, 0), false, "no plain center line on arrow shaft");

  const darkArrowPdf = await pixels(await bake(arrowM, "annotations"));
  assert.ok(darkArrowPdf(100, 103) < 128, "PDF arrow upper rail");
  assert.ok(darkArrowPdf(238, 100) < 128, "PDF arrowhead tip");

  const lenM = { ...BASE, id: "len1", type: "length", x1: 40, y1: 100, x2: 240, y2: 100, tickStyle: "tick", customLine: RAIL } as never as Markup;
  const darkLenPdf = await pixels(await bake(lenM, "content"));
  assert.ok(darkLenPdf(100, 103) < 128, "PDF length upper rail");
  assert.ok(darkLenPdf(40, 104) < 128, "PDF length end tick preserved");
});

test("⚠ a closed shape keeps its FILL under the style", () => {
  const filled = { ...BASE, id: "r", type: "rectangle", x: 40, y: 40, width: 200, height: 140, fillColor: "#3355ff", fillOpacity: 1 };
  const r = renderMarkup({ ...filled, customLine: RAIL } as never, SIZE);
  assert.equal(r.inkNear(140, 110, 0), true, "the inside is still filled");
});

test("⚠⚠ a MALFORMED snapshot is ignored — the markup draws its ordinary line", () => {
  const broken = { ...RAIL, elements: [] };
  assert.equal(renderDiff(line({ customLine: broken }), line(), SIZE).inkCount(), 0);
});

test("⚠ the style scales with the LINE WIDTH: at width 2 the rails sit 6 pt out", () => {
  const r = renderMarkup(line({ customLine: RAIL, strokeWidth: 2 }), SIZE);
  assert.equal(r.inkNear(100, 106, 0), true);
  assert.equal(r.inkNear(100, 103, 0), false, "not at the width-1 offset");
});

/* ── the PDF ── */

async function bake(m: Markup, markupOutput: "content" | "annotations"): Promise<Uint8Array> {
  const src = await PDFDocument.create();
  src.addPage([300, 220]);
  const sb = await src.save();
  return exportAnnotatedPdf(sb.buffer.slice(sb.byteOffset, sb.byteOffset + sb.byteLength) as ArrayBuffer, [m], { markupOutput });
}
async function pixels(bytes: Uint8Array): Promise<(x: number, y: number) => number> {
  const d = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const page = await d.getPage(1);
  const vp = page.getViewport({ scale: 4 });
  const cv = createCanvas(vp.width, vp.height);
  const c2d = cv.getContext("2d");
  c2d.fillStyle = "white";
  c2d.fillRect(0, 0, vp.width, vp.height);
  await page.render({ canvas: c2d.canvas as never, canvasContext: c2d as never, viewport: vp }).promise;
  const img = c2d.getImageData(0, 0, cv.width, cv.height).data;
  await d.loadingTask.destroy();
  return (x, y) => img[(Math.round((220 - y) * 4) * cv.width + Math.round(x * 4)) * 4];
}

for (const mode of ["content", "annotations"] as const) {
  test(`⚠⚠⚠ in the saved PDF (${mode}): the same rails and ties at the same page points, and no plain line between`, async () => {
    const dark = await pixels(await bake(line({ customLine: RAIL }), mode));
    assert.ok(dark(100, 103) < 128, `upper rail (${dark(100, 103)})`);
    assert.ok(dark(100, 97) < 128, `lower rail (${dark(100, 97)})`);
    assert.ok(dark(105, 100) < 128, `tie at x 105 (${dark(105, 100)})`);
    assert.ok(dark(100, 100) > 200, `⚠ no plain line down the middle (${dark(100, 100)})`);
    const plain = await pixels(await bake(line(), mode));
    assert.ok(plain(100, 100) < 128, "the control: without the style the plain line IS in the file");
  });
}

test("⚠ repeated TEXT is in the PDF as text, once per mark", async () => {
  const GAS: CustomLineStyle = { id: "g", name: "Gas", elements: [{ kind: "text", id: "t", text: "GAS", size: 6, interval: 50, offset: 0 }] };
  const bytes = await bake(line({ customLine: GAS }), "content");
  const d = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const tc = await (await d.getPage(1)).getTextContent();
  await d.loadingTask.destroy();
  const runs = tc.items.filter((it) => "str" in it && it.str === "GAS");
  assert.equal(runs.length, 4, "200 pt at an interval of 50: marks at 25, 75, 125, 175");
});

test("⚠⚠ a snapshot arriving from a FILE is re-validated — a doctored one is dropped and the markup kept", async () => {
  const { PDFArray, PDFDict, PDFName } = await import("pdf-lib");
  const { pdfText } = await import("../pdfText.ts");
  const { enrichAnnot, readAnnotDicts } = await import("../import/annotDicts.ts");
  const { markupsFromAnnots } = await import("../import/pdfAnnotImport.ts");
  const out = await bake(line({ customLine: RAIL }), "annotations");
  const reimport = async (bytes: Uint8Array) => {
    const d = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
    const dicts = await readAnnotDicts(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer).catch(() => new Map());
    const page = await d.getPage(1);
    const raw = await page.getAnnotations({ intent: "display" });
    const view = page.view as number[];
    const annots = raw.map((a: Record<string, unknown>) => enrichAnnot(a, a.id ? dicts.get(a.id as string) : undefined));
    let n = 0;
    const { markups } = markupsFromAnnots(annots as never, 0, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `m${n++}`,
      layerId: null,
    });
    await d.loadingTask.destroy();
    return markups as unknown as { customLine?: CustomLineStyle }[];
  };
  const good = await reimport(out);
  assert.equal(good.length, 1);
  assert.deepEqual(good[0].customLine, RAIL, "the control: a valid snapshot comes back whole");
  for (const doctored of [JSON.stringify({ ...RAIL, elements: [] }), JSON.stringify({ ...RAIL, elements: [{ kind: "nope" }] }), "{ not json"]) {
    const doc = await PDFDocument.load(out, { updateMetadata: false });
    const annot = doc.context.lookup(doc.context.lookup(doc.getPages()[0].node.get(PDFName.of("Annots")), PDFArray).get(0), PDFDict);
    assert.ok(annot.has(PDFName.of("AmedCustomLine")), "the control: the key IS in the file to doctor");
    annot.set(PDFName.of("AmedCustomLine"), pdfText(doctored));
    const back = await reimport(await doc.save());
    assert.equal(back.length, 1, `the markup survives: ${doctored.slice(0, 30)}`);
    assert.equal(back[0].customLine, undefined, `…and the snapshot does not: ${doctored.slice(0, 30)}`);
  }
});
