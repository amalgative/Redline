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

  it("supports Draft 0.9.10 type.values, HostRef wall openings, pitched roofs, grid columns, and material colors", () => {
    const draft0910 = {
      version: 2,
      name: "Canal Library Extension",
      levels: [{ id: "lvl-0", name: "Ground", elevation: 0 }],
      grids: [
        { id: "g-a", name: "Grid A", start: { x: 2000, y: -1000 }, end: { x: 2000, y: 5000 } },
        { id: "g-1", name: "Grid 1", start: { x: -1000, y: 3000 }, end: { x: 7000, y: 3000 } },
      ],
      types: [
        {
          id: "t-wall",
          name: "Brick Cavity 250",
          category: "wall",
          parameters: [{ name: "thickness" }],
          values: { thickness: 250, height: 3200, material: "Brick Masonry" },
        },
        {
          id: "t-roof",
          name: "Standing Seam Slate Roof",
          category: "roof",
          parameters: [],
          values: { thickness: 200, slope: 0.5, material: "slate" },
        },
      ],
      elements: [
        {
          id: "wall-ext",
          name: "South Entry Wall",
          category: "wall",
          typeId: "t-wall",
          level: "lvl-0",
          location: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
        },
        {
          id: "win-1",
          name: "Reading Window",
          category: "window",
          host: { kind: "element", id: "wall-ext" },
          parameters: { distance: 3000, width: 1200, height: 1200, sillHeight: 900, material: "glass" },
        },
        {
          id: "col-a1",
          name: "Col A-1",
          category: "column",
          level: "lvl-0",
          parameters: { gridA: "g-a", gridB: "g-1", sectionWidth: 300, sectionDepth: 300, material: "steel" },
        },
        {
          id: "roof-1",
          name: "Main Pitched Roof",
          category: "roof",
          typeId: "t-roof",
          level: "lvl-0",
          parameters: { baseOffset: 3200 },
          location: {
            kind: "boundary",
            points: [
              { x: 0, y: 0 },
              { x: 6000, y: 0 },
              { x: 6000, y: 4000 },
              { x: 0, y: 4000 },
            ],
          },
        },
      ],
    };

    const res = readAmbd(new TextEncoder().encode(JSON.stringify(draft0910)));
    assert.equal(res.ok, true);
    if (!res.ok) return;

    const wallPart = res.parts.find((p) => p.nodeId === "wall-ext");
    assert.ok(wallPart);
    // Split wall around window creates left/right jambs + sill + lintel (> 24 tris)
    assert.ok(wallPart.indices.length >= 36);
    // Brick material color resolved
    assert.ok(wallPart.color[0] > 0.65 && wallPart.color[1] < 0.5);

    const winPart = res.parts.find((p) => p.nodeId === "win-1");
    assert.ok(winPart);
    assert.ok(winPart.opacity < 0.6);

    const colPart = res.parts.find((p) => p.nodeId === "col-a1");
    assert.ok(colPart);
    // Grid A (x=2m) & Grid 1 (y=3m => z=-3m)
    let sumX = 0;
    let sumZ = 0;
    const count = colPart.positions.length / 3;
    for (let i = 0; i < count; i++) {
      sumX += colPart.positions[i * 3]!;
      sumZ += colPart.positions[i * 3 + 2]!;
    }
    assert.ok(Math.abs(sumX / count - 2) < 0.05);
    assert.ok(Math.abs(sumZ / count + 3) < 0.05);

    const roofPart = res.parts.find((p) => p.nodeId === "roof-1");
    assert.ok(roofPart);
    let maxRoofY = -Infinity;
    for (let i = 1; i < roofPart.positions.length; i += 3) {
      if (roofPart.positions[i]! > maxRoofY) maxRoofY = roofPart.positions[i]!;
    }
    // Pitched ridge rises above 3.2m + 0.2m thickness
    assert.ok(maxRoofY > 3.8);
  });

  it("extracts Draft 0.9.18 CD sheets and workset metadata onto nodes and summary", () => {
    const doc = {
      ...SAMPLE_AMBD,
      titleblocks: [{ id: "tb-1", name: "Arch D", size: "A1" }],
      views: [{ id: "v-1", name: "Level 1 Floor Plan", kind: "plan" }],
      sheets: [
        { id: "sh-2", number: "A201", name: "Exterior Elevations", titleblockId: "tb-1", viewports: [] },
        { id: "sh-1", number: "A101", name: "Floor Plan", titleblockId: "tb-1", viewports: [{ id: "vp-1", viewId: "v-1" }] },
      ],
      worksets: [
        { id: "ws-1", name: "Shell & Core", discipline: "Architectural", owner: "Lead", elementIds: [SAMPLE_AMBD.elements[0]!.id] },
      ],
    };
    const bytes = new TextEncoder().encode(JSON.stringify(doc));
    const res = readAmbd(bytes);
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.cdSheets?.length, 2);
    assert.equal(res.cdSheets?.[0]?.number, "A101");
    assert.equal(res.cdSheets?.[0]?.paperSize, "A1");
    assert.deepEqual(res.cdSheets?.[0]?.viewNames, ["Level 1 Floor Plan"]);
    assert.equal(res.worksets?.length, 1);
    assert.equal(res.worksets?.[0]?.elementCount, 1);
    assert.equal(res.roots[0]?.properties.Sheets, 2);
    assert.equal(res.roots[0]?.properties.Worksets, 1);
  });
});
