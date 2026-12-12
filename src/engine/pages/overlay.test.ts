import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream, rgb } from "pdf-lib";
import { buildOverlayPdf, overlayPageLists, readLayerNames } from "./overlay.ts";

/**
 * Overlay Pages (§277) — "a single layered PDF from those pages".
 *
 * ⚠ The assertions that matter are about the PDF STRUCTURE, not about pixels.
 * "Layered" is a claim about `/OCProperties` and `/OC`, and a file that draws
 * both sheets but registers no optional content groups looks completely correct
 * on screen while being exactly the thing this feature is not. So the tests read
 * the bytes back — and the last one reads them with **pdf.js**, which is what the
 * app itself will use, rather than trusting the writer's own view of what it
 * wrote.
 */

/**
 * Optional-content group ids and names.
 *
 * ⚠ pdf.js 6 removed `getGroups()`. `getOrder()` yields the ids — measured as
 * `["12R","13R"]` on an overlay of two sheets — and `getGroup(id)` yields
 * `{ name, visible }`. Nested groups arrive as `{ name, order }` objects, so
 * only string ids are taken: the same flat set `Object.keys(getGroups())` gave.
 */
function ordIds(config: { getOrder(): unknown }): string[] {
  return ((config.getOrder() ?? []) as unknown[]).filter((o): o is string => typeof o === "string");
}

function ordName(config: { getOrder(): unknown; getGroup(id: string): unknown }): string[] {
  return ordIds(config)
    .map((id) => (config.getGroup(id) as { name?: string | null } | null)?.name ?? null)
    .filter((n): n is string => Boolean(n));
}

async function sheet(label: string, opts: { w?: number; h?: number } = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([opts.w ?? 300, opts.h ?? 300]);
  page.drawRectangle({ x: 20, y: 20, width: 40, height: 40, color: rgb(0, 0, 0) });
  doc.setTitle(label);
  return doc.save();
}

async function multi(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    // ⚠ Must DRAW something: pdf-lib refuses to embed a page with no /Contents,
    // and an empty page is not what a real sheet looks like anyway.
    doc.addPage([300, 300]).drawRectangle({ x: 10 + i * 5, y: 10, width: 30, height: 30, color: rgb(0, 0, 0) });
  }
  return doc.save();
}

const layer = (name: string, bytes: Uint8Array, pages: number[]) => ({ name, bytes, pages });

/**
 * A page's content stream as text.
 *
 * ⚠ **Decoded, not read raw.** A loaded stream is a `PDFRawStream` still holding
 * FlateDecode'd bytes (HANDOFF trap 14), so reading `getContents()` directly
 * gives compressed rubbish and every assertion below fails against perfectly
 * correct output — which is exactly what happened when this test was written.
 */
function contentText(doc: PDFDocument, page: ReturnType<PDFDocument["getPages"]>[number]): string {
  const contents = page.node.Contents();
  if (!contents) return "";
  const list =
    "asArray" in contents
      ? (contents as unknown as { asArray: () => unknown[] }).asArray()
      : [contents];
  let text = "";
  for (const entry of list) {
    const obj = entry instanceof PDFRawStream ? entry : doc.context.lookup(entry as never);
    if (obj instanceof PDFRawStream) text += new TextDecoder().decode(decodePDFRawStream(obj).decode());
  }
  return text;
}

test("⚠ the output declares real optional content groups, one per source", async () => {
  // The whole feature. Without /OCProperties the /OC references are dangling and
  // a viewer may show every layer permanently — the content is all there, all
  // visible, and the layering silently did nothing.
  const res = await buildOverlayPdf([
    layer("Issue A", await sheet("A"), [0]),
    layer("Issue B", await sheet("B"), [0]),
  ]);

  const doc = await PDFDocument.load(res.bytes);
  const props = doc.catalog.lookup(PDFName.of("OCProperties"));
  assert.ok(props, "the catalog must carry /OCProperties");

  assert.deepEqual(await readLayerNames(res.bytes), ["Issue A", "Issue B"]);
  assert.deepEqual(res.layers, ["Issue A", "Issue B"]);
  assert.equal(res.pageCount, 1);
});

