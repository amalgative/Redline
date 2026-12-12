import type { MediaSize } from "./job";

/**
 * Large-format tiling — `spec_hard.md` §H3.2's *"the piece generic PDF apps lack
 * and AEC users need on site"*.
 *
 * A 36×24 drawing split onto letter sheets that reassemble with tape, with a
 * bleed so the seams overlap rather than butt, optional cut marks, and a tile
 * index in the margin so six identical-looking sheets can be put back in order.
 *
 * ⚠⚠ **The overlap is what makes this usable and what makes the arithmetic
 * non-obvious.** Tiles do not step by the sheet width — they step by the sheet
 * width MINUS the overlap, because each tile repeats a strip of its neighbour.
 * Stepping by the full width leaves a gap of exactly `overlapPt` at every seam:
 * the tiles still look right individually, the count is still plausible, and the
 * drawing is missing a stripe wherever two sheets meet. That is the failure this
 * module's tests exist to prevent, and it is invisible on any single tile.
 *
 * ⚠ Everything here is PURE GEOMETRY in canonical PDF points (y-UP). No pdf-lib,
 * no drawing — `compose.ts` renders what this returns. That is what lets the
 * seam-reassembly claim be tested by arithmetic rather than by printing.
 */

/** The margin a printer cannot reach, and where the tile index is drawn. */
export const TILE_MARGIN_PT = 18; // 0.25"

/** One output sheet: which rectangle of the source page it carries. */
export interface Tile {
  /** 0-based position in the grid. */
  col: number;
  row: number;
  /** Source rectangle in canonical page points (y-UP, origin bottom-left). */
  x: number;
  y: number;
  width: number;
  height: number;
  /** 1-based sequence number, in reading order. */
  index: number;
}

export interface TileLayout {
  cols: number;
  rows: number;
  tiles: Tile[];
  /** The printable area of one sheet, after margins. */
  cellWidth: number;
  cellHeight: number;
}

/**
 * Split a page into `media`-sized tiles with `overlapPt` of shared bleed.
 *
 * ⚠ **The step is `cell - overlap`, not `cell`.** See the module note: stepping
 * by the full cell drops a strip of the drawing at every seam.
 *
 * ⚠ An overlap at or beyond the printable cell would make the step zero or
 * negative and tile forever, so it is clamped to leave at least a quarter of the
 * cell as forward progress. A caller passing something absurd gets fewer, saner
 * tiles rather than a hang.
 */
export function tilePage(
  page: { widthPt: number; heightPt: number },
  media: MediaSize,
  overlapPt: number,
  opts: { margin?: number } = {},
): TileLayout {
  const margin = opts.margin ?? TILE_MARGIN_PT;
  const cellWidth = Math.max(1, media.widthPt - margin * 2);
  const cellHeight = Math.max(1, media.heightPt - margin * 2);

  const overlap = Math.max(0, Math.min(overlapPt, Math.min(cellWidth, cellHeight) * 0.75));
  const stepX = cellWidth - overlap;
  const stepY = cellHeight - overlap;

  // ⚠ Ceil over the STEP, with the first tile's own extra width credited back:
  // n tiles cover `cell + (n-1)*step`, so the count solves that, not `w/cell`.
  const cols = Math.max(1, Math.ceil((page.widthPt - overlap) / stepX));
  const rows = Math.max(1, Math.ceil((page.heightPt - overlap) / stepY));

  const tiles: Tile[] = [];
  // ⚠ Reading order is TOP-LEFT first, because that is how someone lays sheets
  // out on a table — but canonical Y grows UP, so row 0 is the HIGHEST y.
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = col * stepX;
      const top = page.heightPt - row * stepY;
      const y = Math.max(0, top - cellHeight);
      tiles.push({
        col, row, x, y,
        // The last tile in a run is short when the page does not divide evenly;
        // it must not read past the page edge or it prints blank paper as if it
        // were drawing.
        width: Math.min(cellWidth, page.widthPt - x),
        height: Math.min(cellHeight, top - y),
        index: row * cols + col + 1,
      });
    }
  }
  return { cols, rows, tiles, cellWidth, cellHeight };
}

/**
 * The margin label for a tile — `spec_hard.md` §H3.2's *"Sheet A-101 — tile
 * 2/6"*.
 *
 * ⚠ Without a sheet name it still says which tile of how many. Six unlabelled
 * letter sheets from an ARCH D drawing are genuinely hard to reassemble, and the
 * label costs nothing.
 */
export function tileLabel(tile: Tile, total: number, sheetName?: string): string {
  const which = `tile ${tile.index}/${total}`;
  return sheetName ? `${sheetName} — ${which}` : which;
}

/** A cut mark: a short rule at a corner of the printable cell. */
export interface CutMark {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/**
 * Corner cut marks for one sheet, in SHEET coordinates (y-UP, origin
 * bottom-left of the physical sheet).
 *
 * ⚠ They mark the printable cell's corners, not the sheet's — the cell is what
 * you trim to, and trimming to the sheet edge would cut off the overlap that
 * makes the seam work.
 */
export function cutMarks(media: MediaSize, margin = TILE_MARGIN_PT, len = 12): CutMark[] {
  const l = margin;
  const r = media.widthPt - margin;
  const b = margin;
  const t = media.heightPt - margin;
  const marks: CutMark[] = [];
  for (const [x, y] of [[l, b], [r, b], [l, t], [r, t]] as const) {
    const dx = x === l ? -len : len;
    const dy = y === b ? -len : len;
    // An L at each corner: one arm out along each axis, pointing off the cell.
    marks.push({ x1: x, y1: y, x2: x + dx, y2: y });
    marks.push({ x1: x, y1: y, x2: x, y2: y + dy });
  }
  return marks;
}
