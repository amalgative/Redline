import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";
import { regionsToClouds } from "./compareMarkups";
import {
  buildChangeLogEntries,
  buildChangeLogPdf,
  exportChangeLogCsv,
  exportChangeLogMarkdown,
} from "./changeLogExport";

test("regionsToClouds stamps revisionTag and sequential delta IDs and exports CSV/MD/PDF", async () => {
  const res = regionsToClouds(
    [
      { x: 20, y: 30, width: 100, height: 60, added: 50, removed: 0, kind: "added" },
      { x: 200, y: 120, width: 80, height: 40, added: 10, removed: 10, kind: "changed" },
    ],
    {
      page: 0,
      widthPts: 612,
      heightPts: 792,
      scale: 1,
      layerId: null,
      author: "QA",
      createdAt: 1000,
      revisionTag: "ASI-02",
      startIndex: 1,
    },
  );
  assert.equal(res.clouds.length, 2);
  assert.equal(res.clouds[0]!.custom?.Revision, "ASI-02");
  assert.equal(res.clouds[0]!.custom?.Delta, "Δ1");
  assert.equal(res.clouds[1]!.custom?.Delta, "Δ2");

  const entries = buildChangeLogEntries(res.clouds, () => "A-101");
  assert.equal(entries.length, 2);
  const csv = exportChangeLogCsv(entries);
  assert.ok(csv.includes("ASI-02"));
  assert.ok(csv.includes("A-101"));
  const md = exportChangeLogMarkdown(entries, "ASI-02 Log");
  assert.ok(md.includes("# ASI-02 Log"));
  assert.ok(md.includes("Δ1"));

  const pdfBytes = await buildChangeLogPdf(entries, { title: "ASI-02 Log", revisionTag: "ASI-02" });
  const loaded = await PDFDocument.load(pdfBytes);
  assert.equal(loaded.getPageCount(), 1);
});
