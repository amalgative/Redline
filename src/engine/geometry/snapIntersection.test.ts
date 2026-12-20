import assert from "node:assert/strict";
import { test } from "node:test";
import { SegmentIndex, segmentIntersection } from "./contentPoints";
import { snapPoint } from "./snap";

test("segmentIntersection finds crossing point and rejects parallel lines", () => {
  const hit = segmentIntersection(
    { a: { x: 0, y: 0 }, b: { x: 100, y: 100 } },
    { a: { x: 0, y: 100 }, b: { x: 100, y: 0 } },
  );
  assert.ok(hit);
  assert.equal(Math.round(hit.x), 50);
  assert.equal(Math.round(hit.y), 50);

  const parallel = segmentIntersection(
    { a: { x: 0, y: 0 }, b: { x: 100, y: 0 } },
    { a: { x: 0, y: 20 }, b: { x: 100, y: 20 } },
  );
  assert.equal(parallel, null);
});

test("snapPoint latches onto vector segment intersections above grid", () => {
  const segs = [
    { a: { x: 10, y: 50 }, b: { x: 90, y: 50 } },
    { a: { x: 50, y: 10 }, b: { x: 50, y: 90 } },
  ];
  const idx = new SegmentIndex(segs);
  const near = idx.near({ x: 52, y: 48 }, 10);
  assert.equal(near.length, 2);

  const snapped = snapPoint(
    { x: 52, y: 48 },
    { grid: true, markup: false, content: true, spacing: 20, tolerance: 8 },
    [],
    [],
    near,
  );
  assert.equal(snapped.snapped, true);
  assert.equal(snapped.kind, "intersection");
  assert.equal(Math.round(snapped.point.x), 50);
  assert.equal(Math.round(snapped.point.y), 50);
});
