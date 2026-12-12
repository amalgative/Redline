/**
 * Build `fixtures/note-paragraph.pdf` — §45.2's paragraph, as a DRIVABLE one-page document.
 *
 * The shape is the one `docs/SPIKE_REFLOW.md` measured on a real drawing set, because the
 * synthetic shapes that came first each missed something the real file had:
 *
 * - every line is ONE `TJ` of single-glyph strings with a kerning number between each;
 * - ⚠ every line ENDS in a space character (the real note refused every edit until the
 *   empty-space check stopped finding the paragraph's own trailing space);
 * - the first line HANGS — the note's number starts left of the body;
 * - the leading is uneven (7.14 then 7.02), there is an x-scale in the text matrix and a
 *   2× CTM, so nothing is at the identity.
 *
 * Geometry on the page (points, y-up), stated once because the probe's clicks depend on it:
 *
 *   line 1  "1. PROVIDE FIRE RESISTANT …"   x 100 →      baseline 600
 *   line 2  "AROUND PENETRATING DUCTS …"    x 111.9 →    baseline 585.72
 *   line 3  "RATED WALLS."                  x 111.9 →    baseline 571.68
 *   …extra lines would continue 14.04 apart: 557.6, 543.6, 529.6, 515.5
 *   heading "GENERAL NOTES CONTINUE"        x 100 →      baseline 512   ← what a 4th extra line hits
 *
 * ⚠ ONE page, on purpose: the probe that drives this must not depend on page navigation.
 *
 *   node tools/make-paragraph-fixture.mjs
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDocument, PDFName } from "pdf-lib";

const root = fileURLToPath(new URL("..", import.meta.url));

export const NOTE_LINES = [
  "1. PROVIDE FIRE RESISTANT CLOSURE AT ALL GAPS",
  "AROUND PENETRATING DUCTS AND PIPES AT ALL FIRE",
  "RATED WALLS.",
];

const esc = (c) => (c === "(" || c === ")" || c === "\\" ? `\\${c}` : c);
/** `[(A) 12 (B) -7 …]` — one string per glyph, kerning between, a trailing space last. */
const perGlyph = (t) => `[${[...`${t} `].map((c, i) => `(${esc(c)})${i % 2 ? " -7" : " 12"}`).join("")}]`;

const doc = await PDFDocument.create();
const helvetica = doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
const bold = doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica-Bold", Encoding: "WinAnsiEncoding" }));
const page = doc.addPage([612, 792]);
page.node.set(PDFName.of("Resources"), doc.context.obj({ Font: { F1: helvetica, F2: bold } }));

const [l1, l2, l3] = NOTE_LINES;
const body =
  "q 2 0 0 2 0 0 cm\n" +
  "BT /F2 7 Tf 1 0 0 1 50 320 Tm (GENERAL NOTES) Tj ET\n" +
  `BT /F1 5 Tf 0.99 0 0 1 50 300 Tm ${perGlyph(l1)} TJ 6 -7.14 Td ${perGlyph(l2)} TJ 7.02 TL T* ${perGlyph(l3)} TJ ET\n` +
  "BT /F2 6 Tf 1 0 0 1 50 256 Tm (GENERAL NOTES CONTINUE) Tj ET\n" +
  "Q\n";
page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream(body)));

const out = `${root}fixtures/note-paragraph.pdf`;
writeFileSync(out, await doc.save({ useObjectStreams: false }));
console.log(`wrote ${out}`);
