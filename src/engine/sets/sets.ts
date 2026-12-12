import { DEFAULT_REVISION_COPY, type RevisionCopyOptions } from "./revisionCopy";
import { DEFAULT_TAG_OPTIONS, type TagOptions } from "./tags";
import { DEFAULT_CATEGORY_OPTIONS, type CategoryOptions } from "./categories";
import { DEFAULT_REVISION_OPTIONS, type RevisionOptions } from "./revisions";
/**
 * Sets (Feature_list.md §1155-1309).
 *
 * A Set is a collection of documents opened in ONE view with their pages in a
 * specified order — navigated as though they were a single document **without
 * ever merging them** (§1156). That matters: files that can't be combined at all
 * because of PDF security or digital signatures can still be viewed as one
 * cohesive collection.
 *
 * ## What this file covers
 *
 * The model, the ordering rules, and persistence. Specifically the **four Sort By
 * modes** and **four Sort Order modes** (§1203-1226), whose behaviour the spec
 * pins down with worked examples — those examples are the tests.
 *
 * ## The rest of the subsystem, and where it lives
 *
 * ⚠⚠ This block used to be headed "What it deliberately does NOT cover" and
 * listed Revisions, Categories, Tags and Publish/Print as unbuilt and deferred
 * to the ROADMAP. **All but two of those shipped** — and the imports at the top
 * of this very file have been pulling three of them into `SetOptions` ever
 * since, fifty lines below the text calling them unbuilt. It is the same
 * stale-claim class as the eight fixed on 2026-08-05; this was the ninth.
 * ⚠ It survived the sweep built to catch it because `sourceHygiene.test.ts`
 * exempted this file by NAME, which blankets every line in it, rather than by
 * `file:line`. That exemption is now a precise registration. Fixed 2026-08-06.
 *
 * - **Revisions** (§1230-1256) — `revisions.ts` carries the Auto / Wildcard /
 *   Off filters, the four previous-revision displays (Hide / Gray Out / Cross
 *   Out / Show) and stacking; `revisionCopy.ts` carries copy-markups-from-
 *   previous-to-current and "Superseded" stamping. ⚠ Its unflatten/flatten pair
 *   (§1251/§1253) is the one genuinely absent part, and it is *reported* through
 *   `unsupportedReasons` rather than silently skipped.
 * - **Categories** (§1257-1279) — `categories.ts`, auto/manual with filter
 *   templates.
 * - **Tags** (§1281-1301) — `tags.ts`, including `parseSheetNumber`'s
 *   Discipline / Sheet Type extrapolation.
 * - **Publish / Print** (§1186-1194) — **complete as of 2026-08-06.** Export
 *   Drawing Log is `drawingLog.ts`, Print Set is `printSet.ts`, Package (§1190)
 *   is `publish.ts`, and Combine (§1188) is **`printSet.ts`'s `collateSet`** —
 *   the collator Print Set already used, wired to a second command rather than
 *   duplicated. ⚠ The `sourceHygiene` probe that guarded this gap named
 *   `combineSet`, which is not what the behaviour is called; see `publish.ts`.
 *
 * Sets are saved as our own `.amset` JSON. The spec's `.bex` is Bluebeam's
 * proprietary container; claiming the extension without the format would be a
 * lie to the file system.
 */

/** One page of one document, as it sits in a Set. */
export interface SetEntry {
  /** Document id while open; the path is what makes it reopenable. */
  docId: string | null;
  /** Source file path, so a Set survives a restart. */
  path: string | null;
  /** Display file name (§1201 "Show: file names"). */
  fileName: string;
  /** 0-based page index within its own document. */
  pageIndex: number;
  /** The page's label — sheet number for a drawing (§1201 "page labels"). */
  pageLabel: string;
  /** Sheet name, when known (§1201 "sheet names"). */
  sheetName?: string;
}

/**
 * How files are arranged (§1203-1207).
 *
 * ⚠ This range read "§1203-1208" and over-claimed by one line. §1208 **Sort
 * Tagged Sheets By Sheet Number** is NOT a fifth mode of this union and never
 * was — the spec calls it a switch that applies *on top of* the Sort By
 * selection, with untagged sheets falling back to it. It ships as
 * `SetOptions.sortTaggedBySheetNumber`, below.
 */
export type SetSortBy = "pageLabel" | "fileNameThenLabel" | "fileNameThenIndex" | "manual";

