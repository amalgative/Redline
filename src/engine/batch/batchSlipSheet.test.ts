import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, rgb } from "pdf-lib";
import { readPdfPageLabels, runSlipSheet, slipSheetFile } from "./batch.ts";
import { exportAnnotatedPdf, readMarkupsPayload } from "../export/exportPdf.ts";
import { bakePageLabels } from "../export/pdf/decorations.ts";
import type { Markup, RectangleMarkup } from "../scene/markup.ts";
import { COMPARE_SUBJECT } from "../compare/compareMarkups.ts";

async function makeLabeledPdf(pages: { label?: string; text: string }[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const p of pages) {
    const pg = doc.addPage([612, 792]);
    pg.drawText(p.text, { x: 40, y: 700, size: 18, color: rgb(0, 0, 0) });
  }
  const hasAny = pages.some((p) => p.label != null);
  if (hasAny) {
    bakePageLabels(doc, pages.map((p) => p.label ?? null));
  }
  return new Uint8Array(await doc.save());
}

function rectMarkup(id: string, page: number): RectangleMarkup {
  return {
    id,
    type: "rectangle",
    page,
    layerId: null,
    x: 100,
    y: 100,
    width: 120,
    height: 80,
    strokeColor: "#dc2626",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: null,
    fillOpacity: 0,
    lineStyle: "solid",
    author: "tester",
    createdAt: 1,
    subject: "NoteBox",
  };
}

import * as pdfjs from "pdfjs-dist";
import { workerSrcForTest } from "../render/workerSrcForTest.ts";
pdfjs.GlobalWorkerOptions.workerSrc = workerSrcForTest();

async function runsOn(bytes: Uint8Array, pageIndex = 0): Promise<string[]> {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await doc.getPage(pageIndex + 1);
  const tc = await page.getTextContent();
  const out = (tc.items as unknown as { str?: string }[])
    .filter((i) => typeof i.str === "string" && i.str.trim())
    .map((i) => i.str as string);
  await doc.loadingTask.destroy();
  return out;
}

test("readPdfPageLabels reads prefix + numbered styles accurately", async () => {
  const bytes = await makeLabeledPdf([
    { label: "A1.01", text: "one" },
    { label: "A1.02", text: "two" },
    { label: "A1.03", text: "three" },
  ]);
  const doc = await PDFDocument.load(bytes);
  assert.deepEqual(readPdfPageLabels(doc), ["A1.01", "A1.02", "A1.03"]);
});

test("matchBy: pageLabel matches multi-page set sheets against labeled addenda and filename fallback", async () => {
  const setBytes = await makeLabeledPdf([
    { label: "A1.01", text: "ORIG-A101" },
    { label: "A1.02", text: "ORIG-A102" },
    { label: "A1.03", text: "ORIG-A103" },
  ]);
  const addendumA102 = await makeLabeledPdf([{ label: "A1.02", text: "REV-A102" }]);
  // No PageLabels on A1.03 replacement, matched via stripped filename stem!
  const addendumA103 = await makeLabeledPdf([{ text: "REV-A103" }]);
  const extraUnmatched = await makeLabeledPdf([{ label: "S9.99", text: "UNUSED" }]);

  const res = await runSlipSheet(
    [{ name: "DrawingSet.pdf", bytes: setBytes }],
    [
      { name: "Addendum_1.pdf", bytes: addendumA102 },
      { name: "A1.03_Rev B.pdf", bytes: addendumA103 },
      { name: "S9.99_Rev B.pdf", bytes: extraUnmatched },
    ],
    undefined,
    { matchBy: "pageLabel" },
  );

  assert.equal(res.files.length, 1);
  const outDoc = await PDFDocument.load(res.files[0]!.bytes);
  assert.equal(outDoc.getPageCount(), 3);
  assert.ok((await runsOn(res.files[0]!.bytes, 0)).some((s) => s.includes("ORIG-A101")));
  assert.ok((await runsOn(res.files[0]!.bytes, 1)).some((s) => s.includes("REV-A102")));
  assert.ok((await runsOn(res.files[0]!.bytes, 2)).some((s) => s.includes("REV-A103")));
  assert.ok(res.results.some((r) => r.input === "S9.99_Rev B.pdf" && r.error?.includes("matched no sheet")));
  assert.ok(res.results[0]!.outputs.includes("DrawingSet.pdf"));
});

test("keepSuperseded inserts stamped SUPERSEDED page and remaps payload markups & calibration", async () => {
  const baseBytes = await makeLabeledPdf([
    { label: "A1.01", text: "OLD-A101" },
    { label: "A1.02", text: "OLD-A102" },
  ]);
  const exported = await exportAnnotatedPdf(
    baseBytes.buffer.slice(baseBytes.byteOffset, baseBytes.byteOffset + baseBytes.byteLength) as ArrayBuffer,
    [rectMarkup("m-p0", 0), rectMarkup("m-p1", 1)],
    {
      calibration: {
        regions: [],
        default: null,
        pages: { 1: { scaleX: 0.25, scaleY: 0.25, isAnisotropic: false, unit: "foot" } },
      },
      pageLabels: ["A1.01", "A1.02"],
    },
  );
  const revA101 = await makeLabeledPdf([{ label: "A1.01", text: "NEW-A101" }]);

  const res = await runSlipSheet(
    [{ name: "BidSet.pdf", bytes: new Uint8Array(exported) }],
    [{ name: "Addendum.pdf", bytes: revA101 }],
    undefined,
    { matchBy: "pageLabel", keepSuperseded: true },
  );

  assert.equal(res.files.length, 1);
  const outDoc = await PDFDocument.load(res.files[0]!.bytes);
  // 2 original pages + 1 superseded archival copy of A1.01 -> 3 pages.
  assert.equal(outDoc.getPageCount(), 3);
  assert.deepEqual(readPdfPageLabels(outDoc), ["A1.01", "A1.01 (Superseded)", "A1.02"]);
  // Superseded sheet (index 1) has SUPERSEDED watermark stream and no duplicate annotations.
  assert.ok((await runsOn(res.files[0]!.bytes, 1)).some((s) => s.includes("SUPERSEDED")));
  assert.equal(outDoc.getPages()[1]!.node.Annots()?.size() ?? 0, 0);

  const payload = await readMarkupsPayload(res.files[0]!.bytes);
  assert.ok(payload);
  assert.equal(payload.markups.find((m) => m.id === "m-p0")?.page, 0);
  // Original page 1 (A1.02) shifted to index 2!
  assert.equal(payload.markups.find((m) => m.id === "m-p1")?.page, 2);
  assert.ok(payload.calibration.pages[2], "calibration for page 1 must remap to page 2");
  assert.equal(payload.calibration.pages[1], undefined);
});

