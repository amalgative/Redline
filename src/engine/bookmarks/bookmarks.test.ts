import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { applyCollapseState, collapsedKeysOf,
  countTree, flattenTree, insertAt, isPrefix, moveTo, newBookmark, nodeAt,
  remapPages, removeAt, updateAt,
} from "./bookmarks.ts";
import { exportAnnotatedPdf } from "../export/exportPdf.ts";
import { EMPTY_DOC_FLAGS } from "../flags/flags.ts";
import type { OutlineNode } from "../render/PdfRenderer.ts";

/**
 * Editing a PDF's bookmark tree (§25-26, §1438-1462).
 *
 * ⚠ The load-bearing test is the round trip: nothing wrote `/Outlines` before,
 * so editing built on a read-only model would have looked like it worked and
 * lost every change on save.
 */

const bm = (title: string, page: number | null, children: OutlineNode[] = []): OutlineNode =>
  ({ title, pageIndex: page, bold: false, italic: false, children });

const tree = (): OutlineNode[] => [
  bm("Cover", 0),
  bm("Architectural", 1, [bm("A-101", 1), bm("A-102", 2)]),
  bm("Structural", 3),
];

/* ── pure tree ops ───────────────────────────────────────────────────────── */

test("newBookmark defaults to a plain, childless entry", () => {
  const b = newBookmark("A-201", 4);
  assert.deepEqual(b, { title: "A-201", pageIndex: 4, bold: false, italic: false, children: [] });
});

test("nodeAt walks an index path", () => {
  assert.equal(nodeAt(tree(), [1, 1])?.title, "A-102");
  assert.equal(nodeAt(tree(), [9])?.title, undefined);
});

test("insert, rename and remove leave the rest of the tree alone", () => {
  let t = insertAt(tree(), [1, 1], bm("A-101a", 1));
  assert.deepEqual(t[1].children.map((c) => c.title), ["A-101", "A-101a", "A-102"]);
  t = updateAt(t, [1, 1], (n) => ({ ...n, title: "A-101A" }));
  assert.equal(t[1].children[1].title, "A-101A");
  t = removeAt(t, [1, 1]);
  assert.deepEqual(t[1].children.map((c) => c.title), ["A-101", "A-102"]);
  assert.deepEqual(t.map((c) => c.title), ["Cover", "Architectural", "Structural"]);
});

test("deleting a parent takes its branch with it", () => {
  // Promoting orphans would surprise: in a tree UI, deleting a heading means
  // deleting what is under it.
  const t = removeAt(tree(), [1]);
  assert.deepEqual(t.map((c) => c.title), ["Cover", "Structural"]);
  assert.equal(countTree(t), 2);
});

test("the ops never mutate their input", () => {
  const before = tree();
  const snapshot = JSON.stringify(before);
  removeAt(before, [1, 0]);
  insertAt(before, [0], bm("x", 0));
  updateAt(before, [0], (n) => ({ ...n, title: "y" }));
  moveTo(before, [0], [2]);
  assert.equal(JSON.stringify(before), snapshot);
});

test("move reorders and re-parents", () => {
  // "Structural" (index 2) becomes the first child of "Architectural".
  const t = moveTo(tree(), [2], [1, 0]);
  assert.deepEqual(t.map((c) => c.title), ["Cover", "Architectural"]);
  assert.deepEqual(t[1].children.map((c) => c.title), ["Structural", "A-101", "A-102"]);
});

test("⚠ a node cannot be moved into its OWN subtree", () => {
  // Dragging a parent onto its own child detaches the whole branch — silently,
  // because the node still exists, just unreachable. Refused outright.
  const t = moveTo(tree(), [1], [1, 0]);
  assert.deepEqual(t, tree(), "the tree is returned unchanged");
  assert.equal(isPrefix([1], [1, 0]), true);
  assert.equal(isPrefix([1], [2]), false);
});

