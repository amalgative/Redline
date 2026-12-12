import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { embedFonts, type PdfaFontSource } from "./pdfaFonts.ts";
import { cidDocWithoutProgram, findCffFont, simpleFontDoc } from "./pdfaFixture.ts";
import { glyphNameToText } from "./pdfaEncodings.ts";

/**
 * `spec.md` §58.1.1 — the fonts v1 refused: /Differences, MacRoman, a built-in
 * StandardEncoding, and non-embedded CID fonts.
 *
 * ⚠⚠ The oracle is pdf.js reading the TEXT back after embedding: a wrong code → glyph
 * mapping produces a file veraPDF accepts while drawing other letters, and only
 * reading the characters catches that. veraPDF conformance for the same shapes is in
 * `pdfa.veraPdf.test.ts`.
 */

const LIB = new Uint8Array(readFileSync(fileURLToPath(new URL("../../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf", import.meta.url))));
const installed: PdfaFontSource = { exact: async () => ({ bytes: LIB, index: 0 }), lookalikes: () => [], face: async () => null };

async function textOf(bytes: Uint8Array): Promise<string> {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const t = ((await (await doc.getPage(1)).getTextContent()).items as { str: string }[]).map((i) => i.str).join("");
  await doc.loadingTask.destroy();
  return t;
}

async function embedAndRead(bytes: Uint8Array, source = installed) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const r = await embedFonts(doc, source, {});
  const out = await doc.save();
  return { r, out, text: await textOf(out), doc: await PDFDocument.load(out, { updateMetadata: false }) };
}

const fontDict = (doc: PDFDocument) =>
  doc.context.enumerateIndirectObjects().map(([, o]) => o).find((o): o is PDFDict => o instanceof PDFDict && o.get(PDFName.of("Type"))?.toString() === "/Font")!;

test("glyph names read as characters: known names, uniXXXX, uXXXXX — and an unknown name is null", () => {
  assert.equal(glyphNameToText("Aring"), "Å");
  assert.equal(glyphNameToText("uni2192"), "→");
  assert.equal(glyphNameToText("u1F600"), "😀");
  assert.equal(glyphNameToText("fi"), "ﬁ");
  assert.equal(glyphNameToText("g123"), null);
});

test("⚠⚠ /Differences: the renamed codes draw the renamed glyphs — read back by pdf.js — and the encoding stays as written", async () => {
  const bytes = await simpleFontDoc((d) => d.context.obj({ Type: "Encoding", BaseEncoding: "WinAnsiEncoding", Differences: [65, PDFName.of("Aring"), PDFName.of("uni00E9")] }), [0x41, 0x42, 0x43]);
  const { r, text, doc } = await embedAndRead(bytes);
  assert.deepEqual(r.problems, []);
  assert.equal(text, "Åé" + "C", "code 65 draws Å, 66 draws é, 67 is still C");
  const f = fontDict(doc);
  assert.ok(f.lookup(PDFName.of("Encoding")) instanceof PDFDict, "the /Differences dictionary is kept");
  const fk = fontkit.create(LIB);
  const widths = f.lookup(PDFName.of("Widths"), PDFArray);
  assert.equal((widths.get(65) as PDFNumber).asNumber(), Math.round(fk.glyphForCodePoint(0xc5).advanceWidth * (1000 / fk.unitsPerEm)), "the width at 65 is Å's, not A's");
});

test("MacRoman: 0x8A draws ä; a code the PDF table and Mac OS disagree on (0xDB) is refused by code", async () => {
  const ok = await embedAndRead(await simpleFontDoc(() => PDFName.of("MacRomanEncoding"), [0x4d, 0x8a]));
  assert.deepEqual(ok.r.problems, []);
  assert.equal(ok.text, "Mä");
  const doubt = await embedAndRead(await simpleFontDoc(() => PDFName.of("MacRomanEncoding"), [0x4d, 0xdb]));
  assert.equal(doubt.r.problems[0]?.kind, "unsupported");
  assert.match((doubt.r.problems[0] as { why: string }).why, /code 219/);
});

