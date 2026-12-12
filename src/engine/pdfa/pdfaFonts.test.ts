import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, StandardFonts } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { embedFonts, parseFontName, type PdfaFontSource } from "./pdfaFonts.ts";
import { tables } from "../fonts/sfnt.ts";

/** `spec.md` §58.1.1 — which fonts get embedded, from where, and when the user is asked. */

const font = (name: string) =>
  new Uint8Array(readFileSync(fileURLToPath(new URL(`../../../node_modules/pdfjs-dist/standard_fonts/${name}`, import.meta.url))));
const LIB = font("LiberationSans-Regular.ttf");
const LIB_B = font("LiberationSans-Bold.ttf");

function restricted(d: Uint8Array) {
  const out = d.slice();
  const os2 = tables(out, 0)!.find((t) => t.tag === "OS/2")!;
  out[os2.offset + 9] = 2;
  return out;
}

/** A two-page document drawing Helvetica and Helvetica-Bold, neither embedded. */
async function helveticaDoc() {
  const doc = await PDFDocument.create();
  const h = await doc.embedFont(StandardFonts.Helvetica);
  const hb = await doc.embedFont(StandardFonts.HelveticaBold);
  doc.addPage().drawText("Plan", { font: h, x: 50, y: 700, size: 12 });
  doc.addPage().drawText("Section", { font: hb, x: 50, y: 700, size: 12 });
  return PDFDocument.load(await doc.save(), { updateMetadata: false });
}

const source = (over: Partial<PdfaFontSource> = {}): PdfaFontSource => ({
  exact: async () => null,
  lookalikes: () => [],
  face: async () => null,
  ...over,
});

test("font names come apart the ways PDF writers spell them", () => {
  const cases: [string, string, boolean, boolean][] = [
    ["/Helvetica", "Helvetica", false, false],
    ["/Helvetica-BoldOblique", "Helvetica", true, true],
    ["/Times-Roman", "Times", false, false],
    ["/ArialMT", "Arial", false, false],
    ["/Arial-BoldItalicMT", "Arial", true, true],
    ["/TimesNewRomanPS-BoldMT", "Times New Roman", true, false],
    ["/ABCDEF+Calibri-Light", "Calibri", false, false],
    ["/Arial,Bold", "Arial", true, false],
    ["/CourierNewPSMT", "Courier New", false, false],
  ];
  for (const [raw, family, bold, italic] of cases) {
    const p = parseFontName(raw);
    assert.deepEqual([p.family, p.bold, p.italic], [family, bold, italic], raw);
  }
  assert.equal(parseFontName("/ABCDEF+Calibri-Light").postScriptName, "Calibri-Light", "the subset tag is dropped");
});

test("⚠⚠ an INSTALLED font is embedded, with widths and a descriptor from the program itself", async () => {
  const doc = await helveticaDoc();
  const r = await embedFonts(doc, source({ exact: async (n) => ({ bytes: n.bold ? LIB_B : LIB, index: 0 }) }), {});
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.done.map((d) => [d.kind, d.name, d.kind === "embedded" && d.from]), [
    ["embedded", "Helvetica", "installed"],
    ["embedded", "Helvetica-Bold", "installed"],
  ]);
  const dicts = doc.context.enumerateIndirectObjects().map(([, o]) => o).filter((o): o is PDFDict => o instanceof PDFDict && o.get(PDFName.of("Type"))?.toString() === "/Font");
  const regular = dicts.find((d) => d.get(PDFName.of("BaseFont"))?.toString() === "/LiberationSans")!;
  assert.ok(regular, "the dictionary now names the program it carries");
  assert.equal(regular.get(PDFName.of("Subtype"))?.toString(), "/TrueType");
  const fd = regular.lookup(PDFName.of("FontDescriptor"), PDFDict);
  assert.ok(fd.has(PDFName.of("FontFile2")), "the program is inside");
  // ⚠ The width of "P" (WinAnsi 80) is the PROGRAM's advance, scaled to 1000 units.
  const fk = fontkit.create(LIB);
  const want = Math.round(fk.glyphForCodePoint(0x50).advanceWidth * (1000 / fk.unitsPerEm));
  const widths = doc.context.lookup(regular.get(PDFName.of("Widths")), PDFArray);
  assert.equal((widths.get(80) as PDFNumber).asNumber(), want);
});

