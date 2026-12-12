/**
 * Types for `make-plotted-text-fixture.mjs`.
 *
 * ⚠ The generator stays plain `.mjs` so it runs with bare `node` (and the probe
 * imports it the same way). This declaration exists only so
 * `plottedTextFixture.test.ts` can import it under `tsc -p tsconfig.test.json`.
 */
export interface PlottedRun {
  str: string;
  x: number;
  y: number;
  size: number;
  bold: boolean;
}
/** ARCH D, landscape. */
export const SHEET: { width: number; height: number };
/** The notes heading a probe drags over. */
export const TARGET: PlottedRun;
/** The title-block run the defect marked instead. */
export const DECOY: PlottedRun;
/** Every run, in content-stream (= text-layer DOM) order. */
export function runs(): PlottedRun[];
/** Build the bytes. Deterministic. */
export function buildPlottedText(): Promise<Uint8Array>;
