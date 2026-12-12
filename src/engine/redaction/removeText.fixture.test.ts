import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist";
import { tokenize, operations } from "./contentTokens.ts";
import { metricsForFont } from "./fontMetrics.ts";
import { walk, type ShowOp } from "./textWalker.ts";
import { removeCoveredText, type Rect } from "./removeText.ts";
import { workerSrcForTest } from "../render/workerSrcForTest.ts";
import { SAMPLE } from "../testing/fixtures.ts";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrcForTest();

/**
 * ⚠⚠ **THE PROOF THAT §179 ACTUALLY REMOVES TEXT, AND IT IS ASKED OF A
 * DIFFERENT INSTRUMENT.**
 *
 * Everything in `removeText.test.ts` checks the remover's output by re-walking
 * it with the walker that decided what to remove in the first place. That is my
 * arithmetic marking my own homework: if the walker put the glyphs in the wrong
 * place, it will agree with itself about where they went.
 *
 * This file redacts a word out of a REAL page and then asks **pdf.js** to
 * extract the text. The claim being tested is the only one that matters to a
 * user — *the word is not in the file any more* — and it is answered by the
 * library an adversary would reach for, not by ours.
 *
 * ⚠⚠ **AND IT CARRIES ITS OWN CONTROL, BECAUSE THE OBVIOUS TEST CANNOT FAIL
 * USEFULLY.** "The word is absent afterwards" is satisfied completely by
 * deleting the page's whole content stream — by a redaction so aggressive it
 * destroys the document. So every case here also asserts what must SURVIVE. A
 * removal that takes the neighbours with it fails just as loudly as one that
 * takes nothing.
 */

interface Page {
  doc: PDFDocument;
  save(bytes: Uint8Array): Promise<Uint8Array>;
  source: Uint8Array;
  ops: ReturnType<typeof operations>;
  shows: ShowOp[];
}

async function loadPage(path: string, index: number): Promise<Page> {
  const doc = await PDFDocument.load(readFileSync(path), { updateMetadata: false });
  const ctx = doc.context;
  const page = doc.getPage(index);
  const resolve = (o: unknown) => (o instanceof PDFRef ? ctx.lookup(o) : o);

  const res = resolve(page.node.get(PDFName.of("Resources")));
  assert.ok(res instanceof PDFDict, "no /Resources");
  const fonts = resolve(res.get(PDFName.of("Font")));
  assert.ok(fonts instanceof PDFDict, "no /Font");

  const contents = resolve(page.node.get(PDFName.of("Contents")));
  const list = contents instanceof PDFArray ? contents.asArray().map(resolve) : contents ? [contents] : [];
  /* ⚠ A page's content may be an ARRAY of streams and an operation can span the
     join, so they are concatenated BEFORE tokenizing. docs/REDACTION_APPLY.md. */
  const parts = list.filter((s): s is PDFRawStream => s instanceof PDFRawStream).map((s) => decodePDFRawStream(s).decode());
  const source = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
  let at = 0;
  for (const p of parts) { source.set(p, at); at += p.length; source[at++] = 0x0a; }

  const ops = operations(tokenize(source));
  const r = walk(ops, (name) => {
    const f = resolve(fonts.get(PDFName.of(name)));
    if (!(f instanceof PDFDict)) return { ok: false as const, reason: `/${name} is not in the page's /Font resource` };
    return metricsForFont(ctx, f);
  });
  assert.equal(r.ok, true, `the walker refused page ${index + 1}: ${(r as { reason?: string }).reason}`);

  return {
    doc,
    source,
    ops,
    shows: (r as { shows: ShowOp[] }).shows,
    async save(bytes: Uint8Array) {
      page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream(bytes)));
      return doc.save();
    },
  };
}

/**
 * ⚠⚠ **A HARNESS TRAP, NOT A PRODUCT ONE — pdf.js TAKES OWNERSHIP OF THE BYTES
 * YOU HAND IT.** `getDocument` transfers the buffer to its worker port, which
 * DETACHES it, so a second call on the same array throws a bare `DOMException`
 * from `structuredClone` with an EMPTY message. It reads like a corrupt PDF and
 * it is nothing of the kind: this file asks pdf.js about the same document
 * twice, once for the mark and once for the verdict. Every call gets its own
 * copy so the caller's array is never the one that gets taken.
 */
const copyFor = (bytes: Uint8Array): Uint8Array => Uint8Array.from(bytes);

/** Every non-empty string pdf.js can extract from one page of a document. */
async function extract(bytes: Uint8Array, index: number): Promise<string> {
  const pdf = await pdfjsLib.getDocument({ data: copyFor(bytes) }).promise;
  const content = await (await pdf.getPage(index + 1)).getTextContent();
  return (content.items as { str: string }[]).map((i) => i.str).join(" ");
}

