import { create } from "zustand";
import type { QuantitySnapshot } from "../engine/measure/quantityAudit";

interface QuantityAuditState {
  byDoc: Record<string, QuantitySnapshot[]>;
  ofDoc: (docId: string | null | undefined) => QuantitySnapshot[];
  setDoc: (docId: string, snapshots: QuantitySnapshot[]) => void;
  appendSnapshot: (docId: string, snapshot: QuantitySnapshot) => void;
  clearDoc: (docId: string) => void;
}

const EMPTY_SNAPSHOTS: QuantitySnapshot[] = [];

export const useQuantityAuditStore = create<QuantityAuditState>((set, get) => ({
  byDoc: {},
  ofDoc: (docId) => (docId ? (get().byDoc[docId] ?? EMPTY_SNAPSHOTS) : EMPTY_SNAPSHOTS),
  setDoc: (docId, snapshots) =>
    set((s) => ({ byDoc: { ...s.byDoc, [docId]: snapshots } })),
  appendSnapshot: (docId, snapshot) =>
    set((s) => {
      const prev = s.byDoc[docId] ?? EMPTY_SNAPSHOTS;
      return { byDoc: { ...s.byDoc, [docId]: [...prev, snapshot] } };
    }),
  clearDoc: (docId) =>
    set((s) => {
      if (!(docId in s.byDoc)) return s;
      const copy = { ...s.byDoc };
      delete copy[docId];
      return { byDoc: copy };
    }),
}));
