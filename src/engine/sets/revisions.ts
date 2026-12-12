import type { SetEntry } from "./sets";

/**
 * Revision filtering for Sets (Feature_list.md §1230-1256).
 *
 * §1232: "app automatically determines the revision naming strategy by analyzing
 * the file names in the Set … as long as the file naming convention is
 * consistent, this option should work in most cases."
 *
 * That is the whole feature in one sentence, and it is a DETECTION problem: a
 * drawing set arrives as `A-101_Rev A.pdf`, `A-101_Rev B.pdf`, `A-102_Rev A.pdf`
 * and the app has to work out that those are two sheets at three revisions
 * without being told.
 *
 * ⚠ **The spec does not define the wildcard syntax** (§1237 says only "enter the
 * desired Wildcard conditions"), so the `*` convention below is a judgement
 * call — recorded as one, in the same class as the callout frame shapes.
 */

/** §1230 — which strategy finds the revision. */
export type RevisionFilter = "auto" | "wildcard" | "off";

/** §1239-1243 — what happens to superseded sheets. */
export type PreviousRevisionDisplay = "hide" | "grayOut" | "crossOut" | "show";

/** §1245-1247 — what marks the live one. */
export type CurrentRevisionDisplay = "highlight" | "stack";

/**
 * §1235 — **the field the Revision Filter is applied to.**
 *
 * ⚠⚠ This was not a missing feature so much as a **silent decision**: the filter
 * has always been applied to `fileName` and nothing else, with no way to say
 * otherwise. A set whose revision token lives in the page LABEL (`A-101 Rev B`
 * as the sheet number, one file per issue) was grouped by file name, so every
 * sheet looked like a single un-revised sheet — and the sheets that should have
 * been superseded stayed current. ⚠ Print Set drops superseded sheets by
 * default, so the wrong answer here reaches paper.
 *
 * ⚠ `"fileName"` remains the default, so no existing Set changes behaviour.
 */
export type RevisionStackBy = "fileName" | "pageLabel" | "pageIndex";

export interface RevisionOptions {
  filter: RevisionFilter;
  /** §1237 — only read when `filter` is `wildcard`. */
  wildcard: string;
  previous: PreviousRevisionDisplay;
  current: CurrentRevisionDisplay;
  /** §1235 — which field carries the revision token. */
  stackBy: RevisionStackBy;
}

export const DEFAULT_REVISION_OPTIONS: RevisionOptions = {
  filter: "off",
  wildcard: "",
  previous: "hide",
  current: "highlight",
  // ⚠ The behaviour every existing Set already has, named at last.
  stackBy: "fileName",
};

/**
 * §1235 — *"Selections available here are determined by the Sort By selection…
 * If the Set is being sorted by a single field, this option is grayed out."*
 *
 * ⚠ One owner for the rule, so the panel's greying and the engine's behaviour
 * cannot drift apart. An empty array means "grayed out": there is nothing to
 * choose because the sort names only one field, and offering the other would let
 * a user pick a field their Set is not organised by.
 */
export function stackByOptions(sortBy: string): RevisionStackBy[] {
  switch (sortBy) {
    case "fileNameThenLabel":
      return ["fileName", "pageLabel"];
    case "fileNameThenIndex":
      return ["fileName", "pageIndex"];
    // `pageLabel` sorts by one field; `manual` by none.
    default:
      return [];
  }
}

/** One entry, with what the filter made of its name. */
export interface RevisionInfo {
  /** The sheet this is a revision OF — the name with the revision part removed. */
  base: string;
  /**
   * The group this entry competes in: its `base` AND the sheet within it.
   *
   * ⚠⚠ **A revision supersedes ONE SHEET, not a whole document**, and this
   * field is the difference. A Set is a list of PAGES: `A-101_Rev A.pdf` and
   * `A-101_Rev B.pdf` at three pages each are three sheets at two revisions,
   * not one sheet at six. Grouping by `base` alone made page 1 of Rev B the
   * single "current" entry and marked the other five superseded — including
   * pages 2 and 3 OF THE NEWEST REVISION. See `analyseRevisions`.
   */
  sheet: string;
  /** The revision token, e.g. "A", "2", "03". Empty when the name has none. */
  revision: string;
  /** False for every revision of this SHEET except the newest. */
  isCurrent: boolean;
  /** How many revisions this sheet has, including this one. */
  siblings: number;
}