/**
 * The box **pdf.js** reports for a line, in PDF user space.
 *
 * ⚠⚠ **THIS IS WHAT MAKES THE MARK AN INDEPENDENT ORACLE.** A rectangle derived
 * from the walker's own glyph boxes cannot detect a walker that puts glyphs in
 * the wrong place: the boxes and the mark are wrong together, they still
 * intersect each other, and the right characters are removed for the wrong
 * reason. Taking the mark from the other library breaks that circle — if the two
 * disagree about where the line is, our glyphs miss their mark and the text
 * survives, which the assertions below report.
 *
 * ⚠ **AND HERE IS EXACTLY HOW MUCH IT CAN SEE, MEASURED RATHER THAN CLAIMED.**
 * Displacing every `Tm` on the page vertically:
 *
 * | displacement | walker-marked test | this one |
 * |---|---|---|
 * | +3 pt | green | green |
 * | +8 pt | green | green |
 * | +20 pt | green | **RED** |
 *
 * So it catches an error of about a LINE HEIGHT and upwards, on 13pt text, and
 * it is blind below that. It is a control against a walker that has lost its
 * place, not against one that is a fraction of a glyph out. **Do not cite it as
 * proof the positions are right** — cite it as proof they are not badly wrong.
 * The walker-marked test is blind to displacement at ANY magnitude, which is
 * what earns this one its place beside it.
 */
async function markFromPdfJs(bytes: Uint8Array, index: number, needle: string): Promise<Rect> {
  const pdf = await pdfjsLib.getDocument({ data: copyFor(bytes) }).promise;
  const content = await (await pdf.getPage(index + 1)).getTextContent();
  const item = (content.items as { str: string; transform: number[]; width: number; height: number }[])
    .find((i) => i.str.includes(needle));
  assert.ok(item, `pdf.js does not report a text item containing ${JSON.stringify(needle)} — the fixture has changed`);
  const x = item.transform[4]!;
  const y = item.transform[5]!;
  /* ⚠ transform[4],[5] is the BASELINE origin, so the box runs from a little
     below it to a full text height above. Generous on purpose — rule 2. */
  return { x0: x, y0: y - item.height * 0.3, x1: x + item.width, y1: y + item.height };
}

/**
 * The axis-aligned box around a word, taken from the walker's own glyph boxes.
 *
 * ⚠⚠ **A MARK BUILT THIS WAY CANNOT DETECT A MISLOCATED GLYPH, AND I FIRST
 * WROTE THE OPPOSITE HERE.** The claim was that a walker placing glyphs wrongly
 * would remove the wrong ones and be caught. It would not: the mark is derived
 * from the same wrong boxes, so it lands on them, and exactly the intended
 * CHARACTERS are removed — by index, in a place nobody checked. Proved by
 * mutation: displacing every `Tm` on the page by 20pt leaves every test that
 * uses this locator GREEN, and turns the `markFromPdfJs` one red.
 *
 * ⚠ So this locator is for the SPLIT tests, where the question is which glyphs
 * of a run survive. The position question belongs to `markFromPdfJs`, and the
 * two must not be confused again.
 */
function locate(shows: readonly ShowOp[], needle: string): Rect {
  for (const s of shows) {
    const run = String.fromCharCode(...s.glyphs.map((g) => g.code));
    const at = run.indexOf(needle);
    if (at < 0) continue;
    const gs = s.glyphs.slice(at, at + needle.length);
    return {
      x0: Math.min(...gs.map((g) => g.x0)), y0: Math.min(...gs.map((g) => g.y0)),
      x1: Math.max(...gs.map((g) => g.x1)), y1: Math.max(...gs.map((g) => g.y1)),
    };
  }
  throw new Error(`"${needle}" is not on this page — the fixture has changed and this test is measuring the wrong thing`);
}

/*
 * Page 10 of sample.pdf is prose: several paragraphs, plus vertical and angled
 * runs. ⚠ Addressed by INDEX 9 and asserted by content below, so a reordered
 * fixture fails loudly instead of quietly testing a blank sheet.
 *
 * ⚠⚠ **WHAT THIS FIXTURE CANNOT TEST, MEASURED — DO NOT WRITE A CONTROL HERE
 * AND BELIEVE IT COVERS THE MATRIX ORDER.** All **33** show operations across
 * all **10** pages of `sample.pdf` run with an IDENTITY CTM: every `cm` in the
 * file is a pure translation inside a `q…Q` that closes before its `BT`. So
 * `multiply(tm, ctm)` and `multiply(ctm, tm)` are numerically EQUAL at every
 * glyph in this document, and swapping them is a provable no-op that no test
 * built on this file can ever catch. It was tried against both real-page
 * controls here and both stayed green.
 *
 * ⚠ The composition order is pinned in exactly one place — the
 * "Tm is composed INTO the CTM, in that order — with neither matrix identity"
 * case in `textWalker.test.ts`, on a CONSTRUCTED stream. That is not a gap to
 * be filled with another fixture test; it is a property of the fixture, and the
 * thing that would change it is **a page whose text sits under a scaling or
 * rotating `cm`** — which is what to look for in the four fixtures the owner owes.
 */
