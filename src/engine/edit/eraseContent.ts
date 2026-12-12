import { removeMarkedContent, type ApplyRedactionsResult, type DocumentMark } from "../redaction/applyRedactions.ts";

/**
 * Erase Content (`Feature_list.md:340`, `:746`) — *"Removes text, vectors, and
 * images from documents."*
 *
 * ## ⚠⚠⚠ WHAT `spec_hard.md` §H8.3 GOT WRONG, AND WHY IT MATTERS
 *
 * §H8.3 said this would be built by promoting `search/limitSelection.ts`'s
 * `eraseSubpaths`, *"which already paints objects back over a region"*. It was
 * measured on 2026-09-09 and it does not: `eraseSubpaths` takes a raster
 * `Gray` bitmap and paints strokes to the paper value **in place**, for
 * `visualSearch.ts` to mask intruders out of a template. It never sees a PDF.
 * Building Erase Content on it would have produced a tool that flattens a
 * vector sheet to pixels — §H4a's refused outcome, arrived at from the other
 * direction.
 *
 * §H8.3 also cited `Feature_list.md:867` for the feature. ⚠ `:867` is the
 * **Redaction toolbar**, and what it actually says is the finding that replaced
 * the plan: *"See Erase content for another method of removing content from a
 * PDF."* Bluebeam files the two together, and so does this codebase — the real
 * foundation is `redaction/`, whose text/vector/image passes are already gated
 * against `FHES_Bid_Set_Drawings.pdf`.
 *
 * ## ⚠⚠ THE TWO DIFFERENCES, AND THEY ARE THE WHOLE FEATURE
 *
 * See `RemovalOptions`. **No black bar** — an erase is not a censoring act, and
 * leaving a bar would tell a recipient a redaction had happened. **No
 * annotations** — `:340` scopes this to text, vectors and images, and a markup
 * is none of those.
 *
 * ## ⚠⚠ WHAT IT INHERITS, WHICH IS THE REASON THIS FILE IS SHORT
 *
 * Vectors are **clipped, not dropped** (`removePaths.ts`): a mark across a
 * three-metre dimension line takes the part under the box and re-emits the
 * rest. Curves and fills that meet a mark go whole, and are COUNTED. Text is
 * split mid-`Tj`. A page whose resources cannot be understood **refuses and is
 * left byte-identical** rather than being half-erased. Shared form XObjects are
 * cloned before rewriting so erasing on one sheet cannot alter another.
 *
 * ⚠⚠ **DESTRUCTIVE, AND NOT ON THE UNDO STACK.** `Command.do`/`undo` are
 * synchronous and replacing a document's bytes is not, so an erase cannot honestly
 * be an undo entry — a `undo()` that returns before the swap lands races the next
 * one. `edit/eraseRun.ts` keeps the previous bytes instead, on `flattenRun.ts`'s
 * precedent, and Edit ▸ Undo Erase Content puts them back.
 */

/** A region to clear, in CANONICAL page space (y-up, page-relative) — the space
 *  a `RegionPickTool` drag arrives in. */
export interface EraseRegion {
  /** 0-based page index. */
  page: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Smaller than this and a drag is a mis-click, not a region.
 *
 * ⚠ In canonical points, so it is the same physical size at every zoom — a
 * threshold in screen pixels would erase a whole word at 25% and nothing at
 * 400%. `CaptureTool` uses 4 for the same reason; this is larger because the
 * consequence is destructive rather than a snapshot nobody wanted.
 */
export const MIN_ERASE_PT = 2;

/** True when a drag describes an area worth acting on. */
export function isErasable(r: EraseRegion): boolean {
  return r.maxX - r.minX >= MIN_ERASE_PT && r.maxY - r.minY >= MIN_ERASE_PT;
}

/**
 * Clear the content under each region.
 *
 * ⚠ Regions that are too small are dropped HERE rather than refused, so a
 * caller passing a mixed list still gets the work it asked for. `isErasable` is
 * exported so a single-region caller can say so before it starts.
 */
export async function eraseContent(
  source: Uint8Array,
  regions: readonly EraseRegion[],
): Promise<ApplyRedactionsResult> {
  const marks: DocumentMark[] = regions.filter(isErasable).map((r) => ({
    page: r.page,
    x: r.minX,
    y: r.minY,
    width: r.maxX - r.minX,
    height: r.maxY - r.minY,
  }));
  return removeMarkedContent(source, marks, { bars: false, annots: false });
}

/**
 * One sentence naming what left the page.
 *
 * ⚠⚠ **AN ERASE THAT TOOK MORE THAN THE USER DREW MUST SAY SO.** A curve or a
 * filled shape meeting the box goes WHOLE — `removePaths.ts` over-covers on
 * purpose — so a drag over one corner of a hatch can take the hatch. That is
 * the one outcome somebody needs to be told about, and it is why the dropped
 * subpaths and images are named separately from the clipped segments.
 */
export function describeErase(result: ApplyRedactionsResult): string {
  let glyphs = 0;
  let clipped = 0;
  let dropped = 0;
  let images = 0;
  for (const p of result.pages) {
    if (!p.applied || !p.counts) continue;
    glyphs += p.counts.glyphsRemoved;
    clipped += p.counts.segmentsClipped;
    dropped += p.counts.subpathsDropped;
    images += p.counts.imagesDropped;
  }
  const parts: string[] = [];
  if (glyphs) parts.push(`${glyphs} character${glyphs === 1 ? "" : "s"}`);
  if (clipped) parts.push(`${clipped} line${clipped === 1 ? "" : "s"} clipped`);
  if (dropped) parts.push(`${dropped} shape${dropped === 1 ? "" : "s"} removed whole`);
  if (images) parts.push(`${images} image${images === 1 ? "" : "s"}`);

  // ⚠ A refusal is reported even when something else was erased: the page that
  // refused is byte-identical, so part of what was dragged over is still there.
  const refused = result.pagesRefused
    ? ` ⚠ ${result.pagesRefused} page${result.pagesRefused === 1 ? "" : "s"} refused and ${result.pagesRefused === 1 ? "was" : "were"} left unchanged.`
    : "";

  /**
   * ⚠⚠ **§34 — A DESCRIPTION THAT NO LONGER MATCHES IS SAID, NOT SILENTLY FIXED.**
   * Erasing the content inside a tagged `/Figure` leaves its `/Alt` describing something
   * that is gone, and a screen reader then announces a thing that is not there — which
   * veraPDF PASSES, because alt text is present and well formed (`docs/SPIKE_A11Y.md`
   * §2). **No validator can catch it, so the user has to be told.**
   * ⚠ Erase does NOT strip the text, unlike §179's redaction: this is an edit, not a
   * purge, and it already leaves annotations alone for the same reason. Deleting authored
   * metadata during an ordinary edit would be the surprising half of the two.
   */
  const figures = result.figuresEmptied
    ? ` ⚠ ${result.figuresEmptied} tagged figure${result.figuresEmptied === 1 ? "" : "s"} ${result.figuresEmptied === 1 ? "is" : "are"} now empty, and ${result.figuresEmptied === 1 ? "its" : "their"} description for screen readers no longer matches — check it.`
    : "";

  if (parts.length === 0) {
    // ⚠ Not an error. Dragging over blank paper is a legitimate thing to do and
    // the honest answer is that nothing was under it — never "erased 0 items",
    // which reads as a failure.
    return `Nothing was under that region — the page is unchanged.${refused}${figures}`;
  }
  return `Erased ${parts.join(", ")}.${refused}${figures}`;
}
