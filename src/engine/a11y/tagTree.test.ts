import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName } from "pdf-lib";
import { pdfText } from "../pdfText.ts";
import { applyStructTagEdits, readStructTagTreeInfo, syncReadingOrderToTagTree } from "./tagTree.ts";

const readStructTagTree = async (bytes: Uint8Array | ArrayBuffer) => (await readStructTagTreeInfo(bytes)).nodes;

test("readStructTagTree inspects /StructTreeRoot and applyStructTagEdits updates /S, /Alt, and sibling order", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const ctx = doc.context;

  const root = ctx.obj({ Type: PDFName.of("StructTreeRoot") });
  const rootRef = ctx.register(root);
  const fig = ctx.obj({
    Type: PDFName.of("StructElem"),
    S: PDFName.of("Figure"),
    Alt: pdfText("Site Plan Sheet"),
    P: rootRef,
  });
  const figRef = ctx.register(fig);
  const para = ctx.obj({
    Type: PDFName.of("StructElem"),
    S: PDFName.of("P"),
    T: pdfText("Note 1"),
    P: rootRef,
  });
  const paraRef = ctx.register(para);
  root.set(PDFName.of("K"), ctx.obj([figRef, paraRef]));
  doc.catalog.set(PDFName.of("StructTreeRoot"), rootRef);

  const bytes = await doc.save();
  const tree = await readStructTagTree(bytes);
  assert.equal(tree.length, 2);
  assert.equal(tree[0]!.role, "Figure");
  assert.equal(tree[0]!.alt, "Site Plan Sheet");
  assert.equal(tree[1]!.role, "P");
  assert.equal(tree[1]!.title, "Note 1");

  const updated = await applyStructTagEdits(bytes, {
    roleEdits: { [tree[1]!.path]: "H2" },
    altEdits: { [tree[0]!.path]: "Updated Plan Sheet", [tree[1]!.path]: "Section Header" },
    moves: [{ path: tree[0]!.path, direction: 1 }],
  });
  assert.equal(updated.updatedCount, 4);

  const treeAfter = await readStructTagTree(updated.bytes);
  assert.equal(treeAfter.length, 2);
  assert.equal(treeAfter[0]!.role, "H2");
  assert.equal(treeAfter[0]!.alt, "Section Header");
  assert.equal(treeAfter[1]!.role, "Figure");
  assert.equal(treeAfter[1]!.alt, "Updated Plan Sheet");

  const cleared = await applyStructTagEdits(updated.bytes, {
    altEdits: { [treeAfter[1]!.path]: "" },
  });
  const treeCleared = await readStructTagTree(cleared.bytes);
  assert.equal(treeCleared[1]!.alt, "");
});

test("applyStructTagEdits supports adding, deleting, artifact marking, and syncReadingOrderToTagTree", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const untagged = await doc.save();

  const created = await applyStructTagEdits(untagged, {
    adds: [
      { parentPath: "", role: "H1", title: "Second Section", alt: "Heading alt" },
      { parentPath: "", role: "P", title: "First Block" },
    ],
  });
  assert.equal(created.updatedCount, 2);
  let tree = await readStructTagTree(created.bytes);
  assert.equal(tree.length, 2);
  assert.equal(tree[0]!.role, "H1");
  assert.equal(tree[1]!.role, "P");

  // Reorder via visual reading order blocks
  const synced = await syncReadingOrderToTagTree(created.bytes, {
    0: ["First Block body text", "Second Section overview"],
  });
  assert.ok(synced.movedCount >= 1);
  tree = await readStructTagTree(synced.bytes);
  assert.equal(tree[0]!.title, "First Block");
  assert.equal(tree[1]!.title, "Second Section");

  // Artifact mark + delete
  const remediated = await applyStructTagEdits(synced.bytes, {
    artifacts: [tree[0]!.path],
    deletes: [tree[1]!.path],
  });
  const finalTree = await readStructTagTree(remediated.bytes);
  assert.equal(finalTree.length, 1);
  assert.equal(finalTree[0]!.role, "Artifact");
  void page;
});

test("applyStructTagEdits updates /T titles and attaches /Pg on newly added nodes", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  doc.addPage([612, 792]);
  const untagged = await doc.save();

  const created = await applyStructTagEdits(untagged, {
    adds: [
      { parentPath: "", role: "H1", title: "Cover Heading", pageIdx: 0 },
      { parentPath: "", role: "H2", title: "Sheet 2", pageIdx: 1 },
    ],
  });
  assert.equal(created.updatedCount, 2);
  let tree = await readStructTagTree(created.bytes);
  assert.equal(tree[0]!.pgIndex, 0);
  assert.equal(tree[1]!.pgIndex, 1);

  const edited = await applyStructTagEdits(created.bytes, {
    titleEdits: {
      [tree[0]!.path]: "Updated Cover",
      [tree[1]!.path]: "",
    },
  });
  assert.equal(edited.updatedCount, 2);
  tree = await readStructTagTree(edited.bytes);
  assert.equal(tree[0]!.title, "Updated Cover");
  assert.equal(tree[1]!.title, "");
});