test("preserveMarkups: false clears annotations and markups on replaced pages only", async () => {
  const baseBytes = await makeLabeledPdf([
    { label: "A1.01", text: "OLD-A101" },
    { label: "A1.02", text: "OLD-A102" },
  ]);
  const exported = await exportAnnotatedPdf(
    baseBytes.buffer.slice(baseBytes.byteOffset, baseBytes.byteOffset + baseBytes.byteLength) as ArrayBuffer,
    [rectMarkup("m-p0", 0), rectMarkup("m-p1", 1)],
  );
  const revOne = await makeLabeledPdf([{ label: "A1.01", text: "NEW-A101" }]);

  const r = await slipSheetFile(new Uint8Array(exported), revOne, { preserveMarkups: false });
  assert.equal(r.replaced, 1);
  assert.equal(r.kept, 1);
  const outDoc = await PDFDocument.load(r.bytes);
  assert.equal(outDoc.getPages()[0]!.node.Annots()?.size() ?? 0, 0);
  assert.ok((outDoc.getPages()[1]!.node.Annots()?.size() ?? 0) > 0);

  const payload = await readMarkupsPayload(r.bytes);
  assert.ok(payload);
  assert.deepEqual(payload.markups.map((m) => m.id), ["m-p1"]);
});

test("autoCloudDiffs writes revision cloud annotations and embeds them in the payload", async () => {
  const origBytes = await makeLabeledPdf([{ label: "A1.01", text: "OLD" }]);
  const repBytes = await makeLabeledPdf([{ label: "A1.01", text: "NEW" }]);

  const cloud: RectangleMarkup = {
    ...rectMarkup("cloud-diff-1", 0),
    lineStyle: "cloud",
    subject: COMPARE_SUBJECT.changed,
  };

  const r = await slipSheetFile(origBytes, repBytes, {
    autoCloudDiffs: true,
    diffPage: async ({ outPage }) => [{ ...cloud, page: outPage }],
  });

  assert.equal(r.cloudsAdded, 1);
  const outDoc = await PDFDocument.load(r.bytes);
  assert.ok(outDoc.getPages()[0]!.node.get(PDFName.of("Annots")), "cloud annotation must be written");
  const payload = await readMarkupsPayload(r.bytes);
  assert.ok(payload);
  assert.equal(payload.markups.length, 1);
  assert.equal((payload.markups[0] as Markup).id, "cloud-diff-1");
});

test("resizeToReplacement scales preserved markups cleanly and reports quantityDelta when dropped", async () => {
  const smallDoc = await PDFDocument.create();
  smallDoc.addPage([600, 400]);
  const baseBytes = new Uint8Array(await smallDoc.save());
  const areaMarkup: Markup = {
    id: "m-area",
    type: "area",
    page: 0,
    layerId: null,
    points: [
      { x: 100, y: 100 },
      { x: 200, y: 100 },
      { x: 200, y: 180 },
      { x: 100, y: 180 },
    ],
    strokeColor: "#16a34a",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: "#16a34a",
    fillOpacity: 0.2,
    lineStyle: "solid",
    author: "tester",
    createdAt: 1,
    subject: "Slab Area",
  };
  const exported = await exportAnnotatedPdf(
    baseBytes.buffer.slice(baseBytes.byteOffset, baseBytes.byteOffset + baseBytes.byteLength) as ArrayBuffer,
    [rectMarkup("m-scale", 0), areaMarkup],
  );

  const bigDoc = await PDFDocument.create();
  bigDoc.addPage([1200, 800]);
  const repBytes = new Uint8Array(await bigDoc.save());

  const resized = await slipSheetFile(new Uint8Array(exported), repBytes, {
    preserveMarkups: true,
    resizeToReplacement: true,
  });
  const payload = await readMarkupsPayload(resized.bytes);
  assert.ok(payload);
  const scaledRect = payload.markups.find((m) => m.id === "m-scale") as RectangleMarkup;
  assert.equal(scaledRect.width, 240);
  assert.equal(scaledRect.height, 160);
  assert.ok(resized.quantityDelta && resized.quantityDelta.length > 0, "proportional resize updates area quantity delta");

  // preserveMarkups: false on annotated sheet drops markups -> reports quantityDelta removed!
  const dropped = await slipSheetFile(new Uint8Array(exported), repBytes, { preserveMarkups: false });
  assert.ok(dropped.quantityDelta?.some((d) => d.status === "removed" && d.beforeQty > 0 && d.afterQty === 0));
});
