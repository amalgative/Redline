import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BUILTIN_LAYER_PRESETS,
  parseLayerPresetsJson,
  resolvePresetOcgVisibility,
  serializeLayerPresetsJson,
} from "./layerPresetStore.ts";

test("discipline layer presets filter OCGs by prefix and round-trip .amlayers.json", () => {
  const ocgs = [
    { id: "1", name: "A-WALL", visible: true },
    { id: "2", name: "M-DUCT", visible: true },
    { id: "3", name: "ANNO-TEXT", visible: true },
  ];
  const mep = BUILTIN_LAYER_PRESETS.find((p) => p.id === "builtin-mep-coord")!;
  const mepVis = resolvePresetOcgVisibility(mep, ocgs);
  assert.deepEqual(mepVis, [
    { id: "1", visible: false },
    { id: "2", visible: true },
    { id: "3", visible: false },
  ]);

  const clean = BUILTIN_LAYER_PRESETS.find((p) => p.id === "builtin-clean-bg")!;
  const cleanVis = resolvePresetOcgVisibility(clean, ocgs);
  assert.deepEqual(cleanVis, [
    { id: "1", visible: true },
    { id: "2", visible: true },
    { id: "3", visible: false },
  ]);

  const custom = [
    { id: "c1", name: "Structural Only", updatedAt: 1, ocgVisibility: { "a-wall": false, "m-duct": true } },
  ];
  const parsed = parseLayerPresetsJson(serializeLayerPresetsJson(custom));
  assert.ok(parsed && parsed.length === 1);
  assert.equal(parsed[0]!.name, "Structural Only");
  assert.equal(parseLayerPresetsJson("bad"), null);
});
