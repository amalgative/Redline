import test from "node:test";
import assert from "node:assert/strict";
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from "pdf-lib";
import { applyRedactions } from "./applyRedactions.ts";

function getPageImageStream(doc: PDFDocument, pageIndex: number, name = "Im0"): PDFRawStream {
  const xo = doc.getPage(pageIndex).node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict);
  assert.ok(xo, "expected /XObject resource dict");
  const entry = xo.get(PDFName.of(name));
  const resolved = entry instanceof PDFRef ? doc.context.lookup(entry) : entry;
  assert.ok(resolved instanceof PDFRawStream, `expected PDFRawStream for /${name}`);
  return resolved;
}

test("full-page uncompressed RGB scan masks only covered pixels and preserves outside pixels", async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const w = 10;
  const h = 10;
  const raw = new Uint8Array(w * h * 3).fill(200);
  const imRef = ctx.register(
    PDFRawStream.of(
      ctx.obj({
        Type: PDFName.of("XObject"),
        Subtype: PDFName.of("Image"),
        Width: w,
        Height: h,
        ColorSpace: PDFName.of("DeviceRGB"),
        BitsPerComponent: 8,
      }) as never,
      raw,
    ),
  );

  const page = doc.addPage([100, 100]);
  page.node.set(PDFName.of("Resources"), ctx.obj({ XObject: ctx.obj({ Im0: imRef }) }));
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.flateStream("q 100 0 0 100 0 0 cm /Im0 Do Q")));

  const before = await doc.save({ useObjectStreams: false });
  /* Mark bottom-left quadrant (x: 0..20, y: 0..20 -> cols 0..1, rows 8..9). */
  const res = await applyRedactions(before, [{ page: 0, x: 0, y: 0, width: 20, height: 20 }]);
  assert.equal(res.pagesApplied, 1);
  assert.equal(res.pagesRefused, 0);
  assert.equal(res.imagesMasked, 1);
  assert.equal(res.pages[0]!.counts?.imagesDropped, 0);

  const afterDoc = await PDFDocument.load(res.bytes, { updateMetadata: false });
  const masked = getPageImageStream(afterDoc, 0, "Im0");
  const px = decodePDFRawStream(masked).decode();
  assert.equal(px.length, w * h * 3);

  /* Covered pixel at bottom-left row=9, col=0 is zeroed. */
  const covIdx = (9 * w + 0) * 3;
  assert.deepEqual([px[covIdx], px[covIdx + 1], px[covIdx + 2]], [0, 0, 0]);

  /* Uncovered pixel at top-right row=0, col=9 keeps original RGB (200). */
  const keepIdx = (0 * w + 9) * 3;
  assert.deepEqual([px[keepIdx], px[keepIdx + 1], px[keepIdx + 2]], [200, 200, 200]);
});

test("full-page FlateDecode Grayscale scan masks covered region while keeping rest intact", async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const w = 10;
  const h = 10;
  const gray = new Uint8Array(w * h).fill(180);
  const imRef = ctx.register(
    ctx.flateStream(gray, {
      Type: PDFName.of("XObject"),
      Subtype: PDFName.of("Image"),
      Width: w,
      Height: h,
      ColorSpace: PDFName.of("DeviceGray"),
      BitsPerComponent: 8,
    }),
  );

  const page = doc.addPage([100, 100]);
  page.node.set(PDFName.of("Resources"), ctx.obj({ XObject: ctx.obj({ Im0: imRef }) }));
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.flateStream("q 100 0 0 100 0 0 cm /Im0 Do Q")));

  const before = await doc.save({ useObjectStreams: false });
  /* Mark top-left corner in canonical page space: y: 80..100 -> rows 0..1, cols 0..1. */
  const res = await applyRedactions(before, [{ page: 0, x: 0, y: 80, width: 20, height: 20 }]);
  assert.equal(res.imagesMasked, 1);

  const afterDoc = await PDFDocument.load(res.bytes, { updateMetadata: false });
  const px = decodePDFRawStream(getPageImageStream(afterDoc, 0, "Im0")).decode();
  assert.equal(px[0 * w + 0], 0);
  assert.equal(px[9 * w + 9], 180);
});

