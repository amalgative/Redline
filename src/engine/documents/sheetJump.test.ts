import test from "node:test";
import assert from "node:assert/strict";
import { buildSheetJumpIndex, filterSheetJump } from "./sheetJump.ts";
import type { OutlineNode } from "../render/PdfRenderer.ts";

const node = (title: string, pageIndex: number, children: OutlineNode[] = []): OutlineNode => ({
  title,
  pageIndex,
  children,
  bold: false,
  italic: false,
});

test("buildSheetJumpIndex merges page labels and nested bookmark titles", () => {
  const entries = buildSheetJumpIndex(
    3,
    (i) => (["Cover", "A-101", "M-101"][i] ?? String(i + 1)),
    [
      node("Architectural", 1, [node("First Floor Plan", 1)]),
      node("Mechanical Plan", 2),
    ],
  );
  assert.equal(entries.length, 3);
  assert.equal(entries[1]!.label, "A-101");
  assert.deepEqual(entries[1]!.bookmarks, ["Architectural", "First Floor Plan"]);
  assert.deepEqual(entries[2]!.bookmarks, ["Mechanical Plan"]);
});

test("filterSheetJump prioritizes exact label, compact label, page number, and bookmark hits", () => {
  const entries = buildSheetJumpIndex(
    4,
    (i) => ["G-001", "A-101", "A-102", "M-201"][i]!,
    [
      node("Cover Sheet", 0),
      node("Main Lobby Plan", 1),
      node("Enlarged Restrooms", 2),
      node("HVAC Rooftop Schedule", 3),
    ],
  );

  const byCompact = filterSheetJump(entries, "a101");
  assert.equal(byCompact[0]!.label, "A-101");

  const byNum = filterSheetJump(entries, "3");
  assert.equal(byNum[0]!.pageNumber, 3);
  assert.equal(byNum[0]!.label, "A-102");

  const byBm = filterSheetJump(entries, "rooftop");
  assert.equal(byBm.length, 1);
  assert.equal(byBm[0]!.label, "M-201");
});