test("⚠⚠ a font that is NOT installed becomes a QUESTION — nothing is substituted without an answer", async () => {
  const doc = await helveticaDoc();
  const s = source({ lookalikes: () => ["Liberation Sans"], face: async (_f, b) => ({ bytes: b ? LIB_B : LIB, index: 0 }) });
  const asked = await embedFonts(doc, s, {});
  assert.deepEqual(asked.done, [], "nothing embedded");
  assert.deepEqual(asked.problems.map((p) => [p.kind, p.use.name, p.use.pages, p.kind === "needs-lookalike" && p.lookalikes]), [
    ["needs-lookalike", "Helvetica", [1], ["Liberation Sans"]],
    ["needs-lookalike", "Helvetica-Bold", [2], ["Liberation Sans"]],
  ]);
  const answered = await embedFonts(await helveticaDoc(), s, { Helvetica: "Liberation Sans", "Helvetica-Bold": null });
  assert.deepEqual(answered.done.map((d) => [d.name, d.kind === "embedded" && d.from, d.kind === "embedded" && d.family]), [["Helvetica", "lookalike", "Liberation Sans"]]);
  assert.deepEqual(answered.problems.map((p) => [p.kind, p.use.name]), [["declined", "Helvetica-Bold"]], "'no' stops that font, and says so");
});

test("no lookalike installed, a restricted face, and a glyph name this version cannot read — each a named refusal", async () => {
  const none = await embedFonts(await helveticaDoc(), source(), {});
  assert.deepEqual(none.problems.map((p) => p.kind), ["no-lookalike", "no-lookalike"]);
  const lic = await embedFonts(await helveticaDoc(), source({ exact: async () => ({ bytes: restricted(LIB), index: 0 }) }), {});
  assert.deepEqual(lic.problems.map((p) => p.kind), ["restricted", "restricted"]);
  const doc = await helveticaDoc();
  // ⚠ Every letter "Plan" and "Section" draw is renamed to a glyph name no table here
  // knows — the drawn codes cannot be identified, so both fonts are refused, naming it.
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (o instanceof PDFDict && o.get(PDFName.of("Type"))?.toString() === "/Font") {
      const diffs: (number | PDFName)[] = [];
      for (let c = 65; c <= 122; c++) diffs.push(c, PDFName.of(`g${c}`));
      o.set(PDFName.of("Encoding"), doc.context.obj({ Type: "Encoding", BaseEncoding: "WinAnsiEncoding", Differences: diffs }));
    }
  }
  const enc = await embedFonts(doc, source({ exact: async () => ({ bytes: LIB, index: 0 }) }), {});
  assert.deepEqual(enc.problems.map((p) => p.kind), ["unsupported", "unsupported"]);
  assert.match((enc.problems[0] as { why: string }).why, /cannot identify \(\/g\d+/);
});

test("⚠ one program per face, however many dictionaries use it", async () => {
  const doc = await PDFDocument.create();
  const h1 = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage().drawText("A", { font: h1, x: 50, y: 700, size: 12 });
  const d2 = await PDFDocument.create();
  const h2 = await d2.embedFont(StandardFonts.Helvetica);
  d2.addPage().drawText("B", { font: h2, x: 50, y: 700, size: 12 });
  const [copied] = await doc.copyPages(d2, [0]);
  doc.addPage(copied);
  const loaded = await PDFDocument.load(await doc.save(), { updateMetadata: false });
  const r = await embedFonts(loaded, source({ exact: async () => ({ bytes: LIB, index: 0 }) }), {});
  assert.equal(r.done.length, 2, "two Helvetica dictionaries");
  assert.deepEqual(r.done.map((d) => d.kind === "embedded" && d.bytes > 0), [true, false], "the second points at the first program");
  const files = loaded.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFDict && o.has(PDFName.of("FontFile2")));
  assert.equal(files.length, 1, "one descriptor, one file");
});
