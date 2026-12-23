import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SECTION_STATE,
  applySectionPreset,
  formatBoxDimensions,
  formatDistance3D,
  formatSectionCutCoord,
  measurePoints3D,
  orthoFrustumForDistance,
  sanitizeModel3DState,
  sectionBoxPlanes,
  sectionPlaneConstant,
} from "./section.ts";

test("sectionPlaneConstant maps [0, 100] percentages linearly across [min, max] with 100% epsilon", () => {
  assert.equal(sectionPlaneConstant(-5, 5, 0), -5);
  assert.equal(sectionPlaneConstant(-5, 5, 50), 0);
  assert.ok(sectionPlaneConstant(-5, 5, 100) > 5);
  assert.equal(sectionPlaneConstant(-5, 5, -20), -5);
  assert.equal(DEFAULT_SECTION_STATE.xPct, 100);
});

test("formatBoxDimensions formats width x height x depth cleanly", () => {
  assert.equal(
    formatBoxDimensions({ min: [0, -1, 2], max: [10, 5.5, 6.25] }),
    "10.00 × 6.50 × 4.25",
  );
  assert.equal(
    formatBoxDimensions({ min: [0, 0, 0], max: [0, 0, 0] }),
    "0.00 × 0.00 × 0.00",
  );
});

test("orthoFrustumForDistance scales orthographic extent proportionally to aspect & FOV distance", () => {
  const f = orthoFrustumForDistance(10, 45, 2);
  assert.ok(f.top > 0 && f.bottom === -f.top);
  assert.ok(Math.abs(f.right / f.top - 2) < 1e-9);
  assert.equal(f.left, -f.right);
});

test("measurePoints3D and formatDistance3D compute accurate 3D distance and deltas", () => {
  const m = measurePoints3D([1, 2, 3], [4, 6, 3]);
  assert.equal(m.distance, 5);
  assert.equal(m.dx, 3);
  assert.equal(m.dy, 4);
  assert.equal(m.dz, 0);
  assert.match(formatDistance3D(m), /5\.000/);
});

test("sanitizeModel3DState validates viewpoints, section cuts, and drops empty or invalid entries", () => {
  const valid = sanitizeModel3DState({
    "building.glb": {
      viewpoints: [
        {
          id: "v1",
          name: "Lobby",
          orbit: { theta: 0.5, phi: 1.1, distance: 12 },
          target: [1, 2, 3],
          projection: "orthographic",
          section: { xEnabled: true, xPct: 40, yEnabled: false, yPct: 100, zEnabled: false, zPct: 100 },
        },
        { id: "bad", name: "Broken", orbit: { theta: 0, phi: 1, distance: -5 }, target: [0, 0, 0] },
      ],
      section: { xEnabled: true, xPct: 40, yEnabled: false, yPct: 100, zEnabled: false, zPct: 100 },
      projection: "orthographic",
      sheetLinks: [
        { id: "sl-1", label: "Level 1 Wall", page: 2, sheetLabel: "A-101", nodeId: "node:1" },
        { id: "sl-bad", label: "Bad", page: -1 },
      ],
      pins: [
        {
          id: "pin-1",
          title: "Duct Clash",
          status: "open",
          pos: [1.5, 2.75, -0.5],
          elementId: "ifc:99",
          elementName: "Supply Duct #99",
          linkedMarkupId: "m-1",
          linkedPage: 1,
          createdAt: 1700000000,
          author: "Reviewer",
        },
        { id: "pin-bad", title: "", status: "open", pos: [0, 0, 0], createdAt: 1 },
      ],
      clashStatuses: {
        "c-1": "approved",
        "c-2": "resolved",
        "c-bad": "invalid" as unknown as "open",
      },
    },
    "empty.glb": {
      viewpoints: [],
      section: { ...DEFAULT_SECTION_STATE },
      projection: "perspective",
    },
  });
  assert.ok(valid && valid["building.glb"]);
  assert.equal(valid!["building.glb"].viewpoints.length, 1);
  assert.equal(valid!["building.glb"].projection, "orthographic");
  assert.equal(valid!["building.glb"].section.xPct, 40);
  assert.equal(valid!["building.glb"].sheetLinks?.length, 1);
  assert.equal(valid!["building.glb"].sheetLinks?.[0]?.sheetLabel, "A-101");
  assert.equal(valid!["building.glb"].pins?.length, 1);
  assert.equal(valid!["building.glb"].pins?.[0]?.title, "Duct Clash");
  assert.deepEqual(valid!["building.glb"].pins?.[0]?.pos, [1.5, 2.75, -0.5]);
  assert.deepEqual(valid!["building.glb"].clashStatuses, { "c-1": "approved", "c-2": "resolved" });
  assert.match(formatDistance3D(measurePoints3D([0, 0, 0], [3, 4, 0]), "m"), /5\.000 m/);
  assert.equal(valid!["empty.glb"], undefined);
  assert.equal(sanitizeModel3DState(null), undefined);
});

