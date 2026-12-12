/**
 * Search in Settings (owner, 2026-10-03: a search box in Settings — asked the
 * same hour as *"how do i adjust zoom speed?"*, a setting that exists and could not be found).
 *
 * ## ⚠⚠ It searches what the panel SHOWS, not a list of names kept beside it
 *
 * While a query is typed, `SettingsPanel` renders EVERY tab's content and this module decides
 * which rows stay. There is no index: a hand-kept list of setting names is a second copy of
 * the panel, and it would be out of date the first time somebody added a row and forgot it —
 * silently, because a setting missing from search looks exactly like a setting that does not
 * exist. Trying to derive such a list from the panel's source found 83 of its rows and missed
 * the rest (the rows are not written uniformly enough to parse), which settled it.
 *
 * So the unit is the ROW on screen: its label, its hint, its heading. The decision is pure
 * ({@link visibleUnits}) and tested here; the DOM half ({@link applySettingsSearch}) only
 * classifies elements and sets an attribute.
 */

/** A query's words, lower-cased. Every one must be found (in any order). */
export function queryTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

export const matchesTerms = (text: string, terms: readonly string[]): boolean => {
  const t = text.toLowerCase();
  return terms.every((w) => t.includes(w));
};

/** One direct child of a settings section. */
export interface SearchUnit {
  /**
   * - `heading` — the section's title;
   * - `row` — a labelled control, or any other block (a table, a list, a paragraph);
   * - `hint` — the explanation under a row.
   */
  kind: "heading" | "row" | "hint";
  text: string;
}

/**
 * Which of a section's units stay, in order.
 *
 * - A ROW stays when its own text matches.
 * - A HINT belongs to the row above it: it stays when that row stays, and a hint that matches
 *   on its own brings its row with it — so words that appear only in the explanation still
 *   find the control they explain.
 * - A HEADING owns what follows it, up to the next heading. One that matches keeps all of
 *   that (it names the group); otherwise it stays only as the title of whatever stayed
 *   under it. ⚠ PER HEADING, not per section: Profiles has an intro and two headed blocks in
 *   one section, and a match in the intro used to leave both headings standing over nothing.
 *
 * ⚠ Nothing stays "for context" beyond that: showing a whole tab because one row matched is
 * what makes a settings search useless on a long page.
 */
export function visibleUnits(units: readonly SearchUnit[], terms: readonly string[]): boolean[] {
  if (!terms.length) return units.map(() => true);
  const show = units.map(() => false);
  // The row a hint explains: the nearest unit above it, in the same run, that is not a hint.
  const ownerOf = (i: number, from: number): number => {
    let owner = i - 1;
    while (owner >= from && units[owner].kind === "hint") owner--;
    return owner >= from && units[owner].kind === "row" ? owner : -1;
  };
  const decide = (from: number, to: number) => {
    const head = units[from].kind === "heading" ? from : -1;
    if (head >= 0 && matchesTerms(units[head].text, terms)) {
      for (let i = from; i < to; i++) show[i] = true;
      return;
    }
    for (let i = from; i < to; i++) {
      const u = units[i];
      if (u.kind === "row" && matchesTerms(u.text, terms)) show[i] = true;
      if (u.kind === "hint" && matchesTerms(u.text, terms)) {
        show[i] = true;
        const owner = ownerOf(i, from);
        if (owner >= 0) show[owner] = true;
      }
    }
    // A second pass, so a row brought in by one of its hints shows ALL its hints.
    for (let i = from; i < to; i++) {
      if (units[i].kind !== "hint") continue;
      const owner = ownerOf(i, from);
      if (owner >= 0 && show[owner]) show[i] = true;
    }
    if (head >= 0) show[head] = show.slice(from + 1, to).some(Boolean);
  };
  let from = 0;
  units.forEach((u, i) => {
    if (u.kind === "heading" && i > from) {
      decide(from, i);
      from = i;
    }
  });
  if (units.length) decide(from, units.length);
  return show;
}

/* ── the DOM half ──────────────────────────────────────────────────────── */