test("flattenTree yields rows with depth, and honours collapse", () => {
  const all = flattenTree(tree(), new Set());
  assert.deepEqual(all.map((r) => `${r.depth}:${r.node.title}`), [
    "0:Cover", "0:Architectural", "1:A-101", "1:A-102", "0:Structural",
  ]);
  const collapsed = flattenTree(tree(), new Set(["1"]));
  assert.deepEqual(collapsed.map((r) => r.node.title), ["Cover", "Architectural", "Structural"]);
});

/* ── page remapping ──────────────────────────────────────────────────────── */

test("remapPages follows pages that moved", () => {
  // A bookmark pointing at a stale index navigates to the WRONG drawing, which
  // is worse than one that was removed — it looks right.
  const t = remapPages(tree(), (i) => [3, 2, 1, 0][i] ?? null);
  assert.deepEqual(t.map((c) => c.pageIndex), [3, 2, 0]);
  assert.deepEqual(t[1].children.map((c) => c.pageIndex), [2, 1]);
});

test("a bookmark whose page is gone is dropped, but its children are promoted", () => {
  const t = remapPages(tree(), (i) => (i === 1 ? null : i));
  assert.deepEqual(t.map((c) => c.title), ["Cover", "A-102", "Structural"]);
  assert.equal(nodeAt(t, [1])?.pageIndex, 2, "the surviving child kept its page");
});

test("a header bookmark with no destination survives remapping", () => {
  const t = remapPages([bm("Section", null, [bm("A-1", 0)])], () => null);
  assert.equal(t.length, 1);
  assert.equal(t[0].title, "Section");
});

/* ── the round trip that makes editing real ──────────────────────────────── */

async function blank(pages = 4): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]);
  const b = await doc.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

const save = (pdf: ArrayBuffer, marks: OutlineNode[] | null | undefined) =>
  exportAnnotatedPdf(pdf, [], { flags: EMPTY_DOC_FLAGS, markupOutput: "annotations", bookmarks: marks });

/** Read the outline back the way the renderer does. */
async function outlineOf(bytes: Uint8Array) {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const raw = await doc.getOutline();
  const resolve = async (dest: unknown): Promise<number | null> => {
    try {
      const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
      if (!Array.isArray(explicit) || !explicit.length) return null;
      return await doc.getPageIndex(explicit[0] as { num: number; gen: number });
    } catch { return null; }
  };
  type Raw = { title: string; dest?: unknown; bold?: boolean; italic?: boolean; items?: Raw[] };
  const map = async (items: Raw[]): Promise<OutlineNode[]> =>
    Promise.all(items.map(async (it) => ({
      title: it.title, pageIndex: await resolve(it.dest ?? null),
      bold: !!it.bold, italic: !!it.italic,
      children: it.items?.length ? await map(it.items) : [],
    })));
  const out = raw ? await map(raw as Raw[]) : null;
  await doc.loadingTask.destroy();
  return out;
}

test("⚠ a bookmark tree survives a save — the half that made editing possible", async () => {
  const out = await save(await blank(), tree());
  const back = await outlineOf(out);
  assert.ok(back, "the saved file has an outline at all");
  assert.deepEqual(back.map((n) => `${n.title}@${n.pageIndex}`), ["Cover@0", "Architectural@1", "Structural@3"]);
  assert.deepEqual(back[1].children.map((n) => `${n.title}@${n.pageIndex}`), ["A-101@1", "A-102@2"]);
});

test("bold and italic survive too", async () => {
  const out = await save(await blank(), [{ ...bm("Loud", 0), bold: true, italic: true }]);
  const back = await outlineOf(out);
  assert.equal(back![0].bold, true);
  assert.equal(back![0].italic, true);
});

test("an empty tree CLEARS the outline — what deleting the last bookmark means", async () => {
  const withOne = await save(await blank(), tree());
  const ab = withOne.buffer.slice(withOne.byteOffset, withOne.byteOffset + withOne.byteLength) as ArrayBuffer;
  assert.ok(await outlineOf(withOne));
  const cleared = await save(ab, []);
  assert.equal(await outlineOf(cleared), null);
});

