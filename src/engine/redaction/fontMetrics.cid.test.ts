import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFDict } from "pdf-lib";

import { metricsForFont } from "./fontMetrics.ts";

/**
 * §9.7 — **Type0 (composite) fonts, the ONE-BYTE case.**
 *
 * ## ⚠⚠⚠ THE SENTENCE THIS REPLACES WAS FALSE FOR FIVE OF TWELVE FONTS
 *
 * The refusal read *"Type0 (CID) font — its widths are a `/W` array over
 * MULTI-BYTE codes"*. Measured over `fixtures/`: **12 Type0 fonts, and 5 of them
 * are ONE byte per code** — an embedded CMap whose codespace is `<00> <FF>`.
 * One refusal covering two different situations, which is precisely what
 * `/Encoding` cost this build one section earlier in the spec.
 *
 * ## ⚠⚠ WHAT IS READ, AND WHAT STILL REFUSES
 *
 * Read: an embedded CMap with a **one-byte** codespace, its `cidrange` /
 * `cidchar` mapping, the descendant CIDFont's `/W` array in **both** grammars,
 * and `/DW` defaulting to 1000 (§9.7.4.3).
 * Refused, by name and for the right reason: `/Identity-H` and any CMap with
 * multi-byte codes — `textWalker` takes ONE CODE PER BYTE and `removeText`
 * re-encodes one byte per code, so a two-byte font needs both changed and a
 * half-change measures glyph boxes in the wrong places while reporting success.
 *
 * ⚠⚠⚠ **THE NAME IS NOT THE ANSWER — THE CONTENT IS.** All five one-byte fonts
 * point at one CMap called `/OneByteIdentityH`, so a build that trusted the name
 * would be right by luck. These tests give the same name to CMaps that say
 * different things, because a CMap named that with a shifted `cidrange` would
 * move every width by a constant — the failure that looks like nothing wrong.
 */

const CMAP_HEAD = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CMapName /OneByteIdentityH def
/CMapType 1 def
`;

/**
 * A Type0 font whose `/Encoding` is the given CMap text.
 *
 * ⚠ The descendant dictionary is handed back directly so a test can set `/W` and
 * `/DW` on it — reaching it through `/DescendantFonts` in every test was four
 * casts deep and one of them hid a type error from `npx tsc` that the suite's
 * own stricter config caught.
 */
async function type0(cmap: string): Promise<{ ctx: PDFDocument["context"]; font: PDFDict; descendant: PDFDict }> {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const enc = ctx.register(ctx.stream(CMAP_HEAD + cmap + "\nendcmap\nend\nend\n"));
  const descendant = ctx.obj({
    Type: PDFName.of("Font"),
    Subtype: PDFName.of("CIDFontType2"),
    BaseFont: PDFName.of("Test"),
  }) as PDFDict;
  const font = ctx.obj({
    Type: PDFName.of("Font"),
    Subtype: PDFName.of("Type0"),
    BaseFont: PDFName.of("Test"),
    Encoding: enc,
    DescendantFonts: ctx.obj([ctx.register(descendant)]),
  }) as PDFDict;
  return { ctx, font, descendant };
}

const ONE_BYTE_IDENTITY = `1 begincodespacerange
<00> <FF>
endcodespacerange
1 begincidrange
<00> <FF> 0
endcidrange`;

test("⚠⚠⚠ a one-byte embedded CMap resolves, and /W's list grammar gives the widths", async () => {
  /* `c [w1 w2 w3]` — consecutive widths from c. This is the ONLY grammar any
     real font in this repo uses; all 12 Type0 fonts use it and none uses the
     range form. */
  const { ctx, font, descendant } = await type0(ONE_BYTE_IDENTITY);
  descendant.set(PDFName.of("W"), ctx.obj([65, ctx.obj([600, 700, 800])]));

  const r = metricsForFont(ctx, font);
  assert.ok(r.ok, `refused: ${r.ok ? "" : r.reason}`);
  assert.equal(r.metrics.singleByte, true, "a one-byte CMap must report singleByte");
  assert.equal(r.metrics.widthOf(65), 600);
  assert.equal(r.metrics.widthOf(66), 700);
  assert.equal(r.metrics.widthOf(67), 800);
});

test("⚠⚠ /W's RANGE grammar — c1 c2 w — gives one width to the whole range", async () => {
  /*
   * ⚠⚠⚠ **NO REAL DOCUMENT HERE EXERCISES THIS.** Measured: every `/W` run in
   * all 12 Type0 fonts in `fixtures/` is the list form and not one is a range.
   * It is implemented from §9.7.4.3 and proved only here. Recorded so it is not
   * later mistaken for something a fixture covered.
   * ⚠ Read as the list grammar, `c2` would be taken for a WIDTH — so the first
   * assertion below is what separates the two readings.
   */
  const { ctx, font, descendant } = await type0(ONE_BYTE_IDENTITY);
  descendant.set(PDFName.of("W"), ctx.obj([10, 12, 444]));

  const r = metricsForFont(ctx, font);
  assert.ok(r.ok, `refused: ${r.ok ? "" : r.reason}`);
  assert.equal(r.metrics.widthOf(10), 444, "read as the LIST grammar this would be 12");
  assert.equal(r.metrics.widthOf(11), 444);
  assert.equal(r.metrics.widthOf(12), 444);
});

test("⚠⚠ /DW defaults to 1000 when absent — six of this repo's twelve Type0 fonts omit it", async () => {
  const { ctx, font } = await type0(ONE_BYTE_IDENTITY);
  const r = metricsForFont(ctx, font);
  assert.ok(r.ok, `refused: ${r.ok ? "" : r.reason}`);
  /* ⚠ Not 0 and not /MissingWidth. A zero advance stacks every following glyph
     on one spot, so a line collapses to a point and stops meeting the mark —
     under-detection, the unsafe direction. */
  assert.equal(r.metrics.widthOf(200), 1000);
});

test("⚠ an explicit /DW is used for a CID with no /W entry", async () => {
  const { ctx, font, descendant } = await type0(ONE_BYTE_IDENTITY);
  descendant.set(PDFName.of("DW"), ctx.obj(751));
  descendant.set(PDFName.of("W"), ctx.obj([65, ctx.obj([600])]));
  const r = metricsForFont(ctx, font);
  assert.ok(r.ok, `refused: ${r.ok ? "" : r.reason}`);
  assert.equal(r.metrics.widthOf(65), 600, "the /W entry must win");
  assert.equal(r.metrics.widthOf(66), 751, "a CID with no /W entry must take /DW");
});

test("⚠⚠⚠ the CMap's CIDRANGE is honoured, not assumed identity from its NAME", async () => {
  /*
   * The same `/CMapName /OneByteIdentityH`, and a cidrange that is NOT the
   * identity: code 0x00 maps to CID 100. A build that read the name and assumed
   * CID = code would take every width from the wrong entry — a constant shift,
   * which moves glyph boxes without anything looking broken.
   */
  const { ctx, font, descendant } = await type0(`1 begincodespacerange