const PROSE = 9;

test("⚠⚠ a redacted word is GONE from the file — asked of pdf.js, not of our own walker", async () => {
  const page = await loadPage(SAMPLE, PROSE);

  const before = await extract(new Uint8Array(readFileSync(SAMPLE)), PROSE);
  assert.ok(before.includes("several"), "control: the word must be extractable BEFORE the redaction, or this test proves nothing");
  assert.ok(before.includes("This paragraph spans"), "control: the fixture is not the page this test was written against");

  const r = removeCoveredText(page.source, page.ops, page.shows, [locate(page.shows, "several")]);
  assert.equal(r.ok, true, `removal refused: ${(r as { reason?: string }).reason}`);
  const ok = r as Extract<typeof r, { ok: true }>;
  assert.equal(ok.glyphsRemoved, 7, "exactly the seven glyphs of the word");
  assert.equal(ok.opsRewritten, 1, "one line rewritten — a mark on one word must not touch the rest of the page");

  const after = await extract(await page.save(ok.bytes), PROSE);

  assert.ok(!after.includes("several"), `the redacted word is STILL EXTRACTABLE after the purge: ${JSON.stringify(after.slice(0, 400))}`);

  /* ⚠⚠ THE CONTROL. Deleting the whole content stream would satisfy the
     assertion above completely. These are what must survive it. */
  assert.ok(after.includes("This paragraph spans"), "the words before the mark were removed too — this is over-redaction, not redaction");
  assert.ok(after.includes("lines so you can drag the"), "the words after the mark were removed too");
  assert.ok(after.includes("HIGHLIGHT TEST PAGE"), "an unrelated line elsewhere on the page was destroyed");
  assert.ok(after.includes("stacked duplicate rectangles"), "an unrelated paragraph was destroyed");
});

test("⚠⚠ a mark drawn where PDF.JS says the line is removes THAT line — the two libraries must agree about position", async () => {
  /*
   * ⚠⚠ **THIS IS THE POSITION CONTROL, AND THE TEST ABOVE IS NOT ONE.** There
   * the mark comes from the walker's own glyph boxes, so the mark and the
   * glyphs are wrong together and still intersect — a walker that mislocates
   * every glyph on the page passes it. Here the mark comes from pdf.js. If our
   * arithmetic and theirs disagree about where this line sits, our glyphs do
   * not fall inside their rectangle, nothing is removed, and the line is still
   * extractable at the bottom of this test.
   */
  const original = new Uint8Array(readFileSync(SAMPLE));
  const target = "Multi-line";
  const mark = await markFromPdfJs(original, PROSE, target);

  const before = await extract(original, PROSE);
  assert.ok(before.includes(target), "control: the line must be extractable before the redaction");

  const page = await loadPage(SAMPLE, PROSE);
  const r = removeCoveredText(page.source, page.ops, page.shows, [mark]);
  assert.equal(r.ok, true, `removal refused: ${(r as { reason?: string }).reason}`);
  const ok = r as Extract<typeof r, { ok: true }>;
  assert.ok(ok.glyphsRemoved > 0, "pdf.js says the line is here and our walker found no glyph in that rectangle — the two disagree about where the text is");

  const after = await extract(await page.save(ok.bytes), PROSE);
  assert.ok(!after.includes(target), `the line pdf.js pointed at is still extractable: ${JSON.stringify(after.slice(0, 400))}`);

  /* The control, again: a mark on one line must leave the others alone. */
  assert.ok(after.includes("HIGHLIGHT TEST PAGE"), "an unrelated heading was destroyed");
  assert.ok(after.includes("stacked duplicate rectangles"), "an unrelated paragraph was destroyed");
});

test("⚠ a page with no mark on it comes back BYTE-IDENTICAL, and still opens", async () => {
  const page = await loadPage(SAMPLE, PROSE);
  const r = removeCoveredText(page.source, page.ops, page.shows, []);
  assert.equal(r.ok, true);
  const ok = r as Extract<typeof r, { ok: true }>;
  assert.deepEqual([...ok.bytes], [...page.source], "no marks must mean no rewritten bytes at all");

  const after = await extract(await page.save(ok.bytes), PROSE);
  assert.ok(after.includes("several"), "nothing was marked, so nothing should have gone");
  assert.ok(after.includes("HIGHLIGHT TEST PAGE"));
});
