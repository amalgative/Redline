import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { runBatchOcr } from "./batchOcr.ts";

async function blankPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return await doc.save();
}

async function textPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("This PDF sheet already contains plenty of selectable vector text content.", { x: 50, y: 700, font });
  return await doc.save();
}

test("runBatchOcr embeds text on scanned PDFs, skips already-text PDFs, and isolates corrupt files", async () => {
  const scanned = await blankPdf();
  const alreadyText = await textPdf();
  const progress: string[] = [];

  const res = await runBatchOcr(
    [
      { name: "scan.pdf", bytes: scanned },
      { name: "vector.pdf", bytes: alreadyText },
      { name: "corrupt.pdf", bytes: Uint8Array.of(1, 2, 3) },
    ],
    { lang: "eng", dpi: 150, deskew: false },
    {
      loadDoc: async (ab) => {
        if (ab.byteLength < 20) throw new Error("not a valid PDF");
        const isText = ab.byteLength === alreadyText.byteLength;
        return {
          pageCount: 1,
          pageSize: () => ({ width: 612, height: 792 }),
          existingText: async () =>
            isText ? "This PDF sheet already contains plenty of selectable vector text content." : "",
          raster: async () => "data:image/png;base64,iVBORw0KGgo=",
          destroy: () => {},
        };
      },
      recognise: async () => ({
        language: "eng",
        dpi: 150,
        pageRotation: 0,
        imageDimensions: { width: 1275, height: 1650 },
        lines: [
          {
            bounds: { left: 100, top: 100, width: 120, height: 24 },
            words: [
              {
                text: "FOUNDATION",
                confidence: 92,
                bounds: { left: 100, top: 100, width: 120, height: 24 },
              },
            ],
          },
        ],
      }),
    },
    (i, _t, name) => progress.push(`${i}:${name}`),
  );

  assert.deepEqual(progress, [
    "0:scan.pdf",
    "0:scan.pdf (p.1/1)",
    "0:scan.pdf (p.1/1)",
    "1:vector.pdf",
    "1:vector.pdf (p.1/1)",
    "1:vector.pdf (p.1/1)",
    "2:corrupt.pdf",
  ]);
  assert.equal(res.files.length, 1);
  assert.equal(res.files[0].name, "scan.pdf");
  assert.equal(res.results.length, 3);
  assert.deepEqual(res.results[0].outputs, ["scan.pdf"]);
  assert.deepEqual(res.results[1].outputs, []);
  assert.match(res.results[1].note ?? "", /already has \d+ characters/i);
  assert.match(res.results[2].error ?? "", /not a valid PDF/);
});
