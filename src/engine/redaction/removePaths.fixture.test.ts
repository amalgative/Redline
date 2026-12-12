import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFArray, PDFRef, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist";
import { tokenize, operations } from "./contentTokens.ts";
import { removeCoveredPaths } from "./removePaths.ts";
import { workerSrcForTest } from "../render/workerSrcForTest.ts";
import { SAMPLE } from "../testing/fixtures.ts";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrcForTest();

/**
 * ⚠ **The question units cannot answer: does a rewritten path stream survive
 * contact with a real producer's output, and does a reader still accept it?**
 *
 * The unit tests all run over streams I wrote, so they check my arithmetic
 * against my arithmetic. This one rewrites a page of `sample.pdf` and then asks
 * **pdf.js** to open the result and read it — a corrupted content stream, an
 * unbalanced `q`/`Q`, or a malformed number shows up here and nowhere above.
 *
 * ⚠ It is deliberately NOT a claim that the right ink was removed — proving
 * that needs a raster, which is a probe's job, not a unit test's. It is the
 * weaker and still necessary claim: **the file is still a file.**
 */
const copyFor = (b: Uint8Array) => Uint8Array.from(b);

/** The page of sample.pdf that actually carries vector work. */
async function pageWithPaths() {
  const doc = await PDFDocument.load(readFileSync(SAMPLE), { updateMetadata: false });
  const ctx = doc.context;
  const resolve = (o: unknown) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  for (let pi = 0; pi < doc.getPageCount(); pi++) {
    const page = doc.getPage(pi);
    const contents = resolve(page.node.get(PDFName.of("Contents")));
    const list = contents instanceof PDFArray ? contents.asArray().map(resolve) : contents ? [contents] : [];
    const parts = list.filter((s): s is PDFRawStream => s instanceof PDFRawStream).map((s) => decodePDFRawStream(s).decode());
    if (!parts.length) continue;
    const source = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
    let at = 0;
    for (const p of parts) { source.set(p, at); at += p.length; source[at++] = 0x0a; }
    const ops = operations(tokenize(source));
    const strokes = ops.filter((o) => o.op === "S" || o.op === "s").length;
    if (strokes > 0) {
      return { doc, ctx, page, source, ops, index: pi, strokes };
    }
  }
  throw new Error("no page of sample.pdf carries a stroked path — the fixture has changed");
}

test("⚠ a real page's paths can be clipped and the file still opens and reads", async () => {
  const { doc, ctx, page, source, ops, index, strokes } = await pageWithPaths();
  assert.ok(strokes > 0, "control: the page must actually contain stroked paths");

  /* A mark across the middle of the sheet, in page space. */
  const { width, height } = page.getSize();
  const mark = { x0: 0, y0: height * 0.45, x1: width, y1: height * 0.55 };

  const r = removeCoveredPaths(source, ops, [mark]);
  assert.equal(r.ok, true, `refused: ${(r as { reason?: string }).reason}`);
  const ok = r as Extract<typeof r, { ok: true }>;
  assert.ok(
    ok.segmentsClipped + ok.subpathsDropped > 0,
    `a band across the whole sheet touched no path at all (${strokes} strokes on the page) — the mark and the geometry are in different spaces`,
  );

  page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream(ok.bytes)));
  const saved = await doc.save();

  /* ⚠ THE POINT: a different library must still accept the bytes. */
  const pdf = await pdfjsLib.getDocument({ data: copyFor(saved) }).promise;
  assert.equal(pdf.numPages, 10, "the document must still have its pages");
  const reopened = await pdf.getPage(index + 1);
  const content = await reopened.getTextContent();
  assert.ok(Array.isArray(content.items), "pdf.js must still be able to walk the rewritten page");

  /* ⚠ And the TEXT must be untouched — this module has no business changing it,
     and a path rewrite that eats a BT block would show up right here. */
  const before = await (await pdfjsLib.getDocument({ data: copyFor(new Uint8Array(readFileSync(SAMPLE))) }).promise)
    .getPage(index + 1).then((p) => p.getTextContent());
  const strOf = (c: { items: unknown[] }) => (c.items as { str: string }[]).map((i) => i.str).join(" ");
  assert.equal(strOf(content), strOf(before), "clipping vector paths must not change a single character of the text");
});
