import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addChild,
  addSibling,
  allNodeIds,
  canMove,
  isEmptyStructure,
  moveNode,
  newNode,
  newStructure,
  removeNode,
  removeStructure,
  renameNode,
  setNodeDynamic,
  uniqueIds,
  updateStructure,
} from "./structureEdit.ts";
import { DEFAULT_STRUCTURE, pathToNode, type StructureNode } from "./structures.ts";

/**
 * Editing a structure tree (§1504-1532).
 *
 * ⚠ These are ID-addressed, not path-addressed like `bookmarks.ts`'s — see that
 * module's docstring for why. The tests that earn their place are the ones about
 * what an edit must NOT quietly do: re-parent on a reorder, promote orphans on a
 * delete, or mutate the tree it was handed.
 */

const n = (id: string, name = id, children: StructureNode[] = []): StructureNode => ({
  id, name, dynamic: false, children,
});

const tree = (): StructureNode[] => [
  n("a", "A", [n("a1", "A1"), n("a2", "A2")]),
  n("b", "B"),
];

const names = (ns: readonly StructureNode[]): string[] => ns.map((x) => x.name);

/* ── purity, because these run straight into settings ────────────────────── */

test("⚠⚠ every edit is PURE — the tree handed in is never mutated", () => {
  // They run from event handlers into `settings.update`. A mutation in place
  // would edit stored settings without going through the store: invisible to
  // undo and to every subscriber.
  for (const [what, fn] of [
    ["rename", (t: StructureNode[]) => renameNode(t, "a1", "X")],
    ["dynamic", (t: StructureNode[]) => setNodeDynamic(t, "a1", true)],
    ["addSibling", (t: StructureNode[]) => addSibling(t, "a1")],
    ["addChild", (t: StructureNode[]) => addChild(t, "a", newNode())],
    ["remove", (t: StructureNode[]) => removeNode(t, "a1")],
    ["move", (t: StructureNode[]) => moveNode(t, "a1", 1)],
  ] as const) {
    const t = tree();
    const before = JSON.stringify(t);
    fn(t);
    assert.equal(JSON.stringify(t), before, `${what} mutated its input`);
  }
});

/* ── add ─────────────────────────────────────────────────────────────────── */

test("§1524 Add puts the object at the SAME LEVEL, right after the selected one", () => {
  const out = addSibling(tree(), "a1", n("new", "NEW"));
  assert.deepEqual(names(out[0].children), ["A1", "NEW", "A2"]);
  assert.equal(out.length, 2, "the top level is unchanged");
});

test("⚠ Add with nothing selected goes to the TOP level", () => {
  // §1524: "If none are currently selected, the new object will be at the
  // top-most level."
  const out = addSibling(tree(), null, n("new", "NEW"));
  assert.deepEqual(names(out), ["A", "B", "NEW"]);
});

test("§1526 Add Child nests beneath the selected object", () => {
  const out = addChild(tree(), "b", n("new", "NEW"));
  assert.deepEqual(names(out[1].children), ["NEW"]);
});

test("⚠ adding to an id that is not there changes nothing", () => {
  assert.deepEqual(JSON.stringify(addChild(tree(), "nope")), JSON.stringify(tree()));
});

/* ── delete ──────────────────────────────────────────────────────────────── */

test("⚠⚠ deleting an object takes its CHILDREN with it", () => {
  // Promoting them to the parent would silently restructure the standard the
  // user authored — and a Structure is a naming standard before it is a tree.
  const out = removeNode(tree(), "a");
  assert.deepEqual(names(out), ["B"]);
  assert.equal(allNodeIds(out).includes("a1"), false, "A1 was not promoted");
});

test("deleting a leaf leaves its siblings in order", () => {
  const out = removeNode(tree(), "a1");
  assert.deepEqual(names(out[0].children), ["A2"]);
});

/* ── move ────────────────────────────────────────────────────────────────── */

test("moving swaps with the adjacent SIBLING", () => {
  assert.deepEqual(names(moveNode(tree(), "a1", 1)[0].children), ["A2", "A1"]);
  assert.deepEqual(names(moveNode(tree(), "b", -1)), ["B", "A"]);
});

