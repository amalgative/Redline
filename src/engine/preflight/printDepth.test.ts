import test from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFBool, PDFDict, PDFDocument, PDFName, PDFNumber } from "pdf-lib";
import { applyPageBoxes, inspectPageBoxes, stripOverprintFlags } from "./fixups.ts";

function exactBuf(u8: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(u8.byteLength);
  copy.set(u8);
  return copy.buffer;
}

test("inspectPageBoxes detects /Separation spot inks and /ExtGState overprint flags, and strips them", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const res = doc.context.obj({});
  const cs = doc.context.obj({});
  const sepArr = PDFArray.withContext(doc.context);
  sepArr.push(PDFName.of("Separation"));
  sepArr.push(PDFName.of("RedlineSpot185"));
  sepArr.push(PDFName.of("DeviceCMYK"));
  cs.set(PDFName.of("CS0"), sepArr);
  res.set(PDFName.of("ColorSpace"), cs);

  const ext = doc.context.obj({});
  const gs = PDFDict.withContext(doc.context);
  gs.set(PDFName.of("OP"), PDFBool.True);
  gs.set(PDFName.of("op"), PDFBool.True);
  gs.set(PDFName.of("OPM"), PDFNumber.of(1));
  ext.set(PDFName.of("GS0"), gs);
  res.set(PDFName.of("ExtGState"), ext);
  page.node.set(PDFName.of("Resources"), res);

  const bytes = await doc.save();
  const report = await inspectPageBoxes(exactBuf(bytes), 0);
  assert.equal(report.spotInks.length, 1);
  assert.equal(report.spotInks[0]?.name, "RedlineSpot185");
  assert.equal(report.spotInks[0]?.alternate, "DeviceCMYK");
  assert.equal(report.overprint.strokeOverprint, true);
  assert.equal(report.overprint.fillOverprint, true);
  assert.equal(report.overprint.overprintMode, 1);

  const stripped = await stripOverprintFlags(exactBuf(bytes));
  assert.equal(stripped.cleared, 1);
  const after = await inspectPageBoxes(exactBuf(stripped.bytes), 0);
  assert.equal(after.overprint.strokeOverprint, false);
  assert.equal(after.overprint.fillOverprint, false);
});

test("applyPageBoxes writes custom BleedBox and TrimBox across all pages", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  doc.addPage([612, 792]);
  const bytes = await doc.save();

  const updated = await applyPageBoxes(exactBuf(bytes), {
    pageIndex: 0,
    allPages: true,
    bleedInsetPt: 9,
    trimInsetPt: 18,
  });
  const p2 = await inspectPageBoxes(exactBuf(updated), 1);
  assert.deepEqual(p2.bleedBox, [9, 9, 603, 783]);
  assert.deepEqual(p2.trimBox, [18, 18, 594, 774]);
});
