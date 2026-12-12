import type { SearchHit } from "../search/textSearch";
import type { Hyperlink } from "./links";

/**
 * Create Hyperlinks from URLs (Feature_list.md §569).
 *
 * A drawing set is full of written-out web addresses — a manufacturer's spec
 * sheet, a code reference, a submittal portal — that are text and nothing more.
 * This turns them into real, clickable hyperlinks, which then export as PDF
 * `/Link` annotations and work in Acrobat and Revu too.
 *
 * It runs on the SEARCH index rather than a second text scan, so a URL's
 * rectangles come from the same positioned-run machinery as a search hit: one
 * rect per run the match straddles, already in canonical space, already correct
 * on a rotated or cropped page.
 */

/**
 * What counts as a URL in a drawing.
 *
 * Deliberately conservative. A false positive here is not a cosmetic problem —
 * it puts an invisible clickable region over the drawing that navigates away
 * when someone tries to select text — so this matches only things that are
 * unambiguously addresses:
 *
 * - an explicit scheme (`http://`, `https://`), or
 * - a bare `www.` host.
 *
 * It does NOT match a bare `example.com`: sheet text is full of file names and
 * abbreviations (`DETAIL.A`, `SECT.B`) that a permissive host pattern would
 * happily turn into links to nowhere.
 *
 * Trailing punctuation is excluded because a URL at the end of a sentence
 * usually collects a full stop, bracket or comma that isn't part of it.
 *
 * A FACTORY, not a shared constant: it carries the `g` flag, so a single
 * instance would let two concurrent scans corrupt each other's `lastIndex`.
 */
export const urlPattern = (): RegExp =>
  /(?:https?:\/\/|www\.)[^\s<>"'`\][{}|\\^]+[^\s<>"'`\][{}|\\^.,;:!?)]/giu;

/** A match with no scheme needs one, or the browser resolves it as a relative path. */
export const normalizeUrl = (raw: string): string =>
  /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;

/** Rect equality within a hair, for "is there already a link here". */
const sameRect = (
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean =>
  Math.abs(a.x - b.x) < 0.5 &&
  Math.abs(a.y - b.y) < 0.5 &&
  Math.abs(a.width - b.width) < 0.5 &&
  Math.abs(a.height - b.height) < 0.5;

export interface UrlLinkResult {
  links: Hyperlink[];
  /** URLs found that already had a link over them — reported, not re-created. */
  duplicates: number;
}

/**
 * Turn URL search hits into hyperlinks, skipping any that already have one.
 *
 * Running this twice must not stack two links on the same words: the action is
 * a one-click bulk operation over a whole document, so it will be run twice, and
 * silently doubling up would leave an undeletable-looking pile of links.
 * `source: "markup"` hits are skipped — a URL typed into a markup is that
 * markup's text, and covering it with a page-anchored rectangle would put the
 * link in the wrong place the moment the markup moves.
 */
export function hyperlinksFromUrlHits(
  hits: readonly SearchHit[],
  existing: readonly Hyperlink[],
  newId: () => string,
): UrlLinkResult {
  const links: Hyperlink[] = [];
  let duplicates = 0;

  for (const hit of hits) {
    if (hit.source !== "page") continue;
    const b = hit.bounds;
    const rect = {
      x: b.minX,
      y: b.minY,
      width: b.maxX - b.minX,
      height: b.maxY - b.minY,
    };
    if (!(rect.width > 0.5) || !(rect.height > 0.5)) continue;

    const already =
      existing.some((h) => h.page === hit.page && sameRect(h, rect)) ||
      links.some((h) => h.page === hit.page && sameRect(h, rect));
    if (already) {
      duplicates++;
      continue;
    }

    links.push({
      id: newId(),
      page: hit.page,
      ...rect,
      action: { kind: "hyperlink", url: normalizeUrl(hit.match) },
      // The URL itself is the most useful label in the Links panel — a list of
      // rows reading "Hyperlink" would say nothing about where each one goes.
      title: hit.match,
    });
  }

  return { links, duplicates };
}
