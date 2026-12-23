export type RailColumnsSetting = "auto" | 1 | 2 | 3;

export interface AutoRailLanesOptions {
  /** Available main-axis length in CSS pixels (clientHeight for vertical, clientWidth for horizontal). */
  availPx: number;
  /** Item counts for each visible group in display order. */
  groupSizes: readonly number[];
  /** Single button size along the main axis in CSS pixels (scaled by --ui-scale). */
  buttonPx: number;
  /** Gap between buttons inside a group (default 4px). */
  gapPx?: number;
  /** Separator thickness between groups excluding surrounding gaps (default 5px). */
  sepPx?: number;
  /** Total start+end padding along the rail's main axis (default 10px). */
  paddingPx?: number;
  /** Maximum auto lane count (default 3). */
  maxLanes?: 1 | 2 | 3;
}

/**
 * Computes the smallest lane count (1, 2, or 3) needed so all groups fit
 * along `availPx` without scrolling. Falls back to `1` when `availPx <= 0`
 * or there are no groups, and caps at `maxLanes`.
 */
export function computeAutoRailLanes({
  availPx,
  groupSizes,
  buttonPx,
  gapPx = 4,
  sepPx = 5,
  paddingPx = 10,
  maxLanes = 3,
}: AutoRailLanesOptions): 1 | 2 | 3 {
  const nonEmpty = groupSizes.filter((n) => n > 0);
  if (availPx <= 0 || nonEmpty.length === 0) return 1;
  const btn = Math.max(1, buttonPx);
  const sepTotal = Math.max(0, nonEmpty.length - 1) * (sepPx + 2 * gapPx);

  for (let lanes = 1; lanes <= maxLanes; lanes++) {
    let needed = paddingPx + sepTotal;
    for (const count of nonEmpty) {
      const rows = Math.ceil(count / lanes);
      needed += rows * btn + Math.max(0, rows - 1) * gapPx;
    }
    if (needed <= availPx) return lanes as 1 | 2 | 3;
  }
  return maxLanes;
}

/**
 * Resolves a rail's column/row setting (`"auto" | 1 | 2 | 3`) to a concrete
 * lane count for layout and `useRail`. Explicit numeric choices always win.
 */
export function resolveRailColumns(
  setting: RailColumnsSetting,
  opts: AutoRailLanesOptions,
): 1 | 2 | 3 {
  return setting === "auto" ? computeAutoRailLanes(opts) : setting;
}
