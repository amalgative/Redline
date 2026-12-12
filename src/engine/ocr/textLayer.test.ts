import test from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDocument, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { appendTextLayer, encodable, MIN_CONFIDENCE, placeWords, type OcrPage, type OcrWord } from "./textLayer.ts";

/**
 * H4c - the invisible text layer, gated with pdf.js as the oracle.
 *
 * ## ⚠⚠⚠ THE ORACLE IS AN EXTRACTOR, NOT THE OPERATORS WE EMITTED
 *
 * Asserting that the content stream contains `3 Tr` and a plausible `Tz` proves
 * this module can write what it meant to write. It cannot prove a reader gets
 * the words back, at the right place, the right way up - and "the right way up"
 * is the one a symmetric title block hides. So every positional claim below is
 * read back out with pdf.js, which is a different implementation that knows
 * nothing about how the bytes were produced.
 *
 * ## ⚠⚠ THE NUMBER THAT DECIDES THE FEATURE
 *
 * H4's gate: *"the hit rectangle lands on the printed text (within 2pt)"*.
 * That is what `WITHIN_PT` is, and the without-`Tz` control is run beside it so
 * the tolerance is measured against a real alternative rather than asserted
 * against nothing.
 */

/** H4's gate tolerance, in points. */
const WITHIN_PT = 2;

const DPI = 300;
const px = (pt: number) => (pt * DPI) / 72;

/**
 * A title-block line at a known place, in image pixels at 300 DPI.
 *
 * ⚠ The words have very different natural widths in Helvetica - `SHEET` is
 * wide, `A-101` is narrow and full of thin glyphs - so a layer that ignores
 * `Tz` drifts measurably by the third word. A line of same-width words would
 * pass either way and prove nothing.
 */
const WORDS: { text: string; xPt: number; wPt: number }[] = [
  { text: "SHEET", xPt: 40, wPt: 46 },
  { text: "NUMBER", xPt: 95, wPt: 62 },
  { text: "A-101", xPt: 170, wPt: 38 },
];
/** Baseline row: 60pt from the TOP of a 612x792 page. */
const TOP_PT = 60;
const HEIGHT_PT = 10;

function page(over: Partial<OcrPage> = {}): OcrPage {
  const words: OcrWord[] = WORDS.map((w) => ({
    text: w.text,
    confidence: 92,
    bounds: { left: px(w.xPt), top: px(TOP_PT), width: px(w.wPt), height: px(HEIGHT_PT) },
  }));
  return {
    lines: [{ words, bounds: { left: px(40), top: px(TOP_PT), width: px(168), height: px(HEIGHT_PT) } }],
    language: "eng",
    imageDimensions: { width: px(612), height: px(792) },
    dpi: DPI,
    pageRotation: 0,
    ...over,
  };
}

async function blank(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return doc.save({ useObjectStreams: false });
}

/**
 * What a reader gets back: the word, its left edge, its baseline, its width.
 *
 * pdf.js types `items` as `TextItem | TextMarkedContent`, and only the first
 * carries `str`/`transform`/`width`. Narrowed through a local shape rather
 * than a type predicate, which `tsc` refuses because the shape is a subset.
 */
interface Extracted { str?: string; transform?: number[]; width?: number }

async function extract(bytes: Uint8Array) {
  const doc = await pdfjs.getDocument({ data: Uint8Array.from(bytes) }).promise;
  const tc = await (await doc.getPage(1)).getTextContent();
  const out = (tc.items as Extracted[])
    .filter((it) => typeof it.str === "string" && it.str.trim().length > 0 && it.transform)
    .map((it) => ({
      text: it.str as string,
      x: (it.transform as number[])[4],
      y: (it.transform as number[])[5],
      width: it.width ?? 0,
    }));
  await doc.loadingTask.destroy();
  return out;
}

/* --- the oracle: a reader gets the words back, where the ink is ---------- */

