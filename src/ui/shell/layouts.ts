/**
 * Viewport layout presets — tile the open viewport panes into a grid. Panes are
 * arranged row-major into up to `cols × rows` cells; extra panes tab into the
 * last cell. This is the seed of the serializable workspace layout (spec §23):
 * a preset is just plain data the shell applies to dockview.
 */
export interface LayoutPreset {
  id: string;
  label: string;
  cols: number;
  rows: number;
}

export const LAYOUT_PRESETS: LayoutPreset[] = [
  { id: "single", label: "Single", cols: 1, rows: 1 },
  { id: "cols2", label: "Side by side", cols: 2, rows: 1 },
  { id: "rows2", label: "Stacked", cols: 1, rows: 2 },
  { id: "cols3", label: "Three across", cols: 3, rows: 1 },
  { id: "grid2", label: "Quad (2×2)", cols: 2, rows: 2 },
  { id: "grid3", label: "Grid (3×3)", cols: 3, rows: 3 },
];

/** A dockview add-panel position relative to an already-placed panel. */
export interface PanePosition {
  referencePanel: string;
  direction: "within" | "right" | "below";
}

/**
 * Compute the add-panel position for each pane id when rebuilding the layout as
 * a `cols × rows` grid. `undefined` = the root pane (first group). Cells fill
 * row-major: a new column docks to the right of the column header to its left;
 * a new row docks below the cell above it; overflow panes tab into the last cell.
 */
export function gridPositions(
  ids: string[],
  cols: number,
  rows: number,
): (PanePosition | undefined)[] {
  const capacity = cols * rows;
  const anchors: (string | undefined)[] = new Array(capacity);
  return ids.map((id, i) => {
    const cell = Math.min(i, capacity - 1);
    const r = Math.floor(cell / cols);
    const c = cell % cols;
    let pos: PanePosition | undefined;
    if (anchors[cell] != null) {
      pos = { referencePanel: anchors[cell]!, direction: "within" };
    } else if (i === 0) {
      pos = undefined;
    } else if (r === 0) {
      pos = { referencePanel: anchors[c - 1]!, direction: "right" };
    } else {
      pos = { referencePanel: anchors[(r - 1) * cols + c]!, direction: "below" };
    }
    if (anchors[cell] == null) anchors[cell] = id;
    return pos;
  });
}
