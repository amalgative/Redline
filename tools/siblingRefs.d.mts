export interface SiblingState {
  name: string;
  repo: string;
  originMain: string | null;
  fetchedAt: string | null;
  /** true/false after an attempted fetch; null when asked not to fetch. */
  fetched: boolean | null;
  /** Other directories that are worktrees of this same clone — named, not compared. */
  worktrees?: string[];
}
export function siblingReadingTests(root: string): string[];
export function recheckSiblingTests(root: string): import("./gateVerdict.mjs").SiblingRecheck;
export function readSiblings(root: string, opts?: { fetch?: boolean }): SiblingState[];
