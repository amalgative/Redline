/**
 * Group by, in the Markups List (owner, 2026-10-03). Pure: the panel supplies each row's key.
 *
 * - Rows with the same key are one group; a group keeps its rows in the order they came, which
 *   is the list's own sort — grouping never re-sorts inside a group.
 * - Groups are ordered by key, numbers as numbers ("Page 2" before "Page 10"), ignoring case.
 * - ⚠ The BLANK group is LAST, whatever the others are: "everything I have not labelled yet"
 *   is the remainder, not the first thing to read.
 * - ⚠ Keys are compared EXACTLY after trimming. "Door" and "door" are two groups — merging
 *   them would hide a typo the person can otherwise see and fix.
 */
export interface RowGroup<T> {
  key: string;
  items: T[];
}

export function groupRows<T>(rows: readonly T[], keyOf: (row: T) => string): RowGroup<T>[] {
  const byKey = new Map<string, T[]>();
  for (const r of rows) {
    const k = normalKey(keyOf(r));
    const list = byKey.get(k);
    if (list) list.push(r);
    else byKey.set(k, [r]);
  }
  return [...byKey.entries()]
    .map(([key, items]) => ({ key, items }))
    .sort((a, b) => {
      if (!a.key !== !b.key) return a.key ? -1 : 1;
      return a.key.localeCompare(b.key, undefined, { numeric: true, sensitivity: "base" }) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    });
}

/** A cell's text as a group key: trimmed, and the list's "—" placeholder is blank. */
export function normalKey(text: string): string {
  const t = text.trim();
  return t === "—" ? "" : t;
}

export type DisplayRow<T> = { kind: "group"; key: string; count: number; collapsed: boolean } | { kind: "row"; row: T; index: number };

/**
 * The list as drawn: a heading per group, then its rows unless the group is collapsed.
 * ⚠ `index` counts EVERY row in display order, collapsed ones included, so a row's number
 * does not change when a group above it is folded away.
 */
export function displayRows<T>(groups: readonly RowGroup<T>[], collapsed: ReadonlySet<string>): DisplayRow<T>[] {
  const out: DisplayRow<T>[] = [];
  let index = 0;
  for (const g of groups) {
    const isCollapsed = collapsed.has(g.key);
    out.push({ kind: "group", key: g.key, count: g.items.length, collapsed: isCollapsed });
    for (const row of g.items) {
      if (!isCollapsed) out.push({ kind: "row", row, index });
      index++;
    }
  }
  return out;
}
