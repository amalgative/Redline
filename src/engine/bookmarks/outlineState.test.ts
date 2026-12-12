import { test } from "node:test";
import assert from "node:assert/strict";
import { docRegistry } from "../documents/registry.ts";
import { bus } from "../../ipc/bus.ts";
import { currentOutline, editOutline } from "./outlineState.ts";
import type { OutlineNode } from "../render/PdfRenderer.ts";

/**
 * The outline lives on the IMPERATIVE `docRegistry`, not in a store — so
 * mutating it re-renders nothing on its own.
 *
 * ⚠⚠ **Measured 2026-07-28:** `bookmark.create` dispatched from the conductor
 * wrote a real bookmark (`rt.outline` held it, `outlineEdited` was true) and the
 * Bookmarks panel went on showing *"No bookmarks in this document."* The panel
 * only re-rendered when IT made the edit. Since §H1.8 the AI, the MCP bridge and
 * Action Wizard macros all dispatch the same action, so that stale view is what
 * every one of them would have produced.
 */

const DOC = "outline-test-doc";

function seed(outline: OutlineNode[] | undefined) {
  docRegistry.set(DOC, {
    // Only the fields this module touches; the rest of DocRuntime is unused here.
    renderer: { getOutline: async () => outline ?? null },
    outline,
    outlineEdited: false,
  } as never);
}

const node = (title: string): OutlineNode => ({
  title,
  pageIndex: 0,
  bold: false,
  italic: false,
  children: [],
});

test("⚠⚠ editOutline EMITS bookmarks:changed — nothing else tells a panel to re-read", async () => {
  seed([]);
  const seen: string[] = [];
  const off = bus.on("bookmarks:changed", ({ docId }) => seen.push(docId));
  try {
    await editOutline(DOC, (t) => [...t, node("Cover Sheet")]);
    assert.deepEqual(seen, [DOC], "no notification — a conductor edit leaves every panel stale");
  } finally {
    off();
  }
});

test("⚠ the edit is applied and MARKED edited — the flag is what makes a save bake /Outlines", async () => {
  seed([]);
  const next = await editOutline(DOC, (t) => [...t, node("Sheet A-101")]);
  assert.equal(next.length, 1);
  const rt = docRegistry.get(DOC) as unknown as { outline: OutlineNode[]; outlineEdited: boolean };
  assert.equal(rt.outline.length, 1);
  assert.equal(rt.outlineEdited, true, "without this the edit is lost on save");
});

test("⚠ an unfetched outline is LOADED first — editing from [] would discard the file's own", async () => {
  // `rt.outline` is `undefined` before anything fetches it. An action has no
  // mount, so it cannot rely on the panel having fetched.
  seed(undefined);
  const rt = docRegistry.get(DOC) as unknown as { renderer: { getOutline: () => Promise<OutlineNode[]> } };
  rt.renderer.getOutline = async () => [node("From the file")];
  const next = await editOutline(DOC, (t) => [...t, node("Added")]);
  assert.deepEqual(next.map((n) => n.title), ["From the file", "Added"], "the file's own bookmarks were discarded");
});

/**
 * ## ⚠⚠⚠ A READ THAT FAILED IS NOT AN OUTLINE THAT IS EMPTY
 *
 * `currentOutline` carried `.catch(() => null)` and CACHED that null on
 * `rt.outline`. Three consequences, and the third is the one that costs a file:
 *
 * 1. `bookmark.list` answers "this document has no bookmarks" for a document
 *    whose bookmarks we merely could not read. The caller cannot tell.
 * 2. `editOutline` then reads that cached null, starts from `[]`, and sets
 *    `outlineEdited` — the gate on both save paths, `App.tsx` and `conductor/actions.ts`:
 *    `bookmarks: rt.outlineEdited ? rt.outline ?? [] : undefined`.
 * 3. The next save passes `bookmarks: rt.outline ?? []` to `exportAnnotatedPdf`,
 *    which bakes `/Outlines` containing ONLY the new node. Every bookmark the
 *    file had, gone, in the user's own file.
 *
 * This is the shape `engine/settings/schema.ts` names at the top: a fabricated
 * empty value that a writer cannot distinguish from a real one. The module's own
 * comment already warned that "editing from `[]` would silently discard every
 * bookmark the file already had" — for the `undefined` case. The `catch` case
 * produced the identical `[]` and was not covered.
 */