test("⚠ every layer's content is actually IN a group — /OC on each form", async () => {
  // A group nothing belongs to is a row in the Layers panel that toggles
  // nothing, which reads as "the layers are broken" rather than as a bug here.
  const res = await buildOverlayPdf([
    layer("A", await sheet("A"), [0]),
    layer("B", await sheet("B"), [0]),
  ]);
  const doc = await PDFDocument.load(res.bytes);
  const page = doc.getPages()[0];
  const xobjects = page.node.Resources()?.lookup(PDFName.of("XObject"));
  assert.ok(xobjects && "keys" in xobjects, "the page must carry form XObjects");

  const dict = xobjects as unknown as {
    keys: () => PDFName[];
    lookup: (k: PDFName) => unknown;
  };
  const keys = dict.keys();
  assert.equal(keys.length, 2, "one embedded form per layer");
  for (const k of keys) {
    const form = dict.lookup(k) as { dict?: { get: (k: PDFName) => unknown } } | undefined;
    const oc: unknown = form?.dict?.get(PDFName.of("OC")) ?? null;
    assert.ok(oc, `form ${k.toString()} must belong to an optional content group`);
  }
});

test("⚠ layers start VISIBLE — an overlay that opens blank reads as a failed export", async () => {
  const res = await buildOverlayPdf([
    layer("A", await sheet("A"), [0]),
    layer("B", await sheet("B"), [0]),
  ]);
  const doc = await PDFDocument.load(res.bytes);
  const props = doc.catalog.lookup(PDFName.of("OCProperties")) as unknown as {
    lookup: (k: PDFName) => unknown;
  };
  const d = props.lookup(PDFName.of("D")) as unknown as { lookup: (k: PDFName) => unknown };
  const on = d.lookup(PDFName.of("ON")) as unknown as { size: () => number };
  const order = d.lookup(PDFName.of("Order")) as unknown as { size: () => number };
  assert.equal(on.size(), 2, "both groups are ON in the default configuration");
  assert.equal(order.size(), 2, "and both appear in the panel's order");
});

test("⚠ a page present in one source only still appears, and is REPORTED", async () => {
  // Unlike Compare, which refuses to compare a page against nothing: an overlay
  // of a sheet against nothing is simply that sheet, which is the correct
  // depiction of "this exists in one issue only". But the asymmetry is real and
  // an output that looks complete would hide it.
  const res = await buildOverlayPdf([
    layer("Long", await multi(3), [0, 1, 2]),
    layer("Short", await multi(1), [0]),
  ]);
  assert.equal(res.pageCount, 3, "the output runs to the LONGER source");
  assert.deepEqual(res.shortLayers, [{ layer: "Short", missingPages: 2 }]);

  const doc = await PDFDocument.load(res.bytes);
  assert.equal(doc.getPageCount(), 3);
  // Page 3 carries only the long layer.
  const last = doc.getPages()[2];
  const xo = last.node.Resources()?.lookup(PDFName.of("XObject")) as unknown as { keys: () => PDFName[] };
  assert.equal(xo.keys().length, 1);
});

test("⚠ mismatched sheet sizes are NOT scaled onto each other", async () => {
  // Stretching one plot onto another silently rescales the drawing, and every
  // measurement taken across the overlay would be wrong. The page grows to hold
  // both instead; genuine registration is 3-point (§171), which is not built.
  const res = await buildOverlayPdf([
    layer("Small", await sheet("S", { w: 200, h: 200 }), [0]),
    layer("Big", await sheet("B", { w: 400, h: 500 }), [0]),
  ]);
  const doc = await PDFDocument.load(res.bytes);
  const { width, height } = doc.getPages()[0].getSize();
  assert.equal(width, 400, "the page is the union, not either source");
  assert.equal(height, 500);
});

test("an overlay needs at least two sources, and at least one page", async () => {
  await assert.rejects(
    () => buildOverlayPdf([layer("only", new Uint8Array(), [0])]),
    /at least two sources/,
  );
  await assert.rejects(
    () =>
      buildOverlayPdf([
        layer("A", new Uint8Array(), []),
        layer("B", new Uint8Array(), []),
      ]),
    /No pages/,
  );
});

test("overlayPageLists runs to the LONGEST source, unlike Compare's pairing", () => {
  assert.deepEqual(overlayPageLists([3, 1]), [[0, 1, 2], [0]]);
  assert.deepEqual(overlayPageLists([2, 2]), [
    [0, 1],
    [0, 1],
  ]);
  assert.deepEqual(overlayPageLists([0, 0]), [[], []]);
});

