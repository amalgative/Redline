import type { SetEntry } from "./sets";

/**
 * Sets Categories (Feature_list.md §1257-1279).
 *
 * A drawing set is filed by discipline — General, Architectural, Structural,
 * Mechanical — and §1267 says how the app works that out: compare "the first
 * letter or letters of the sheet's file name or Sheet Number tag to the values
 * in the Filter column".
 *
 * So a Category owns a list of prefixes, and a sheet joins the Category whose
 * prefix it starts with. The whole feature is that sentence plus the two rules
 * below, both of which are in the spec and both of which are easy to get wrong.
 */

/** §1260-1263 — how sheets get a Category. */
export type CategoryMode = "off" | "manual" | "auto";

/** §1265-1266 — what the filter is matched against. */
export type CategorizeBy = "fileName" | "drawingNumber";

export interface SetCategory {
  id: string;
  name: string;
  /**
   * Prefixes that put a sheet in this Category. §1271: "Multiple Filters can be
   * assigned to the same Category. Separate multiple filters by a semi-colon".
   * Stored split, so the semicolon is a UI concern rather than a parsing one.
   */
  filters: string[];
}

export interface CategoryOptions {
  mode: CategoryMode;
  by: CategorizeBy;
  /** §1269 — "Categories are arranged in the Set according to the sort order
   *  found here", so the array order IS the display order. */
  categories: SetCategory[];
  /** Sheet id → category id, for `manual` mode and for overriding `auto`. */
  assigned: Record<string, string>;
}

/**
 * A starter set of disciplines, in CSI/AEC sheet-number order.
 *
 * ⚠ A judgement call, like the symbol library: §1257 says the defaults come
 * from "Sets (Categories) Preferences" and a template, neither of which the
 * spec enumerates. These are the prefixes a US drawing set actually uses, and
 * they are a starting point the user edits — not a claim about their standard.
 */
export const DEFAULT_CATEGORIES: SetCategory[] = [
  { id: "g", name: "General", filters: ["G"] },
  { id: "c", name: "Civil", filters: ["C"] },
  { id: "l", name: "Landscape", filters: ["L"] },
  { id: "a", name: "Architectural", filters: ["A"] },
  { id: "s", name: "Structural", filters: ["S"] },
  { id: "m", name: "Mechanical", filters: ["M"] },
  { id: "p", name: "Plumbing", filters: ["P"] },
  { id: "fp", name: "Fire Protection", filters: ["FP", "F"] },
  { id: "e", name: "Electrical", filters: ["E"] },
  { id: "t", name: "Technology", filters: ["T"] },
];

export const DEFAULT_CATEGORY_OPTIONS: CategoryOptions = {
  mode: "off",
  by: "fileName",
  categories: DEFAULT_CATEGORIES,
  assigned: {},
};

/** The label shown for a sheet that matched nothing (§1265 names this state). */
export const UNCATEGORIZED = "Uncategorized";

/** A stable key for one entry within a Set. */
export const entryKey = (e: SetEntry): string => `${e.path ?? e.fileName}#${e.pageIndex}`;

/** What a filter is compared against, per §1265-1266. */
function subjectOf(e: SetEntry, by: CategorizeBy): string {
  if (by === "drawingNumber") return (e.pageLabel ?? "").trim();
  return (e.fileName ?? "").replace(/\.[^.]+$/, "").trim();
}

/**
 * Which Category a sheet belongs to, or null for Uncategorized.
 *
 * ⚠ **§1273: "app will automatically choose the STRONGEST match."** That is the
 * rule the whole feature turns on. With filters `A` (Architectural) and `AV`
 * (Audio Visual), the sheet `AV-101` matches both — and the longer filter is the
 * one the user meant. Taking the first match in list order would file every AV
 * sheet under Architectural, and it would look right on a set that happens to
 * have no AV.
 *
 * ⚠ Matching is case-insensitive. The spec doesn't say, but a set arriving as
 * `a-101.pdf` from one consultant and `A-101.pdf` from another is the norm, and
 * filing them apart would be indefensible.
 *
 * ⚠ §1265: with `drawingNumber` and no sheet number, EVERYTHING is
 * Uncategorized — stated in the spec, and worth honouring rather than quietly
 * falling back to the file name, which would look like it worked.
 */
export function categoryFor(e: SetEntry, opts: CategoryOptions): SetCategory | null {
  if (opts.mode === "off") return null;

  // A manual assignment always wins: §1262 has the user assigning categories
  // "one at a time after the sheets have been added", which is meaningless if
  // auto-matching overrides it on the next pass.
  const manual = opts.assigned[entryKey(e)];
  if (manual) return opts.categories.find((c) => c.id === manual) ?? null;
  if (opts.mode === "manual") return null;

  const subject = subjectOf(e, opts.by).toUpperCase();
  if (!subject) return null;

  let best: { cat: SetCategory; len: number } | null = null;
  for (const cat of opts.categories) {
    for (const raw of cat.filters) {
      const f = raw.trim().toUpperCase();
      // §1272: "Spaces and other special characters are considered literal
      // characters" — so this is a plain prefix test, never a pattern.
      if (!f || !subject.startsWith(f)) continue;
      if (!best || f.length > best.len) best = { cat, len: f.length };
    }
  }
  return best?.cat ?? null;
}

/**
 * Group a Set's entries by Category, in the Categories' own order (§1269), with
 * Uncategorized last.
 *
 * Uncategorized goes last because it is the residue — putting it first would
 * bury the disciplines a user is looking for behind whatever failed to match.
 */
export function groupByCategory(
  entries: readonly SetEntry[],
  opts: CategoryOptions,
): { category: SetCategory | null; label: string; entries: SetEntry[] }[] {
  if (opts.mode === "off") return [{ category: null, label: "", entries: [...entries] }];

  const buckets = new Map<string, SetEntry[]>();
  for (const e of entries) {
    const cat = categoryFor(e, opts);
    const key = cat?.id ?? "";
    const list = buckets.get(key);
    if (list) list.push(e);
    else buckets.set(key, [e]);
  }

  const out: { category: SetCategory | null; label: string; entries: SetEntry[] }[] = [];
  for (const cat of opts.categories) {
    const list = buckets.get(cat.id);
    // An empty Category is not shown: a drawing set with no landscape sheets
    // should not carry an empty Landscape heading.
    if (list?.length) out.push({ category: cat, label: cat.name, entries: list });
  }
  const rest = buckets.get("");
  if (rest?.length) out.push({ category: null, label: UNCATEGORIZED, entries: rest });
  return out;
}

/**
 * §1275: "Identical filters are not allowed."
 *
 * Returns the offending filter, or null when the set is valid. Checked across
 * ALL categories, not within one — two categories claiming `A` is precisely the
 * ambiguity the rule exists to stop, and it is the case a per-category check
 * would miss.
 */
export function duplicateFilter(categories: readonly SetCategory[]): string | null {
  const seen = new Map<string, string>();
  for (const cat of categories) {
    for (const raw of cat.filters) {
      const f = raw.trim().toUpperCase();
      if (!f) continue;
      const owner = seen.get(f);
      if (owner && owner !== cat.id) return raw.trim();
      seen.set(f, cat.id);
    }
  }
  return null;
}

/** Parse the semicolon-separated form the UI edits (§1271). */
export const parseFilters = (text: string): string[] =>
  text.split(";").map((f) => f.trim()).filter(Boolean);

/** Render filters back to the editable form. */
export const formatFilters = (filters: readonly string[]): string => filters.join("; ");
