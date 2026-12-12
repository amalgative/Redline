import { create } from "zustand";
import { EMPTY_SELECTION, type PageSelection } from "../engine/pages/pageSelection";

/**
 * The Pages panel's page selection, per document.
 *
 * ⚠⚠ **A store rather than component state, because two surfaces read it.** The
 * Pages panel owns the gesture, but the Menu Bar's Cut/Copy Pages, Delete Page
 * and Page Setup all have to act on the same sheets — and this pair has already
 * disagreed once, over Replace/Flatten/Summary, which is `docs/TODO.md`'s A1-A3
 * class. A selection living in `PagesPanel`'s `useState` would be invisible to
 * the Menu Bar, so the two menus would quietly scope differently.
 *
 * ⚠ Session-only and not persisted: it holds page ids, which mean nothing once
 * the document is closed.
 */
interface PageSelectionState {
  byDoc: Record<string, PageSelection>;
  of: (docId: string | null) => PageSelection;
  set: (docId: string, sel: PageSelection) => void;
  clear: (docId: string) => void;
}

export const usePageSelectionStore = create<PageSelectionState>((set, get) => ({
  byDoc: {},
  of: (docId) => (docId ? (get().byDoc[docId] ?? EMPTY_SELECTION) : EMPTY_SELECTION),
  set: (docId, sel) => set((st) => ({ byDoc: { ...st.byDoc, [docId]: sel } })),
  clear: (docId) => set((st) => ({ byDoc: { ...st.byDoc, [docId]: EMPTY_SELECTION } })),
}));

/** Read a document's selection reactively. */
export const selectionOf = (st: PageSelectionState, docId: string | null): PageSelection =>
  docId ? (st.byDoc[docId] ?? EMPTY_SELECTION) : EMPTY_SELECTION;
