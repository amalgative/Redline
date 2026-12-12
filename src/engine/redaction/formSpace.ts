import { multiply, type Matrix } from "./textWalker.ts";
import { invertMatrix } from "./geometry.ts";
import type { Rect } from "./removeText.ts";

/**
 * §179 — **the form-space descent.** Mapping a mark drawn on the PAGE into the
 * coordinate space of a nested content stream, so the same removal machinery can
 * run inside it.
 *
 * Two callers need exactly this and neither can be finished without it:
 *
 * - `removeImages.ts` REFUSES a page whose mark covers a **form XObject**,
 *   because keeping it leaves the content under the mark and dropping it erases
 *   whatever the form wraps. Both are wrong. Descending needs the mark in the
 *   form's space.
 * - `removeAnnots.ts` removes a covered annotation WHOLE, so one that merely
 *   OVERLAPS a mark goes too. Trimming that needs the mark in the appearance
 *   stream's space.
 *
 * ## ⚠⚠⚠ THIS FILE HAS NO REAL FIXTURE BEHIND IT, AND THAT IS RECORDED, NOT HIDDEN
 *
 * Measured across all **392 appearance streams** in this repo's fixtures: **0
 * scales and 0 skews** — every `/Matrix` is the identity and every fitted scale
 * is 1.0 to within 3.7e-5. **So on every document available here, a completely
 * wrong implementation of the fitting below is indistinguishable from a correct
 * one.** `docs/REDACTION_FIXTURES_WANTED.md` item 4 is the ask that would change
 * that.
 *
 * ⚠⚠ **THE PRECEDENT THIS IS BEING BUILT AGAINST.** A `cm`-order bug in this
 * codebase survived FIFTEEN unit tests *and* a pdf.js cross-check, because the
 * one fixture it ran on had the identity CTM at all 33 of its text runs. The
 * same shape of blindness is present here by construction. So the tests use
 * **generated** documents carrying deliberate scales, skews and rotations, and
 * they prove SELF-CONSISTENCY — not interop. **No file produced by another
 * program has ever exercised this.**
 *
 * Reference: PDF 32000-1:2008 §8.10.1 (form XObjects), §12.5.5 (appearance
 * streams, algorithm 8.1). ⚠ Cited, not quoted — not a file in this repo.
 */

/** A rectangle as PDF writes one: any two opposite corners, in any order. */
export interface PdfRect {
  x0: number; y0: number; x1: number; y1: number;
}

/** ⚠ `/Rect` and `/BBox` are "two opposite corners", NOT "lower-left first". */
export function normalizeRect(r: PdfRect): Rect {
  return {
    x0: Math.min(r.x0, r.x1),
    y0: Math.min(r.y0, r.y1),
    x1: Math.max(r.x0, r.x1),
    y1: Math.max(r.y0, r.y1),
  };
}

/** The axis-aligned bounds of `r`'s four corners after `m`. */
export function transformedBounds(r: PdfRect, m: Matrix): Rect {
  const box = normalizeRect(r);
  const corners: [number, number][] = [
    [box.x0, box.y0], [box.x1, box.y0], [box.x1, box.y1], [box.x0, box.y1],
  ];
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [x, y] of corners) {
    xs.push(m[0] * x + m[2] * y + m[4]);
    ys.push(m[1] * x + m[3] * y + m[5]);
  }
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/**
 * The matrix mapping an annotation's appearance stream into PAGE space —
 * PDF 32000-1 §12.5.5, algorithm 8.1.
 *
 * The algorithm, and every step of it is a place to be wrong:
 *   1. transform `/BBox`'s four corners by the form's `/Matrix`;
 *   2. take the axis-aligned bounds of the result;
 *   3. compute `A`, which maps THOSE bounds onto `/Rect`;
 *   4. the appearance-to-page matrix is `/Matrix` then `A`.
 *
 * ⚠⚠ **STEP 2 IS THE ONE THAT LOOKS REDUNDANT AND IS NOT.** With a rotation or
 * a skew in `/Matrix`, the transformed BBox is not axis-aligned, and fitting the
 * *corners* rather than the *bounds* gives a different — wrong — scale. On every
 * fixture here `/Matrix` is the identity, so the two agree exactly and no
 * document available to this repo can tell them apart.
 *
 * ⚠ A degenerate BBox (zero width or height after the transform) yields `null`:
 * the fit would divide by zero, and a matrix of Infinities places content
 * nowhere. Refuse rather than emit it.
 */
export function appearanceToPage(rect: PdfRect, bbox: PdfRect, matrix: Matrix): Matrix | null {
  const t = transformedBounds(bbox, matrix);
  const w = t.x1 - t.x0;
  const h = t.y1 - t.y0;
  if (!Number.isFinite(w) || !Number.isFinite(h) || Math.abs(w) < 1e-9 || Math.abs(h) < 1e-9) return null;

  const r = normalizeRect(rect);
  const sx = (r.x1 - r.x0) / w;
  const sy = (r.y1 - r.y0) / h;
  if (!Number.isFinite(sx) || !Number.isFinite(sy)) return null;

  /** `A` — scale the transformed bounds onto /Rect, then move them there. */
  const a: Matrix = [sx, 0, 0, sy, r.x0 - t.x0 * sx, r.y0 - t.y0 * sy];
  /* ⚠ `/Matrix` FIRST, then A. `multiply(m, n)` applies m first — see its own
     docstring. Swapping these is the `cm`-order bug in miniature, and on an
     identity `/Matrix` the two orders give the SAME answer. */
  return multiply(matrix, a);
}

/**
 * A page-space mark, expressed in the space of a nested stream.
 *
 * @param toPage the nested stream's own space → page space. For a `Do`-invoked
 *   form that is `multiply(form/Matrix, CTM)`; for an annotation it is
 *   {@link appearanceToPage}.
 *
 * ⚠⚠ **THE BOUNDS OF THE INVERSE, NOT THE INVERSE OF THE BOUNDS.** Under a
 * rotation or a skew a rectangle does not map to a rectangle, so the mark in
 * form space is the axis-aligned box CONTAINING the transformed mark. That is
 * deliberately the conservative direction: it can only ever cover MORE than the
 * mark, never less, and under-redaction is the failure this feature exists to
 * prevent. ⚠ It does mean a skewed form can lose a little more than was marked —
 * stated here rather than discovered later.
 */
export function markInFormSpace(mark: Rect, toPage: Matrix): Rect | null {
  const inv = invertMatrix(toPage);
  if (!inv) return null;
  const b = transformedBounds(mark, inv);
  if (![b.x0, b.y0, b.x1, b.y1].every(Number.isFinite)) return null;
  return b;
}

/**
 * Does a nested stream's own `/BBox` reach the mark at all?
 *
 * ⚠ Used to skip a form the mark cannot touch, so an untouched form's stream is
 * left BYTE-IDENTICAL rather than rewritten — the same rule the page-level
 * removers follow, and what keeps a redaction from rewriting a file it did not
 * need to change.
 */
export function formMeetsMark(bbox: PdfRect, toPage: Matrix, mark: Rect): boolean {
  const onPage = transformedBounds(bbox, toPage);
  const m = normalizeRect(mark);
  return onPage.x0 < m.x1 && m.x0 < onPage.x1 && onPage.y0 < m.y1 && m.y0 < onPage.y1;
}
