import { COMPARE_SCALE, type PageRasterSource } from "./rasterSource";
import { alignmentTolerance, describeAffine, invertAffine, rasterAlign, type Affine } from "./registration";
import { diffRastersAsync, terminateDiffWorker } from "./diffWorker";
import { DEFAULT_DIFF_OPTIONS, type DiffOptions } from "./pixelDiff";
import {
  DEFAULT_CLOUD_STYLE,
  regionsToClouds,
  type CloudStyle,
} from "./compareMarkups";
import { planSlipSheetPairs } from "./slipSheetPreview";
import type { RectangleMarkup } from "../scene/markup";

/**
 * Compare Documents — the runner (Feature_list.md §275, §172, §380).
 *
 * Thin and holding no cleverness: `pixelDiff.ts` decides what a difference is
 * and `compareMarkups.ts` decides where the cloud goes, both pure and both
 * tested; `rasterSource.ts` supplies the pixels. This file pairs them up, hands
 * off, and reports.
 *
 * ⚠ **It takes RASTER SOURCES, not `docId`s.** Taking ids made this an
 * open-document feature by accident, and §380's Batch Compare runs over files
 * that were never opened. The seam is `PageRasterSource`; see the long note
 * there for why one seam beats a second rasterize-and-diff path.
 *
 * ## Markups are NOT rasterized into the comparison
 *
 * Unlike visual search, which offers it as an option, a comparison renders page
 * CONTENT only. Otherwise the reviewer's own clouds from the last pass become
 * differences on this one, and a second run clouds the first run's clouds.
 *
 * ## Page sizes that differ
 *
 * Both sheets are rasterized at the same px/pt and compared in the ORIGINAL's
 * frame, with anything past the edge read as blank paper. Two plots of the same
 * sheet at different sheet sizes are therefore reported as changed almost
 * everywhere, and the run says so (`sizeMismatch`) rather than presenting the
 * noise as a result. Rescaling to fit would be a guess; aligning genuinely
 * rescaled or skewed sheets is 3-point registration (§171) — pass its transform
 * as `align` and this runner resamples through it (see `opts.align` below).
 */

// ⚠ Re-exported so callers that only rasterize through this runner keep one
// import. The scale itself lives with the sources, which are what apply it.
export { COMPARE_SCALE };

/** One original↔revised page pairing. Both are 0-based logical page indices. */
export interface PagePair {
  original: number;
  revised: number;
}

export interface CompareOptions {
  original: PageRasterSource;
  revised: PageRasterSource;
  pages: PagePair[];
  /** Overrides for the diff; anything omitted takes `DEFAULT_DIFF_OPTIONS`. */
  diff?: Partial<DiffOptions>;
  style?: CloudStyle;
  /**
   * §171 — a registration in CANONICAL POINTS mapping the REVISED sheet onto the
   * ORIGINAL, exactly as `registerFrom3Points` returns it.
   *
   * ⚠ Taken in point space and in that direction because that is what the user
   * stated and what `doc.register` returns. The conversion to raster pixels, and
   * the inversion the resampler needs, both happen HERE — once, next to the page
   * sizes that the conversion depends on. Asking callers to pre-convert is how a
   * mirrored registration gets shipped.
   */
  align?: Affine;
  /* ⚠ **A registration costs some effective tolerance, and it shows up at the
   * features the user clicked.** Resampling the revised sheet is
   * nearest-neighbour on an ink mask, so a downscaling registration moves an
   * edge by up to about `1/scale` pixels plus rounding. Measured on a real pair
   * plotted at 1.25×: unregistered gave 9 differences (4 added, 4 removed);
   * registered gave 3, all of them 28pt boxes sitting exactly on the three
   * registration MARKS, and all three cleared at `diff.tolerance: 3` (default 2).
   * ⚠ The default is deliberately NOT inflated when aligning: raising tolerance
   * to hide this would also hide genuine hairline moves, and doing it silently
   * is worse than three boxes the user can recognise as the points they picked.
   */
  /** Set true/false to override automatic offset search when `diff.maxShift` is unset. */
  autoAlign?: boolean;
  /** Optional ASI / Addendum / Revision tag stamped on generated revision clouds. */
  revisionTag?: string;
  author: string;
  layerId?: string | null;
}

