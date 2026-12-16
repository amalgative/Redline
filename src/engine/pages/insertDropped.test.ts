import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { prepareDroppedPages } from "./insertDropped.ts";

// Valid 1x1 transparent PNG
const ONE_PX_PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

test("prepareDroppedPages converts mixed PDFs, images, and text in order while skipping unsupported files", async () => {
  const samplePdf = await PDFDocument.create();
  samplePdf.addPage([200, 200]);
  samplePdf.addPage([200, 200]);
  const pdfBytes = await samplePdf.save();

  const res = await prepareDroppedPages([
    { name: "two-pages.pdf", bytes: pdfBytes },
    { name: "photo.png", bytes: ONE_PX_PNG },
    { name: "notes.txt", bytes: new TextEncoder().encode("Site observation #1") },
    { name: "project.amed", bytes: new Uint8Array([1, 2, 3]) },
    { name: "unknown.bin", bytes: new Uint8Array([4, 5, 6]) },
  ]);

  assert.equal(res.chunks.length, 2, "expected one PDF chunk plus one combined converted chunk");
  assert.equal(res.chunks[0]?.pageCount, 2);
  assert.equal(res.chunks[1]?.pageCount, 2);
  assert.equal(res.totalPages, 4);
  assert.equal(res.acceptedFiles, 3);
  assert.deepEqual(res.skipped, ["project.amed", "unknown.bin"]);

  const loaded = await PDFDocument.load(res.chunks[1]!.bytes);
  assert.equal(loaded.getPageCount(), 2);
});
