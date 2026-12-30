import { create } from "zustand";
import type { BimRoomInfo } from "../engine/model3d/roomLink";
import type { BimNode } from "../engine/model3d/tree";
import {
  DEFAULT_SECTION_STATE,
  type Model3DEntry,
  type Model3DPersistedState,
  type Model3DPin,
  type PersistedClashStatus,
} from "../engine/model3d/section";

const EMPTY_ENTRY: Model3DEntry = {
  viewpoints: [],
  section: DEFAULT_SECTION_STATE,
  projection: "perspective",
  sheetLinks: [],
  pins: [],
};

export interface SelectedBimNodeSummary {
  id: string;
  label: string;
  ifcType?: string;
  properties: Record<string, string | number | boolean>;
}

export interface PendingModel3DFocus {
  docId: string;
  elementId?: string;
  pinId?: string;
  isolate?: boolean;
}

interface Model3DStoreState {
  byDoc: Record<string, Model3DPersistedState>;
  /** Transient loaded 3D BIM rooms (`IfcSpace` / `.ambd` rooms / storeys) per document. */
  activeRoomsByDoc: Record<string, BimRoomInfo[]>;
  /** Transient loaded 3D BIM tree roots per document (for 2D ↔ 3D reconciliation). */
  activeRootsByDoc: Record<string, BimNode[]>;
  /** Transient selected BIM node summary per document (shared with PropertiesPanel & Viewport context menu). */
  selectedNodeByDoc: Record<string, SelectedBimNodeSummary | null>;
  /** Pending 2D -> 3D focus request consumed by Model3DPanel when mounted/loaded. */
  pendingFocus: PendingModel3DFocus | null;
  setActiveRooms: (docId: string, rooms: BimRoomInfo[]) => void;
  setActiveRoots: (docId: string, roots: BimNode[]) => void;
  setSelectedNode: (docId: string, node: SelectedBimNodeSummary | null) => void;
  setPendingFocus: (req: PendingModel3DFocus | null) => void;
  consumePendingFocus: (docId: string) => PendingModel3DFocus | null;
  ofDoc: (docId: string | null) => Model3DPersistedState | undefined;
  entryOf: (docId: string | null, modelKey: string) => Model3DEntry;
  setDoc: (docId: string, state: Model3DPersistedState) => void;
  setModelEntry: (docId: string, modelKey: string, entry: Model3DEntry) => void;
  addPin: (docId: string, modelKey: string, pin: Model3DPin) => void;
  updatePin: (docId: string, modelKey: string, pinId: string, patch: Partial<Model3DPin>) => void;
  removePin: (docId: string, modelKey: string, pinId: string) => void;
  setClashStatus: (docId: string, modelKey: string, clashId: string, status: PersistedClashStatus) => void;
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
  return (
    entry.viewpoints.length === 0 &&
    (entry.sheetLinks?.length ?? 0) === 0 &&
    (entry.pins?.length ?? 0) === 0 &&
    Object.keys(entry.clashStatuses ?? {}).length === 0 &&
    !hasSection &&
    entry.projection === "perspective"
  );
}

export const useModel3DStore = create<Model3DStoreState>((set, get) => ({
  byDoc: {},
  activeRoomsByDoc: {},
  activeRootsByDoc: {},
  selectedNodeByDoc: {},
  pendingFocus: null,
  setActiveRooms: (docId, rooms) =>
    set((st) => ({ activeRoomsByDoc: { ...st.activeRoomsByDoc, [docId]: rooms } })),
  setActiveRoots: (docId, roots) =>
    set((st) => ({ activeRootsByDoc: { ...st.activeRootsByDoc, [docId]: roots } })),
  setSelectedNode: (docId, node) =>
    set((st) => ({ selectedNodeByDoc: { ...st.selectedNodeByDoc, [docId]: node } })),
  setPendingFocus: (pendingFocus) => set({ pendingFocus }),
  consumePendingFocus: (docId) => {
    const cur = get().pendingFocus;
    if (!cur || cur.docId !== docId) return null;
    set({ pendingFocus: null });
    return cur;
  },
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
  addPin: (docId, modelKey, pin) => {
    const cur = get().entryOf(docId, modelKey);
    const pins = [...(cur.pins ?? []), pin];
    get().setModelEntry(docId, modelKey, { ...cur, pins });
  },
  updatePin: (docId, modelKey, pinId, patch) => {
    const cur = get().entryOf(docId, modelKey);
    const pins = (cur.pins ?? []).map((p) => (p.id === pinId ? { ...p, ...patch } : p));
    get().setModelEntry(docId, modelKey, { ...cur, pins });
  },
  removePin: (docId, modelKey, pinId) => {
    const cur = get().entryOf(docId, modelKey);
    const pins = (cur.pins ?? []).filter((p) => p.id !== pinId);
    get().setModelEntry(docId, modelKey, { ...cur, pins });
  },
  setClashStatus: (docId, modelKey, clashId, status) => {
    const cur = get().entryOf(docId, modelKey);
    get().setModelEntry(docId, modelKey, {
      ...cur,
      clashStatuses: { ...(cur.clashStatuses ?? {}), [clashId]: status },
    });
  },
  clearDoc: (docId) =>
    set((st) => {
      if (!st.byDoc[docId] && !st.activeRootsByDoc[docId]) return st;
      const next = { ...st.byDoc };
      delete next[docId];
      const nextRoots = { ...st.activeRootsByDoc };
      delete nextRoots[docId];
      return { byDoc: next, activeRootsByDoc: nextRoots };
    }),
}));
