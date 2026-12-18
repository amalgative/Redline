import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName } from "pdf-lib";
import {
  applyPunchUpdatesToMarkups,
  buildPunchListPdf,
  collectPunchItems,
  exportPunchListCsv,
  pairBeforeAfterPhotos,
  parsePunchUpdatesCsv,
  summarizePunchItems,
} from "./punchList.ts";
import type { FlagMarkup, MarkupPhoto } from "../scene/markup.ts";

// 1x1 red PNG pixel
const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

test("collectPunchItems, summarizePunchItems, and pairBeforeAfterPhotos handle field items", () => {
  const beforePh: MarkupPhoto = { id: "p1", src: TINY_PNG, phase: "before", takenAt: 1, width: 1, height: 1 };
  const afterPh: MarkupPhoto = { id: "p2", src: TINY_PNG, phase: "after", takenAt: 2, width: 1, height: 1 };
  const flag: FlagMarkup = {
    id: "f1",
    type: "flag",
    page: 1,
    layerId: null,
    author: "Inspector",
    createdAt: 100,
    subject: "Punch",
    strokeColor: "#ef4a4a",
    strokeWidth: 1.5,
    strokeOpacity: 1,
    fillColor: "#ef4a4a",
    fillOpacity: 1,
    lineStyle: "solid",
    x: 120,
    y: 340,
    width: 34,
    height: 15,
    label: "Missing firestopping",
    photos: [beforePh, afterPh],
    punch: {
      number: "P-01",
      trade: "Fire Protection",
      assignee: "Acme Fire",
      priority: "high",
      punchStatus: "ready_for_review",
      dueDate: "2026-12-20",
    },
  };

  const items = collectPunchItems([flag]);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.number, "P-01");
  assert.equal(items[0]!.trade, "Fire Protection");

  const summary = summarizePunchItems(items);
  assert.equal(summary.total, 1);
  assert.equal(summary.ready_for_review, 1);

  const pair = pairBeforeAfterPhotos(items[0]!.photos);
  assert.equal(pair.before?.id, "p1");
  assert.equal(pair.after?.id, "p2");
});

test("buildPunchListPdf embeds before/after photos and clickable /Link jump-backs to target sheet", async () => {
  const srcDoc = await PDFDocument.create();
  srcDoc.addPage([612, 792]);
  srcDoc.addPage([612, 792]);
  const srcBytes = await srcDoc.save();

  const items = collectPunchItems([
    {
      id: "f1",
      type: "flag",
      page: 1,
      layerId: null,
      author: "QA",
      createdAt: 1,
      subject: "Punch",
      strokeColor: "#ef4a4a",
      strokeWidth: 1.5,
      strokeOpacity: 1,
      fillColor: "#ef4a4a",
      fillOpacity: 1,
      lineStyle: "solid",
      x: 200,
      y: 400,
      width: 34,
      height: 15,
      label: "Damper actuator loose",
      photos: [
        { id: "b1", src: TINY_PNG, phase: "before", takenAt: 1, width: 1, height: 1 },
        { id: "a1", src: TINY_PNG, phase: "after", takenAt: 2, width: 1, height: 1 },
      ],
      punch: { number: "P-01", trade: "Mechanical", punchStatus: "verified" },
    },
  ]);

  const out = await buildPunchListPdf({
    title: "Level 2 Walk Punch List",
    projectName: "Clinic North",
    items,
    sourcePdfBytes: srcBytes,
    deepLinkOrigin: "https://redline.amalgative.com",
    pageLabel: (p) => (p === 1 ? "M-201" : "M-101"),
  });

  // 1 report page + 2 source pages = 3 pages
  assert.equal(out.pageCount, 3);
  assert.equal(out.linksCreated, 2);

  const loaded = await PDFDocument.load(out.bytes);
  const reportPage = loaded.getPage(0);
  const annots = reportPage.node.lookup(PDFName.of("Annots"), PDFArray);
  assert.ok(annots && annots.size() === 2);
  const uriDict = loaded.context.lookup(annots.get(0), PDFDict);
  const actionDict = uriDict.lookup(PDFName.of("A"), PDFDict);
  assert.match(String(actionDict.get(PDFName.of("URI"))), /https:\/\/redline\.amalgative\.com\/open\/punch\/P-01\?page=2/);
  const dict = loaded.context.lookup(annots.get(1), PDFDict);
  const dest = dict.lookup(PDFName.of("Dest"), PDFArray);
  // Punch item was on logical page 1 of source -> now page index 2 after 1 prepended report page
  assert.equal(dest.get(0), loaded.getPages()[2]!.ref);
});

test("exportPunchListCsv, parsePunchUpdatesCsv, and applyPunchUpdatesToMarkups round-trip edits cleanly", () => {
  const baseFlag: Omit<FlagMarkup, "id" | "page" | "label" | "punch"> = {
    type: "flag",
    layerId: null,
    author: "Inspector",
    createdAt: 100,
    subject: "Punch",
    strokeColor: "#ef4a4a",
    strokeWidth: 1.5,
    strokeOpacity: 1,
    fillColor: "#ef4a4a",
    fillOpacity: 1,
    lineStyle: "solid",
    x: 120,
    y: 340,
    width: 34,
    height: 15,
  };
  const m1: FlagMarkup = {
    ...baseFlag,
    id: "f-csv-1",
    page: 0,
    label: "Touch-up paint",
    comments: "Needs 2nd coat",
    punch: { number: "P-01", trade: "Finishes", assignee: "Alex", priority: "low", punchStatus: "open", dueDate: "2026-12-20" },
  };
  const m2: FlagMarkup = {
    ...baseFlag,
    id: "f-csv-2",
    page: 1,
    label: "Valve tag",
    comments: "Tag missing, verify",
    punch: { number: "P-02", trade: "Plumbing", assignee: "Pat", priority: "high", punchStatus: "in_progress" },
  };

  const items = collectPunchItems([m1, m2]);
  const csv = exportPunchListCsv(items, (p) => (p === 0 ? "A-101" : "P-101"));
  assert.match(csv, /^ID,Number,Title,Sheet,Status,Trade,Priority,Assignee,Due Date,Comments/m);
  assert.match(csv, /,Needs 2nd coat\n/);
  assert.match(csv, /"Tag missing, verify"/);

  const editedCsv = [
    "ID,Number,Status,Priority,Assignee,Due Date,Comments",
    'f-csv-1,P-01,ready_for_review,high,Jordan,2026-12-28,"Repainted, ready for inspection"',
    ",P-02,Verified,critical,Dana,,",
  ].join("\n");

  const parsed = parsePunchUpdatesCsv(editedCsv);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.updates.length, 2);

  const applied = applyPunchUpdatesToMarkups([m1, m2], parsed.updates);
  assert.equal(applied.updatedCount, 2);
  assert.equal(applied.after[0]!.punch?.punchStatus, "ready_for_review");
  assert.equal(applied.after[0]!.punch?.priority, "high");
  assert.equal(applied.after[0]!.punch?.assignee, "Jordan");
  assert.equal(applied.after[0]!.comments, "Repainted, ready for inspection");
  assert.equal(applied.after[1]!.punch?.punchStatus, "verified");
  assert.equal(applied.after[1]!.punch?.priority, "critical");
  assert.equal(m1.punch?.punchStatus, "open");
});
