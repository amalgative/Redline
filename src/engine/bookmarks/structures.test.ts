import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_STRUCTURE,
  allTitles,
  bookmarksForNode,
  formatNumbered,
  mergeChain,
  nextDynamicName,
  pathToNode,
  splitTrailingNumber,
  type BookmarkStructure,
} from "./structures.ts";
import type { OutlineNode } from "../render/PdfRenderer.ts";

/**
 * Bookmark Structures (§1463-1551).
 *
 * ⚠⚠ The test that earns this file is the GAP case. "The next unused name" is
 * the obvious implementation and it is wrong — the spec says so in as many
 * words — and both answers agree on every document where nothing was deleted,
 * which is every example anyone writes casually.
 */

const bm = (title: string, pageIndex: number | null = 0, children: OutlineNode[] = []): OutlineNode => ({
  title, pageIndex, bold: false, italic: false, children,
});

/* ── the dynamic rule ────────────────────────────────────────────────────── */

test("⚠⚠ THE NEXT NAME IS HIGHEST + 1, NOT THE FIRST GAP", () => {
  /**
   * §1547 verbatim: *"if you have a dynamic object called G-000 and you have
   * already created G-000, G-001, and G-003, the next bookmark would
   * automatically be named G-004"* — and getting `G-002` is described as
   * something you must type by hand.
   */
  assert.equal(nextDynamicName("G-000", ["G-000", "G-001", "G-003"]), "G-004");
  assert.notEqual(nextDynamicName("G-000", ["G-000", "G-001", "G-003"]), "G-002");
});

test("⚠ the FIRST use keeps the object's own name", () => {
  // §1546: "unless this is the first time you are creating a bookmark using
  // this object in this PDF". Advancing to G-001 immediately would leave G-000
  // permanently unusable.
  assert.equal(nextDynamicName("G-000", []), "G-000");
  assert.equal(nextDynamicName("G-000", ["A-101", "Cover"]), "G-000", "unrelated names do not count");
});

test("⚠⚠ only names sharing the PREFIX advance the sequence", () => {
  // A-101 must have no bearing on G-000's numbering, or every discipline's
  // sheets would push each other along.
  assert.equal(nextDynamicName("G-000", ["G-000", "A-999"]), "G-001");
  assert.equal(nextDynamicName("A-100", ["G-005", "A-100"]), "A-101");
});

test("⚠ zero padding is preserved — the naming standard is the point", () => {
  assert.equal(nextDynamicName("G-000", ["G-000"]), "G-001");
  assert.equal(nextDynamicName("G-000", ["G-008"]), "G-009");
  assert.equal(nextDynamicName("G-000", ["G-099"]), "G-100");
});

test("⚠ a number that outgrows its padding widens rather than truncating", () => {
  // G-999 → G-1000, not G-000 or G-99.
  assert.equal(nextDynamicName("G-000", ["G-999"]), "G-1000");
});

test("⚠ the TRAILING number advances, not the first one in the name", () => {
  // `2024-A-001` must advance its sheet number, not its year.
  assert.equal(nextDynamicName("2024-A-001", ["2024-A-001"]), "2024-A-002");
  assert.equal(nextDynamicName("A-101-02", ["A-101-02"]), "A-101-03");
});

test("⚠ a dynamic name with NO number repeats rather than inventing one", () => {
  // A user marking a heading dynamic is a mistake; a duplicate is visible,
  // where "General Information1" would look like a feature.
  assert.equal(nextDynamicName("General Information", ["General Information"]), "General Information");
});

test("splitTrailingNumber and formatNumbered are inverses", () => {
  const s = splitTrailingNumber("G-007");
  assert.deepEqual(s, { prefix: "G-", digits: 7, width: 3 });
  assert.equal(formatNumbered(s.prefix, s.digits, s.width), "G-007");
  assert.equal(splitTrailingNumber("Cover"), null);
});

test("⚠⚠ §1522 and §1547 CONTRADICT each other — the disambiguating one wins", () => {
  /**
   * §1522: *"proceed to the next, **unused** name in the sequence"*, with the
   * example G-000 → G-001 → G-002.
   * §1547: *"adding one to the **highest** value created"*, with the example
   * G-000, G-001, G-003 → G-004.
   *
   * ⚠ Both sentences are in `Feature_list.md` right now. §1522's example is a
   * run with NO GAP, so it is satisfied by either rule and cannot choose
   * between them; §1547's was picked to distinguish them and says in as many
   * words that G-002 must be typed by hand. ⚠⚠ This test exists so a reader who
   * finds §1522 first cannot "fix" the module back to next-unused without a
   * red test explaining why it is not a fix.
   */
  // On §1522's own gapless example, the two rules agree — which is the point.
  assert.equal(nextDynamicName("G-000", ["G-000"]), "G-001");
  assert.equal(nextDynamicName("G-000", ["G-000", "G-001"]), "G-002");
  // On §1547's, they differ, and highest+1 is what the spec spells out.
  assert.equal(nextDynamicName("G-000", ["G-000", "G-001", "G-003"]), "G-004");
});

