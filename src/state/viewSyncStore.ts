import { create } from "zustand";
import {
  offsetsFromCurrentPages,
  pairKeyForDocs,
  signedPairOffset,
} from "../engine/viewport/viewSync";

const PAIRS_STORAGE_KEY = "amalgative-redline:viewsync-pairs";

function loadPersistedPairs(): Record<string, number> {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(PAIRS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v) && Math.trunc(v) !== 0) {
        clean[k] = Math.trunc(v);
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function writePersistedPairs(pairs: Record<string, number>): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (Object.keys(pairs).length === 0) {
      localStorage.removeItem(PAIRS_STORAGE_KEY);
    } else {
      localStorage.setItem(PAIRS_STORAGE_KEY, JSON.stringify(pairs));
    }
  } catch {
    // Ignore storage quota or sandbox restrictions.
  }
}

interface ViewSyncStoreState {
  /** Per-document page offset relative to baseline (e.g. +1 when a rev has a cover page). */
  offsets: Record<string, number>;
  /** When true in Document sync mode, align follower sheets by matching normalized sheet labels first. */
  alignByLabel: boolean;
  /** Remembered symmetric offsets keyed by normalized document filename pair. */
  persistedPairs: Record<string, number>;
  nudgeOffset: (docId: string, delta: number) => void;
  alignFromCurrentPages: (
    docs: readonly { id: string; currentPage: number }[],
    anchorDocId: string | null,
  ) => void;
  resetOffsets: () => void;
  setAlignByLabel: (on: boolean) => void;
  toggleAlignByLabel: () => void;
  savePairOffset: (leaderName: string, followerName: string, offset: number) => void;
  hydratePairOffsets: (
    docs: readonly { id: string; name: string }[],
    anchorDocId: string | null,
  ) => void;
}

export const useViewSyncStore = create<ViewSyncStoreState>((set) => ({
  offsets: {},
  alignByLabel: false,
  persistedPairs: loadPersistedPairs(),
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
  setAlignByLabel: (on) => set({ alignByLabel: on }),
  toggleAlignByLabel: () => set((st) => ({ alignByLabel: !st.alignByLabel })),
  savePairOffset: (leaderName, followerName, offset) =>
    set((st) => {
      const a = leaderName.trim().toLowerCase();
      const b = followerName.trim().toLowerCase();
      if (!a || !b || a === b) return st;
      const key = pairKeyForDocs(a, b);
      const canonicalVal = a <= b ? Math.trunc(offset) : -Math.trunc(offset);
      const next = { ...st.persistedPairs };
      if (canonicalVal === 0) delete next[key];
      else next[key] = canonicalVal;
      writePersistedPairs(next);
      return { persistedPairs: next };
    }),
  hydratePairOffsets: (docs, anchorDocId) =>
    set((st) => {
      if (docs.length < 2) return st;
      if (Object.values(st.offsets).some((v) => v !== 0)) return st;
      const anchor = docs.find((d) => d.id === anchorDocId) ?? docs[0]!;
      const next: Record<string, number> = { ...st.offsets };
      let changed = false;
      for (const d of docs) {
        if (d.id === anchor.id) continue;
        const off = signedPairOffset(st.persistedPairs, anchor.name, d.name);
        if (off !== 0) {
          next[d.id] = off;
          changed = true;
        }
      }
      return changed ? { offsets: next } : st;
    }),
}));