/** Set on anything the search hides; one CSS rule does the hiding. */
export const HIDE_ATTR = "data-search-hide";
/** On the heading that names a tab's results ("General ▸ General"). */
export const SUB_ATTR = "data-settings-sub";

const kindOf = (el: Element): SearchUnit["kind"] =>
  el.tagName === "H4" ? "heading" : el.classList.contains("hint") ? "hint" : "row";

const setHidden = (el: Element, hidden: boolean) => {
  if (hidden) el.setAttribute(HIDE_ATTR, "");
  else el.removeAttribute(HIDE_ATTR);
};

/**
 * Filter the list rows INSIDE a block that stayed — a table of shortcuts, a list of stamps —
 * so one matching shortcut does not bring three hundred with it. ⚠ Only when at least one
 * inner row matches: a block that matched through its own caption keeps all its rows.
 */
function filterInnerRows(block: Element, terms: readonly string[]): void {
  const inner = [...block.querySelectorAll("tbody tr, li")];
  if (!inner.length) return;
  const hits = inner.map((r) => matchesTerms(r.textContent ?? "", terms));
  const some = terms.length > 0 && hits.some(Boolean);
  inner.forEach((r, i) => setHidden(r, some && !hits[i]));
}

/** One section: decide its direct children. Returns whether anything in it stayed. */
function filterSection(section: Element, terms: readonly string[], keepAll: boolean): boolean {
  const kids = [...section.children];
  const units = kids.map((el) => ({ kind: kindOf(el), text: el.textContent ?? "" }));
  const show = keepAll ? units.map(() => true) : visibleUnits(units, terms);
  kids.forEach((el, i) => {
    setHidden(el, !show[i]);
    if (show[i] && !keepAll) filterInnerRows(el, terms);
    else filterInnerRows(el, []);
  });
  const any = show.some(Boolean);
  setHidden(section, !any);
  return any;
}

/**
 * Apply a query to the Settings body: `root`'s children are, in order, a tab's heading
 * (carrying {@link SUB_ATTR} = "Group ▸ Tab") followed by that tab's content.
 *
 * Returns how many tabs have something showing — 0 is "nothing matches", which the panel says
 * in words rather than showing an empty page.
 *
 * ⚠ A tab whose NAME matches keeps everything: searching "units" shows the Units tab whole.
 * ⚠ Idempotent, and it only ever sets or removes {@link HIDE_ATTR}; with no terms it removes
 * every one, which is how the panel returns to normal.
 */
export function applySettingsSearch(root: Element, terms: readonly string[]): number {
  if (!terms.length) {
    for (const el of root.querySelectorAll(`[${HIDE_ATTR}]`)) el.removeAttribute(HIDE_ATTR);
    return 0;
  }
  let shownTabs = 0;
  let heading: Element | null = null;
  let keepAll = false;
  let anyInTab = false;
  const close = () => {
    if (!heading) return;
    setHidden(heading, !anyInTab);
    if (anyInTab) shownTabs++;
  };
  for (const el of [...root.children]) {
    if (el.hasAttribute(SUB_ATTR)) {
      close();
      heading = el;
      keepAll = matchesTerms(el.getAttribute(SUB_ATTR) ?? "", terms);
      anyInTab = false;
      continue;
    }
    if (!heading) continue; // chrome above the first tab (the tab strip) is the panel's own
    // A tab's content is one or more sections — or a component whose sections are inside it.
    const sections = el.tagName === "SECTION" ? [el] : [...el.querySelectorAll("section")];
    if (!sections.length) {
      const hit = keepAll || matchesTerms(el.textContent ?? "", terms);
      setHidden(el, !hit);
      if (hit) {
        filterInnerRows(el, keepAll ? [] : terms);
        anyInTab = true;
      }
      continue;
    }
    let anyHere = false;
    for (const s of sections) if (filterSection(s, terms, keepAll)) anyHere = true;
    if (el.tagName !== "SECTION") setHidden(el, !anyHere);
    if (anyHere) anyInTab = true;
  }
  close();
  return shownTabs;
}