/* ── §1516 Leaf Color ────────────────────────────────────────────────────── */

test("§1516 the structure's leaf colour is applied to the created bookmark", () => {
  const r = bookmarksForNode({ ...struct, leafColor: "#c81e1e" }, "g", 3, []);
  assert.ok(r);
  assert.equal(r.chain.children[0].color, "#c81e1e");
});

test("⚠⚠ the colour goes on the LEAF ONLY — a branch is never repainted", () => {
  // `mergeChain` REUSES a branch that already exists, so colouring branches
  // would repaint a heading the user may have created by hand years earlier.
  // Colouring only what this add creates cannot touch anyone else's bookmark.
  const r = bookmarksForNode({ ...struct, leafColor: "#c81e1e" }, "g", 3, []);
  assert.ok(r);
  assert.equal(r.chain.color, undefined, "the branch was painted");
});

test("⚠ merging into an existing branch leaves that branch's colour alone", () => {
  // The end-to-end shape of the rule above: a user's own heading, then a
  // structure add underneath it.
  const mine: OutlineNode = { ...bm("General Information", null), color: "#0000ff" };
  const chain = bookmarksForNode({ ...struct, leafColor: "#c81e1e" }, "g", 1, [])!.chain;
  const out = mergeChain([mine], chain);
  assert.equal(out.length, 1, "it merged rather than duplicating");
  assert.equal(out[0].color, "#0000ff", "the user's own heading colour survived");
  assert.equal(out[0].children[0].color, "#c81e1e", "and the new leaf carries the structure's");
});

test("⚠⚠ the SHIPPED structure applies no colour — the panel's text wins", () => {
  /**
   * This app's chrome is dark (`--text: #e6e8ec` on a dark panel). The first
   * draft of this feature shipped `leafColor: "#1a1a1a"` in the pre-installed
   * structure, which was harmless only while nothing read the field — the
   * moment the panel rendered it, every bookmark it created would have been
   * near-black on a near-black background.
   *
   * ⚠ So the default is NO colour, and this asserts it on the built-in
   * structure and on a freshly created one, which are the two a user meets
   * without ever opening the colour control.
   */
  assert.equal(DEFAULT_STRUCTURE.leafColor, "", "the built-in structure paints");
  const leaf = DEFAULT_STRUCTURE.nodes[0].children[0];
  const r = bookmarksForNode(DEFAULT_STRUCTURE, leaf.id, 0, []);
  assert.equal(r?.chain.children[0].color, undefined, "…and its bookmarks come out coloured");
});

test("⚠ an empty leafColor leaves the bookmark with NO colour, not black", () => {
  // Absent means "the viewer's default". Writing an explicit black would be a
  // change of meaning for every bookmark made before this field existed.
  const r = bookmarksForNode({ ...struct, leafColor: "" }, "g", 0, []);
  assert.equal(r?.chain.children[0].color, undefined);
});

/* ── the tree is retained ────────────────────────────────────────────────── */

const struct: BookmarkStructure = {
  id: "s", title: "T", leafColor: "#000",
  nodes: [
    { id: "gen", name: "General Information", dynamic: false, children: [
      { id: "g", name: "G-000", dynamic: true, children: [] },
    ] },
  ],
};

test("⚠⚠ adding a child object creates its BRANCH too — the tree is retained", () => {
  // §1466. A loose G-000 at the root is not what the Structure describes, and
  // the branch is most of the value.
  const r = bookmarksForNode(struct, "g", 4, []);
  assert.ok(r);
  assert.equal(r.chain.title, "General Information");
  assert.equal(r.chain.children[0].title, "G-000");
});

test("⚠⚠ only the DEEPEST node carries the page — a heading jumps nowhere", () => {
  // A branch that jumped to a page would take the reader off the sheet they
  // asked for, and the branch is a heading, not a destination.
  const r = bookmarksForNode(struct, "g", 4, []);
  assert.ok(r);
  assert.equal(r.chain.pageIndex, null, "the branch is a heading");
  assert.equal(r.chain.children[0].pageIndex, 4, "the leaf goes to the page");
});

test("⚠ the leaf advances; the BRANCH never does", () => {
  // Advancing a branch would give "General Informatio1" beside the real one.
  const r = bookmarksForNode(struct, "g", 0, ["G-000", "G-001"]);
  assert.ok(r);
  assert.equal(r.leafTitle, "G-002");
  assert.equal(r.chain.title, "General Information", "the heading is untouched");
});

