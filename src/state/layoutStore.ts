import { create } from "zustand";

/**
 * UI layout state — panel/sheet visibility + sizing. Kept separate from document
 * (scene) and app (viewport) state. This is the seed of the serializable
 * workspace-profile layout (spec §23): everything here is plain data that a
 * `.amedprofile` can capture and restore.
 */
interface LayoutStore {
  /** Markups List bottom sheet minimized to the footer status bar. */
  markupsCollapsed: boolean;
  /** Expanded height of the Markups List bottom sheet, in CSS px. */
  markupsHeight: number;
  /** Pages panel thumbnail width, in CSS px (drives the grid column size). */
  pagesThumbSize: number;
  /** Markups List per-column visibility OVERRIDES (id → shown). A column absent
   *  here falls back to its own `defaultVisible`, so new columns can default
   *  hidden or shown as appropriate. */
  markupColVis: Record<string, boolean>;
  /** Markups List column display order (ids). Columns not listed keep their
   *  natural order after the listed ones (so new columns append at the end). */
  markupColOrder: string[];
  /** Markups List sort column id, or null for natural (insertion) order. */
  markupsSortCol: string | null;
  /** Sort direction: 1 = ascending, -1 = descending. */
  markupsSortDir: 1 | -1;
  /** Markups List "Group by" column id, or null for no grouping. */
  markupsGroupBy: string | null;
  toggleMarkups: () => void;
  setMarkupsCollapsed: (collapsed: boolean) => void;
  setMarkupsHeight: (height: number) => void;
  setPagesThumbSize: (size: number) => void;
  /** Set a Markups List column's visibility override by id. */
  setMarkupColVis: (id: string, visible: boolean) => void;
  /** Replace the Markups List column display order. */
  setMarkupColOrder: (ids: string[]) => void;
  /** Cycle a column's sort: ascending → descending → off (natural order). */
  cycleMarkupSort: (id: string) => void;
  /** Sort the Markups List by a column in a stated direction (null = natural order). */
  setMarkupSort: (id: string | null, dir: 1 | -1) => void;
  /** Group the Markups List by a column (null = no grouping). */
  setMarkupsGroupBy: (id: string | null) => void;
  /** Replace the Markups List's whole arrangement at once — applying a saved view. */
  applyMarkupArrangement: (a: { colVis: Record<string, boolean>; colOrder: string[]; sortCol: string | null; sortDir: 1 | -1; groupBy: string | null }) => void;
}

export const MARKUPS_MIN_H = 80;
export const MARKUPS_MAX_H = 700;

export const PAGES_THUMB_MIN = 60;
export const PAGES_THUMB_MAX = 260;

export const useLayoutStore = create<LayoutStore>((set) => ({
  markupsCollapsed: false,
  markupsHeight: 220,
  pagesThumbSize: 120,
  markupColVis: {},
  markupColOrder: [],
  markupsSortCol: null,
  markupsSortDir: 1,
  markupsGroupBy: null,
  toggleMarkups: () => set((s) => ({ markupsCollapsed: !s.markupsCollapsed })),
  setMarkupsCollapsed: (markupsCollapsed) => set({ markupsCollapsed }),
  setMarkupsHeight: (height) =>
    set({ markupsHeight: Math.max(MARKUPS_MIN_H, Math.min(MARKUPS_MAX_H, height)) }),
  setPagesThumbSize: (size) =>
    set({ pagesThumbSize: Math.max(PAGES_THUMB_MIN, Math.min(PAGES_THUMB_MAX, size)) }),
  setMarkupColVis: (id, visible) =>
    set((s) => ({ markupColVis: { ...s.markupColVis, [id]: visible } })),
  setMarkupColOrder: (ids) => set({ markupColOrder: ids }),
  setMarkupsGroupBy: (id) => set({ markupsGroupBy: id }),
  // ⚠ Copies: the store must never share an array or a map with the view it was applied from.
  applyMarkupArrangement: (a) =>
    set({
      markupColVis: { ...a.colVis },
      markupColOrder: [...a.colOrder],
      markupsSortCol: a.sortCol,
      markupsSortDir: a.sortCol === null ? 1 : a.sortDir,
      markupsGroupBy: a.groupBy,
    }),
  setMarkupSort: (id, dir) => set({ markupsSortCol: id, markupsSortDir: id === null ? 1 : dir }),
  cycleMarkupSort: (id) =>
    set((s) => {
      if (s.markupsSortCol !== id) return { markupsSortCol: id, markupsSortDir: 1 };
      if (s.markupsSortDir === 1) return { markupsSortDir: -1 };
      return { markupsSortCol: null, markupsSortDir: 1 }; // third click clears
    }),
}));
