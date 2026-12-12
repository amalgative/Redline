import type { OutlineNode } from "../render/PdfRenderer";
import { newBookmark } from "./bookmarks";

/**
 * Bookmark Structures (Feature_list.md §1463-1551, `docs/TODO.md` F5).
 *
 * A **Structure** is a predefined bookmark tree matching a naming standard —
 * "General Information" with `G-000` under it — that a user applies to a
 * drawing set instead of typing the same bookmarks into every document.
 * *"Bookmarks retain the tree structure when they are created"*, so adding the
 * `G-000` object creates `General Information ▸ G-000`, branch and all.
 *
 * ## ⚠⚠ The dynamic rule, and the answer the spec RULES OUT
 *
 * A **dynamic** object's numeric part advances when it is used again — and the
 * spec is unusually explicit about how:
 *
 * > *"Numeric values are automatically increased by adding one to the **highest
 * > value** created using the Structure object. For example, if you have a
 * > dynamic object called G-000 and you have already created "G-000", "G-001",
 * > and "G-003", the next bookmark would automatically be named **"G-004"**."*
 *
 * ⚠ **Not `G-002`.** "The next unused name" is the obvious implementation, it
 * is what most people would write, and it is wrong — the spec goes on to say
 * that getting `G-002` requires typing it by hand. Both answers look correct on
 * a document where nothing has been deleted, which is every test anyone writes
 * casually. `nextDynamicName` implements highest+1 and the tests pin the gap
 * case specifically.
 *
 * ⚠⚠ **THE SPEC CONTRADICTS ITSELF HERE — DO NOT "FIX" THIS FROM §1522.**
 * §1522 says a dynamic name proceeds *"to the next, **unused** name in the
 * sequence"*, which is the opposite rule. Its example — `G-000` then `G-001`,
 * `G-002` — is a run with no gaps, where BOTH rules give the same answer, so it
 * cannot tell them apart. §1547's example is chosen precisely to distinguish
 * them (`G-003` present ⇒ `G-004`, and it says `G-002` must be typed by hand).
 * **The disambiguating example wins.** A future reader who finds §1522 first
 * will think this module has a bug; it does not, and `structures.test.ts` pins
 * both sentences so the choice cannot be silently reversed.
 */

/** One object in a structure tree. */
export interface StructureNode {
  id: string;
  /** The literal name, e.g. `"G-000"` or `"General Information"`. */
  name: string;
  /**
   * Whether the numeric part advances on each use (§1518). Default STATIC —
   * the spec's default, and the safe one: a static object that should have been
   * dynamic makes a duplicate the user can see, while the reverse silently
   * renames a standard heading.
   */
  dynamic: boolean;
  children: StructureNode[];
}

export interface BookmarkStructure {
  id: string;
  title: string;
  /**
   * §1516 — *"the color that will be applied to bookmark names created using
   * the Structure."*
   *
   * ⚠⚠ **Applied to the LEAF ONLY, never to the branch.** The field is named
   * *Leaf* Color, and the mechanical reason is stronger than the name: a second
   * add REUSES an existing branch ({@link mergeChain}), so colouring branches
   * would repaint a heading the user may have created by hand long before any
   * Structure existed. Colouring only what this add actually creates can never
   * touch someone else's bookmark. Pinned in `structures.test.ts`.
   *
   * ⚠⚠ **Empty by default, and empty means "no colour" — not black.** This
   * app's chrome is dark (`--text: #e6e8ec` on a dark panel), so an explicit
   * dark default paints bookmark labels almost exactly the panel background.
   * The first draft of this feature shipped `#1a1a1a` here, which was harmless
   * only for as long as nothing read the field; the moment the panel rendered
   * it, every structure-created bookmark would have been invisible. ⚠ A colour
   * is opt-in, and `ManageStructuresDialog` gives it its own toggle because an
   * `<input type="color">` has no way to express "none".
   */
  leafColor: string;
  nodes: StructureNode[];
}

/**
 * Split a name into its leading text and its trailing NUMBER.
 *
 * ⚠ The trailing run of digits, not "any digits": `A-101-02` advances to
 * `A-101-03`, and `2024-A-001` advances its last field rather than the year.
 * ⚠ The digit COUNT is kept so `G-000` → `G-001` rather than `G-1` — zero
 * padding is the naming standard, which is the whole point of a Structure.
 */
export function splitTrailingNumber(
  name: string,
): { prefix: string; digits: number; width: number } | null {
  const m = /^(.*?)(\d+)$/.exec(name);
  if (!m) return null;
  return { prefix: m[1], digits: Number(m[2]), width: m[2].length };
}

/** Re-join a prefix and a number at the original zero-padded width. */
export const formatNumbered = (prefix: string, n: number, width: number): string =>
  `${prefix}${String(n).padStart(width, "0")}`;

/**
 * The name a dynamic object should produce next, given what already exists.
 *
 * ⚠⚠ **HIGHEST + 1, not the first gap.** See the file docstring: the spec names
 * `G-004` for `G-000, G-001, G-003` and says `G-002` needs typing by hand.
 *
 * ⚠ `existing` is matched on the PREFIX, so unrelated bookmarks do not push the
 * number along — `A-101` has no bearing on `G-000`'s sequence.
 *
 * ⚠ A name with no trailing number cannot advance, and returns unchanged: a
 * dynamic `"General Information"` is a user mistake, not a crash, and repeating
 * the name is visible where a silent `"General Information1"` would not be.
 */
