/**
 * Types for `probeSummary.mjs`.
 *
 * ⚠ It stays plain `.mjs` because `doc-counts.mjs` imports it and runs with bare
 * `node`, no loader. This declaration exists only so `probeSummary.test.ts` can
 * import it under `tsc -p tsconfig.test.json`, which type-checks test files and
 * everything they reach. Same arrangement as `make-form-fixture.d.mts`.
 */

/** One probe run, as `run-all.mjs`'s summary line describes it. */
export interface ProbeSummary {
  passed: number;
  total: number;
  /** Probes that COULD NOT START — playwright missing, no dev server. Not failures, and not passes. */
  skipped: number;
  /** Derived, never remembered: 0 only when everything ran AND everything passed. */
  exit: 0 | 1;
}

/** One measurement, as the `NEXT_SESSION.md` row records it. */
export interface ProbeRecord {
  passed: number;
  total: number;
  exit: number;
  /** `YYYY-MM-DD`, from the log's own mtime. */
  date: string;
  /** The short commit the run measured, so the row names the object beside the number. */
  sha: string;
}

/** Parse `run-all.mjs`'s summary line. `null` when it is absent — an incomplete run. */
export function parseProbeSummary(text: string): ProbeSummary | null;

/** The row's body, without the leading `| full probe suite | ` or the trailing `|`. */
export function renderProbeBody(rec: ProbeRecord, staleClause: string): string;

/** Read a previously rendered measurement back out. `null` when the row is not in that form. */
export function readProbeRow(doc: string): ProbeRecord | null;

/** How far the app has moved since the run. `null` commits = the sha is unreachable, NOT zero drift. */
export function stalenessSentence(commits: number | null): string;
