import type { OutlineNode } from "../render/PdfRenderer";

/**
 * Editing a PDF's bookmark tree (Feature_list.md §25-26, §1438-1462).
 *
 * §26 is blunt: "show pdf bookmarks and can edit bookmarks". Only the first half
 * existed — the panel read `/Outlines` and navigated, and nothing could add,
 * rename, move or delete one. ⚠ More to the point, **nothing wrote `/Outlines`
 * back**, so any editing built on top of a read-only model would have looked
 * like it worked and lost every change on save.
 *
 * The tree is `OutlineNode` — the same shape the renderer already produces — so
 * an unedited document needs no conversion and the panel keeps rendering exactly
 * what it did before.
 *
 * Every operation here is PURE and returns a new tree. A bookmark tree is small
 * (tens of nodes, occasionally hundreds), so rebuilding it costs nothing and
 * buys undo, structural sharing and tests that can't be fooled by mutation.
 */

/** A node's position: the index path from the root, e.g. `[2, 0]`. */
export type BookmarkPath = readonly number[];

export const newBookmark = (title: string, pageIndex: number | null): OutlineNode => ({
  title,
  pageIndex,
  bold: false,
  italic: false,
  children: [],
});

/** The node at `path`, or undefined if the path doesn't resolve. */
export function nodeAt(tree: readonly OutlineNode[], path: BookmarkPath): OutlineNode | undefined {
  let list = tree;
  let node: OutlineNode | undefined;
  for (const i of path) {
    node = list[i];
    if (!node) return undefined;
    list = node.children;
  }
  return node;
}

/** Rebuild `tree` with `fn` applied to the sibling list that holds `path`'s last index. */
function withSiblings(
  tree: readonly OutlineNode[],
  path: BookmarkPath,
  fn: (siblings: OutlineNode[], index: number) => OutlineNode[],
): OutlineNode[] {
  if (path.length === 0) return [...tree];
  const [head, ...rest] = path;
  if (rest.length === 0) return fn([...tree], head);
  const node = tree[head];
  if (!node) return [...tree];
  const next = [...tree];
  next[head] = { ...node, children: withSiblings(node.children, rest, fn) };
  return next;
}

/** Insert `node` at `path` — i.e. it becomes the `path`-th child of its parent. */
export function insertAt(tree: readonly OutlineNode[], path: BookmarkPath, node: OutlineNode): OutlineNode[] {
  if (path.length === 0) return [...tree, node];
  return withSiblings(tree, path, (siblings, index) => {
    siblings.splice(Math.max(0, Math.min(index, siblings.length)), 0, node);
    return siblings;
  });
}

/** Remove the node at `path`. Its children go with it — deleting a parent in a
 *  tree UI means deleting the branch, and promoting orphans would surprise. */
export function removeAt(tree: readonly OutlineNode[], path: BookmarkPath): OutlineNode[] {
  if (path.length === 0) return [...tree];
  return withSiblings(tree, path, (siblings, index) => {
    siblings.splice(index, 1);
    return siblings;
  });
}

/** Replace the node at `path` with `fn`'s result — rename, re-target, bold, … */
export function updateAt(
  tree: readonly OutlineNode[],
  path: BookmarkPath,
  fn: (node: OutlineNode) => OutlineNode,
): OutlineNode[] {
  if (path.length === 0) return [...tree];
  return withSiblings(tree, path, (siblings, index) => {
    const node = siblings[index];
    if (node) siblings[index] = fn(node);
    return siblings;
  });
}

/**
 * Move the node at `from` to `to`, where `to` is its position in the tree AFTER
 * the removal.
 *
 * ⚠ **A node cannot be moved into its own subtree.** Dragging a parent onto its
 * own child would detach the whole branch from the tree and lose it — silently,
 * because the node would still exist, just unreachable. Refused, returning the
 * tree unchanged.
 */
export function moveTo(tree: readonly OutlineNode[], from: BookmarkPath, to: BookmarkPath): OutlineNode[] {
  const node = nodeAt(tree, from);
  if (!node) return [...tree];
  if (isPrefix(from, to)) return [...tree];
  return insertAt(removeAt(tree, from), to, node);
}

