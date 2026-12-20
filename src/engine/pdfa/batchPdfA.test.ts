import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  buildBatchPdfASummaryCsv,
  buildBatchPdfASummaryPdf,
  runBatchPdfAConversion,
} from "./batchPdfA";

test("runBatchPdfAConversion converts clean PDFs and builds CSV + PDF summary reports", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const bytes = await doc.save();

  const summary = await runBatchPdfAConversion(
    [
      { name: "sheet-a1.pdf", bytes },
      { name: "broken.pdf", bytes: new Uint8Array([1, 2, 3, 4]) },
    ],
    { standard: "PDF/A-2b" },
  );

  assert.equal(summary.total, 2);
  assert.equal(summary.convertedCount, 1);
  assert.equal(summary.errorCount, 1);
  assert.equal(summary.items[0]?.status, "converted");
  assert.ok(summary.items[0]?.outputBytes && summary.items[0].outputBytes.byteLength > 0);
  assert.equal(summary.items[1]?.status, "error");

  const csv = buildBatchPdfASummaryCsv(summary);
  assert.match(csv, /File,Standard,Status,Detail/);
  assert.match(csv, /sheet-a1\.pdf,PDF\/A-2b,converted/);
  assert.match(csv, /broken\.pdf,PDF\/A-2b,error/);

  const repPdf = await buildBatchPdfASummaryPdf(summary);
  const loaded = await PDFDocument.load(repPdf);
  assert.equal(loaded.getPageCount(), 1);
});
