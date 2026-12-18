import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { clashesToPins, classifyClashDiscipline, runBimClashCheck } from "./clashCheck";
import type { IfcMeshPart } from "./ifcGeometry";

function boxPart(nodeId: string, ifcType: string, name: string, min: [number, number, number], max: [number, number, number]): IfcMeshPart {
  return {
    nodeId,
    ifcType,
    name,
    positions: new Float32Array([
      min[0], min[1], min[2],
      max[0], max[1], max[2],
    ]),
    normals: new Float32Array(6),
    indices: new Uint32Array(0),
    color: [0.5, 0.5, 0.5],
    opacity: 1,
  };
}

describe("BIM discipline clash detection", () => {
  it("classifies disciplines and flags cross-discipline overlaps as navigable pins", () => {
    assert.equal(classifyClashDiscipline("IfcBeam"), "Structural");
    assert.equal(classifyClashDiscipline("IfcDuctSegment"), "MEP");
    assert.equal(classifyClashDiscipline("IfcWall"), "Architectural");

    const parts: IfcMeshPart[] = [
      boxPart("beam-1", "IfcBeam", "W14x22 Beam", [0, 2.5, 0], [5, 3.0, 0.4]),
      boxPart("duct-1", "IfcDuctSegment", "Supply Duct", [2.0, 2.6, -1.0], [2.5, 2.9, 1.0]),
      // Same-discipline structural column intersecting beam -> excluded from cross-discipline clash
      boxPart("col-1", "IfcColumn", "Column C1", [0, 0, 0], [0.4, 3.2, 0.4]),
    ];

    const clashes = runBimClashCheck(parts);
    assert.equal(clashes.length, 1);
    assert.equal(clashes[0]!.aDiscipline, "Structural");
    assert.equal(clashes[0]!.bDiscipline, "MEP");
    assert.ok(clashes[0]!.point[0] >= 2.0 && clashes[0]!.point[0] <= 2.5);

    const pins = clashesToPins(clashes, []);
    assert.equal(pins.length, 1);
    assert.ok(pins[0]!.title.includes("Structural vs MEP"));
    assert.equal(clashesToPins(clashes, pins).length, 0);
  });
});
