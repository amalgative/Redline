import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  buildCombinedRevisionBinderPdf,
  buildSetRevisionMatrix,
  exportRevisionMatrixCsv,
  summarizeRevisionMatrix,
} from "./setRevisionMatrix.ts";

test("buildSetRevisionMatrix classifies added, removed, modified, and unchanged sheets", () => {
  const rows = buildSetRevisionMatrix(
    [
      { pageIndex: 0, label: "A-101 Floor Plan", fingerprint: "fp1", revision: "1" },
      { pageIndex: 1, label: "A-102 Ceiling", fingerprint: "fp2", revision: "1" },
      { pageIndex: 2, label: "S-101 Foundation", fingerprint: "fp3", revision: "1" },
    ],
    [
      { pageIndex: 0, label: "A-101 - Floor Plan", fingerprint: "fp1", revision: "1" },
      { pageIndex: 1, label: "A-102 - Ceiling", fingerprint: "fp2-new", revision: "2" },
      { pageIndex: 2, label: "M-101 - HVAC", fingerprint: "fp4", revision: "1" },
    ],
  );
  const byKey = new Map(rows.map((r) => [r.key, r]));
  assert.equal(byKey.get("A-101")?.status, "unchanged");
  assert.equal(byKey.get("A-102")?.status, "modified");
  assert.equal(byKey.get("S-101")?.status, "removed");
  assert.equal(byKey.get("M-101")?.status, "added");

  const sum = summarizeRevisionMatrix(rows);
  assert.deepEqual(sum, { total: 4, added: 1, removed: 1, modified: 1, unchanged: 1 });

  const csv = exportRevisionMatrixCsv(rows);
  assert.match(csv, /Sheet,Status,Old Page,New Page/);
  assert.match(csv, /modified/);
});

test("buildCombinedRevisionBinderPdf produces valid PDF bytes", async () => {
  const rows = buildSetRevisionMatrix(
    [{ pageIndex: 0, label: "A-101", fingerprint: "a" }],
    [{ pageIndex: 0, label: "A-101", fingerprint: "b" }],
  );
  const bytes = await buildCombinedRevisionBinderPdf({
    title: "ASI-01 Revision Matrix",
    originalName: "Bid.pdf",
    revisedName: "ASI-01.pdf",
    rows,
  });
  const pdf = await PDFDocument.load(bytes);
  assert.equal(pdf.getPageCount(), 1);
});
