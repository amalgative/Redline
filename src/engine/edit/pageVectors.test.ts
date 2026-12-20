import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDict, PDFDocument, PDFName, PDFNumber, rgb } from "pdf-lib";
import {
  computeAlignDeltas,
  computeDistributeDeltas,
  deletePageVector,
  deletePageVectors,
  duplicatePageVector,
  duplicatePageVectors,
  listPageVectors,
  listVectorNodes,
  editVectorNode,
  splitVectorSegment,
  snapVectorPoint,
  transformPageVector,
  transformPageVectors,
} from "./pageVectors";

async function makeVectorPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawRectangle({
    x: 100,
    y: 500,
    width: 120,
    height: 80,
    borderColor: rgb(1, 0, 0),
    borderWidth: 2,
    color: rgb(0.9, 0.9, 1),
  });
  page.drawLine({
    start: { x: 100, y: 300 },
    end: { x: 300, y: 300 },
    color: rgb(0, 0, 1),
    thickness: 3,
  });
  return await doc.save();
}

test("listPageVectors detects stroked/filled rectangles and lines with canonical boxes", async () => {
  const bytes = await makeVectorPdf();
  const vecs = await listPageVectors(bytes, 0);
  assert.ok(vecs.length >= 2, `expected at least 2 vector paths, got ${vecs.length}`);
  const rect = vecs.find((v) => v.hasFill && v.hasStroke);
  assert.ok(rect, "should detect filled+stroked rectangle");
  assert.ok(Math.abs(rect.box.minX - 100) < 2);
  assert.ok(Math.abs(rect.box.maxX - 220) < 2);
  const line = vecs.find((v) => v.hasStroke && !v.hasFill);
  assert.ok(line, "should detect stroked line");
  assert.equal(line.lineWidth, 3);
});

test("transformPageVector translates and restyles a vector path cleanly", async () => {
  const bytes = await makeVectorPdf();
  const vecs = await listPageVectors(bytes, 0);
  const line = vecs.find((v) => v.hasStroke && !v.hasFill)!;
  const moved = await transformPageVector(bytes, 0, line.id, {
    dxPt: 50,
    dyPt: -40,
    strokeHex: "#00aa55",
    lineWidth: 5,
  });
  const after = await listPageVectors(moved, 0);
  const movedLine = after.find((v) => v.hasStroke && !v.hasFill);
  assert.ok(movedLine, "moved line must still be present");
  assert.ok(Math.abs(movedLine.box.minX - (line.box.minX + 50)) < 1.5, `minX shifted: ${movedLine.box.minX}`);
  assert.ok(Math.abs(movedLine.box.minY - (line.box.minY - 40)) < 1.5, `minY shifted: ${movedLine.box.minY}`);
  assert.equal(movedLine.strokeHex, "#00aa55");
  assert.equal(movedLine.lineWidth, 5);
});

test("deletePageVector removes only the targeted vector path", async () => {
  const bytes = await makeVectorPdf();
  const before = await listPageVectors(bytes, 0);
  const target = before[0]!;
  const out = await deletePageVector(bytes, 0, target.id);
  const after = await listPageVectors(out, 0);
  assert.equal(after.length, before.length - 1);
});

async function makeFormXObjectPdf(shared: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const formStream = doc.context.flateStream("0 0 100 50 re S\n", {
    Type: PDFName.of("XObject"),
    Subtype: PDFName.of("Form"),
    BBox: doc.context.obj([0, 0, 100, 50]),
  });
  const formRef = doc.context.register(formStream);
  const res = doc.context.obj({ XObject: doc.context.obj({ Fm1: formRef }) });
  const content = shared
    ? "q 1 0 0 1 50 500 cm /Fm1 Do Q\nq 1 0 0 1 250 500 cm /Fm1 Do Q\n"
    : "q 1 0 0 1 50 500 cm /Fm1 Do Q\n";
  const contentRef = doc.context.register(doc.context.flateStream(content));
  const page = doc.addPage([612, 792]);
  page.node.set(PDFName.of("Resources"), res);
  page.node.set(PDFName.of("Contents"), contentRef);
  return await doc.save();
}

