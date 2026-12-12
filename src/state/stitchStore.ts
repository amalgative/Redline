import { create } from "zustand";
import {
  EMPTY_STITCH,
  eraseAll as eraseAllDoc,
  setMatchlineStyle as setMatchlineStyleDoc,
  setRegionStyle as setRegionStyleDoc,
  removeMatchline as removeMatchlineDoc,
  removeRegion as removeRegionDoc,
  renameMatchline as renameMatchlineDoc,
  setPair as setPairDoc,
  type DocStitch,
  type StitchRegion,
} from "../engine/pages/stitchDoc";
import type { Matchline } from "../engine/pages/stitch";
import type { StitchStyle } from "../engine/pages/stitchStyle";

export type { DocStitch };

/**
 * Stitching data per document (Feature_list.md §1742-1760).
 *
 * The same shape as `spacesStore`: regions and matchlines are not markups, so
 * they live beside them rather than among them. ⚠ See `stitchDoc.ts` for why —
 * and for the §1764 appearance properties that decision gives up.
 *
 * **Every mutation goes through `engine/pages/stitchDoc.ts`.** The pairing rules
 * in particular are not obvious (setting a Match-to target has to release both
 * matchlines' previous partners, or the solver quietly drops a page), so they
 * are written once, beside their tests, rather than inline in a click handler.
 */
interface StitchStore {
  byDoc: Record<string, DocStitch>;
  ofDoc: (docId: string | null) => DocStitch;
  setDoc: (docId: string, stitch: DocStitch) => void;
  clearDoc: (docId: string) => void;

  addRegion: (docId: string, region: StitchRegion) => void;
  removeRegion: (docId: string, id: string) => void;
  addMatchline: (docId: string, matchline: Matchline) => void;
  removeMatchline: (docId: string, id: string) => void;
  renameMatchline: (docId: string, id: string, name: string) => void;
  setPair: (docId: string, fromId: string, toId: string | null) => void;
  setIncludeMarkups: (docId: string, on: boolean) => void;
  /** §1762 — how one region / matchline looks on the sheet. */
  setRegionStyle: (docId: string, id: string, style: StitchStyle) => void;
  setMatchlineStyle: (docId: string, id: string, style: StitchStyle) => void;
  eraseAll: (docId: string) => void;
  /**
   * Whether regions and matchlines are drawn on the SHEET. A VIEW preference, per session,
   * not part of the document: it is never saved and never changes what a stitched result
   * contains. ⚠ ON by default — they were invisible on the sheet until 2026-10-02, which
   * is the defect, not a baseline to preserve.
   */
  showOnSheet: boolean;
  setShowOnSheet: (on: boolean) => void;
}

const patch = (
  byDoc: Record<string, DocStitch>,
  docId: string,
  fn: (d: DocStitch) => DocStitch,
): Record<string, DocStitch> => ({ ...byDoc, [docId]: fn(byDoc[docId] ?? EMPTY_STITCH) });

export const useStitchStore = create<StitchStore>((set, get) => ({
  byDoc: {},

  ofDoc: (docId) => (docId ? get().byDoc[docId] ?? EMPTY_STITCH : EMPTY_STITCH),
  setDoc: (docId, stitch) => set((s) => ({ byDoc: { ...s.byDoc, [docId]: stitch } })),
  clearDoc: (docId) =>
    set((s) => {
      if (!s.byDoc[docId]) return s;
      const byDoc = { ...s.byDoc };
      delete byDoc[docId];
      return { byDoc };
    }),

  addRegion: (docId, region) =>
    set((s) => ({ byDoc: patch(s.byDoc, docId, (d) => ({ ...d, regions: [...d.regions, region] })) })),
  removeRegion: (docId, id) =>
    set((s) => ({ byDoc: patch(s.byDoc, docId, (d) => removeRegionDoc(d, id)) })),
  addMatchline: (docId, matchline) =>
    set((s) => ({
      byDoc: patch(s.byDoc, docId, (d) => ({ ...d, matchlines: [...d.matchlines, matchline] })),
    })),
  removeMatchline: (docId, id) =>
    set((s) => ({ byDoc: patch(s.byDoc, docId, (d) => removeMatchlineDoc(d, id)) })),
  renameMatchline: (docId, id, name) =>
    set((s) => ({ byDoc: patch(s.byDoc, docId, (d) => renameMatchlineDoc(d, id, name)) })),
  setPair: (docId, fromId, toId) =>
    set((s) => ({ byDoc: patch(s.byDoc, docId, (d) => setPairDoc(d, fromId, toId)) })),
  setIncludeMarkups: (docId, on) =>
    set((s) => ({ byDoc: patch(s.byDoc, docId, (d) => ({ ...d, includeMarkups: on })) })),
  setRegionStyle: (docId, id, style) =>
    set((s) => ({ byDoc: patch(s.byDoc, docId, (d) => setRegionStyleDoc(d, id, style)) })),
  setMatchlineStyle: (docId, id, style) =>
    set((s) => ({ byDoc: patch(s.byDoc, docId, (d) => setMatchlineStyleDoc(d, id, style)) })),
  eraseAll: (docId) => set((s) => ({ byDoc: patch(s.byDoc, docId, eraseAllDoc) })),
  showOnSheet: true,
  setShowOnSheet: (showOnSheet) => set({ showOnSheet }),
}));

/** Read a document's stitching data outside React. */
export const stitchOf = (docId: string | null): DocStitch => useStitchStore.getState().ofDoc(docId);
