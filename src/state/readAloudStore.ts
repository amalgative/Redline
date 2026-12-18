import { create } from "zustand";
import type { ReadingBlock } from "../engine/a11y/readingOrder";

export type ReadAloudStatus = "idle" | "playing" | "paused";
export type ReadAloudScope = "page" | "document";

const MAX_CACHED_PAGES = 64;

interface ReadAloudStore {
  readingOrderVisible: boolean;
  open: boolean;
  status: ReadAloudStatus;
  scope: ReadAloudScope;
  rate: number;
  voiceURI: string;
  docId: string | null;
  page: number;
  blockIndex: number;
  blocksByPage: Record<string, ReadingBlock[]>;
  customOrderPages: Record<string, true>;
  error: string | null;

  setReadingOrderVisible: (visible: boolean) => void;
  setOpen: (open: boolean) => void;
  setStatus: (status: ReadAloudStatus) => void;
  setScope: (scope: ReadAloudScope) => void;
  setRate: (rate: number) => void;
  setVoiceURI: (voiceURI: string) => void;
  setTarget: (docId: string | null, page: number, blockIndex: number) => void;
  setPageBlocks: (docId: string, page: number, blocks: ReadingBlock[]) => void;
  getPageBlocks: (docId: string | null, page: number) => ReadingBlock[];
  reorderPageBlock: (docId: string, page: number, fromIndex: number, toIndex: number) => void;
  resetPageOrder: (docId: string, page: number) => void;
  clearDocBlocks: (docId: string) => void;
  setError: (error: string | null) => void;
}

const keyFor = (docId: string, page: number) => `${docId}:${page}`;

export const useReadAloudStore = create<ReadAloudStore>((set, get) => ({
  readingOrderVisible: false,
  open: false,
  status: "idle",
  scope: "page",
  rate: 1.0,
  voiceURI: "",
  docId: null,
  page: 0,
  blockIndex: -1,
  blocksByPage: {},
  customOrderPages: {},
  error: null,

  setReadingOrderVisible: (readingOrderVisible) => set({ readingOrderVisible }),
  setOpen: (open) => set({ open }),
  setStatus: (status) => set({ status }),
  setScope: (scope) => set({ scope }),
  setRate: (rate) => set({ rate }),
  setVoiceURI: (voiceURI) => set({ voiceURI }),
  setTarget: (docId, page, blockIndex) => set({ docId, page, blockIndex }),
  setPageBlocks: (docId, page, blocks) =>
    set((s) => {
      const k = keyFor(docId, page);
      const next: Record<string, ReadingBlock[]> = { ...s.blocksByPage };
      delete next[k];
      next[k] = blocks;
      const nonCustomKeys = Object.keys(next).filter((key) => !s.customOrderPages[key] && key !== k);
      while (nonCustomKeys.length >= MAX_CACHED_PAGES) {
        const oldest = nonCustomKeys.shift();
        if (oldest) delete next[oldest];
      }
      return { blocksByPage: next };
    }),
  getPageBlocks: (docId, page) => (docId ? get().blocksByPage[keyFor(docId, page)] ?? [] : []),
  reorderPageBlock: (docId, page, fromIndex, toIndex) =>
    set((s) => {
      const k = keyFor(docId, page);
      const cur = s.blocksByPage[k];
      if (!cur || fromIndex === toIndex) return s;
      if (fromIndex < 0 || fromIndex >= cur.length || toIndex < 0 || toIndex >= cur.length) return s;
      const arr = [...cur];
      const [moved] = arr.splice(fromIndex, 1);
      if (!moved) return s;
      arr.splice(toIndex, 0, moved);
      const reindexed = arr.map((b, idx) => ({ ...b, index: idx + 1 }));
      let nextActive = s.blockIndex;
      if (s.docId === docId && s.page === page && s.blockIndex >= 0) {
        if (s.blockIndex === fromIndex) nextActive = toIndex;
        else if (fromIndex < toIndex && s.blockIndex > fromIndex && s.blockIndex <= toIndex) nextActive--;
        else if (toIndex < fromIndex && s.blockIndex >= toIndex && s.blockIndex < fromIndex) nextActive++;
      }
      return {
        blocksByPage: { ...s.blocksByPage, [k]: reindexed },
        customOrderPages: { ...s.customOrderPages, [k]: true },
        blockIndex: nextActive,
      };
    }),
  resetPageOrder: (docId, page) =>
    set((s) => {
      const k = keyFor(docId, page);
      const nextBlocks = { ...s.blocksByPage };
      const nextCustom = { ...s.customOrderPages };
      delete nextBlocks[k];
      delete nextCustom[k];
      return {
        blocksByPage: nextBlocks,
        customOrderPages: nextCustom,
        ...(s.docId === docId && s.page === page ? { blockIndex: -1 } : {}),
      };
    }),
  clearDocBlocks: (docId) =>
    set((s) => {
      const next: Record<string, ReadingBlock[]> = {};
      const nextCustom: Record<string, true> = {};
      const prefix = `${docId}:`;
      for (const [k, v] of Object.entries(s.blocksByPage)) {
        if (!k.startsWith(prefix)) next[k] = v;
      }
      for (const [k, v] of Object.entries(s.customOrderPages)) {
        if (!k.startsWith(prefix)) nextCustom[k] = v;
      }
      return {
        blocksByPage: next,
        customOrderPages: nextCustom,
        ...(s.docId === docId ? { docId: null, blockIndex: -1, status: "idle" as const } : {}),
      };
    }),
  setError: (error) => set({ error }),
}));
