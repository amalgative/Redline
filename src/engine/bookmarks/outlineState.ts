import { docRegistry } from "../documents/registry";
import { bus } from "../../ipc/bus";
import type { OutlineNode } from "../render/PdfRenderer";

/**
 * The document's CURRENT bookmark outline — the edited one when it has been
 * edited, the file's own otherwise.
 *
 * ⚠ **`rt.outline` is the live tree; the renderer only knows the file's
 * original.** `DocRuntime.outline` starts `undefined` (not fetched), becomes
 * the fetched tree or `null`, and is then mutated in place by the Bookmarks
 * panel. Reading `renderer.getOutline()` directly therefore returns the
 * PRE-EDIT outline once anything has been renamed, added or moved — and it
 * returns it happily, with no error and a perfectly plausible shape.
 *
 * That was a live defect in `doc.getOutline`, which is why this exists rather
 * than each caller doing it.
 */
export async function currentOutline(docId: string): Promise<OutlineNode[] | null> {
  const rt = docRegistry.get(docId);
  if (!rt) throw new Error(`Document ${docId} has no runtime — it is not open.`);
  if (rt.outline !== undefined) return rt.outline;
  /**
   * Not fetched yet: fetch once and cache, exactly as the panel does on mount.
   *
   * ⚠⚠ **A READ THAT FAILED IS NOT AN OUTLINE THAT IS EMPTY, AND THIS LINE USED
   * TO SAY IT WAS.** It was `.catch(() => null)`, and the null was CACHED — so a
   * document whose outline we could not read became, permanently for that
   * session, a document with no bookmarks. `editOutline` below then edits FROM
   * that value and a save bakes the result; see the note there.
   *
   * ⚠ The rejection is safe to propagate: every caller is a conductor action
   * (`bookmark.list`, `bookmark.create`, `bookmark.move`), and
   * `conductor.dispatch` turns a throw into `{ ok: false, error }`. The action
   * now reports that it could not read the outline instead of answering "none".
   */
  const fetched = await rt.renderer.getOutline();
  rt.outline = fetched ?? null;
  return rt.outline;
}

/**
 * Apply an edit to the outline and mark it edited.
 *
 * ⚠⚠ **`outlineEdited` is the gate that makes a save bake `/Outlines`.**
 * Without it the edit lives only in this session's cache and is lost the
 * moment the file is written — the panel's own comment calls that "exactly the
 * trap of building editing on a read-only model". An action that mutated
 * `rt.outline` and forgot the flag would look completely correct until the
 * user saved.
 *
 * ⚠ The outline is loaded FIRST. `rt.outline` is `undefined` before anything
 * fetches it, and editing from `[]` would silently discard every bookmark the
 * file already had. The panel fetches on mount; an action has no mount.
 */
export async function editOutline(
  docId: string,
  fn: (tree: OutlineNode[]) => OutlineNode[],
): Promise<OutlineNode[]> {
  const rt = docRegistry.get(docId);
  if (!rt) throw new Error(`Document ${docId} has no runtime — it is not open.`);
  /**
   * ⚠⚠ **AN EMPTY OUTLINE THIS FUNCTION DID NOT FETCH IS RE-READ BEFORE IT IS
   * EDITED FROM.** `rt.outline` is written by three places, and two of them —
   * `BookmarksPanel.tsx`'s mount effect and `App.tsx`'s bookmarks-to-labels
   * command — still store `null` when the read FAILS. From here that null is
   * indistinguishable from a document that genuinely has no bookmarks, and the
   * difference is a saved file: `fn` runs over `[]`, `outlineEdited` is set, and
   * `exportAnnotatedPdf` bakes an `/Outlines` holding only the new node.
   *
   * So the destructive case is confirmed at the point of the decision rather
   * than trusted from the cache. A throw here propagates and the edit does not
   * happen — which is the whole point: nothing is written over an outline we
   * could not read.
   *
   * ⚠ `!rt.outlineEdited` is load-bearing. Without it, a user who DELETED every
   * bookmark and then added one would have the file's originals read back and
   * resurrected — the guard would undo a deliberate edit.
   *
   * ⚠ `cached` is load-bearing too: when `currentOutline` fetched the value
   * itself just above, it has already propagated any failure, and a second read
   * would only cost a round trip.
   */
  const cached = rt.outline !== undefined;
  let before = (await currentOutline(docId)) ?? [];
  if (cached && !rt.outlineEdited && before.length === 0) {
    before = (await rt.renderer.getOutline()) ?? [];
  }
  const next = fn(before);
  rt.outline = next;
  rt.outlineEdited = true;
  // ⚠⚠ NOTIFY. `rt.outline` sits on the imperative `docRegistry`, not in a
  // store, so mutating it re-renders nothing — the Bookmarks panel only
  // refreshed when IT made the edit. A `bookmark.create` dispatched from the
  // conductor (the AI, the MCP bridge, an Action Wizard macro) therefore wrote
  // a real bookmark and left the panel showing "No bookmarks in this document".
  // Measured, not theorised: the outline held the node and the panel said none.
  //
  // ⚠ Emitted HERE rather than in each action, so an action added later cannot
  // forget it — the same reason `currentOutline` exists instead of every caller
  // resolving the live tree itself.
  bus.emit("bookmarks:changed", { docId });
  return next;
}
