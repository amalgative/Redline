import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist";
import { tokenize, operations } from "./contentTokens.ts";
import { metricsForFont } from "./fontMetrics.ts";
import { walk } from "./textWalker.ts";
import { workerSrcForTest } from "../render/workerSrcForTest.ts";
import { SAMPLE } from "../testing/fixtures.ts";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrcForTest();

/**
 * ⚠⚠ **THE CONTROL FOR THE WHOLE WALKER, AND IT IS A DIFFERENT INSTRUMENT.**
 * Every other test in `textWalker.test.ts` checks the arithmetic against streams
 * I wrote, which means it checks my reading of the rules against my reading of
 * the rules. This one puts the walker's answer beside **pdf.js's**, on a page
 * that actually exists, and asks whether two independent implementations agree
 * about where the text is.
 *
 * ⚠ It compares POSITIONS, not a rendering. pdf.js reports each text item's own
 * transform; the walker computes a box per glyph. If those disagree by more than
 * a glyph's width, one of them is wrong and neither should be trusted to decide
 * what a redaction removes.
 */

async function walkPage1(path: string) {
  const doc = await PDFDocument.load(readFileSync(path), { updateMetadata: false });
  const page = doc.getPage(0);
  const ctx = doc.context;
  const resolve = (o: unknown) => (o instanceof PDFRef ? ctx.lookup(o) : o);

  const res = resolve(page.node.get(PDFName.of("Resources")));
  assert.ok(res instanceof PDFDict, "no /Resources");
  const fonts = resolve(res.get(PDFName.of("Font")));
  assert.ok(fonts instanceof PDFDict, "no /Font");

  const contents = resolve(page.node.get(PDFName.of("Contents")));
  const list = contents instanceof PDFArray ? contents.asArray().map(resolve) : contents ? [contents] : [];
  /* ⚠ A page's content may be an ARRAY of streams and an operation can span the
     join, so they are concatenated BEFORE tokenizing. See docs/REDACTION_APPLY.md. */
  const parts = list.filter((s): s is PDFRawStream => s instanceof PDFRawStream).map((s) => decodePDFRawStream(s).decode());
  const joined = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
  let at = 0;
  for (const p of parts) { joined.set(p, at); at += p.length; joined[at++] = 0x0a; }

  const r = walk(operations(tokenize(joined)), (name) => {
    const f = resolve(fonts.get(PDFName.of(name)));
    if (!(f instanceof PDFDict)) return { ok: false as const, reason: `/${name} is not in the page's /Font resource` };
    return metricsForFont(ctx, f);
  });
  return r;
}

test("⚠⚠ the walker AGREES WITH pdf.js about where the text is on a real page", async () => {
  const r = await walkPage1(SAMPLE);
  assert.equal(r.ok, true, `the walker refused sample.pdf: ${(r as { reason?: string }).reason}`);
  const mine = (r as { shows: { glyphs: { x0: number; y0: number; y1: number }[] }[] }).shows
    .filter((s) => s.glyphs.length > 0)
    .map((s) => ({ x0: s.glyphs[0]!.x0, y0: s.glyphs[0]!.y0, y1: s.glyphs[0]!.y1 }));
  assert.ok(mine.length >= 2, `only ${mine.length} runs located — sample.pdf visibly has more text than that`);

  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(readFileSync(SAMPLE)) }).promise;
  const content = await (await pdf.getPage(1)).getTextContent();
  const theirs = (content.items as { transform: number[]; str: string }[])
    .filter((i) => i.str.trim().length > 0)
    .map((i) => ({ x: i.transform[4]!, y: i.transform[5]! }));
  assert.ok(theirs.length >= 2, `pdf.js found only ${theirs.length} text items — the control is not reading the page`);

  /*
   * ⚠ Matched by nearest baseline rather than by index: the two libraries split
   * runs differently, and pairing them positionally would compare unrelated
   * items and fail for a reason that is not a defect.
   */
  for (const t of theirs) {
    const near = mine.filter((m) => t.y >= m.y0 - 1 && t.y <= m.y1 + 1);
    assert.ok(near.length > 0, `pdf.js reports text at y=${t.y.toFixed(1)} and the walker located no glyph box containing that baseline`);
    const dx = Math.min(...near.map((m) => Math.abs(m.x0 - t.x)));
    assert.ok(dx < 2, `the walker and pdf.js disagree by ${dx.toFixed(2)}pt on where a run starts (pdf.js x=${t.x.toFixed(2)})`);
  }
});
