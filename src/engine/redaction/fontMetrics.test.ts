import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { PDFDocument, PDFDict, PDFName, PDFArray, PDFNumber, PDFContext } from "pdf-lib";
import { metricsForFont } from "./fontMetrics.ts";
import { fixturePath } from "../testing/fixtures.ts";

/**
 * ⚠⚠ **THE REFUSALS ARE THE LOAD-BEARING TESTS HERE, NOT THE SUCCESSES.** A
 * width this module gets slightly wrong puts a glyph boundary in the wrong
 * place; a font it does not understand and guesses at puts every boundary in
 * the wrong place, and the user is told the content is gone. So each construct
 * this build does not read must come back `ok: false` WITH A REASON — and a
 * future contributor who implements one of them will find the test that names it.
 */

const ctxOf = (doc: PDFDocument) => doc.context;
function dict(ctx: PDFContext, entries: Record<string, unknown>): PDFDict {
  const d = ctx.obj({}) as PDFDict;
  for (const [k, v] of Object.entries(entries)) d.set(PDFName.of(k), v as never);
  return d;
}

test("⚠⚠ a Type0 font with no readable /Encoding is REFUSED, and says why", async () => {
  const doc = await PDFDocument.create();
  const ctx = ctxOf(doc);
  const r = metricsForFont(ctx, dict(ctx, { Subtype: PDFName.of("Type0"), BaseFont: PDFName.of("Whatever") }));
  assert.equal(r.ok, false);
  /* ⚠⚠ Pinned to the SPECIFIC reason, not just "Type0 appears somewhere". A
     mutant that deleted this refusal entirely still passed a /Type0|CID/ match,
     because the generic subtype check further down also names the subtype. The
     product stayed SAFE — refusal survived by defence in depth — but the test
     claimed to pin a guard it was not pinning. Assert the actionable half.
     ⚠⚠⚠ **THIS USED TO PIN `/W array`, AND THAT SENTENCE WAS RETIRED BECAUSE IT
     WAS WRONG.** Type0 no longer refuses wholesale: the ONE-BYTE case is read
     (§9.7, `fontMetrics.cid.test.ts`), and the blanket refusal it replaced said
     the widths were "a /W array over MULTI-BYTE codes" — false for five of the
     twelve Type0 fonts in `fixtures/`. This font declares no `/Encoding` at all,
     so the actionable half is now the ENCODING, not the widths. */
  assert.match((r as { reason: string }).reason, /\/Encoding/, "the reason must tell a contributor what implementing this needs");
});

test("⚠⚠ a Type3 font is REFUSED — its glyphs are content streams", async () => {
  const doc = await PDFDocument.create();
  const ctx = ctxOf(doc);
  const r = metricsForFont(ctx, dict(ctx, { Subtype: PDFName.of("Type3") }));
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /FontMatrix/, "same reasoning as the Type0 case above");
});

test("⚠⚠ a standard-14 font with a NON-WinAnsi encoding is REFUSED", async () => {
  const doc = await PDFDocument.create();
  const ctx = ctxOf(doc);
  const r = metricsForFont(ctx, dict(ctx, {
    Subtype: PDFName.of("Type1"), BaseFont: PDFName.of("Helvetica"), Encoding: PDFName.of("MacRomanEncoding"),
  }));
  assert.equal(r.ok, false, "a re-mapped encoding shifts glyph identity — guessing here leaks");
  assert.match((r as { reason: string }).reason, /encoding/i);
});

test("⚠ a non-standard font with no /Widths is REFUSED", async () => {
  const doc = await PDFDocument.create();
  const ctx = ctxOf(doc);
  const r = metricsForFont(ctx, dict(ctx, { Subtype: PDFName.of("TrueType"), BaseFont: PDFName.of("SomeCorporateSans") }));
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /Widths|standard 14/i);
});

