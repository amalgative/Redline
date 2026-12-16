import type { Markup } from "../scene/markup";
import type { PageEntry } from "../../state/pageModelStore";

/**
 * Flatten / Unflatten markups (Feature_list.md §295, §297, §400).
 *
 * §295: "Flattens markups in the current document, moving them from the markup
 * stream into the main body of the PDF, rendering them uneditable."
 * §297: "Recovers markups that have previously been flattened, **if Allow Markup
 * Recovery was selected** when the markups were originally flattened."
 *
 * ⚠ **Recovery is opt-in at flatten time, and the spec makes it so.** That is not
 * a limitation we invented: once markups are in the content stream they are
 * drawing operators like any other, indistinguishable from the sheet itself.
 * Nothing can recover them unless something was kept aside first.
 *
 * ⚠ **Flattening bakes the WHOLE document, not just the markups.** It runs the
 * real exporter, which also flattens page order, rotation, crops and labels into
 * the bytes — that is what makes the result a plain PDF. So the page model must
 * be reset to identity afterwards: the bytes now embody it, and leaving the old
 * model in place would apply every reorder a second time.
 *
 * This module is the pure half — what to flatten, and what to keep for recovery.
 * Baking the bytes and reloading the renderer is the caller's job, next to the
 * other document operations.
 */

/** Which markups a Flatten applies to (§295 is document-wide; the menu also
 *  offers the narrower scopes the Markups List and canvas selection imply). */
export type FlattenScope =
  | { kind: "all" }
  | { kind: "page"; page: number }
  | { kind: "selection"; ids: readonly string[] };

/**
 * Everything needed to put a flattened document back exactly as it was.
 *
 * ⚠ It holds the PRE-FLATTEN BYTES, not a description of what changed. Removing
 * baked content by editing the stream would mean identifying which operators
 * came from a markup — the same problem that makes recovery impossible in the
 * first place. Keeping the original is the only exact inverse.
 */
export interface FlattenRecovery {
  /** Pre-flatten bytes when captured in-session with unbaked page-model state; null for persisted PDF recovery. */
  bytes: ArrayBuffer | null;
  /** The markups that were removed from the scene. */
  markups: Markup[];
  /** The page model before a same-session bake, or null when loaded from persisted PDF recovery. */
  pageModel: PageEntry[] | null;
  /** For the menu item's label — "Unflatten 12 markups". */
  count: number;
}

/**
 * Split a scene's markups into the ones a Flatten consumes and the ones that
 * stay editable.
 *
 * ⚠ Order is preserved in both halves. `remaining` keeps its relative z-order so
 * nothing jumps in front of anything else, and `toFlatten` keeps its own so the
 * bake draws them in the order they were stacked — flattening a document is not
 * an excuse to reshuffle it.
 */
export function partitionForFlatten(
  markups: readonly Markup[],
  scope: FlattenScope,
): { toFlatten: Markup[]; remaining: Markup[] } {
  const hit = (m: Markup): boolean => {
    switch (scope.kind) {
      case "all":
        return true;
      case "page":
        return m.page === scope.page;
      case "selection":
        return scope.ids.includes(m.id);
    }
  };
  const toFlatten: Markup[] = [];
  const remaining: Markup[] = [];
  for (const m of markups) (hit(m) ? toFlatten : remaining).push(m);
  return { toFlatten, remaining };
}

/**
 * Can this document be unflattened, and how much would come back?
 *
 * Returns null when nothing was flattened with recovery — which the menu shows
 * as a disabled item rather than hiding, so "why can't I unflatten this?" has a
 * visible answer.
 */
export function unflattenable(recovery: FlattenRecovery | null | undefined): number | null {
  return recovery && recovery.markups.length ? recovery.markups.length : null;
}

/**
 * The human description a confirmation needs, because Flatten without recovery
 * is not undoable and the user has to be told so in those words.
 */
export function describeFlatten(count: number, allowRecovery: boolean): string {
  const what = `${count} markup${count === 1 ? "" : "s"}`;
  return allowRecovery
    ? `${what} will move into the page content and stop being editable. Unflatten can bring them back — including after saving and reopening.`
    : `${what} will move into the page content permanently. Without markup recovery this CANNOT be undone.`;
}