test("⚠⚠⚠ THE ORACLE - pdf.js reads the words back, at the right x and the right way up", async () => {
  const r = await appendTextLayer(await blank(), new Map([[0, page()]]));
  assert.equal(r.wordsPlaced, 3, JSON.stringify(r.dropped));

  const got = await extract(r.bytes);
  assert.deepEqual(got.map((g) => g.text), ["SHEET", "NUMBER", "A-101"]);

  for (let i = 0; i < WORDS.length; i++) {
    const want = WORDS[i];
    assert.ok(
      Math.abs(got[i].x - want.xPt) <= WITHIN_PT,
      `${want.text}: left edge ${got[i].x.toFixed(2)}pt, wanted ${want.xPt}pt`,
    );
    /* ⚠⚠ Y-UP. The ink's top is 60pt from the page top, so on a 792pt page its
       bottom sits at 792 - 70 = 722pt and the baseline just above it. A layer
       that forgot the flip puts this at ~70pt and every check but this one
       still passes. */
    assert.ok(
      got[i].y > 792 - TOP_PT - HEIGHT_PT - 1 && got[i].y < 792 - TOP_PT,
      `${want.text}: baseline ${got[i].y.toFixed(2)}pt is not inside the ink's band`,
    );
  }
});

/**
 * ⚠⚠⚠ **THE `Tz` PROOF, WITH THE CONTROL RUN BESIDE IT.** H4c: without per-word
 * horizontal scaling, *"selection highlights drift across the line and every
 * marquee selection grabs the wrong words"*. This measures both.
 */
test("⚠⚠⚠ THE Tz PROOF - each word's WIDTH matches the ink, and without Tz it would not", async () => {
  const r = await appendTextLayer(await blank(), new Map([[0, page()]]));
  const got = await extract(r.bytes);

  const helv = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
  let worstWith = 0;
  let worstWithout = 0;
  for (let i = 0; i < WORDS.length; i++) {
    worstWith = Math.max(worstWith, Math.abs(got[i].width - WORDS[i].wPt));
    /* ⚠ THE CONTROL: what the same string would measure at the same size with no
       squeeze at all - i.e. what this module would produce with the one line
       `tz` computes deleted. */
    worstWithout = Math.max(
      worstWithout,
      Math.abs(helv.widthOfTextAtSize(WORDS[i].text, HEIGHT_PT) - WORDS[i].wPt),
    );
  }
  assert.ok(worstWith <= WITHIN_PT, `with Tz the worst width error is ${worstWith.toFixed(2)}pt`);
  assert.ok(
    worstWithout > WITHIN_PT * 2,
    `THE CONTROL - without Tz the error must be large, or this test measures nothing (${worstWithout.toFixed(2)}pt)`,
  );
});

/* --- invisible, and only the text layer is added ------------------------- */

/**
 * ⚠⚠ The content stream is FLATE-COMPRESSED, so a byte search over the saved
 * file finds nothing and reports a clean pass on a layer with no `3 Tr` in it.
 * A first draft of this test did exactly that. Decoded here.
 */
async function contentOf(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes, { throwOnInvalidObject: false });
  const c = doc.context.lookup(doc.getPage(0).node.get(PDFName.of("Contents")));
  const streams = c instanceof PDFArray ? c.asArray().map((r) => doc.context.lookup(r)) : [c];
  const parts: string[] = [];
  for (const x of streams) {
    if (x instanceof PDFRawStream) parts.push(Buffer.from(decodePDFRawStream(x).decode()).toString("latin1"));
  }
  return parts.join("\n");
}

test("the layer is INVISIBLE - render mode 3, and nothing else is painted", async () => {
  const r = await appendTextLayer(await blank(), new Map([[0, page()]]));
  const raw = await contentOf(r.bytes);
  assert.match(raw, /3 Tr/, `render mode 3 must be set: ${JSON.stringify(raw.slice(0, 120))}`);
  assert.match(raw, /\bTz\b/, "and Tz must be emitted at all");
  assert.doesNotMatch(raw, /\bre\s+f\b/, "nothing may be filled");
  /* ⚠ The wrap, read from the bytes rather than assumed. */
  assert.match(raw, /^q\n/, "the run opens with q");
  assert.match(raw, /Q\n?$/, "and closes with Q");
});