test("⚠ an explicit /Widths array is used, and an out-of-range code does NOT advance by zero", async () => {
  const doc = await PDFDocument.create();
  const ctx = ctxOf(doc);
  const widths = PDFArray.withContext(ctx);
  [500, 600, 700].forEach((w) => widths.push(PDFNumber.of(w)));
  const r = metricsForFont(ctx, dict(ctx, {
    Subtype: PDFName.of("TrueType"), BaseFont: PDFName.of("Embedded"), FirstChar: PDFNumber.of(65), Widths: widths,
  }));
  assert.equal(r.ok, true);
  const m = (r as { metrics: { widthOf(c: number): number } }).metrics;
  assert.equal(m.widthOf(65), 500);
  assert.equal(m.widthOf(67), 700);
  /* ⚠⚠ The unsafe direction, pinned. A zero advance stacks every following
     glyph on one point, the run stops intersecting the rectangle, and the text
     is left in the file. */
  assert.ok(m.widthOf(200) > 0, "an out-of-range code must still advance — zero collapses the line and under-detects");
});

test("⚠ standard-14 Helvetica resolves real metrics through the WinAnsi inversion", async () => {
  const doc = await PDFDocument.create();
  const ctx = ctxOf(doc);
  const r = metricsForFont(ctx, dict(ctx, {
    Subtype: PDFName.of("Type1"), BaseFont: PDFName.of("Helvetica"), Encoding: PDFName.of("WinAnsiEncoding"),
  }));
  assert.equal(r.ok, true);
  const m = (r as { metrics: { widthOf(c: number): number; ascent: number; descent: number } }).metrics;
  /* Known Helvetica AFM values — 'A' is 667 and a space is 278. */
  assert.equal(m.widthOf(0x41), 667, "Helvetica 'A'");
  assert.equal(m.widthOf(0x20), 278, "Helvetica space");
  assert.equal(m.widthOf(0xe9), 556, "Helvetica 'eacute' — proves the inversion reaches beyond ASCII");
  assert.ok(m.ascent >= 1.0 && m.descent <= -0.3, "the glyph box must stay at least as generous as the fallback");
});

test("⚠ a subset tag is stripped — /ABCDEF+Helvetica is still Helvetica", async () => {
  const doc = await PDFDocument.create();
  const ctx = ctxOf(doc);
  const r = metricsForFont(ctx, dict(ctx, {
    Subtype: PDFName.of("Type1"), BaseFont: PDFName.of("ABCDEF+Helvetica"), Encoding: PDFName.of("WinAnsiEncoding"),
  }));
  assert.equal(r.ok, true, "a subset-tagged standard font was refused");
  assert.equal((r as { metrics: { widthOf(c: number): number } }).metrics.widthOf(0x41), 667);
});

test("⚠⚠ the fonts in the real fixtures resolve — or this module reads nothing that ships", async () => {
  const path = fixturePath("sample.pdf");
  if (!existsSync(path)) { assert.fail("sample.pdf is committed and must be present"); return; }
  const doc = await PDFDocument.load(readFileSync(path), { updateMetadata: false });
  const res = doc.context.lookup(doc.getPage(0).node.get(PDFName.of("Resources")));
  assert.ok(res instanceof PDFDict, "page has no /Resources");
  const fonts = doc.context.lookup(res.get(PDFName.of("Font")));
  assert.ok(fonts instanceof PDFDict, "page has no /Font resource");
  let resolved = 0;
  for (const [, ref] of fonts.entries()) {
    const f = doc.context.lookup(ref);
    if (!(f instanceof PDFDict)) continue;
    const r = metricsForFont(doc.context, f);
    assert.equal(r.ok, true, `a font in sample.pdf was refused: ${(r as { reason?: string }).reason}`);
    resolved++;
  }
  assert.ok(resolved >= 2, `only ${resolved} fonts read from sample.pdf — the reader is not reaching them`);
});

