import test from "node:test";
import assert from "node:assert/strict";
import type { TextRun } from "../render/PdfRenderer";
import { buildReadingOrder } from "./readingOrder";
import { useReadAloudStore } from "../../state/readAloudStore";

test("buildReadingOrder groups adjacent lines into paragraphs and separates spaced headings", () => {
  const runs: TextRun[] = [
    { str: "Section 1:", x: 72, y: 720, width: 80, height: 18 },
    { str: "Overview", x: 158, y: 720, width: 70, height: 18 },
    { str: "First line of body paragraph.", x: 72, y: 680, width: 180, height: 10 },
    { str: "Second line continues closely.", x: 72, y: 666, width: 185, height: 10 },
    { str: "Separate second paragraph.", x: 72, y: 630, width: 160, height: 10 },
  ];

  const blocks = buildReadingOrder(runs, 0);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0]!.index, 1);
  assert.equal(blocks[0]!.text, "Section 1: Overview");
  assert.equal(blocks[1]!.text, "First line of body paragraph. Second line continues closely.");
  assert.equal(blocks[2]!.text, "Separate second paragraph.");
  assert.ok(blocks[1]!.rect.height >= 20);
});

test("buildReadingOrder reads spanning title first, then left column top-to-bottom, then right column", () => {
  const runs: TextRun[] = [
    // Spanning banner at top
    { str: "GENERAL STRUCTURAL NOTES", x: 72, y: 740, width: 420, height: 14 },
    // Left column (x ~ 72..240)
    { str: "1. Concrete shall achieve 4000 psi.", x: 72, y: 680, width: 160, height: 10 },
    { str: "Verify mix before pour.", x: 72, y: 667, width: 140, height: 10 },
    { str: "2. Reinforcing steel ASTM A615.", x: 72, y: 630, width: 155, height: 10 },
    // Right column (x ~ 320..490), interleaved in Y with left column
    { str: "3. Structural steel A992.", x: 320, y: 680, width: 140, height: 10 },
    { str: "Shop prime all members.", x: 320, y: 667, width: 145, height: 10 },
    { str: "4. Anchors per Hilti ESR.", x: 320, y: 630, width: 150, height: 10 },
  ];

  const blocks = buildReadingOrder(runs, 2);
  assert.equal(blocks.length, 5);
  assert.equal(blocks[0]!.text, "GENERAL STRUCTURAL NOTES");
  assert.match(blocks[1]!.text, /^1\. Concrete/);
  assert.match(blocks[2]!.text, /^2\. Reinforcing/);
  assert.match(blocks[3]!.text, /^3\. Structural/);
  assert.match(blocks[4]!.text, /^4\. Anchors/);
  assert.equal(blocks[0]!.page, 2);
});

test("buildReadingOrder returns empty array for empty or whitespace-only runs", () => {
  assert.deepEqual(buildReadingOrder([], 0), []);
  assert.deepEqual(buildReadingOrder([{ str: "   ", x: 10, y: 10, width: 10, height: 10 }], 0), []);
});

test("useReadAloudStore reorderPageBlock and resetPageOrder update indices and track active block", () => {
  const blocks = buildReadingOrder(
    [
      { str: "First heading", x: 72, y: 740, width: 120, height: 18 },
      { str: "Second paragraph", x: 72, y: 690, width: 140, height: 10 },
      { str: "Third note", x: 72, y: 650, width: 110, height: 10 },
    ],
    0,
  );
  assert.equal(blocks.length, 3);
  const st = useReadAloudStore.getState();
  st.clearDocBlocks("doc-test");
  st.setPageBlocks("doc-test", 0, blocks);
  useReadAloudStore.setState({ docId: "doc-test", page: 0, blockIndex: 0 });

  st.reorderPageBlock("doc-test", 0, 0, 2);
  const reordered = useReadAloudStore.getState().getPageBlocks("doc-test", 0);
  assert.equal(reordered[0]!.text, "Second paragraph");
  assert.equal(reordered[0]!.index, 1);
  assert.equal(reordered[2]!.text, "First heading");
  assert.equal(reordered[2]!.index, 3);
  assert.equal(useReadAloudStore.getState().blockIndex, 2);

  st.resetPageOrder("doc-test", 0);
  const reset = useReadAloudStore.getState().getPageBlocks("doc-test", 0);
  assert.equal(reset.length, 0);
  assert.equal(useReadAloudStore.getState().customOrderPages["doc-test:0"], undefined);
});
