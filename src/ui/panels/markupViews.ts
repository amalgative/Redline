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
  /** Optional quick filters for built-in or saved views. */
  statusFilter?: string;
  uncheckedOnly?: boolean;
  measurementsOnly?: boolean;
  /** Optional explicit per-column widths (in px). */
  colWidths?: Record<string, number>;
}

export interface MarkupListView extends ListArrangement {
  id: string;
  name: string;
  builtin?: boolean;
}

/** Built-in read-only views offered in the Markups List Views menu. */
export const BUILTIN_MARKUP_VIEWS: readonly MarkupListView[] = [
  {
    id: "builtin:open-issues",
    name: "Open Issues",
    builtin: true,
    colVis: {},
    colOrder: [],
    sortCol: "page",
    sortDir: 1,
    groupBy: "status",
    search: "",
    statusFilter: "__open__",
  },
  {
    id: "builtin:takeoff",
    name: "Takeoff Quantities",
    builtin: true,
    colVis: { costCode: true },
    colOrder: [],
    sortCol: "subject",
    sortDir: 1,
    groupBy: "subject",
    search: "",
    measurementsOnly: true,
  },
  {
    id: "builtin:unchecked",
    name: "Unchecked",
    builtin: true,
    colVis: {},
    colOrder: [],
    sortCol: "page",
    sortDir: 1,
    groupBy: "page",
    search: "",
    uncheckedOnly: true,
  },
  {
    id: "builtin:by-page",
    name: "By Page",
    builtin: true,
    colVis: {},
    colOrder: [],
    sortCol: "page",
    sortDir: 1,
    groupBy: "page",
    search: "",
  },
  {
    id: "builtin:by-author",
    name: "By Author",
    builtin: true,
    colVis: {},
    colOrder: [],
    sortCol: "author",
    sortDir: 1,
    groupBy: "author",
    search: "",
  },
];

const sortedEntries = (r: Record<string, boolean | number>) => Object.entries(r).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/**
 * Do two arrangements show the same list?
 * ⚠ The sort DIRECTION only counts when something is sorted, and the search is compared
 * trimmed — neither difference is one a person could see.
 */
export function sameArrangement(a: ListArrangement, b: ListArrangement): boolean {
  const aw = a.colWidths && Object.keys(a.colWidths).length > 0 ? sortedEntries(a.colWidths) : [];
  const bw = b.colWidths && Object.keys(b.colWidths).length > 0 ? sortedEntries(b.colWidths) : [];
  return (
    JSON.stringify(sortedEntries(a.colVis)) === JSON.stringify(sortedEntries(b.colVis)) &&
    JSON.stringify(a.colOrder) === JSON.stringify(b.colOrder) &&
    JSON.stringify(aw) === JSON.stringify(bw) &&
    a.sortCol === b.sortCol &&
    (a.sortCol === null || a.sortDir === b.sortDir) &&
    a.groupBy === b.groupBy &&
    a.search.trim() === b.search.trim() &&
    (a.statusFilter ?? "") === (b.statusFilter ?? "") &&
    Boolean(a.uncheckedOnly) === Boolean(b.uncheckedOnly) &&
    Boolean(a.measurementsOnly) === Boolean(b.measurementsOnly)
  );
}

const copyOf = (a: ListArrangement): ListArrangement => ({
  colVis: { ...a.colVis },
  colOrder: [...a.colOrder],
  sortCol: a.sortCol,
  sortDir: a.sortCol === null ? 1 : a.sortDir,
  groupBy: a.groupBy,
  search: a.search.trim(),
  ...(a.statusFilter ? { statusFilter: a.statusFilter } : {}),
  ...(a.uncheckedOnly ? { uncheckedOnly: true } : {}),
  ...(a.measurementsOnly ? { measurementsOnly: true } : {}),
  ...(a.colWidths && Object.keys(a.colWidths).length > 0 ? { colWidths: { ...a.colWidths } } : {}),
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

export function renameView(views: readonly MarkupListView[], id: string, name: string): MarkupListView[] {
  const n = name.trim();
  if (!n) return [...views];
  return views.map((v) => (v.id === id ? { ...v, name: n } : v));
}

/**
 * What the menu shows beside each view: `active` when the list is exactly that view,
 * `changed` when it is the view last applied but the list has moved on since.
 */
export function viewState(view: MarkupListView, activeId: string | null, live: ListArrangement): "active" | "changed" | "other" {
  if (view.id !== activeId) return "other";
  return sameArrangement(view, live) ? "active" : "changed";
}