/** What one compared page pair produced. */
export interface ComparePageResult {
  pair: PagePair;
  markups: RectangleMarkup[];
  added: number;
  removed: number;
  changed: number;
  /** Regions dropped by the region CAP, if any. */
  droppedRegions: number;
  /**
   * Regions that mapped off the revised page and produced no cloud.
   *
   * ⚠ Distinct from `droppedRegions`, which is only the cap. ⚠ And note that
   * `added`/`removed`/`changed` count REGIONS while `markups` are CLOUDS: when
   * this is non-zero the two disagree, and this is the reason. Report it.
   */
  offPageRegions: number;
  /** The two pages differ in size; the numbers are in PDF points. */
  sizeMismatch: { original: [number, number]; revised: [number, number] } | null;
  /** The page could not be rasterized (blank page entry, missing document). */
  skipped: boolean;
}

export interface CompareSummary {
  pages: ComparePageResult[];
  cancelled: boolean;
  /**
   * The diff tolerance actually used, in raster pixels.
   *
   * ⚠ Present so a registration cannot quietly make a comparison less sensitive
   * than the user asked for — see `alignmentTolerance`. Equal to the requested
   * tolerance when no registration is in play.
   */
  toleranceUsed: number;
}

export interface CompareRun {
  cancel: () => void;
}

/** Sheet sizes that differ by more than a rounding error, in points. */
function sizesDiffer(a: [number, number], b: [number, number]): boolean {
  return Math.abs(a[0] - b[0]) > 1 || Math.abs(a[1] - b[1]) > 1;
}

/**
 * Compare `pages` of two open documents and hand back the clouds to add.
 *
 * ⚠ **Nothing is added to any scene here.** The caller applies the markups
 * through the history so the whole comparison is one undoable step, and so a run
 * that the user cancels mid-way leaves no half-clouded document behind.
 */
export function runCompare(
  opts: CompareOptions,
  cb: {
    onProgress: (done: number, total: number) => void;
    onDone: (summary: CompareSummary) => void;
  },
): CompareRun {
  let cancelled = false;
  const style = opts.style ?? DEFAULT_CLOUD_STYLE;
  const requested = { ...DEFAULT_DIFF_OPTIONS, ...opts.diff };
  // §171 — a registration costs tolerance (see `alignmentTolerance`). Applied
  // here and REPORTED, so the dialog shows the number actually used rather than
  // the one the user picked.
  const alignDescription = opts.align ? describeAffine(opts.align) : null;
  const diffOpts = alignDescription
    ? { ...requested, tolerance: alignmentTolerance(requested.tolerance, alignDescription) }
    : requested;
  const createdAt = Date.now();

  void (async () => {
    const results: ComparePageResult[] = [];
    let done = 0;
    for (const pair of opts.pages) {
      if (cancelled) break;
      // ⚠ A REJECTION here must not escape the loop. This is a floating async
      // IIFE, so an uncaught throw would skip `onDone` entirely and leave the
      // dialog reading "Comparing page 1 of 1…" for ever, with no error and no
      // way out but Cancel — the failure looking exactly like a hang. A page
      // that throws is reported as skipped, like one that times out.
      const a = await opts.original.rasterPage(pair.original).catch(() => null);
      if (cancelled) break;
      const b = await opts.revised.rasterPage(pair.revised).catch(() => null);
      if (cancelled) break;

      if (!a || !b) {
        results.push({
          pair,
          markups: [],
          added: 0,
          removed: 0,
          changed: 0,
          droppedRegions: 0,
          offPageRegions: 0,
          sizeMismatch: null,
          skipped: true,
        });
      } else {
        const oSize: [number, number] = [a.widthPts, a.heightPts];
        const rSize: [number, number] = [b.widthPts, b.heightPts];
        // ⚠ Read the sizes BEFORE the diff: the grayscale buffers are
        // transferred to the worker and `a`/`b` are hollow afterwards.
        // §171 — the resampler asks "which REVISED pixel belongs on this
        // ORIGINAL pixel", so it needs original→revised: the INVERSE of the
        // user's revised→original transform, carried into raster pixels using
        // each sheet's own height.
        let alignPx: Affine | undefined;
        if (opts.align) {
          const inv = invertAffine(opts.align);
          alignPx = inv
            ? rasterAlign(inv, COMPARE_SCALE, { heightPts: oSize[1] }, { heightPts: rSize[1] })
            : undefined;
        }
        const baseDiffOpts =
          opts.autoAlign !== undefined && opts.diff?.maxShift === undefined
            ? { ...diffOpts, maxShift: opts.autoAlign ? 24 : 0 }
            : diffOpts;
        const result = await diffRastersAsync(
          a.gray,
          b.gray,
          alignPx ? { ...baseDiffOpts, align: alignPx } : baseDiffOpts,
        ).catch(() => null);
        if (cancelled) break;
        if (!result) {
          results.push({
            pair,
            markups: [],
            added: 0,
            removed: 0,
            changed: 0,
            droppedRegions: 0,
            offPageRegions: 0,
            sizeMismatch: null,
            skipped: true,
          });
          done++;
          cb.onProgress(done, opts.pages.length);
          continue;
        }
        const { clouds: markups, offPage } = regionsToClouds(
          result.regions,
          {
            page: pair.revised,
            widthPts: rSize[0],
            heightPts: rSize[1],
            scale: COMPARE_SCALE,
            layerId: opts.layerId ?? null,
            author: opts.author,
            createdAt,
            offset: result.offset,
            // Same transform the diff used, so the clouds land where the change
            // actually is on the revised sheet.
            ...(alignPx ? { align: alignPx } : {}),
            ...(opts.revisionTag ? { revisionTag: opts.revisionTag } : {}),
          },
          style,
        );
        results.push({
          pair,
          markups,
          added: result.regions.filter((r) => r.kind === "added").length,
          removed: result.regions.filter((r) => r.kind === "removed").length,
          changed: result.regions.filter((r) => r.kind === "changed").length,
          droppedRegions: result.droppedRegions,
          offPageRegions: offPage,
          sizeMismatch: sizesDiffer(oSize, rSize) ? { original: oSize, revised: rSize } : null,
          skipped: false,
        });
      }
      done++;
      cb.onProgress(done, opts.pages.length);
      // Yield so the UI can paint between pages.
      await new Promise((r) => setTimeout(r, 0));
    }
    cb.onDone({ pages: results, cancelled, toleranceUsed: diffOpts.tolerance });
  })();

  return {
    cancel: () => {
      cancelled = true;
      // The flag alone only takes effect BETWEEN pages, and one page of a
      // full-size sheet is a second or more of uninterruptible work. Killing the
      // worker stops it now, which is what Cancel has to mean.
      terminateDiffWorker();
    },
  };
}

