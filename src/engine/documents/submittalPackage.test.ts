import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { buildSubmittalPackage } from "./submittalPackage.ts";
import { readOutline } from "./outlineRead.ts";

async function makePdf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    const p = doc.addPage([612, 792]);
    p.drawText(`Body page ${i + 1}`, { x: 48, y: 700, size: 12 });
  }
  return doc.save();
}

test("buildSubmittalPackage builds cover, clickable TOC links, bookmarks, and mixed PDF + text inputs", async () => {
  const p1 = await makePdf(2);
  const p2 = await makePdf(1);
  const txt = new TextEncoder().encode("Manufacturer Submittal Data\nModel X-100\nFlow Rate: 450 CFM\n");

  const res = await buildSubmittalPackage({
    projectTitle: "Riverview Medical Center",
    submittalNumber: "23-05-00-01",
    preparedBy: "Mechanical Contractor",
    items: [
      { name: "hvac-schedule.pdf", title: "HVAC Equipment Schedule", specSection: "23 05 00", bytes: p1 },
      { name: "ahu-submittal.pdf", title: "Air Handling Unit Cut Sheet", specSection: "23 73 13", bytes: p2 },
      { name: "fan-notes.txt", title: "Exhaust Fan Notes", specSection: "23 34 00", bytes: txt },
    ],
  });

  // 1 cover + 1 TOC + (2 + 1 + 1) body pages = 6 pages
  assert.equal(res.pageCount, 6);
  assert.equal(res.linksCreated, 3);
  assert.deepEqual(
    res.sectionOffsets.map((s) => ({ title: s.title, startPage: s.startPage, pageCount: s.pageCount })),
    [
      { title: "HVAC Equipment Schedule", startPage: 2, pageCount: 2 },
      { title: "Air Handling Unit Cut Sheet", startPage: 4, pageCount: 1 },
      { title: "Exhaust Fan Notes", startPage: 5, pageCount: 1 },
    ],
  );

  const outDoc = await PDFDocument.load(res.bytes);
  assert.equal(outDoc.getPageCount(), 6);

  // Verify clickable link annotations on TOC page (index 1) point to exact body page refs
  const tocPage = outDoc.getPage(1);
  const annots = tocPage.node.lookup(PDFName.of("Annots"), PDFArray);
  assert.ok(annots && annots.size() === 3, "TOC page should contain 3 /Link annotations");
  const pages = outDoc.getPages();
  for (let i = 0; i < 3; i++) {
    const dict = outDoc.context.lookup(annots.get(i), PDFDict);
    assert.equal(dict.get(PDFName.of("Subtype"))?.toString(), "/Link");
    const dest = dict.lookup(PDFName.of("Dest"), PDFArray);
    assert.equal(dest.get(0), pages[res.sectionOffsets[i]!.startPage]!.ref);
  }

  // Verify outline bookmarks
  const outline = readOutline(outDoc);
  assert.equal(outline.length, 5);
  assert.equal(outline[0]!.title, "Cover Sheet");
  assert.equal(outline[0]!.pageIndex, 0);
  assert.equal(outline[1]!.title, "Table of Contents");
  assert.equal(outline[1]!.pageIndex, 1);
  assert.equal(outline[2]!.pageIndex, 2);
  assert.equal(outline[3]!.pageIndex, 4);
  assert.equal(outline[4]!.pageIndex, 5);
});

test("buildSubmittalPackage respects cover/TOC/bookmark opt-outs", async () => {
  const p1 = await makePdf(1);
  const res = await buildSubmittalPackage({
    projectTitle: "Simple Package",
    includeCover: false,
    includeToc: false,
    includeFooters: false,
    includeBookmarks: false,
    items: [{ name: "sheet.pdf", title: "Sheet 1", bytes: p1 }],
  });
  assert.equal(res.pageCount, 1);
  assert.equal(res.linksCreated, 0);
  assert.equal(res.sectionOffsets[0]!.startPage, 0);
  const outDoc = await PDFDocument.load(res.bytes);
  assert.equal(readOutline(outDoc).length, 0);
});

test("buildSubmittalPackage supports transmittal cover and O&M turnover binder with return-to-TOC links", async () => {
  const p1 = await makePdf(1);
  const p2 = await makePdf(2);
  const res = await buildSubmittalPackage({
    projectTitle: "Harbor Clinic O&M",
    submittalNumber: "OM-01",
    preparedBy: "Mechanical Sub",
    binderMode: "om-turnover",
    transmittal: {
      includeTransmittalCover: true,
      to: "Owner Facilities",
      contractNo: "C-2026-04",
      reviewAction: "approved-as-noted",
      reviewerComments: "Verify warranty start date",
    },
    omMetadata: {
      buildingName: "Main Wing",
      ownerName: "Harbor Health",
      warrantyStartDate: "2026-12-19",
      includeReturnToTocLinks: true,
    },
    items: [
      { name: "ahu.pdf", title: "AHU-1 Manual", category: "om-manual", equipmentTag: "AHU-1", bytes: p1 },
      { name: "warranty.pdf", title: "Chiller Warranty", category: "warranty", equipmentTag: "CH-1", bytes: p2 },
    ],
  });

  // 1 cover + 1 transmittal + 1 TOC + (1 + 2) body pages = 6 pages
  assert.equal(res.pageCount, 6);
  // 2 transmittal links + 2 TOC links + 2 return-to-TOC links = 6 links
  assert.equal(res.linksCreated, 6);
  const outDoc = await PDFDocument.load(res.bytes);
  const outline = readOutline(outDoc);
  assert.ok(outline.some((o) => o.title === "Transmittal Cover"));
  assert.ok(outline.some((o) => o.title === "O&M Manuals"));
  assert.ok(outline.some((o) => o.title === "Warranties"));
});
