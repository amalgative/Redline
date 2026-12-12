import type { Point } from "../scene/markup";
import { DEFAULT_MATCHLINE_STYLE, DEFAULT_REGION_STYLE, storedStitchStyle, type StitchStyle } from "./stitchStyle";
import type { Matchline, StitchPair } from "./stitch";

/**
 * The Stitching document model (Feature_list.md §1742-1760) — what the panel
 * edits, kept apart from `stitch.ts`'s solver so the maths stays pure.
 *
 * ## Why a store rather than markups
 *
 * ⚠ §1764 describes regions and matchlines as things you *select* and restyle
 * from the Properties panel — i.e. markups. This models them as their own
 * document data instead, the way Spaces (§137) and Flags do, because they are
 * not annotations on the drawing: they are instructions for building a view.
 * **The cost is real and is not hidden:** the §1769-1785 appearance properties
 * (hatch, hatch scale, fill opacity, line style) do NOT apply to them. See
 * ROADMAP; this is a stated gap, not an oversight.
 *
 * ## The one invariant worth guarding
 *
 * A matchline pairs with exactly ONE matchline, on a DIFFERENT page. The solver
 * reports `same-page` and treats a second pairing as a conflict, but by then the
 * user has drawn a layout that silently dropped a sheet. Pairing is enforced
 * here instead, where the mistake can simply not be made.
 */

/** A stitching region: the part of a sheet that appears in the composed view. */
export interface StitchRegion {
  id: string;
  /** 0-based logical page. */
  page: number;
  /** Canonical boundary, ≥3 points. */
  points: Point[];
  /** How it LOOKS on the sheet (§1762-1785) — only what differs from the default. */
  style?: Partial<StitchStyle>;
}

export interface DocStitch {
  regions: StitchRegion[];
  matchlines: Matchline[];
  pairs: StitchPair[];
  /** §1757 — flatten markups inside the regions into the result. Default ON. */
  includeMarkups: boolean;
}

/** ⚠ §1757: "By default, Include markups in stitching result is enabled." */
export const EMPTY_STITCH: DocStitch = {
  regions: [],
  matchlines: [],
  pairs: [],
  includeMarkups: true,
};

/** The matchline `id` is paired with, or null. */
export function partnerOf(doc: DocStitch, id: string): string | null {
  for (const p of doc.pairs) {
    if (p.fromId === id) return p.toId;
    if (p.toId === id) return p.fromId;
  }
  return null;
}

/**
 * §1755 — what the "Match to" dropdown may offer for `id`.
 *
 * ⚠ Matchlines on OTHER pages only. `solveStitch` reports a same-page pairing as
 * a problem ("a sheet cannot continue into itself"), and an option that can only
 * produce an error is not an option.
 *
 * ⚠ Already-paired matchlines are still offered, because re-pointing one is the
 * ordinary way to fix a layout — {@link setPair} drops the old pairing rather
 * than leaving two.
 */
export function matchToOptions(doc: DocStitch, id: string): Matchline[] {
  const self = doc.matchlines.find((m) => m.id === id);
  if (!self) return [];
  return doc.matchlines.filter((m) => m.id !== id && m.page !== self.page);
}

/**
 * Pair `fromId` with `toId`, or clear its pairing when `toId` is null.
 *
 * ⚠ Drops every existing pairing touching EITHER matchline first. Without that,
 * choosing a new target leaves the old pair in place and the page becomes
 * reachable by two chains — which `solveStitch` resolves by REMOVING the page
 * and reporting `conflicting-placement`. The sheet vanishes from the view, and
 * the cause is a dropdown that looked like it replaced a value.
 *
 * ⚠ Refuses a same-page pairing and a self-pairing outright rather than storing
 * something the solver will reject later.
 */
export function setPair(doc: DocStitch, fromId: string, toId: string | null): DocStitch {
  const kept = doc.pairs.filter(
    (p) => p.fromId !== fromId && p.toId !== fromId && p.fromId !== toId && p.toId !== toId,
  );
  if (!toId || toId === fromId) return { ...doc, pairs: kept };
  const a = doc.matchlines.find((m) => m.id === fromId);
  const b = doc.matchlines.find((m) => m.id === toId);
  if (!a || !b || a.page === b.page) return { ...doc, pairs: kept };
  return { ...doc, pairs: [...kept, { fromId, toId }] };
}

/** §1753 — rename a matchline. Blank names are refused; the row needs a handle. */
export function renameMatchline(doc: DocStitch, id: string, name: string): DocStitch {
  const trimmed = name.trim();
  if (!trimmed) return doc;
  return {
    ...doc,
    matchlines: doc.matchlines.map((m) => (m.id === id ? { ...m, name: trimmed } : m)),
  };
}

/**
 * Remove a matchline, and any pairing that referred to it.
 *
 * ⚠ Dropping the matchline alone leaves a pair pointing at nothing, which the
 * solver reports as `unknown-matchline` — a problem the user cannot act on,
 * because the thing it names is already gone from every panel row.
 */
export function removeMatchline(doc: DocStitch, id: string): DocStitch {
  return {
    ...doc,
    matchlines: doc.matchlines.filter((m) => m.id !== id),
    pairs: doc.pairs.filter((p) => p.fromId !== id && p.toId !== id),
  };
}

export function removeRegion(doc: DocStitch, id: string): DocStitch {
  return { ...doc, regions: doc.regions.filter((r) => r.id !== id) };
}

/**
 * §1762 — set how one region or matchline looks. `style` is the WHOLE resolved style;
 * what is stored is only its difference from the default ({@link storedStitchStyle}), so
 * an item returned to the default carries no `style` key at all and an untouched file
 * stays byte-for-byte what it was.
 */