test("pageVectors descends into Form XObjects, guards shared forms, resizes, styles opacity/dash, and duplicates", async () => {
  // Non-shared Form XObject is editable
  const singleFormPdf = await makeFormXObjectPdf(false);
  const singleVecs = await listPageVectors(singleFormPdf, 0);
  assert.equal(singleVecs.length, 1);
  assert.ok(singleVecs[0]!.form, "vector should reference containing Form XObject");
  assert.ok(!singleVecs[0]!.shared, "single-use form should not be shared");
  assert.ok(Math.abs(singleVecs[0]!.box.minX - 50) < 1);
  assert.ok(Math.abs(singleVecs[0]!.box.minY - 500) < 1);

  const styledForm = await transformPageVector(singleFormPdf, 0, singleVecs[0]!.id, {
    opacity: 0.45,
    dashPattern: [6, 4],
    nextBox: { minX: 80, minY: 480, maxX: 280, maxY: 580 },
  });
  const styledAfter = await listPageVectors(styledForm, 0);
  assert.equal(styledAfter.length, 1);
  const sv = styledAfter[0]!;
  assert.ok(Math.abs(sv.box.minX - 80) < 1.5, `expected minX~80, got ${sv.box.minX}`);
  assert.ok(Math.abs(sv.box.minY - 480) < 1.5, `expected minY~480, got ${sv.box.minY}`);
  assert.ok(Math.abs(sv.box.maxX - 280) < 1.5, `expected maxX~280, got ${sv.box.maxX}`);
  assert.ok(Math.abs(sv.box.maxY - 580) < 1.5, `expected maxY~580, got ${sv.box.maxY}`);
  assert.ok(Math.abs((sv.opacity ?? 1) - 0.45) < 0.02, `expected opacity~0.45, got ${sv.opacity}`);
  assert.deepEqual(sv.dashPattern, [6, 4]);

  // Verify /ExtGState entry exists
  const loaded = await PDFDocument.load(styledForm);
  const pageRes = loaded.getPage(0).node.Resources();
  const gsDict = pageRes?.lookupMaybe(PDFName.of("ExtGState"), PDFDict);
  assert.ok(gsDict?.lookupMaybe(PDFName.of("GS_v45"), PDFDict)?.lookupMaybe(PDFName.of("CA"), PDFNumber));

  // Shared Form XObject is flagged read-only and refuses edits
  const sharedPdf = await makeFormXObjectPdf(true);
  const sharedVecs = await listPageVectors(sharedPdf, 0);
  assert.equal(sharedVecs.length, 1);
  assert.equal(sharedVecs[0]!.shared, true);
  await assert.rejects(() => deletePageVector(sharedPdf, 0, sharedVecs[0]!.id), /shared Form XObject/);

  // Duplicate increases count and offsets copy
  const base = await makeVectorPdf();
  const baseVecs = await listPageVectors(base, 0);
  const target = baseVecs.find((v) => v.hasStroke && !v.hasFill)!;
  const duped = await duplicatePageVector(base, 0, target.id, 15, -20);
  const dupVecs = await listPageVectors(duped, 0);
  assert.equal(dupVecs.length, baseVecs.length + 1);
  const movedCopy = dupVecs.find(
    (v) => v.hasStroke && !v.hasFill && Math.abs(v.box.minX - (target.box.minX + 15)) < 1.5,
  );
  assert.ok(movedCopy, "expected offset duplicate vector path");
});

test("pageVectors supports batch transform/duplicate/delete and align/distribute math", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawRectangle({ x: 50, y: 500, width: 40, height: 30, borderColor: rgb(0, 0, 0), borderWidth: 1 });
  page.drawRectangle({ x: 180, y: 460, width: 40, height: 30, borderColor: rgb(0, 0, 0), borderWidth: 1 });
  page.drawRectangle({ x: 410, y: 420, width: 40, height: 30, borderColor: rgb(0, 0, 0), borderWidth: 1 });
  const bytes = await doc.save();

  const initial = await listPageVectors(bytes, 0);
  assert.equal(initial.length, 3);

  const alignLeft = computeAlignDeltas(initial, "left");
  assert.equal(alignLeft.size, 2);
  assert.ok(Math.abs(alignLeft.get(initial[1]!.id)!.dx - (50 - 180)) < 1);

  const distH = computeDistributeDeltas(initial, "h");
  assert.equal(distH.size, 1);
  // Centers: 70, 200, 430 -> mid should be 250 -> dx = +50
  assert.ok(Math.abs(distH.get(initial[1]!.id)!.dx - 50) < 1);

  const aligned = await transformPageVectors(
    bytes,
    0,
    [...alignLeft.entries()].map(([id, d]) => ({ id, opts: { dxPt: d.dx, dyPt: d.dy } })),
  );
  const afterAlign = await listPageVectors(aligned, 0);
  assert.equal(afterAlign.length, 3);
  for (const v of afterAlign) {
    assert.ok(Math.abs(v.box.minX - 50) < 1.5, `expected aligned minX~50, got ${v.box.minX}`);
  }

  const duped = await duplicatePageVectors(aligned, 0, [afterAlign[0]!.id, afterAlign[1]!.id], 20, -20);
  const afterDup = await listPageVectors(duped, 0);
  assert.equal(afterDup.length, 5);

  const deleted = await deletePageVectors(duped, 0, [afterDup[0]!.id, afterDup[1]!.id]);
  const afterDel = await listPageVectors(deleted, 0);
  assert.equal(afterDel.length, 3);
});

test("vector editor v4 lists anchor nodes, edits vertex positions, splits segments, and snaps points", async () => {
  const snapped = snapVectorPoint({ x: 11, y: 23 }, { gridPt: 12, guidesX: [10], tolerancePt: 4 });
  assert.equal(snapped.x, 10);
  assert.equal(snapped.y, 24);

  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  page.drawRectangle({ x: 50, y: 50, width: 100, height: 80, borderColor: rgb(0, 0, 0), borderWidth: 1 });
  const bytes = await doc.save();

  const vectors = await listPageVectors(bytes, 0);
  assert.ok(vectors.length >= 1);
  const vid = vectors[0]!.id;

  const nodes = await listVectorNodes(bytes, 0, vid);
  assert.equal(nodes.length, 4);

  const splitBytes = await splitVectorSegment(bytes, 0, vid, 1, 0.5);
  const afterSplit = await listPageVectors(splitBytes, 0);
  const splitNodes = await listVectorNodes(splitBytes, 0, afterSplit[0]!.id);
  assert.equal(splitNodes.length, 5);

  const movedBytes = await editVectorNode(splitBytes, 0, afterSplit[0]!.id, 0, { x: 20, y: 25 });
  const afterMove = await listPageVectors(movedBytes, 0);
  const movedNodes = await listVectorNodes(movedBytes, 0, afterMove[0]!.id);
  assert.equal(Math.round(movedNodes[0]!.x), 20);
  assert.equal(Math.round(movedNodes[0]!.y), 25);
});
