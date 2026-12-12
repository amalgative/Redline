import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFDict, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { codesOf, encodeText, parseToUnicode } from "./toUnicode.ts";

const CMAP = `/CIDInit /ProcSet findresource begin
12 dict begin begincmap
1 begincodespacerange <0000> <FFFF> endcodespacerange
3 beginbfchar
<0003> <0020>
<0024> <0041>
<0102> <00660069>
endbfchar
2 beginbfrange
<0013> <001C> <0030>
<0040> <0042> [<0078> <0079> <007A>]
endbfrange
endcmap`;

test("bfchar, incrementing bfrange and array bfrange all map; the code width comes from the codespace", () => {
  const m = parseToUnicode(CMAP);
  assert.equal(m.codeBytes, 2);
  assert.equal(m.toText.get(0x0024), "A");
  assert.equal(m.toText.get(0x0013), "0");
  assert.equal(m.toText.get(0x001c), "9");
  assert.equal(m.toText.get(0x0041), "y");
  assert.equal(m.toText.get(0x0102), "fi", "a ligature maps to two characters");
});

test("⚠⚠ encoding refuses WHOLE, naming each character with no code — never a partial string", () => {
  const m = parseToUnicode(CMAP);
  assert.deepEqual(encodeText(m, "A10"), { ok: true, bytes: [0x00, 0x24, 0x00, 0x14, 0x00, 0x13] });
  assert.deepEqual(encodeText(m, "A-2B"), { ok: false, missing: ["-", "B"] });
  assert.deepEqual(codesOf([0x00, 0x24, 0x00, 0x14], 2), [0x24, 0x14]);
});

test("⚠ a REAL subset ToUnicode (pdf-lib + fontkit, as CAD exporters write them) round-trips its own text", async () => {
  const bytes = new Uint8Array(readFileSync(fileURLToPath(new URL("../../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf", import.meta.url))));
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font = await doc.embedFont(bytes, { subset: true });
  doc.addPage().drawText("SHEET A-101", { font, x: 40, y: 700, size: 12 });
  const saved = await PDFDocument.load(await doc.save());
  const type0 = saved.context.enumerateIndirectObjects().map(([, o]) => o).find((o): o is PDFDict => o instanceof PDFDict && o.get(PDFName.of("Subtype"))?.toString() === "/Type0")!;
  const stream = saved.context.lookup(type0.get(PDFName.of("ToUnicode"))) as PDFRawStream;
  const m = parseToUnicode(new TextDecoder("latin1").decode(decodePDFRawStream(stream).decode()));
  assert.ok(m.toText.size >= 8, `the subset's map (${m.toText.size} codes)`);
  const round = encodeText(m, "A-101");
  assert.ok(round.ok, "text made of the subset's own characters encodes");
  const missing = encodeText(m, "A-201");
  assert.deepEqual(missing, { ok: false, missing: ["2"] }, "⚠⚠ '2' was never drawn, so the subset has no glyph for it — the exact case §3 stopped on");
});