/* ══════════════════════════════════════════════════════════════════════════
   /Encoding as a DICTIONARY — §9.6.6

   ⚠⚠⚠ **EVERY TEST BELOW EXISTS BECAUSE A MUTANT SURVIVED WITHOUT IT.** The
   `/Differences` reader shipped alongside a real-document test that redacts a
   date stamp out of a form XObject — and that test passed with the reader
   deliberately broken THREE different ways. The reason is worth stating plainly,
   because it is the trap and not an excuse: the date is `12-31-25`, whose codes
   are digits and a hyphen, and the `/Differences` array in that file names none
   of them. The real document proves the DESCENT reaches the form. It cannot
   prove anything about the ENCODING, because the encoding never bites on that
   string. Two instruments, and only one of them is pointed at this.
   ══════════════════════════════════════════════════════════════════════════ */

/** A standard-14 /Helv with an `/Encoding` dictionary carrying `/Differences`. */
function helvWithDifferences(ctx: PDFContext, differences: unknown[], baseEncoding?: string): PDFDict {
  const enc: Record<string, unknown> = {
    Type: PDFName.of("Encoding"),
    Differences: ctx.obj(differences.map((d) => (typeof d === "number" ? PDFNumber.of(d) : PDFName.of(String(d))))) as PDFArray,
  };
  if (baseEncoding) enc.BaseEncoding = PDFName.of(baseEncoding);
  return dict(ctx, {
    Subtype: PDFName.of("Type1"),
    BaseFont: PDFName.of("Helvetica"),
    Encoding: dict(ctx, enc),
  });
}

/**
 * ⚠⚠⚠ **KILLS THE "READ IT AS PAIRS" MUTANT.** `/Differences` is NOT a list of
 * (code, name) pairs — a number sets a RUNNING code and every name after it
 * assigns and increments. `[65 /quotesingle /grave]` therefore means 65 AND 66.
 * Read as pairs, 66 is never assigned and silently falls back to the base
 * encoding, which is the nastiest possible failure: widths come out slightly
 * wrong rather than absent, so nothing looks broken and glyph boxes drift.
 *
 * ⚠ The glyphs are chosen so the two readings give DIFFERENT WIDTHS in
 * Helvetica — `grave` is 333 and WinAnsi's `B` at code 66 is 722. A pair of
 * glyphs that happened to match the base encoding's widths would make this test
 * pass under both readings and prove nothing.
 */
test("⚠⚠⚠ /Differences assigns a RUNNING code — the second name goes to 66, not back to the base encoding", async () => {
  const doc = await PDFDocument.create();
  const ctx = ctxOf(doc);
  const r = metricsForFont(ctx, helvWithDifferences(ctx, [65, "quotesingle", "grave"]));
  assert.equal(r.ok, true, `refused: ${(r as { reason?: string }).reason}`);
  const m = (r as { metrics: { widthOf(c: number): number } }).metrics;
  assert.equal(m.widthOf(65), 191, "code 65 did not take /quotesingle");
  assert.equal(m.widthOf(66), 333, "code 66 did not take /grave — the array was read as pairs, so the running code was lost");
  assert.notEqual(m.widthOf(66), 722, "code 66 fell through to WinAnsi's /B — the /Differences array is being ignored");
});

/**
 * ⚠⚠ **KILLS THE "widthOf IGNORES /Differences" MUTANT.** Reading the array and
 * then not consulting it when measuring is a real and easy mistake, and no
 * refusal fires for it — the font resolves, every width is plausible, and the
 * glyph boxes are simply wrong.
 */
test("⚠⚠ a code REMAPPED by /Differences measures as its new glyph, not its base one", async () => {
  const doc = await PDFDocument.create();
  const ctx = ctxOf(doc);
  /* `m` is 833 in Helvetica; `i` is 222. Remapping code 109 to /i must change it. */
  const r = metricsForFont(ctx, helvWithDifferences(ctx, [109, "i"], "WinAnsiEncoding"));
  assert.equal(r.ok, true, `refused: ${(r as { reason?: string }).reason}`);
  const m = (r as { metrics: { widthOf(c: number): number } }).metrics;
  assert.equal(m.widthOf(109), 222, "code 109 still measures as /m — /Differences is read but not applied");
  assert.equal(m.widthOf(110), 556, "an UNremapped neighbour must still come from the base encoding (/n)");
});

