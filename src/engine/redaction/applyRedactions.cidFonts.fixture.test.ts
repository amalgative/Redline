import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist";

import { applyRedactions } from "./applyRedactions.ts";
import { workerSrcForTest } from "../render/workerSrcForTest.ts";
import { FHES, fixtureAbsent, wrongFixture } from "../testing/fixtures.ts";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrcForTest();

/**
 * §9.7 — **the one-byte Type0 descent, on a REAL producer's document.**
 *
 * ## ⚠⚠⚠ WHAT THIS PAGE IS, AND WHY IT IS THE RIGHT ONE
 *
 * `FHES_Bid_Set_Drawings.pdf` page index **2** carries five Type0 fonts —
 * `/R12 /R14 /R16 /R18 /R21` — all pointing at ONE embedded CMap object, and it
 * shows text with all five: **15 + 149 + 613 + 118 + 32 = 927 show operations**,
 * 636 extractable items of more than two characters. Before this build read
 * one-byte CID fonts the whole sheet REFUSED, by name, for a reason that was
 * itself wrong: *"its widths are a `/W` array over MULTI-BYTE codes"* — these
 * are one byte.
 *
 * ## ⚠⚠⚠ THE ORACLE IS pdf.js's REPORTED POSITIONS, NOT "SOMETHING CHANGED"
 *
 * A build that read `/W` or the CMap wrongly would still redact — just in the
 * wrong PLACE — and every "the word is gone" check would pass while a different
 * word went. pdf.js parses the CMap and `/W` **independently of us**, so the x
 * it reports for the surviving text is a real second opinion.
 *
 * The second test covers only the LEFT edge of two lines and requires the cut to
 * fall between exactly the glyphs a correct width chain puts it between.
 *
 * ⚠⚠⚠ **IT ASSERTED THE SURVIVORS' x FIRST, AND THAT WAS VACUOUS.** The mark
 * ends at x = 1540 and the survivors start at 1543 and 1541 — but with every
 * width in the font forced to a constant 500 they start at 1541 and 1541, because
 * the remaining glyphs are repositioned by `TJ` adjustments computed from the
 * same wrong widths. **The position is self-consistent however wrong the table
 * is.** What moves is WHICH GLYPHS the cut falls between, by one character. Three
 * width mutants survived the x check and all three die on the text.
 *
 * ⛔ **This is a cross-check, not interop.** pdf.js and this code could be wrong
 * the same way, though they share no code path for CID widths.
 */

const NO_FHES = fixtureAbsent(FHES);
/** 0-based; pdf.js pages are 1-based. */
const PAGE = 2;

async function itemsOf(bytes: Uint8Array): Promise<{ s: string; x: number; y: number }[]> {
  const pdf = await pdfjsLib.getDocument({ data: Uint8Array.from(bytes) }).promise;
  const content = await (await pdf.getPage(PAGE + 1)).getTextContent();
  const out = (content.items as { str: string; transform: number[] }[])
    .map((i) => ({ s: i.str, x: i.transform[4], y: i.transform[5] }));
  await pdf.loadingTask.destroy();
  return out;
}

const joined = (items: { s: string }[]): string => items.map((i) => i.s).join("");

test("⚠⚠⚠ a page of ONE-BYTE Type0 text redacts — it refused entirely before", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  const bytes = new Uint8Array(readFileSync(FHES));

  const before = joined(await itemsOf(bytes));
  /* ⚠ The fixture's own shape: if this page stops carrying that text the test
     is measuring a different document. */
  assert.ok(before.includes("playground."), "the fixture has changed — page 2 has no 'playground.'");
  assert.ok(before.includes("PROJECT DESCRIPTION"), "the fixture has changed — page 2 has no 'PROJECT DESCRIPTION'");

  /* A tight mark over the isolated item "playground." at x≈121 y≈1985. */
  const r = await applyRedactions(bytes, [{ page: PAGE, x: 118, y: 1982, width: 60, height: 14 }]);
  assert.equal(
    r.pagesRefused,
    0,
    `the page refused: ${r.pages.flatMap((p) => p.refusals.map((x) => x.reason)).join(" | ")}`,
  );
  assert.equal(r.pagesApplied, 1);
  /* ⚠ The control against a run that did nothing: glyphs must actually have gone. */
  assert.ok((r.pages[0]?.counts?.glyphsRemoved ?? 0) > 0, "no glyphs were removed — the mark reached nothing");

  const after = joined(await itemsOf(r.bytes));
  assert.ok(!after.includes("playground."), "the covered word is still extractable");
  assert.ok(after.includes("PROJECT DESCRIPTION"), "text far from the mark was removed too");
});