test("full-page DCTDecode JPEG scan uses decodeRasterImage, removes original DCT bytes, and masks covered area", async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const fakeJpeg = new TextEncoder().encode("JFIF-CANARY-ORIGINAL-BYTES-DO-NOT-LEAK");
  const imRef = ctx.register(
    PDFRawStream.of(
      ctx.obj({
        Type: PDFName.of("XObject"),
        Subtype: PDFName.of("Image"),
        Width: 4,
        Height: 4,
        ColorSpace: PDFName.of("DeviceRGB"),
        BitsPerComponent: 8,
        Filter: PDFName.of("DCTDecode"),
      }) as never,
      fakeJpeg,
    ),
  );

  const page = doc.addPage([100, 100]);
  page.node.set(PDFName.of("Resources"), ctx.obj({ XObject: ctx.obj({ Im0: imRef }) }));
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.flateStream("q 100 0 0 100 0 0 cm /Im0 Do Q")));

  const before = await doc.save({ useObjectStreams: false });
  assert.ok(Buffer.from(before).includes("JFIF-CANARY-ORIGINAL-BYTES-DO-NOT-LEAK"));

  const res = await applyRedactions(before, [{ page: 0, x: 0, y: 0, width: 50, height: 50 }], {
    decodeRasterImage: async () => {
      const rgba = new Uint8Array(4 * 4 * 4);
      for (let i = 0; i < 16; i++) {
        rgba[i * 4] = 210;
        rgba[i * 4 + 1] = 150;
        rgba[i * 4 + 2] = 90;
        rgba[i * 4 + 3] = 255;
      }
      return { width: 4, height: 4, rgba };
    },
  });

  assert.equal(res.imagesMasked, 1);
  assert.equal(Buffer.from(res.bytes).includes("JFIF-CANARY-ORIGINAL-BYTES-DO-NOT-LEAK"), false);
  const afterDoc = await PDFDocument.load(res.bytes, { updateMetadata: false });
  const px = decodePDFRawStream(getPageImageStream(afterDoc, 0, "Im0")).decode();
  /* Bottom-left row=3, col=0 is zeroed; top-right row=0, col=3 keeps decoded color. */
  assert.deepEqual([px[(3 * 4 + 0) * 3], px[(3 * 4 + 0) * 3 + 1], px[(3 * 4 + 0) * 3 + 2]], [0, 0, 0]);
  assert.deepEqual([px[(0 * 4 + 3) * 3], px[(0 * 4 + 3) * 3 + 1], px[(0 * 4 + 3) * 3 + 2]], [210, 150, 90]);
});

test("shared full-page scan across two pages clones page 0 copy and leaves page 1 unmasked", async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const pxBefore = new Uint8Array(4 * 4 * 3).fill(220);
  const imRef = ctx.register(
    PDFRawStream.of(
      ctx.obj({
        Type: PDFName.of("XObject"),
        Subtype: PDFName.of("Image"),
        Width: 4,
        Height: 4,
        ColorSpace: PDFName.of("DeviceRGB"),
        BitsPerComponent: 8,
      }) as never,
      pxBefore,
    ),
  );

  for (let i = 0; i < 2; i++) {
    const p = doc.addPage([100, 100]);
    p.node.set(PDFName.of("Resources"), ctx.obj({ XObject: ctx.obj({ Im0: imRef }) }));
    p.node.set(PDFName.of("Contents"), ctx.register(ctx.flateStream("q 100 0 0 100 0 0 cm /Im0 Do Q")));
  }

  const before = await doc.save({ useObjectStreams: false });
  const res = await applyRedactions(before, [{ page: 0, x: 0, y: 0, width: 50, height: 50 }]);
  assert.equal(res.imagesMasked, 1);

  const afterDoc = await PDFDocument.load(res.bytes, { updateMetadata: false });
  const p0px = decodePDFRawStream(getPageImageStream(afterDoc, 0, "AmedImg0")).decode();
  const p1px = decodePDFRawStream(getPageImageStream(afterDoc, 1, "Im0")).decode();

  assert.equal(p0px[(3 * 4 + 0) * 3], 0);
  assert.equal(p1px[(3 * 4 + 0) * 3], 220, "untouched page 1 must retain original unmasked pixels");
});

test("small inset image (<50% of page) defaults to whole-image drop", async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const imRef = ctx.register(
    PDFRawStream.of(
      ctx.obj({
        Type: PDFName.of("XObject"),
        Subtype: PDFName.of("Image"),
        Width: 4,
        Height: 4,
        ColorSpace: PDFName.of("DeviceRGB"),
        BitsPerComponent: 8,
      }) as never,
      new Uint8Array(4 * 4 * 3).fill(150),
    ),
  );

  const page = doc.addPage([200, 200]);
  page.node.set(PDFName.of("Resources"), ctx.obj({ XObject: ctx.obj({ Im0: imRef }) }));
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.flateStream("q 40 0 0 40 20 20 cm /Im0 Do Q")));

  const before = await doc.save({ useObjectStreams: false });
  const res = await applyRedactions(before, [{ page: 0, x: 25, y: 25, width: 10, height: 10 }]);
  assert.equal(res.imagesMasked, 0);
  assert.equal(res.pages[0]!.counts?.imagesDropped, 1);
});
