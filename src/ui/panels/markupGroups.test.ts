import { test } from "node:test";
import assert from "node:assert/strict";
import { displayRows, groupRows, normalKey } from "./markupGroups.ts";
import { LABEL_KEY, labelPatch, markupLabel } from "../../engine/scene/markupLabel.ts";
import type { Markup } from "../../engine/scene/markup.ts";

/** Markups List: Label and Group by — the decisions. The list itself is `probe-markuplabels.mjs`. */

const rows = [
  { id: "a", label: "Door" },
  { id: "b", label: "" },
  { id: "c", label: "Window" },
  { id: "d", label: "Door" },
  { id: "e", label: " — " },
];

test("⛔ rows with the same label are one group, in the order they came", () => {
  const g = groupRows(rows, (r) => r.label);
  assert.deepEqual(g.map((x) => [x.key, x.items.map((r) => r.id).join("")]), [["Door", "ad"], ["Window", "c"], ["", "be"]]);
});

test("⚠ the BLANK group is last — and the list's own '—' placeholder is blank", () => {
  assert.equal(normalKey(" — "), "");
  const g = groupRows([{ k: "" }, { k: "A" }, { k: "—" }], (r) => r.k);
  assert.deepEqual(g.map((x) => [x.key, x.items.length]), [["A", 1], ["", 2]]);
});

test("groups sort numbers as numbers and ignore case for ORDER — but never merge two spellings", () => {
  const g = groupRows(["10", "2", "b", "A", "a"].map((k) => ({ k })), (r) => r.k);
  assert.deepEqual(g.map((x) => x.key), ["2", "10", "A", "a", "b"]);
  assert.equal(g.length, 5, "'a' and 'A' were merged — a typo would become invisible");
  assert.ok(g.findIndex((x) => x.key === "2") < g.findIndex((x) => x.key === "10"), "'10' sorted before '2'");
});

test("⚠ a collapsed group keeps its heading and its COUNT, and the rows after it keep their numbers", () => {
  const g = groupRows(rows, (r) => r.label);
  const open = displayRows(g, new Set());
  assert.deepEqual(open.map((d) => (d.kind === "group" ? `[${d.key}:${d.count}]` : `${d.index}${d.row.id}`)), ["[Door:2]", "0a", "1d", "[Window:1]", "2c", "[:2]", "3b", "4e"]);
  const folded = displayRows(g, new Set(["Door"]));
  assert.deepEqual(folded.map((d) => (d.kind === "group" ? `[${d.key}:${d.count}${d.collapsed ? " folded" : ""}]` : `${d.index}${d.row.id}`)), ["[Door:2 folded]", "[Window:1]", "2c", "[:2]", "3b", "4e"]);
});

/* ── the label itself ──────────────────────────────────────────────────── */

const base = { id: "m", page: 0, layerId: null, author: "t", createdAt: 0, subject: "" };
const rect = { ...base, type: "rectangle", x: 0, y: 0, width: 1, height: 1 } as unknown as Markup;
const flag = { ...base, type: "flag", x: 0, y: 0, width: 1, height: 1, label: "North stair" } as unknown as Markup;

test("a rectangle's label lives in `custom` — beside the custom columns, which already travel", () => {
  assert.equal(markupLabel(rect), "");
  const labelled = { ...rect, ...labelPatch(rect, "  Door  ") } as Markup;
  assert.deepEqual(labelled.custom, { [LABEL_KEY]: "Door" });
  assert.equal(markupLabel(labelled), "Door");
});

test("⚠ clearing a label leaves the markup as if it never had one — and keeps the other custom values", () => {
  const withOther = { ...rect, custom: { abc: "kept", [LABEL_KEY]: "Door" } } as Markup;
  assert.deepEqual(labelPatch(withOther, ""), { custom: { abc: "kept" } });
  const only = { ...rect, custom: { [LABEL_KEY]: "Door" } } as Markup;
  assert.deepEqual(labelPatch(only, "   "), { custom: undefined }, "an empty `custom` was left behind");
  assert.deepEqual(labelPatch(withOther, "Window"), { custom: { abc: "kept", [LABEL_KEY]: "Window" } });
});

test("⛔ a flag's (and a symbol's) label is the one it ALREADY has — there are not two", () => {
  assert.equal(markupLabel(flag), "North stair");
  assert.deepEqual(labelPatch(flag, "South stair"), { label: "South stair" });
  assert.deepEqual(labelPatch(flag, ""), { label: undefined });
  const sym = { ...base, type: "symbol", x: 0, y: 0, width: 1, height: 1, custom: { [LABEL_KEY]: "ignored" } } as unknown as Markup;
  assert.equal(markupLabel(sym), "", "a symbol read a list-only label instead of its own");
});
