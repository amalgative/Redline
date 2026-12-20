import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { BUILTIN_PREFLIGHT_PROFILES } from "./profiles";
import { exportBatchPreflightCsv, exportBatchPreflightXlsx, runBatchPreflight } from "./batchPreflight";

test("runBatchPreflight summarizes multiple PDFs and exports CSV and XLSX", async () => {
  const d1 = await PDFDocument.create();
  d1.addPage([612, 792]);
  const b1 = await d1.save();

  const d2 = await PDFDocument.create();
  d2.addPage([612, 792]);
  d2.addPage([612, 792]);
  const b2 = await d2.save();

  const dash = await runBatchPreflight(
    [
      { name: "sheet-a.pdf", bytes: b1 },
      { name: "sheet-b.pdf", bytes: b2 },
    ],
    BUILTIN_PREFLIGHT_PROFILES[0]!,
  );
  assert.equal(dash.totalFiles, 2);
  assert.equal(dash.results.length, 2);
  const csv = exportBatchPreflightCsv(dash);
  assert.ok(csv.includes("sheet-a.pdf"));
  assert.ok(csv.includes("sheet-b.pdf"));
  const xlsx = exportBatchPreflightXlsx(dash);
  assert.equal(xlsx[0], 0x50);
  assert.equal(xlsx[1], 0x4b);
});
