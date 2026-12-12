/**
 * Walk a document's pages, importing each INDEPENDENTLY.
 *
 * ## Why this exists
 *
 * `App.tsx`'s `importPdfAnnotations` reads every page's annotations into markups
 * and then called `insertMarkups` **once, after the whole loop**. Two
 * consequences, and the second is the one that matters:
 *
 * 1. Nothing appears until the walk finishes. ⚠ Measured, and it is NOT the
 *    problem: the walk takes **33 ms on `FHES_Bid_Set_Drawings.pdf`** (59 MB, 86
 *    pages, 41 of them annotated, 560 annotations). Latency is not the argument
 *    for this module and should not be claimed as one.
 * 2. **A single throw anywhere in the walk discards EVERY page's markups.** The
 *    per-page body has guarded `.catch()`es on the async calls, but
 *    `markupsFromAnnots` is a plain call — and the caller was
 *    `void importPdfAnnotations(...).then(...)` with **no `.catch`**, two lines
 *    below `void importDocumentLinks(id).catch(() => {})`. So one bad annotation
 *    would take the whole document's import with it, silently, as an unhandled
 *    rejection. Measured blast radius: **49 markups on FHES, 72 on
 *    `BB_test.pdf`** — i.e. all of them.
 *
 * ⚠⚠ **Nothing in `fixtures/` currently throws** — `markupsFromAnnots` succeeded on
 * every annotated page of all three real fixtures. This is a **latent** gap with a
 * measured blast radius, not a live defect, and it is written up that way on
 * purpose. The reason to close it anyway is that this codebase has already paid
 * for exactly this shape once: a markup type added to the model without updating
 * `markupBounds` did not lose its shape, **it made saving throw**
 * (`HANDOFF.md`, 2026-07-29). The same latent edge exists on the way IN.
 *
 * ## What it guarantees
 *
 * One page's failure costs that page only. Everything else still lands, and the
 * failures are reported rather than swallowed — the caller can tell the user
 * which sheets came in incomplete instead of showing a short count with no
 * explanation.
 */

export interface PerPageResult {
  /** Pages whose import threw. Empty on a clean run. */
  readonly failedPages: readonly number[];
  /** Pages actually visited (stops early if the document closed). */
  readonly visited: number;
}

/**
 * @param pageCount  how many pages to walk
 * @param isOpen     false once the document has been closed under us — the walk
 *                   stops rather than emitting into a scene that is gone
 * @param importPage produces one page's items; may throw or reject
 * @param emit       receives one page's items as soon as that page is done
 */
export async function importEachPage<T>(
  pageCount: number,
  isOpen: () => boolean,
  importPage: (page: number) => Promise<readonly T[]>,
  emit: (page: number, items: readonly T[]) => void,
): Promise<PerPageResult> {
  const failedPages: number[] = [];
  let visited = 0;
  for (let page = 0; page < pageCount; page++) {
    if (!isOpen()) break;
    visited++;
    try {
      const items = await importPage(page);
      // Re-checked AFTER the await: the page's work is asynchronous, and the
      // document can be closed while it runs. Emitting then would resurrect a
      // scene the user has already dismissed.
      if (!isOpen()) break;
      if (items.length) emit(page, items);
    } catch {
      // Deliberately swallowed HERE and reported UPWARD. The whole point is that
      // page N+1 still gets its turn; the caller decides what to tell the user.
      failedPages.push(page);
    }
  }
  return { failedPages, visited };
}
