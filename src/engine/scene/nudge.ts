import { effectiveLocked, layerMap, type Layer } from "./layer";
import { markupBounds, type Markup } from "./markup";
import { translateMarkup } from "./transform";
import type { PageRotation } from "../viewport/pageRotation";

export type NudgeDirection = "left" | "right" | "up" | "down";

export function nudgeDirectionFromKey(key: string): NudgeDirection | null {
  switch (key) {
    case "ArrowLeft":
      return "left";
    case "ArrowRight":
      return "right";
    case "ArrowUp":
      return "up";
    case "ArrowDown":
      return "down";
    default:
      return null;
  }
}

/**
 * Translates an on-screen nudge direction into canonical unrotated PDF deltas
 * (Y-up points), compensating for the active page's rotation.
 */
export function nudgeDelta(
  direction: NudgeDirection,
  step: number,
  rotate: PageRotation = 0,
): { dx: number; dy: number } {
  const sx = direction === "left" ? -step : direction === "right" ? step : 0;
  const sy = direction === "up" ? -step : direction === "down" ? step : 0;
  switch (rotate) {
    case 90:
      return { dx: sy, dy: sx };
    case 180:
      return { dx: -sx, dy: sy };
    case 270:
      return { dx: -sy, dy: -sx };
    default:
      return { dx: sx, dy: -sy };
  }
}

/**
 * Computes pre- and post-translation snapshots for all unlocked markups in
 * `selectedIds`, ready to execute via `ModifyMarkupsCommand`.
 */
export function nudgeMarkups(
  markups: readonly Markup[],
  selectedIds: readonly string[],
  layers: readonly Layer[],
  dx: number,
  dy: number,
): { before: Markup[]; after: Markup[] } {
  if (!selectedIds.length || (dx === 0 && dy === 0)) return { before: [], after: [] };
  const selected = new Set(selectedIds);
  const lmap = layerMap([...layers]);
  const before: Markup[] = [];
  const after: Markup[] = [];
  for (const m of markups) {
    if (!selected.has(m.id) || effectiveLocked(m, lmap)) continue;
    before.push(m);
    after.push(translateMarkup(m, dx, dy));
  }
  return { before, after };
}

/**
 * Returns the bounding box around all selected markups on the primary selected
 * markup's page, or `null` when nothing is selected.
 */
export function selectionBoundsOnPage(
  markups: readonly Markup[],
  selectedIds: readonly string[],
): { page: number; rect: { minX: number; minY: number; maxX: number; maxY: number } } | null {
  if (!selectedIds.length) return null;
  const selected = new Set(selectedIds);
  const hits = markups.filter((m) => selected.has(m.id));
  if (!hits.length) return null;
  const page = hits[0]!.page;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const m of hits) {
    if (m.page !== page) continue;
    const b = markupBounds(m);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  if (!Number.isFinite(minX)) return null;
  return { page, rect: { minX, minY, maxX, maxY } };
}