test("⚠⚠ pdf.js — the app's OWN reader — reports both layers", async () => {
  // The decisive test. Everything above reads the file with the same library
  // that wrote it, which cannot catch a structure that is self-consistent and
  // wrong. `PdfJsRenderer.getOptionalContentGroups` is what the app's Layers
  // panel will call, so ask pdf.js directly.
  const res = await buildOverlayPdf([
    layer("Issue A", await sheet("A"), [0]),
    layer("Issue B", await sheet("B"), [0]),
  ]);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: res.bytes.slice() }).promise;
  const config = await doc.getOptionalContentConfig();
  const names = ordName(config);
  assert.deepEqual(names.sort(), ["Issue A", "Issue B"]);
  for (const id of ordIds(config)) {
    assert.equal(config.isVisible(id), true, "both layers start visible to pdf.js");
  }
});

test("⚠⚠ a layer name with non-ASCII survives — pdf.js agrees, not just pdf-lib", async () => {
  // REGRESSION. `PDFString.of` writes a non-ASCII character as a raw byte, which
  // readers take as PDFDocEncoding — and neither pdf-lib NOR pdf.js maps it
  // back. An em-dash came out of both as U+0014, so "Plan — page 1" showed a
  // control character in the Layers panel. Real drawing filenames carry accents
  // and dashes routinely, so this is the common case, not an edge one.
  //
  // ⚠ Checked with BOTH readers on purpose: reading it back with the library
  // that wrote it would have "confirmed" the broken version too.
  const name = "béton — plan";
  const res = await buildOverlayPdf([
    { name: `${name} A`, bytes: await sheet("A"), pages: [0] },
    { name: `${name} B`, bytes: await sheet("B"), pages: [0] },
  ]);

  assert.deepEqual(await readLayerNames(res.bytes), [`${name} A`, `${name} B`]);

  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: res.bytes.slice() }).promise;
  const config = await doc.getOptionalContentConfig();
  const names = ordName(config).sort();
  assert.deepEqual(names, [`${name} A`, `${name} B`]);
});

test("⚠ a §171 registration reaches the page as an exact cm matrix", async () => {
  // Written as an explicit `cm` rather than through drawPage's rotate/skew/scale
  // options, because those compose in a fixed order that a general affine does
  // not always decompose into — and a matrix that is NEARLY right gives a sheet
  // that is plausibly wrong, the exact failure registration exists to remove.
  // So the assertion is on the operator, not on a decomposition of it.
  const t = { a: 1.04, b: 0.03, c: -0.02, d: 0.99, e: 12.5, f: -7.25 };
  const res = await buildOverlayPdf([
    { name: "base", bytes: await sheet("A"), pages: [0] },
    { name: "registered", bytes: await sheet("B"), pages: [0], transform: t },
  ]);

  const doc = await PDFDocument.load(res.bytes);
  const page = doc.getPages()[0];
  const text = contentText(doc, page);

  // The registered layer's matrix, and the identity for the unregistered one.
  assert.match(text, /1\.04 0\.03 -0\.02 0\.99 12\.5 -7\.25 cm/, `no registered cm in:\n${text}`);
  assert.match(text, /1 0 0 1 0 0 cm/, "the unregistered layer still gets an explicit identity");
});

test("an omitted transform is the identity, not a guessed alignment", async () => {
  // ⚠ "No transform" means none was SUPPLIED, not "none was needed". Overlay
  // never guesses an alignment, so two plot scales stay visibly different.
  const res = await buildOverlayPdf([
    { name: "a", bytes: await sheet("A"), pages: [0] },
    { name: "b", bytes: await sheet("B"), pages: [0] },
  ]);
  const doc = await PDFDocument.load(res.bytes);
  const text = contentText(doc, doc.getPages()[0]);
  assert.equal((text.match(/1 0 0 1 0 0 cm/g) ?? []).length, 2, "both layers at the identity");
});