/**
 * The naming conventions Auto recognises.
 *
 * Ordered most-specific first: `A-101_Rev A` must not be read by the bare-suffix
 * pattern as base `A-101_Rev` revision `A`. Each captures [base, revision].
 *
 * ⚠ Every one of these is anchored at the END of the name. A revision token in
 * the middle (`A-101-RevA-detail`) is not a revision marker — it is part of the
 * sheet's identity, and treating it as one silently merges unrelated sheets.
 */
interface AutoPattern {
  re: RegExp;
  /**
   * True when the pattern contains an explicit revision KEYWORD (`Rev`, `R12`).
   *
   * ⚠ This flag is what lets the single-base guard below stay strict without
   * rejecting a legitimate set. `A-101_Rev A/B/C` is three revisions of one
   * sheet — one base, and correct. `Sheet-1/2/3/4` is four sheets — also one
   * base under the loose pattern, and wrong. The difference is the keyword, not
   * the shape, so only the LOOSE patterns are policed.
   */
  explicit: boolean;
}

const AUTO_PATTERNS: AutoPattern[] = [
  // "A-101 (Rev B)" / "A-101(REV 2)"
  { re: /^(.*?)[\s_-]*\(\s*rev(?:ision)?\.?\s*([A-Za-z0-9]{1,3})\s*\)$/i, explicit: true },
  // "A-101_Rev A" / "A-101 Revision 2" / "A-101-rev.3"
  { re: /^(.*?)[\s_-]+rev(?:ision)?\.?[\s_-]*([A-Za-z0-9]{1,3})$/i, explicit: true },
  // "A-101_R2" / "A-101-R03" — R followed by digits only, so "A-101-RA" (a
  // sheet whose number genuinely ends in RA) is not swallowed.
  { re: /^(.*?)[\s_-]+r(\d{1,3})$/i, explicit: true },
  // "A-101_A" / "A-101-02" — a bare trailing token after a separator. Last
  // because it is the loosest and would otherwise claim the others.
  { re: /^(.*?)[\s_-]([A-Za-z]|\d{1,3})$/, explicit: false },
];

const stripExt = (name: string) => name.replace(/\.[^.]+$/, "");

/** Try one pattern; null when it doesn't apply. */
function applyPattern(name: string, re: RegExp): { base: string; revision: string } | null {
  const m = re.exec(name);
  if (!m || !m[1]) return null;
  return { base: m[1].trim(), revision: m[2] };
}

/**
 * Which Auto pattern fits this set of names best.
 *
 * ⚠ **The winner must match MORE THAN ONE name and leave more than one base.**
 * A pattern that matches everything but collapses the whole set to a single base
 * has not found revisions — it has found a common prefix, and applying it would
 * hide every sheet but one. That failure is silent and catastrophic on a drawing
 * set, so it is checked rather than assumed.
 */
export function detectPattern(
  names: readonly string[],
  opts: {
    /**
     * Consider only patterns with an explicit revision KEYWORD.
     *
     * ⚠ For PAIRING two groups of drawings (Slip Sheet §390, Batch Compare
     * §380) the loose pattern is not merely imprecise, it is unsafe: it cannot
     * tell `A-101` (a sheet number whose trailing token is part of its identity)
     * from `A-101_B` (sheet A-101 at revision B), and guessing wrong SILENTLY
     * pairs unrelated sheets. An unpaired sheet is reported and obvious; a
     * mispaired one slip-sheets the wrong drawing. So pairing asks for keywords
     * only and falls back to the whole stem, which can only ever fail to pair.
     */
    explicitOnly?: boolean;
  } = {},
): RegExp | null {
  const stems = names.map(stripExt);
  let best: { re: RegExp; matched: number } | null = null;
  for (const { re, explicit } of AUTO_PATTERNS) {
    if (opts.explicitOnly && !explicit) continue;
    const hits = stems.map((n) => applyPattern(n, re)).filter(Boolean) as { base: string; revision: string }[];
    if (hits.length < 2) continue;
    const bases = new Set(hits.map((h) => h.base.toLowerCase()));
    // ⚠ Every name reduced to one base is a common prefix, NOT a revision
    // scheme — but only when the pattern had no keyword to go on. Three files
    // named `A-101_Rev A/B/C` are genuinely one sheet at three revisions, and
    // rejecting those was a real bug: the copy-forward planner found nothing to
    // do on exactly the set the feature exists for.
    // ⚠⚠ …and a base with NO DIGIT is never a sheet, whatever the count. The
    // count test alone skipped sets of exactly TWO, so `A-101` + `A-102` were
    // read as one sheet at revisions 101 and 102 — the Sets panel then marked
    // A-101 superseded, and Carry Markups Forward would have copied its markups
    // onto A-102. Measured on master.
    // ⚠ A DIGIT is the discriminator a bigger count cannot be: `A-101`/`A-102`
    // collapse to `a`, a discipline letter, while a real loose revision pair
    // `A-101-A`/`A-101-B` collapses to `a-101`, a sheet number. Sheet identity
    // always carries digits; a discipline letter never does. Raising the count
    // to >= 2 would have rejected the real pair too.
    const collapsed = !explicit && bases.size === 1 && hits.length === stems.length;
    if (collapsed && (stems.length > 2 || !/\d/.test([...bases][0]))) continue;
    if (!best || hits.length > best.matched) best = { re, matched: hits.length };
  }
  return best?.re ?? null;
}

