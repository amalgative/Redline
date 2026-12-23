import { test } from "node:test";
import assert from "node:assert/strict";
import { groupBimProperties, summarizeBimCalloutText } from "./inspector.ts";

test("groupBimProperties splits identity, Pset, Qto, and other keys cleanly", () => {
  const groups = groupBimProperties({
    id: "ifc:101",
    ifcType: "IfcWallStandardCase",
    properties: {
      GlobalId: "2O2Fr$t4X7Zf8NOew3FLOH",
      Material: "Concrete",
      "Pset_WallCommon.FireRating": "2HR",
      "Qto_WallBaseQuantities.GrossSideArea": 42.5,
      CustomNote: "Check sleeve",
    },
  });
  assert.deepEqual(groups.map((g) => g.id), ["identity", "pset", "quantity", "other"]);
  assert.equal(groups[0]!.entries[0]!.value, "IfcWallStandardCase");
  assert.equal(groups[1]!.entries[0]!.key, "Pset_WallCommon.FireRating");
  assert.equal(groups[2]!.entries[0]!.value, "42.5");
  assert.equal(groups[3]!.entries[0]!.key, "CustomNote");
});

test("groupBimProperties filters case-insensitively across keys and values", () => {
  const node = {
    id: "ifc:102",
    ifcType: "IfcDoor",
    properties: {
      GlobalId: "ABC123",
      "Pset_DoorCommon.FireRating": "90 MIN",
      "Qto_DoorBaseQuantities.Area": 2.1,
    },
  };
  const filtered = groupBimProperties(node, "90 min");
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]!.id, "pset");
  assert.equal(filtered[0]!.entries[0]!.value, "90 MIN");
});

test("summarizeBimCalloutText produces compact label + type + material/tag", () => {
  const text = summarizeBimCalloutText({
    label: "Wall W1",
    ifcType: "IfcWall",
    properties: { Material: "CMU", Tag: "W-101" },
  });
  assert.equal(text, "Wall W1 · IfcWall · CMU · Tag W-101");
});

test("groupBimProperties places Draft 0.9.20 native MEP keys in Identity", () => {
  const groups = groupBimProperties({
    id: "mep-1",
    ifcType: "IfcPipeSegment",
    properties: {
      MepSystem: "sanitary",
      MepShape: "round",
      MepSizeMm: "Ø150 mm",
      MepElevationMm: 1200,
      MepSlopePct: 2,
      MepSleeveFor: "mep-1",
    },
  });
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.id, "identity");
  assert.ok(groups[0]!.entries.some((e) => e.key === "MepSystem" && e.value === "sanitary"));
  assert.ok(groups[0]!.entries.some((e) => e.key === "MepSlopePct" && e.value === "2"));
});
