import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { readDraftPlotPdfMeta } from "../interop/draftPdfMeta.ts";
import { SAMPLE_DRAWING_NAME, buildSampleDrawingPdf } from "./sampleDrawing.ts";

test("buildSampleDrawingPdf generates a calibrated 2-sheet PDF with markups, spaces, and Draft metadata", async () => {
  assert.ok(SAMPLE_DRAWING_NAME.endsWith(".pdf"));
  const buf = await buildSampleDrawingPdf();
  const u8 = new Uint8Array(buf);
  const header = new TextDecoder().decode(u8.slice(0, 8));
  assert.match(header, /^%PDF-1\./);

  const pdf = await PDFDocument.load(u8);
  assert.equal(pdf.getPageCount(), 2);

  const meta = await readDraftPlotPdfMeta(u8);
  assert.ok(meta, "sample PDF should carry readable amalgative:draft-meta=v1 calibration");
  assert.equal(meta.sheets.length, 2);
  assert.equal(meta.sheets[0]?.name, "A-101 Level 1 Floor Plan");
  assert.equal(meta.sheets[1]?.name, "M-101 Level 1 Mechanical Plan");
});
