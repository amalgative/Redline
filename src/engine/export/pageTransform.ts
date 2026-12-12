/**
 * The canonical ↔ PDF user-space transform — the ONE place that reconciles where
 * markups are authored with where they must be written into a PDF.
 *
 * ## The two spaces
 *
 * **Canonical space** (what every markup stores, plan.md §3) is defined by the
 * RENDERED page: pdf.js builds its viewport from `page.view`, which is the
 * **CropBox**, and at the total rotation the sheet is displayed with. So
 * canonical (0,0) is the bottom-left of the *displayed, cropped* page, Y-up.
 *
 * **PDF user space** is what pdf-lib draws into. Its origin is the user-space
 * origin — NOT the CropBox corner, and not rotated.
 *
 * The two coincide only when the CropBox origin is (0,0) *and* the page has no
 * rotation. That is true of every sample in `fixtures/`, which is exactly why this
 * mismatch went unnoticed: markups looked right on screen and re-imported to the
 * same place, while the saved file placed them somewhere else entirely for any
 * viewer that reads the content honestly.
 *
 * ## The mapping
 *
 * For CropBox `[x0 y0 x1 y1]` and total rotation θ (the page's intrinsic
 * `/Rotate` plus any rotation we bake), canonical → user is a rigid motion:
 *
 * ```
 *   θ=0    (x, y) → (x0 + x,  y0 + y)
 *   θ=90   (x, y) → (x1 - y,  y0 + x)
 *   θ=180  (x, y) → (x1 - x,  y1 - y)
 *   θ=270  (x, y) → (x0 + y,  y1 - x)
 * ```
 *
 * Each was verified against pdf.js's own `viewport.convertToPdfPoint` on
 * synthesized cropped / rotated / rotated+cropped pages, so this is pdf.js's
 * mapping restated in closed form rather than an independent guess at it (see
 * `pageTransform.test.ts`).
 *
 * Determinant is ±1, so lengths and stroke widths pass through untouched — the
 * matrix can be concatenated onto a page's content stream and every markup drawn
 * in canonical coordinates as if nothing had changed.
 */

/** A PDF box (CropBox / MediaBox) in user space. */
export interface PdfBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Quarter-turn rotations, clockwise, as PDF `/Rotate` uses them. */
export type Quarter = 0 | 90 | 180 | 270;

/**
 * A PDF transformation matrix `[a b c d e f]`, i.e.
 * `x' = a·x + c·y + e`, `y' = b·x + d·y + f` — the argument order the `cm`
 * operator takes.
 */
export type Matrix = [number, number, number, number, number, number];

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** Snap any angle to the quarter turn PDF viewers actually honour. */
export function normalizeQuarter(deg: number): Quarter {
  const q = (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
  return q as Quarter;
}

/**
 * The matrix taking CANONICAL coordinates to PDF USER SPACE for a page with the
 * given CropBox, displayed at `rotate` (intrinsic `/Rotate` + any baked delta).
 *
 * Concatenate this onto a page's content stream and canonical coordinates can be
 * written straight through.
 */
export function canonicalToUser(box: PdfBox, rotate: Quarter): Matrix {
  switch (rotate) {
    case 90:
      // (x, y) → (x1 - y, y0 + x)
      return [0, 1, -1, 0, box.x1, box.y0];
    case 180:
      // (x, y) → (x1 - x, y1 - y)
      return [-1, 0, 0, -1, box.x1, box.y1];
    case 270:
      // (x, y) → (x0 + y, y1 - x)
      return [0, -1, 1, 0, box.x0, box.y1];
    default:
      // (x, y) → (x0 + x, y0 + y)
      return [1, 0, 0, 1, box.x0, box.y0];
  }
}

/** Apply a matrix to a point (for tests and for callers that map a few points). */
export function applyMatrix(m: Matrix, x: number, y: number): { x: number; y: number } {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

/** Invert an affine matrix. Derived rather than hand-written per rotation, so the
 *  inverse cannot drift from {@link canonicalToUser} as that changes. */
export function invertMatrix(m: Matrix): Matrix {
  const det = m[0] * m[3] - m[1] * m[2];
  const a = m[3] / det;
  const b = -m[1] / det;
  const c = -m[2] / det;
  const d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

/**
 * The matrix taking PDF USER SPACE back to CANONICAL coordinates — the inverse
 * of {@link canonicalToUser}.
 *
 * Anything that reads geometry OUT of a PDF's content stream lands in user space
 * and has to come through here before it can be compared with markups. That is
 * snap-to-content: `pointsFromOperatorList` replays the stream from the identity
 * matrix, so on a page whose CropBox origin isn't (0,0) its vertices are offset
 * by exactly that origin, and snapping latches onto positions the content isn't
 * at.
 */
export function userToCanonical(box: PdfBox, rotate: Quarter): Matrix {
  return invertMatrix(canonicalToUser(box, rotate));
}

/** An axis-aligned rectangle, in whichever space the caller is working in. */
export interface AxisRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * An axis-aligned rect through `m`, re-derived from ALL FOUR corners.
 *
 * ⚠ **Mapping only (minX,minY) and (maxX,maxY) is wrong under any rotation.** A
 * quarter turn swaps the axes, so those two corners come back as (min,max) and
 * (max,min) — and a rect built from them straight has `minX > maxX`. Nothing
 * throws: an intersection test against an inverted rect is simply false
 * everywhere, so the feature reads as "found nothing" rather than as a bug. On
 * an unrotated, origin-CropBox page the two spellings agree exactly, which is
 * why this survives every simple fixture (HANDOFF trap 3).
 *
 * ⚠ The result is the axis-aligned BOUND of the mapped rect, which on a rotation
 * that is not a quarter turn is larger than the rect itself. Every matrix here
 * is a quarter turn plus a translation, so it is exact — but it errs outward,
 * which is the safe direction for §1394 (keeping content beats erasing the
 * symbol you were searching for).
 */
export function mapRect(m: Matrix, r: AxisRect): AxisRect {
  const corners = [
    applyMatrix(m, r.minX, r.minY),
    applyMatrix(m, r.maxX, r.minY),
    applyMatrix(m, r.maxX, r.maxY),
    applyMatrix(m, r.minX, r.maxY),
  ];
  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  return {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  };
}

/** True when the matrix is the identity — the caller can then skip emitting it.
 *  This is the common case (CropBox at the origin, no rotation), and skipping it
 *  keeps those files byte-identical to what we produced before. */
export function isIdentity(m: Matrix): boolean {
  return m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0;
}

/** The canonical (displayed, cropped) size of a page — the dimensions every
 *  markup's coordinates are relative to. Swaps on a quarter turn. */
export function canonicalSize(box: PdfBox, rotate: Quarter): { width: number; height: number } {
  const w = box.x1 - box.x0;
  const h = box.y1 - box.y0;
  return rotate === 90 || rotate === 270 ? { width: h, height: w } : { width: w, height: h };
}
