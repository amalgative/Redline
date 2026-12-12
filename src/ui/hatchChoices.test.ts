import { test } from "node:test";
import assert from "node:assert/strict";
import { hatchChoices, hatchChoiceValue } from "./hatchChoices.ts";
import { parseSettings, resolveToolStyle } from "../engine/settings/schema.ts";
import type { CustomHatchPattern, HatchPatternSet } from "../engine/palettes/hatchSets.ts";

/** §796's *"it will appear in the Hatch lists in the hatch dropdowns"* — the list, as data. */

const BRICK: CustomHatchPattern = { id: "brick", name: "Brick", families: [{ angle: 0, origin: [0, 0], delta: [0, 6], dash: [] }] };
const SETS: HatchPatternSet[] = [{ id: "s1", name: "Masonry", patterns: [BRICK] }];
const FILLED = { fillColor: "#ccc" };

test("the list is Solid, the six built-ins, then every palette pattern — named with its set", () => {
  const c = hatchChoices(FILLED, SETS);
  assert.equal(c[0].label, "Solid");
  assert.equal(c.length, 1 + 6 + 1);
  assert.equal(c[7].label, "Brick — Masonry");
  assert.deepEqual(c[7].customHatch, BRICK);
});

test("⚠⚠ every entry CLEARS the other kind — no choice can leave a stale field that keeps winning", () => {
  for (const ch of hatchChoices(FILLED, SETS)) {
    assert.ok(!(ch.hatch && ch.customHatch), `${ch.label} sets both`);
    assert.ok("hatch" in ch && "customHatch" in ch, `${ch.label} must name both keys so the patch clears one`);
  }
});

test("the dropdown shows what the markup DRAWS", () => {
  assert.equal(hatchChoiceValue({ ...FILLED }, SETS), "none");
  assert.equal(hatchChoiceValue({ ...FILLED, hatch: "cross" }, SETS), "cross");
  assert.equal(hatchChoiceValue({ ...FILLED, customHatch: BRICK }, SETS), "custom:s1/brick");
  assert.equal(hatchChoiceValue({ ...FILLED, customHatch: BRICK, hatch: "cross" }, SETS), "custom:s1/brick", "the custom pattern wins, as in both renderers");
});

test("⚠⚠ a pattern NOT in this palette is listed as KEPT in the markup — never as Solid, never as the palette's newer version", () => {
  const edited: HatchPatternSet[] = [{ ...SETS[0], patterns: [{ ...BRICK, families: [{ ...BRICK.families[0], angle: 45 }] }] }];
  for (const sets of [[], edited]) {
    const shape = { ...FILLED, customHatch: BRICK };
    assert.equal(hatchChoiceValue(shape, sets), "custom:kept");
    const kept = hatchChoices(shape, sets).find((c) => c.value === "custom:kept");
    assert.equal(kept?.label, "Brick (kept in this markup)");
    assert.deepEqual(kept?.customHatch, BRICK, "the markup's OWN snapshot");
  }
});

test("⚠ a broken snapshot is not listed — the markup draws its built-in hatch, and the dropdown says so", () => {
  const broken = { ...BRICK, families: [] };
  assert.equal(hatchChoiceValue({ ...FILLED, customHatch: broken, hatch: "dots" }, SETS), "dots");
  assert.ok(!hatchChoices({ ...FILLED, customHatch: broken }, SETS).some((c) => c.value === "custom:kept"));
});

test("⛔⛔ a TOOL DEFAULT keeps its hatch through a save and reload — it was DROPPED before 2026-10-02", () => {
  const base = parseSettings({});
  const raw = JSON.parse(JSON.stringify({ ...base, toolDefaults: { ...base.toolDefaults, rectangle: { hatch: "cross", hatchScale: 2, customHatch: BRICK } } }));
  const r = resolveToolStyle(parseSettings(raw), "rectangle");
  assert.equal(r.hatch, "cross", "measured on main a125b125: dropped");
  assert.equal(r.hatchScale, 2, "measured on main a125b125: dropped");
  assert.deepEqual(r.customHatch, BRICK);
  const bad = resolveToolStyle(parseSettings(JSON.parse(JSON.stringify({ ...base, toolDefaults: { ...base.toolDefaults, rectangle: { hatch: "banana", customHatch: { ...BRICK, families: [] } } } }))), "rectangle");
  assert.equal(bad.hatch, undefined, "an unknown name is dropped, not guessed");
  assert.equal(bad.customHatch, undefined, "an invalid snapshot is dropped");
});
