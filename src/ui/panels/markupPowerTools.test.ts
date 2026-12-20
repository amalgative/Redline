import assert from "node:assert/strict";
import { test } from "node:test";
import { BUILTIN_MARKUP_VIEWS, sameArrangement, type ListArrangement } from "./markupViews";

test("BUILTIN_MARKUP_VIEWS includes Open Issues, Takeoff Quantities, and Unchecked presets", () => {
  const names = BUILTIN_MARKUP_VIEWS.map((v) => v.name);
  assert.ok(names.includes("Open Issues"));
  assert.ok(names.includes("Takeoff Quantities"));
  assert.ok(names.includes("Unchecked"));
  assert.ok(BUILTIN_MARKUP_VIEWS.every((v) => v.builtin === true));
});

test("sameArrangement treats optional filter flags backward-compatibly", () => {
  const a: ListArrangement = {
    colVis: {},
    colOrder: [],
    sortCol: "page",
    sortDir: 1,
    groupBy: null,
    search: "",
  };
  const b: ListArrangement = { ...a, uncheckedOnly: false, measurementsOnly: false, statusFilter: "" };
  assert.equal(sameArrangement(a, b), true);
  assert.equal(sameArrangement(a, { ...a, uncheckedOnly: true }), false);
  assert.equal(sameArrangement(a, { ...a, measurementsOnly: true }), false);
  assert.equal(sameArrangement(a, { ...a, statusFilter: "__open__" }), false);
});
