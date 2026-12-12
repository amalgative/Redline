import { test } from "node:test";
import assert from "node:assert/strict";
import {
  boundingRadius,
  boxCenter,
  boxSize,
  fitBox,
  fitDistance,
  halfExtentAtTarget,
  orbitDrag,
  orbitOfFit,
  orbitPosition,
  orbitZoom,
  PHI_EPSILON,
  pointerToNdc,
  type Box3,
} from "./camera.ts";

/**
 * The Model view's camera arithmetic — `spec.md` §44.3's *"canvas camera target
 * framing calculation (fitting bounding box coordinates)"*.
 *
 * ⚠⚠ **`probe-model3d.mjs`'s oracle is computed from these functions**, so a
 * wrong fit shows up there as a coloured band in the wrong place rather than as
 * a pass. That is the point of keeping the arithmetic out of the renderer: two
 * instruments, and they can disagree.
 */

const FRAME: Box3 = { min: [-1, -1, 0], max: [1, 1, 0] };

test("a box's centre, size and radius", () => {
  assert.deepEqual(boxCenter({ min: [0, 0, 0], max: [2, 4, 6] }), [1, 2, 3]);
  assert.deepEqual(boxSize({ min: [0, 0, 0], max: [2, 4, 6] }), [2, 4, 6]);
  // ⚠ Half the DIAGONAL, not half the largest side — see the module header.
  assert.equal(boundingRadius({ min: [0, 0, 0], max: [2, 0, 0] }), 1);
  assert.ok(Math.abs(boundingRadius(FRAME) - Math.SQRT2) < 1e-12);
});

test("⚠⚠ the radius uses the DIAGONAL, so an oblong is not clipped at its corners", () => {
  const slab: Box3 = { min: [-3, -1, -1], max: [3, 1, 1] };
  const largestHalfSide = 3;
  assert.ok(
    boundingRadius(slab) > largestHalfSide,
    "framing the largest side would crop the corners, and crop them worse as the camera orbits",
  );
});

test("a NARROWER viewport pushes the camera back — otherwise it crops left and right", () => {
  const square = fitDistance(1, 45, 1);
  const narrow = fitDistance(1, 45, 0.5);
  const wide = fitDistance(1, 45, 2);
  assert.ok(narrow > square, `narrow ${narrow} should exceed square ${square}`);
  // ⚠ A wide panel is NOT closer than a square one: vertical is the binding
  // constraint there, and a "fit" that got closer would crop top and bottom.
  assert.equal(wide, square);
});

test("halfExtentAtTarget inverts fitDistance — the identity the probe's oracle rests on", () => {
  for (const fov of [30, 45, 60]) {
    const d = fitDistance(1, fov, 1);
    assert.ok(
      Math.abs(halfExtentAtTarget(d, fov) - 1 / Math.cos((fov * Math.PI) / 180 / 2)) < 1e-9,
      `fov ${fov}: the visible half-height at the target plane is the radius divided by cos(fov/2)`,
    );
  }
});

test("fitBox centres on the box and stands the given margin back", () => {
  const fit = fitBox(FRAME, { fovDeg: 45, aspect: 1.6, margin: 1.25 });
  assert.deepEqual(fit.target, [0, 0, 0]);
  assert.deepEqual([fit.position[0], fit.position[1]], [0, 0], "the default direction is +Z");
  assert.ok(fit.position[2] > 0);
  assert.ok(
    Math.abs(fit.distance - fitDistance(boundingRadius(FRAME), 45, 1.6) * 1.25) < 1e-9,
    "the distance is not the fit times the margin",
  );
});

test("⚠⚠ a FLAT model keeps a positive near plane — a non-positive one renders NOTHING", () => {
  // The repo's own fixture is flat (z = 0 everywhere), and that is the common
  // case for an exported plan. `distance - radius*2` goes negative for a thin
  // box, and WebGL then draws an empty canvas that looks exactly like a model
  // that failed to load.
  const fit = fitBox(FRAME, { fovDeg: 45, aspect: 1, margin: 1.0 });
  assert.ok(fit.near > 0, `near was ${fit.near}`);
  assert.ok(fit.far > fit.near);
});

