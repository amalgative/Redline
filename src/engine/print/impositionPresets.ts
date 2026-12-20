import type { BookletBinding } from "./booklet";

export type ImpositionMode = "actual" | "fit" | "tile" | "booklet" | "nup";

export interface ImpositionPreset {
  id: string;
  name: string;
  builtin?: boolean;
  mode: ImpositionMode;
  cols?: number;
  rows?: number;
  binding?: BookletBinding;
  mediaName?: string;
}

export interface NupCell {
  pageIndex: number;
  col: number;
  row: number;
}

export interface NupSheet {
  sheetIndex: number;
  cols: number;
  rows: number;
  cells: NupCell[];
}

export const BUILTIN_IMPOSITION_PRESETS: readonly ImpositionPreset[] = [
  { id: "preset-booklet-2up", name: "2-up Booklet", builtin: true, mode: "booklet", binding: "left", mediaName: "Letter" },
  { id: "preset-handout-4up", name: "4-up Handout (2×2)", builtin: true, mode: "nup", cols: 2, rows: 2, mediaName: "Letter" },
  { id: "preset-nup-2x1", name: "N-up 2×1", builtin: true, mode: "nup", cols: 2, rows: 1, mediaName: "Tabloid" },
  { id: "preset-archd-tile", name: "ARCH-D → Letter Tile", builtin: true, mode: "tile", mediaName: "Letter" },
];

/** Plan N-up grid sheets across `pageCount` pages for `cols × rows` per sheet. */
export function planNupGrid(pageCount: number, cols: number, rows: number): NupSheet[] {
  const c = Math.max(1, Math.floor(cols));
  const r = Math.max(1, Math.floor(rows));
  const perSheet = c * r;
  const total = Math.max(0, Math.floor(pageCount));
  const sheets: NupSheet[] = [];
  for (let start = 0; start < total; start += perSheet) {
    const cells: NupCell[] = [];
    for (let i = 0; i < perSheet && start + i < total; i++) {
      cells.push({
        pageIndex: start + i,
        col: i % c,
        row: Math.floor(i / c),
      });
    }
    sheets.push({ sheetIndex: sheets.length, cols: c, rows: r, cells });
  }
  return sheets;
}

const STORAGE_KEY = "amalgative.redline.impositionPresets.v1";

export function loadUserImpositionPresets(): ImpositionPreset[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((p) => p && typeof p.id === "string" && typeof p.name === "string" && typeof p.mode === "string");
  } catch {
    return [];
  }
}

export function saveUserImpositionPresets(presets: readonly ImpositionPreset[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(presets.filter((p) => !p.builtin)));
  } catch {
    /* ignore storage quota failures */
  }
}
