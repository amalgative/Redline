import { create } from "zustand";

/**
 * An open document's plain, serializable state. Heavy runtime resources
 * (renderer, PDF bytes, rendered pages) live in the imperative docRegistry,
 * keyed by the same id.
 */
export interface Document {
  id: string;
  path: string | null; // source PDF path (null for unsaved/scratch)
  amedPath: string | null; // sidecar/project path for markup persistence
  name: string; // display filename
  pageCount: number;
  currentPage: number; // 0-based
  schemaVersion: number | null;
}

interface DocumentsStore {
  documents: Document[];
  activeDocId: string | null;
  /** Last active dockview document pane id (survives focusing chrome/tool side panels). */
  activePaneId: string | null;
  addDocument: (doc: Document) => void;
  removeDocument: (id: string) => void;
  updateDocument: (id: string, patch: Partial<Document>) => void;
  /** Navigate a document to a page (clamped to its page range). */
  setCurrentPage: (id: string, page: number) => void;
  setActiveDoc: (id: string | null) => void;
  setActivePane: (paneId: string | null) => void;
  getActive: () => Document | null;
}

/**
 * Registry of open documents + which one is active. The active document is what
 * the Markups List, status bar, and (until tiling) the viewport follow.
 */
export const useDocumentsStore = create<DocumentsStore>((set, get) => ({
  documents: [],
  activeDocId: null,
  activePaneId: null,
  addDocument: (doc) =>
    set((s) => ({
      documents: [...s.documents.filter((d) => d.id !== doc.id), doc],
      activeDocId: doc.id,
    })),
  // Pure list removal. activeDocId is owned by the shell (dockview's active
  // panel) — it corrects the active id via setActiveDoc when a panel closes.
  removeDocument: (id) =>
    set((s) => ({ documents: s.documents.filter((d) => d.id !== id) })),
  updateDocument: (id, patch) =>
    set((s) => ({
      documents: s.documents.map((d) => (d.id === id ? { ...d, ...patch } : d)),
    })),
  setCurrentPage: (id, page) =>
    set((s) => ({
      documents: s.documents.map((d) =>
        d.id === id ? { ...d, currentPage: Math.max(0, Math.min(d.pageCount - 1, page)) } : d,
      ),
    })),
  setActiveDoc: (activeDocId) =>
    set((s) => ({ activeDocId, activePaneId: activeDocId ? s.activePaneId : null })),
  setActivePane: (activePaneId) => set({ activePaneId }),
  getActive: () => {
    const { documents, activeDocId } = get();
    return documents.find((d) => d.id === activeDocId) ?? null;
  },
}));