test("⚠ a degenerate POINT box still produces a finite pose rather than NaN", () => {
  const fit = fitBox({ min: [5, 5, 5], max: [5, 5, 5] });
  assert.ok(fit.position.every(Number.isFinite), `position ${fit.position}`);
  assert.ok(fit.near > 0 && Number.isFinite(fit.far));
  assert.deepEqual(fit.target, [5, 5, 5]);
});

test("a zero or missing aspect does not divide by zero", () => {
  // A dock panel measures 0 × 0 for one frame while it is being laid out.
  const fit = fitBox(FRAME, { aspect: 0 });
  assert.ok(fit.distance > 0 && Number.isFinite(fit.distance));
});

test("orbitOfFit round-trips a fit into spherical terms and back", () => {
  const fit = fitBox(FRAME, { aspect: 1.6 });
  const o = orbitOfFit(fit);
  const back = orbitPosition(o, fit.target);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(back[i] - fit.position[i]) < 1e-9, `axis ${i}`);
});

test("⚠⚠ a drag can never reach the poles, where lookAt produces a NaN matrix", () => {
  let o = { theta: 0, phi: Math.PI / 2, distance: 5 };
  // Drag far past the top, then far past the bottom.
  o = orbitDrag(o, 0, 100_000);
  assert.ok(o.phi >= PHI_EPSILON, `phi ${o.phi} reached the pole`);
  assert.ok(orbitPosition(o, [0, 0, 0]).every(Number.isFinite));
  o = orbitDrag(o, 0, -100_000);
  assert.ok(o.phi <= Math.PI - PHI_EPSILON, `phi ${o.phi} reached the other pole`);
  assert.ok(orbitPosition(o, [0, 0, 0]).every(Number.isFinite));
});

test("a horizontal drag turns the camera and leaves the distance alone", () => {
  const o = { theta: 0, phi: Math.PI / 2, distance: 5 };
  const turned = orbitDrag(o, 200, 0, 400);
  assert.ok(Math.abs(turned.theta - -Math.PI) < 1e-9, "half the pixels-per-turn should be half a turn");
  assert.equal(turned.distance, 5);
});

test("⚠ zoom is MULTIPLICATIVE and bounded — it never reaches zero and gets stuck", () => {
  const fitted = 10;
  let o = { theta: 0, phi: 1, distance: fitted };
  for (let i = 0; i < 500; i++) o = orbitZoom(o, -100, fitted);
  assert.ok(o.distance >= fitted * 0.05 - 1e-9, `zoomed in to ${o.distance}`);
  assert.ok(o.distance > 0, "distance reached zero — every further scroll would do nothing");
  for (let i = 0; i < 500; i++) o = orbitZoom(o, 100, fitted);
  assert.ok(o.distance <= fitted * 20 + 1e-9, `zoomed out to ${o.distance}`);
});

test("⚠ the control — zoom actually MOVES before it clamps", () => {
  // Without this, the clamp assertions above would pass over a zoom that does
  // nothing at all.
  const o = { theta: 0, phi: 1, distance: 10 };
  assert.ok(orbitZoom(o, -100, 10).distance < 10);
  assert.ok(orbitZoom(o, 100, 10).distance > 10);
});

/* ── §44.2's pointer → NDC, and it is here because the PROBE CANNOT SEE IT ──
 *
 * ⚠⚠⚠ `fixtures/model-frame.glb` is symmetric about both axes and about its
 * centre, deliberately (`tools/make-glb-fixture.mjs`). So a raycast whose NDC
 * is mirrored in x, mirrored in y, or rotated 180° lands on a pixel of the SAME
 * COLOUR as the one clicked, and `probe-model3d-pick.mjs` passes on every one
 * of the four sign conventions. These are the tests that do not.
 *
 * ▶ Same division of labour `probe-model3d.mjs` already records for the framing
 * arithmetic: the probe owns "it rendered and the right ROW lit up", this file
 * owns the numbers.
 */

const RECT = { left: 40, top: 100, width: 200, height: 100 };

