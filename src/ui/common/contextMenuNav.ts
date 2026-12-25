/**
 * Pure keyboard navigation helpers for ContextMenu and fly-out submenus.
 * Disabled items are skipped; navigation wraps cleanly around ends.
 */

export interface MenuNavItem {
  disabled?: boolean;
}

/** Return the first or last enabled index in `items`, or `-1` if none are enabled. */
export function edgeEnabledMenuIndex(items: readonly MenuNavItem[], edge: "first" | "last"): number {
  if (edge === "first") {
    for (let i = 0; i < items.length; i++) {
      if (!items[i]?.disabled) return i;
    }
    return -1;
  }
  for (let i = items.length - 1; i >= 0; i--) {
    if (!items[i]?.disabled) return i;
  }
  return -1;
}

/**
 * Step from `currentIndex` by `delta` (+1 down, -1 up), skipping disabled entries
 * and wrapping around the menu edges. Returns `-1` when no item is enabled.
 */
export function nextEnabledMenuIndex(
  items: readonly MenuNavItem[],
  currentIndex: number,
  delta: 1 | -1,
): number {
  const n = items.length;
  if (n === 0) return -1;
  const start = currentIndex < 0 || currentIndex >= n ? (delta === 1 ? -1 : n) : currentIndex;
  for (let step = 1; step <= n; step++) {
    const idx = ((start + delta * step) % n + n) % n;
    if (!items[idx]?.disabled) return idx;
  }
  return -1;
}
