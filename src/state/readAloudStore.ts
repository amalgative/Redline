import { create } from "zustand";
import type { ReadingBlock } from "../engine/a11y/readingOrder";

export type ReadAloudStatus = "idle" | "playing" | "paused";
export type ReadAloudScope = "page" | "document";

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
  error: null,

  setReadingOrderVisible: (readingOrderVisible) => set({ readingOrderVisible }),
  setOpen: (open) => set({ open }),
  setStatus: (status) => set({ status }),
  setScope: (scope) => set({ scope }),
  setRate: (rate) => set({ rate }),
  setVoiceURI: (voiceURI) => set({ voiceURI }),
  setTarget: (docId, page, blockIndex) => set({ docId, page, blockIndex }),
  setPageBlocks: (docId, page, blocks) =>
    set((s) => ({ blocksByPage: { ...s.blocksByPage, [keyFor(docId, page)]: blocks } })),
  getPageBlocks: (docId, page) => (docId ? get().blocksByPage[keyFor(docId, page)] ?? [] : []),
  clearDocBlocks: (docId) =>
    set((s) => {
      const next: Record<string, ReadingBlock[]> = {};
      const prefix = `${docId}:`;
      for (const [k, v] of Object.entries(s.blocksByPage)) {
        if (!k.startsWith(prefix)) next[k] = v;
      }
      return {
        blocksByPage: next,
        ...(s.docId === docId ? { docId: null, blockIndex: -1, status: "idle" as const } : {}),
      };
    }),
  setError: (error) => set({ error }),
}));
