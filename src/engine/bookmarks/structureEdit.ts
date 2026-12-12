import type { BookmarkStructure, StructureNode } from "./structures";

/**
 * Editing a Bookmark Structure's tree (Feature_list.md §1504-1532 — the Edit
 * Structure dialog: Add, Add Child, Modify, Dynamic, up / down / delete).
 *
 * ## ⚠ Why these are not `bookmarks.ts`'s tree operations
 *
 * That file already has `insertAt` / `removeAt` / `updateAt` / `moveTo`, and
 * they look like these. They are **path-addressed** (`BookmarkPath`, a
 * `number[]`) over `OutlineNode`, because the bookmarks tree is virtualised and
 * a row's identity there IS its position.
 *
 * A structure row carries a stable `id` — the menu, the tree and
 * `bookmarksForNode` all address nodes by it — and a path would have to be
 * recomputed after every insert and move, which is precisely the class of bug
 * that made the page SELECTION hold ids rather than indices. ⚠ So this is a
 * different addressing scheme for a different tree, not a second copy of the
 * same one; if these two ever need to merge, the generic shape is
 * `{ children: T[] }` and both callers keep their own addressing on top.
 *
 * ⚠⚠ Every function here is PURE and returns a new tree. They run from React
 * event handlers straight into `settings.update`, and a mutation in place would
 * edit stored settings without going through the store — invisible to undo and
 * to every subscriber.
 */

let seq = 0;
/** ⚠ Not `crypto.randomUUID` — these appear in tests and in exported files, and
 *  a readable id makes a diff of a structure legible. Uniqueness within a tree
 *  is all that is required, and {@link uniqueIds} is what pins it. */
export const newNodeId = (): string => `sn-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export const newNode = (name = "New object"): StructureNode => ({
  id: newNodeId(),
  name,
  // ⚠ STATIC by default, as §1518 says. A static object that should have been
  // dynamic makes a duplicate the user can see; the reverse silently renames a
  // standard heading.
  dynamic: false,
  children: [],
});

/** Depth-first map that rebuilds only the branches it touches. */
function mapTree(
  nodes: readonly StructureNode[],
  fn: (n: StructureNode) => StructureNode,
): StructureNode[] {
  return nodes.map((n) => fn({ ...n, children: mapTree(n.children, fn) }));
}

/** Rename an object (§1528 Modify). */
export const renameNode = (
  nodes: readonly StructureNode[],
  id: string,
  name: string,
): StructureNode[] => mapTree(nodes, (n) => (n.id === id ? { ...n, name } : n));

/** Toggle §1518 Dynamic on one object. */
export const setNodeDynamic = (
  nodes: readonly StructureNode[],
  id: string,
  dynamic: boolean,
): StructureNode[] => mapTree(nodes, (n) => (n.id === id ? { ...n, dynamic } : n));

/**
 * §1524 **Add** — a new object at the SAME LEVEL as `afterId`, immediately
 * after it. With no id (nothing selected) it goes at the top level, at the end.
 */
export function addSibling(
  nodes: readonly StructureNode[],
  afterId: string | null,
  node: StructureNode = newNode(),
): StructureNode[] {
  if (!afterId) return [...nodes, node];
  const i = nodes.findIndex((n) => n.id === afterId);
  if (i >= 0) return [...nodes.slice(0, i + 1), node, ...nodes.slice(i + 1)];
  return nodes.map((n) => ({ ...n, children: addSibling(n.children, afterId, node) }));
}

/** §1526 **Add Child** — a new object beneath `parentId`. */
export function addChild(
  nodes: readonly StructureNode[],
  parentId: string,
  node: StructureNode = newNode(),
): StructureNode[] {
  return nodes.map((n) =>
    n.id === parentId
      ? { ...n, children: [...n.children, node] }
      : { ...n, children: addChild(n.children, parentId, node) },
  );
}

/**
 * Delete an object.
 *
 * ⚠⚠ **Its children go with it.** The alternative — promoting them to the
 * parent — silently restructures the standard the user authored, and a
 * structure is a naming standard before it is a tree. The dialog is where a
 * warning belongs, not here.
 */
export function removeNode(nodes: readonly StructureNode[], id: string): StructureNode[] {
  return nodes
    .filter((n) => n.id !== id)
    .map((n) => ({ ...n, children: removeNode(n.children, id) }));
}

/**
 * Move an object up or down **among its own siblings** (§1532).
 *
 * ⚠ It never changes level. Up from the first position is a no-op rather than a
 * promotion to the parent's level: a reorder button that silently re-parents is
 * how a structure loses its shape, and the buttons say "up" and "down".
 */
export function moveNode(
  nodes: readonly StructureNode[],
  id: string,
  delta: -1 | 1,
): StructureNode[] {
  const i = nodes.findIndex((n) => n.id === id);
  if (i >= 0) {
    const j = i + delta;
    if (j < 0 || j >= nodes.length) return [...nodes];
    const out = [...nodes];
    [out[i], out[j]] = [out[j], out[i]];
    return out;
  }
  return nodes.map((n) => ({ ...n, children: moveNode(n.children, id, delta) }));
}

/** Whether an object can move that way — for enabling the buttons. */
export function canMove(nodes: readonly StructureNode[], id: string, delta: -1 | 1): boolean {
  const i = nodes.findIndex((n) => n.id === id);
  if (i >= 0) return i + delta >= 0 && i + delta < nodes.length;
  return nodes.some((n) => canMove(n.children, id, delta));
}

/** Every id in a tree — {@link uniqueIds}' input, and a reachability check. */
export function allNodeIds(nodes: readonly StructureNode[]): string[] {
  const out: string[] = [];
  const walk = (ns: readonly StructureNode[]) => {
    for (const n of ns) {
      out.push(n.id);
      walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

/**
 * ⚠⚠ Ids ADDRESS nodes here. A duplicate makes one of them unreachable and the
 * other editable twice, and nothing else in this module would notice.
 */
export const uniqueIds = (nodes: readonly StructureNode[]): boolean => {
  const ids = allNodeIds(nodes);
  return new Set(ids).size === ids.length;
};

/* ── the structures list itself (§1477 Manage Structures) ─────────────────── */

export const newStructure = (title = "New structure"): BookmarkStructure => ({
  id: newNodeId(),
  title,
  leafColor: "",
  nodes: [],
});

/** Replace one structure in the list, leaving the rest untouched. */
export const updateStructure = (
  list: readonly BookmarkStructure[],
  id: string,
  fn: (s: BookmarkStructure) => BookmarkStructure,
): BookmarkStructure[] => list.map((s) => (s.id === id ? fn(s) : s));

export const removeStructure = (
  list: readonly BookmarkStructure[],
  id: string,
): BookmarkStructure[] => list.filter((s) => s.id !== id);

/**
 * A structure with no objects at all.
 *
 * ⚠ Offered to the UI so an empty structure can say so rather than rendering an
 * empty box — the state a user lands in the moment they press Add, and the one
 * where "is this broken?" is the natural question.
 */
export const isEmptyStructure = (s: BookmarkStructure): boolean => s.nodes.length === 0;
