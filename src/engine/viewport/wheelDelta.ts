/**
 * Normalize DOM WheelEvent deltas across PIXEL (0), LINE (1), and PAGE (2) modes
 * so Windows/Linux mouse wheels scroll consistently in continuous view.
 */
export function normalizeWheelDelta(
  deltaX: number,
  deltaY: number,
  deltaMode: number,
  surfaceHeight: number,
): { dx: number; dy: number } {
  if (deltaMode === 1) {
    return { dx: deltaX * 40, dy: deltaY * 40 };
  }
  if (deltaMode === 2) {
    const pagePx = Math.max(100, surfaceHeight);
    return { dx: deltaX * pagePx, dy: deltaY * pagePx };
  }
  return { dx: deltaX, dy: deltaY };
}
