import { test } from "node:test";
import assert from "node:assert/strict";
import { lineStyleChoices, lineStyleChoiceValue } from "./lineStyleChoices.ts";
import { parseSettings, resolveToolStyle } from "../engine/settings/schema.ts";
import type { CustomLineStyle, LineStyleSet } from "../engine/palettes/lineStyleSets.ts";

/** §725's *"it will appear in the Style lists"* — the list, as data. */

const RAIL: CustomLineStyle = { id: "rail", name: "Railroad", elements: [{ kind: "line", id: "a", dash: [], width: 1, offset: 3 }] };
const SETS: LineStyleSet[] = [{ id: "s1", name: "Utilities", styles: [RAIL] }];
const SHAPE = { lineStyle: "solid" as const };

test("built-ins first, then the palette's styles — on a type that can draw them", () => {
  const c = lineStyleChoices(SHAPE, ["rectangle"], SETS);
  assert.equal(c[0].label, "Solid");
  assert.equal(c[c.length - 1].label, "Railroad — Utilities");
  assert.equal(c.length, 8 + 1);
});

test("⚠⚠ offered where it draws (shapes, arrows, measurements + tool aliases) — NOT on empty or unstylable selections", () => {
  for (const types of [["length"], ["arrow"], ["polylength"], ["area"], ["lengthdim"], ["multilength"], ["perimeter"], ["dimension"], ["rectangle", "area"]]) {
    assert.ok(lineStyleChoices(SHAPE, types, SETS).some((c) => c.value.startsWith("custom:")), JSON.stringify(types));
  }
  for (const types of [["text"], ["rectangle", "text"], []]) {
    assert.ok(!lineStyleChoices(SHAPE, types, SETS).some((c) => c.value.startsWith("custom:")), JSON.stringify(types));
  }
});

test("⚠⚠ every choice clears what would otherwise keep winning", () => {
  for (const c of lineStyleChoices(SHAPE, ["line"], SETS)) {
    assert.ok("dashArray" in c.patch && c.patch.dashArray === undefined, `${c.label} clears dashArray`);
    assert.ok("customLine" in c.patch, `${c.label} names customLine`);
    if (!c.value.startsWith("custom:")) assert.equal(c.patch.customLine, undefined, `${c.label} clears the snapshot`);
  }
});

test("⚠⚠ a style not in this palette is KEPT in the markup, by name", () => {
  const shape = { ...SHAPE, customLine: RAIL };
  assert.equal(lineStyleChoiceValue(shape, ["line"], []), "custom:kept");
  const all = lineStyleChoices(shape, ["line"], []);
  assert.equal(all[all.length - 1]?.label, "Railroad (kept in this markup)");
  assert.equal(lineStyleChoiceValue(shape, ["line"], SETS), "custom:s1/rail");
});

test("a TOOL DEFAULT keeps its custom line style through a reload; an invalid one is dropped", () => {
  const base = parseSettings({});
  const r = resolveToolStyle(parseSettings(JSON.parse(JSON.stringify({ ...base, toolDefaults: { ...base.toolDefaults, line: { customLine: RAIL } } }))), "line");
  assert.deepEqual(r.customLine, RAIL);
  const bad = resolveToolStyle(parseSettings(JSON.parse(JSON.stringify({ ...base, toolDefaults: { ...base.toolDefaults, line: { customLine: { ...RAIL, elements: [] } } } }))), "line");
  assert.equal(bad.customLine, undefined);
});
