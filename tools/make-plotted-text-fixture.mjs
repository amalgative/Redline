/**
 * Build `fixtures/plotted-text.pdf` — a sheet whose TEXT is written the way
 * Amalgative Draft's plotter writes it, so a text drag can be driven on it.
 *
 * ⚠⚠ **Why it exists (2026-09-27).** Highlight dragged over "GENERAL NOTES" on
 * a Draft-plotted ARCH D sheet marked "CANAL BRANCH LIBRARY" in the title block
 * instead. Every committed fixture has TWO text runs; the plotted sheet has 207.
 * The defect needs many runs, and nothing here had them.
 *
 * ⚠⚠⚠ **The load-bearing structure — a "tidy" would remove it:**
 *
 * - **Every run ends in `T*`.** pdf.js reports each such run `hasEOL`, and its
 *   text layer puts a `<br>` after it. A hundred `<br>`s stack as in-flow line
 *   boxes down the layer, and BETWEEN runs the browser's caret APIs answer with
 *   the layer DIV and a child index read off those line boxes — a DOM index
 *   that names some unrelated run (`src/ui/textCaretSnap.ts`). Fewer runs, or
 *   runs without `T*`, and the gaps stop mapping onto other text.
 * - **The run ORDER is the plotter's: title block first, notes last.** The gap
 *   under the notes heading then names a child near the top of the DOM, which
 *   is the title block — the reported symptom.
 * - **Position comes from the CTM, not the text matrix**: each run is
 *   `q 1 0 0 1 x y cm … 1 0 0 1 0 0 Tm … Q`. That is the plotter's form, and a
 *   non-identity CTM is what `CLAUDE.md`'s matrix-order lesson says a text
 *   fixture must carry (the old one was the identity at all 33 runs).
 * - **ARCH D (2592 × 1728)** so a fitted sheet puts a 10 pt heading about 3.6 px
 *   tall on screen — small enough that a real drag starts in the gap.
 *
 * ⚠ Standard Helvetica, not embedded: the text layer sets its spans in
 * `sans-serif` whatever the PDF's font is, so the font plays no part, and
 * leaving it out keeps the file a few KB.
 * Byte-deterministic (pinned dates, no object streams);
 * `plottedTextFixture.test.ts` checks the committed file still matches.
 *
 *   node tools/make-plotted-text-fixture.mjs
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  PDFDocument,
  StandardFonts,
  concatTransformationMatrix,
  popGraphicsState,
  pushGraphicsState,
  rgb,
} from "pdf-lib";

export const SHEET = { width: 2592, height: 1728 };

/** The run a probe drags over, and the one the defect marked instead. */
export const TARGET = { str: "GENERAL NOTES", x: 1800, y: 1648.8, size: 10.08, bold: true };
export const DECOY = { str: "CANAL BRANCH LIBRARY", x: 2307.6, y: 1244.16, size: 14.4, bold: true };