<00> <FF>
endcodespacerange
1 begincidrange
<00> <FF> 100
endcidrange`);
  /* CID 165 is what code 65 must reach. */
  descendant.set(PDFName.of("W"), ctx.obj([165, ctx.obj([642])]));
  const r = metricsForFont(ctx, font);
  assert.ok(r.ok, `refused: ${r.ok ? "" : r.reason}`);
  assert.equal(r.metrics.widthOf(65), 642, "code 65 did not reach CID 165 — the cidrange offset was ignored");
});

test("⚠ begincidchar is read as well as begincidrange", async () => {
  const { ctx, font, descendant } = await type0(`1 begincodespacerange
<00> <FF>
endcodespacerange
1 begincidchar
<41> 900
endcidchar`);
  descendant.set(PDFName.of("W"), ctx.obj([900, ctx.obj([321])]));
  const r = metricsForFont(ctx, font);
  assert.ok(r.ok, `refused: ${r.ok ? "" : r.reason}`);
  assert.equal(r.metrics.widthOf(0x41), 321);
});

test("⚠⚠ a TWO-byte embedded CMap resolves and reports singleByte FALSE", async () => {
  /* ⚠ This test asserted a REFUSAL until the two-byte stride was built. The
     codespace is what decides the stride — not the CMap's name, and not a
     guess. */
  const { ctx, font, descendant } = await type0(`1 begincodespacerange
<0000> <FFFF>
endcodespacerange
1 begincidrange
<0000> <FFFF> 0
endcidrange`);
  descendant.set(PDFName.of("W"), ctx.obj([0x1234, ctx.obj([777])]));
  const r = metricsForFont(ctx, font);
  assert.ok(r.ok, `refused: ${r.ok ? "" : r.reason}`);
  assert.equal(r.metrics.singleByte, false);
  assert.equal(r.metrics.widthOf(0x1234), 777);
});

test("⚠⚠⚠ a FOUR-byte codespace REFUSES — the stride is 1 or 2 and nothing else", async () => {
  const { ctx, font } = await type0(`1 begincodespacerange
