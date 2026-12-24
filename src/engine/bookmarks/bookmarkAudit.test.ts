import { test } from "node:test";
import assert from "node:assert/strict";
import type { OutlineNode } from "../render/PdfRenderer.ts";
import {
  auditBookmarks,
  bookmarksToCsv,
  bookmarksToMarkdown,
  buildBookmarksFromPageLabels,
  repairBookmarks,
} from "./bookmarkAudit.ts";

const node = (title: string, pageIndex: number | null, children: OutlineNode[] = []): OutlineNode => ({
  title,
  pageIndex,
  bold: false,
  italic: false,
  children,
});

test("auditBookmarks returns zero findings for empty and clean outlines", () => {
  assert.deepEqual(auditBookmarks([], 5), {
    total: 0,
    findings: [],
    counts: { blankTitle: 0, missingTarget: 0, outOfRange: 0, duplicateTitle: 0 },
  });

  // Parent section heading with pageIndex: null must NOT be flagged as missing-target.
  const clean: OutlineNode[] = [
    node("Architectural", null, [
      node("A101 — Floor Plan", 0),
      node("A102 — Roof Plan", 1),
    ]),
    node("Structural", null, [
      node("S101 — Foundation", 2),
    ]),
  ];
  const rep = auditBookmarks(clean, 3);
  assert.equal(rep.total, 5);
  assert.equal(rep.findings.length, 0);
});

test("auditBookmarks detects blank title, leaf missing target, out-of-range pages, and duplicate siblings", () => {
  const tree: OutlineNode[] = [
    node("   ", 0),
    node("Orphan Leaf", null),
    node("Too Low", -1),
    node("Too High", 5),
    node("Section", 0, [
      node("Detail", 1),
      node("detail", 2),
    ]),
  ];
  const rep = auditBookmarks(tree, 4);
  assert.equal(rep.total, 7);
  assert.deepEqual(rep.counts, {
    blankTitle: 1,
    missingTarget: 1,
    outOfRange: 2,
    duplicateTitle: 1,
  });
  assert.deepEqual(
    rep.findings.map((f) => f.kind),
    ["blank-title", "missing-target", "out-of-range", "out-of-range", "duplicate-title"],
  );
  assert.deepEqual(rep.findings[4]?.path, [4, 1]);
});

test("bookmarksToMarkdown and bookmarksToCsv format nested outlines and neutralize CSV formulas", () => {
  const tree: OutlineNode[] = [
    node("Division 01", null, [
      node("General, \"Notes\"", 0),
      node("=SUM(A1:A2)", 2),
    ]),
  ];
  const md = bookmarksToMarkdown(tree, (p) => `A-${101 + p}`);
  assert.equal(
    md,
    "- Division 01\n  - General, \"Notes\" (p. A-101)\n  - =SUM(A1:A2) (p. A-103)\n",
  );

  const csv = bookmarksToCsv(tree, (p) => `A-${101 + p}`);
  assert.equal(
    csv,
    "Depth,Path,Title,Page\r\n" +
      "0,0,Division 01,\r\n" +
      "1,0.0,\"General, \"\"Notes\"\"\",A-101\r\n" +
      "1,0.1,'=SUM(A1:A2),A-103\r\n",
  );
});

test("repairBookmarks removes broken leaves, clears bad parent targets, trims, and deduplicates siblings", () => {
  const dirty: OutlineNode[] = [
    node("   ", 0), // blank leaf -> removed
    node("Orphan", null), // missing target leaf -> removed
    node("OutOfRange", 9), // out-of-range leaf -> removed
    node("  Parent  ", 99, [
      node("Detail", 0),
      node("detail", 1),
      node("DETAIL ", 2),
    ]),
  ];
  const res = repairBookmarks(dirty, 3);
  assert.equal(res.removed, 3);
  assert.equal(res.clearedTargets, 1);
  assert.equal(res.trimmed, 2);
  assert.equal(res.renamed, 2);
  assert.equal(res.tree.length, 1);
  assert.equal(res.tree[0]?.title, "Parent");
  assert.equal(res.tree[0]?.pageIndex, null);
  assert.deepEqual(
    res.tree[0]?.children.map((c) => c.title),
    ["Detail", "detail (2)", "DETAIL (3)"],
  );
  assert.equal(auditBookmarks(res.tree, 3).findings.length, 0);
});

test("buildBookmarksFromPageLabels generates flat outline using resolved labels", () => {
  const out = buildBookmarksFromPageLabels(3, (p) => (p === 0 ? "A1.01" : p === 1 ? "2" : ""));
  assert.deepEqual(
    out.map((n) => ({ title: n.title, pageIndex: n.pageIndex })),
    [
      { title: "A1.01", pageIndex: 0 },
      { title: "Page 2", pageIndex: 1 },
      { title: "Page 3", pageIndex: 2 },
    ],
  );
});
