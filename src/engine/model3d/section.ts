import { boxSize, type Box3 } from "./camera";

export interface SectionState {
  xEnabled: boolean;
  xPct: number;
  yEnabled: boolean;
  yPct: number;
  zEnabled: boolean;
  zPct: number;
}

export interface SavedViewpoint {
  id: string;
  name: string;
  orbit: { theta: number; phi: number; distance: number };
  target: [number, number, number];
}

export const DEFAULT_SECTION_STATE: SectionState = {
  xEnabled: false,
  xPct: 100,
  yEnabled: false,
  yPct: 100,
  zEnabled: false,
  zPct: 100,
};

/**
 * Compute the Three.js Plane constant for a `Vector3(-1|0|0, ...)` clip plane
 * cutting at `pct` in `[0, 100]` between `[min, max]`.
 * Leaves a tiny positive epsilon when `pct >= 100` so the outer surface stays unclipped.
 */
export function sectionPlaneConstant(min: number, max: number, pct: number): number {
  const clamped = Math.max(0, Math.min(100, pct));
  const span = Math.max(0.0001, max - min);
  const pos = min + (span * clamped) / 100;
  return clamped >= 99.9 ? pos + 1e-4 : pos;
}

/** Format axis-aligned bounding-box dimensions (`W × H × D`) for display in the Model panel. */
export function formatBoxDimensions(box: Box3): string {
  const [w, h, d] = boxSize(box);
  const fmt = (n: number) => Math.max(0, n).toFixed(2);
  return `${fmt(w)} × ${fmt(h)} × ${fmt(d)}`;
}
