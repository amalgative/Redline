import { test } from "node:test";
import assert from "node:assert/strict";
import { projectSectionCutTo2D, resolveSectionCutElevation } from "./sectionProjection.ts";
import { DEFAULT_SECTION_STATE } from "./section.ts";
import type { IfcMeshPart } from "./ifcGeometry.ts";

function makeBoxPart(): IfcMeshPart {
  // Axis-aligned prism [0..10, 0..4, -5..0] in Three.js coordinates (plan footprint [0..10] x [0..5] in (x, -z))
  const positions = new Float32Array([
    0, 0, 0,   10, 0, 0,   10, 4, 0,   0, 4, 0,
    0, 0, -5,  10, 0, -5,  10, 4, -5,  0, 4, -5,
  ]);
  const normals = new Float32Array(positions.length);
  const indices = new Uint32Array([
    0, 1, 2, 0, 2, 3, // front
    5, 4, 7, 5, 7, 6, // back
    4, 0, 3, 4, 3, 7, // left
    1, 5, 6, 1, 6, 2, // right
  ]);
  return {
    nodeId: "wall-1",
    ifcType: "IfcWall",
    name: "Core Wall W1",
    positions,
    normals,
    indices,
    color: [0.85, 0.2, 0.2],
    opacity: 1,
  };
}

test("projectSectionCutTo2D slices horizontal section plane into fitted 2D LineMarkups", () => {
  const part = makeBoxPart();
  const res = projectSectionCutTo2D({
    parts: [part],
    box: { min: [0, 0, -5], max: [10, 4, 0] },
    section: { ...DEFAULT_SECTION_STATE, yEnabled: true, yPct: 50 },
    page: 0,
    pageSize: { width: 612, height: 792 },
    layerId: null,
    author: "Reviewer",
  });

  assert.equal(res.cutElevation, 2);
  assert.equal(res.elementsCount, 1);
  assert.ok(res.segmentsCount >= 4);
  for (const m of res.markups) {
    assert.equal(m.type, "line");
    assert.match(m.subject, /Section Cut/);
    if (m.type === "line") {
      assert.ok(m.x1 >= 47.9 && m.x1 <= 612 - 47.9);
      assert.ok(m.y1 >= 47.9 && m.y1 <= 792 - 47.9);
    }
  }
});

test("projectSectionCutTo2D returns empty result cleanly when cut plane misses geometry", () => {
  const part = makeBoxPart();
  const elev = resolveSectionCutElevation({ min: [0, 0, -5], max: [10, 4, 0] }, DEFAULT_SECTION_STATE);
  assert.equal(elev, 2);

  const missed = projectSectionCutTo2D({
    parts: [part],
    box: { min: [0, 10, -5], max: [10, 14, 0] },
    section: { ...DEFAULT_SECTION_STATE, yEnabled: true, yPct: 50 },
    page: 0,
    pageSize: { width: 612, height: 792 },
    layerId: null,
    author: "Reviewer",
  });
  assert.equal(missed.segmentsCount, 0);
  assert.equal(missed.markups.length, 0);
});

test("projectSectionCutTo2D supports X and Z cut axes and alignToModelBox registration", () => {
  const part = makeBoxPart();
  const box = { min: [0, 0, -10] as [number, number, number], max: [20, 4, 0] as [number, number, number] };

  const xCut = projectSectionCutTo2D({
    parts: [part],
    box,
    section: { ...DEFAULT_SECTION_STATE, xEnabled: true, xPct: 25 },
    axis: "x",
    page: 0,
    pageSize: { width: 612, height: 792 },
    layerId: null,
    author: "Reviewer",
  });
  assert.equal(xCut.axis, "x");
  assert.equal(xCut.cutElevation, 5);
  assert.ok(xCut.segmentsCount >= 2);
  assert.match(xCut.markups[0]!.comments ?? "", /X=5\.00/);

  const zCut = projectSectionCutTo2D({
    parts: [part],
    box,
    section: { ...DEFAULT_SECTION_STATE, zEnabled: true, zPct: 75 },
    axis: "z",
    page: 0,
    pageSize: { width: 612, height: 792 },
    layerId: null,
    author: "Reviewer",
  });
  assert.equal(zCut.axis, "z");
  assert.equal(zCut.cutElevation, -2.5);
  assert.ok(zCut.segmentsCount >= 2);
  assert.match(zCut.markups[0]!.comments ?? "", /Z=-2\.50/);

  const aligned = projectSectionCutTo2D({
    parts: [part],
    box,
    section: { ...DEFAULT_SECTION_STATE, yEnabled: true, yPct: 50 },
    axis: "y",
    alignToModelBox: true,
    page: 0,
    pageSize: { width: 612, height: 792 },
    layerId: null,
    author: "Reviewer",
  });
  const unaligned = projectSectionCutTo2D({
    parts: [part],
    box,
    section: { ...DEFAULT_SECTION_STATE, yEnabled: true, yPct: 50 },
    axis: "y",
    alignToModelBox: false,
    page: 0,
    pageSize: { width: 612, height: 792 },
    layerId: null,
    author: "Reviewer",
  });
  const maxXAligned = Math.max(...aligned.markups.map((m) => (m.type === "line" ? Math.max(m.x1, m.x2) : 0)));
  const maxXUnaligned = Math.max(...unaligned.markups.map((m) => (m.type === "line" ? Math.max(m.x1, m.x2) : 0)));
  assert.ok(maxXAligned < maxXUnaligned - 50, "alignToModelBox should keep part in left half of full model box");
});
