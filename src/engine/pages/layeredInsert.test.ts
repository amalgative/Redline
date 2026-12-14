import test from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { insertLayeredPages } from "./layeredInsert.ts";

async function makePdf(pages: [number, number][]): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  for (const [w, h] of pages) {
    const p = doc.addPage([w, h]);
    p.drawText("Sheet content", { x: 40, y: h - 60, size: 12 });
  }
  const bytes = await doc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

test("insertLayeredPages creates an OCG in /OCProperties and tags embedded form XObjects with /OC", async () => {
  const base = await makePdf([[612, 792]]);
  const layer = await makePdf([[612, 792]]);

  const res = await insertLayeredPages(base, layer, { layerName: "Electrical Rev 2" });
  assert.equal(res.overlaidPages, 1);
  assert.equal(res.layerName, "Electrical Rev 2");

  const doc = await PDFDocument.load(res.bytes, { updateMetadata: false });
  assert.equal(doc.getPageCount(), 1);
  const props = doc.catalog.lookupMaybe(PDFName.of("OCProperties"), PDFDict);
  assert.ok(props, "catalog must carry /OCProperties");
  const ocgs = props.lookupMaybe(PDFName.of("OCGs"), PDFArray);
  assert.equal(ocgs?.size(), 1);
  const d = props.lookupMaybe(PDFName.of("D"), PDFDict);
  assert.equal(d?.lookupMaybe(PDFName.of("Order"), PDFArray)?.size(), 1);
  assert.equal(d?.lookupMaybe(PDFName.of("ON"), PDFArray)?.size(), 1);

  const pageRes = doc.getPage(0).node.lookupMaybe(PDFName.of("Resources"), PDFDict);
  const xobjs = pageRes?.lookupMaybe(PDFName.of("XObject"), PDFDict);
  assert.ok(xobjs && xobjs.entries().length >= 1, "embedded page XObject should exist");
  const hasOc = xobjs.entries().some(([, val]) => {
    const obj = doc.context.lookup(val);
    return obj && "dict" in obj && (obj as { dict: PDFDict }).dict.has(PDFName.of("OC"));
  });
  assert.ok(hasOc, "embedded XObject must carry /OC reference");
});

test("insertLayeredPages preserves existing OCG layers and expands shorter base documents", async () => {
  const base = await makePdf([[612, 792]]);
  const firstLayer = await makePdf([[612, 792]]);
  const secondLayer = await makePdf([
    [612, 792],
    [800, 600],
  ]);

  const step1 = await insertLayeredPages(base, firstLayer, { layerName: "Structural" });
  const step1Ab = step1.bytes.buffer.slice(step1.bytes.byteOffset, step1.bytes.byteOffset + step1.bytes.byteLength) as ArrayBuffer;
  const step2 = await insertLayeredPages(step1Ab, secondLayer, { layerName: "Mechanical" });

  assert.equal(step2.overlaidPages, 2);
  const doc = await PDFDocument.load(step2.bytes, { updateMetadata: false });
  assert.equal(doc.getPageCount(), 2);
  const props = doc.catalog.lookupMaybe(PDFName.of("OCProperties"), PDFDict);
  assert.equal(props?.lookupMaybe(PDFName.of("OCGs"), PDFArray)?.size(), 2);
  const d = props?.lookupMaybe(PDFName.of("D"), PDFDict);
  assert.equal(d?.lookupMaybe(PDFName.of("Order"), PDFArray)?.size(), 2);
  assert.equal(d?.lookupMaybe(PDFName.of("ON"), PDFArray)?.size(), 2);
});
