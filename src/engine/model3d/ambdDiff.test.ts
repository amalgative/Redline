import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAmbdDiffColorMap, buildPinsFromAmbdDiff, diffAmbdModels, mergeAmbdDiffMeshes } from "./ambdDiff.ts";
import type { AmbdRawDocument } from "./ambd.ts";
import type { IfcMeshPart } from "./ifcGeometry.ts";

const enc = (doc: AmbdRawDocument) => new TextEncoder().encode(JSON.stringify(doc));

test("diffAmbdModels detects added, removed, and modified elements and builds color-coded pins", () => {
  const base: AmbdRawDocument = {
    name: "Tower Rev 1",
    levels: [{ id: "L1", name: "Level 1", elevation: 0 }],
    elements: [
      { id: "e-1", category: "Wall", name: "Exterior Wall A", level: "L1", location: { start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } }, parameters: { height: 3000 } },
      { id: "e-2", category: "Door", name: "Door 101", level: "L1", location: { position: { x: 2500, y: 0 } }, parameters: { width: 900 } },
      { id: "e-3", category: "Beam", name: "Roof Beam B1", level: "L1", location: { start: { x: 0, y: 2000 }, end: { x: 5000, y: 2000 } } },
    ],
  };

  const next: AmbdRawDocument = {
    name: "Tower Rev 2",
    levels: [{ id: "L1", name: "Level 1", elevation: 0 }],
    elements: [
      { id: "e-1", category: "Wall", name: "Exterior Wall A", level: "L1", location: { start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } }, parameters: { height: 3000 } },
      { id: "e-2", category: "Door", name: "Door 101", level: "L1", location: { position: { x: 3200, y: 0 } }, parameters: { width: 1000 } },
      { id: "e-4", category: "Column", name: "Grid C1 Column", level: "L1", location: { position: { x: 1000, y: 1500 } } },
    ],
  };

  const diff = diffAmbdModels(enc(base), enc(next));
  assert.ok(diff);
  assert.equal(diff.unchangedCount, 1);
  assert.equal(diff.added.length, 1);
  assert.equal(diff.added[0]!.id, "e-4");
  assert.equal(diff.modified.length, 1);
  assert.equal(diff.modified[0]!.id, "e-2");
  assert.match(diff.modified[0]!.detail, /geometry.*parameters/);
  assert.equal(diff.removed.length, 1);
  assert.equal(diff.removed[0]!.id, "e-3");

  const pins = buildPinsFromAmbdDiff(diff, {
    page: 0,
    pageSize: { width: 612, height: 792 },
    layerId: null,
    author: "Reviewer",
  });
  assert.equal(pins.length, 3);
  assert.equal(pins[0]!.strokeColor, "#16a34a");
  assert.equal(pins[1]!.strokeColor, "#f59e0b");
  assert.equal(pins[2]!.strokeColor, "#dc2626");

  const allColors = buildAmbdDiffColorMap(diff, "all");
  assert.deepEqual(allColors.get("e-4"), [0.09, 0.64, 0.29]);
  assert.deepEqual(allColors.get("e-2"), [0.96, 0.62, 0.04]);
  assert.deepEqual(allColors.get("e-3"), [0.86, 0.15, 0.15]);

  const onlyRemoved = buildAmbdDiffColorMap(diff, "removed");
  assert.equal(onlyRemoved.size, 1);
  assert.equal(onlyRemoved.has("e-3"), true);

  const mkPart = (nodeId: string): IfcMeshPart => ({
    nodeId,
    ifcType: "IfcWall",
    name: nodeId,
    positions: new Float32Array(0),
    normals: new Float32Array(0),
    indices: new Uint32Array(0),
    color: [0.5, 0.5, 0.5],
    opacity: 1,
  });
  const merged = mergeAmbdDiffMeshes([mkPart("e-1"), mkPart("e-3")], [mkPart("e-1"), mkPart("e-4")], diff);
  assert.deepEqual(merged.map((p) => p.nodeId), ["e-1", "e-4", "e-3"]);
});
