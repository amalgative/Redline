import { create } from "zustand";
import {
  DEFAULT_SECTION_STATE,
  type Model3DEntry,
  type Model3DPersistedState,
} from "../engine/model3d/section";

const EMPTY_ENTRY: Model3DEntry = {
  viewpoints: [],
  section: DEFAULT_SECTION_STATE,
  projection: "perspective",
};

interface Model3DStoreState {
  byDoc: Record<string, Model3DPersistedState>;
  ofDoc: (docId: string | null) => Model3DPersistedState | undefined;
  entryOf: (docId: string | null, modelKey: string) => Model3DEntry;
  setDoc: (docId: string, state: Model3DPersistedState) => void;
  setModelEntry: (docId: string, modelKey: string, entry: Model3DEntry) => void;
  clearDoc: (docId: string) => void;
}

function isEmptyEntry(entry: Model3DEntry): boolean {
  const s = entry.section;
  const hasSection =
    s.xEnabled ||
    s.yEnabled ||
    s.zEnabled ||
    s.xPct !== 100 ||
    s.yPct !== 100 ||
    s.zPct !== 100;
  return entry.viewpoints.length === 0 && !hasSection && entry.projection === "perspective";
}

export const useModel3DStore = create<Model3DStoreState>((set, get) => ({
  byDoc: {},
  ofDoc: (docId) => (docId ? get().byDoc[docId] : undefined),
  entryOf: (docId, modelKey) =>
    (docId && modelKey ? get().byDoc[docId]?.[modelKey] : undefined) ?? EMPTY_ENTRY,
  setDoc: (docId, state) =>
    set((st) => {
      if (Object.keys(state).length === 0) {
        const next = { ...st.byDoc };
        delete next[docId];
        return { byDoc: next };
      }
      return { byDoc: { ...st.byDoc, [docId]: state } };
    }),
  setModelEntry: (docId, modelKey, entry) =>
    set((st) => {
      const prevDoc = st.byDoc[docId] ?? {};
      const nextDoc = { ...prevDoc };
      if (isEmptyEntry(entry)) delete nextDoc[modelKey];
      else nextDoc[modelKey] = entry;
      const nextByDoc = { ...st.byDoc };
      if (Object.keys(nextDoc).length === 0) delete nextByDoc[docId];
      else nextByDoc[docId] = nextDoc;
      return { byDoc: nextByDoc };
    }),
  clearDoc: (docId) =>
    set((st) => {
      if (!st.byDoc[docId]) return st;
      const next = { ...st.byDoc };
      delete next[docId];
      return { byDoc: next };
    }),
}));