test("a STATIC object uses its exact name however many exist", () => {
  const s2: BookmarkStructure = {
    ...struct,
    nodes: [{ id: "c", name: "Cover Sheet", dynamic: false, children: [] }],
  };
  assert.equal(bookmarksForNode(s2, "c", 0, ["Cover Sheet"])?.leafTitle, "Cover Sheet");
});

test("an unknown node id yields nothing rather than a stray bookmark", () => {
  assert.equal(bookmarksForNode(struct, "nope", 0, []), null);
});

test("pathToNode returns the whole chain", () => {
  assert.deepEqual(pathToNode(struct.nodes, "g")?.map((n) => n.name), ["General Information", "G-000"]);
  assert.equal(pathToNode(struct.nodes, "missing"), null);
});

/* ── merging, so a branch is not duplicated ──────────────────────────────── */

test("⚠⚠ a second add REUSES the branch instead of making a second heading", () => {
  // Two "General Information" headings is exactly what a Structure exists to
  // prevent, and it is what a naive append produces.
  const first = bookmarksForNode(struct, "g", 1, [])!;
  let tree = mergeChain([], first.chain);
  const second = bookmarksForNode(struct, "g", 2, allTitles(tree))!;
  tree = mergeChain(tree, second.chain);

  assert.equal(tree.length, 1, "one heading, not two");
  assert.deepEqual(tree[0].children.map((c) => c.title), ["G-000", "G-001"]);
  assert.deepEqual(tree[0].children.map((c) => c.pageIndex), [1, 2]);
});

test("⚠ a branch is matched only when it is a HEADING, not a real bookmark", () => {
  // An existing bookmark that happens to share the name but points at a page is
  // somebody's actual bookmark; adopting children into it would move them.
  const tree = [bm("General Information", 7)];
  const chain = bookmarksForNode(struct, "g", 1, [])!.chain;
  const out = mergeChain(tree, chain);
  assert.equal(out.length, 2, "the page-bearing bookmark was left alone");
});

test("⚠ two leaves of the same name are both kept — dynamic naming is what separates them", () => {
  const out = mergeChain([bm("G-000", 1)], bm("G-000", 2));
  assert.equal(out.length, 2);
});

test("mergeChain does not mutate the tree it was given", () => {
  // It runs on render paths; a mutation would edit state in place.
  const tree = [bm("General Information", null, [bm("G-000", 1)])];
  const before = JSON.stringify(tree);
  mergeChain(tree, bookmarksForNode(struct, "g", 2, ["G-000"])!.chain);
  assert.equal(JSON.stringify(tree), before);
});

/* ── the pre-installed structure ─────────────────────────────────────────── */

test("⚠ the built-in structure is usable as shipped", () => {
  // §1471 says one comes pre-installed. A default nobody can apply is a
  // decoration, so this asserts it actually produces bookmarks.
  assert.ok(DEFAULT_STRUCTURE.nodes.length >= 3);
  const leaf = DEFAULT_STRUCTURE.nodes[0].children[0];
  const r = bookmarksForNode(DEFAULT_STRUCTURE, leaf.id, 0, []);
  assert.ok(r, "its first leaf resolves");
  assert.equal(r.leafTitle, leaf.name);
});

test("⚠ every id in the built-in structure is unique", () => {
  // Ids address nodes; a duplicate would make one of them unreachable and the
  // other addable twice.
  const ids: string[] = [];
  const walk = (ns: typeof DEFAULT_STRUCTURE.nodes) => {
    for (const n of ns) { ids.push(n.id); walk(n.children); }
  };
  walk(DEFAULT_STRUCTURE.nodes);
  assert.equal(new Set(ids).size, ids.length, `duplicate id in ${ids.join(",")}`);
});

test("⚠ every LEAF of the built-in structure is dynamic, and every branch is not", () => {
  // The standard it encodes: headings are fixed, sheet numbers advance.
  const walk = (ns: typeof DEFAULT_STRUCTURE.nodes) => {
    for (const n of ns) {
      if (n.children.length) {
        assert.equal(n.dynamic, false, `branch "${n.name}" is dynamic`);
        walk(n.children);
      } else {
        assert.equal(n.dynamic, true, `leaf "${n.name}" is static`);
      }
    }
  };
  walk(DEFAULT_STRUCTURE.nodes);
});

test("allTitles flattens the whole tree", () => {
  assert.deepEqual(
    allTitles([bm("A", null, [bm("B", 1), bm("C", 2, [bm("D", 3)])])]),
    ["A", "B", "C", "D"],
  );
});
