/**
 * Quantity Link cell-binding store (`localStorage` persisted, non-secret estimator
 * mapping metadata between Redline takeoff subjects and `.xlsx` worksheet cells).
 */

import { create } from "zustand";
import type { QuantityBinding, QuantityMetric } from "../engine/export/quantityLink";

const STORAGE_KEY = "amalgative-quantity-links-v1";

function loadBindings(): QuantityBinding[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (b): b is QuantityBinding =>
          !!b &&
          typeof b === "object" &&
          typeof (b as QuantityBinding).id === "string" &&
          typeof (b as QuantityBinding).sheetName === "string" &&
          typeof (b as QuantityBinding).cellRef === "string" &&
          typeof (b as QuantityBinding).subject === "string" &&
          typeof (b as QuantityBinding).metric === "string",
      )
      .map((b) => ({
        ...b,
        ...(typeof b.customColumnId === "string" && b.customColumnId ? { customColumnId: b.customColumnId } : {}),
        ...(typeof b.wastePct === "number" && Number.isFinite(b.wastePct) ? { wastePct: b.wastePct } : {}),
        ...(typeof b.sequenceServerUrl === "string" && b.sequenceServerUrl ? { sequenceServerUrl: b.sequenceServerUrl } : {}),
        ...(typeof b.sequenceRoomId === "string" && b.sequenceRoomId ? { sequenceRoomId: b.sequenceRoomId } : {}),
        ...(typeof b.sequenceSheetId === "string" && b.sequenceSheetId ? { sequenceSheetId: b.sequenceSheetId } : {}),
        ...(typeof b.sequenceRowId === "string" && b.sequenceRowId ? { sequenceRowId: b.sequenceRowId } : {}),
        ...(typeof b.sequenceColumnId === "string" && b.sequenceColumnId ? { sequenceColumnId: b.sequenceColumnId } : {}),
      }));
  } catch {
    return [];
  }
}

function saveBindings(bindings: readonly QuantityBinding[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(bindings));
  } catch {
    /* ignore storage quota failures */
  }
}

interface QuantityLinkStoreState {
  bindings: QuantityBinding[];
  addBinding: (input: {
    sheetName: string;
    cellRef: string;
    subject: string;
    space?: string;
    metric: QuantityMetric;
    customColumnId?: string;
    wastePct?: number;
    docName?: string;
    sequenceServerUrl?: string;
    sequenceRoomId?: string;
    sequenceSheetId?: string;
  }) => void;
  updateBinding: (id: string, patch: Partial<Omit<QuantityBinding, "id">>) => void;
  removeBinding: (id: string) => void;
}

export const useQuantityLinkStore = create<QuantityLinkStoreState>((set) => ({
  bindings: loadBindings(),
  addBinding: (input) =>
    set((st) => {
      const id =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID().slice(0, 8)
          : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const next: QuantityBinding[] = [
        ...st.bindings,
        {
          id,
          sheetName: input.sheetName.trim() || "Takeoff",
          cellRef: input.cellRef.trim().toUpperCase(),
          subject: input.subject.trim(),
          ...(input.space?.trim() ? { space: input.space.trim() } : {}),
          metric: input.metric,
          ...(input.customColumnId?.trim() ? { customColumnId: input.customColumnId.trim() } : {}),
          ...(typeof input.wastePct === "number" && Number.isFinite(input.wastePct) && input.wastePct > 0
            ? { wastePct: input.wastePct }
            : {}),
          ...(input.docName?.trim() ? { docName: input.docName.trim() } : {}),
          ...(input.sequenceServerUrl?.trim() ? { sequenceServerUrl: input.sequenceServerUrl.trim() } : {}),
          ...(input.sequenceRoomId?.trim() ? { sequenceRoomId: input.sequenceRoomId.trim() } : {}),
          ...(input.sequenceSheetId?.trim() ? { sequenceSheetId: input.sequenceSheetId.trim() } : {}),
        },
      ];
      saveBindings(next);
      return { bindings: next };
    }),
  updateBinding: (id, patch) =>
    set((st) => {
      const next = st.bindings.map((b) => (b.id === id ? { ...b, ...patch } : b));
      saveBindings(next);
      return { bindings: next };
    }),
  removeBinding: (id) =>
    set((st) => {
      const next = st.bindings.filter((b) => b.id !== id);
      saveBindings(next);
      return { bindings: next };
    }),
}));