/**
 * Compare an NDC pair axis by axis.
 *
 * ⚠⚠ NOT `deepEqual`, and NOT `assert.equal` either. `pointerToNdc(140, 150,
 * RECT)` returns `[0, -0]` — the negation of an exact zero — and under
 * `assert/strict` BOTH of those use `Object.is`, which reports `-0` and `0` as
 * different values. They are the same NDC and every raycaster agrees; adding a
 * `|| 0` to production code to satisfy a comparison operator would be the tail
 * wagging the dog.
 *
 * ⚠ `===` is the operator that gets this right in BOTH directions: `-0 === 0`
 * is true, and `NaN === NaN` is FALSE — so a NaN still fails here, which
 * `Object.is` would have passed.
 */
function ndcIs(got: [number, number] | null, want: [number, number], what: string): void {
  assert.ok(got, `${what} — got null`);
  assert.ok(got[0] === want[0], `${what} — x: got ${got[0]}, want ${want[0]}`);
  assert.ok(got[1] === want[1], `${what} — y: got ${got[1]}, want ${want[1]}`);
}

test("§44.2 — the centre of the canvas is the ORIGIN of NDC", () => {
  ndcIs(pointerToNdc(140, 150, RECT), [0, 0], "the exact centre");
});

test("⚠⚠ §44.2 — y is NEGATED and x is not: the four corners, named", () => {
  /* Client coordinates run DOWN from the top-left; NDC runs UP from the centre.
     A probe on a symmetric fixture cannot tell these four apart — writing them
     down is the only thing that can. */
  ndcIs(pointerToNdc(40, 100, RECT), [-1, 1], "top-LEFT is (-1, +1)");
  ndcIs(pointerToNdc(240, 100, RECT), [1, 1], "top-RIGHT is (+1, +1)");
  ndcIs(pointerToNdc(40, 200, RECT), [-1, -1], "bottom-LEFT is (-1, -1)");
  ndcIs(pointerToNdc(240, 200, RECT), [1, -1], "bottom-RIGHT is (+1, -1)");
});

test("⚠ §44.2 — the rect's OFFSET is subtracted, not ignored", () => {
  /* A panel is never at the window's origin, so forgetting `left`/`top` is the
     likeliest error of all — and it is the one error the probe DOES catch,
     because it moves the ray far enough to change colour. Pinned anyway. */
  const moved = { left: 640, top: 500, width: 200, height: 100 };
  ndcIs(pointerToNdc(740, 550, moved), [0, 0], "the same point, relative to a moved rect");
  const out = pointerToNdc(140, 150, moved);
  assert.ok(out, "a point outside the rect still projects");
  assert.ok(out[0] < -1 && out[1] > 1, `a point outside the rect reads outside NDC — got (${out[0]}, ${out[1]})`);
});

test("⚠ §44.2 — the x and y scales are INDEPENDENT on a non-square canvas", () => {
  /* RECT is 200 × 100. A quarter of the way across is not a quarter of the way
     down, and a single shared divisor would make them the same number. */
  ndcIs(pointerToNdc(90, 150, RECT), [-0.5, 0], "half-left is x = -0.5");
  ndcIs(pointerToNdc(140, 125, RECT), [0, 0.5], "a quarter down is y = +0.5");
});

test("⚠⚠ §44.2 — a zero-sized rect is NULL, never NaN", () => {
  /* A NaN ray intersects nothing, which reads as "the user clicked empty
     space" — the wrong sentence about a panel that could not be measured. */
  assert.equal(pointerToNdc(10, 10, { left: 0, top: 0, width: 0, height: 100 }), null);
  assert.equal(pointerToNdc(10, 10, { left: 0, top: 0, width: 100, height: 0 }), null);
  assert.equal(pointerToNdc(10, 10, { left: 0, top: 0, width: 0, height: 0 }), null);
  /* The control: the same call on a measurable rect is not null, so the three
     above are answering about the SIZE and not about the point. */
  assert.notEqual(pointerToNdc(10, 10, { left: 0, top: 0, width: 100, height: 100 }), null);
});
