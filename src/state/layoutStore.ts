import { create } from "zustand";
import type { FieldDockPosition } from "../engine/viewport/touchGestures";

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
  /** Custom column widths (id -> CSS px). Absent id uses natural column width. */
  markupColWidths: Record<string, number>;
  /** Markups List sort column id, or null for natural (insertion) order. */
  markupsSortCol: string | null;
  /** Sort direction: 1 = ascending, -1 = descending. */
  markupsSortDir: 1 | -1;
  /** Markups List "Group by" column id, or null for no grouping. */
  markupsGroupBy: string | null;
  /** Field Quick Bar dock edge (bottom, left, or right — always in-flow). */
  fieldDockPos: FieldDockPosition;
  setFieldDockPos: (pos: FieldDockPosition) => void;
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
  /** Set a Markups List column's explicit pixel width (null clears to auto). */
  setMarkupColWidth: (id: string, width: number | null) => void;
  /** Reset all custom Markups List column widths to auto. */
  resetMarkupColWidths: () => void;
  /** Replace the Markups List's whole arrangement at once — applying a saved view. */
  applyMarkupArrangement: (a: {
    colVis: Record<string, boolean>;
    colOrder: string[];
    sortCol: string | null;
    sortDir: 1 | -1;
    groupBy: string | null;
    colWidths?: Record<string, number>;
  }) => void;
}

export const MARKUPS_MIN_H = 80;
export const MARKUPS_MAX_H = 700;

export const PAGES_THUMB_MIN = 60;
export const PAGES_THUMB_MAX = 260;

export const MARKUP_COL_MIN_W = 48;
export const MARKUP_COL_MAX_W = 600;

export const useLayoutStore = create<LayoutStore>((set) => ({
  markupsCollapsed: true,
  markupsHeight: 220,
  pagesThumbSize: 120,
  markupColVis: {},
  markupColOrder: [],
  markupColWidths: {},
  markupsSortCol: null,
  markupsSortDir: 1,
  markupsGroupBy: null,
  fieldDockPos: "bottom",
  setFieldDockPos: (fieldDockPos) => set({ fieldDockPos }),
  toggleMarkups: () => set((s) => ({ markupsCollapsed: !s.markupsCollapsed })),
  setMarkupsCollapsed: (markupsCollapsed) => set({ markupsCollapsed }),
  setMarkupsHeight: (height) =>
    set({ markupsHeight: Math.max(MARKUPS_MIN_H, Math.min(MARKUPS_MAX_H, height)) }),
  setPagesThumbSize: (size) =>
    set({ pagesThumbSize: Math.max(PAGES_THUMB_MIN, Math.min(PAGES_THUMB_MAX, size)) }),
  setMarkupColVis: (id, visible) =>
    set((s) => ({ markupColVis: { ...s.markupColVis, [id]: visible } })),
  setMarkupColOrder: (ids) => set({ markupColOrder: ids }),
  setMarkupColWidth: (id, width) =>
    set((s) => {
      const next = { ...s.markupColWidths };
      if (width === null || !Number.isFinite(width)) delete next[id];
      else next[id] = Math.round(Math.max(MARKUP_COL_MIN_W, Math.min(MARKUP_COL_MAX_W, width)));
      return { markupColWidths: next };
    }),
  resetMarkupColWidths: () => set({ markupColWidths: {} }),
  setMarkupsGroupBy: (id) => set({ markupsGroupBy: id }),
  // ⚠ Copies: the store must never share an array or a map with the view it was applied from.
  applyMarkupArrangement: (a) =>
    set((s) => ({
      markupColVis: { ...a.colVis },
      markupColOrder: [...a.colOrder],
      markupColWidths: a.colWidths ? { ...a.colWidths } : s.markupColWidths,
      markupsSortCol: a.sortCol,
      markupsSortDir: a.sortCol === null ? 1 : a.sortDir,
      markupsGroupBy: a.groupBy,
    })),
  setMarkupSort: (id, dir) => set({ markupsSortCol: id, markupsSortDir: id === null ? 1 : dir }),
  cycleMarkupSort: (id) =>
    set((s) => {
      if (s.markupsSortCol !== id) return { markupsSortCol: id, markupsSortDir: 1 };
      if (s.markupsSortDir === 1) return { markupsSortDir: -1 };
      return { markupsSortCol: null, markupsSortDir: 1 }; // third click clears
    }),
}));
