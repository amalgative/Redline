import { create } from "zustand";
import { offsetsFromCurrentPages } from "../engine/viewport/viewSync";

interface ViewSyncStoreState {
  /** Per-document page offset relative to baseline (e.g. +1 when a rev has a cover page). */
  offsets: Record<string, number>;
  nudgeOffset: (docId: string, delta: number) => void;
  alignFromCurrentPages: (
    docs: readonly { id: string; currentPage: number }[],
    anchorDocId: string | null,
  ) => void;
  resetOffsets: () => void;
}

export const useViewSyncStore = create<ViewSyncStoreState>((set) => ({
  offsets: {},
  nudgeOffset: (docId, delta) =>
    set((st) => {
      const nextVal = (st.offsets[docId] ?? 0) + Math.trunc(delta);
      const next = { ...st.offsets };
      if (nextVal === 0) delete next[docId];
      else next[docId] = nextVal;
      return { offsets: next };
    }),
  alignFromCurrentPages: (docs, anchorDocId) =>
    set({ offsets: offsetsFromCurrentPages(docs, anchorDocId) }),
  resetOffsets: () => set({ offsets: {} }),
}));