/** Every run, IN CONTENT-STREAM ORDER (which is the text layer's DOM order). */
export function runs() {
  const out = [];
  const run = (str, x, y, size, bold = false) => out.push({ str, x, y, size, bold });
  // ── title block, first — as the plotter writes it ──
  run("AMALGATIVE", 2404.8, 1652.4, 21.6, true);
  run("ARCHITECTURE - ENGINEERING", 2404.8, 1628.64, 6.84);
  run("amalgative.com", 2404.8, 1612.8, 6.84);
  run("KEY PLAN", 2307.6, 1580, 7.2, true);
  run("PROJECT", 2307.6, 1262, 7.2, true);
  run(DECOY.str, DECOY.x, DECOY.y, DECOY.size, true);
  run("Library, community room and reading garden", 2307.6, 1225, 7.2);
  run("Canal Street at Mill Road", 2307.6, 1211.04, 7.2);
  run("REVISIONS", 2307.6, 1180, 7.2, true);
  for (let i = 0; i < 4; i++) {
    const y = 1150 - i * 19;
    run(String(i + 1), 2316, y, 7.2);
    run(["ISSUED FOR REVIEW", "CLIENT COMMENTS", "COORDINATION", "PERMIT SET"][i], 2338.5, y, 7.2);
    run(`2026-0${i + 5}-1${i}`, 2486, y, 7.2);
  }
  run("ISSUED FOR REVIEW", 2366.7, 950, 14, true);
  run("NOT FOR CONSTRUCTION", 2381, 928, 10);
  for (const [i, [k, v]] of [
    ["DRAWN", "LR"], ["CHECKED", "MB"], ["DATE", "2026-09-19"], ["SCALE", "1/8\" = 1'-0\""],
    ["JOB NO.", "2611"], ["SHEET", "1 OF 12"],
  ].entries()) {
    const y = 840 - i * 22;
    run(k, 2307.6, y, 6.4);
    run(v, 2434.9, y, 6.4);
  }
  run("GROUND FLOOR", 2307.6, 670, 21, true);
  run("PLAN", 2307.6, 645, 21, true);
  run("A-101", 2347.8, 60, 66, true);
  // ── the plan's room labels ──
  for (const [i, name] of [
    "READING ROOM", "STACKS", "CHILDREN", "COMMUNITY ROOM", "STAFF", "LOBBY", "TOILETS",
    "STORAGE", "MECH", "COURTYARD", "STUDY", "MAKER LAB", "OFFICE", "BOOK DROP",
  ].entries()) {
    const x = 240 + (i % 5) * 280;
    const y = 1450 - Math.floor(i / 5) * 260;
    run(name, x, y, 9, true);
    run(String(101 + i), x + 12, y - 14, 7.1);
  }
  run("GROUND FLOOR PLAN", 133, 87, 18, true);
  run("SCALE: 1/8\" = 1'-0\"", 133, 67, 9);
  // ── the notes column, last ──
  run(TARGET.str, TARGET.x, TARGET.y, TARGET.size, true);
  const notes = [
    "1. DO NOT SCALE DRAWINGS. WRITTEN DIMENSIONS GOVERN.",
    "2. VERIFY ALL DIMENSIONS AND CONDITIONS ON SITE.",
    "3. DIMENSIONS ARE TO FACE OF FINISH UNLESS NOTED.",
    "4. COORDINATE WITH STRUCTURAL AND MEP DRAWINGS.",
    "5. PROVIDE BLOCKING FOR WALL-MOUNTED ITEMS.",
    "6. ALL DOORS 4\" FROM ADJACENT WALL UNLESS NOTED.",
    "7. FIRE-RATED ASSEMBLIES PER CODE PLAN G-002.",
    "8. SEE FINISH SCHEDULE FOR ROOM FINISHES.",
  ];
  notes.forEach((n, i) => run(n, 1800, 1630 - i * 12, 7.2));
  run("LEGEND", 1800, 1300, 8, true);
  ["NEW WALL", "EXISTING WALL", "FIRE-RATED WALL", "GLAZING", "DOOR TAG"].forEach((n, i) =>
    run(n, 1850, 1285 - i * 12, 6.4),
  );
  run("ROOM SCHEDULE", 1800, 1200, 8, true);
  for (let i = 0; i < 12; i++) {
    const y = 1185 - i * 11;
    run(String(101 + i), 1800, y, 6.4);
    run(["READING", "STACKS", "CHILDREN", "COMMUNITY", "STAFF", "LOBBY"][i % 6], 1840, y, 6.4);
    run(["CPT-1", "VCT-2", "RUB-1", "SC-1"][i % 4], 1960, y, 6.4);
    run(`${120 + i * 17} SF`, 2040, y, 6.4);
  }
  run("KEYNOTES", 1800, 900, 8, true);
  for (let i = 0; i < 6; i++) run(`${i + 1}  KEYNOTE TEXT ${i + 1}`, 1800, 885 - i * 12, 6.4);
  return out;
}

/** Build the bytes. Deterministic: two calls return identical output. */
export async function buildPlottedText() {
  const doc = await PDFDocument.create();
  const EPOCH = new Date(0);
  doc.setTitle("Amalgative plotted-text fixture");
  doc.setAuthor("tools/make-plotted-text-fixture.mjs");
  doc.setSubject("Generated. Text written as Draft's plotter writes it — cm-placed runs, each ending in T*.");
  doc.setProducer("amalgative-editor fixture generator");
  doc.setCreator("amalgative-editor fixture generator");
  doc.setCreationDate(EPOCH);
  doc.setModificationDate(EPOCH);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([SHEET.width, SHEET.height]);

  // Linework, so the sheet reads as a drawing: border, title-block and notes rules.
  const line = (x1, y1, x2, y2) =>
    page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 1, color: rgb(0, 0, 0) });
  line(36, 36, 2556, 36);
  line(2556, 36, 2556, 1692);
  line(2556, 1692, 36, 1692);
  line(36, 1692, 36, 36);
  line(2296.8, 36, 2296.8, 1692);
  line(1790, 1640, 2270, 1640);
  line(1790, 1690, 1790, 40);

  for (const r of runs()) {
    // ⚠ The plotter's form: position in the CTM, identity Tm, `T*` after the run
    // (pdf-lib's drawText emits `24 TL … Tm … Tj T*`).
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, r.x, r.y));
    page.drawText(r.str, { x: 0, y: 0, size: r.size, font: r.bold ? bold : regular, lineHeight: 24 });
    page.pushOperators(popGraphicsState());
  }
  return doc.save({ useObjectStreams: false });
}

// Written only when run directly, so the test can import and compare.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const out = `${root}fixtures/plotted-text.pdf`;
  const bytes = await buildPlottedText();
  writeFileSync(out, bytes);
  console.log(`wrote ${out} — ${bytes.length} bytes, ${runs().length} runs, ${SHEET.width}×${SHEET.height}`);
}
