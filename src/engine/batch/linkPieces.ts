import { applyMatrix, canonicalToUser, type PdfBox, type Quarter } from "../export/pageTransform";
import type { TextRun } from "../render/PdfRenderer";
import type { TextPiece } from "./batchLink";

/**
 * Map a page's CANONICAL text runs into PDF USER SPACE, ready to become a link
 * `/Rect`.
 *
 * ## ⚠⚠⚠ `geo` IS REQUIRED, AND THAT IS THE WHOLE REASON THIS FUNCTION EXISTS
 *
 * Text runs are anchored at the **CropBox**; a `/Rect` is user space. On an
 * origin-CropBox page with no rotation the two are identical — which is why this
 * is invisible on most files and why this codebase has now hit it four times.
 *
 * This mapping used to live inline in `App.tsx`'s Batch Link loop, behind
 * `const m = geo ? canonicalToUser(...) : null` — and `geo` came from
 * `pageGeometry(p).catch(() => null)`. So a **failed geometry read** produced
 * `m = null`, the runs were used raw, and every link `/Rect` on a cropped sheet
 * was written **displaced by the CropBox origin, into an output PDF the batch
 * writes to disk.** Silently wrong, not absent — the worse of the two, because a
 * missing link is visible and a link that opens the wrong place is not.
 *
 * ▶ The signature is the fix. There is no null-geometry path to fall into: a
 * caller with no geometry cannot call this at all, and must decide out loud what
 * to do about a page it cannot place links on. `App.tsx` skips that page and
 * says so in the file's batch result.
 *
 * ⚠ Not a `.catch` removal — those two sites are in `docs/CATCH_SITE_AUDIT.md`
 * class C as *"user space treated as canonical"*. Removing the catch alone would
 * have left the same `geo ? … : null` branch one line below it.
 */
export function linkPiecesForPage(
  runs: readonly TextRun[],
  geo: { box: PdfBox; rotate: Quarter },
): TextPiece[] {
  const m = canonicalToUser(geo.box, geo.rotate);
  return runs.map((run) => {
    // ⚠ Both corners are mapped and then min/abs'd rather than mapping the
    // origin and keeping the width: under a 90° or 270° rotation the mapped
    // corners swap, and a rect built from the unmapped extents would have
    // negative width — which some readers draw and some ignore.
    const a = applyMatrix(m, run.x, run.y);
    const b = applyMatrix(m, run.x + run.width, run.y + run.height);
    return {
      text: run.str,
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      width: Math.abs(b.x - a.x),
      height: Math.abs(b.y - a.y),
    };
  });
}