test("undefined leaves the document's own outline untouched", async () => {
  const withOne = await save(await blank(), tree());
  const ab = withOne.buffer.slice(withOne.byteOffset, withOne.byteOffset + withOne.byteLength) as ArrayBuffer;
  // The common path: a save that never touched bookmarks must not rewrite them,
  // since our model drops colours, actions and open/closed state.
  const again = await save(ab, undefined);
  const back = await outlineOf(again);
  assert.deepEqual(back!.map((n) => n.title), ["Cover", "Architectural", "Structural"]);
});

test("a destination page that no longer exists is dropped, not written dangling", async () => {
  const out = await save(await blank(2), [bm("Off the end", 9), bm("Fine", 1)]);
  const back = await outlineOf(out);
  assert.deepEqual(back!.map((n) => `${n.title}@${n.pageIndex}`), ["Off the end@null", "Fine@1"]);
});

// ── §1453 Save Collapse State ───────────────────────────────────────────────

/**
 * ⚠ Tested as a ROUND TRIP through both functions wherever possible: they are
 * inverses, and the failure that matters is them disagreeing about the key
 * scheme — which a test of either one alone cannot see.
 */

/** ⚠ Distinct from `bm` above: these tests care about `collapsed`, which that
 *  helper has no parameter for, and about children far more than pages. */
const node = (title: string, children: OutlineNode[] = [], over: Partial<OutlineNode> = {}): OutlineNode =>
  ({ title, pageIndex: 0, bold: false, italic: false, children, ...over });

test("§1453 — applyCollapseState marks exactly the keyed nodes", () => {
  const tree = [node("A", [node("A1"), node("A2", [node("A2a")])]), node("B", [node("B1")])];
  const out = applyCollapseState(tree, new Set(["0.1", "1"]));
  assert.equal(out[0].collapsed, undefined, "A was not keyed");
  assert.equal(out[0].children[1].collapsed, true, "A2 was keyed");
  assert.equal(out[1].collapsed, true, "B was keyed");
});

test("⚠⚠ the two functions are INVERSES — the key scheme must agree", () => {
  // The failure a one-sided test cannot see: save writes "0.1", read looks for
  // "1.0", and the state is silently lost on every reopen.
  const tree = [node("A", [node("A1"), node("A2", [node("A2a", [node("deep")])])]), node("B", [node("B1")])];
  const keys = new Set(["0.1", "0.1.0", "1"]);
  assert.deepEqual(collapsedKeysOf(applyCollapseState(tree, keys)), keys);
});

test("⚠ a LEAF is never collapsed — /Count cannot express it", () => {
  // Recording it would round-trip a state the file has no way to carry, so the
  // panel and the document would disagree after one save.
  const out = applyCollapseState([node("Leaf")], new Set(["0"]));
  assert.equal(out[0].collapsed, undefined);
  assert.deepEqual(collapsedKeysOf(out), new Set());
});

test("⚠ an empty key set CLEARS a previously collapsed node", () => {
  // Expanding everything and saving must actually save "everything open",
  // rather than leaving the old flags in place.
  const tree = [node("A", [node("A1")], { collapsed: true })];
  assert.equal(applyCollapseState(tree, new Set())[0].collapsed, undefined);
});

test("⚠ absent rather than false — an untouched tree gains no keys", () => {
  const out = applyCollapseState([node("A", [node("A1")])], new Set());
  assert.equal("collapsed" in out[0], false, "writing false would churn every tree ever read");
});

test("collapsedKeysOf ignores a collapsed flag on a childless node", () => {
  // Defensive: such a tree can only come from a hand-edited file, and treating
  // it as collapsed would hide nothing while making the panel disagree.
  assert.deepEqual(collapsedKeysOf([node("Leaf", [], { collapsed: true })]), new Set());
});