/**
 * ⚠⚠⚠ **KILLS THE "ambiguousCode ALWAYS RETURNS undefined" MUTANT**, and pins
 * the one genuinely undecidable case. With NO `/Encoding` at all, a standard-14
 * face uses its built-in StandardEncoding — which agrees with WinAnsi across
 * 32..126 except at codes 39 and 96, where the glyphs differ AND so do their
 * widths. Nothing in the file says which applies, so those codes are refused.
 *
 * ⚠ Refusal is PER CODE, not per font: refusing the whole font would throw away
 * every page that merely mentions Helvetica. The two assertions below are one
 * claim — it fires where it must and stays silent where it must not.
 */
test("⚠⚠⚠ with no /Encoding, codes 39 and 96 are refused BY CODE — and their neighbours are not", async () => {
  const doc = await PDFDocument.create();
  const ctx = ctxOf(doc);
  const r = metricsForFont(ctx, dict(ctx, { Subtype: PDFName.of("Type1"), BaseFont: PDFName.of("Helvetica") }));
  assert.equal(r.ok, true, `an absent /Encoding on a standard-14 face must resolve: ${(r as { reason?: string }).reason}`);
  const m = (r as { metrics: { ambiguousCode?(c: number): string | undefined } }).metrics;
  assert.ok(m.ambiguousCode, "no per-code refusal channel was published at all");
  assert.match(m.ambiguousCode!(39) ?? "", /StandardEncoding/, "code 39 is not refused");
  assert.match(m.ambiguousCode!(96) ?? "", /StandardEncoding/, "code 96 is not refused");
  assert.equal(m.ambiguousCode!(65), undefined, "code 65 was refused — the whole font is being thrown away, not the ambiguous codes");
  assert.equal(m.ambiguousCode!(50), undefined, "a digit was refused, so no ordinary page could ever be redacted");
  assert.ok(m.ambiguousCode!(200), "a code above 126 must be refused — the two encodings diverge wholesale up there");
});

/**
 * ⚠⚠ And a `/Differences` entry RESOLVES the ambiguity for the code it names,
 * which is precisely what makes Acrobat's `/Helv` readable: its array contains
 * `39 /quotesingle 96 /grave`, rebuilding WinAnsi on top of the built-in
 * encoding. Without this the real form XObject in `FHES_Bid_Set_Drawings.pdf`
 * stays refused forever.
 */
test("⚠⚠ a /Differences entry SETTLES an otherwise ambiguous code", async () => {
  const doc = await PDFDocument.create();
  const ctx = ctxOf(doc);
  const r = metricsForFont(ctx, helvWithDifferences(ctx, [39, "quotesingle", 96, "grave"]));
  assert.equal(r.ok, true);
  const m = (r as { metrics: { widthOf(c: number): number; ambiguousCode?(c: number): string | undefined } }).metrics;
  assert.equal(m.ambiguousCode?.(39), undefined, "code 39 is still refused although the file names it explicitly");
  assert.equal(m.widthOf(39), 191, "code 39 did not take /quotesingle's width");
  assert.equal(m.widthOf(96), 333, "code 96 did not take /grave's width");
});

/**
 * ⚠ Symbol and ZapfDingbats are excluded from the assumption on purpose: their
 * built-in encodings share almost nothing with WinAnsi, so guessing there would
 * be a guess rather than an inference.
 */
test("⚠ an absent /Encoding on Symbol is still REFUSED — its built-in encoding is not StandardEncoding", async () => {
  const doc = await PDFDocument.create();
  const ctx = ctxOf(doc);
  const r = metricsForFont(ctx, dict(ctx, { Subtype: PDFName.of("Type1"), BaseFont: PDFName.of("Symbol") }));
  assert.equal(r.ok, false, "Symbol's built-in encoding was assumed to be StandardEncoding");
  assert.match((r as { reason: string }).reason, /encoding/);
});
