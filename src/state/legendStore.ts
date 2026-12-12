import { create } from "zustand";
import { DEFAULT_LEGEND_CONFIG, type LegendConfig } from "../engine/measure/legendPlace";

/**
 * The placed Dynamic Legend, per document (§141).
 *
 * Configuration, not content — the direct sibling of `headerFooterStore`, and
 * for the same reason: the ROWS are never stored, only where and how to draw
 * them. They are recomputed from the scene every time the legend is drawn, so a
 * legend cannot go stale beside the markups it totals.
 *
 * ⚠ Distinct from `settings.behavior.showLegend`, which toggles the on-screen
 * VIEW AID. That one is a per-user preference about looking at a drawing; this
 * is a per-document decision about what the drawing IS when someone else opens
 * it. Conflating them would mean turning off your own overlay silently changed
 * what everyone else's export contained.
 */
interface LegendStore {
  byDoc: Record<string, LegendConfig>;
  ofDoc: (docId: string | null) => LegendConfig | null;
  setDoc: (docId: string, cfg: LegendConfig) => void;
  clearDoc: (docId: string) => void;
}

export const useLegendStore = create<LegendStore>((set, get) => ({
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

export { DEFAULT_LEGEND_CONFIG };
