import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, rgb } from "pdf-lib";
import { CMYK_PROFILES, convertPdfRgbToCmyk, rgbToProfileCmyk } from "./colorConversion";

test("rgbToProfileCmyk enforces TAC limits and maps black cleanly", () => {
  const black = rgbToProfileCmyk(0, 0, 0, "fogra39");
  assert.deepEqual(black, { c: 0, m: 0, y: 0, k: 1 });

  const red = rgbToProfileCmyk(1, 0, 0, "swop-v2");
  assert.equal(red.c, 0);
  assert.ok(red.m > 0.9 && red.y > 0.9);
  assert.ok((red.c + red.m + red.y + red.k) * 100 <= 280.1);

  for (const prof of CMYK_PROFILES) {
    const dark = rgbToProfileCmyk(0.08, 0.06, 0.05, prof.id);
    const tac = (dark.c + dark.m + dark.y + dark.k) * 100;
    assert.ok(tac <= prof.maxTacPct + 0.1, `TAC ${tac.toFixed(1)}% exceeded ${prof.maxTacPct}% for ${prof.id}`);
  }
});

test("convertPdfRgbToCmyk rewrites RGB fill/stroke operators in a PDF page stream", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  page.drawRectangle({
    x: 20,
    y: 20,
    width: 100,
    height: 80,
    color: rgb(0.9, 0.2, 0.1),
    borderColor: rgb(0.1, 0.4, 0.8),
    borderWidth: 2,
  });
  const srcBytes = await doc.save();

  const res = await convertPdfRgbToCmyk(srcBytes, { profile: "fogra39", remapSpotsToProcess: true });
  assert.ok(res.rgbOpsConverted >= 2, `Expected >= 2 RGB ops converted, got ${res.rgbOpsConverted}`);
  assert.ok(res.bytes.length > 0);
});
