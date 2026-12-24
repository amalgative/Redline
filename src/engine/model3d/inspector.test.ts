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

test("groupBimProperties places Draft 0.9.21 custom family and connector keys in Identity", () => {
  const groups = groupBimProperties({
    id: "comp-1",
    ifcType: "IfcSanitaryTerminal",
    properties: {
      FamilyId: "fam-lav-1",
      FamilyName: "Corner Lavatory",
      FamilyType: "Large 900",
      FamilyTypeId: "t-lg",
      FamilyTypeName: "Large 900",
      Discipline: "plumbing",
      ConnectorCount: 1,
      Connectors: "plumbing(Ø40mm)",
    },
  });
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.id, "identity");
  assert.ok(groups[0]!.entries.some((e) => e.key === "FamilyId" && e.value === "fam-lav-1"));
  assert.ok(groups[0]!.entries.some((e) => e.key === "FamilyType" && e.value === "Large 900"));
  assert.ok(groups[0]!.entries.some((e) => e.key === "FamilyTypeId" && e.value === "t-lg"));
  assert.ok(groups[0]!.entries.some((e) => e.key === "FamilyTypeName" && e.value === "Large 900"));
  assert.ok(groups[0]!.entries.some((e) => e.key === "ConnectorCount" && e.value === "1"));
  assert.ok(groups[0]!.entries.some((e) => e.key === "Connectors" && e.value === "plumbing(Ø40mm)"));
});

test("groupBimProperties places Draft 0.9.23 port and section keys in Identity", () => {
  const groups = groupBimProperties({
    id: "ifc:10",
    ifcType: "IfcPipeSegment",
    properties: {
      PortCount: 2,
      ConnectedPorts: 1,
      SectionProfile: "round",
      NominalSizeMm: 50,
    },
  });
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.id, "identity");
  assert.ok(groups[0]!.entries.some((e) => e.key === "PortCount" && e.value === "2"));
  assert.ok(groups[0]!.entries.some((e) => e.key === "ConnectedPorts" && e.value === "1"));
  assert.ok(groups[0]!.entries.some((e) => e.key === "SectionProfile" && e.value === "round"));
  assert.ok(groups[0]!.entries.some((e) => e.key === "NominalSizeMm" && e.value === "50"));
});
