import type { FlagAction } from "../flags/flags";
import type { Hyperlink } from "../links/links";
import type { SearchHit } from "./textSearch";

/**
 * Hyperlink Checked (Feature_list.md §1420) — *"Creates a hyperlink for each
 * result selected."*
 *
 * ## What the link should DO
 *
 * §1420 says to create a hyperlink but not where it points, because in a drawing
 * set the answer is obvious from context: you search for a sheet number
 * ("A-101"), tick the results, and every occurrence becomes a link **to that
 * sheet**. That is the entire reason the feature exists in an AEC tool — it turns
 * a drawing index and every cross-reference on every sheet into navigation in one
 * pass. So the destination is resolved by matching the found text against page
 * labels.
 *
 * ## Unresolvable matches are reported, not linked
 *
 * If the matched text names no page, there is no honest destination. We could
 * create the link pointing at its own page to satisfy a literal reading of
 * "a hyperlink for each result", but a link that goes nowhere when clicked is
 * indistinguishable from a bug. They're returned in `unresolved` so the panel can
 * say how many and why — same rule the PDF `/Link` writer follows.
 *
 * Pure so it can be tested without a store or a document.
 */

export interface HyperlinkCheckedResult {
  /** Links to create, one per resolvable hit. */
  links: Hyperlink[];
  /** Matched text that named no page, deduped — for the report. */
  unresolved: string[];
  /** Hits skipped because a link already covered that spot. */
  duplicates: number;
}

/** Normalize a label or match for comparison: trim, collapse space, casefold. */
const norm = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Build the hyperlinks for a set of checked hits.
 *
 * @param hits          the checked results, in result order
 * @param labelForPage  resolves a document's page index to its display label
 * @param pageCount     pages in the document the hits belong to
 * @param existing      hyperlinks already on the document, so a re-run doesn't stack
 * @param newId         id factory (injected — the engine stays deterministic)
 */
export function hyperlinksForCheckedHits(
  hits: readonly SearchHit[],
  labelForPage: (page: number) => string,
  pageCount: number,
  existing: readonly Hyperlink[],
  newId: (i: number) => string,
): HyperlinkCheckedResult {
  // Page labels, indexed by normalized text. First page wins if two share a
  // label — a duplicate label is a page-model problem, not something to guess at.
  const byLabel = new Map<string, number>();
  for (let p = 0; p < pageCount; p++) {
    const key = norm(labelForPage(p));
    if (key && !byLabel.has(key)) byLabel.set(key, p);
  }

  const links: Hyperlink[] = [];
  const unresolved: string[] = [];
  const seenUnresolved = new Set<string>();
  let duplicates = 0;

  for (const hit of hits) {
    const target = byLabel.get(norm(hit.match));
    if (target === undefined) {
      const key = norm(hit.match);
      if (key && !seenUnresolved.has(key)) {
        seenUnresolved.add(key);
        unresolved.push(hit.match.trim());
      }
      continue;
    }
    // A link on the sheet it already points at is a no-op; skip rather than
    // litter the Links panel with links that appear broken.
    if (target === hit.page) {
      duplicates++;
      continue;
    }
    if (coveredBy(existing, hit) || coveredBy(links, hit)) {
      duplicates++;
      continue;
    }

    const action: FlagAction = { kind: "jumpPage", page: target };
    links.push({
      id: newId(links.length),
      page: hit.page,
      x: hit.bounds.minX,
      y: hit.bounds.minY,
      width: hit.bounds.maxX - hit.bounds.minX,
      height: hit.bounds.maxY - hit.bounds.minY,
      title: hit.match.trim(),
      action,
    });
  }

  return { links, unresolved, duplicates };
}

/** Does a hyperlink already sit on this hit? Centre-in-rect, so a slightly
 *  differently-sized link from a previous run still counts as covering it. */
function coveredBy(links: readonly Hyperlink[], hit: SearchHit): boolean {
  const cx = (hit.bounds.minX + hit.bounds.maxX) / 2;
  const cy = (hit.bounds.minY + hit.bounds.maxY) / 2;
  return links.some(
    (l) =>
      l.page === hit.page &&
      cx >= l.x && cx <= l.x + l.width &&
      cy >= l.y && cy <= l.y + l.height,
  );
}
