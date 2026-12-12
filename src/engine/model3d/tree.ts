/**
 * **The BIM tree — ONE node shape, whatever produced it.**
 *
 * ## ⚠⚠⚠ THERE IS ONE TREE IN THIS PRODUCT. DO NOT BUILD A SECOND.
 *
 * `spec_hard.md` §H10.3 says the tree is *"driven by whatever we could actually
 * parse — IFC property sets **or** glTF extras"*, and that "or" is a statement
 * about SOURCES, not about trees. `cf50f2ae` shipped the Model view with its
 * tree fed from a glTF's node `extras`; `ifc.ts` feeds **the same tree** from an
 * IFC's spatial hierarchy. A second tree component for the second source would
 * give two panels' worth of behaviour for one concept — the failure mode
 * `SHARED_UI.md` exists to catch one repo away.
 *
 * ▶ So this file holds the shape and the flatten, and both readers produce it.
 * `Model3DPanel.tsx` renders `BimNode[]` and cannot tell which reader made them.
 *
 * ⚠ The interface is §H10.3's, verbatim, with two additions the panel needs and
 * the spec sketch did not have: `extraKeysDropped` (so a truncated property list
 * can SAY it is truncated rather than implying it is complete) and the optional
 * `ifcType`, which `gltf.ts` never sets and `ifc.ts` always does.
 */

/** One row of the Model view's tree. §H10.3's `BimNode`. */
export interface BimNode {
  /**
   * Stable within one file, and NAMESPACED by reader — `node:3` from a glTF,
   * `ifc:42` from an IFC.
   *
   * ⚠ The prefix is not decoration. The panel keys its selection off this
   * string, and a glTF node 3 and an IFC instance #3 are different things that
   * would otherwise collide the moment a document carried both.
   */
  id: string;
  /** What the row reads. Never empty — a reader that has no name invents one. */
  label: string;
  /**
   * The IFC entity type, when the source had one.
   *
   * ⚠ `undefined` for a glTF, whose nodes have no type at all. A glTF exported
   * FROM an IFC often carries `IfcType` in its `extras`, which lands in
   * {@link properties} like any other extra — that is a property the exporter
   * wrote, not a type this reader knows, and conflating the two would let a
   * tree claim schema knowledge it does not have.
   */
  ifcType?: string;
  children: BimNode[];
  /**
   * The property rows, already flattened to single values.
   *
   * ⚠ Rendering `[object Object]` in a tree would be worse than omitting the
   * key, so a non-scalar is counted in {@link extraKeysDropped} instead.
   */
  properties: Record<string, string | number | boolean>;
  /** How many of the source's values were not a single scalar and are not shown. */
  extraKeysDropped: number;
}

/**
 * Every node of a tree, depth-first — the flat list a panel renders.
 *
 * ⚠ A flat list with a depth, not nested `<ul>`s: the panel indents with
 * padding, which keeps one keyboard order and one selection model over an
 * arbitrarily deep hierarchy.
 */
export function flattenNodes(roots: readonly BimNode[], depth = 0): { node: BimNode; depth: number }[] {
  const out: { node: BimNode; depth: number }[] = [];
  for (const n of roots) {
    out.push({ node: n, depth });
    out.push(...flattenNodes(n.children, depth + 1));
  }
  return out;
}

/** How many nodes a tree holds, all levels. */
export function countNodes(roots: readonly BimNode[]): number {
  return roots.reduce((n, r) => n + 1 + countNodes(r.children), 0);
}