/**
 * §277's *"superimposed in COLOUR"* — the pixels, deliberately.
 *
 * ## ⚠⚠ THE STRUCTURE TESTS ABOVE CANNOT SEE THIS, AND THE CONVERSE BIT ME
 *
 * This file's header explains why the assertions that matter are about
 * `/OCProperties` and `/OC`: a file that draws both sheets but registers no
 * groups *"looks completely correct on screen"*. True — and the opposite is
 * equally true. **A file with flawless optional-content structure can tint every
 * pixel on the sheet, or none, and every assertion above still passes.**
 *
 * ⚠ Measured 2026-09-05: the first tint implementation used a `/Luminosity`
 * mask without the inverting transfer function, and painted **1,090,584 px on a
 * 918×1188 render — the entire page**. The structural tests were green
 * throughout. These check the ink instead.
 */
async function inkColours(bytes: Uint8Array) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { createCanvas } = await import("@napi-rs/canvas");
  const d = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const p = await d.getPage(1);
  const vp = p.getViewport({ scale: 1.5 });
  const cv = createCanvas(vp.width, vp.height);
  const c = cv.getContext("2d");
  c.fillStyle = "white";
  c.fillRect(0, 0, vp.width, vp.height);
  await p.render({ canvas: c.canvas as never, canvasContext: c as never, viewport: vp }).promise;
  const img = c.getImageData(0, 0, cv.width, cv.height).data;
  await d.loadingTask.destroy();
  let ink = 0;
  let red = 0;
  let blue = 0;
  for (let i = 0; i < img.length; i += 4) {
    const [r, g, b] = [img[i], img[i + 1], img[i + 2]];
    if (r > 240 && g > 240 && b > 240) continue;
    ink++;
    if (r - b > 30) red++;
    else if (b - r > 30) blue++;
  }
  return { ink, red, blue, total: (vp.width | 0) * (vp.height | 0) };
}

/**
 * A black square at a GIVEN position.
 *
 * ⚠⚠ `sheet()` puts its square at a fixed (20, 20), so two of them overlap
 * exactly and the upper layer hides the lower one completely. The first version
 * of the test below used it and reported *"the first layer is not tinted red
 * (0 px)"* — **a fixture defect wearing a product defect's clothes.** Two layers
 * that cannot both be seen cannot show two colours.
 */
async function squareAt(x: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([300, 300]).drawRectangle({ x, y: 20, width: 40, height: 40, color: rgb(0, 0, 0) });
  return await doc.save();
}

test("⚠⚠ each layer is drawn in ITS OWN colour — two black sheets come back red and blue", async () => {
  // Both sources are pure black: any red or blue in the result came from the
  // overlay, which is what makes this measurable at all. ⚠ And they are drawn
  // at DIFFERENT x, so neither can hide the other.
  const out = await buildOverlayPdf([
    { name: "a", bytes: await squareAt(20), pages: [0] },
    { name: "b", bytes: await squareAt(120), pages: [0] },
  ]);
  const c = await inkColours(out.bytes);
  assert.ok(c.red > 100, `the first layer is not tinted red (${c.red} px)`);
  assert.ok(c.blue > 100, `the second layer is not tinted blue (${c.blue} px)`);
});

test("⚠⚠⚠ THE FLOOD GUARD — a tint must not paint the whole sheet", async () => {
  // The failure the first implementation actually produced: a mask that is
  // opaque everywhere covers the page in one colour, and every structural
  // assertion in this file stays green while the drawing is gone.
  const out = await buildOverlayPdf([
    { name: "a", bytes: await squareAt(20), pages: [0] },
    { name: "b", bytes: await squareAt(120), pages: [0] },
  ]);
  const c = await inkColours(out.bytes);
  assert.ok(
    c.ink < c.total * 0.5,
    `the tint flooded the sheet: ${c.ink} of ${c.total} px are inked`,
  );
});

test("⚠ `tint: null` keeps a sheet's own ink — the opt-out is real", async () => {
  const out = await buildOverlayPdf([
    { name: "a", bytes: await squareAt(20), pages: [0], tint: null },
    { name: "b", bytes: await squareAt(120), pages: [0], tint: null },
  ]);
  const c = await inkColours(out.bytes);
  assert.equal(c.red, 0, `an untinted overlay gained red (${c.red} px)`);
  assert.equal(c.blue, 0, `an untinted overlay gained blue (${c.blue} px)`);
  assert.ok(c.ink > 100, `nothing was drawn at all (${c.ink} px) — this test would be vacuous`);
});
