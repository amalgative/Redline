import { test } from "node:test";
import assert from "node:assert/strict";
import {
  linksBrokenByRename,
  matchesFilter,
  nextPlaceName,
  parseDocLinks,
  placeByName,
  placeNameAvailable,
  placesByPage,
  type Hyperlink,
  type Place,
} from "./links.ts";

/**
 * Places and Hyperlinks, against Feature_list.md §1709-1740.
 *
 * The rule that shapes the whole model is §1725: *"Changing the target location
 * will not break existing links, but changing the name will."* A link joins to a
 * Place by NAME, which is the opposite of how everything else here is keyed
 * (stable ids). These tests pin that down, because "just use the id" would look
 * like an improvement and would quietly change the documented behaviour.
 */

const place = (id: string, name: string, page = 0, x = 100, y = 200): Place => ({ id, name, page, x, y });

const link = (id: string, placeName: string): Hyperlink => ({
  id, page: 0, x: 0, y: 0, width: 10, height: 10,
  action: { kind: "jumpPlace", place: placeName },
});

test("§1725 MOVING a Place does not break links — they join by name", () => {
  const p = place("p1", "Detail A");
  const links = [link("l1", "Detail A")];
  // Retarget: same name, different location.
  const moved: Place = { ...p, page: 4, x: 500, y: 600 };
  assert.deepEqual(linksBrokenByRename(links, p, moved.name), [], "no link breaks on a move");
  assert.equal(placeByName([moved], "Detail A")?.page, 4, "the link now resolves to the new location");
});

test("§1725 RENAMING a Place breaks the links pointing at it — and says which", () => {
  const p = place("p1", "Detail A");
  const links = [link("l1", "Detail A"), link("l2", "Detail B"), link("l3", "detail a")];
  const broken = linksBrokenByRename(links, p, "Detail Z");
  // Case-insensitive: "detail a" points at the same Place.
  assert.deepEqual(broken.map((l) => l.id).sort(), ["l1", "l3"]);
  assert.ok(!broken.some((l) => l.id === "l2"), "a link to a different Place is untouched");
});

test("place lookup is case-insensitive and tolerant of stray whitespace", () => {
  const places = [place("p1", "Detail A")];
  assert.equal(placeByName(places, "detail a")?.id, "p1");
  assert.equal(placeByName(places, "  Detail A  ")?.id, "p1");
  assert.equal(placeByName(places, "Detail B"), undefined);
  assert.equal(placeByName(places, undefined), undefined);
});

test("names must be unique — they are how links find a Place", () => {
  const places = [place("p1", "Detail A")];
  assert.equal(placeNameAvailable(places, "Detail B"), true);
  assert.equal(placeNameAvailable(places, "Detail A"), false);
  assert.equal(placeNameAvailable(places, "detail a"), false, "clash is case-insensitive");
  // Renaming a Place to its own name is allowed.
  assert.equal(placeNameAvailable(places, "Detail A", "p1"), true);
  assert.equal(placeNameAvailable(places, "   "), false, "a blank name is not a name");
});

test("the default name skips ones already taken", () => {
  assert.equal(nextPlaceName([]), "Place 1");
  assert.equal(nextPlaceName([place("a", "Place 1")]), "Place 2");
  assert.equal(nextPlaceName([place("a", "Place 1"), place("b", "Place 3")]), "Place 2");
});

test("§1717 Places group under their page, sorted by name", () => {
  const groups = placesByPage([
    place("c", "Zulu", 2), place("a", "Alpha", 0), place("b", "Bravo", 0),
  ]);
  assert.deepEqual(groups.map((g) => g.page), [0, 2], "pages ascend");
  assert.deepEqual(groups[0].places.map((p) => p.name), ["Alpha", "Bravo"], "names sort within a page");
});

test("§1727/§1740 the filter is a plain case-insensitive contains", () => {
  assert.equal(matchesFilter("Detail A", "detail"), true);
  assert.equal(matchesFilter("Detail A", "  "), true, "a blank filter matches everything");
  assert.equal(matchesFilter("Detail A", "zzz"), false);
});

test("links round-trip through the saved payload", () => {
  const raw = JSON.stringify({
    places: [place("p1", "Detail A", 3)],
    hyperlinks: [link("l1", "Detail A")],
  });
  const back = parseDocLinks(JSON.parse(raw));
  assert.ok(back);
  assert.equal(back.places.length, 1);
  assert.equal(back.places[0].page, 3);
  assert.equal(back.hyperlinks[0].action.place, "Detail A");
});

test("parseDocLinks discards entries it can't trust", () => {
  const back = parseDocLinks({
    places: [place("p1", "Good"), { id: "x" }, { name: "no page" }],
    hyperlinks: [link("l1", "Good"), { id: "y" }],
  });
  assert.equal(back?.places.length, 1, "only the well-formed Place");
  assert.equal(back?.hyperlinks.length, 1, "only the link with an action");
  assert.equal(parseDocLinks("nonsense"), null);
});
