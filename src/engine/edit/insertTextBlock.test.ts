import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { insertTextBlockIntoPage } from "./insertTextBlock.ts";

test("insertTextBlockIntoPage writes a styled text block and preserves page count", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const initial = await doc.save();

  const updated = await insertTextBlockIntoPage(initial, {
    page: 0,
    xPt: 72,
    yPt: 700,
    text: "VERIFY FIELD DIMENSION\nLINE 2",
    fontSize: 14,
    colorHex: "#cc2200",
    fontFamily: "helvetica",
  });
  assert.ok(updated.byteLength > initial.byteLength);
  const reloaded = await PDFDocument.load(updated);
  assert.equal(reloaded.getPageCount(), 1);
});
