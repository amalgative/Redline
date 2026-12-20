import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  buildDisciplineBookmarkTree,
  type TitleBlockRow,
} from "./titleBlockWizard.ts";
import {
  dedupeSplitFilenames,
  sanitizeSplitFilename,
  splitByNamedGroups,
} from "../export/pageOps.ts";

test("buildDisciplineBookmarkTree groups sheets under discipline parents and supports flat mode", () => {
  const rows: TitleBlockRow[] = [
    { page: 0, sheetNumber: "A-101", sheetTitle: "Floor Plan", discipline: "Architectural", revision: "", issueDate: "", computedLabel: "A-101 - Floor Plan", source: "vector" },
    { page: 1, sheetNumber: "A-102", sheetTitle: "Reflected Ceiling", discipline: "Architectural", revision: "", issueDate: "", computedLabel: "A-102 - Reflected Ceiling", source: "vector" },
    { page: 2, sheetNumber: "M-101", sheetTitle: "HVAC Plan", discipline: "", revision: "", issueDate: "", computedLabel: "M-101 - HVAC Plan", source: "vector" },
  ];

  const grouped = buildDisciplineBookmarkTree(rows, { groupByDiscipline: true });
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0]?.title, "Architectural");
  assert.equal(grouped[0]?.pageIndex, 0);
  assert.equal(grouped[0]?.children.length, 2);
  assert.equal(grouped[1]?.title, "Mechanical");
  assert.equal(grouped[1]?.pageIndex, 2);
  assert.equal(grouped[1]?.children.length, 1);

  const flat = buildDisciplineBookmarkTree(rows, { groupByDiscipline: false });
  assert.equal(flat.length, 3);
  assert.equal(flat[0]?.children.length, 0);
});

test("sanitizeSplitFilename and dedupeSplitFilenames handle unsafe chars and collisions", () => {
  assert.equal(sanitizeSplitFilename("A-101: Floor/Plan*.pdf"), "A-101- Floor-Plan");
  assert.equal(sanitizeSplitFilename("   "), "sheet");
  assert.deepEqual(
    dedupeSplitFilenames(["A-101", "a-101", "A-101", "M-101"]),
    ["A-101", "a-101 (2)", "A-101 (3)", "M-101"],
  );
});

test("splitByNamedGroups splits a PDF into named discipline/sheet parts", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  doc.addPage([612, 792]);
  doc.addPage([612, 792]);
  const bytes = await doc.save();

  const parts = await splitByNamedGroups(bytes, [
    { label: "Architectural", pages: [0, 1] },
    { label: "Mechanical", pages: [2] },
  ]);
  assert.equal(parts.length, 2);
  assert.equal(parts[0]?.filename, "Architectural");
  assert.equal(parts[0]?.from, 1);
  assert.equal(parts[0]?.to, 2);
  assert.equal((await PDFDocument.load(parts[0]!.bytes)).getPageCount(), 2);
  assert.equal((await PDFDocument.load(parts[1]!.bytes)).getPageCount(), 1);
});
