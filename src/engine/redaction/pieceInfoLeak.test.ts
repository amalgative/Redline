import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";
import { applyRedactions } from "./applyRedactions.ts";

const PAGE_CANARY = "PIECEINFO-PAGE-SECRET-9988";
const CAT_CANARY = "PIECEINFO-CATALOG-SECRET-7766";
const SHARED_CANARY = "PIECEINFO-SHARED-SURVIVES-5544";

test("applyRedactions strips /PieceInfo from redacted page and document catalog", async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const page = doc.addPage([200, 200]);
  page.node.set(PDFName.of("Contents"), ctx.register(ctx.flateStream("10 10 50 50 re f")));

  const pagePieceRef = ctx.register(ctx.obj({ AppData: ctx.obj({ Private: PDFString.of(PAGE_CANARY) }) }));
  page.node.set(PDFName.of("PieceInfo"), pagePieceRef);

  const catPieceRef = ctx.register(ctx.obj({ AppData: ctx.obj({ Private: PDFString.of(CAT_CANARY) }) }));
  doc.catalog.set(PDFName.of("PieceInfo"), catPieceRef);

  const before = await doc.save({ useObjectStreams: false });
  assert.ok(Buffer.from(before).includes(PAGE_CANARY));
  assert.ok(Buffer.from(before).includes(CAT_CANARY));

  const res = await applyRedactions(before, [{ page: 0, x: 5, y: 5, width: 20, height: 20 }]);
  assert.equal(res.pagesApplied, 1);
  assert.equal(res.pieceInfoStripped, 2);
  assert.equal(Buffer.from(res.bytes).includes(PAGE_CANARY), false, "page PieceInfo payload leaked");
  assert.equal(Buffer.from(res.bytes).includes(CAT_CANARY), false, "catalog PieceInfo payload leaked");
});

test("shared /PieceInfo object is unlinked from redacted page but survives if an untouched page references it", async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const p0 = doc.addPage([200, 200]);
  const p1 = doc.addPage([200, 200]);
  p0.node.set(PDFName.of("Contents"), ctx.register(ctx.flateStream("10 10 40 40 re f")));
  p1.node.set(PDFName.of("Contents"), ctx.register(ctx.flateStream("10 10 40 40 re f")));

  const sharedPiece = ctx.register(ctx.obj({ Data: PDFString.of(SHARED_CANARY) }));
  p0.node.set(PDFName.of("PieceInfo"), sharedPiece);
  p1.node.set(PDFName.of("PieceInfo"), sharedPiece);

  const before = await doc.save({ useObjectStreams: false });
  const res = await applyRedactions(before, [{ page: 0, x: 5, y: 5, width: 20, height: 20 }]);
  assert.equal(res.pagesApplied, 1);
  assert.equal(res.pieceInfoStripped, 1);

  const afterDoc = await PDFDocument.load(res.bytes, { updateMetadata: false });
  assert.equal(afterDoc.getPage(0).node.get(PDFName.of("PieceInfo")), undefined);
  assert.ok(afterDoc.getPage(1).node.get(PDFName.of("PieceInfo")) !== undefined);
  assert.equal(Buffer.from(res.bytes).includes(SHARED_CANARY), true, "untouched page PieceInfo must survive");
});
