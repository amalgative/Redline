import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName } from "pdf-lib";
import { censusOf } from "./textCensus.ts";

/**
 * `docs/FHES_BLOCK_A.md` §1(B) — the census decodes show-strings ITSELF, without the
 * text walker, so it is the one reader in this repo that could lose a character to a
 * string ending mid-character.
 *
 * ⚠⚠ Why it matters more than its size: the census is the instrument the 0.8.0 B
 * GO/NO-GO was decided on, and the shortfall it reported against pdf.js (246 characters
 * on FHES) is what §45.1 must account for before it ships. A reader that drops a byte
 * before it starts counting reports a clean total for a page it read wrongly.
 *
 * ⚠ The EDIT path is not exposed to this: `redaction/textWalker.ts` (its `unmeasurable` reason on the show) refuses such a
 * string page-wide, and `pageTextRuns` walks through it — `pageText.test.ts` carries
 * that pair. This file is about the census, which does not.
 */

/** A 2-byte CMap, and one show-string whose byte count is `odd` or not. */
async function cidPage(odd: boolean) {
  const d = await PDFDocument.create();
  const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
1 begincodespacerange <0000> <FFFF> endcodespacerange
2 beginbfchar <0041> <0041> <0042> <0042> endbfchar
endcmap end end`;
  const tu = d.context.register(d.context.stream(cmap));
  const font = d.context.register(
    d.context.obj({
      Type: "Font",
      Subtype: "Type0",
      BaseFont: "Odd",
      Encoding: "Identity-H",
      ToUnicode: tu,
      DescendantFonts: [
        d.context.obj({
          Type: "Font",
          Subtype: "CIDFontType2",
          BaseFont: "Odd",
          CIDSystemInfo: d.context.obj({ Registry: "Adobe", Ordering: "Identity", Supplement: 0 }),
          DW: 600,
        }),
      ],
    }),
  );
  const page = d.addPage([612, 792]);
  page.node.set(PDFName.of("Resources"), d.context.obj({ Font: { F1: font } }));
  // ⚠ A LITERAL string: a hex string cannot carry an odd byte count — it pads its last
  // nibble, which is how the Block A dump's first control attempt went wrong.
  const run = odd ? "(\\000A\\000)" : "(\\000A\\000B)";
  page.node.set(PDFName.of("Contents"), d.context.register(d.context.stream(`BT /F1 12 Tf 72 700 Td ${run} Tj ET`)));
  return d.save();
}

test("⚠⚠ the census counts a run that ends MID-CHARACTER as undecodable — never as text one character short", async () => {
  const c = await censusOf(await cidPage(true));
  assert.equal(c.runs, 1);
  assert.equal(c.undecodableRuns, 1, "the run is refused, not counted");
  // ⚠ THE NUMBER THIS IS ABOUT: before the guard it read 1 — "A" — for a string whose
  // three bytes claim two characters. One character short, reported as a clean total.
  assert.equal(c.chars, 0);
  assert.equal(c.textByPage.join(""), "");
});

test("⚠ THE CONTROL — the same font and CMap with an EVEN string decodes whole", async () => {
  const c = await censusOf(await cidPage(false));
  assert.equal(c.runs, 1);
  assert.equal(c.undecodableRuns, 0);
  assert.equal(c.chars, 2);
  assert.equal(c.textByPage.join(""), "AB");
});

/* ── Block B: the encodings the census could not read ────────────────────── */

/** A non-embedded Helvetica drawing `codes`, under whatever `/Encoding` is given. */
async function simpleFontPage(encoding: unknown, codes: number[]) {
  const d = await PDFDocument.create();
  const font = d.context.register(
    d.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", ...(encoding === null ? {} : { Encoding: encoding as never }) }),
  );
  const page = d.addPage([612, 792]);
  page.node.set(PDFName.of("Resources"), d.context.obj({ Font: { F1: font } }));
  const hex = codes.map((c) => c.toString(16).padStart(2, "0")).join("");
  page.node.set(PDFName.of("Contents"), d.context.register(d.context.stream(`BT /F1 12 Tf 72 700 Td <${hex}> Tj ET`)));
  return d.save();
}

test("⚠⚠⚠ MacRomanEncoding is READ, and read as MacRoman — Block B's 64 characters on FHES", async () => {
  /*
   * ⚠ 0xA5 is the discriminating code: MacRoman draws a BULLET there, WinAnsi a YEN.
   * A census that had simply widened its WinAnsi branch to accept the encoding NAME
   * would decode "¥" and pass a decodability check while reporting the wrong text.
   */
  const c = await censusOf(await simpleFontPage("MacRomanEncoding", [0x41, 0xa5, 0xd0]));
  assert.equal(c.undecodableRuns, 0);
  assert.equal(c.textByPage.join(""), "A•–", "MacRoman: bullet and en dash, NOT ¥ and Ð");
  assert.equal(c.chars, 3);
});

test("⚠⚠ an ABSENT /Encoding is the built-in StandardEncoding — and a code it does not establish is REFUSED, not guessed as WinAnsi", async () => {
  const ascii = await censusOf(await simpleFontPage(null, [0x41, 0x2f, 0x25]));
  assert.equal(ascii.undecodableRuns, 0);
  assert.equal(ascii.textByPage.join(""), "A/%", "the printable range reads");
  /*
   * ⚠⚠ 0xA4 is a CURRENCY sign in WinAnsi and a FRACTION in the full StandardEncoding,
   * and §58.1's table deliberately carries only the 95 printable codes — the high range
   * is where the two disagree and where a wrong guess is invisible. So the honest answer
   * is to REFUSE the run, and that is what this pins.
   * ⚠⚠⚠ My first version of this test asserted "A⁄" and was WRONG: it claimed a
   * capability this build does not have. The implementation was right and the
   * expectation was not — the same slip as the octal note in `contentTokens.test.ts`.
   * ▶ What matters is that it is not silently read as WinAnsi's "¤", which is exactly
   * what the census's old inline branch did to every StandardEncoding font.
   */
  const high = await censusOf(await simpleFontPage(null, [0x41, 0xa4]));
  assert.equal(high.undecodableRuns, 1, "refused whole");
  assert.equal(high.chars, 0);
  assert.ok(!high.textByPage.join("").includes("¤"), "never WinAnsi's currency sign");
});

test("⚠⚠ a /Differences dictionary is read under Adobe Glyph List names", async () => {
  const d = await PDFDocument.create();
  const enc = d.context.obj({ Type: "Encoding", BaseEncoding: "WinAnsiEncoding", Differences: [0x80, PDFName.of("summation"), PDFName.of("bullet")] });
  const c = await censusOf(await simpleFontPage(enc, [0x41, 0x80, 0x81]));
  assert.equal(c.undecodableRuns, 0);
  assert.equal(c.textByPage.join(""), "A∑•", "the two Differences names, resolved through the AGL");
});

test("⚠⚠ THE CONTROL — a code the encoding cannot establish makes the run NULL, not text one character short", async () => {
  const d = await PDFDocument.create();
  // ⚠ A glyph name no table can read: the census must refuse the run whole.
  const enc = d.context.obj({ Type: "Encoding", BaseEncoding: "WinAnsiEncoding", Differences: [0x80, PDFName.of("g3891")] });
  const c = await censusOf(await simpleFontPage(enc, [0x41, 0x80, 0x42]));
  assert.equal(c.undecodableRuns, 1, "refused whole");
  assert.equal(c.chars, 0, "…and contributes nothing — never \"AB\" with the middle character dropped");
});