test("⚠ a built-in StandardEncoding keeps its apostrophe: code 39 is ’ before AND after, via a written /Differences", async () => {
  const bytes = await simpleFontDoc(() => null, [0x49, 0x27, 0x6d]);
  const before = await textOf(bytes);
  const { r, text, doc } = await embedAndRead(bytes);
  assert.deepEqual(r.problems, []);
  assert.equal(before, "I’m", "CONTROL: a viewer reads the built-in encoding as ’");
  assert.equal(text, "I’m", "…and so does the embedded file — WinAnsi alone would have made it '");
  const enc = fontDict(doc).lookup(PDFName.of("Encoding"), PDFDict);
  assert.match(String(enc.lookup(PDFName.of("Differences"))), /39 \/quoteright 96 \/quoteleft/);
});

test("⚠⚠⚠ a non-embedded CID font gets the SAME installed font back — verified glyph by glyph — and reads the same", async () => {
  const bytes = await cidDocWithoutProgram(LIB, false);
  const before = await textOf(bytes);
  const { r, text, doc } = await embedAndRead(bytes);
  assert.deepEqual(r.problems, []);
  assert.equal(r.done[0]?.kind, "embedded");
  assert.equal(text, before, "the text reads exactly as it did");
  assert.equal(text, "SHEET A-101");
  const has = doc.context.enumerateIndirectObjects().some(([, o]) => o instanceof PDFDict && o.has(PDFName.of("FontFile2")));
  assert.ok(has, "the program is back inside");
});

test("⚠⚠⚠ …and a DIFFERENT font version (glyph numbers that disagree with /ToUnicode) is refused, naming a glyph", async () => {
  // A subset renumbers glyphs, so the full installed font's glyph N is some other letter.
  const { r, doc } = await embedAndRead(await cidDocWithoutProgram(LIB, true));
  assert.equal(r.done.length, 0);
  assert.equal(r.problems[0]?.kind, "unsupported");
  assert.match((r.problems[0] as { why: string }).why, /different version.*glyph \d+ should be/);
  const stillMissing = !doc.context.enumerateIndirectObjects().some(([, o]) => o instanceof PDFRawStream && o.dict.has(PDFName.of("Length1")));
  assert.ok(stillMissing, "nothing was embedded");
});

test("⚠ a CID font is never offered a lookalike — the question would have no safe yes", async () => {
  const none: PdfaFontSource = { exact: async () => null, lookalikes: () => ["Arial"], face: async () => ({ bytes: LIB, index: 0 }) };
  const { r } = await embedAndRead(await cidDocWithoutProgram(LIB, false), none);
  assert.deepEqual(r.problems.map((p) => p.kind), ["unsupported"]);
  assert.match((r.problems[0] as { why: string }).why, /a similar font cannot stand in/);
});

test("⚠ a /Differences dictionary over the built-in encoding is restated over WinAnsi — StandardEncoding is not a legal /BaseEncoding", async () => {
  const bytes = await simpleFontDoc((d) => d.context.obj({ Type: "Encoding", Differences: [65, PDFName.of("Aring")] }), [0x41, 0x27, 0x73]);
  const { r, text, doc } = await embedAndRead(bytes);
  assert.deepEqual(r.problems, []);
  assert.equal(text, "Å’s", "Å from the Differences, ’ from the built-in encoding");
  const enc = fontDict(doc).lookup(PDFName.of("Encoding"), PDFDict);
  assert.equal(enc.get(PDFName.of("BaseEncoding"))?.toString(), "/WinAnsiEncoding");
});

const CFF = findCffFont();
const NO_CFF_FONT = CFF ? undefined : "no Latin OpenType-CFF font on this host (none ships with macOS)";

test("an OpenType-CFF program goes in as FontFile3 /OpenType, and the text reads back", { skip: NO_CFF_FONT }, async () => {
  const program = new Uint8Array(readFileSync(CFF!));
  const src: PdfaFontSource = { exact: async () => ({ bytes: program, index: 0 }), lookalikes: () => [], face: async () => null };
  const { r, text, doc } = await embedAndRead(await simpleFontDoc(() => PDFName.of("WinAnsiEncoding"), [0x50, 0x6c, 0x61, 0x6e]), src);
  assert.deepEqual(r.problems, [], `embedding ${CFF}`);
  assert.equal(text, "Plan");
  const file = doc.context.enumerateIndirectObjects().map(([, o]) => o).find((o): o is PDFRawStream => o instanceof PDFRawStream && o.dict.get(PDFName.of("Subtype"))?.toString() === "/OpenType");
  assert.ok(file, "a FontFile3 stream with /Subtype /OpenType");
});