/**
 * ⚠⚠⚠ **THIS TEST CANNOT ATTRIBUTE ITS OWN RESULT, AND THAT IS RECORDED RATHER
 * THAN GLOSSED.** It proves the OUTCOME - a page whose stream ends mid-matrix
 * does not move the layer. It does not prove `appendTextLayer`'s own `q ... Q`
 * is what achieved it: measured 2026-09-09, `pdf-lib`'s `pushOperators` already
 * brackets the existing content, so deleting our pair leaves this test PASSING.
 *
 * That is why the byte assertions live in the test above: one proves the
 * pair is emitted, this one proves the geometry survives. Neither is
 * sufficient, and this one alone would report health it never measured.
 */
test("a page ending mid-matrix cannot move the layer", async () => {
  const doc = await PDFDocument.load(await blank());
  const p = doc.getPage(0);
  /* A deliberately unbalanced page: half the sheet's scale, never restored. */
  p.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream("q\n0.5 0 0 0.5 0 0 cm\n")));
  const r = await appendTextLayer(await doc.save({ useObjectStreams: false }), new Map([[0, page()]]));
  const got = await extract(r.bytes);
  assert.equal(got.length, 3, "the words must still arrive");
  assert.ok(
    Math.abs(got[0].x - WORDS[0].xPt) <= WITHIN_PT,
    `a trailing cm must not move the layer: ${got[0].x.toFixed(2)}pt vs ${WORDS[0].xPt}pt`,
  );
});

/* --- what is dropped, and it is reported -------------------------------- */

test("a low-confidence word is dropped and COUNTED, never placed", async () => {
  const p = page();
  p.lines[0].words[1].confidence = MIN_CONFIDENCE - 1;
  const r = await appendTextLayer(await blank(), new Map([[0, p]]));
  assert.equal(r.wordsPlaced, 2);
  assert.equal(r.dropped.lowConfidence, 1);
  assert.deepEqual((await extract(r.bytes)).map((g) => g.text), ["SHEET", "A-101"]);
});

/**
 * ⚠⚠ **A WORD HELVETICA CANNOT ENCODE IS COUNTED SEPARATELY**, because the fix
 * differs: a low score means look at the scan, an unencodable glyph means the
 * font is wrong for this language. Collapsing them into one number sends
 * somebody to the wrong place.
 */
test("an unencodable word is counted as unencodable, not as unmeasurable", async () => {
  const p = page();
  p.lines[0].words[1].text = "中文";
  const r = await appendTextLayer(await blank(), new Map([[0, p]]));
  assert.equal(r.wordsPlaced, 2);
  assert.equal(r.dropped.unencodable, 1, JSON.stringify(r.dropped));
  assert.equal(r.dropped.lowConfidence, 0);
});

test("encodable() draws the line where WinAnsi does", () => {
  assert.equal(encodable("A-101"), true);
  assert.equal(encodable("50°"), true, "degree sign is in WinAnsi");
  assert.equal(encodable("中"), false);
});

test("a zero-height box is dropped rather than dividing by nothing", () => {
  const p = page();
  p.lines[0].words[0].bounds.height = 0;
  const { placements, dropped } = placeWords(p, { width: 612, height: 792 }, () => 30);
  assert.equal(placements.length, 2);
  assert.equal(dropped.unmeasurable, 1);
});

/**
 * ⚠ The px-to-pt divisor is the page's OWN dpi, not a constant. A layer that
 * assumed 300 on a 150-DPI scan places every word at twice its distance from
 * the origin - which looks fine for the first word on the page.
 */
test("the DPI is read from the page, not assumed", () => {
  const at150 = placeWords(page({ dpi: 150 }), { width: 612, height: 792 }, () => 30).placements;
  const at300 = placeWords(page({ dpi: 300 }), { width: 612, height: 792 }, () => 30).placements;
  assert.ok(Math.abs(at150[0].x - at300[0].x * 2) < 0.001, `${at150[0].x} vs ${at300[0].x}`);
});

test("a page index outside the document is skipped, not thrown on", async () => {
  const r = await appendTextLayer(await blank(), new Map([[7, page()]]));
  assert.equal(r.wordsPlaced, 0);
});
