/**
 * Types for `probeRequirement.mjs`.
 *
 * ⚠ It stays plain `.mjs` because `tools/canvas-drive/run-all.mjs` imports it and runs with
 * bare `node`, no loader. This declaration exists only so `probeRequirement.test.ts` can
 * import it under `tsc -p tsconfig.test.json`. Same arrangement as `probeSummary.d.mts`.
 */

/** What a probe's header declares it needs. */
export interface ProbeRequirement {
  /** The name to acknowledge it by (`AMED_PROBES_WITHOUT=<id>`), or "unnamed". */
  id: string;
  why: string;
  host: string | null;
  port: number | null;
  bin: string | null;
}

/** How much of a probe file is its header. */
export const HEADER_BYTES: number;

/** The requirement a probe's source declares, or null. Only the header is read. */
export function parseRequirement(source: string): ProbeRequirement | null;
