import type { PageEntry } from "../../state/pageModelStore";

/**
 * Which pages the Pages panel has selected (§1875-1905: "Cut Pages", "Copy
 * Pages", "Print Pages" — every one of them says *selected* pages).
 *
 * ⚠⚠ **A SELECTION IS HELD AS PAGE IDS, NOT INDICES.** A logical page's index
 * moves whenever anything is inserted, deleted or reordered — which is exactly
 * what these commands do. A selection of `[3, 4]` that survived a delete of
 * page 1 would then name two different sheets, and the next Delete or Cut would
 * remove the wrong ones **without any error**: the indices are still valid, they
 * just mean something else now.
 *
 * `PageEntry.id` is stable across every one of those mutations — it is what
 * `applyModel` remaps markups and calibration by. Holding ids costs one lookup
 * at use time and makes the whole class of bug unreachable: a deleted page's id
 * is simply not in the model any more, so it falls out of the selection instead
 * of pointing at its replacement.
 */

/** The panel's selection state for one document. */
export interface PageSelection {
  /** Selected page IDS, unordered. */
  ids: string[];
  /** The id a Shift-click ranges FROM. Null when there is nothing to range from. */
  anchor: string | null;
}

export const EMPTY_SELECTION: PageSelection = { ids: [], anchor: null };

/**
 * The selected pages as logical indices, ascending.
 *
 * ⚠ Ids the model no longer has are dropped rather than reported: a page that
 * was deleted is not an error condition, it is the ordinary outcome of deleting
 * a selected page.
 */
export function selectedIndices(sel: PageSelection, model: readonly PageEntry[]): number[] {
  const want = new Set(sel.ids);
  const out: number[] = [];
  model.forEach((e, i) => {
    if (want.has(e.id)) out.push(i);
  });
  return out;
}

/**
 * The pages a command should act on: the selection if the page it was invoked
 * on is part of it, otherwise just that page.
 *
 * ⚠⚠ **This is the rule every file manager uses, and getting it backwards is
 * destructive.** Right-clicking a sheet OUTSIDE the selection and having Delete
 * take the selection instead is how a user loses work they were looking away
 * from. Acting on `page` alone in that case is both what is expected and the
 * safe direction to be wrong in.
 *
 * ⚠ `page` is a logical index; the answer is indices, ascending.
 *
 * ⚠⚠ **The `[page]` branch is DEFENCE, not the live path, and mutation proved
 * it.** `PagesPanel`'s `onContextMenu` re-selects a page that is outside the
 * selection *before* it opens the menu — so by the time the menu is built the
 * selection already IS that page, and inverting this function to
 * `idx.length ? idx : [page]` left `probe-pageselect.mjs` **passing**. The
 * behaviour a user sees is guarded by the probe (the highlight moves to the
 * page they right-clicked, checked and mutation-proved); this branch is guarded
 * by the unit tests alone. Rule 12: a mutation that changes nothing observable
 * is a result, and the honest thing is to say which guard is load-bearing.
 *
 * ⚠ Keep it. Any surface that opens a page menu WITHOUT normalising the
 * selection first — the Menu Bar would, if it ever grew a per-page menu — needs
 * this to be right, and it is the safe direction to be wrong in.
 */
export function commandScope(
  sel: PageSelection,
  model: readonly PageEntry[],
  page: number,
): number[] {
  const idx = selectedIndices(sel, model);
  return idx.includes(page) ? idx : [page];
}

/** Is this logical page in the selection? (For the thumbnail's own styling.) */
export function isSelected(sel: PageSelection, model: readonly PageEntry[], page: number): boolean {
  const id = model[page]?.id;
  return !!id && sel.ids.includes(id);
}

/**
 * The selection after a click on `page`, given the modifier keys.
 *
 * - plain — select just that page, and it becomes the anchor.
 * - Ctrl/Cmd — toggle that page, and it becomes the anchor.
 * - Shift — select the inclusive range from the anchor to it, replacing the
 *   selection; **the anchor does not move**, so a second Shift-click re-ranges
 *   from the same origin rather than growing from wherever the last one ended.
 *
 * ⚠ Shift with no anchor behaves as a plain click. That state is reachable — the
 * first interaction with a fresh panel — and ranging from an implicit page 0
 * would select a block the user never indicated.
 *
 * ⚠ Ctrl-clicking the last selected page empties the selection, deliberately:
 * the commands fall back to the current page when nothing is selected, so an
 * empty selection is a valid, useful state rather than one to be prevented.
 */
export function selectionAfterClick(
  sel: PageSelection,
  model: readonly PageEntry[],
  page: number,
  mods: { ctrl?: boolean; shift?: boolean } = {},
): PageSelection {
  const id = model[page]?.id;
  if (!id) return sel;

  if (mods.shift && sel.anchor) {
    const from = model.findIndex((e) => e.id === sel.anchor);
    if (from >= 0) {
      const lo = Math.min(from, page);
      const hi = Math.max(from, page);
      return { ids: model.slice(lo, hi + 1).map((e) => e.id), anchor: sel.anchor };
    }
    // The anchor's page is gone (deleted since). Fall through to a plain click
    // rather than ranging from an index that no longer means what it did.
  }

  if (mods.ctrl) {
    const has = sel.ids.includes(id);
    return { ids: has ? sel.ids.filter((x) => x !== id) : [...sel.ids, id], anchor: id };
  }

  return { ids: [id], anchor: id };
}

/** Select every page (Ctrl+A in the panel). */
export const selectAll = (model: readonly PageEntry[]): PageSelection => ({
  ids: model.map((e) => e.id),
  anchor: model[0]?.id ?? null,
});

/**
 * Drop ids the model no longer has.
 *
 * ⚠ Not required for correctness — {@link selectedIndices} already ignores them
 * — but it keeps the stored selection from growing a tail of dead ids across a
 * long editing session, and makes "how many pages are selected?" answerable
 * without the model.
 */
export function pruneSelection(sel: PageSelection, model: readonly PageEntry[]): PageSelection {
  const live = new Set(model.map((e) => e.id));
  const ids = sel.ids.filter((id) => live.has(id));
  if (ids.length === sel.ids.length && (!sel.anchor || live.has(sel.anchor))) return sel;
  return { ids, anchor: sel.anchor && live.has(sel.anchor) ? sel.anchor : null };
}

/**
 * The noun a page command's label uses: `"Pages"` normally, `"3 pages"` when a
 * multi-page selection is what it will act on — so "Cut Pages" / "Cut 3 pages".
 *
 * ⚠⚠ **The spec's name is kept for the ordinary case on purpose.** The first
 * version substituted the scope unconditionally and produced *"Copy page 1"*,
 * which is precise, drifts from §1877's own wording, and re-labels the menu
 * every time the current page changes. A menu whose items rename themselves as
 * you scroll is harder to trust than one that says what it will do only when
 * that differs from the obvious.
 */
export function describeScope(count: number): string {
  return count > 1 ? `${count} pages` : "Pages";
}
