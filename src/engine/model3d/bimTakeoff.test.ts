import test from "node:test";
import assert from "node:assert/strict";
import { buildTakeoffMarkupsFromBim, extractBimTakeoffItems } from "./bimTakeoff.ts";
import type { BimNode } from "./tree.ts";

test("extractBimTakeoffItems aggregates elements by type, name, and material while skipping spatial nodes", () => {
  const roots: BimNode[] = [
    {
      id: "ifc:1",
      label: "Level 1",
      ifcType: "IFCBUILDINGSTOREY",
      properties: {},
      extraKeysDropped: 0,
      children: [
        {
          id: "ifc:10",
          label: "CW Pipe #10",
          ifcType: "IFCPIPESEGMENT",
          properties: { ObjectType: "2\" Copper CW Pipe", Material: "Copper", NetLength: 4.5 },
          extraKeysDropped: 0,
          children: [],
        },
        {
          id: "ifc:11",
          label: "CW Pipe #11",
          ifcType: "IFCPIPESEGMENT",
          properties: { ObjectType: "2\" Copper CW Pipe", Material: "Copper", NetLength: 5.5 },
          extraKeysDropped: 0,
          children: [],
        },
        {
          id: "ifc:12",
          label: "Interior Wall #12",
          ifcType: "IFCWALL",
          properties: { ObjectType: "Gyp Partition", NetArea: 18.25, NetVolume: 2.4 },
          extraKeysDropped: 0,
          children: [],
        },
      ],
    },
  ];

  const items = extractBimTakeoffItems(roots, { unitLabel: "m" });
  assert.equal(items.length, 2);
  const pipes = items.find((i) => i.ifcType === "IFCPIPESEGMENT")!;
  assert.equal(pipes.count, 2);
  assert.equal(pipes.totalLength, 10);
  assert.equal(pipes.material, "Copper");

  const markups = buildTakeoffMarkupsFromBim(items, {
    page: 1,
    layerId: "layer-1",
    author: "Estimator",
  });
  assert.equal(markups.length, 2);
  assert.equal(markups[0]!.type, "count");
  assert.match(markups[0]!.subject, /^BIM:/);
  assert.match(markups[0]!.comments ?? "", /Qty: 2/);
  assert.ok(markups[0]!.bimElementId, "expected representative bimElementId stamped on BIM takeoff markup");
});

test("extractBimTakeoffItems respects selectedIds subtree filtering", () => {
  const roots: BimNode[] = [
    {
      id: "ifc:1",
      label: "Building",
      ifcType: "IFCBUILDING",
      properties: {},
      extraKeysDropped: 0,
      children: [
        {
          id: "ifc:2",
          label: "VAV-1",
          ifcType: "IFCFLOWCONTROLLER",
          properties: {},
          extraKeysDropped: 0,
          children: [],
        },
        {
          id: "ifc:3",
          label: "Diffuser-1",
          ifcType: "IFCFLOWTERMINAL",
          properties: {},
          extraKeysDropped: 0,
          children: [],
        },
      ],
    },
  ];

  const filtered = extractBimTakeoffItems(roots, { selectedIds: ["ifc:3"] });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]!.nodeIds[0], "ifc:3");
});
