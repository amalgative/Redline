import { create } from "zustand";
import type { FlattenRecovery } from "../engine/flatten/flatten";

/**
 * Markup-recovery data for Unflatten (Feature_list.md §297), per document.
 *
 * §297 recovers markups "if Allow Markup Recovery was selected when the markups
 * were originally flattened" — so this holds only what the user asked to keep.
 * A flatten without that option leaves nothing here, and Unflatten is correctly
 * unavailable.
 *
 * ⚠ **Session-scoped, deliberately.** Recovery holds the document's PRE-FLATTEN
 * BYTES, because removing baked content by editing the stream would mean telling
 * a markup's drawing operators apart from the sheet's — the very thing that is
 * impossible once flattened. Persisting it into the `.amed` payload would
 * therefore roughly DOUBLE every saved file, which is the owner's call to make,
 * not a default to slip in. Until then, Unflatten works while the document stays
 * open and the menu says so.
 *
 * Not a sibling of `markups` in the payload for the same reason — see the
 * ROADMAP entry.
 */
interface FlattenStore {
  byDoc: Record<string, FlattenRecovery>;
  ofDoc: (docId: string | null) => FlattenRecovery | null;
  /** Record what a flatten put aside. Replaces any earlier recovery for the doc:
   *  the bytes it holds are the ones the NEXT unflatten must restore. */
  setDoc: (docId: string, recovery: FlattenRecovery) => void;
  /** After an unflatten, or after a flatten with recovery switched off — either
   *  way the stored bytes no longer describe this document. */
  clearDoc: (docId: string) => void;
}

export const useFlattenStore = create<FlattenStore>((set, get) => ({
  byDoc: {},
  ofDoc: (docId) => (docId ? get().byDoc[docId] ?? null : null),
  setDoc: (docId, recovery) => set((s) => ({ byDoc: { ...s.byDoc, [docId]: recovery } })),
  clearDoc: (docId) =>
    set((s) => {
      if (!(docId in s.byDoc)) return s;
      const next = { ...s.byDoc };
      delete next[docId];
      return { byDoc: next };
    }),
}));
