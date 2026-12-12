import { test } from "node:test";
import assert from "node:assert/strict";
import { arrangementOf, removeView, sameArrangement, saveView, updateView, viewState, type ListArrangement } from "./markupViews.ts";
import { parseSettings } from "../../engine/settings/schema.ts";

/** Saved views of the Markups List — the decisions. The menu itself is `probe-markupviews.mjs`. */

const plain: ListArrangement = { colVis: {}, colOrder: [], sortCol: null, sortDir: 1, groupBy: null, search: "" };
const takeoff: ListArrangement = { colVis: { length: true, author: false }, colOrder: ["label", "length"], sortCol: "length", sortDir: -1, groupBy: "label", search: " door " };

test("⛔ a saved view holds columns, order, sort, grouping and the search — and applying it gives them back", () => {
  const { views, id } = saveView([], takeoff, "  Takeoff ", "v1");
  assert.equal(id, "v1");
  assert.equal(views[0].name, "Takeoff");
  assert.deepEqual(arrangementOf(views[0]), { ...takeoff, search: "door" });
  assert.ok(sameArrangement(arrangementOf(views[0]), takeoff));
});

test("⚠ a view is a COPY — changing the list afterwards does not change the view", () => {
  const live = { ...takeoff, colVis: { ...takeoff.colVis }, colOrder: [...takeoff.colOrder] };
  const { views } = saveView([], live, "Takeoff", "v1");
  live.colVis.length = false;
  live.colOrder.push("page");
  assert.equal(views[0].colVis.length, true, "the view shares the list's visibility map");
  assert.deepEqual(views[0].colOrder, ["label", "length"], "the view shares the list's column order");
  const out = arrangementOf(views[0]);
  out.colOrder.push("x");
  assert.deepEqual(views[0].colOrder, ["label", "length"], "applying a view handed out its own arrays");
});

test("⚠⚠ saving under a name that exists REPLACES that view (any case) and keeps its id — never a second one", () => {
  const first = saveView([], plain, "Takeoff", "v1").views;
  const again = saveView(first, takeoff, "takeoff", "v2");
  assert.equal(again.views.length, 1);
  assert.equal(again.id, "v1", "the replaced view lost its id — whatever pointed at it now points at nothing");
  assert.equal(again.views[0].groupBy, "label");
  assert.equal(again.views[0].name, "takeoff", "the name is the one just typed");
  assert.equal(saveView(first, takeoff, "Review", "v2").views.length, 2);
});

test("an empty name saves nothing", () => {
  const r = saveView([], takeoff, "   ", "v1");
  assert.deepEqual(r, { views: [], id: null });
});

test("Update overwrites one view and keeps its name; Delete removes one and only one", () => {
  const two = saveView(saveView([], plain, "A", "a").views, plain, "B", "b").views;
  const upd = updateView(two, "b", takeoff);
  assert.equal(upd[1].name, "B");
  assert.equal(upd[1].sortCol, "length");
  assert.deepEqual(upd[0], two[0], "another view changed");
  assert.deepEqual(updateView(two, "nope", takeoff), two);
  assert.deepEqual(removeView(two, "a").map((v) => v.id), ["b"]);
});

test("⚠ the menu's mark: active when the list IS the view, changed when it has moved on, other otherwise", () => {
  const { views } = saveView([], takeoff, "Takeoff", "v1");
  assert.equal(viewState(views[0], "v1", takeoff), "active");
  assert.equal(viewState(views[0], "v1", { ...takeoff, groupBy: null }), "changed");
  assert.equal(viewState(views[0], null, takeoff), "other", "a view nobody applied is marked active because it happens to match");
});

test("two arrangements a person could not tell apart are the same", () => {
  assert.ok(sameArrangement({ ...plain, sortDir: -1 }, plain), "a direction with nothing sorted counted");
  assert.ok(sameArrangement({ ...plain, colVis: { a: true, b: false } }, { ...plain, colVis: { b: false, a: true } }), "key order counted");
  assert.ok(sameArrangement({ ...plain, search: "x " }, { ...plain, search: "x" }));
  assert.ok(!sameArrangement({ ...takeoff, sortDir: 1 }, takeoff));
  assert.ok(!sameArrangement({ ...plain, colOrder: ["a", "b"] }, { ...plain, colOrder: ["b", "a"] }));
  assert.ok(!sameArrangement({ ...plain, colVis: { a: true } }, plain));
  // ⚠ Added after a mutant that ignored the search SURVIVED: nothing compared two different searches.
  assert.ok(!sameArrangement({ ...plain, search: "door" }, plain), "a different search was called the same list");
  assert.ok(!sameArrangement({ ...plain, groupBy: "page" }, plain));
});

test("settings: views survive a round trip, a damaged one is dropped alone, and old settings have none", () => {
  const old = parseSettings({});
  assert.deepEqual(old.markupListViews, []);
  assert.equal(old.markupListActiveView, null);
  const { views } = saveView([], takeoff, "Takeoff", "v1");
  const back = parseSettings({ markupListViews: [...views, { id: 7 }, { id: "v2", name: "Bare" }], markupListActiveView: "v1" });
  assert.equal(back.markupListViews.length, 2, "the damaged view took the good ones with it, or survived");
  assert.deepEqual(back.markupListViews[0], views[0]);
  assert.deepEqual(back.markupListViews[1], { id: "v2", name: "Bare", colVis: {}, colOrder: [], sortCol: null, sortDir: 1, groupBy: null, search: "" });
  assert.equal(back.markupListActiveView, "v1");
});
