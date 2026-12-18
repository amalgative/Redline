import { create } from "zustand";
import { EMPTY_DOC_LINKS, type DocLinks, type Hyperlink, type Place } from "../engine/links/links";

export type AutoLinkScopeKind = "document" | "open" | "set" | "folder";

export interface PendingAutoLinkRequest {
  scope: Exclude<AutoLinkScopeKind, "document">;
  folderPath?: string;
}

/**
 * Places and Hyperlinks, per document (Feature_list.md §1709-1740).
 *
 * Neither is a markup: a Place is an invisible named anchor and a hyperlink is a
 * clickable region, and putting either in the Markups List would fill a review
 * list with navigation furniture. They persist alongside markups in the saved
 * payload instead — the same arrangement unlinked flags use.
 *
 * Mutations go through the link COMMANDS so they land on the shared undo stack.
 */
export type { DocLinks };

interface LinksStore {
  byDoc: Record<string, DocLinks>;
  ofDoc: (docId: string | null) => DocLinks;
  setDoc: (docId: string, links: DocLinks) => void;
  clearDoc: (docId: string) => void;

  addPlace: (docId: string, place: Place) => void;
  replacePlace: (docId: string, place: Place) => void;
  removePlace: (docId: string, id: string) => void;
  addHyperlink: (docId: string, link: Hyperlink) => void;
  replaceHyperlink: (docId: string, link: Hyperlink) => void;
  removeHyperlink: (docId: string, id: string) => void;
  /** Merge the PDF's own Named Destinations (§1719), keeping authored ones. */
  mergePdfPlaces: (docId: string, places: Place[]) => void;

  /**
   * §1664 — the file a link is being drawn TO, armed from the Folder panel.
   *
   * ⚠ Held here rather than passed through the tool, because the tool that
   * draws the rectangle is the ordinary hyperlink pick and knows nothing about
   * files. Cleared when the link lands or the pick is abandoned, so a stray
   * target cannot silently attach itself to the next link somebody draws.
   */
  pendingLinkFile: { path: string; name: string } | null;
  setPendingLinkFile: (t: { path: string; name: string } | null) => void;
  pendingAutoLink: PendingAutoLinkRequest | null;
  setPendingAutoLink: (req: PendingAutoLinkRequest | null) => void;
}

const patch = (
  byDoc: Record<string, DocLinks>,
  docId: string,
  fn: (l: DocLinks) => DocLinks,
): Record<string, DocLinks> => ({ ...byDoc, [docId]: fn(byDoc[docId] ?? EMPTY_DOC_LINKS) });

export const useLinksStore = create<LinksStore>((set, get) => ({
  byDoc: {},

  ofDoc: (docId) => (docId ? get().byDoc[docId] ?? EMPTY_DOC_LINKS : EMPTY_DOC_LINKS),
  setDoc: (docId, links) => set((s) => ({ byDoc: { ...s.byDoc, [docId]: links } })),
  clearDoc: (docId) =>
    set((s) => {
      if (!s.byDoc[docId]) return s;
      const byDoc = { ...s.byDoc };
      delete byDoc[docId];
      return { byDoc };
    }),

  addPlace: (docId, place) =>
    set((s) => ({ byDoc: patch(s.byDoc, docId, (l) => ({ ...l, places: [...l.places, place] })) })),
  replacePlace: (docId, place) =>
    set((s) => ({
      byDoc: patch(s.byDoc, docId, (l) => ({
        ...l,
        places: l.places.map((p) => (p.id === place.id ? place : p)),
      })),
    })),
  removePlace: (docId, id) =>
    set((s) => ({
      byDoc: patch(s.byDoc, docId, (l) => ({ ...l, places: l.places.filter((p) => p.id !== id) })),
    })),

  addHyperlink: (docId, link) =>
    set((s) => ({ byDoc: patch(s.byDoc, docId, (l) => ({ ...l, hyperlinks: [...l.hyperlinks, link] })) })),
  replaceHyperlink: (docId, link) =>
    set((s) => ({
      byDoc: patch(s.byDoc, docId, (l) => ({
        ...l,
        hyperlinks: l.hyperlinks.map((h) => (h.id === link.id ? link : h)),
      })),
    })),
  removeHyperlink: (docId, id) =>
    set((s) => ({
      byDoc: patch(s.byDoc, docId, (l) => ({ ...l, hyperlinks: l.hyperlinks.filter((h) => h.id !== id) })),
    })),

  pendingLinkFile: null,
  setPendingLinkFile: (pendingLinkFile) => set({ pendingLinkFile }),
  pendingAutoLink: null,
  setPendingAutoLink: (pendingAutoLink) => set({ pendingAutoLink }),

  mergePdfPlaces: (docId, places) =>
    set((s) => ({
      byDoc: patch(s.byDoc, docId, (l) => {
        // Authored Places win on a name clash — the document's own destination
        // shouldn't silently replace something the user named.
        const taken = new Set(l.places.map((p) => p.name.trim().toLowerCase()));
        const fresh = places.filter((p) => !taken.has(p.name.trim().toLowerCase()));
        return fresh.length ? { ...l, places: [...l.places, ...fresh] } : l;
      }),
    })),
}));

/** Read a document's links outside React. */
export const placesOf = (docId: string | null): DocLinks => useLinksStore.getState().ofDoc(docId);
