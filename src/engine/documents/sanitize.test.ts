import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName } from "pdf-lib";
import { analyzeForSanitize, DEFAULT_SANITIZE_OPTIONS, sanitizePdf } from "./sanitize.ts";

async function buildRichPdf(): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);

  // Info metadata + XMP
  doc.setTitle("Confidential Bid");
  doc.setAuthor("Alice Engineer");
  const xmp = doc.context.flateStream("<?xpacket begin=''?><x:xmpmeta>SECRET-XMP</x:xmpmeta>");
  doc.catalog.set(PDFName.of("Metadata"), doc.context.register(xmp));

  // Page PieceInfo & Thumb
  const piece = doc.context.obj({ App: doc.context.obj({ SecretTag: "INTERNAL_PIECE" }) });
  page.node.set(PDFName.of("PieceInfo"), doc.context.register(piece));
  const thumb = doc.context.flateStream("FAKE-THUMB-DATA");
  page.node.set(PDFName.of("Thumb"), doc.context.register(thumb));

  // Document OpenAction JS
  const jsAction = doc.context.obj({ S: PDFName.of("JavaScript"), JS: "app.alert('SECRET_JS');" });
  doc.catalog.set(PDFName.of("OpenAction"), doc.context.register(jsAction));

  // Embedded file
  await doc.attach(new TextEncoder().encode("ATTACHMENT_SECRET"), "secret.txt", {
    mimeType: "text/plain",
  });

  // Annotations: /Text comment + /Link
  const textAnnot = doc.context.register(
    doc.context.obj({
      Type: PDFName.of("Annot"),
      Subtype: PDFName.of("Text"),
      Rect: [10, 10, 30, 30],
      Contents: "Review note",
    }),
  );
  const linkAnnot = doc.context.register(
    doc.context.obj({
      Type: PDFName.of("Annot"),
      Subtype: PDFName.of("Link"),
      Rect: [50, 50, 120, 70],
      A: doc.context.obj({ S: PDFName.of("URI"), URI: "https://amalgative.com" }),
    }),
  );
  page.node.set(PDFName.of("Annots"), doc.context.obj([textAnnot, linkAnnot]));

  // Hidden OCG layer
  const visibleOcg = doc.context.register(doc.context.obj({ Type: PDFName.of("OCG"), Name: "Walls" }));
  const hiddenOcg = doc.context.register(doc.context.obj({ Type: PDFName.of("OCG"), Name: "HiddenMarkups" }));
  doc.catalog.set(
    PDFName.of("OCProperties"),
    doc.context.obj({
      OCGs: [visibleOcg, hiddenOcg],
      D: { ON: [visibleOcg], OFF: [hiddenOcg], Order: [visibleOcg, hiddenOcg] },
    }),
  );

  // Filled form field
  const form = doc.getForm();
  const field = form.createTextField("Contractor");
  field.setText("Acme Corp");
  field.addToPage(page, { x: 20, y: 200, width: 140, height: 20 });

  const u8 = await doc.save({ useObjectStreams: false });
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

test("analyzeForSanitize detects metadata, pieceInfo, thumbs, attachments, JS, layers, comments, links, and form data", async () => {
  const bytes = await buildRichPdf();
  const findings = await analyzeForSanitize(bytes);
  const byId = new Map(findings.map((f) => [f.id, f]));

  assert.equal(byId.get("metadata")?.present, true);
  assert.equal(byId.get("pieceInfo")?.present, true);
  assert.equal(byId.get("thumbnails")?.present, true);
  assert.equal(byId.get("attachments")?.present, true);
  assert.equal(byId.get("javascript")?.present, true);
  assert.equal(byId.get("hiddenLayers")?.present, true);
  assert.equal(byId.get("comments")?.count, 1);
  assert.equal(byId.get("links")?.count, 1);
  assert.equal(byId.get("formData")?.count, 1);
});

test("sanitizePdf strips selected categories, sweeps payloads, and preserves unselected links", async () => {
  const bytes = await buildRichPdf();
  const res = await sanitizePdf(bytes, {
    ...DEFAULT_SANITIZE_OPTIONS,
    comments: true,
    formData: true,
    links: false,
  });

  assert.ok(res.removed.includes("metadata"));
  assert.ok(res.removed.includes("pieceInfo"));
  assert.ok(res.removed.includes("thumbnails"));
  assert.ok(res.removed.includes("attachments"));
  assert.ok(res.removed.includes("javascript"));
  assert.ok(res.removed.includes("hiddenLayers"));
  assert.ok(res.removed.includes("comments"));
  assert.ok(res.removed.includes("formData"));
  assert.ok(!res.removed.includes("links"));

  const outBuf = res.bytes.buffer.slice(res.bytes.byteOffset, res.bytes.byteOffset + res.bytes.byteLength) as ArrayBuffer;
  const after = new Map((await analyzeForSanitize(outBuf)).map((f) => [f.id, f]));
  assert.equal(after.get("metadata")?.present, false);
  assert.equal(after.get("pieceInfo")?.present, false);
  assert.equal(after.get("thumbnails")?.present, false);
  assert.equal(after.get("attachments")?.present, false);
  assert.equal(after.get("javascript")?.present, false);
  assert.equal(after.get("hiddenLayers")?.present, false);
  assert.equal(after.get("comments")?.present, false);
  assert.equal(after.get("formData")?.present, false);
  assert.equal(after.get("links")?.count, 1, "unselected /Link annotation must stay intact");

  const reloaded = await PDFDocument.load(res.bytes, { updateMetadata: false });
  assert.equal(reloaded.context.trailerInfo.Info, undefined);
});
