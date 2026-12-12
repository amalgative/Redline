/**
 * Types for `make-glb-fixture.mjs`.
 *
 * ⚠ The generator stays plain `.mjs` so it runs with bare `node` and no loader —
 * `fixtures/model-frame.glb` and `fixtures/model3d.pdf` have to be regenerable in
 * a clone that has not installed `tsx`. This declaration exists only so
 * `glbFixture.test.ts` can import it under `tsc -p tsconfig.test.json`. Same
 * arrangement as `make-form-fixture.d.mts` and `make-multipage-fixture.d.mts`.
 */

/** Outer half-extent of the red frame — the model's bounding box is ±this. */
export const FRAME_OUTER: number;
/** Inner half-extent of the red frame: where the hole starts. */
export const FRAME_INNER: number;
/** Half-extent of the blue marker, which sits inside the hole. */
export const MARKER_HALF: number;

/** The GLB bytes, exactly as `fixtures/model-frame.glb` holds them. */
export const GLB_BYTES: Uint8Array;
/** The PDF bytes, exactly as `fixtures/model3d.pdf` holds them. */
export const PDF_BYTES: Uint8Array;
/** The U3D payload the honest-degrade half must retain byte-identically. */
export const U3D_BYTES: Uint8Array;

/** The glTF JSON document, for a test that wants the intent and not the bytes. */
export const GLTF_DOC: {
  asset: { version: string; generator: string };
  extensionsRequired: string[];
  nodes: { name: string; mesh?: number; children?: number[]; extras?: Record<string, unknown> }[];
  meshes: { name: string }[];
  materials: {
    name: string;
    pbrMetallicRoughness: { baseColorFactor: number[] };
    extensions?: Record<string, unknown>;
  }[];
  [key: string]: unknown;
};

/**
 * Everything the generator claims about what it built, as a list of problems.
 * Empty means the fixture is what the tool says it is.
 */
export function checkFixture(): string[];
