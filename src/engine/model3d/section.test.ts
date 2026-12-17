import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SECTION_STATE,
  formatBoxDimensions,
  formatDistance3D,
  measurePoints3D,
  orthoFrustumForDistance,
  sanitizeModel3DState,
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
  assert.equal(valid!["empty.glb"], undefined);
  assert.equal(sanitizeModel3DState(null), undefined);
});
