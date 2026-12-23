import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { clashesToPins, classifyClashDiscipline, groupBimClashes, runBimClashCheck } from "./clashCheck";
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

    const groups = groupBimClashes(clashes, { [clashes[0]!.id]: "approved" });
    assert.equal(groups.length, 1);
    assert.equal(groups[0]!.pair, "MEP vs Structural");
    assert.equal(groups[0]!.approvedCount, 1);
    assert.equal(groups[0]!.openCount, 0);
  });

  it("supports allowedPairs filtering and positive clearance buffer rules", () => {
    const parts: IfcMeshPart[] = [
      boxPart("beam-1", "IfcBeam", "Beam B1", [0, 2.5, 0], [4, 3.0, 0.4]),
      // 0.05 m clearance away from beam (no hard penetration, caught when clearance = 0.1)
      boxPart("duct-near", "IfcDuctSegment", "Duct D1", [1.0, 3.05, 0], [1.6, 3.45, 0.4]),
      // Architectural wall penetrating duct
      boxPart("wall-1", "IfcWall", "Wall W1", [1.2, 2.0, -0.2], [1.4, 4.0, 0.6]),
    ];

    const strict = runBimClashCheck(parts, { clearance: -0.005 });
    assert.equal(strict.some((c) => c.aNodeId === "beam-1" && c.bNodeId === "duct-near"), false);

    const buffered = runBimClashCheck(parts, { clearance: 0.1, allowedPairs: ["MEP:Structural"] });
    assert.equal(buffered.length, 1);
    assert.equal(buffered[0]!.aNodeId, "beam-1");
    assert.equal(buffered[0]!.bNodeId, "duct-near");

    const archMepOnly = runBimClashCheck(parts, { clearance: -0.005, allowedPairs: ["MEP:Architectural"] });
    assert.equal(archMepOnly.length, 1);
    assert.ok(
      (archMepOnly[0]!.aDiscipline === "MEP" && archMepOnly[0]!.bDiscipline === "Architectural") ||
      (archMepOnly[0]!.bDiscipline === "MEP" && archMepOnly[0]!.aDiscipline === "Architectural"),
    );
  });

  it("classifies native Draft 0.9.20 MEP system tokens as MEP", () => {
    assert.equal(classifyClashDiscipline("IfcCableCarrierSegment", "MEP Conduit"), "MEP");
    assert.equal(classifyClashDiscipline("IfcBuildingElementProxy", "supply_air main"), "MEP");
    assert.equal(classifyClashDiscipline("IfcBuildingElementProxy", "sanitary riser"), "MEP");
    assert.equal(classifyClashDiscipline("IfcBuildingElementProxy", "hot_water branch"), "MEP");
  });
});
