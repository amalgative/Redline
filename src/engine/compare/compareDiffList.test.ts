import test from "node:test";
import assert from "node:assert/strict";
import { collectCompareDiffs, compareKindOf } from "./compareDiffList.ts";
import { COMPARE_SUBJECT } from "./compareMarkups.ts";
import type { Markup } from "../scene/markup.ts";

test("compareKindOf and collectCompareDiffs classify, count, filter, and sort compare clouds", () => {
  const markups = [
    {
      id: "other",
      type: "rectangle",
      page: 0,
      subject: "Box",
      author: "A",
      createdAt: 1,
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      stroke: "#f00",
      strokeWidth: 1,
    },
    {
      id: "d-mod",
      type: "rectangle",
      page: 1,
      subject: COMPARE_SUBJECT.changed,
      author: "A",
      createdAt: 1,
      x: 20,
      y: 100,
      width: 40,
      height: 30,
      stroke: "#f59e0b",
      strokeWidth: 2,
    },
    {
      id: "d-add",
      type: "rectangle",
      page: 0,
      subject: COMPARE_SUBJECT.added,
      author: "A",
      createdAt: 1,
      x: 50,
      y: 400,
      width: 80,
      height: 50,
      stroke: "#10b981",
      strokeWidth: 2,
      comments: "New doorway",
    },
    {
      id: "d-del",
      type: "rectangle",
      page: 0,
      subject: COMPARE_SUBJECT.removed,
      author: "A",
      createdAt: 1,
      x: 10,
      y: 200,
      width: 20,
      height: 20,
      stroke: "#ef4444",
      strokeWidth: 2,
    },
  ] as unknown as Markup[];

  assert.equal(compareKindOf(markups[0]!), null);
  assert.equal(compareKindOf(markups[1]!), "changed");
  assert.equal(compareKindOf(markups[2]!), "added");
  assert.equal(compareKindOf(markups[3]!), "removed");

  const all = collectCompareDiffs(markups, "all");
  assert.deepEqual(all.counts, { total: 3, added: 1, removed: 1, changed: 1 });
  assert.deepEqual(all.items.map((x) => x.markupId), ["d-add", "d-del", "d-mod"]);
  assert.equal(all.items[0]!.label, "New doorway");

  const addedOnly = collectCompareDiffs(markups, "added");
  assert.deepEqual(addedOnly.counts, { total: 3, added: 1, removed: 1, changed: 1 });
  assert.deepEqual(addedOnly.items.map((x) => x.markupId), ["d-add"]);
});
