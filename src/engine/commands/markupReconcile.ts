import type { Markup, MarkupId } from "../scene/markup";
import { sceneOf, useSceneStore } from "../../state/sceneStore";

/**
 * Undo that leaves other people's markups alone — `spec_hard.md` §H12.2.
 *
 * ## ⚠⚠⚠ THE DEFECT THIS EXISTS FOR, AND IT IS LIVE TODAY
 *
 * Three places used to undo by writing a markup array **captured when the
 * command was constructed**:
 *
 * | | |
 * |---|---|
 * | `ReorderMarkupsCommand` | z-order, before/after full arrays |
 * | `RestoreCommitCommand` | §H2.6 version checkout |
 * | `pageCommands.ts`'s `restore()` | **every page command's undo** |
 *
 * A stale array does not just restore what the command changed — **it deletes
 * everything that has appeared since.** Single-user nothing else writes between
 * a `do` and its `undo`, so it has never been visible. ⚠⚠ It is why
 * `flatten/flattenRun.ts` and `state/eraseStore.ts` keep byte snapshots OUTSIDE
 * the undo stack rather than pushing a `Command` — two features have already
 * worked around it without naming it. **Collaboration does not create this
 * problem; it makes it constant**, and there ⌘Z would delete a colleague's work.
 *
 * ## ⚠⚠ THE DISTINCTION THAT DECIDES WHICH SITES ARE WRONG
 *
 * **Not "calls `setMarkups`" — "writes a snapshot captured earlier".**
 * `applyModel`, `CropPagesCommand.do` and `PastePagesCommand.do` all write the
 * whole array too, and all three are CORRECT: they read the current markups and
 * write a transform of them, so anything that arrived in between is carried
 * along. ▶ A first pass over this file counted six sites by grepping for
 * `setMarkups`; three of them were never stale. **Grep found the shape, not the
 * defect.**
 *
 * ⚠ So this helper also writes one array — deliberately. What makes it safe is
 * that the array is DERIVED FROM THE CURRENT ONE, not from a snapshot.
 */

/**
 * The document as it should look after moving from `from` to `to`, **touching
 * only the ids those two snapshots know about**.
 *
 * - an id in `to` → present, with `to`'s version
 * - an id in `from` but not in `to` → removed (the command had added it)
 * - an id in neither → **left exactly where it is**, which is the whole point
 *
 * ⚠⚠⚠ **`from` IS THE COMMAND'S OWN SNAPSHOT, NEVER `sceneOf(...).markups`.**
 * Passing the live array makes every foreign markup "owned", so every foreign
 * markup is removed — **a whole-array restore wearing this function's name**,
 * which is the bug it exists to fix, reintroduced through its own API. ▶ Caught
 * by writing it that way once; pinned by a test.
 *
 * ⚠ Passing `[]` means "restore these and remove nothing", which is right for a
 * command that never creates a markup — most of them.
 *
 * ⚠⚠ **Order is restored by PERMUTING THE SLOTS the owned ids already occupy**,
 * so a foreign markup keeps its index rather than being pushed to one end.
 * z-order between an owned and a foreign markup is undefined either way; what
 * would be visible is a colleague's cloud jumping to the front of the sheet
 * because somebody pressed ⌘Z.
 */
export function reconciled(
  current: readonly Markup[],
  from: readonly Markup[],
  to: readonly Markup[],
): Markup[] {
  const toById = new Map<MarkupId, Markup>(to.map((m) => [m.id, m]));
  const fromIds = new Set<MarkupId>(from.map((m) => m.id));
  const owned = (id: MarkupId) => toById.has(id) || fromIds.has(id);

  /* The owned markups in `to`'s order — including ones not currently present,
     which is how a page-delete undo brings its markups back. */
  const queue = to.map((m) => m);
  let qi = 0;

  const next: Markup[] = [];
  for (const m of current) {
    if (!owned(m.id)) {
      next.push(m);
      continue;
    }
    /* ⚠ An owned SLOT takes the next owned markup, whichever id that is. When
       `to` holds fewer than the document does, the surplus slots collapse —
       and that collapse IS the removal. */
    if (qi < queue.length) next.push(queue[qi++]);
  }
  /* ⚠ Anything `to` still owes goes on the end: it was not in the document, so
     it has no slot to be permuted into. A restored page's markups land above
     the sheet rather than at their old depth — visible, and much better than
     the alternative, which is not restoring them. */
  while (qi < queue.length) next.push(queue[qi++]);
  return next;
}

/** {@link reconciled}, applied to the live scene. */
export function reconcileMarkups(docId: string, from: readonly Markup[], to: readonly Markup[]): void {
  const current = sceneOf(useSceneStore.getState(), docId).markups;
  useSceneStore.getState().setMarkups(docId, reconciled(current, from, to));
}
