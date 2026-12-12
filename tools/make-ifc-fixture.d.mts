/**
 * Types for `make-ifc-fixture.mjs`.
 *
 * ⚠ The generator stays plain `.mjs` so it runs with bare `node` and no loader —
 * `fixtures/model-building.ifc` has to be regenerable in a clone that has not
 * installed `tsx`. This declaration exists only so `ifc.test.ts` can import it
 * under `tsc -p tsconfig.test.json`. Same arrangement as
 * `make-glb-fixture.d.mts` and `make-form-fixture.d.mts`.
 */

/** The fixture text, exactly as `fixtures/model-building.ifc` holds it. */
export const IFC_TEXT: string;
/** The fixture bytes, exactly as `fixtures/model-building.ifc` holds them. */
export const IFC_BYTES: Uint8Array;

/**
 * The tree the parser is expected to produce, as `[depth, label]` in
 * depth-first order.
 *
 * ⚠ Exported so the test asserts against the generator's INTENT rather than
 * against a string copied out of a passing run — a snapshot taken from the code
 * under test proves only that it is deterministic.
 */
export const EXPECTED_TREE: [number, string][];

/**
 * Everything the generator claims about what it built, as a list of problems.
 * Empty means the fixture is what the tool says it is.
 */
export function checkFixture(): string[];