/** Every markup a run produced, in page order. */
export function allMarkups(summary: CompareSummary): RectangleMarkup[] {
  return summary.pages.flatMap((p) => p.markups);
}

/** Totals for the confirmation the dialog shows. */
export function summarize(summary: CompareSummary): {
  total: number;
  added: number;
  removed: number;
  changed: number;
  pagesWithChanges: number;
  dropped: number;
  skipped: number;
  mismatched: number;
  /** ⚠ Regions that mapped off the revised page. `total` counts regions, so
   *  when this is non-zero `total` exceeds the clouds actually drawn. */
  offPage: number;
} {
  let added = 0;
  let removed = 0;
  let changed = 0;
  let dropped = 0;
  let offPage = 0;
  let skipped = 0;
  let mismatched = 0;
  let pagesWithChanges = 0;
  for (const p of summary.pages) {
    added += p.added;
    removed += p.removed;
    changed += p.changed;
    dropped += p.droppedRegions;
    offPage += p.offPageRegions;
    if (p.skipped) skipped++;
    if (p.sizeMismatch) mismatched++;
    if (p.markups.length) pagesWithChanges++;
  }
  return {
    total: added + removed + changed,
    added,
    removed,
    changed,
    pagesWithChanges,
    dropped,
    offPage,
    skipped,
    mismatched,
  };
}

/**
 * Pair up the pages of two documents by index (§277's "the pages of two PDF
 * files"), stopping at the shorter one.
 *
 * ⚠ The leftover pages of the longer document are NOT compared against nothing
 * — a page with no counterpart has no comparison, and clouding it entirely would
 * bury the real differences. The caller reports the count instead.
 */
export function pairByIndex(
  originalCount: number,
  revisedCount: number,
): { pairs: PagePair[]; unpaired: number } {
  const n = Math.min(originalCount, revisedCount);
  const pairs: PagePair[] = [];
  for (let i = 0; i < n; i++) pairs.push({ original: i, revised: i });
  return { pairs, unpaired: Math.abs(originalCount - revisedCount) };
}

/**
 * Pair pages across two documents by normalized PDF `/PageLabels`, falling back
 * to positional pairing for unlabeled sheets.
 */
export function pairByLabel(
  originalLabels: readonly (string | null)[] | null | undefined,
  originalCount: number,
  revisedLabels: readonly (string | null)[] | null | undefined,
  revisedCount: number,
): { pairs: PagePair[]; unpaired: number } {
  const plan = planSlipSheetPairs(
    originalLabels ?? [],
    originalCount,
    revisedLabels ?? [],
    revisedCount,
    true,
  );
  return {
    pairs: plan.pairs.map((p) => ({ original: p.curPage, revised: p.newPage })),
    unpaired: plan.untouchedCurPages + plan.unmatchedNewPages,
  };
}
