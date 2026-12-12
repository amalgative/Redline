/**
 * Model-view camera arithmetic — **headless, and deliberately so.**
 *
 * §H10.2 puts three.js in charge of the canvas. It does not put three.js in
 * charge of *where the camera goes*, and that distinction is what makes this
 * file exist: framing is the part a probe can predict and a unit test can check,
 * and `spec.md` §44.3 asks for it by name — *"the canvas camera target framing
 * calculation (fitting bounding box coordinates)"*.
 *
 * ⚠⚠ **The probe's oracle depends on this being exact.** `probe-model3d.mjs`
 * classifies pixels along a scan line and expects specific bands at specific
 * fractions of the canvas. Those fractions are derived from {@link fitDistance}
 * and {@link halfExtentAtTarget} — so if the framing here is wrong the probe
 * fails with a band in the wrong place, rather than passing on "something was
 * drawn". A renderer that drew a grey box would have no bands at all.
 *
 * ⚠ No `three` import. This is arithmetic on six numbers; importing a renderer
 * to do it would make it untestable under `node --test` for no gain.
 */

/** An axis-aligned box in model space. */
export interface Box3 {
  min: [number, number, number];
  max: [number, number, number];
}

/** The centre of a box. */
export const boxCenter = (b: Box3): [number, number, number] => [
  (b.min[0] + b.max[0]) / 2,
  (b.min[1] + b.max[1]) / 2,
  (b.min[2] + b.max[2]) / 2,
];

/** The box's extent on each axis. */
export const boxSize = (b: Box3): [number, number, number] => [
  b.max[0] - b.min[0],
  b.max[1] - b.min[1],
  b.max[2] - b.min[2],
];

/**
 * The radius of the sphere that contains the box — half its diagonal.
 *
 * ⚠⚠ **The DIAGONAL, not the largest side.** A camera framed on the largest
 * side clips the corners of anything that is not a cube, and clips them *worse
 * as it orbits*, so a model looks correctly framed from the front and cropped
 * from 45°. Framing a sphere is orientation-independent, which is the property
 * an orbiting camera needs.
 */
export function boundingRadius(b: Box3): number {
  const [w, h, d] = boxSize(b);
  return Math.sqrt(w * w + h * h + d * d) / 2;
}

/** A model-view camera pose: where it is, what it looks at, how far the clip planes are. */
export interface CameraFit {
  position: [number, number, number];
  target: [number, number, number];
  near: number;
  far: number;
  /** Distance from `position` to `target`. */
  distance: number;
}

/**
 * How far a perspective camera must stand to fit a sphere of `radius`.
 *
 * `fovDeg` is three.js's VERTICAL field of view. When the viewport is taller
 * than it is wide the horizontal field is the tighter one, so the aspect ratio
 * has to widen the requirement — otherwise a portrait-shaped dock panel crops
 * the model left and right while claiming to have fitted it.
 */
export function fitDistance(radius: number, fovDeg: number, aspect: number): number {
  const vFov = (fovDeg * Math.PI) / 180;
  const vertical = radius / Math.sin(vFov / 2);
  // hFov from vFov and aspect — the standard relation, and the reason a narrow
  // panel pushes the camera back rather than clipping.
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
  const horizontal = radius / Math.sin(hFov / 2);
  return Math.max(vertical, horizontal);
}

/**
 * The half-height, in MODEL units, of what the camera sees at the target plane.
 *
 * This is the inverse of {@link fitDistance} and it is what turns a pixel
 * position into a model coordinate — which is how the probe knows where the
 * bands of its fixture should land. Kept here rather than in the probe so the
 * two cannot disagree silently.
 */
export function halfExtentAtTarget(distance: number, fovDeg: number): number {
  return Math.tan((fovDeg * Math.PI) / 180 / 2) * distance;
}

/**
 * Frame a box from a direction.
 *
 * ⚠ `margin` is a MULTIPLIER on the fitted distance, not padding in pixels: at
 * 1.0 the bounding sphere exactly touches the frustum and every model looks
 * cropped because its sphere is bigger than the model. 1.25 is the default and
 * the probe's expectations are computed from whatever is passed, never from a
 * remembered constant.
 *
 * ⚠⚠ **A DEGENERATE BOX IS NOT AN ERROR.** A flat sheet — every AEC model
 * exported plan-only, and the repo's own `cube.glb` fixture — has zero depth,
 * so the radius is finite but `near` computed as `distance - radius` can still
 * land at or below zero for a thin one. Both planes are clamped positive; a
 * non-positive `near` makes WebGL render NOTHING, which is indistinguishable
 * from a model that failed to load.
 */
export function fitBox(
  box: Box3,
  opts: { fovDeg?: number; aspect?: number; margin?: number; direction?: [number, number, number] } = {},
): CameraFit {
  const fovDeg = opts.fovDeg ?? 45;
  const aspect = opts.aspect && opts.aspect > 0 ? opts.aspect : 1;
  const margin = opts.margin ?? 1.25;
  const dir = normalize(opts.direction ?? [0, 0, 1]);
  const target = boxCenter(box);
  // ⚠ A point (all three extents zero) still needs a camera somewhere. Falling
  // back to 1 keeps the pose finite instead of producing NaN through 0/0.
  const radius = boundingRadius(box) || 1;
  const distance = fitDistance(radius, fovDeg, aspect) * margin;
  return {
    position: [target[0] + dir[0] * distance, target[1] + dir[1] * distance, target[2] + dir[2] * distance],
    target,
    distance,
    near: Math.max(distance - radius * 2, distance / 1000),
    far: distance + radius * 4,
  };
}