export function setRegionStyle(doc: DocStitch, id: string, style: StitchStyle): DocStitch {
  const stored = storedStitchStyle(style, DEFAULT_REGION_STYLE);
  return { ...doc, regions: doc.regions.map((r) => (r.id === id ? withStyle(r, stored) : r)) };
}

export function setMatchlineStyle(doc: DocStitch, id: string, style: StitchStyle): DocStitch {
  const stored = storedStitchStyle(style, DEFAULT_MATCHLINE_STYLE);
  return { ...doc, matchlines: doc.matchlines.map((m) => (m.id === id ? withStyle(m, stored) : m)) };
}

function withStyle<T extends { style?: Partial<StitchStyle> }>(item: T, stored: Partial<StitchStyle> | undefined): T {
  const { style: _old, ...rest } = item;
  return (stored ? { ...rest, style: stored } : rest) as T;
}

/**
 * §1759 — "To remove all matchlines and regions, select Erase All."
 *
 * ⚠ Keeps `includeMarkups`. It is a preference about how the result is built,
 * not a piece of the layout, and silently resetting a setting the user changed
 * is not what "erase all matchlines and regions" says.
 */
export function eraseAll(doc: DocStitch): DocStitch {
  return { ...doc, regions: [], matchlines: [], pairs: [] };
}

/** Pages carrying any stitching data, ascending — the panel's rows (§1747). */
export function stitchPages(doc: DocStitch): number[] {
  const pages = new Set<number>();
  for (const r of doc.regions) pages.add(r.page);
  for (const m of doc.matchlines) pages.add(m.page);
  return [...pages].sort((a, b) => a - b);
}

/** A page's contents, for its expanded row (§1749). */
export function pageContents(
  doc: DocStitch,
  page: number,
): { regions: StitchRegion[]; matchlines: Matchline[] } {
  return {
    regions: doc.regions.filter((r) => r.page === page),
    matchlines: doc.matchlines.filter((m) => m.page === page),
  };
}

/** A default name for the next matchline on a page, e.g. "Matchline 3". */
export function nextMatchlineName(doc: DocStitch): string {
  // Numbered across the DOCUMENT, not per page: the Match-to dropdown lists
  // matchlines from every other page together, and three separate "Matchline 1"s
  // in one list is not a choice anybody can make.
  let n = doc.matchlines.length + 1;
  const taken = new Set(doc.matchlines.map((m) => m.name));
  while (taken.has(`Matchline ${n}`)) n++;
  return `Matchline ${n}`;
}

/**
 * Nothing to persist.
 *
 * ⚠ `includeMarkups` is deliberately NOT part of "empty". It defaults to true,
 * so a document where the user turned it OFF and drew nothing yet is still
 * empty — and writing that lone preference into every saved file, then loading
 * it back over a fresh default, is a lot of machinery for a setting that means
 * nothing without regions to apply it to.
 */
export function isEmptyStitch(doc: DocStitch): boolean {
  return !doc.regions.length && !doc.matchlines.length && !doc.pairs.length;
}

/**
 * Normalize a parsed value into `DocStitch` — the save-payload reader, and the
 * sibling of `spaces.ts`'s `parseDocSpaces`.
 *
 * ⚠⚠ **It did not exist, and `parseMarkupsPayload` therefore never read the
 * `stitch` key its own writer had been putting in the file.** The reopen path in
 * `App.tsx` guards on `payload?.stitch`, which was permanently `undefined`, so
 * the restore its comment promises — *"Without this the panel is empty after
 * every reopen"* — never ran. The autosave then wrote the empty store back over
 * the file, so **opening a document DESTROYED its stitching data.** Measured on
 * `:97`: one region and one matchline in the `.amed` before the document was
 * closed, still there after the close, and gone seconds after reopening it.
 *
 * ⚠ `MarkupsPayload.stitch` is declared OPTIONAL for a real reason — a file
 * written before the key existed has none — and the cost of that is exactly
 * this: leaving it out of a reader or a writer compiles in silence.
 *
 * ⚠ `includeMarkups` falls back to `true`, not `false`, and the fallback is
 * §1757's default rather than a convenience. A file that predates the key, or
 * one whose stitching was written before it, must not come back with the
 * feature switched off — `EMPTY_STITCH` says the same thing three lines up.
 */
export function parseDocStitch(raw: unknown): DocStitch | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.regions) && !Array.isArray(o.matchlines)) return null;
  return {
    // ⚠ `style` is kept only when it is an OBJECT. Its values are NOT trusted here — every
    // reader goes through `resolveStitchStyle`, which clamps and validates field by field —
    // but a string or an array in that slot would otherwise be spread into a markup.
    regions: Array.isArray(o.regions)
      ? (o.regions as StitchRegion[]).filter((r) => r && Array.isArray(r.points) && r.points.length >= 3).map(styleIfObject)
      : [],
    matchlines: Array.isArray(o.matchlines)
      ? (o.matchlines as Matchline[]).filter((m) => m && typeof m.id === "string" && !!m.a && !!m.b).map(styleIfObject)
      : [],
    pairs: Array.isArray(o.pairs)
      ? (o.pairs as StitchPair[]).filter(
          (p) => p && typeof p.fromId === "string" && typeof p.toId === "string",
        )
      : [],
    includeMarkups: typeof o.includeMarkups === "boolean" ? o.includeMarkups : true,
  };
}

function styleIfObject<T extends { style?: unknown }>(item: T): T {
  if (item.style === undefined) return item;
  if (item.style && typeof item.style === "object" && !Array.isArray(item.style)) return item;
  const { style: _bad, ...rest } = item;
  return rest as T;
}
