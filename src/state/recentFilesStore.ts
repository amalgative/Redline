import { create } from "zustand";

/** A recently-opened document (PDF or .amed), most-recent first in the list. */
export interface RecentFile {
  path: string; // source path (or the browser sample path in DEV)
  name: string; // display filename
  openedAt: number; // epoch ms of the most recent open
}

/** How many entries the Open Recent list keeps. */
export const RECENT_LIMIT = 12;

interface RecentFilesStore {
  recent: RecentFile[];
  /** Record an open (moves an existing path to the front, dedups, caps). */
  record: (file: { path: string; name: string }) => void;
  /** Drop a single entry by path. */
  remove: (path: string) => void;
  /** Clear the whole list. */
  clear: () => void;
  /** Replace the list wholesale (used when hydrating from disk). */
  hydrate: (recent: RecentFile[]) => void;
}

/**
 * The Open Recent list — recently-opened documents, most-recent first. A plain
 * serializable store (persisted to `recent.json` / localStorage by App.tsx, like
 * profiles). Populated when a document opens; consumed by the File ▸ Open Recent
 * submenu and the Folder panel's Recent section.
 */
export const useRecentFilesStore = create<RecentFilesStore>((set) => ({
  recent: [],
  record: ({ path, name }) =>
    set((s) => ({
      recent: [
        { path, name, openedAt: Date.now() },
        ...s.recent.filter((r) => r.path !== path),
      ].slice(0, RECENT_LIMIT),
    })),
  remove: (path) => set((s) => ({ recent: s.recent.filter((r) => r.path !== path) })),
  clear: () => set({ recent: [] }),
  hydrate: (recent) => set({ recent: recent.slice(0, RECENT_LIMIT) }),
}));