/** A camera orbit, in the spherical terms a drag actually changes. */
export interface Orbit {
  /** Azimuth, radians, around +Y. */
  theta: number;
  /** Polar angle from +Y, radians, clamped away from the poles. */
  phi: number;
  distance: number;
}

/**
 * ⚠⚠ **The poles are EXCLUDED, and that is not fussiness.** At `phi` exactly 0
 * or π the view direction is parallel to the camera's up vector, the
 * `lookAt` basis is undefined, and three.js produces a NaN matrix — the model
 * vanishes and does not come back when you drag away. Clamping to a hair inside
 * is the standard fix and it is invisible to the user.
 */
export const PHI_EPSILON = 1e-4;

/** Apply a drag, in pixels, to an orbit. */
export function orbitDrag(o: Orbit, dxPixels: number, dyPixels: number, pixelsPerTurn = 400): Orbit {
  const k = (2 * Math.PI) / pixelsPerTurn;
  return {
    theta: o.theta - dxPixels * k,
    phi: clamp(o.phi - dyPixels * k, PHI_EPSILON, Math.PI - PHI_EPSILON),
    distance: o.distance,
  };
}

/**
 * Apply a wheel notch to an orbit.
 *
 * ⚠ MULTIPLICATIVE, and bounded below by a fraction of the fitted distance. An
 * additive zoom crawls when far away and jumps through the model when close;
 * and an unbounded one reaches zero, at which point every subsequent scroll
 * does nothing because zero times anything is zero.
 */
export function orbitZoom(o: Orbit, deltaY: number, fitted: number): Orbit {
  const factor = Math.exp(deltaY * 0.0015);
  return { ...o, distance: clamp(o.distance * factor, fitted * 0.05, fitted * 20) };
}

/** The camera position an orbit puts you at, around `target`. */
export function orbitPosition(o: Orbit, target: readonly [number, number, number]): [number, number, number] {
  const sinPhi = Math.sin(o.phi);
  return [
    target[0] + o.distance * sinPhi * Math.sin(o.theta),
    target[1] + o.distance * Math.cos(o.phi),
    target[2] + o.distance * sinPhi * Math.cos(o.theta),
  ];
}

/** The orbit that reproduces a {@link CameraFit}'s pose. */
export function orbitOfFit(fit: CameraFit): Orbit {
  const [x, y, z] = [
    fit.position[0] - fit.target[0],
    fit.position[1] - fit.target[1],
    fit.position[2] - fit.target[2],
  ];
  const distance = Math.hypot(x, y, z) || 1;
  return {
    theta: Math.atan2(x, z),
    phi: clamp(Math.acos(clamp(y / distance, -1, 1)), PHI_EPSILON, Math.PI - PHI_EPSILON),
    distance,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function normalize(v: readonly [number, number, number]): [number, number, number] {
  const n = Math.hypot(v[0], v[1], v[2]);
  return n === 0 ? [0, 0, 1] : [v[0] / n, v[1] / n, v[2] / n];
}

/** A canvas's position and size in client (CSS) pixels — a `DOMRect`, minus the DOM. */
export interface ClientRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * A pointer position, in **normalised device coordinates** — what a raycaster
 * wants. `spec.md` §44.2's canvas→tree half starts here.
 *
 * ⚠⚠⚠ **THIS LIVES HERE BECAUSE THE PROBE CANNOT SEE IT GO WRONG.**
 * `fixtures/model-frame.glb` is symmetric about BOTH axes and about its centre,
 * on purpose (`tools/make-glb-fixture.mjs`: a chiral fixture would make every
 * band assertion orientation-dependent). So a ray whose NDC is mirrored in x,
 * in y, or rotated 180° hits a pixel of the SAME COLOUR as the one clicked, and
 * `probe-model3d-pick.mjs` passes on all four sign conventions. ▶ The signs are
 * therefore owned by `camera.test.ts`, headlessly, where an expected value can
 * be written down — the same division of labour `probe-model3d.mjs` records for
 * {@link fitDistance} (the probe converts pixels through the very module the
 * renderer frames with, so an arithmetic error moves both together).
 *
 * ⚠ **`y` is NEGATED and `x` is not.** Client coordinates run down the screen
 * from the top-left; NDC runs UP from the centre. Getting it wrong picks the
 * element vertically opposite the cursor, which on any real model is a
 * different element and on this fixture is the same colour.
 *
 * ⚠ A zero-sized rect — a panel that is hidden, or measured mid-layout —
 * returns `null` rather than `NaN`. A `NaN` ray silently intersects nothing,
 * which reads as "the user clicked empty space" instead of "nothing could be
 * measured".
 */
export function pointerToNdc(
  clientX: number,
  clientY: number,
  rect: ClientRect,
): [number, number] | null {
  if (!(rect.width > 0) || !(rect.height > 0)) return null;
  return [((clientX - rect.left) / rect.width) * 2 - 1, -(((clientY - rect.top) / rect.height) * 2 - 1)];
}
