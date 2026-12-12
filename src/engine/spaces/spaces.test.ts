import { test } from "node:test";
import assert from "node:assert/strict";
import {
  actionAfterSpaceDelete,
  applySpaceDelete,
  markupsInSpace,
  nextSpaceName,
  parseDocSpaces,
  pointInPolygon,
  spaceBounds,
  spaceByName,
  spaceForMarkup,
  type Space,
} from "./spaces.ts";
import type { Markup } from "../scene/markup.ts";
import type { FlagAction, DocFlags } from "../flags/flags.ts";
import type { DocLinks } from "../links/links.ts";

/**
 * Spaces — Feature_list.md §137 ("visual rooms/zones for auto-tagging markups")
 * and §1630-1634.
 *
 * Two behaviours carry the feature and both are easy to get subtly wrong:
 * containment on a NON-rectangular room, and §1634's rule that deleting a Space
 * degrades dependent actions instead of breaking them.
 */

const space = (id: string, name: string, points: { x: number; y: number }[], page = 0): Space => ({
  id, name, page, points, color: "#2e9e4f",
});

/** A 100×100 square room. */
const SQUARE = space("s1", "Office", [
  { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 },
]);

/**
 * An L-shaped room. Its bounding box covers (0,0)-(100,100), but the top-right
 * quadrant is OUTSIDE the room — a box test would tag markups there wrongly.
 */
const L_SHAPE = space("s2", "Corridor", [
  { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 },
  { x: 50, y: 50 }, { x: 50, y: 100 }, { x: 0, y: 100 },
]);

const markup = (id: string, x: number, y: number, page = 0): Markup => ({
  id, page, layerId: null, type: "rectangle",
  x: x - 1, y: y - 1, width: 2, height: 2,
  strokeColor: "#ff3b30", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null, fillOpacity: 0.2, lineStyle: "solid",
  author: "dev", createdAt: 0, subject: "S",
} as Markup);

test("containment handles a concave room — a bounding box would not", () => {
  // Inside the L's lower arm, and inside its left arm.
  assert.equal(pointInPolygon({ x: 75, y: 25 }, L_SHAPE.points), true, "lower arm is inside");
  assert.equal(pointInPolygon({ x: 25, y: 75 }, L_SHAPE.points), true, "left arm is inside");
  // The notch: inside the BOUNDING BOX, outside the room.
  assert.equal(
    pointInPolygon({ x: 75, y: 75 }, L_SHAPE.points),
    false,
    "the notch is outside the room even though it's inside its bounds",
  );
  assert.equal(pointInPolygon({ x: 150, y: 50 }, L_SHAPE.points), false, "well outside");
});

test("§137 markups are tagged by the Space that contains them", () => {
  const spaces = [SQUARE];
  const inside = markup("m-in", 50, 50);
  const outside = markup("m-out", 200, 200);
  assert.equal(spaceForMarkup(spaces, inside)?.name, "Office");
  assert.equal(spaceForMarkup(spaces, outside), undefined);
  assert.deepEqual(markupsInSpace(spaces, [inside, outside], SQUARE).map((m) => m.id), ["m-in"]);
});

test("a Space only tags markups on its own page", () => {
  const spaces = [SQUARE];
  const otherPage = markup("m-p2", 50, 50, 2);
  assert.equal(spaceForMarkup(spaces, otherPage), undefined, "same coordinates, different sheet");
});

test("where Spaces overlap, the most recently drawn one wins", () => {
  const outer = space("a", "Floor", [
    { x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 },
  ]);
  const inner = space("b", "Store", [
    { x: 50, y: 50 }, { x: 100, y: 50 }, { x: 100, y: 100 }, { x: 50, y: 100 },
  ]);
  // Drawn later = more specific, same rule overlapping calibration regions use.
  assert.equal(spaceForMarkup([outer, inner], markup("m", 75, 75))?.name, "Store");
});

test("§1634 deleting a Space converts its actions to a Snapshot View of its area", () => {
  const action: FlagAction = { kind: "jumpSpace", space: "Office" };
  const next = actionAfterSpaceDelete(action, SQUARE);
  assert.equal(next.kind, "snapshot", "degrades rather than breaking");
  assert.equal(next.page, 0);
  assert.deepEqual(next.rect, spaceBounds(SQUARE), "snapshot covers the area the Space occupied");
});

test("§1634 leaves other actions alone", () => {
  const other: FlagAction = { kind: "jumpSpace", space: "Somewhere else" };
  assert.equal(actionAfterSpaceDelete(other, SQUARE), other, "different Space, untouched");
  const page: FlagAction = { kind: "jumpPage", page: 3 };
  assert.equal(actionAfterSpaceDelete(page, SQUARE), page, "not a Space action at all");
});

