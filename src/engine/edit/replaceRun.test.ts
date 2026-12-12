import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDict, PDFDocument, PDFFont, PDFName, PDFPage, StandardFonts } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { replaceRun } from "./replaceRun.ts";

/**
 * SPIKE — `docs/NEXT_THREE.md` §3's gate for an in-place edit: the new text reads
 * back, the text AFTER it has not moved (≤ 0.1 pt), and a character the font lacks is
 * refused by name.
 * ⚠ The oracle is pdf.js reading positions — not our own width arithmetic, which is
 * what is being tested.
 */

const LIB = new Uint8Array(readFileSync(fileURLToPath(new URL("../../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf", import.meta.url))));

/** The resource name of the page's only font. */
const fontKey = (page: PDFPage) => [...page.node.Resources()!.lookup(PDFName.of("Font"), PDFDict).asMap().keys()][0].asString();

/** A page drawing two runs in ONE text object: a sheet number, then a far-off label. */
async function sheet(kind: "helvetica" | "subset"): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const font: PDFFont = kind === "helvetica" ? await doc.embedFont(StandardFonts.Helvetica) : await doc.embedFont(LIB, { subset: true });
  const page = doc.addPage([612, 200]);
  // Draw once through pdf-lib so the font's resources and (for the subset) glyphs exist…
  page.drawText("SHEET A-101 REV 3 X", { font, x: 10, y: 10, size: 1 });
  const key = fontKey(page);
  // …then replace the content with the shape under test: one BT, two runs, a wide gap.
  const hex = (s: string) => `<${Buffer.from(font.encodeText(s).toString().slice(1, -1), "hex").toString("hex")}>`;
  const content = `BT /${key.slice(1)} 12 Tf 72 100 Td [${hex("SHEET A-101")}] TJ [-8000 ${hex("REV 3")}] TJ ET`;
  page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream(content)));
  return doc.save();
}

async function items(bytes: Uint8Array) {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const tc = await (await doc.getPage(1)).getTextContent();
  await doc.loadingTask.destroy();
  return (tc.items as { str: string; transform: number[] }[]).filter((i) => i.str.trim()).map((i) => ({ str: i.str, x: i.transform[4] }));
}

for (const kind of ["helvetica", "subset"] as const) {
  test(`⚠⚠⚠ ${kind}: a replacement reads back, and the text after it stays within 0.1 pt`, async () => {
    const original = await sheet(kind);
    const before = await items(original);
    const rev = before.find((i) => i.str.includes("REV"));
    assert.ok(before.some((i) => i.str.includes("A-101")) && rev, `the fixture reads as intended: ${JSON.stringify(before)}`);
    const doc = await PDFDocument.load(original);
    // A LONGER string, so compensation has real work to do. Its characters all exist
    // in the subset ("SHEET A-101 REV 3" drew S H E T A - 1 0 R V 3 and space).
    const r = replaceRun(doc, 0, 0, "SHEET A-1010");
    assert.deepEqual(r, { ok: true, before: "SHEET A-101", after: "SHEET A-1010" });
    const after = await items(await doc.save());
    assert.ok(after.some((i) => i.str.includes("A-1010")), `pdf.js reads the new text: ${JSON.stringify(after)}`);
    const moved = after.find((i) => i.str.includes("REV"))!;
    assert.ok(Math.abs(moved.x - rev!.x) <= 0.1, `REV 3 stayed put: ${rev!.x} → ${moved.x}`);
  });
}

test("⚠⚠ a character the SUBSET never drew is refused by name — the §3 case", async () => {
  const doc = await PDFDocument.load(await sheet("subset"));
  assert.deepEqual(replaceRun(doc, 0, 0, "SHEET A-201"), { ok: false, reason: "the font has no glyph for some characters", missing: ["2"] });
});

test("⚠ CONTROL — without the compensation, the same replacement DOES move the following text", async () => {
  const original = await sheet("helvetica");
  const rev = (await items(original)).find((i) => i.str.includes("REV"))!;
  const doc = await PDFDocument.load(original);
  const page = doc.getPage(0);
  const key = fontKey(page).slice(1);
  const naive = `BT /${key} 12 Tf 72 100 Td [(SHEET A-1010)] TJ [-8000 (REV 3)] TJ ET`;
  page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream(naive)));
  const moved = (await items(await doc.save())).find((i) => i.str.includes("REV"))!;
  assert.ok(Math.abs(moved.x - rev.x) > 3, `a plain swap shifts it by a character's width (${rev.x} → ${moved.x}) — so the check above can fail`);
});
