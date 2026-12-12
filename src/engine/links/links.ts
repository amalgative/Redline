import type { FlagAction } from "../flags/flags";

/**
 * Places and Hyperlinks (Feature_list.md §1709-1740).
 *
 * The Links panel is deliberately TWO things (§1710):
 *
 * - **Places** — named, reusable anchors. "Defined and named anchors that can be
 *   linked to quickly and easily, over and over" (§1715). A PDF authored
 *   elsewhere shows its **Named Destinations** here too (§1719).
 * - **Hyperlinks** — rectangular areas that navigate somewhere when clicked
 *   (§1730): another page, a defined view, another document, or a web page.
 *
 * ## The rule that drives the model
 *
 * §1725: *"Changing the target location will not break existing links, but
 * changing the name will."* So a link references a Place **by NAME**, not by id —
 * moving a Place is safe and renaming it is a breaking edit. That is the
 * opposite of how we normally key things (stable ids), so it is worth stating
 * plainly: `PlaceRef.name` is the join, and renaming warns.
 */

/** A named anchor on a page. */
export interface Place {
  id: string;
  /** The join key for links (§1725) — unique within a document. */
  name: string;
  /** 0-based logical page. */
  page: number;
  /** Canonical point the view jumps to (the place's target location). */
  x: number;
  y: number;
  /** Read-only: came from the PDF's own /Dests rather than being authored here
   *  (§1719). Editing one would not write back to the source document. */
  fromPdf?: boolean;
}

/** A clickable rectangle on a page (§1730). */
export interface Hyperlink {
  id: string;
  /** 0-based logical page the rectangle sits on. */
  page: number;
  /** Canonical rect. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** What happens on click. Shares the action model with flags — the same six
   *  kinds, the same dialog (§1738 "Edit Action"). */
  action: FlagAction;
  /** Optional label, so the list reads as something other than coordinates. */
  title?: string;
  /**
   * Read from the PDF's own `/Link` annotations rather than authored here.
   *
   * ⚠⚠ **This flag is what makes import idempotent.** Links are re-imported
   * every time a document opens, so without a marker every reopen would append
   * another 463 copies on a set like FHES. The open path REPLACES the `fromPdf`
   * set and leaves user-authored hyperlinks untouched. Same idea as
   * `Place.fromPdf` (§1719), for the same reason.
   */
  fromPdf?: boolean;
}

/** A document's link state, persisted alongside markups. */
export interface DocLinks {
  places: Place[];
  hyperlinks: Hyperlink[];
}

export const EMPTY_DOC_LINKS: DocLinks = Object.freeze({ places: [], hyperlinks: [] }) as DocLinks;

/** True when a document has nothing worth saving. */
export const isEmptyDocLinks = (l: DocLinks): boolean =>
  !l.places.length && !l.hyperlinks.length;

/**
 * Whether `name` is free for a Place. Names are the link join key, so a
 * duplicate would make "jump to Place X" ambiguous.
 */
export function placeNameAvailable(places: readonly Place[], name: string, exceptId?: string): boolean {
  const n = name.trim().toLowerCase();
  if (!n) return false;
  return !places.some((p) => p.id !== exceptId && p.name.trim().toLowerCase() === n);
}

/** A unique default name for a new Place ("Place 1", "Place 2", …). */
export function nextPlaceName(places: readonly Place[]): string {
  for (let i = 1; ; i++) {
    const name = `Place ${i}`;
    if (placeNameAvailable(places, name)) return name;
  }
}

/** Find a Place by the name a link refers to (case-insensitive, §1725). */
export function placeByName(places: readonly Place[], name: string | undefined): Place | undefined {
  if (!name) return undefined;
  const n = name.trim().toLowerCase();
  return places.find((p) => p.name.trim().toLowerCase() === n);
}

/**
 * Which hyperlinks would break if `place` were renamed to `next` — §1725 says
 * renaming breaks links, so the UI can say WHICH rather than warn vaguely.
 */
export function linksBrokenByRename(
  links: readonly Hyperlink[],
  place: Place,
  next: string,
): Hyperlink[] {
  if (place.name.trim().toLowerCase() === next.trim().toLowerCase()) return [];
  return links.filter(
    (l) => l.action.kind === "jumpPlace" && (l.action.place ?? "").trim().toLowerCase() === place.name.trim().toLowerCase(),
  );
}

/** Places grouped by page, for the panel's expandable page rows (§1717). */
export function placesByPage(places: readonly Place[]): { page: number; places: Place[] }[] {
  const by = new Map<number, Place[]>();
  for (const p of places) {
    const list = by.get(p.page);
    if (list) list.push(p);
    else by.set(p.page, [p]);
  }
  return [...by]
    .sort((a, b) => a[0] - b[0])
    .map(([page, list]) => ({ page, places: list.slice().sort((a, b) => a.name.localeCompare(b.name)) }));
}

/** Case-insensitive filter for the panel's search bars (§1727, §1740). */
export const matchesFilter = (text: string, filter: string): boolean =>
  !filter.trim() || text.toLowerCase().includes(filter.trim().toLowerCase());

/** Normalize a parsed value into DocLinks (save-payload reader). */
export function parseDocLinks(raw: unknown): DocLinks | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const places = Array.isArray(o.places)
    ? (o.places as Place[]).filter((p) => p && typeof p.name === "string" && Number.isFinite(p.page))
    : [];
  const hyperlinks = Array.isArray(o.hyperlinks)
    ? (o.hyperlinks as Hyperlink[]).filter((l) => l && Number.isFinite(l.page) && l.action)
    : [];
  return { places, hyperlinks };
}