test("Space lookup by name is case-insensitive", () => {
  assert.equal(spaceByName([SQUARE], "office")?.id, "s1");
  assert.equal(spaceByName([SQUARE], "  Office "), SQUARE);
  assert.equal(spaceByName([SQUARE], "Nope"), undefined);
});

test("default names skip ones already used", () => {
  assert.equal(nextSpaceName([]), "Space 1");
  assert.equal(nextSpaceName([space("a", "Space 1", SQUARE.points)]), "Space 2");
});

test("Spaces round-trip through the payload, and junk is discarded", () => {
  const back = parseDocSpaces({ spaces: [SQUARE, { id: "x", name: "no points" }] });
  assert.equal(back?.spaces.length, 1, "a Space needs at least 3 points to be a region");
  assert.equal(back?.spaces[0].name, "Office");
  assert.equal(parseDocSpaces({ nope: true }), null);
});

/* ─────────────────────────────────────────────────────────────────────────
 * §1634 across every owner of an action — extracted from SpacesPanel so the
 * conductor's `space.delete` cannot ship without it.
 * ───────────────────────────────────────────────────────────────────────── */

const sp = (over: Partial<Space> = {}): Space => ({
  id: "s1",
  name: "Ward 3",
  page: 0,
  points: [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ],
  color: "#2e9e4f",
  ...over,
});

const flagsWith = (...actions: FlagAction[]): DocFlags => ({
  unlinked: actions.map((action, i) => ({ id: `f${i}`, title: `F${i}`, page: 0, color: "#000", action })),
  linkedStyle: {},
  order: [],
});

const linksWith = (...actions: FlagAction[]): DocLinks => ({
  places: [],
  hyperlinks: actions.map((action, i) => ({
    id: `h${i}`, page: 0, x: 0, y: 0, width: 10, height: 10, action,
  })),
});

test("⚠ applySpaceDelete converts flag AND hyperlink actions, not just flags", () => {
  // The panel did both; an engine function that did only flags would look
  // right in every flag test and leave every hyperlink jumping nowhere.
  const s = sp();
  const r = applySpaceDelete(
    s,
    flagsWith({ kind: "jumpSpace", space: "Ward 3" }),
    linksWith({ kind: "jumpSpace", space: "Ward 3" }),
  );
  assert.equal(r.converted, 2, "one flag and one hyperlink");
  assert.equal(r.flags.unlinked[0].action.kind, "snapshot");
  assert.equal(r.links.hyperlinks[0].action.kind, "snapshot");
});

test("§1634 the replacement is a Snapshot View OF THE AREA the Space occupied", () => {
  const s = sp();
  const r = applySpaceDelete(s, flagsWith({ kind: "jumpSpace", space: "Ward 3" }), linksWith());
  const a = r.flags.unlinked[0].action;
  assert.equal(a.kind, "snapshot");
  assert.equal(a.page, 0);
  assert.deepEqual(a.rect, spaceBounds(s));
});

test("actions pointing at a DIFFERENT space are left completely alone", () => {
  const r = applySpaceDelete(
    sp(),
    flagsWith({ kind: "jumpSpace", space: "Corridor" }),
    linksWith({ kind: "jumpSpace", space: "Corridor" }),
  );
  assert.equal(r.converted, 0);
  assert.equal(r.flags.unlinked[0].action.kind, "jumpSpace");
  assert.equal(r.links.hyperlinks[0].action.kind, "jumpSpace");
});

test("⚠ with nothing to convert the ORIGINAL objects come back, so no spurious re-render", () => {
  const flags = flagsWith({ kind: "jumpPage", page: 2 });
  const links = linksWith({ kind: "jumpPage", page: 2 });
  const r = applySpaceDelete(sp(), flags, links);
  assert.equal(r.converted, 0);
  assert.equal(r.flags, flags, "identity preserved when nothing changed");
  assert.equal(r.links, links);
});

test("name matching is case- and whitespace-insensitive, like the rest of the Space lookups", () => {
  const r = applySpaceDelete(
    sp({ name: "Ward 3" }),
    flagsWith({ kind: "jumpSpace", space: "  ward 3 " }),
    linksWith(),
  );
  assert.equal(r.converted, 1);
});

test("⚠ converted counts EVERY affected action, which is what the user gets told", () => {
  const r = applySpaceDelete(
    sp(),
    flagsWith(
      { kind: "jumpSpace", space: "Ward 3" },
      { kind: "jumpSpace", space: "Ward 3" },
      { kind: "jumpPage", page: 1 },
    ),
    linksWith({ kind: "jumpSpace", space: "Ward 3" }),
  );
  assert.equal(r.converted, 3);
});
