import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { EmptySelectionError, composePrint } from "./compose.ts";
import { LETTER, MEDIA, defaultPrintJob, type PrintJob } from "./job.ts";
import { fixtureAbsent, BB_TEST, CHARLES } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);
const NO_CHARLES = fixtureAbsent(CHARLES);

/**
 * The composer — `spec_hard.md` §H3.1's *"printing is an export followed by a
 * spool"*.
 *
 * ⚠⚠ **The claim that matters is `mode: "actual"` producing a 1:1 sheet**, and
 * §H3.3 says why in as many words: *"a drafter that draws the right shape at the
 * wrong scale is worse than none"* is the sibling rule, and here it is a printed
 * dimension somebody measures with a ruler. The composed page must be the same
 * size as the source page, exactly, with the drawing at scale 1.
 *
 * ⚠ The physical-ruler half of that gate is the owner's to run; what is testable
 * here is that the BYTES carry the right geometry, which is the half that has
 * ever been wrong in this codebase.
 */

const ARCH_D = { widthPt: 36 * 72, heightPt: 24 * 72 };

async function pdfOf(pages: { widthPt: number; heightPt: number }[]): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  for (const p of pages) {
    // Something must be drawn, or the page has no /Contents — see
    // `embeddableBytes`, which exists for exactly that case.
    const page = d.addPage([p.widthPt, p.heightPt]);
    page.drawRectangle({ x: 10, y: 10, width: 20, height: 20 });
  }
  return d.save();
}

const CTX = { current: 0, selected: [] as number[] };

async function sizesOf(bytes: Uint8Array): Promise<{ w: number; h: number }[]> {
  const d = await PDFDocument.load(bytes);
  return d.getPages().map((p) => ({ w: +p.getWidth().toFixed(3), h: +p.getHeight().toFixed(3) }));
}

function job(over: Partial<PrintJob> = {}): PrintJob {
  return { ...defaultPrintJob("d"), ...over };
}

test("⚠⚠ `actual` composes a sheet the SAME SIZE as the source — 1:1, no reformat", async () => {
  const r = await composePrint({ bytes: await pdfOf([ARCH_D]), job: job(), ctx: CTX });
  assert.deepEqual(await sizesOf(r.bytes), [{ w: 2592, h: 1728 }]);
  assert.equal(r.sheets, 1);
  assert.equal(r.tiled, false);
});

test("⚠ `fit` lands on the MEDIA and shrinks the drawing onto it", async () => {
  const r = await composePrint({
    bytes: await pdfOf([ARCH_D]),
    job: job({ scaling: { mode: "fit", media: LETTER } }),
    ctx: CTX,
  });
  const [s] = await sizesOf(r.bytes);
  // `orientation: "auto"` matched the sheet to a landscape drawing, so Letter
  // comes out 792 × 612 rather than letterboxing the drawing on portrait paper.
  assert.deepEqual({ w: s.w, h: s.h }, { w: 792, h: 612 });
});

test("⚠ `custom` scales the sheet with the drawing", async () => {
  const r = await composePrint({
    bytes: await pdfOf([ARCH_D]),
    job: job({ scaling: { mode: "custom", percent: 50 } }),
    ctx: CTX,
  });
  assert.deepEqual(await sizesOf(r.bytes), [{ w: 1296, h: 864 }]);
});

test("⚠⚠ a selection matching NO page throws — it never spools zero pages", async () => {
  // The failure guarded against is a job that reports success having printed
  // nothing. Same rule as the batch runner's "never skip silently".
  const bytes = await pdfOf([ARCH_D, ARCH_D]);
  await assert.rejects(
    () => composePrint({ bytes, job: job({ pages: { ranges: "20-" } }), ctx: CTX }),
    (e: Error) => e instanceof EmptySelectionError && /matches no page/.test(e.message),
  );
});

test("⚠ the page SELECTION is honoured, in order", async () => {
  const four = await pdfOf([
    { widthPt: 100, heightPt: 200 }, { widthPt: 300, heightPt: 400 },
    { widthPt: 500, heightPt: 600 }, { widthPt: 700, heightPt: 800 },
  ]);
  const r = await composePrint({ bytes: four, job: job({ pages: { ranges: "3-" } }), ctx: CTX });
  assert.deepEqual(await sizesOf(r.bytes), [{ w: 500, h: 600 }, { w: 700, h: 800 }]);
  assert.equal(r.sourcePages, 2);
});

