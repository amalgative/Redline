export const MANIFEST_PATH: string;
export const OUT_MARKER: string;
export const EXIT: { PASS: number; FAIL: number; REHEARSAL: number };
export const PERSONAL_NAME_HASHES: ReadonlySet<string>;
export const LOGIN_HASHES: ReadonlySet<string>;
export const FORBIDDEN: ReadonlySet<string>;
export const PRIVATE_ACCOUNTS: ReadonlySet<string>;
export const LEGACY_HOST_RE: RegExp;
export const SECRET_PATTERNS: readonly [string, RegExp][];

export function globToRegExp(glob: string): RegExp;
export function patternMatches(pattern: string, path: string): boolean;
export function parseArgs(argv: string[], env?: NodeJS.ProcessEnv): {
  sha: string | null;
  repo: string;
  out: string;
  checksOnly: boolean;
  allowUngated: boolean;
  authorName: string;
  authorEmail: string;
  problems: string[];
};
export function gateRefusal(receipt: unknown, sha: string, opts?: { host?: string }): string | null;
export function manifestProblems(m: any): string[];
export function classifyTopLevel(
  entries: string[],
  manifest: any,
): { unclassified: string[]; both: string[]; stale: string[]; table: any[] };
export function droppedFiles(files: string[], manifest: any): Map<string, { pattern: string; reason: string }>;
export function wordsOf(text: string): string[];
export function wordHits(text: string, hashes: ReadonlySet<string>, cache?: Map<string, boolean>): number[];
export function binaryWordHits(bytes: Uint8Array, hashes: ReadonlySet<string>, cache?: Map<string, boolean>): number;
export function homeSpellings(homeDir: string | undefined): string[];
export function homePathsIn(text: string, placeholders: Set<string>, ownHomes?: string[]): string[];
export function secretFileName(path: string): string | null;
export function scanTree(
  root: string,
  files: string[],
  ctx: any,
): { refusals: { rule: string; path: string; detail: string }[]; notes: string[] };
export function contextFor(tree: string, manifest: any, env?: NodeJS.ProcessEnv): { problems: string[]; ctx: any };
export function outRefusal(out: string, repo: string, env?: NodeJS.ProcessEnv): string | null;
export function cutDayCommands(
  sha: string,
  out: string,
  env?: NodeJS.ProcessEnv,
  author?: { name?: string; email?: string; version?: string },
): string[];
export function main(argv: string[], env?: NodeJS.ProcessEnv): number;
export function summaryText(s: any): string[];
