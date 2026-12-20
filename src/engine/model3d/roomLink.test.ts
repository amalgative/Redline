import { test } from "node:test";
import assert from "node:assert/strict";
import { extractBimRooms, matchSpaceToBimRoom } from "./roomLink";
import type { IfcMeshPart } from "./ifcGeometry";
import type { BimNode } from "./tree";

test("extractBimRooms computes room area, height, and volume from IfcSpace geometry", () => {
  const parts: IfcMeshPart[] = [
    {
      nodeId: "rm-101",
      ifcType: "IfcSpace",
      name: "Conference 101",
      positions: new Float32Array([0, 0, 0, 5, 0, 0, 5, 3, 4, 0, 3, 4]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
      color: [0.5, 0.7, 0.9],
      opacity: 0.45,
    },
  ];
  const roots: BimNode[] = [
    {
      id: "rm-101",
      label: "Conference 101",
      ifcType: "IfcSpace",
      children: [],
      properties: { Level: "Level 1" },
      extraKeysDropped: 0,
    },
  ];
  const rooms = extractBimRooms(parts, roots, [{ nodeId: "lvl-1", label: "Level 1", elevation: 0 }]);
  assert.equal(rooms.length, 1);
  assert.equal(rooms[0]?.areaSqM, 20);
  assert.equal(rooms[0]?.heightM, 3);
  assert.equal(rooms[0]?.volumeCuM, 60);
  assert.equal(matchSpaceToBimRoom("conference", rooms)?.nodeId, "rm-101");
});
