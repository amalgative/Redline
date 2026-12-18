import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { buildRfiPdf } from "./rfiBuilder.ts";
import type { PunchItem } from "./punchList.ts";

// 1x1 transparent PNG
const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

test("buildRfiPdf generates a valid Letter RFI PDF with embedded snapshot/photos and URI link", async () => {
  const item: PunchItem = {
    id: "punch-rfi-1",
    number: "P-12",
    title: "Conflict at Grid B-4 Beam Penetration",
    page: 2,
    x: 120,
    y: 340,
    trade: "Mechanical",
    assignee: "Jordan",
    priority: "high",
    punchStatus: "open",
    dueDate: "2026-12-22",
    comments: "14x10 supply duct conflicts with W18x35 bottom flange at El. 12'-6\".",
    photos: [{ id: "ph-1", src: SAMPLE_PNG_DATA_URL, takenAt: 1, width: 1, height: 1, phase: "before" }],
    createdAt: 1,
  };

  const out = await buildRfiPdf({
    rfiNumber: "RFI-042",
    projectName: "Riverfront Medical Wing",
    sheetLabel: "M-201",
    item,
    detailSnapshotDataUrl: SAMPLE_PNG_DATA_URL,
    deepLinkOrigin: "https://redline.amalgative.com",
  });

  assert.equal(out.uriLinksCreated, 1);
  const loaded = await PDFDocument.load(out.bytes);
  assert.equal(loaded.getPageCount(), 1);
  const annots = loaded.getPage(0).node.lookup(PDFName.of("Annots"), PDFArray);
  assert.ok(annots && annots.size() === 1);
  const linkDict = loaded.context.lookup(annots.get(0), PDFDict);
  const action = linkDict.lookup(PDFName.of("A"), PDFDict);
  assert.match(String(action.get(PDFName.of("URI"))), /open\/punch\/P-12\?page=3/);
});
