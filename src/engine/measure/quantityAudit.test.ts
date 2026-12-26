import { test } from "node:test";
import assert from "node:assert/strict";
import { captureQuantitySnapshot, computeQuantityDelta, quantitySnapshotFromAmqty } from "./quantityAudit.ts";
import type { CountMarkup, PolylengthMarkup } from "../scene/markup.ts";
import type { DocCalibration } from "./calibration.ts";

const CAL: DocCalibration = {
  regions: [],
  default: { unit: "foot", scaleX: 1 / 72, scaleY: 1 / 72, isAnisotropic: false, name: "1\" = 12'" },
  pages: {},
};

const makeWall = (id: string, lenPt: number): PolylengthMarkup => ({
  id,
  type: "polylength",
  page: 0,
  layerId: null,
  author: "Est",
  createdAt: 1,
  subject: "Partition Wall",
  strokeColor: "#00a2ff",
  strokeWidth: 2,
  strokeOpacity: 1,
  fillColor: "none",
  fillOpacity: 0,
  lineStyle: "solid",
  closed: false,
  points: [
    { x: 0, y: 0 },
    { x: lenPt, y: 0 },
  ],
});

const makeCount = (id: string): CountMarkup => ({
  id,
  type: "count",
  page: 0,
  layerId: null,
  author: "Est",
  createdAt: 1,
  subject: "Light Fixture",
  strokeColor: "#f59e0b",
  fillColor: "#f59e0b",
  strokeWidth: 1,
  strokeOpacity: 1,
  fillOpacity: 1,
  lineStyle: "solid",
  x: 100,
  y: 100,
  countStyle: "dot",
});

test("captureQuantitySnapshot and computeQuantityDelta report added, increased, and removed takeoffs", () => {
  const baseline = captureQuantitySnapshot({
    label: "Rev 0",
    reason: "slip-sheet",
    markups: [makeWall("w1", 720), makeCount("c1")],
    calibration: CAL,
  });

  const revised = captureQuantitySnapshot({
    label: "Rev 1",
    reason: "manual",
    markups: [makeWall("w1", 1440)],
    calibration: CAL,
  });

  const deltas = computeQuantityDelta(baseline, revised);
  const wallDelta = deltas.find((d) => d.subject === "Partition Wall")!;
  assert.equal(wallDelta.beforeQty, 10);
  assert.equal(wallDelta.afterQty, 20);
  assert.equal(wallDelta.delta, 10);
  assert.equal(wallDelta.pctDelta, 100);
  assert.equal(wallDelta.status, "increased");

  const countDelta = deltas.find((d) => d.subject === "Light Fixture")!;
  assert.equal(countDelta.status, "removed");
  assert.equal(countDelta.delta, -1);
});

test("quantitySnapshotFromAmqty turns a BIM .amqty file into a variance baseline for 2D takeoff", () => {
  const bimBaseline = quantitySnapshotFromAmqty({
    schemaVersion: 1,
    project: { name: "Clinic Wing", number: "26-104" },
    links: [
      { id: "ql-1", name: "Partition Wall", measure: "length", value: 15, unit: "ft", basisText: "3 × IfcWall", elementCount: 3, phase: null },
      { id: "ql-2", name: "Light Fixture", measure: "count", value: 2, unit: "ea", basisText: "", elementCount: 2, phase: null },
    ],
  });
  assert.equal(bimBaseline.phase, "BIM (.amqty)");
  assert.match(bimBaseline.label, /Clinic Wing \(26-104\)/);

  const live2d = captureQuantitySnapshot({
    label: "Live 2D",
    reason: "manual",
    markups: [makeWall("w1", 1440), makeCount("c1")],
    calibration: CAL,
  });

  const deltas = computeQuantityDelta(bimBaseline, live2d);
  const wall = deltas.find((d) => d.subject === "Partition Wall")!;
  assert.equal(wall.beforeQty, 15);
  assert.equal(wall.afterQty, 20);
  assert.equal(wall.delta, 5);
  assert.equal(wall.status, "increased");

  const light = deltas.find((d) => d.subject === "Light Fixture")!;
  assert.equal(light.beforeQty, 2);
  assert.equal(light.afterQty, 1);
  assert.equal(light.delta, -1);
  assert.equal(light.status, "decreased");
});
