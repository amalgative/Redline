/**
 * Types for `make-form-fixture.mjs`.
 *
 * ⚠ The generator stays plain `.mjs` so it runs with bare `node` and no loader —
 * it is a one-command tool, and `fixtures/form-fields.pdf` has to be regenerable
 * in a clone that has not installed `tsx`. This declaration exists only so
 * `formFixture.test.ts` can import it under `tsc -p tsconfig.test.json`, which
 * type-checks test files and everything they reach. Same arrangement as
 * `make-multipage-fixture.d.mts`.
 */

/** One field in the generated form. */
export interface FormFixtureField {
  /** The field's `/T` name. */
  name: string;
  /** The `/V` value a test looks for in the output. */
  value: string;
  /** Widget rectangle, PDF user space — bottom-left corner plus size. */
  x: number;
  y: number;
  w: number;
  h: number;
  /**
   * Where the value lives:
   * `merged` — on the widget itself (field and annotation are one object);
   * `parent` — on a separate field object with a single widget kid;
   * `shared` — on a field object with TWO widget kids.
   */
  kind: "merged" | "parent" | "shared";
  /** The second widget's position, for `shared`. */
  second?: { x: number; y: number };
}

/**
 * What the fixture contains, so a test asserts against the intent rather than
 * against coordinates copied out of the generator.
 */
export const FIELDS: readonly FormFixtureField[];

/**
 * Build the fixture's bytes. Deterministic: two calls return identical output,
 * and `formFixture.test.ts` compares this against the committed file byte for
 * byte.
 */
export function buildFormFixture(): Promise<Uint8Array>;