/**
 * Turn a wildcard into a base/revision splitter.
 *
 * ⚠ **Syntax is our choice — the spec doesn't give one.** `*` matches any run of
 * characters; the text before the LAST `*` is the base and what the last `*`
 * captures is the revision. So `*_Rev*` reads `A-101_Rev B` as base `A-101`,
 * revision `B`. Chosen because it is the shape a user already knows from file
 * search, and because it needs no explanation beyond one example.
 */
export function wildcardPattern(wildcard: string): RegExp | null {
  const w = wildcard.trim();
  if (!w || !w.includes("*")) return null;
  const last = w.lastIndexOf("*");
  const head = w.slice(0, last);
  const tail = w.slice(last + 1);
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\*/g, ".*?");
  try {
    return new RegExp(`^(${esc(head)})([A-Za-z0-9.\\-]+)${esc(tail)}$`, "i");
  } catch {
    return null;
  }
}

/**
 * Order two revision tokens. Later sorts greater.
 *
 * Numeric tokens compare as numbers, so `10` beats `9` — string order would make
 * a set of ten revisions show revision 9 as current, which looks plausible right
 * up until it matters.
 */
export function compareRevisions(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  if (Number.isFinite(na)) return -1; // a numbered revision predates a lettered one
  if (Number.isFinite(nb)) return 1;
  return a.toUpperCase().localeCompare(b.toUpperCase());
}

/**
 * Which SHEET an entry is, within its base — the second half of the group key.
 *
 * ⚠ The page LABEL first, because that is the sheet number a drawing set is
 * organised by and the thing that survives a re-issue that inserts a page. The
 * index is the fallback for a Set whose entries carry no label; entries added
 * through the panel always have one (`addActiveDoc` fills it from the page
 * model, falling back to the page number).
 */
const sheetOf = (e: SetEntry): string =>
  (e.pageLabel ?? "").trim().toLowerCase() || `#${e.pageIndex}`;

/**
 * Work out each entry's base, revision and whether it is the current one.
 *
 * Returns a map keyed by the entry's identity within the set (path + page), so
 * callers can look up an entry without this module knowing how they key things.
 *
 * ⚠⚠ **Entries are grouped by base AND sheet, not by base alone.** A revision
 * replaces a sheet; it does not replace every page of the document it arrived
 * in. Driven on a Set of `A-101_Rev A.pdf` and `A-101_Rev B.pdf`, three pages
 * each: grouping by base put all six entries in one group, made Rev B page 1
 * the only current sheet, and marked five superseded — **two of them pages of
 * the newest revision**. Print Set (which drops superseded by default) wrote a
 * ONE-page stack for a three-sheet issue and reported "1 of 6 sheets · 5
 * superseded"; the report was honest and the classification behind it was
 * wrong. Carry markups forward then took its source from `previous.at(-1)` —
 * Rev B's own page 3 — and answered "nothing new to carry forward" over a
 * marked-up Rev A.
 *
 * ⚠ Every existing test had exactly ONE entry per revision file, where grouping
 * by base and grouping by base+sheet cannot be told apart. That is why nothing
 * saw it.
 */
