import type { PageRotation } from "../../state/pageModelStore";
import { MIN_CROP, type PageCrop } from "./crop";

/**
 * Page Setup (Feature_list.md §1873, §239) — plan a resize + rotation over a
 * page range.
 *
 * ## ⚠⚠ What "resize" can and cannot mean here, measured
 *
 * A logical page is a reference to source content plus a `crop`, a `rotate` and
 * (for a synthesized sheet) a `blank` size. **There is no page-size field and no
 * content transform**, so the only way to change a page's size is to change
 * which part of the source is shown — and `normalizeCrop` clamps to the source
 * page, so that can only ever make a sheet SMALLER.
 *
 * ⚠ This is not an oversight in the crop code; nothing in this codebase can
 * enlarge a page. `batch/cropPagesInPlace`, which the spec calls *"Batch Crop &
 * Page Setup … or for the resizing of pages"* (§364), is an inset-based **trim**
 * with a `MIN_CROP` guard and a `skipped` count. Enlarging, or scaling content
 * to fit a larger sheet, needs a per-page transform threaded through the
 * renderer, the markup transform, hit-testing and the export bake — the §722
 * class of model change, not a dialog.
 *
 * ⚠⚠ **So a target larger than the source is REFUSED, by name, before anything
 * is applied.** Silently skipping those pages would be `docs/TODO.md`'s F11
 * defect exactly — a control that does something other than what its label says
 * — and this feature's whole risk is that its name promises more than the model
 * can do. {@link planPageSetup} returns the refusals so a surface can show them
 * *before* the user commits, rather than reporting them afterwards.
 *
 * ## The rotation trap
 *
 * A crop lives in the SOURCE page's own display space, with our extra
 * `PageEntry.rotate` **not** applied (see `crop.ts`). The size the user asks for
 * is the size they want to SEE. On a page turned 90° or 270° those two are
 * transposed, so a request for a 24 × 36" sheet has to be written as a 36 × 24"
 * crop. Getting this wrong produces a plausible sheet of the wrong proportions
 * on exactly the rotated pages — and a drawing set where every sheet is
 * `/Rotate 270` is ordinary, not exotic.
 */

/** A size as the user wants to SEE it, in points. Already oriented. */
export interface TargetSize {
  width: number;
  height: number;
}

export interface PageSetupInput {
  /** 0-based logical pages to act on. */
  pages: readonly number[];
  /** The size to give them, or null to leave sizes alone. */
  size: TargetSize | null;
  /** The rotation to set (absolute), or null to leave rotation alone. */
  rotate: PageRotation | null;
  /** That page's intrinsic display size, and its current crop and rotation. */
  pageInfo: (page: number) => {
    /** The SOURCE page's display size — its own `/Rotate` applied, ours not. */
    width: number;
    height: number;
    crop?: PageCrop;
    rotate: PageRotation;
  } | null;
}

export interface PageSetupRefusal {
  page: number;
  /** What the sheet is now, as the user sees it. */
  currentW: number;
  currentH: number;
  reason: string;
}

export interface PageSetupPlan {
  /**
   * Pages to re-crop, with the crop to set — or **null to CLEAR the crop**.
   *
   * ⚠⚠ A window that covers the whole sheet is "no crop", not "a crop that
   * happens to be everything". Writing the full-page rectangle would give an
   * uncropped page a crop object that changes nothing it displays, while making
   * `croppedSize`, the export bake and every later Page Setup treat it as a
   * cropped page — and it would spend an undo entry doing so. Setting a sheet to
   * its own size is a no-op; setting a CROPPED sheet back to its full size is a
   * Remove Crop, which `CropPagesCommand` already accepts a null for.
   */
  resize: { page: number; crop: PageCrop | null }[];
  /** Pages whose rotation changes, and to what. */
  rotate: { page: number; to: PageRotation }[];
  /** Pages that cannot take the requested size, each with a reason. */
  refused: PageSetupRefusal[];
  /** Pages the request would not change at all. */
  unchanged: number[];
}

/**
 * The size a page presents to the reader — its source size with OUR rotation
 * applied, and its crop taken into account.
 */
export function displayedPageSize(info: {
  width: number;
  height: number;
  crop?: PageCrop;
  rotate: PageRotation;
}): { width: number; height: number } {
  const w = info.crop ? info.crop.x1 - info.crop.x0 : info.width;
  const h = info.crop ? info.crop.y1 - info.crop.y0 : info.height;
  return info.rotate === 90 || info.rotate === 270 ? { width: h, height: w } : { width: w, height: h };
}

/**
 * Centre a `tw × th` window on `(cx, cy)` inside a `pageW × pageH` page,
 * sliding it fully inside rather than letting it hang off an edge.
 *
 * ⚠ Slid, not clipped. Clipping to the page would silently hand back a crop
 * SMALLER than the size asked for — the sheet would come out the wrong size
 * with nothing to report it, which is the failure this whole file is arranged
 * to avoid.
 */