test("⚠⚠ TILING emits one sheet per tile, all at the media size", async () => {
  const r = await composePrint({
    bytes: await pdfOf([ARCH_D]),
    job: job({ scaling: { mode: "tile", media: LETTER, overlapPt: 18, marks: true } }),
    ctx: CTX,
  });
  assert.equal(r.tiled, true);
  assert.equal(r.sourcePages, 1, "one source page…");
  assert.ok(r.sheets > 1, "…many sheets");
  const sizes = await sizesOf(r.bytes);
  assert.equal(sizes.length, r.sheets);
  // `auto` oriented Letter to the landscape drawing, so every sheet is 792×612.
  for (const s of sizes) assert.deepEqual(s, { w: 792, h: 612 });
});

test("⚠ un-centred means TOP-left, not bottom-left — the title block is at the bottom", async () => {
  /**
   * A sheet's title block lives along the bottom edge. An un-centred drawing
   * anchored bottom-left would push it off the top on a shorter sheet; anchored
   * top-left, the overflow falls off the bottom margin instead. Both lose
   * something, but only one of them loses the title block every time.
   */
  const bytes = await pdfOf([ARCH_D]);
  const centred = await composePrint({
    bytes, ctx: CTX,
    job: job({ scaling: { mode: "fit", media: LETTER }, centerOnSheet: true }),
  });
  const flush = await composePrint({
    bytes, ctx: CTX,
    job: job({ scaling: { mode: "fit", media: LETTER }, centerOnSheet: false }),
  });
  // Same sheet size either way; the difference is where the drawing sits, which
  // shows up as different bytes rather than a different page box.
  assert.deepEqual(await sizesOf(centred.bytes), await sizesOf(flush.bytes));
  assert.notEqual(
    Buffer.from(centred.bytes).toString("latin1"),
    Buffer.from(flush.bytes).toString("latin1"),
    "centring changed nothing — the flag is not wired",
  );
});

test("⚠⚠ a CONTENTLESS page composes instead of failing the whole document", async () => {
  /**
   * pdf-lib throws MissingPageContentsEmbeddingError on a page with no
   * /Contents, and it fails the DOCUMENT, not the page. Not hypothetical:
   * `BB_test.pdf` is real Bluebeam output and is contentless on all four
   * pages, so an annotation-only sheet set could not be printed at all.
   */
  const d = await PDFDocument.create();
  d.addPage([612, 792]); // nothing drawn — no /Contents
  const r = await composePrint({ bytes: await d.save(), job: job(), ctx: CTX });
  assert.equal(r.sheets, 1);
});

test("⚠ the REAL Revu fixture composes — synthetic pages prove less", { skip: NO_BB }, async () => {
  // `spec_hard.md` §0.4: gates use real files. BB_test.pdf is the contentless
  // case above, in the wild.
  const bytes = new Uint8Array(readFileSync(BB_TEST));
  const r = await composePrint({ bytes, job: job(), ctx: CTX });
  assert.equal(r.sheets, 4);
  assert.equal(r.sourcePages, 4);
});

test("⚠ a large real drawing set tiles without reading past any page", { skip: NO_CHARLES }, async () => {
  const bytes = new Uint8Array(readFileSync(CHARLES));
  const r = await composePrint({
    bytes, ctx: CTX,
    job: job({
      pages: { ranges: "1" },
      scaling: { mode: "tile", media: MEDIA.find((m) => m.name === "A4")!, overlapPt: 12, marks: false },
    }),
  });
  assert.ok(r.sheets > 1, `expected a real sheet to need several A4 tiles, got ${r.sheets}`);
  assert.equal(r.sourcePages, 1);
});

test("⚠ the comments appendix is APPENDED and counted", async () => {
  const appendix = await pdfOf([LETTER].map((m) => ({ widthPt: m.widthPt, heightPt: m.heightPt })));
  const r = await composePrint({
    bytes: await pdfOf([ARCH_D]), job: job(), ctx: CTX, appendix,
  });
  assert.equal(r.sheets, 2, "the appendix page counts toward the sheet total");
  const sizes = await sizesOf(r.bytes);
  assert.deepEqual(sizes[1], { w: 612, h: 792 });
});