export function nextDynamicName(pattern: string, existing: readonly string[]): string {
  const split = splitTrailingNumber(pattern);
  if (!split) return pattern;
  const { prefix, width } = split;

  let highest: number | null = null;
  for (const title of existing) {
    const t = splitTrailingNumber(title);
    if (!t || t.prefix !== prefix) continue;
    if (highest === null || t.digits > highest) highest = t.digits;
  }
  // Nothing of this prefix yet ⇒ the object's own name is the first one, which
  // is what the spec means by "unless this is the first time".
  if (highest === null) return pattern;
  return formatNumbered(prefix, highest + 1, Math.max(width, String(highest + 1).length));
}

/** Every title in an existing bookmark tree, flattened. */
export function allTitles(tree: readonly OutlineNode[]): string[] {
  const out: string[] = [];
  const walk = (nodes: readonly OutlineNode[]) => {
    for (const n of nodes) {
      out.push(n.title);
      if (n.children?.length) walk(n.children);
    }
  };
  walk(tree);
  return out;
}

/** The chain of nodes from a root down to `id`, or null if it is not there. */
export function pathToNode(
  nodes: readonly StructureNode[],
  id: string,
): StructureNode[] | null {
  for (const n of nodes) {
    if (n.id === id) return [n];
    const below = pathToNode(n.children, id);
    if (below) return [n, ...below];
  }
  return null;
}

/**
 * The bookmarks to create when a structure object is added.
 *
 * ⚠⚠ **The whole ancestor chain, because "bookmarks retain the tree
 * structure"** (§1466): adding `G-000` under `General Information` must produce
 * `General Information ▸ G-000`, not a loose `G-000` at the root. Only the
 * DEEPEST node gets the page — the branch above it is a heading, and a heading
 * that jumped somewhere would take the reader off the sheet they asked for.
 *
 * ⚠ Only the deepest node's name is made dynamic. A branch is a standard
 * heading; advancing it would produce `General Information ▸ …` beside
 * `General Informatio1`, which is nobody's naming standard.
 */
export function bookmarksForNode(
  structure: BookmarkStructure,
  nodeId: string,
  pageIndex: number,
  existingTitles: readonly string[],
): { chain: OutlineNode; leafTitle: string } | null {
  const path = pathToNode(structure.nodes, nodeId);
  if (!path || !path.length) return null;

  const leaf = path[path.length - 1];
  const leafTitle = leaf.dynamic ? nextDynamicName(leaf.name, existingTitles) : leaf.name;

  // Build from the leaf upwards so each parent owns the one below it.
  let node: OutlineNode = newBookmark(leafTitle, pageIndex);
  /**
   * §1516 Leaf Color — ⚠⚠ **the leaf, and nothing above it.** `mergeChain`
   * reuses a branch that already exists, so a coloured branch would repaint a
   * heading the user may have made by hand. Colouring only the node this add
   * actually creates cannot touch anyone else's bookmark.
   */
  if (structure.leafColor) node.color = structure.leafColor;
  for (let i = path.length - 2; i >= 0; i--) {
    const parent = newBookmark(path[i].name, null);
    parent.children = [node];
    node = parent;
  }
  return { chain: node, leafTitle };
}

/**
 * Merge a structure chain into an existing tree, reusing branches that match by
 * NAME instead of duplicating them.
 *
 * ⚠⚠ Without this, adding `G-000` then `G-001` produces **two** "General
 * Information" headings — which is exactly what a Structure exists to prevent.
 * ⚠ Matched on the branch's name at that level only; a heading repeated
 * deliberately at two different depths is left alone.
 */
export function mergeChain(tree: readonly OutlineNode[], chain: OutlineNode): OutlineNode[] {
  const out = tree.map((n) => ({ ...n, children: [...(n.children ?? [])] }));
  // A leaf chain (no children) is always appended: two bookmarks may legitimately
  // share a name, and dynamic naming is what keeps them apart when it matters.
  if (!chain.children?.length) return [...out, chain];

  const existing = out.find((n) => n.title === chain.title && n.pageIndex === null);
  if (!existing) return [...out, chain];
  existing.children = mergeChain(existing.children, chain.children[0]);
  return out;
}

/** The pre-installed Structure (§1471 — "app comes with a pre-installed one"). */
export const DEFAULT_STRUCTURE: BookmarkStructure = {
  id: "builtin-aec",
  title: "AEC drawing set",
  leafColor: "",
  nodes: [
    {
      id: "builtin-general",
      name: "General Information",
      dynamic: false,
      children: [{ id: "builtin-g", name: "G-000", dynamic: true, children: [] }],
    },
    {
      id: "builtin-arch",
      name: "Architectural",
      dynamic: false,
      children: [{ id: "builtin-a", name: "A-100", dynamic: true, children: [] }],
    },
    {
      id: "builtin-struct",
      name: "Structural",
      dynamic: false,
      children: [{ id: "builtin-s", name: "S-100", dynamic: true, children: [] }],
    },
    {
      id: "builtin-mep",
      name: "MEP",
      dynamic: false,
      children: [
        { id: "builtin-m", name: "M-100", dynamic: true, children: [] },
        { id: "builtin-e", name: "E-100", dynamic: true, children: [] },
        { id: "builtin-p", name: "P-100", dynamic: true, children: [] },
      ],
    },
  ],
};