test("⚠⚠⚠ the WIDTHS are right — a left-edge mark cuts at the mark's edge, per pdf.js", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  const bytes = new Uint8Array(readFileSync(FHES));

  const before = await itemsOf(bytes);
  /* ⚠ The COLUMN as well as the band. My first version filtered on y alone and
     swept up thirteen items from right across the sheet — the assertion then
     failed for a reason that had nothing to do with widths. */
  const band = (items: typeof before) =>
    items.filter((i) => i.y > 1680 && i.y < 1706 && i.x >= 1480 && i.x < 1900 && i.s.trim().length > 3);
  const originals = band(before);
  assert.ok(
    originals.length >= 2 && originals.every((i) => Math.abs(i.x - 1484) < 2),
    `the fixture has changed — expected two lines starting near x=1484, got ${JSON.stringify(originals.map((i) => [i.s.slice(0, 20), Math.round(i.x)]))}`,
  );

  /* ⚠ The mark covers x 1480…1540 only — well short of these lines' full width. */
  const MARK_RIGHT = 1540;
  const r = await applyRedactions(bytes, [{ page: PAGE, x: 1480, y: 1694, width: 60, height: 12 }]);
  assert.equal(r.pagesRefused, 0, `refused: ${r.pages.flatMap((p) => p.refusals.map((x) => x.reason)).join(" | ")}`);

  const survivors = band(await itemsOf(r.bytes));
  assert.equal(survivors.length, originals.length, `expected ${originals.length} lines to survive in part, found ${survivors.length}`);

  /*
   * ⚠⚠⚠ **THE ORACLE IS THE SURVIVING TEXT, NOT ITS x — AND THAT CORRECTION IS
   * THE WHOLE VALUE OF THIS TEST.** The first version asserted that the
   * survivors begin at the mark's right edge, which reads like the strongest
   * possible check and is very nearly VACUOUS. Measured: with every width in the
   * font forced to a constant 500, the survivors still start at x = 1541 and
   * 1541 against a correct 1543 and 1541 — because the remaining glyphs are
   * repositioned by `TJ` adjustments computed from the SAME wrong widths, so the
   * position is self-consistent however wrong the table is.
   *
   * What a wrong width chain actually moves is **where the cut falls between
   * glyphs**:
   *
   * | | correct | every width 500 |
   * |---|---|---|
   * | line 2 | `"round building."` | `"ground building."` |
   * | line 3 | `"g more than five stories…"` | `"ing more than five stories…"` |
   *
   * One character, and it is the only visible difference. Three mutants —
   * `/W` ignored, a constant width, widths off by one CID — all survived the x
   * assertion and all die on this one.
   *
   * ## ⚠⚠⚠ ONLY ONE OF THE TWO LINES IS CUT, AND THE TABLE ABOVE IS THE OLD BEHAVIOUR
   *
   * **This assertion used to name both lines, and that expectation was written
   * against `intersects()` — ANY overlap, however small.** `b99d585`
   * (2026-09-08) replaced it with `covers()` at the one production call site,
   * because a 13 pt mark on a 12 pt line was eating the line BELOW it. This test
   * then failed, and it read exactly like a redaction leak: a line the mark
   * "covers" coming back whole.
   *
   * ▶ **It is not. MEASURED 2026-09-10 by instrumenting `covers()` at the call
   * site** (Linux, the real fixture) — three lines in this column, glyph band
   * 8.969 pt, line pitch 10.92 pt, against the mark's y 1694…1706:
   *
   * | glyph band | baseline | overlap | fraction | baseline in mark | verdict |
   * |---|---|---|---|---|---|
   * | 1707.271…1716.241 | 1709.279 | **−1.271** | — | no | kept — no contact at all |
   * | 1696.351…1705.321 | 1698.359 | **8.969** | **1.000** | **yes** | **CUT** |
   * | 1685.431…1694.401 | 1687.439 | **0.401** | **0.045** | no | kept |
   *
   * ⚠⚠ **The second line is GRAZED, not covered: 0.401 pt of 8.969 — 4.5% — and
   * its baseline sits 6.56 pt clear of the mark's bottom edge.** Under
   * `intersects()` that 0.4 pt sliver deleted the whole line. Keeping it is
   * `covers()` doing the exact job it was added for, on the exact geometry that
   * motivated it. **The code is right and this expectation was stale.**
   *
   * ⚠ So the width oracle now rests on ONE line rather than two — re-proved
   * against all three width mutants when this was corrected, because an oracle
   * that loses half its evidence is a weaker oracle until somebody shows it is
   * not.
   *
   * ⚠⚠ And the grazed line is kept as a POSITIVE CONTROL below rather than
   * dropped: it is the only assertion in this repo that pins the anti-
   * over-removal rule against a REAL producer's line pitch, and without it a
   * future `covers()` that quietly went back to any-overlap would pass here.
   */
  const cutLine = survivors.find((i) => i.s.startsWith("round"));
  const grazedLine = survivors.find((i) => i.s.startsWith("3."));

  assert.equal(
    cutLine?.s,
    "round building.",
    "the cut fell between different glyphs than a correct width chain puts it — " +
      `got ${JSON.stringify(survivors.map((i) => i.s))}`,
  );

  /*
   * ⚠⚠ THE POSITIVE CONTROL — the line the mark grazes by 0.401 pt must come
   * back BYTE-IDENTICAL. A `covers()` relaxed back towards `intersects()` cuts
   * it to "g more than five stories in height." and fails here, which is the
   * regression `b99d585` fixed and nothing else in the suite would catch on a
   * real document.
   */
  const grazedBefore = originals.find((i) => i.s.startsWith("3."));
  assert.ok(grazedBefore, `the fixture has changed — no line starting "3." in ${JSON.stringify(originals.map((i) => i.s))}`);
  assert.equal(
    grazedLine?.s,
    grazedBefore.s,
    "the line the mark only GRAZES (0.401 pt of 8.969) was cut — `covers()` has gone back to any-overlap, " +
      "which is the line-below-the-mark over-removal b99d585 fixed",
  );

  /* ⚠⚠ THE CUT LINE ONLY. This looped over both survivors while both were
     expected to be cut; the grazed line legitimately keeps its original
     x = 1484.3 now, so looping would fail on correct behaviour. */
  {
    /* ⚠ Secondary, and kept for what it DOES prove: the survivor was not
       relocated wholesale, which a broken rewrite would do. It is not evidence
       about the widths — see above. */
    assert.ok(
      cutLine!.x >= MARK_RIGHT - 2 && cutLine!.x <= MARK_RIGHT + 25,
      `surviving text starts at x=${cutLine!.x.toFixed(1)}, not near the mark's edge (${MARK_RIGHT})`,
    );
    /* ⚠ And it must be a PART of the line, not the whole of it: a build that
       removed nothing would also report a survivor. */
    assert.ok(cutLine!.x > 1484 + 20, `the line was not cut at all: ${JSON.stringify(cutLine!.s.slice(0, 30))}`);
  }

  /* ⚠ And the grazed line's converse: it must still sit where it always did. */
  assert.ok(
    Math.abs(grazedLine!.x - grazedBefore.x) < 0.5,
    `the grazed line MOVED (${grazedBefore.x.toFixed(1)} -> ${grazedLine!.x.toFixed(1)}) — it should have been rewritten not at all`,
  );

  /* ⚠ The control above the band: a line the mark does not reach keeps its
     original x, or "the survivors moved" would be true of the whole page. */
  const untouched = (await itemsOf(r.bytes)).find(
    (i) => i.y > 1706 && i.y < 1715 && i.x >= 1480 && i.x < 1900 && i.s.trim().length > 3,
  );
  assert.ok(untouched, "the line above the mark disappeared");
  assert.ok(Math.abs(untouched.x - 1484) < 2, `the line above the mark moved to x=${untouched.x.toFixed(1)}`);
});

