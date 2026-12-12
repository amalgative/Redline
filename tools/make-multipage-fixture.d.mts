/**
 * Types for `make-multipage-fixture.mjs`.
 *
 * ⚠ The generator stays plain `.mjs` so it runs with bare `node` and no
 * loader — it is a one-command tool, and `fixtures/multipage.pdf` has to be
 * regenerable in a clone that has not installed `tsx`. This declaration exists
 * only so `multipageFixture.test.ts` can import it under
 * `tsc -p tsconfig.test.json`, which type-checks test files and everything they
 * reach.
 */

/** How many sheets the default (Letter) fixture contains. */
export const PAGE_COUNT: number;

/** Size and depth of the LARGE-FORMAT fixture, `fixtures/multipage-archd.pdf`. */
export const ARCHD: { width: number; height: number; pageCount: number };

/** The saturated per-page hue a probe uses to tell one sheet from another. */
export function pageColor(i: number, total?: number): { r: number; g: number; b: number };

/**
 * Build a fixture's bytes. Deterministic: two calls with the same options return
 * identical output.
 *
 * ⚠ The defaults are the ORIGINAL Letter/16 fixture exactly —
 * `multipageFixture.test.ts` compares `buildMultipage()` against the committed
 * file byte for byte, so the options added for the large-format sheet must not
 * move the default output.
 */
export function buildMultipage(opts?: {
  width?: number;
  height?: number;
  pageCount?: number;
}): Promise<Uint8Array>;
