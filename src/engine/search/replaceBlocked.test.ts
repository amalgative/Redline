import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFDict, PDFArray } from "pdf-lib";
import { fixtureAbsent, FHES, wrongFixture } from "../testing/fixtures.ts";

const NO_FHES = fixtureAbsent(FHES);

/**
 * **Why Search ▸ Replace Checked is not built — measured, not asserted.**
 *
 * ⚠⚠ **TODO C3 carried the reason *"needs content-layer text editing"* for
 * months, and that is true but says nothing a reader can act on or argue with.**
 * The row's own instruction is that a deferral must name a falsifiable property.
 * These are the two, measured on a real bid set 2026-08-20.
 *
 * **1. A search hit knows WHERE the text is on the page, not WHAT DREW IT.**
 * `SearchHit` carries `page`, `match` and canonical `rects` — geometry from
 * pdf.js's text layer. It carries no content-stream offset, no operator index
 * and no font reference, because the text layer does not expose them. Replacing
 * a hit would first have to re-parse the page's content stream and re-find the
 * run, which is a different capability from the one the search built.
 *
 * **2. Every embedded font in a real drawing set is a SUBSET, and the subsets
 * are tiny.** A subset carries only the glyphs the document actually used, under
 * a re-mapped encoding — so replacement text is limited to characters already on
 * the page, and cannot even be ENCODED without inverting the font's own
 * `/Differences` or CMap. Measured on `FHES_Bid_Set_Drawings.pdf`, pages 1–4:
 *
 * ```
 *   9 of 9 embedded fonts are subsets   (BaseFont tagged `ABCDEF+…`)
 *   UFFYYU+TimesNewRoman   13 glyphs, codes 1–13    14% of printable ASCII
 *   UYIHTB+RomanS          24 glyphs, codes 1–24    25%
 *   DODIRU+Arial,Bold      77 glyphs                81%
 *   GMSRJC+Arial           91 glyphs                96%
 * ```
 *
 * ⚠ A 13-glyph font can draw thirteen distinct characters. "Replace 2400 with
 * 2450" needs a `5`; if no `5` was set in that font anywhere in the document,
 * there is no glyph and no code for one.
 *
 * ⚠ **This is not an argument that Replace is impossible** — it is what the work
 * actually is: parse content streams, map hit geometry back to text-showing
 * operators, invert each font's encoding, embed a fallback font wherever the
 * subset falls short, and deal with the fact that PDF text runs are positioned
 * absolutely, so a replacement of a different width overlaps its neighbour
 * rather than reflowing. That is a subsystem, not a row on a panel.
 */

test("⚠⚠ every embedded font in a real drawing set is a SUBSET", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  const b = new Uint8Array(readFileSync(FHES));
  const doc = await PDFDocument.load(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  const seen = new Set<string>();
  let subset = 0;
  for (const page of doc.getPages().slice(0, 4)) {
    const res = page.node.lookup(PDFName.of("Resources"));
    const fonts = res instanceof PDFDict ? res.lookup(PDFName.of("Font")) : undefined;
    if (!(fonts instanceof PDFDict)) continue;
    for (const k of fonts.keys()) {
      const fd = fonts.lookup(k);
      if (!(fd instanceof PDFDict)) continue;
      const base = String(fd.lookup(PDFName.of("BaseFont")) ?? "");
      if (!base || seen.has(base)) continue;
      seen.add(base);
      // ⚠ A subset is tagged with six uppercase letters and a plus (§9.6.4).
      if (/^\/[A-Z]{6}\+/.test(base)) subset++;
    }
  }
  assert.ok(seen.size >= 5, `only ${seen.size} embedded fonts found — the scan is vacuous`);
  assert.equal(subset, seen.size,
    `${seen.size - subset} of ${seen.size} embedded fonts are NOT subsets — Replace's blocker has weakened, re-read TODO C3`);
});

test("⚠⚠ …and the subsets are far too narrow to hold arbitrary replacement text", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  const b = new Uint8Array(readFileSync(FHES));
  const doc = await PDFDocument.load(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  const widths: { base: string; glyphs: number }[] = [];
  const seen = new Set<string>();
  for (const page of doc.getPages().slice(0, 4)) {
    const res = page.node.lookup(PDFName.of("Resources"));
    const fonts = res instanceof PDFDict ? res.lookup(PDFName.of("Font")) : undefined;
    if (!(fonts instanceof PDFDict)) continue;
    for (const k of fonts.keys()) {
      const fd = fonts.lookup(k);
      if (!(fd instanceof PDFDict)) continue;
      const base = String(fd.lookup(PDFName.of("BaseFont")) ?? "");
      if (!base || seen.has(base)) continue;
      seen.add(base);
      const w = fd.lookup(PDFName.of("Widths"));
      if (!(w instanceof PDFArray) || w.size() === 0) continue; // CID font — counted elsewhere
      let glyphs = 0;
      for (let i = 0; i < w.size(); i++) {
        const v = w.lookup(i) as unknown as { asNumber?: () => number } | undefined;
        if (v && typeof v.asNumber === "function" && v.asNumber() > 0) glyphs++;
      }
      widths.push({ base, glyphs });
    }
  }
  assert.ok(widths.length >= 3, `only ${widths.length} simple fonts with /Widths — vacuous`);
  const ASCII_PRINTABLE = 95;
  const narrowest = widths.reduce((a, b) => (a.glyphs <= b.glyphs ? a : b));
  assert.ok(narrowest.glyphs < ASCII_PRINTABLE / 2,
    `the narrowest subset carries ${narrowest.glyphs} glyphs — over half of printable ASCII, so ` +
      "the encoding argument in TODO C3 is weaker than recorded");
  // ⚠ The concrete case the row is about: a numeric edit needs all ten digits.
  // A 13-glyph font cannot be assumed to hold them.
  assert.ok(narrowest.glyphs < 20,
    `${narrowest.base} carries ${narrowest.glyphs} glyphs; the recorded measurement said 13`);
});
