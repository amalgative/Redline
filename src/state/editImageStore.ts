import { create } from "zustand";
import type { ImageRect, PageImageItem } from "../engine/edit/pageImages";

export interface EditImageRecovery {
  bytes: ArrayBuffer;
  what: string;
}

interface EditImageStore {
  docId: string | null;
  page: number;
  images: PageImageItem[];
  selectedId: string | null;
  /** Temporary canonical rect shown on canvas while moving/resizing. */
  previewRect: ImageRect | null;
  busy: boolean;
  error: string | null;
  recoveryByDoc: Record<string, EditImageRecovery>;

  setPageImages: (docId: string, page: number, images: PageImageItem[]) => void;
  setSelectedId: (id: string | null) => void;
  setPreviewRect: (rect: ImageRect | null) => void;
  setBusy: (busy: boolean) => void;
  setError: (error: string | null) => void;
  clearActive: () => void;
  setRecovery: (docId: string, recovery: EditImageRecovery) => void;
  recoveryOf: (docId: string | null) => EditImageRecovery | null;
  clearRecovery: (docId: string) => void;
}

export const useEditImageStore = create<EditImageStore>((set, get) => ({
  docId: null,
  page: 0,
  images: [],
  selectedId: null,
  previewRect: null,
  busy: false,
  error: null,
  recoveryByDoc: {},

  setPageImages: (docId, page, images) =>
    set((s) => {
      const stillSelected = s.selectedId && images.some((im) => im.id === s.selectedId) ? s.selectedId : null;
      return {
        docId,
        page,
        images,
        selectedId: stillSelected,
        previewRect: null,
        error: null,
      };
    }),
  setSelectedId: (selectedId) => set({ selectedId, previewRect: null, error: null }),
  setPreviewRect: (previewRect) => set({ previewRect }),
  setBusy: (busy) => set({ busy }),
  setError: (error) => set({ error }),
  clearActive: () =>
    set({
      docId: null,
      page: 0,
      images: [],
      selectedId: null,
      previewRect: null,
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
