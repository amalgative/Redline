/**
 * Saved views of the Markups List (owner, 2026-10-03: more than a fixed number of saved views — asked which views, he chose **saved arrangements of the list: which columns,
 * sort, filter and grouping, that you can switch between**).
 *
 * A view is a NAME for an arrangement. Applying one copies it onto the live list; after that
 * the list is free to change, and the view does not follow until "Update" says so. Pure — the
 * panel supplies the live arrangement and the settings store keeps the views.
 */
export interface ListArrangement {
  /** Per-column visibility overrides, as the list keeps them (absent = the column's default). */
  colVis: Record<string, boolean>;
  colOrder: string[];
  sortCol: string | null;
  sortDir: 1 | -1;
  groupBy: string | null;
  /** The list's search text — its filter. */
  search: string;
}

export interface MarkupListView extends ListArrangement {
  id: string;
  name: string;
}

const sortedEntries = (r: Record<string, boolean>) => Object.entries(r).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/**
 * Do two arrangements show the same list?
 * ⚠ The sort DIRECTION only counts when something is sorted, and the search is compared
 * trimmed — neither difference is one a person could see.
 */
export function sameArrangement(a: ListArrangement, b: ListArrangement): boolean {
  return (
    JSON.stringify(sortedEntries(a.colVis)) === JSON.stringify(sortedEntries(b.colVis)) &&
    JSON.stringify(a.colOrder) === JSON.stringify(b.colOrder) &&
    a.sortCol === b.sortCol &&
    (a.sortCol === null || a.sortDir === b.sortDir) &&
    a.groupBy === b.groupBy &&
    a.search.trim() === b.search.trim()
  );
}

const copyOf = (a: ListArrangement): ListArrangement => ({
  colVis: { ...a.colVis },
  colOrder: [...a.colOrder],
  sortCol: a.sortCol,
  sortDir: a.sortCol === null ? 1 : a.sortDir,
  groupBy: a.groupBy,
  search: a.search.trim(),
});

/** A view's arrangement, detached from the view (so applying it can never edit it). */
export const arrangementOf = (v: MarkupListView): ListArrangement => copyOf(v);

/**
 * Save the live arrangement under `name`.
 * ⚠ A name that is already a view's name (whatever its case) REPLACES that view and keeps its
 * id — saving "Takeoff" twice is an update, never a second "Takeoff" nobody can tell apart.
 * Returns the list and the saved view's id; an empty name saves nothing.
 */
export function saveView(views: readonly MarkupListView[], live: ListArrangement, name: string, newId: string): { views: MarkupListView[]; id: string | null } {
  const n = name.trim();
  if (!n) return { views: [...views], id: null };
  const at = views.findIndex((v) => v.name.trim().toLowerCase() === n.toLowerCase());
  if (at >= 0) {
    const next = [...views];
    next[at] = { ...copyOf(live), id: views[at].id, name: n };
    return { views: next, id: views[at].id };
  }
  return { views: [...views, { ...copyOf(live), id: newId, name: n }], id: newId };
}

/** Overwrite the view `id` with the live arrangement, keeping its name. Unknown id → unchanged. */
export function updateView(views: readonly MarkupListView[], id: string, live: ListArrangement): MarkupListView[] {
  return views.map((v) => (v.id === id ? { ...copyOf(live), id: v.id, name: v.name } : v));
}

export function removeView(views: readonly MarkupListView[], id: string): MarkupListView[] {
  return views.filter((v) => v.id !== id);
}

/**
 * What the menu shows beside each view: `active` when the list is exactly that view,
 * `changed` when it is the view last applied but the list has moved on since.
 */
export function viewState(view: MarkupListView, activeId: string | null, live: ListArrangement): "active" | "changed" | "other" {
  if (view.id !== activeId) return "other";
  return sameArrangement(view, live) ? "active" : "changed";
}