test("⚠⚠ moving up from the FIRST position is a no-op, never a promotion", () => {
  // A reorder button that silently re-parents is how a structure loses its
  // shape — and the buttons say "up" and "down", not "outdent".
  const out = moveNode(tree(), "a1", -1);
  assert.deepEqual(names(out[0].children), ["A1", "A2"], "unchanged");
  assert.equal(out.length, 2, "and it did not surface to the top level");
  assert.deepEqual(names(moveNode(tree(), "a2", 1)[0].children), ["A1", "A2"], "…and down from the last");
});

test("canMove agrees with what moveNode will do", () => {
  // The buttons are enabled from `canMove`; a disagreement means a button that
  // looks live and does nothing.
  const t = tree();
  for (const [id, d] of [["a1", -1], ["a2", 1], ["a", -1], ["b", 1]] as const) {
    assert.equal(canMove(t, id, d), false, `canMove said ${id} ${d} was possible`);
    assert.equal(JSON.stringify(moveNode(t, id, d)), JSON.stringify(t), `${id} ${d} moved anyway`);
  }
  assert.equal(canMove(t, "a1", 1), true);
  assert.equal(canMove(t, "nope", 1), false, "an unknown id cannot move");
});

/* ── rename and dynamic ──────────────────────────────────────────────────── */

test("rename and Dynamic touch ONE node", () => {
  const renamed = renameNode(tree(), "a1", "Renamed");
  assert.deepEqual(names(renamed[0].children), ["Renamed", "A2"]);

  const dyn = setNodeDynamic(tree(), "a2", true);
  // ⚠ Index arithmetic, not `.at(-1)`: `tsconfig.test.json`'s lib predates it,
  // and `npm test`'s typecheck is the gate that says so.
  const leafOf = (id: string) => {
    const chain = pathToNode(dyn, id);
    return chain ? chain[chain.length - 1] : undefined;
  };
  assert.equal(leafOf("a2")?.dynamic, true);
  assert.equal(leafOf("a1")?.dynamic, false, "its sibling is untouched");
});

test("⚠ a new object is STATIC — §1518's default", () => {
  // The reverse silently renames a standard heading; a duplicate is visible.
  assert.equal(newNode().dynamic, false);
});

/* ── ids ─────────────────────────────────────────────────────────────────── */

test("⚠⚠ ids stay unique across a sequence of edits", () => {
  // Ids ADDRESS nodes. A duplicate makes one unreachable and the other editable
  // twice, and nothing else in the module would notice.
  let t = tree();
  for (let i = 0; i < 12; i++) {
    t = addSibling(t, "a1");
    t = addChild(t, "a");
    t = addSibling(t, null);
  }
  assert.equal(uniqueIds(t), true, `duplicate id among ${allNodeIds(t).length}`);
  assert.equal(uniqueIds(DEFAULT_STRUCTURE.nodes), true, "the built-in structure too");
});

test("⚠ uniqueIds actually detects a duplicate", () => {
  // Otherwise the guard above is a check that cannot fail (rule 4).
  assert.equal(uniqueIds([n("x"), n("x")]), false);
});

/* ── the structures list ─────────────────────────────────────────────────── */

test("updateStructure replaces one and leaves the rest alone", () => {
  const list = [newStructure("One"), newStructure("Two")];
  const out = updateStructure(list, list[1].id, (s) => ({ ...s, title: "Edited" }));
  assert.deepEqual(out.map((s) => s.title), ["One", "Edited"]);
  assert.equal(out[0], list[0], "the untouched one is the same object");
});

test("removeStructure removes exactly one", () => {
  const list = [newStructure("One"), newStructure("Two")];
  assert.deepEqual(removeStructure(list, list[0].id).map((s) => s.title), ["Two"]);
});

test("⚠ a new structure is EMPTY and says so", () => {
  // The state a user lands in the instant they press Add, and the one where
  // "is this broken?" is the natural question.
  assert.equal(isEmptyStructure(newStructure()), true);
  assert.equal(isEmptyStructure(DEFAULT_STRUCTURE), false);
});

test("⚠ two structures created in the same tick do not share an id", () => {
  // `Date.now()` alone would collide; the counter is what separates them.
  const a = newStructure();
  const b = newStructure();
  assert.notEqual(a.id, b.id);
});