function centredCrop(
  pageW: number,
  pageH: number,
  tw: number,
  th: number,
  cx: number,
  cy: number,
): PageCrop {
  const x0 = Math.max(0, Math.min(pageW - tw, cx - tw / 2));
  const y0 = Math.max(0, Math.min(pageH - th, cy - th / 2));
  return { x0, y0, x1: x0 + tw, y1: y0 + th };
}

/** Plan the operation without applying any of it. */
export function planPageSetup(input: PageSetupInput): PageSetupPlan {
  const plan: PageSetupPlan = { resize: [], rotate: [], refused: [], unchanged: [] };
  // ⚠ Sorted and deduplicated — a range like "3,1-2,3" must not act twice.
  const pages = [...new Set(input.pages)].sort((a, b) => a - b);

  for (const page of pages) {
    const info = input.pageInfo(page);
    if (!info) continue;

    let touched = false;

    if (input.rotate !== null && input.rotate !== info.rotate) {
      plan.rotate.push({ page, to: input.rotate });
      touched = true;
    }

    if (input.size) {
      /**
       * ⚠ The rotation the page WILL have, not the one it has. Setting a size
       * and a rotation in one operation must transpose against the outcome, or
       * a "make these ARCH D and turn them 90°" lands a sheet of the wrong
       * proportions — and only on the pages the same dialog just rotated.
       */
      const finalRotate = input.rotate ?? info.rotate;
      const quarter = finalRotate === 90 || finalRotate === 270;
      const tw = quarter ? input.size.height : input.size.width;
      const th = quarter ? input.size.width : input.size.height;

      const shown = displayedPageSize(info);
      if (tw < MIN_CROP || th < MIN_CROP) {
        plan.refused.push({
          page,
          currentW: shown.width,
          currentH: shown.height,
          reason: `smaller than the ${MIN_CROP} pt minimum`,
        });
        continue;
      }
      if (tw > info.width + 0.5 || th > info.height + 0.5) {
        /**
         * ⚠ The reason names the SOURCE size, because that is the number that
         * decides it. Reporting only "too large" leaves the user guessing at
         * what would fit, and on a mixed set the answer differs per sheet.
         */
        plan.refused.push({
          page,
          currentW: shown.width,
          currentH: shown.height,
          reason: `the sheet is ${round(shown.width)} × ${round(shown.height)} pt and pages cannot be enlarged`,
        });
        continue;
      }

      // Keep the view where it already is: centre on the current crop if there
      // is one, else on the page. Re-centring a title-block crop onto the whole
      // sheet would move the user somewhere they did not ask to go.
      const cx = info.crop ? (info.crop.x0 + info.crop.x1) / 2 : info.width / 2;
      const cy = info.crop ? (info.crop.y0 + info.crop.y1) / 2 : info.height / 2;
      const crop = centredCrop(info.width, info.height, tw, th, cx, cy);

      if (isFullPage(crop, info.width, info.height)) {
        // The whole sheet: clear an existing crop, or do nothing if there is none.
        if (info.crop) {
          plan.resize.push({ page, crop: null });
          touched = true;
        }
      } else if (!sameCrop(crop, info.crop)) {
        plan.resize.push({ page, crop });
        touched = true;
      }
    }

    if (!touched) plan.unchanged.push(page);
  }
  return plan;
}

const isFullPage = (c: PageCrop, w: number, h: number): boolean =>
  c.x0 < 0.01 && c.y0 < 0.01 && Math.abs(c.x1 - w) < 0.01 && Math.abs(c.y1 - h) < 0.01;

const sameCrop = (a: PageCrop, b?: PageCrop): boolean =>
  !!b &&
  Math.abs(a.x0 - b.x0) < 0.01 &&
  Math.abs(a.y0 - b.y0) < 0.01 &&
  Math.abs(a.x1 - b.x1) < 0.01 &&
  Math.abs(a.y1 - b.y1) < 0.01;

const round = (n: number): number => Math.round(n * 10) / 10;

/**
 * One sentence describing what a plan will do — shown before it is applied.
 *
 * ⚠⚠ **A refusal and a no-op must not read the same.** "0 pages resized" is
 * true when every sheet already had that size and true when every sheet was too
 * small to take it, and those need different answers from the user. This is
 * `batch/cropNote`'s rule, and it is here for the same reason.
 */
export function describePlan(plan: PageSetupPlan): string {
  const parts: string[] = [];
  if (plan.resize.length) parts.push(`${plan.resize.length} resized`);
  if (plan.rotate.length) parts.push(`${plan.rotate.length} rotated`);
  if (plan.unchanged.length) parts.push(`${plan.unchanged.length} already as asked`);
  if (plan.refused.length) parts.push(`${plan.refused.length} refused`);
  return parts.length ? parts.join(", ") : "nothing to do";
}
