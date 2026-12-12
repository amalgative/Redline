import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { describeOp, runBatch, type BatchOp } from "./batch.ts";
import { LETTER, defaultPrintJob } from "../print/job.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * Batch Print — `Feature_list.md:404`, *"printing of multiple PDFs at the same
 * time"*, and `spec_hard.md` §H3.1's *"Batch Print and Print Set are loops"*.
 *
 * ⚠⚠ **This op COMPOSES; it does not spool** — and that division is the design,
 * not a shortcut. `runBatch` is the one module in the batch subsystem with no
 * side effects at all: a pure function from bytes to bytes, which is what lets
 * forty files be tested without a printer or a filesystem. Putting the spool
 * call inside it would move an effect into the only place guaranteed not to
 * have one, and would leave per-file spooler failures nowhere sensible to go.
 *
 * ⚠ **Markups are whatever each FILE already carries.** A batch never opens a
 * document, so there is no scene, no calibration cascade and nothing to bake —
 * the same rule every other batch op follows, and the reason this is not simply
 * `print.batch` pointed at paths.
 */

const CTX_FREE_OP = (over: Partial<ReturnType<typeof defaultPrintJob>> = {}): BatchOp => ({
  kind: "print",
  job: { ...defaultPrintJob(""), ...over },
});

async function pdfOf(pages: { w: number; h: number }[]): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  for (const p of pages) {
    d.addPage([p.w, p.h]).drawRectangle({ x: 10, y: 10, width: 20, height: 20 });
  }
  return d.save();
}

const ARCH_D = { w: 36 * 72, h: 24 * 72 };

test("⚠ every file yields one print-ready PDF, named for its input", async () => {
  const r = await runBatch(
    [
      { name: "A-101.pdf", bytes: await pdfOf([{ w: 612, h: 792 }]) },
      { name: "A-102.pdf", bytes: await pdfOf([{ w: 612, h: 792 }]) },
    ],
    CTX_FREE_OP(),
  );
  assert.deepEqual(r.files.map((f) => f.name), ["A-101-print.pdf", "A-102-print.pdf"]);
  assert.equal(r.results.filter((x) => x.error).length, 0);
});

test("⚠⚠ the sheet count is REPORTED — a set that became 900 tiles is worth seeing first", async () => {
  // A note, not an error: the file composed. But sheet counts diverge wildly
  // from page counts once tiling is on, and paper is spent before anyone looks.
  const r = await runBatch(
    [{ name: "big.pdf", bytes: await pdfOf([ARCH_D]) }],
    CTX_FREE_OP({ scaling: { mode: "tile", media: LETTER, overlapPt: 18, marks: true } }),
  );
  assert.equal(r.results[0].error, undefined, "tiling is not a failure");
  /**
   * ⚠ **16, where `tile.test.ts` measures 15 for the same drawing on the same
   * medium — and both are right.** That test calls `tilePage` directly with
   * PORTRAIT Letter (5 × 3). This goes through the composer, where
   * `orientation: "auto"` turns the sheet LANDSCAPE to match a landscape
   * drawing (4 × 4). Matching the sheet to the drawing is the point of `auto`;
   * the counts differ because the sheets are turned, not because one is wrong.
   */
  assert.match(r.results[0].note!, /16 sheet\(s\) from 1 page\(s\)/);
});

test("⚠ `actual` is the default here too, and the composed sheet keeps its size", async () => {
  // The batch must not quietly differ from the dialog on the one setting that
  // decides whether a printed dimension is true.
  const r = await runBatch([{ name: "d.pdf", bytes: await pdfOf([ARCH_D]) }], CTX_FREE_OP());
  const out = await PDFDocument.load(r.files[0].bytes);
  const p = out.getPages()[0];
  assert.deepEqual([+p.getWidth().toFixed(2), +p.getHeight().toFixed(2)], [2592, 1728]);
});

test("⚠⚠ ONE bad file does not stop the other thirty-nine", async () => {
  // The rule the whole batch runner is built on (ROADMAP:267). A print batch
  // that stops at the first unreadable drawing leaves the rest unprinted with
  // nothing said about them.
  const good = await pdfOf([{ w: 612, h: 792 }]);
  const r = await runBatch(
    [
      { name: "ok-1.pdf", bytes: good },
      { name: "broken.pdf", bytes: new Uint8Array([1, 2, 3, 4]) },
      { name: "ok-2.pdf", bytes: good },
    ],
    CTX_FREE_OP(),
  );
  assert.equal(r.files.length, 2, "both good files still composed");
  const bad = r.results.find((x) => x.input === "broken.pdf")!;
  assert.ok(bad.error, "the bad file is REPORTED, not dropped");
  assert.deepEqual(r.results.map((x) => x.input), ["ok-1.pdf", "broken.pdf", "ok-2.pdf"]);
});

test("⚠ a range matching no page fails THAT file only, with the composer's own words", async () => {
  const r = await runBatch(
    [
      { name: "two.pdf", bytes: await pdfOf([{ w: 612, h: 792 }, { w: 612, h: 792 }]) },
      { name: "ten.pdf", bytes: await pdfOf(Array.from({ length: 10 }, () => ({ w: 612, h: 792 }))) },
    ],
    CTX_FREE_OP({ pages: { ranges: "5-" } }),
  );
  const two = r.results.find((x) => x.input === "two.pdf")!;
  const ten = r.results.find((x) => x.input === "ten.pdf")!;
  assert.match(two.error!, /matches no page/, "the 2-page file has no page 5");
  assert.equal(ten.error, undefined, "the 10-page file does");
  assert.equal(r.files.length, 1);
});

test("⚠ the REAL Revu fixture batches — synthetic pages prove less (§0.4)", { skip: NO_BB }, async () => {
  // BB_test.pdf is contentless on all four pages, which pdf-lib refuses to
  // embed; `compose.ts` patches that, and this is the check that it holds
  // through the batch path too.
  const bytes = new Uint8Array(readFileSync(BB_TEST));
  const r = await runBatch([{ name: "BB_test.pdf", bytes }], CTX_FREE_OP());
  assert.equal(r.results[0].error, undefined, r.results[0].error ?? "");
  assert.match(r.results[0].note!, /4 sheet\(s\)/);
});

test("the op describes itself for the confirmation line", () => {
  assert.equal(describeOp(CTX_FREE_OP()), "Compose a print-ready PDF (1:1)");
  assert.equal(
    describeOp(CTX_FREE_OP({ scaling: { mode: "fit", media: LETTER } })),
    "Compose a print-ready PDF (fit to Letter)",
  );
  assert.equal(
    describeOp(CTX_FREE_OP({ scaling: { mode: "tile", media: LETTER, overlapPt: 18, marks: true } })),
    "Compose a print-ready PDF (tiled onto Letter)",
  );
});