/** How alphanumeric page labels are ordered (§1210-1226). */
export type SetSortOrder =
  | "alphabeticAscending"
  | "alphabeticDescending"
  | "alphanumericAscending"
  | "alphanumericDescending";

/** What identifies a document in the panel (§1201). */
export interface SetShowOptions {
  fileNames: boolean;
  pageLabels: boolean;
  sheetNames: boolean;
  sheetNumbers: boolean;
}

export interface SetOptions {
  sortBy: SetSortBy;
  sortOrder: SetSortOrder;
  show: SetShowOptions;
  /** §1228 — multi-page documents stack by ascending index. */
  stackMultiPage: boolean;
  /**
   * §1208 — *"When enabled, tagged sheets are automatically sorted by the sheet
   * number. Only applicable when the Sheet Number tag is in use. Any sheets in
   * the Set that do not have a Sheet Number tag will be sorted by the Sort By
   * selection above."*
   *
   * ⚠ A switch that applies ON TOP of `sortBy`, not a fifth `sortBy` mode. The
   * distinction is the fallback: untagged sheets keep whatever order Sort By
   * gives them, which a fifth mode could not express.
   */
  sortTaggedBySheetNumber: boolean;
  /** §1230-1247 — revision filtering. */
  revisions: RevisionOptions;
  /** §1257-1279 — Categories. */
  categories: CategoryOptions;
  /** §1281-1301 — Tags. */
  tags: TagOptions;
  /** §1249-1255 — carrying markups across revisions. */
  revisionCopy: RevisionCopyOptions;
}

export const DEFAULT_SET_OPTIONS: SetOptions = {
  sortBy: "fileNameThenLabel",
  // §1216 names Alphabetic Ascending as the default.
  sortOrder: "alphabeticAscending",
  show: { fileNames: true, pageLabels: true, sheetNames: false, sheetNumbers: true },
  stackMultiPage: false,
  // ⚠ Off by default: it reorders a Set the user has already arranged, and §1208
  // describes it as something enabled, not as the norm.
  sortTaggedBySheetNumber: false,
  revisions: DEFAULT_REVISION_OPTIONS,
  categories: DEFAULT_CATEGORY_OPTIONS,
  tags: DEFAULT_TAG_OPTIONS,
  revisionCopy: DEFAULT_REVISION_COPY,
};

export interface PdfSet {
  id: string;
  name: string;
  entries: SetEntry[];
  options: SetOptions;
  /** Where it was saved, if it has been. */
  path: string | null;
}

/** File extension for a saved Set — ours, not Bluebeam's `.bex`. */
export const SET_EXTENSION = "amset";

// ── Ordering ─────────────────────────────────────────────────────────────────

/**
 * ALPHABETIC comparison (§1212-1218): character by character, so "20" sorts
 * before "3" because '2' < '3'. The spec's own examples:
 *   ascending  — 2, 1, 04, 3, 20 → 04, 1, 2, 20, 3
 *   descending — 2, 1, 04, 3, 20 → 3, 20, 2, 1, 04
 */
