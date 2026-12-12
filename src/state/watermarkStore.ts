import { create } from "zustand";
import { DEFAULT_WATERMARK, type WatermarkConfig } from "../engine/watermark/watermark";

/**
 * The watermark, per document.
 *
 * ⚠ **Configuration, not content** — `engine/watermark/watermark.ts` says why
 * baking the mark into each page's content stream would make Remove impossible
 * to tell from the sheet's own drawing operators, the same trap
 * `headers/headers.ts` avoids. Rides in the markups payload beside
 * `headerFooter`, `flags`, `links` and `spaces`, so it survives a save and a
 * reopen.
 *
 * ⚠ Deliberately a near-copy of `headerFooterStore` rather than a shared
 * generic. The two are the same SHAPE and not the same THING, and a shared
 * "per-document config" abstraction would have to be widened every time one of
 * them grows a field the other does not want. `src/ui/common/` is the place this
 * repo shares code; a store is not that.
 */
interface WatermarkStore {
  byDoc: Record<string, WatermarkConfig>;
  ofDoc: (docId: string | null) => WatermarkConfig | null;
  setDoc: (docId: string, cfg: WatermarkConfig) => void;
  clearDoc: (docId: string) => void;
}

export const useWatermarkStore = create<WatermarkStore>((set, get) => ({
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

export { DEFAULT_WATERMARK };