export function analyseRevisions(
  entries: readonly SetEntry[],
  opts: RevisionOptions,
): Map<SetEntry, RevisionInfo> {
  const out = new Map<SetEntry, RevisionInfo>();
  if (opts.filter === "off") return out;

  /**
   * ⚠⚠ The field §1235 names, not `fileName` unconditionally. Both the pattern
   * DETECTION and the split below have to read the same field: detecting the
   * convention from file names and then applying it to page labels would find a
   * pattern that matches nothing and silently report every sheet as un-revised.
   */
  const fieldOf = (e: SetEntry): string =>
    opts.stackBy === "pageLabel"
      ? (e.pageLabel ?? "").trim()
      : opts.stackBy === "pageIndex"
        ? String(e.pageIndex)
        : e.fileName;

  const re =
    opts.filter === "wildcard"
      ? wildcardPattern(opts.wildcard)
      : detectPattern(entries.map(fieldOf));
  if (!re) return out;

  // Split every entry, falling back to "no revision" when the pattern misses —
  // a sheet issued once still belongs in the set (§1184: "Pages that have no
  // revisions are not selected" as PREVIOUS, i.e. they count as current).
  const split = entries.map((e) => {
    const field = fieldOf(e);
    // ⚠ `stripExt` still applies: it is a no-op on a page label, and dropping it
    // for the file-name case would change every existing Set's grouping.
    const hit = applyPattern(stripExt(field), re);
    const base = (hit?.base ?? stripExt(field)).toLowerCase();
    // NUL joins the two halves: no file name or page label can contain it, so
    // "A-101" + sheet "1" cannot collide with "A-101#1" + sheet "".
    /**
     * ⚠⚠ **The sheet key depends on WHICH FIELD the base came from.**
     *
     * `sheetOf` exists to tell pages apart WITHIN a base — `A-101_Rev B.pdf` at
     * three pages is three sheets, not one. That is right when the base is the
     * FILE name, because one file spans many pages. When the base is the PAGE
     * LABEL it is already per-page, and re-using the label as the sheet key puts
     * the revision token back in: `A-101_Rev A` and `A-101_Rev B` become two
     * different SHEETS, each its own group, each "current", and nothing is ever
     * superseded — the exact failure §1235 exists to remove, reintroduced one
     * line further down.
     *
     * ⚠ Caught by the test, not by review: the base was right and the grouping
     * was wrong, which reads as "the filter found nothing" rather than as a bug.
     */
    const sheetKey = opts.stackBy === "fileName" ? sheetOf(e) : "";
    return { entry: e, base, sheet: `${base}\u0000${sheetKey}`, revision: hit?.revision ?? "" };
  });

  const bySheet = new Map<string, typeof split>();
  for (const s of split) {
    const list = bySheet.get(s.sheet);
    if (list) list.push(s);
    else bySheet.set(s.sheet, [s]);
  }

  for (const [, group] of bySheet) {
    // The newest revision of this sheet. A group of one is current by definition.
    let newest = group[0];
    for (const s of group) if (compareRevisions(s.revision, newest.revision) > 0) newest = s;
    for (const s of group) {
      out.set(s.entry, {
        base: s.base,
        sheet: s.sheet,
        revision: s.revision,
        isCurrent: s === newest,
        siblings: group.length,
      });
    }
  }
  return out;
}

/**
 * The entries a Set should DISPLAY, given the previous-revision setting.
 *
 * Only `hide` removes anything; grey-out and cross-out are presentation, applied
 * by the panel, and `show` is the identity. Splitting it this way keeps the
 * decision about what EXISTS separate from how it looks — the panel can style a
 * superseded sheet without this module knowing about CSS.
 */
export function visibleEntries(
  entries: readonly SetEntry[],
  info: ReadonlyMap<SetEntry, RevisionInfo>,
  opts: RevisionOptions,
): SetEntry[] {
  if (opts.filter === "off" || opts.previous !== "hide") return [...entries];
  return entries.filter((e) => info.get(e)?.isCurrent !== false);
}

/** §1182/§1184 — Select Latest / Select Previous Revisions. */
export function latestRevisions(
  entries: readonly SetEntry[],
  info: ReadonlyMap<SetEntry, RevisionInfo>,
): SetEntry[] {
  // "Pages that have no revisions are also selected" — an unanalysed entry has
  // no previous version, so it IS the latest.
  return entries.filter((e) => info.get(e)?.isCurrent !== false);
}

export function previousRevisions(
  entries: readonly SetEntry[],
  info: ReadonlyMap<SetEntry, RevisionInfo>,
): SetEntry[] {
  // "Pages that have no revisions are not selected."
  return entries.filter((e) => info.get(e)?.isCurrent === false);
}
