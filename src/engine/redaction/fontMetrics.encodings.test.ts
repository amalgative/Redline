/**
 * ⚠⚠⚠ **THE TABLE IN `fontMetrics.ts` IS A MEASUREMENT, AND THIS RE-MEASURES IT.**
 *
 * `STANDARD_VS_WINANSI` says the two encodings disagree at exactly codes 39 and
 * 96 over 32..126. That claim decides which real pages this build will redact,
 * so it must not rest on anybody's memory of the PDF specification — least of
 * all mine, since a hard-coded table asserted in prose is the exact failure this
 * repo has been bitten by before.
 *
 * ⚠⚠ **TWO PACKAGES, AND THE SECOND ONE IS CHECKED BEFORE IT IS BELIEVED.**
 * `@pdf-lib/standard-fonts` — the package the production code uses — ships no
 * StandardEncoding at all, so the comparison has to come from `pdfjs-dist`.
 * Rather than trust a table scraped out of a bundle, the first test diffs the
 * two packages' WinAnsi tables against each other: if the scrape were wrong, it
 * would be wrong there too. Only then is its StandardEncoding used.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Encodings } from "@pdf-lib/standard-fonts";
import { Font, FontNames } from "@pdf-lib/standard-fonts";
import { STANDARD_VS_WINANSI } from "./fontMetrics.ts";

const WORKER = "node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs";

/** Lift a `const <name> = [ … ];` array literal out of the pdf.js bundle. */
function pdfjsTable(name: string): string[] {
  const src = readFileSync(WORKER, "utf8");
  const head = `const ${name} = [`;
  const i = src.indexOf(head);
  assert.notEqual(i, -1, `pdfjs-dist no longer defines ${name} as a literal array — this cross-check has gone blind and must be repaired, not deleted`);
  const j = src.indexOf("];", i);
  const table = eval(src.slice(i + `const ${name} = `.length, j + 1)) as string[];
  assert.equal(table.length, 256, `${name} is not a 256-entry table`);
  return table;
}

function pdfLibWinAnsi(): Map<number, string> {
  const m = new Map<number, string>();
  for (const cp of Encodings.WinAnsi.supportedCodePoints) {
    const { code, name } = Encodings.WinAnsi.encodeUnicodeCodePoint(cp);
    m.set(code, name);
  }
  return m;
}

test("⚠⚠ the CONTROL: the two packages' WinAnsi tables agree over 32..126", () => {
  const pdfjs = pdfjsTable("WinAnsiEncoding");
  const lib = pdfLibWinAnsi();
  const disagree: number[] = [];
  for (let c = 32; c <= 126; c++) if ((pdfjs[c] ?? "") !== (lib.get(c) ?? "")) disagree.push(c);
  assert.deepEqual(disagree, [], "the two packages disagree about WinAnsi in the printable-ASCII range, so neither can be used to check the other");

  /* ⚠ They DO differ above 126 — seven codes, all of them ≥ 127. Asserting that
     keeps this control honest: a table full of empty strings would pass the
     check above and fail this one. */
  const high: number[] = [];
  for (let c = 127; c <= 255; c++) if ((pdfjs[c] ?? "") !== (lib.get(c) ?? "")) high.push(c);
  assert.ok(high.length > 0 && high.every((c) => c >= 127), `expected the known high-range differences, got ${JSON.stringify(high)}`);
});

test("⚠⚠⚠ StandardEncoding and WinAnsiEncoding disagree at EXACTLY codes 39 and 96 over 32..126", () => {
  const S = pdfjsTable("StandardEncoding");
  const W = pdfjsTable("WinAnsiEncoding");
  const disagree: number[] = [];
  for (let c = 32; c <= 126; c++) if (S[c] !== W[c]) disagree.push(c);
  assert.deepEqual(
    disagree,
    [39, 96],
    "the set of ambiguous codes has moved — STANDARD_VS_WINANSI in fontMetrics.ts is now wrong and pages will be measured with the wrong glyph widths",
  );
  assert.deepEqual([S[39], W[39]], ["quoteright", "quotesingle"]);
  assert.deepEqual([S[96], W[96]], ["quoteleft", "grave"]);

  /* ⚠⚠ **AND THE PRODUCTION CONSTANT IS PINNED TO WHAT WAS JUST MEASURED, not
     to a second copy of my belief about it.** Deriving the truth from pdf.js and
     then leaving `fontMetrics.ts` free to disagree with it is exactly how a
     register drifts from the thing it registers — the failure this repo has
     already paid for three times in prose. Here the two cannot part. */
  assert.deepEqual([...STANDARD_VS_WINANSI].sort((a, b) => a - b), disagree,
    "fontMetrics.ts's STANDARD_VS_WINANSI no longer matches the encodings it claims to describe");
});

/**
 * ⚠⚠ **AND THE DIFFERENCE HAS TO MATTER, or refusing those codes is theatre.**
 * If both glyph names carried the same width there would be nothing to refuse.
 * ⚠ Courier is monospaced and DOES agree at 600 — so a check that happened to
 * use Courier would measure the whole problem away. That is asserted here too,
 * because it is the trap, not an aside.
 */
test("⚠⚠ the ambiguity changes the WIDTH in a proportional face — and not in Courier", () => {
  const proportional = [FontNames.Helvetica, FontNames.TimesRoman, FontNames.HelveticaBold];
  for (const n of proportional) {
    const f = Font.load(n);
    assert.notEqual(f.getWidthOfGlyph("quoteright"), f.getWidthOfGlyph("quotesingle"), `${n}: code 39 would be harmless`);
  }
  const courier = Font.load(FontNames.Courier);
  assert.equal(courier.getWidthOfGlyph("quoteright"), courier.getWidthOfGlyph("quotesingle"), "Courier is no longer monospaced — the trap this guards has changed shape");
  assert.equal(courier.getWidthOfGlyph("quoteleft"), courier.getWidthOfGlyph("grave"));
});
