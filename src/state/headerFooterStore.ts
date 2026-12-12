import { create } from "zustand";
import { DEFAULT_HEADER_FOOTER, type HeaderFooterConfig } from "../engine/headers/headers";

/**
 * Headers & Footers per document (§267-271).
 *
 * Configuration, not content — see `engine/headers/headers.ts` for why baking
 * the text into the page would make Edit and Remove impossible. Rides in the
 * markups payload beside `flags`, `links` and `spaces`, so it survives a save
 * and a reopen.
 */
interface HeaderFooterStore {
  byDoc: Record<string, HeaderFooterConfig>;
  ofDoc: (docId: string | null) => HeaderFooterConfig | null;
  setDoc: (docId: string, cfg: HeaderFooterConfig) => void;
  clearDoc: (docId: string) => void;
}

export const useHeaderFooterStore = create<HeaderFooterStore>((set, get) => ({
  byDoc: {},
  ofDoc: (docId) => (docId ? get().byDoc[docId] ?? null : null),
  setDoc: (docId, cfg) => set((s) => ({ byDoc: { ...s.byDoc, [docId]: cfg } })),
  clearDoc: (docId) =>
    set((s) => {
      if (!(docId in s.byDoc)) return s;
      const next = { ...s.byDoc };
      delete next[docId];
      return { byDoc: next };
    }),
}));

export { DEFAULT_HEADER_FOOTER };
