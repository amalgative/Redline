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

  it("supports Draft 0.9.20 wall elevation profiles, curtain grid overrides/spandrels, and native MEP-in-BIM runs", () => {
    const doc = {
      version: 2,
      name: "Wave 4 BIM Model",
      levels: [{ id: "lvl-1", name: "Level 1", elevation: 0 }],
      types: [
        { id: "wt", name: "Gable Wall", category: "wall", values: { thickness: 200, height: 3000 } },
        {
          id: "cwt",
          name: "Curtain Facade",
          category: "curtainWall",
          values: {
            height: 4000,
            gridU: JSON.stringify({ kind: "fixedDistance", value: 1500 }),
            gridV: JSON.stringify({ kind: "fixedNumber", value: 2 }),
            mullionU: 60,
            mullionV: 60,
            panelThickness: 30,
          },
        },
      ],
      elements: [
        {
          id: "wall-gable",
          name: "East Gable Wall",
          category: "wall",
          typeId: "wt",
          level: "lvl-1",
          location: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } },
          parameters: {
            elevationProfile: JSON.stringify([
              { t: 0, height: 2800 },
              { t: 0.5, height: 4800 },
              { t: 1, height: 2800 },
            ]),
          },
        },
        {
          id: "cw-1",
          name: "Lobby Curtain Wall",
          category: "curtainWall",
          typeId: "cwt",
          level: "lvl-1",
          location: { kind: "line", start: { x: 0, y: 4000 }, end: { x: 4500, y: 4000 } },
          parameters: {
            gridOverrides: JSON.stringify([
              { id: "ov-1", kind: "add", direction: "u", at: 750 },
              { id: "ov-2", kind: "remove", direction: "u", index: 1 },
            ]),
            panelTypes: JSON.stringify({ "0:0": "spandrel" }),
          },
        },
        {
          id: "mep-1",
          category: "genericModel",
          level: "lvl-1",
          location: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } },
          parameters: {
            mepKind: "mepRun",
            mepSystem: "sanitary",
            mepShape: "round",
            mepDiameterMm: 150,
            mepElevationMm: 1200,
            mepSlopePct: 2,
          },
        },
        {
          id: "mep-2",
          category: "genericModel",
          level: "lvl-1",
          location: { kind: "line", start: { x: 0, y: 2000 }, end: { x: 3000, y: 2000 } },
          parameters: {
            mepKind: "mepRun",
            mepSystem: "supply_air",
            mepShape: "rect",
            mepWidthMm: 400,
            mepHeightMm: 250,
            mepElevationMm: 2600,
          },
        },
      ],
    };

    const res = readAmbd(new TextEncoder().encode(JSON.stringify(doc)));
    assert.equal(res.ok, true);
    if (!res.ok) return;

    const gablePart = res.parts.find((p) => p.nodeId === "wall-gable");
    assert.ok(gablePart);
    let maxWallY = -Infinity;
    for (let i = 1; i < gablePart.positions.length; i += 3) {
      if (gablePart.positions[i]! > maxWallY) maxWallY = gablePart.positions[i]!;
    }
    assert.ok(Math.abs(maxWallY - 4.8) < 0.05, `expected gable ridge ~4.8m, got ${maxWallY}`);

    const cwMullions = res.parts.find((p) => p.nodeId === "cw-1" && p.name.includes("Mullions"));
    const cwSpandrels = res.parts.find((p) => p.nodeId === "cw-1" && p.name.includes("SpandrelPanels"));
    assert.ok(cwMullions, "expected curtain wall Mullions part");
    assert.ok(cwSpandrels, "expected curtain wall SpandrelPanels part");

    const sanPart = res.parts.find((p) => p.nodeId === "mep-1");
    assert.ok(sanPart);
    assert.equal(sanPart.ifcType, "IfcPipeSegment");
    assert.ok(sanPart.color[1] > 0.55 && sanPart.color[0] < 0.2, "expected green sanitary color");
    let minSanY = Infinity;
    let maxSanY = -Infinity;
    for (let i = 1; i < sanPart.positions.length; i += 3) {
      const y = sanPart.positions[i]!;
      if (y < minSanY) minSanY = y;
      if (y > maxSanY) maxSanY = y;
    }
    // Start center 1.2m + 4m * 2% = 1.28m end center (r = 0.075m)
    assert.ok(maxSanY > 1.33 && minSanY < 1.15, `expected sloped pipe span, got [${minSanY}, ${maxSanY}]`);

    const ductPart = res.parts.find((p) => p.nodeId === "mep-2");
    assert.ok(ductPart);
    assert.equal(ductPart.ifcType, "IfcDuctSegment");
    assert.ok(ductPart.color[2] > 0.7 && ductPart.color[0] < 0.1, "expected blue supply_air color");

    const levelKids = res.roots[0]?.children[0]?.children ?? [];
    const sanNode = levelKids.find((n) => n.id === "mep-1");
    assert.equal(sanNode?.properties.MepSystem, "sanitary");
    assert.equal(sanNode?.properties.MepSizeMm, "Ø150 mm");
  });

  it("renders Draft 0.9.21 customFamilies 3D solids (box, cylinder, extrusion) with type variant scaling, rotation, and connector metadata", () => {
    const doc = {
      version: 2,
      name: "Custom Family Wave 6",
      levels: [{ id: "lvl-1", name: "Level 1", elevation: 0 }],
      customFamilies: [
        {
          id: "fam-lav-1",
          name: "Corner Lavatory",
          discipline: "plumbing",
          widthMm: 600,
          depthMm: 500,
          heightMm: 850,
          elevationOffsetMm: 0,
          ifcClass: "IfcSanitaryTerminal",
          specCode: "22 42 16",
          solids3D: [
            { kind: "box", x: -300, y: -250, z: 700, width: 600, depth: 500, height: 150 },
            { kind: "cylinder", cx: 0, cy: 0, z: 0, radius: 80, height: 700 },
            {
              kind: "extrusion",
              z: 850,
              height: 120,
              loop: [
                { x: -100, y: -200 },
                { x: 100, y: -200 },
                { x: 100, y: -150 },
                { x: -100, y: -150 },
              ],
            },
          ],
          connectors: [
            { id: "c1", kind: "plumbing", x: 0, y: -100, z: 500, diameterMm: 40 },
          ],
          types: [
            { id: "t-lg", name: "Large 900", widthMm: 900, depthMm: 500, heightMm: 850, specCode: "22 42 16.A" },
          ],
        },
      ],
      elements: [
        {
          id: "comp-1",
          category: "genericModel",
          level: "lvl-1",
          location: { kind: "point", position: { x: 2000, y: 1500 } },
          parameters: {
            familyId: "fam-lav-1",
            familyTypeId: "t-lg",
            rotationDeg: 90,
          },
        },
      ],
    };

    const res = readAmbd(new TextEncoder().encode(JSON.stringify(doc)));
    assert.equal(res.ok, true);
    if (!res.ok) return;

    const part = res.parts.find((p) => p.nodeId === "comp-1");
    assert.ok(part, "expected custom family mesh part");
    assert.equal(part.ifcType, "IfcSanitaryTerminal");
    assert.equal(part.name, "Corner Lavatory — Large 900");
    assert.ok(part.indices.length > 36, "expected merged box + cylinder + extrusion triangles");

    const node = res.roots[0]?.children[0]?.children.find((n) => n.id === "comp-1");
    assert.ok(node);
    assert.equal(node.properties.FamilyId, "fam-lav-1");
    assert.equal(node.properties.FamilyType, "Large 900");
    assert.equal(node.properties.Discipline, "plumbing");
    assert.equal(node.properties.SpecCode, "22 42 16.A");
    assert.equal(node.properties.ConnectorCount, 1);
    assert.equal(node.properties.Connectors, "plumbing(Ø40mm)");
  });

  it("preserves Draft 1a65b18c studios metadata on root node", () => {
    const doc = {
      version: 2,
      name: "Studios Model",
      levels: [{ id: "l1", name: "Level 1", elevation: 0 }],
      elements: [{ id: "e1", name: "Column", category: "column", level: "l1", location: { kind: "point", point: { x: 0, y: 0 } } }],
      studios: {
        mep: { runs: [] },
        coordination: { statuses: {} },
      },
    };
    const res = readAmbd(new TextEncoder().encode(JSON.stringify(doc)));
    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.deepEqual(res.studioKeys, ["coordination", "mep"]);
    assert.equal(res.roots[0]?.properties.Studios, "coordination, mep");
  });
});
