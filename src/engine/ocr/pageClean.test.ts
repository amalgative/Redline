import test from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName, StandardFonts, degrees, rgb } from "pdf-lib";
import { encodePng, scanToPdf } from "../scan/scanToPdf";
import { appendTextLayer } from "./textLayer";
import { addFormField } from "../forms/formWrite";
import { classifyPageRasterSafety, describePageClean, replacePageRasters } from "./pageClean";
import type { Bitmap } from "./deskew";

function makeBitmap(w = 40, h = 30, shade = 240): Bitmap {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = shade;
    data[i + 1] = shade;
    data[i + 2] = shade;
    data[i + 3] = 255;
  }
  return { width: w, height: h, data };
}

test("classifyPageRasterSafety allows pure raster pages from scanToPdf", async () => {
  const { bytes } = await scanToPdf([{ image: makeBitmap(120, 90), dpi: 150 }]);
  const res = await classifyPageRasterSafety(bytes, 0);
  assert.deepEqual(res, { safe: true, hasInvisibleOcr: false });
});

test("classifyPageRasterSafety allows scanned pages carrying an invisible 3 Tr OCR text layer", async () => {
  const { bytes } = await scanToPdf([{ image: makeBitmap(120, 90), dpi: 150 }]);
  const ocr = await appendTextLayer(
    bytes,
    new Map([
      [
        0,
        {
          language: "eng",
          dpi: 150,
          pageRotation: 0,
          imageDimensions: { width: 120, height: 90 },
          lines: [
            {
              bounds: { left: 10, top: 10, width: 40, height: 12 },
              words: [{ text: "A-101", confidence: 95, bounds: { left: 10, top: 10, width: 40, height: 12 } }],
            },
          ],
        },
      ],
    ]),
  );
  const res = await classifyPageRasterSafety(ocr.bytes, 0);
  assert.deepEqual(res, { safe: true, hasInvisibleOcr: true });
});

test("classifyPageRasterSafety refuses vector drawings, visible text, and blank pages", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  // Page 0: blank
  doc.addPage([200, 200]);

  // Page 1: vector shape
  const vecPage = doc.addPage([200, 200]);
  vecPage.drawRectangle({ x: 20, y: 20, width: 50, height: 50, borderColor: rgb(0, 0, 0), borderWidth: 1 });

  // Page 2: visible text + image
  const txtPage = doc.addPage([200, 200]);
  const png = await encodePng(makeBitmap(20, 20));
  const img = await doc.embedPng(png);
  txtPage.drawImage(img, { x: 0, y: 0, width: 200, height: 200 });
  txtPage.drawText("Drawing Note", { x: 10, y: 10, size: 12, font });

  const bytes = await doc.save();

  const blank = await classifyPageRasterSafety(bytes, 0);
  assert.equal(blank.safe, false);
  assert.match(blank.reason, /no scanned image/i);

  const vec = await classifyPageRasterSafety(bytes, 1);
  assert.equal(vec.safe, false);
  assert.match(vec.reason, /vector drawings/i);

  const txt = await classifyPageRasterSafety(bytes, 2);
  assert.equal(txt.safe, false);
  assert.match(txt.reason, /selectable vector text/i);
});

test("replacePageRasters replaces safe rotated/cropped pages while preserving geometry, annotations, and refusing vectors", async () => {
  const doc = await PDFDocument.create();
  const img = await doc.embedPng(await encodePng(makeBitmap(80, 60, 220)));

  // Page 0: scanned page with non-zero CropBox and /Rotate 90
  const p0 = doc.addPage([400, 300]);
  p0.setCropBox(10, 20, 300, 200);
  p0.setRotation(degrees(90));
  p0.drawImage(img, { x: 10, y: 20, width: 300, height: 200 });

  // Page 1: vector drawing
  const p1 = doc.addPage([400, 300]);
  p1.drawLine({ start: { x: 0, y: 0 }, end: { x: 100, y: 100 }, thickness: 2 });

  const withField = await addFormField((await doc.save()).buffer as ArrayBuffer, {
    type: "text",
    page: 0,
    x: 10,
    y: 10,
    width: 80,
    height: 20,
    name: "KeepMe",
  });

  const cleaned = await replacePageRasters(withField.bytes, [
    { page: 0, bitmap: makeBitmap(80, 60, 200), angle: 1.4, despeckled: true },
    { page: 1, bitmap: makeBitmap(80, 60, 200), angle: 2.0, despeckled: false },
  ]);

  assert.equal(cleaned.applied.length, 1);
  assert.equal(cleaned.applied[0]?.page, 0);
  assert.equal(cleaned.skipped.length, 1);
  assert.equal(cleaned.skipped[0]?.page, 1);
  assert.match(cleaned.skipped[0]!.reason, /vector drawings/i);

  const reloaded = await PDFDocument.load(cleaned.bytes);
  const rp0 = reloaded.getPages()[0]!;
  assert.equal(rp0.getRotation().angle, 90);
  assert.deepEqual(rp0.getCropBox(), { x: 10, y: 20, width: 300, height: 200 });
  assert.ok(rp0.node.get(PDFName.of("Annots")), "page annotations must survive raster replacement");
  assert.equal((await classifyPageRasterSafety(cleaned.bytes, 0)).safe, true);
});

test("describePageClean produces accurate singular/plural notices", () => {
  assert.match(
    describePageClean({
      applied: [{ page: 0, angle: 1.2, despeckled: false, clearedOcrLayer: true }],
      skipped: [],
    }),
    /^1 scanned page straightened\. Previous OCR text/,
  );
  assert.match(
    describePageClean({
      applied: [
        { page: 0, angle: 1.2, despeckled: true, clearedOcrLayer: false },
        { page: 2, angle: -0.9, despeckled: true, clearedOcrLayer: false },
      ],
      skipped: [{ page: 1, reason: "Page 2 contains vector drawings." }],
    }),
    /^2 scanned pages straightened and despeckled\. 1 page skipped:/,
  );
  assert.match(
    describePageClean({ applied: [], skipped: [{ page: 0, reason: "Page 1 contains vector drawings." }] }),
    /^No scanned pages were changed\. 1 page skipped:/,
  );
});

test("replacePageRasters refuses signed PDFs", async () => {
  const { bytes } = await scanToPdf([{ image: makeBitmap(40, 40), dpi: 150 }]);
  const r = await addFormField(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, {
    type: "signature",
    page: 0,
    x: 10,
    y: 10,
    width: 80,
    height: 30,
  });
  const doc = await PDFDocument.load(r.bytes);
  const annots = doc.getPage(0).node.lookup(PDFName.of("Annots")) as PDFArray;
  const widget = annots.lookup(0) as PDFDict;
  widget.set(
    PDFName.of("V"),
    doc.context.obj({ Type: "Sig", SubFilter: "adbe.pkcs7.detached", ByteRange: [0, 100, 200, 300] }),
  );
  const signed = await doc.save();
  await assert.rejects(
    () => replacePageRasters(signed, [{ page: 0, bitmap: makeBitmap(40, 40), angle: 1.1, despeckled: false }]),
    /signed/i,
  );
});
