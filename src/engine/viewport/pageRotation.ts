import type { ViewportState } from "./ViewportTransform";

/**
 * Page-rotation display math. A logical page may carry an extra rotation
 * (state/pageModelStore) that the renderer bakes into the raster + text layer
 * (display space). Markups, however, stay in UNROTATED source coordinates
 * (canonical PDF points, invariant §2). To draw them rotated WITH the page — and
 * to interpret pointer input — the viewport composes ONE extra screen-space
 * affine on the markup/interaction canvases, and its inverse on input. This is
 * the only place page rotation touches the coordinate mapping.
 *
 * The affine maps the point pdfToScreen(vp, sourceHeight, x, y) produces (the
 * page drawn UNROTATED at the same pan/zoom) to where that content actually sits
 * once the page is rotated. It's a pure quarter-turn (det ±1), so lengths / line
 * widths are preserved — no distortion.
 */

export type PageRotation = 0 | 90 | 180 | 270;

/** A page's SOURCE (unrotated) dims from its display dims + rotation. */
export function sourceDims(
  displayWidth: number,
  displayHeight: number,
  rotate: PageRotation,
): { sw: number; sh: number } {
  return rotate === 90 || rotate === 270
    ? { sw: displayHeight, sh: displayWidth }
    : { sw: displayWidth, sh: displayHeight };
}

/** A 2×3 affine as canvas transform components (x' = a·x + c·y + e, y' = b·x + d·y + f). */
export interface Affine {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

/**
 * The screen-space rotation affine for a rotated page, or null for rotate 0
 * (identity — callers skip the transform). `sw`/`sh` are the SOURCE dims.
 * Translation depends on the pan (offset) and zoom (scale), so recompute per
 * viewport change.
 */
export function rotationAffine(
  vp: ViewportState,
  rotate: PageRotation,
  sw: number,
  sh: number,
): Affine | null {
  if (!rotate) return null;
  const ox = vp.offsetX;
  const oy = vp.offsetY;
  const k = vp.scale;
  switch (rotate) {
    case 90:
      // R=[[0,-1],[1,0]], t=(sh,0)
      return { a: 0, b: 1, c: -1, d: 0, e: ox + oy + k * sh, f: oy - ox };
    case 180:
      // R=[[-1,0],[0,-1]], t=(sw,sh)
      return { a: -1, b: 0, c: 0, d: -1, e: 2 * ox + k * sw, f: 2 * oy + k * sh };
    case 270:
      // R=[[0,1],[-1,0]], t=(0,sw)
      return { a: 0, b: -1, c: 1, d: 0, e: ox - oy, f: oy + ox + k * sw };
  }
  return null;
}

/** Apply a forward affine to a screen point. */
export function applyAffine(t: Affine, x: number, y: number): { x: number; y: number } {
  return { x: t.a * x + t.c * y + t.e, y: t.b * x + t.d * y + t.f };
}

/** Apply the inverse of an affine to a screen point (input mapping). */
export function invertAffine(t: Affine, x: number, y: number): { x: number; y: number } {
  const det = t.a * t.d - t.b * t.c;
  const dx = x - t.e;
  const dy = y - t.f;
  return { x: (t.d * dx - t.c * dy) / det, y: (-t.b * dx + t.a * dy) / det };
}