/** Is `a` a prefix of `b` — i.e. does the path at `b` sit inside `a`'s subtree? */
export function isPrefix(a: BookmarkPath, b: BookmarkPath): boolean {
  if (a.length > b.length) return false;
  return a.every((v, i) => v === b[i]);
}

/** Flatten to visible rows for a list UI, carrying each node's path and depth. */
export function flattenTree(
  tree: readonly OutlineNode[],
  collapsed: ReadonlySet<string>,
  path: BookmarkPath = [],
  depth = 0,
): { node: OutlineNode; path: number[]; depth: number; key: string }[] {
  const rows: { node: OutlineNode; path: number[]; depth: number; key: string }[] = [];
  tree.forEach((node, i) => {
    const here = [...path, i];
    const key = here.join(".");
    rows.push({ node, path: here, depth, key });
    if (node.children.length && !collapsed.has(key)) {
      rows.push(...flattenTree(node.children, collapsed, here, depth + 1));
    }
  });
  return rows;
}

/** How many bookmarks the tree holds, at every level. */
export function countTree(tree: readonly OutlineNode[]): number {
  return tree.reduce((n, node) => n + 1 + countTree(node.children), 0);
}

/**
 * Remap every destination through a page-index mapping, dropping bookmarks whose
 * target page is gone.
 *
 * Needed because pages move: reorder, delete, extract and combine all renumber
 * them, and a bookmark pointing at a stale index navigates to the wrong drawing
 * — which is worse than one that has been removed, because it looks right.
 * A bookmark with no destination (a header) is kept: it never pointed anywhere.
 */
export function remapPages(
  tree: readonly OutlineNode[],
  map: (oldIndex: number) => number | null,
): OutlineNode[] {
  const out: OutlineNode[] = [];
  for (const node of tree) {
    const children = remapPages(node.children, map);
    if (node.pageIndex == null) {
      out.push({ ...node, children });
      continue;
    }
    const next = map(node.pageIndex);
    if (next == null) {
      // The page is gone. Its children may still target live pages, so they are
      // promoted rather than deleted with it.
      out.push(...children);
      continue;
    }
    out.push({ ...node, pageIndex: next, children });
  }
  return out;
}

/**
 * §1453 Save Collapse State — the two halves of moving collapse state between
 * the panel's flat key set and the tree the exporter bakes.
 *
 * ⚠⚠ **Both directions are required, and shipping only one is worse than
 * shipping neither.** Saving without reading means the state goes into the file
 * and the panel opens everything anyway, so the user sees their command do
 * nothing. Reading without saving means a Revu file's collapse state shows once
 * and is lost on the first save.
 *
 * ⚠ The key scheme is the panel's: dotted child indices from the root
 * (`"0"`, `"0.1"`, `"0.1.2"`). It is duplicated nowhere — the panel passes its
 * own keys in and gets its own keys back.
 */

/** Set `collapsed` on exactly the nodes named by `keys`, clearing it elsewhere. */
export function applyCollapseState(
  tree: readonly OutlineNode[],
  keys: ReadonlySet<string>,
  prefix = "",
): OutlineNode[] {
  return tree.map((node, i) => {
    const key = prefix ? `${prefix}.${i}` : String(i);
    const children = node.children.length ? applyCollapseState(node.children, keys, key) : [];
    // ⚠ A leaf is never collapsed: /Count is meaningless without children, and
    // recording it would round-trip a state the file cannot express.
    const collapsed = children.length > 0 && keys.has(key);
    const { collapsed: _was, ...rest } = node;
    // ⚠ Absent rather than `false` — every tree read before this field existed
    // has no flag, and writing one would churn them all for no behavioural gain.
    return { ...rest, ...(collapsed ? { collapsed: true } : {}), children };
  });
}

/** The panel keys of every node the tree records as collapsed. */
export function collapsedKeysOf(
  tree: readonly OutlineNode[],
  prefix = "",
  out: Set<string> = new Set(),
): Set<string> {
  tree.forEach((node, i) => {
    const key = prefix ? `${prefix}.${i}` : String(i);
    if (node.collapsed && node.children.length) out.add(key);
    if (node.children.length) collapsedKeysOf(node.children, key, out);
  });
  return out;
}