/**
 * Items in a band of page 68, **by POSITION rather than by pdf.js's font id**.
 *
 * ⚠⚠ pdf.js names fonts `g_d0_fN` in the order it meets them, and rewriting the
 * file changes that order — so a filter on `fontName === "g_d0_f4"` reported
 * that EVERY item drawn with the two-byte font had vanished, when one line had
 * been partly cut and the rest were untouched. **Third oracle to mislead in this
 * session; the instrument was wrong, not the code.**
 */
async function bandOf(bytes: Uint8Array, y0: number, y1: number): Promise<{ s: string; x: number }[]> {
  const pdf = await pdfjsLib.getDocument({ data: Uint8Array.from(bytes) }).promise;
  const content = await (await pdf.getPage(69)).getTextContent();
  const out = (content.items as { str: string; transform: number[] }[])
    .filter((i) => i.str.trim() && i.transform[5] > y0 && i.transform[5] < y1 && i.transform[4] > 1600 && i.transform[4] < 1950)
    .map((i) => ({ s: i.str, x: i.transform[4] }));
  await pdf.loadingTask.destroy();
  return out;
}

/**
 * ⚠⚠⚠ **THE TWO-BYTE CASE, ON A REAL DOCUMENT.**
 *
 * Page index 68 draws `LUMINAIRE SCHEDULE` with `/R45` — `/Identity-H`, so two
 * bytes per code, CID = code. Until this build read that, `textWalker` took one
 * code per BYTE: it would have measured twice as many glyphs, each with the
 * wrong width, and laid them along the line at the wrong places. `fontMetrics`
 * refused the font rather than let that happen.
 *
 * ⚠⚠ **THE ORACLE IS THE SURVIVING TEXT AND THE GLYPH COUNT**, for the reason
 * the one-byte test above records at length: a wrong width chain repositions the
 * survivors consistently with itself, so their x barely moves. `"LUMINAIR"` is
 * exactly 8 characters and exactly 8 glyphs are reported removed — a stride
 * error would remove a different number of them.
 */
