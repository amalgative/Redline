import { create } from "zustand";

/**
 * `spec.md` §45.1 — the bytes a document had before its last Edit Text, so Edit ▸ Undo
 * Edit Text can put them back. The same shape and reason as `eraseStore.ts`: replacing
 * a document's bytes is asynchronous and cannot honestly be an undo-stack entry.
 */
export interface EditTextRecovery {
  bytes: ArrayBuffer;
  /** What the edit did, so the menu names what it will undo: "“A-101” → “A-102”". */
  what: string;
}

interface EditTextStore {
  byDoc: Record<string, EditTextRecovery>;
  ofDoc: (docId: string | null) => EditTextRecovery | null;
  setDoc: (docId: string, recovery: EditTextRecovery) => void;
  clearDoc: (docId: string) => void;
}

export const useEditTextStore = create<EditTextStore>((set, get) => ({
  byDoc: {},
  ofDoc: (docId) => (docId ? get().byDoc[docId] ?? null : null),
  setDoc: (docId, recovery) => set((s) => ({ byDoc: { ...s.byDoc, [docId]: recovery } })),
  clearDoc: (docId) =>
    set((s) => {
      if (!(docId in s.byDoc)) return s;
      const next = { ...s.byDoc };
      delete next[docId];
      return { byDoc: next };
    }),
}));