function compareAlphabetic(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * ALPHANUMERIC comparison (§1220-1226): by the whole NUMBER in the label, so
 * "5.0" sorts below "40". The spec's examples:
 *   ascending  — 5.0, 50, 44.1, 40, 4.1 → 4.1, 5.0, 40, 44.1, 50
 *   descending — 5.0, 50, 44.1, 40, 4.1 → 50, 44.1, 40, 5.0, 4.1
 *
 * §1224 is explicit about the edges: negative and decimal numbers come first,
 * and **lettered labels appear after the numbered ones**.
 */
function compareAlphanumeric(a: string, b: string): number {
  const na = numericValue(a);
  const nb = numericValue(b);
  if (na !== null && nb !== null) {
    if (na !== nb) return na - nb;
    // Same number, different text ("4.1" vs "4.10") — keep it deterministic.
    return compareAlphabetic(a, b);
  }
  // A numbered label sorts before a lettered one (§1224).
  if (na !== null) return -1;
  if (nb !== null) return 1;
  // Both are lettered — the case §1210-1226 never gives an example of. See
  // `compareNatural`.
  return compareNatural(a, b);
}

/**
 * Two LETTERED labels, compared digit-run by digit-run: `A-9` before `A-10`.
 *
 * ⚠⚠ **This is the one place the spec's worked examples do not reach, and that
 * is why it can be decided here.** §1212-1218's examples (`2, 1, 04, 3, 20`)
 * and §1220-1226's (`5.0, 50, 44.1, 40, 4.1`) are **purely numeric labels**,
 * every one of them, so none of them ever arrives at this branch — a label with
 * a leading number is answered by `numericValue` above, and a lettered label
 * meeting a numbered one is answered by §1224 one line up. §1224 orders
 * *lettered after numbered*; it says nothing about two lettered labels against
 * each other, and neither does any other line in the range.
 *
 * ⚠ So the previous character-by-character answer here was not the spec's
 * ordering — it was `compareAlphabetic` reached as a fallback, which sorted
 * `A-10` before `A-9` because '1' < '9'. Real AEC sheet numbers are
 * letter-prefixed (`A-9`, `A-10`, `A-101`), so that fallback put every drawing
 * set in an order nobody reads it in. **The owner's call, 2026-08-21**, with the
 * measured cost recorded in `sets.test.ts`: existing Sets visibly reorder.
 *
 * ⚠ `compareAlphabetic` is UNCHANGED and still character-by-character — that
 * ordering IS specified, by §1214-1218's own examples, and the alphabetic modes
 * must keep producing `04, 1, 2, 20, 3`.
 */
function compareNatural(a: string, b: string): number {
  const runs = (s: string): string[] => s.match(/\d+|\D+/g) ?? [];
  const ra = runs(a);
  const rb = runs(b);
  for (let i = 0; i < Math.max(ra.length, rb.length); i++) {
    const x = ra[i];
    const y = rb[i];
    // A prefix sorts before what extends it: `A-1` before `A-1A`.
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNum = /^\d/.test(x);
    const yNum = /^\d/.test(y);
    if (xNum && yNum) {
      const d = Number(x) - Number(y);
      if (d !== 0) return d;
      // Same value, different spelling (`A-01` vs `A-1`) — keep it total.
      if (x !== y) return x < y ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/** The leading number of a label, or null when it doesn't start with one. */
function numericValue(s: string): number | null {
  const m = /^\s*(-?\d+(?:\.\d+)?)/.exec(s);
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) ? v : null;
}

/** The label comparator for a sort order, with descending as the exact reverse. */
export function labelComparator(order: SetSortOrder): (a: string, b: string) => number {
  switch (order) {
    case "alphabeticAscending": return compareAlphabetic;
    case "alphabeticDescending": return (a, b) => -compareAlphabetic(a, b);
    case "alphanumericAscending": return compareAlphanumeric;
    case "alphanumericDescending": return (a, b) => -compareAlphanumeric(a, b);
  }
}

/**
 * Order a Set's entries per its options (§1203-1228).
 *
 * `manual` returns the entries untouched — that is the drag-arranged order, and
 * sorting would silently discard the user's arrangement.
 */
export function sortSetEntries(
  entries: readonly SetEntry[],
  opts: SetOptions,
  /**
   * §1208's Sheet Number per entry, when that tag is in use.
   *
   * ⚠ Passed IN rather than resolved here. Tag values live in `tags.ts` and
   * resolving them needs the whole entry list (auto-derived tags read their
   * neighbours); importing that here would make the sort depend on the tag
   * engine and give this module two reasons to change. The caller already holds
   * both.
   */
  sheetNumbers?: ReadonlyMap<SetEntry, string>,
): SetEntry[] {
  const out = [...entries];
  if (opts.sortBy === "manual") return out;
  const byLabel = labelComparator(opts.sortOrder);

  out.sort((a, b) => {
    switch (opts.sortBy) {
      case "pageLabel":
        return byLabel(a.pageLabel, b.pageLabel) || compareAlphabetic(a.fileName, b.fileName);
      case "fileNameThenIndex": {
        const f = compareAlphabetic(a.fileName, b.fileName);
        return f !== 0 ? f : a.pageIndex - b.pageIndex;
      }
      case "fileNameThenLabel":
      default: {
        const f = compareAlphabetic(a.fileName, b.fileName);
        return f !== 0 ? f : byLabel(a.pageLabel, b.pageLabel);
      }
    }
  });

  /**
   * §1208 — **Sort Tagged Sheets By Sheet Number.**
   *
   * Applied AFTER the Sort By pass above, because the spec's own fallback
   * requires it: *"Any sheets in the Set that do not have a Sheet Number tag
   * will be sorted by the Sort By selection above."* Those sheets must arrive
   * here already in Sort By order, so this pass only has to keep them in the
   * order it found them.
   *
   * ⚠⚠ **Tagged sheets form a BLOCK, ahead of the untagged ones.** The spec does
   * not say so in as many words, and the alternative — interleaving them by
   * comparing a sheet number against a file name — has no defined meaning: the
   * two orderings are over different fields, and any interleave would be this
   * module inventing a comparison the spec never describes. A block is the only
   * arrangement in which BOTH stated rules ("tagged sorted by sheet number",
   * "untagged sorted by Sort By") are true of the result.
   *
   * ⚠ "Only applicable when the Sheet Number tag is in use" is honoured by
   * `sheetNumbers` being empty: with no such tag the caller supplies nothing,
   * every sheet is untagged, and the whole pass is the identity.
   */
  if (opts.sortTaggedBySheetNumber && sheetNumbers) {
    const numberOf = (e: SetEntry) => (sheetNumbers.get(e) ?? "").trim();
    const tagged = out.filter((e) => numberOf(e) !== "");
    const untagged = out.filter((e) => numberOf(e) === "");
    // ⚠ The SAME comparator the labels use. A sheet number is an alphanumeric
    // sheet label — "A-101", "A-10" — and sorting it with a plain string
    // compare is exactly the ordering §1210-1226 exists to correct.
    tagged.sort((a, b) => byLabel(numberOf(a), numberOf(b)));
    out.length = 0;
    out.push(...tagged, ...untagged);
  }

  // §1228 — a multi-page document's pages stay together in ascending index
  // order, whatever the label sort says. Recommended for spec books, where
  // page labels are unreliable but page order isn't.
  if (opts.stackMultiPage) {
    const groups = new Map<string, SetEntry[]>();
    const order: string[] = [];
    for (const e of out) {
      const key = e.path ?? e.fileName;
      if (!groups.has(key)) { groups.set(key, []); order.push(key); }
      groups.get(key)!.push(e);
    }
    return order.flatMap((k) => groups.get(k)!.slice().sort((a, b) => a.pageIndex - b.pageIndex));
  }
  return out;
}

/** The panel's label for an entry, honouring the Show options (§1201). */
export function entryLabel(e: SetEntry, show: SetShowOptions): string {
  const parts: string[] = [];
  if (show.fileNames) parts.push(e.fileName);
  if (show.sheetNumbers && e.pageLabel) parts.push(e.pageLabel);
  else if (show.pageLabels && e.pageLabel) parts.push(e.pageLabel);
  if (show.sheetNames && e.sheetName) parts.push(e.sheetName);
  // Never render an empty row — fall back to something identifying.
  return parts.length ? parts.join(" · ") : `${e.fileName} p.${e.pageIndex + 1}`;
}

// ── Persistence ──────────────────────────────────────────────────────────────

/** Serialize a Set to its `.amset` JSON. */
export function serializeSet(set: PdfSet): string {
  return JSON.stringify(
    { version: 1, name: set.name, options: set.options, entries: set.entries },
    null,
    2,
  );
}

/** Parse a `.amset` file, or null when it isn't one. */
export function parseSet(raw: string, id: string, path: string | null): PdfSet | null {
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!o || typeof o !== "object") return null;
  const rec = o as Record<string, unknown>;
  if (!Array.isArray(rec.entries)) return null;
  return {
    id,
    name: typeof rec.name === "string" ? rec.name : "Set",
    path,
    // ⚠ `revisions` is merged separately: a spread is shallow, so a Set saved
    // before revisions existed would otherwise get `undefined` for it and every
    // read of `options.revisions.filter` would throw.
    options: {
      ...DEFAULT_SET_OPTIONS,
      ...(rec.options as Partial<SetOptions> | undefined),
      revisions: {
        ...DEFAULT_REVISION_OPTIONS,
        ...((rec.options as { revisions?: Partial<RevisionOptions> } | undefined)?.revisions ?? {}),
      },
      categories: {
        ...DEFAULT_CATEGORY_OPTIONS,
        ...((rec.options as { categories?: Partial<CategoryOptions> } | undefined)?.categories ?? {}),
      },
      tags: {
        ...DEFAULT_TAG_OPTIONS,
        ...((rec.options as { tags?: Partial<TagOptions> } | undefined)?.tags ?? {}),
      },
      revisionCopy: {
        ...DEFAULT_REVISION_COPY,
        ...((rec.options as { revisionCopy?: Partial<RevisionCopyOptions> } | undefined)?.revisionCopy ?? {}),
      },
    },
    entries: (rec.entries as SetEntry[]).filter(
      (e) => e && typeof e === "object" && typeof e.pageIndex === "number",
    ),
  };
}