test("⚠⚠⚠ a TWO-byte /Identity-H line is cut between the right glyphs", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  const bytes = new Uint8Array(readFileSync(FHES));

  /* ⚠ The fixture's own shape. */
  const before = await bandOf(bytes, 500, 530);
  assert.ok(
    before.some((i) => i.s === "LUMINAIRE SCHEDULE"),
    `the fixture has changed — page 68 has no "LUMINAIRE SCHEDULE": ${JSON.stringify(before)}`,
  );
  const controlBefore = await bandOf(bytes, 1005, 1035);
  assert.ok(controlBefore.some((i) => i.s === "CIRCUIT SCHEDULE"), "the fixture has changed — no control line");

  /* Cover the LEFT 70 units of a 173-unit line. */
  const r = await applyRedactions(bytes, [{ page: 68, x: 1710, y: 518, width: 70, height: 22 }]);
  assert.equal(
    r.pagesRefused,
    0,
    `the page refused: ${r.pages.flatMap((p) => p.refusals.map((x) => x.reason)).join(" | ")}`,
  );
  assert.equal(
    r.pages[0]?.counts?.glyphsRemoved,
    8,
    "expected exactly the 8 glyphs of \"LUMINAIR\" — a stride error changes how many codes the string holds",
  );

  const after = await bandOf(r.bytes, 500, 530);
  assert.ok(
    after.some((i) => i.s === "E SCHEDULE"),
    `the cut fell between different glyphs than a correct two-byte stride puts it: ${JSON.stringify(after.map((i) => i.s))}`,
  );
  assert.ok(!after.some((i) => i.s === "LUMINAIRE SCHEDULE"), "the line was not cut at all");

  /* ⚠ The control: an identical line elsewhere on the same page, in the same
     font, that the mark does not reach. Without it "something was removed"
     would be satisfied by something indiscriminate. */
  const controlAfter = await bandOf(r.bytes, 1005, 1035);
  assert.deepEqual(
    controlAfter.map((i) => i.s).sort(),
    controlBefore.map((i) => i.s).sort(),
    "a line the mark never reached was changed",
  );
});

/**
 * ⚠⚠⚠ **A TWO-BYTE FONT SHOWING AN ODD NUMBER OF BYTES, AND WHY IT MUST REFUSE.**
 *
 * `(abc)` is three bytes. Under a two-byte font it cannot be split into codes:
 * the last byte has no partner. **Guessing — dropping it, or padding it — shifts
 * every code after the guess by one byte**, which yields plausible CIDs that are
 * simply the wrong glyphs, and the page would report a clean redaction having
 * removed a different set of characters.
 *
 * ⚠⚠ Both the walker and the show-rewriter carry this refusal, and it is checked
 * in both because they split the string independently. Two mutants — one per
 * module — SURVIVED until this fixture existed: no real document here has a
 * malformed string, so neither refusal had ever been reached.
 * ⚠ No producer writes this. A damaged or hostile file does, and refusing is the
 * usable answer (rule 1).
 */
test("⚠⚠⚠ a two-byte font showing an ODD number of bytes REFUSES rather than guessing", async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const descendant = ctx.register(ctx.obj({
    Type: PDFName.of("Font"), Subtype: PDFName.of("CIDFontType2"), BaseFont: PDFName.of("Test"),
    DW: 500, W: ctx.obj([0, ctx.obj([500])]),
  }));
  const font = ctx.register(ctx.obj({
    Type: PDFName.of("Font"), Subtype: PDFName.of("Type0"), BaseFont: PDFName.of("Test"),
    Encoding: PDFName.of("Identity-H"), DescendantFonts: ctx.obj([descendant]),
  }));
  const page = doc.addPage([300, 300]);
  /* ⚠ THREE bytes, under a font whose codes are two. */
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream(
    "BT /F1 12 Tf 1 0 0 1 40 200 Tm (abc) Tj ET\n",
  )));
  page.node.set(PDFName.of("Resources"), ctx.obj({ Font: ctx.obj({ F1: font }) }));
  const bytes = await doc.save();

  const r = await applyRedactions(bytes, [{ page: 0, x: 30, y: 190, width: 200, height: 40 }]);
  assert.equal(r.pagesApplied, 0, "a string that cannot be split into codes was redacted anyway");
  assert.equal(r.pagesRefused, 1);
  const reason = r.pages.flatMap((p) => p.refusals.map((x) => x.reason)).join(" | ");
  assert.match(reason, /cannot be split|codes/i, `the refusal does not say why: ${reason}`);
});
