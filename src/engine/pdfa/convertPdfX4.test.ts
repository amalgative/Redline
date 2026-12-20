import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName } from "pdf-lib";
import { convertToPdfX4 } from "./convertPdfX4";

test("convertToPdfX4 adds GTS_PDFX OutputIntent, TrimBox, and PDF/X-4 XMP metadata", async () => {
  const src = await PDFDocument.create();
  src.addPage([612, 792]);
  const bytes = await src.save();

  const res = await convertToPdfX4(bytes, {
    title: "Press Proof",
    trimInsetPt: 18,
    bleedInsetPt: 9,
    outputConditionIdentifier: "GRACoL2006_Coated1v2",
  });
  assert.equal(res.standard, "PDF/X-4");
  assert.equal(res.pagesUpdated, 1);

  const out = await PDFDocument.load(res.bytes);
  assert.ok(out.catalog.has(PDFName.of("OutputIntents")));
  assert.ok(out.catalog.has(PDFName.of("Metadata")));
  assert.ok(out.getPage(0).node.has(PDFName.of("TrimBox")));
  assert.ok(out.getPage(0).node.has(PDFName.of("BleedBox")));
});
