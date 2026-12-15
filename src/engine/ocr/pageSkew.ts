import { pageSnapshotDataUrl } from "../pages/pageSnapshot";
import { detectSkewAsync } from "./worker";
import type { Bitmap } from "./deskew";

/**
 * How skewed is this scan? — `spec_hard.md` §H4a's detection and reporting half.
 *
 * `detectPageSkew` measures skew on pages without altering document bytes so
 * users can check a drawing before OCR or manual measurement. Applying
 * straightening/despeckle lives in `pageClean.ts` (`replacePageRasters`), which
 * enforces a refuse-on-vector/text guard so vector CAD sheets are never
 * silently flattened to pixels.
 */

/** One page's answer. ⚠ `angle` is degrees; positive is clockwise. */
export interface PageSkew {
  /** 0-based, as everywhere else in this app. */
  page: number;
  /**
   * Degrees, or `null` when the page could not be rasterized.
   *
   * ⚠ `null` is NOT zero. "This page has no skew" and "we could not look at
   * this page" are different facts, and a caller showing 0.0° for the second
   * would be reporting a measurement nobody took.
   */
  angle: number | null;
}

/**
 * Below this, say the sheet is square rather than quoting a number.
 *
 * ⚠⚠ **A REPORTING THRESHOLD, NOT A DETECTION ONE.** `calculateSkewAngle` steps
 * at 0.1°, so it will always return *something*; quoting "0.1°" for a sheet that
 * is straight invites somebody to correct a scan that does not need it, and
 * every correction resamples the image. §H4a's own gate asks for the title-block
 * rules to be horizontal **within 0.2°**, so anything under that is at the
 * limit of what this method can even distinguish.
 */
export const SQUARE_ENOUGH_DEG = 0.2;

/** True when the angle is worth acting on. ⚠ `null` is not square, it is unknown. */
export function worthCorrecting(angle: number | null): boolean {
  return angle !== null && Math.abs(angle) >= SQUARE_ENOUGH_DEG;
}

/**
 * Measure the skew of each named page.
 *
 * ⚠ `toBitmap` is injected so this is testable without a DOM: the browser path
 * decodes a data URL through an `Image` and a canvas, and `node --test` has
 * neither. The default is supplied by the caller in the app.
 */
export async function detectPageSkew(
  docId: string,
  pages: readonly number[],
  toBitmap: (dataUrl: string) => Promise<Bitmap | null>,
): Promise<PageSkew[]> {
  const out: PageSkew[] = [];
  for (const page of pages) {
    /*
     * ⚠ One page at a time, deliberately. Rasterizing a 21-sheet set at
     * snapshot scale all at once is hundreds of megabytes of ImageData, and the
     * worker processes them serially anyway — the parallelism would buy nothing
     * and cost the memory.
     */
    let angle: number | null = null;
    try {
      // ⚠ Markups EXCLUDED. A cloud or a highlight the user drew is not part of
      // the scan, and a strong diagonal markup would move the detected angle —
      // the measurement is about the paper, not about what is on top of it.
      const url = await pageSnapshotDataUrl(docId, page, { includeMarkups: false });
      const bmp = url ? await toBitmap(url) : null;
      if (bmp) angle = await detectSkewAsync(bmp);
    } catch {
      // ⚠ Left null rather than reported as 0: see `PageSkew.angle`.
      angle = null;
    }
    out.push({ page, angle });
  }
  return out;
}

/**
 * One sentence a person can act on.
 *
 * ⚠ Written here rather than in the panel so it is testable, and so the two
 * places that will eventually report skew — a menu notice and an OCR dialog —
 * cannot word it differently.
 */
export function describeSkew(results: readonly PageSkew[]): string {
  const measured = results.filter((r) => r.angle !== null);
  const unread = results.length - measured.length;
  const skewed = measured.filter((r) => worthCorrecting(r.angle));

  if (measured.length === 0) {
    return "None of these pages could be measured — there was nothing to rasterize.";
  }
  const tail = unread > 0 ? ` ${unread} page${unread === 1 ? "" : "s"} could not be measured.` : "";
  if (skewed.length === 0) {
    // ⚠ "All 1 page ARE square" — caught by the singular/plural test. A report
    // that gets its grammar wrong is one a reader stops trusting for the
    // NUMBERS too, which is the only thing it is for.
    const noun = measured.length === 1 ? "page is" : `pages are`;
    return `All ${measured.length} ${noun} square within ${SQUARE_ENOUGH_DEG}°.${tail}`;
  }
  // ⚠ The WORST page is named, with its number. "Some pages are skewed" sends
  // somebody through 21 sheets looking for the one that is.
  const worst = skewed.reduce((a, b) => (Math.abs(b.angle!) > Math.abs(a.angle!) ? b : a));
  return (
    `${skewed.length} of ${measured.length} page${measured.length === 1 ? "" : "s"} ` +
    `${skewed.length === 1 ? "is" : "are"} skewed — the worst is page ${worst.page + 1} ` +
    `at ${worst.angle!.toFixed(1)}°.${tail}`
  );
}
