/**
 * Types for `make-u3d-fixture.mjs`.
 *
 * ⚠ The generator stays plain `.mjs` so it runs with bare `node` and no loader —
 * `fixtures/model-header.u3d` has to be regenerable in a clone that has not
 * installed `tsx`. This declaration exists only so `embed.test.ts` can import it
 * under `tsc -p tsconfig.test.json`. Same arrangement as
 * `make-glb-fixture.d.mts`.
 */

/** ECMA-363 Table 9-8 — the File Header Block's type, `0x00443355`. */
export const FILE_HEADER_BLOCK: number;

/**
 * The bytes, exactly as `fixtures/model-header.u3d` holds them.
 *
 * ⚠ A U3D **file header and nothing else** — no mesh, no modifier chain. It
 * exists so `classifyModel`'s MAGIC path is exercised by a real signature; it is
 * not evidence about what any viewer draws.
 */
export const U3D_HEADER_BYTES: Uint8Array;

/**
 * Everything the generator claims about what it built, as a list of problems.
 * Empty means the fixture is what the tool says it is.
 */
export function checkFixture(): string[];
