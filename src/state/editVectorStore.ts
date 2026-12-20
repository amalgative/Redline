import { create } from "zustand";
import type { PageVectorBox, PageVectorObject } from "../engine/edit/pageVectors";

export interface EditVectorRecovery {
  bytes: ArrayBuffer;
  what: string;
}

interface EditVectorStore {
  docId: string | null;
  page: number;
  vectors: PageVectorObject[];
  selectedId: string | null;
  selectedIds: string[];
  /** Temporary canonical Y-up drag offset shown while moving selected vector path(s). */
  previewDelta: { dx: number; dy: number } | null;
  /** Temporary canonical Y-up box shown while resizing a vector path. */
  previewBox: PageVectorBox | null;
  /** Temporary canonical Y-up marquee selection rectangle. */
  marqueeBox: PageVectorBox | null;
  busy: boolean;
  error: string | null;
  nodeEditMode: boolean;
  selectedNodeIndex: number | null;
  snapToGrid: boolean;
  snapGridPt: number;
  recoveryByDoc: Record<string, EditVectorRecovery>;

  setPageVectors: (docId: string, page: number, vectors: PageVectorObject[]) => void;
  setSelectedId: (id: string | null) => void;
  setSelectedIds: (ids: string[]) => void;
  toggleSelectedId: (id: string) => void;
  setPreviewDelta: (delta: { dx: number; dy: number } | null) => void;
  setPreviewBox: (box: PageVectorBox | null) => void;
  setMarqueeBox: (box: PageVectorBox | null) => void;
  setBusy: (busy: boolean) => void;
  setError: (error: string | null) => void;
  setNodeEditMode: (on: boolean) => void;
  setSelectedNodeIndex: (idx: number | null) => void;
  setSnapToGrid: (on: boolean) => void;
  setSnapGridPt: (pt: number) => void;
  clearActive: () => void;
  setRecovery: (docId: string, recovery: EditVectorRecovery) => void;
  recoveryOf: (docId: string | null) => EditVectorRecovery | null;
  clearRecovery: (docId: string) => void;
}

export const useEditVectorStore = create<EditVectorStore>((set, get) => ({
  docId: null,
  page: 0,
  vectors: [],
  selectedId: null,
  selectedIds: [],
  previewDelta: null,
  previewBox: null,
  marqueeBox: null,
  busy: false,
  error: null,
  nodeEditMode: false,
  selectedNodeIndex: null,
  snapToGrid: true,
  snapGridPt: 12,
  recoveryByDoc: {},

  setPageVectors: (docId, page, vectors) =>
    set((s) => {
      const validSet = new Set(vectors.map((v) => v.id));
      const kept = s.selectedIds.filter((id) => validSet.has(id));
      return {
        docId,
        page,
        vectors,
        selectedIds: kept,
        selectedId: kept[0] ?? null,
        previewDelta: null,
        previewBox: null,
        marqueeBox: null,
        error: null,
      };
    }),
  setSelectedId: (selectedId) =>
    set({
      selectedId,
      selectedIds: selectedId ? [selectedId] : [],
      previewDelta: null,
      previewBox: null,
      error: null,
    }),
  setSelectedIds: (ids) => {
    const uniq = [...new Set(ids)];
    set({
      selectedIds: uniq,
      selectedId: uniq[0] ?? null,
      previewDelta: null,
      previewBox: null,
      error: null,
    });
  },
  toggleSelectedId: (id) =>
    set((s) => {
      const exists = s.selectedIds.includes(id);
      const next = exists ? s.selectedIds.filter((x) => x !== id) : [...s.selectedIds, id];
      return {
        selectedIds: next,
        selectedId: next[0] ?? null,
        previewDelta: null,
        previewBox: null,
        error: null,
      };
    }),
  setPreviewDelta: (previewDelta) => set({ previewDelta }),
  setPreviewBox: (previewBox) => set({ previewBox }),
  setMarqueeBox: (marqueeBox) => set({ marqueeBox }),
  setBusy: (busy) => set({ busy }),
  setError: (error) => set({ error }),
  setNodeEditMode: (nodeEditMode) => set({ nodeEditMode, selectedNodeIndex: null }),
  setSelectedNodeIndex: (selectedNodeIndex) => set({ selectedNodeIndex }),
  setSnapToGrid: (snapToGrid) => set({ snapToGrid }),
  setSnapGridPt: (snapGridPt) => set({ snapGridPt: Math.max(2, Math.min(144, snapGridPt)) }),
  clearActive: () =>
    set({
      docId: null,
      page: 0,
      vectors: [],
      selectedId: null,
      selectedIds: [],
      previewDelta: null,
      previewBox: null,
      marqueeBox: null,
      busy: false,
      error: null,
    }),
  setRecovery: (docId, recovery) =>
    set((s) => ({ recoveryByDoc: { ...s.recoveryByDoc, [docId]: recovery } })),
  recoveryOf: (docId) => (docId ? get().recoveryByDoc[docId] ?? null : null),
  clearRecovery: (docId) =>
    set((s) => {
      if (!(docId in s.recoveryByDoc)) return s;
      const next = { ...s.recoveryByDoc };
      delete next[docId];
      return { recoveryByDoc: next };
    }),
}));