<00000000> <FFFFFFFF>
endcodespacerange
1 begincidrange
<00000000> <000000FF> 0
endcidrange`);
  const r = metricsForFont(ctx, font);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.match(r.reason, /4-byte codes/);
  /* ⚠ The reason must name the OBSTACLE, not blame the widths — the mistake the
     old blanket Type0 refusal made about five one-byte fonts. */
  assert.match(r.reason, /one- and two-byte/);
});

/** A Type0 font whose `/Encoding` is a NAME rather than a CMap stream. */
async function type0Named(name: string): Promise<{ ctx: PDFDocument["context"]; font: PDFDict; descendant: PDFDict }> {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const descendant = ctx.obj({
    Type: PDFName.of("Font"), Subtype: PDFName.of("CIDFontType2"), BaseFont: PDFName.of("Test"),
  }) as PDFDict;
  const font = ctx.obj({
    Type: PDFName.of("Font"), Subtype: PDFName.of("Type0"), BaseFont: PDFName.of("Test"),
    Encoding: PDFName.of(name), DescendantFonts: ctx.obj([ctx.register(descendant)]),
  }) as PDFDict;
  return { ctx, font, descendant };
}

test("⚠⚠⚠ /Identity-H is TWO bytes, CID = code, and reports singleByte FALSE", async () => {
  /*
   * §9.7.4.2 — the one predefined CMap whose behaviour is fully specified
   * without a resource file. ⚠⚠ `singleByte` is not a label: `textWalker` takes
   * its STRIDE from it, so returning true here would split every two-byte string
   * down the middle and measure twice as many glyphs, each with the wrong width.
   */
  const { ctx, font, descendant } = await type0Named("Identity-H");
  descendant.set(PDFName.of("W"), ctx.obj([0x4c, ctx.obj([612])]));
  const r = metricsForFont(ctx, font);
  assert.ok(r.ok, `refused: ${r.ok ? "" : r.reason}`);
  assert.equal(r.metrics.singleByte, false, "a two-byte CMap must NOT report singleByte");
  assert.equal(r.metrics.widthOf(0x4c), 612, "CID must equal the code under /Identity-H");
  assert.equal(r.metrics.widthOf(0x4d), 1000, "a CID with no /W entry takes /DW, defaulting to 1000");
});

test("⚠⚠⚠ /Identity-V REFUSES — vertical writing advances down the page, not across", async () => {
  /*
   * ⚠⚠ Same codes as `/Identity-H`, and that is exactly the trap: they would be
   * decoded perfectly and every glyph box placed along the WRONG AXIS. §9.7.4.3
   * puts vertical advances in `/W2` and `/DW2`, which this build does not read.
   * A refusal is a usable answer; a page laid out sideways is not.
   */
  const { ctx, font } = await type0Named("Identity-V");
  const r = metricsForFont(ctx, font);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.match(r.reason, /Identity-V/);
  assert.match(r.reason, /vertical/i);
});

test("⚠⚠ a predefined CMap that is not an Identity one REFUSES by name", async () => {
  const { ctx, font } = await type0Named("UniJIS-UCS2-H");
  const r = metricsForFont(ctx, font);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.reason, /UniJIS-UCS2-H/);
});

test("⚠⚠ a CMap using `usecmap` REFUSES — its widths would come from a table never read", async () => {
  const { ctx, font } = await type0(`/Adobe-Japan1-UCS2 usecmap
1 begincodespacerange
<00> <FF>
endcodespacerange
1 begincidrange
<00> <FF> 0
endcidrange`);
  const r = metricsForFont(ctx, font);
  assert.equal(r.ok, false);
});

test("⚠⚠ a CMap that names NO cid at all refuses rather than treating every code as CID 0", async () => {
  const { ctx, font } = await type0(`1 begincodespacerange
<00> <FF>
endcodespacerange`);
  const r = metricsForFont(ctx, font);
  assert.equal(r.ok, false);
});

test("⚠ a Type0 font with no descendant CIDFont refuses", async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const enc = ctx.register(ctx.stream(CMAP_HEAD + ONE_BYTE_IDENTITY + "\nendcmap\n"));
  const font = ctx.obj({
    Type: PDFName.of("Font"), Subtype: PDFName.of("Type0"), BaseFont: PDFName.of("Test"), Encoding: enc,
  }) as PDFDict;
  const r = metricsForFont(ctx, font);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.reason, /descendant/);
});

test("⚠⚠ a malformed /W refuses rather than measuring some glyphs and guessing the rest", async () => {
  const { ctx, font, descendant } = await type0(ONE_BYTE_IDENTITY);
  /* A run that is neither `c [w..]` nor `c1 c2 w`. */
  descendant.set(PDFName.of("W"), ctx.obj([65, PDFName.of("Nonsense")]));
  const r = metricsForFont(ctx, font);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.reason, /\/W array/);
});
