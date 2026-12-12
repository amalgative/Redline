import { create } from "zustand";
import { EMPTY_DOC_SPACES, type DocSpaces, type Space } from "../engine/spaces/spaces";

export type { DocSpaces };

/**
 * Spaces per document (Feature_list.md §137, §1630-1634).
 *
 * Like Places and hyperlinks, a Space is not a markup — it's a zone that TAGS
 * markups, and listing it among them would confuse the thing being measured with
 * the thing measuring. Persisted beside markups in the saved payload.
 *
 * Which markups belong to a Space is never stored here: it's derived from
 * geometry on demand (`spaceForMarkup`), so moving either can't leave a stale
 * tag behind.
 */
interface SpacesStore {
  byDoc: Record<string, DocSpaces>;
  ofDoc: (docId: string | null) => DocSpaces;
  setDoc: (docId: string, spaces: DocSpaces) => void;
  clearDoc: (docId: string) => void;

  add: (docId: string, space: Space) => void;
  replace: (docId: string, space: Space) => void;
  remove: (docId: string, id: string) => void;
}

const patch = (
  byDoc: Record<string, DocSpaces>,
  docId: string,
  fn: (s: DocSpaces) => DocSpaces,
): Record<string, DocSpaces> => ({ ...byDoc, [docId]: fn(byDoc[docId] ?? EMPTY_DOC_SPACES) });

export const useSpacesStore = create<SpacesStore>((set, get) => ({
  byDoc: {},

  ofDoc: (docId) => (docId ? get().byDoc[docId] ?? EMPTY_DOC_SPACES : EMPTY_DOC_SPACES),
  setDoc: (docId, spaces) => set((s) => ({ byDoc: { ...s.byDoc, [docId]: spaces } })),
  clearDoc: (docId) =>
    set((s) => {
      if (!s.byDoc[docId]) return s;
      const byDoc = { ...s.byDoc };
      delete byDoc[docId];
      return { byDoc };
    }),

  add: (docId, space) =>
    set((s) => ({ byDoc: patch(s.byDoc, docId, (d) => ({ spaces: [...d.spaces, space] })) })),
  replace: (docId, space) =>
    set((s) => ({
      byDoc: patch(s.byDoc, docId, (d) => ({ spaces: d.spaces.map((x) => (x.id === space.id ? space : x)) })),
    })),
  remove: (docId, id) =>
    set((s) => ({ byDoc: patch(s.byDoc, docId, (d) => ({ spaces: d.spaces.filter((x) => x.id !== id) })) })),
}));

/** Read a document's spaces outside React. */
export const spacesOf = (docId: string | null): DocSpaces => useSpacesStore.getState().ofDoc(docId);
