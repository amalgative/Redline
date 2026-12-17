import type { OutlineNode } from "../render/PdfRenderer";

export interface SheetJumpEntry {
  pageIndex: number;
  pageNumber: number;
  label: string;
  bookmarks: string[];
}

function collectOutlineTitles(
  nodes: readonly OutlineNode[],
  byPage: Map<number, string[]>,
): void {
  for (const n of nodes) {
    if (typeof n.pageIndex === "number" && n.pageIndex >= 0 && n.title.trim()) {
      const list = byPage.get(n.pageIndex) ?? [];
      list.push(n.title.trim());
      byPage.set(n.pageIndex, list);
    }
    if (n.children.length > 0) collectOutlineTitles(n.children, byPage);
  }
}

/** Normalize sheet labels cleanly (collapses punctuation/spaces for fast jump typing like `a101` -> `A-101`). */
function compactNorm(s: string): string {
  return s.trim().toLowerCase().replace(/[\s\-_.]+/g, "");
}

/** Build ordered index of every page with resolved sheet label and outline bookmark titles. */
export function buildSheetJumpIndex(
  pageCount: number,
  resolveLabel: (pageIndex: number) => string,
  outline: readonly OutlineNode[] | null | undefined,
): SheetJumpEntry[] {
  const count = Math.max(0, Math.trunc(pageCount));
  const byPage = new Map<number, string[]>();
  if (outline?.length) collectOutlineTitles(outline, byPage);
  const out: SheetJumpEntry[] = [];
  for (let i = 0; i < count; i++) {
    const raw = (resolveLabel(i) || "").trim();
    out.push({
      pageIndex: i,
      pageNumber: i + 1,
      label: raw || String(i + 1),
      bookmarks: byPage.get(i) ?? [],
    });
  }
  return out;
}

/** Filter and rank sheet jump entries by sheet label, compact label, page number, or bookmark title. */
export function filterSheetJump(
  entries: readonly SheetJumpEntry[],
  rawQuery: string,
): SheetJumpEntry[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [...entries];
  const qc = compactNorm(q);

  const scored: { entry: SheetJumpEntry; rank: number }[] = [];
  for (const entry of entries) {
    const lbl = entry.label.toLowerCase();
    const lblC = compactNorm(entry.label);
    const numStr = String(entry.pageNumber);
    const bms = entry.bookmarks.map((b) => b.toLowerCase());

    let rank = Infinity;
    if (lbl === q || (qc && lblC === qc)) rank = 0;
    else if (numStr === q) rank = 1;
    else if (lbl.startsWith(q) || (qc && lblC.startsWith(qc))) rank = 2;
    else if (bms.some((b) => b.startsWith(q))) rank = 3;
    else if (lbl.includes(q) || (qc && lblC.includes(qc)) || numStr.startsWith(q)) rank = 4;
    else if (bms.some((b) => b.includes(q))) rank = 5;

    if (rank < Infinity) scored.push({ entry, rank });
  }
  scored.sort((a, b) => a.rank - b.rank || a.entry.pageIndex - b.entry.pageIndex);
  return scored.map((s) => s.entry);
}