test("⚠⚠ a getOutline that THROWS must not read as 'this document has no bookmarks'", async () => {
  seed(undefined);
  const rt = docRegistry.get(DOC) as unknown as { renderer: { getOutline: () => Promise<OutlineNode[]> } };
  rt.renderer.getOutline = async () => {
    throw new Error("outline stream is damaged");
  };
  await assert.rejects(
    () => currentOutline(DOC),
    /outline stream is damaged/,
    "a failed read answered `null` — indistinguishable from a document with no bookmarks",
  );
  const live = docRegistry.get(DOC) as unknown as { outline: OutlineNode[] | null | undefined };
  assert.equal(live.outline, undefined, "the failure was CACHED, so nothing will ever retry it");
});

test("⚠⚠ editOutline REFUSES over a cached-empty outline the renderer cannot confirm", async () => {
  // A poisoned cache: `BookmarksPanel.tsx` and `App.tsx` both write `null` here
  // on a failed read, so `editOutline` cannot trust an empty value it did not
  // fetch itself. It re-reads before editing FROM it.
  seed(undefined);
  const rt = docRegistry.get(DOC) as unknown as {
    renderer: { getOutline: () => Promise<OutlineNode[]> };
    outline: OutlineNode[] | null;
    outlineEdited: boolean;
  };
  rt.outline = null; // ← what a failed read leaves behind elsewhere
  rt.renderer.getOutline = async () => {
    throw new Error("outline stream is damaged");
  };
  await assert.rejects(() => editOutline(DOC, (t) => [...t, node("Added")]), /outline stream is damaged/);
  assert.equal(rt.outlineEdited, false, "⚠⚠ the save gate was armed over an outline we could not read");
  assert.equal(rt.outline, null, "the tree was replaced by the single new node");
});

test("⚠ a document that genuinely has no bookmarks still edits — the guard must not block the real case", async () => {
  seed(undefined);
  const rt = docRegistry.get(DOC) as unknown as {
    renderer: { getOutline: () => Promise<OutlineNode[] | null> };
    outline: OutlineNode[] | null;
    outlineEdited: boolean;
  };
  rt.outline = null; // cached, and TRUE: the file has none
  rt.renderer.getOutline = async () => null;
  const next = await editOutline(DOC, (t) => [...t, node("First")]);
  assert.deepEqual(next.map((n) => n.title), ["First"]);
  assert.equal(rt.outlineEdited, true);
});

test("⚠ deleting every bookmark is NOT re-verified — an edited empty tree stays empty", async () => {
  // Otherwise the re-read above would resurrect the file's own bookmarks the
  // moment a user emptied the tree and added one back.
  seed([node("From the file")]);
  await editOutline(DOC, () => []);
  const next = await editOutline(DOC, (t) => [...t, node("Only this")]);
  assert.deepEqual(next.map((n) => n.title), ["Only this"], "the deleted bookmarks came back");
});

test("⚠ the notification names the DOCUMENT — a panel showing another doc must ignore it", async () => {
  seed([]);
  const seen: { docId: string }[] = [];
  const off = bus.on("bookmarks:changed", (e) => seen.push(e));
  try {
    await editOutline(DOC, (t) => t);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].docId, DOC);
  } finally {
    off();
  }
});

test("⚠ currentOutline returns the EDITED tree, not the renderer's original", async () => {
  // The defect this module was extracted for: `renderer.getOutline()` returns
  // the PRE-EDIT outline, happily and with a plausible shape.
  seed([]);
  await editOutline(DOC, () => [node("Edited")]);
  const live = await currentOutline(DOC);
  assert.deepEqual(live?.map((n) => n.title), ["Edited"]);
});
