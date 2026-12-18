import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { looksLikeAmbd, readAmbd } from "./ambd";
import { extractBimTakeoffItems } from "./bimTakeoff";

const SAMPLE_AMBD = {
  version: 2,
  name: "Office Fitout",
  project: { name: "Office Fitout" },
  levels: [
    { id: "lvl-1", name: "Level 1", elevation: 0 },
    { id: "lvl-2", name: "Level 2", elevation: 3500 },
  ],
  types: [
    { id: "wtype-1", name: "Interior Partition 200mm", category: "wall", parameters: { thickness: 200, height: 3000 } },
    { id: "ftype-1", name: "Concrete Slab 250mm", category: "floor", parameters: { thickness: 250 } },
  ],
  elements: [
    {
      id: "wall-1",
      name: "North Partition",
      category: "wall",
      typeId: "wtype-1",
      level: "lvl-1",
      phase: "Phase 1",
      location: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
    },
    {
      id: "slab-1",
      name: "Ground Slab",
      category: "floor",
      typeId: "ftype-1",
      level: "lvl-1",
      phase: "Phase 1",
      location: {
        kind: "boundary",
        outer: [
          { x: 0, y: 0 },
          { x: 6000, y: 0 },
          { x: 6000, y: 4000 },
          { x: 0, y: 4000 },
        ],
      },
    },
    {
      id: "door-1",
      name: "Entry Door D1",
      category: "door",
      level: "lvl-1",
      location: { kind: "point", position: { x: 1500, y: 0 } },
      parameters: { width: 900, height: 2100 },
    },
  ],
};

describe("Amalgative Draft .ambd BIM reader", () => {
  it("detects .ambd by filename or JSON fields", () => {
    const bytes = new TextEncoder().encode(JSON.stringify(SAMPLE_AMBD));
    assert.equal(looksLikeAmbd(bytes, "sample.ambd"), true);
    assert.equal(looksLikeAmbd(bytes), true);
    assert.equal(looksLikeAmbd(new TextEncoder().encode("ISO-10303-21;")), false);
  });

  it("parses hierarchy, storeys, meshes in meters, and feeds BIM takeoff", () => {
    const bytes = new TextEncoder().encode(JSON.stringify(SAMPLE_AMBD));
    const res = readAmbd(bytes);
    assert.equal(res.ok, true);
    if (!res.ok) return;

    assert.equal(res.projectName, "Office Fitout");
    assert.equal(res.storeys.length, 2);
    assert.equal(res.storeys[1]!.elevation, 3.5);
    assert.equal(res.parts.length, 3);
    for (const part of res.parts) {
      assert.ok(part.positions.length >= 9);
      assert.ok(part.indices.length >= 3);
    }

    const groups = extractBimTakeoffItems(res.roots, { unitLabel: res.unitLabel });
    assert.equal(groups.length, 3);
    const slabGroup = groups.find((g) => g.ifcType === "IfcSlab");
    assert.ok(slabGroup);
    assert.ok(Math.abs(slabGroup.totalArea - 24) < 0.01);
  });
});