test("sectionBoxPlanes computes 6-plane Section Box bounds alongside single-axis cuts", () => {
  const box = { min: [0, 0, 0] as [number, number, number], max: [10, 20, 30] as [number, number, number] };
  const planes = sectionBoxPlanes(box, {
    ...DEFAULT_SECTION_STATE,
    boxEnabled: true,
    minXPct: 20,
    maxXPct: 80,
    minYPct: 0,
    maxYPct: 50,
    minZPct: 10,
    maxZPct: 90,
  });
  assert.equal(planes.length, 5); // minX, maxX, maxY, minZ, maxZ (minY is 0 so omitted)
});

test("sanitizeModel3DState preserves valid pin comments and strips malformed ones", () => {
  const valid = sanitizeModel3DState({
    "coord.ambd": {
      viewpoints: [],
      section: { ...DEFAULT_SECTION_STATE },
      projection: "perspective",
      pins: [
        {
          id: "pin-c",
          title: "Sleeve check",
          status: "open",
          pos: [0, 1, 2],
          createdAt: 1000,
          comments: [
            { id: "c1", author: "Alice", date: "2026-12-18T00:00:00Z", text: "Confirmed size" },
            { id: "c-bad", author: "Bob", text: "   " },
          ],
        },
      ],
    },
  });
  const comments = valid?.["coord.ambd"]?.pins?.[0]?.comments;
  assert.equal(comments?.length, 1);
  assert.equal(comments?.[0]?.author, "Alice");
  assert.equal(comments?.[0]?.text, "Confirmed size");
});

test("section presets, flip flags, and real-world coordinate readout behave predictably", () => {
  const plan = applySectionPreset("plan", { storeyRatio: 0.35 });
  assert.equal(plan.section.yEnabled, true);
  assert.equal(plan.section.yPct, 35);
  assert.equal(plan.view, "top");

  const ns = applySectionPreset("ns");
  assert.equal(ns.section.xEnabled, true);
  assert.equal(ns.view, "right");

  const ew = applySectionPreset("ew");
  assert.equal(ew.section.zEnabled, true);
  assert.equal(ew.view, "front");

  const cut = applySectionPreset("cutaway");
  assert.equal(cut.section.xEnabled && cut.section.yEnabled && cut.section.zEnabled, true);
  assert.equal(cut.view, "iso");

  const reset = applySectionPreset("reset");
  assert.deepEqual(reset.section, DEFAULT_SECTION_STATE);

  const box = { min: [0, 0, 0] as [number, number, number], max: [10, 20, 30] as [number, number, number] };
  const normal = sectionBoxPlanes(box, { ...DEFAULT_SECTION_STATE, xEnabled: true, xPct: 50 });
  const flipped = sectionBoxPlanes(box, { ...DEFAULT_SECTION_STATE, xEnabled: true, xPct: 50, xFlip: true });
  assert.deepEqual(normal[0]!.normal, [-1, 0, 0]);
  assert.deepEqual(flipped[0]!.normal, [1, 0, 0]);
  assert.equal(flipped[0]!.constant, -normal[0]!.constant);

  assert.equal(formatSectionCutCoord(50, 0, 12, "m"), "6.00 m");
});
