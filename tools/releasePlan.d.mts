/**
 * Types for `releasePlan.mjs`.
 *
 * ⚠ It stays plain `.mjs` because `release.mjs` imports it and runs with bare
 * `node`, no loader. This declaration exists only so `releasePlan.test.ts` can
 * import it under `tsc -p tsconfig.test.json`. Same arrangement as
 * `probeSummary.d.mts` and `make-form-fixture.d.mts`.
 */

/** `version.json`'s shape, as far as a release reads it. */
export interface VersionFile {
  version: string;
  channel: string;
  counter?: number;
  releasedOn?: string;
  [key: string]: unknown;
}

export declare const BUMPS: readonly string[];

/** Sortable, for tags and package.json: `0.7.0-beta.1`, `0.7.0-rc.2`, `0.7.0`, `0.7.0-dev`. */
export declare function canonicalOf(x: VersionFile): string;

/** What a human reads, and what the app shows: `0.7.0 B1`, `0.7.0 RC2`, `0.7.0 R`, `0.7.0 D`. */
export declare function displayOf(x: VersionFile): string;

/** The release a bump would cut. Throws an `Error` whose message is the refusal. */
export declare function planRelease(
  v: VersionFile,
  bump: string,
  releaseTags: string[],
  today: string,
): { next: VersionFile; from: string; to: string; toDisplay: string };

/** The line a drafted `## Unreleased` carries until a person has edited it. */
export declare const DRAFT_MARKER: string;

/** Does a changelog's `## Unreleased` section still carry {@link DRAFT_MARKER}? */
/** The release notes in `## Unreleased` — headings, rules and `>` notices excluded. */
export declare function changelogNotes(changelog: string): string;
export declare function unreleasedIsDraft(changelog: string): boolean;

/** The files a release writes; only these are committed. */
export declare const RELEASE_WRITES: readonly string[];

/** Paths changed in a `git status --porcelain -z` output (renames count both paths). */
export declare function porcelainPaths(statusZ: string): string[];

/** What to stage, and what must stop the release commit. */
export declare function releaseStaging(
  statusZ: string,
  allowed?: readonly string[],
): { stage: string[]; unexpected: string[] };

/** The refusal a release makes while any registered fixture is absent, or `null`. */
export declare function missingFixturesRefusal(missing: string[], fixtureDir: string): string | null;

/** Whether this version is released (CHANGELOG heading, display or canonical) and the build date; `dateText` is what `VERSION.full` shows. */
export declare function releaseFacts(
  changelog: string,
  v: { version: string; channel: string; counter?: number; releasedOn: string },
  today: string,
): { isReleased: boolean; builtOn: string; heading: "released" | "marked-unreleased" | "none"; dateText: string };

/** Known updater keys that are not Redline's, by fingerprint. */
export declare const FOREIGN_UPDATER_KEYS: Record<string, string>;
/** Why a release is refused over its updater key/config, or `null`. */
export declare function updaterKeyRefusal(
  conf: { bundle?: { createUpdaterArtifacts?: unknown }; plugins?: { updater?: { pubkey?: string; endpoints?: string[] } } },
  fingerprint: (s: string) => string,
): string | null;

/** Today's date on the machine doing the work, `YYYY-MM-DD` (not UTC). */
export declare function localDate(d?: Date): string;
export declare function feedsFor(channel: string): string[];
export declare function endpointForChannel(endpoint: string, channel: string): string;
export declare function buildPredatesRelease(builtOn: string, releasedOn: string): boolean;
export declare const STUDIO_TIME_ZONE: string;
export declare function expiryRefusal(v: Record<string, unknown>): string;

/** One census key's movement between two `surface.json`s. */
export interface SurfaceSection {
  key: string;
  added: string[];
  removed: string[];
  changed: { id: string; from: unknown; to: unknown }[];
}
/** What moved between two censuses; `removals` counts removed ids across every key. */
export declare function surfaceDiff(before: unknown, after: unknown): { sections: SurfaceSection[]; removals: number };
/** The report `release.mjs` prints — every id, removals first. */
export declare function surfaceReport(diff: { sections: SurfaceSection[]; removals: number }, since: string): string;
/** The notes under `## Unreleased` ▸ `### Removed`, or `""`. */
export declare function unreleasedRemovedNotes(changelog: string): string;
/** Why a release is refused over a surface removal the changelog does not mention, or `""`. */
export declare function surfaceRemovalRefusal(diff: { sections: SurfaceSection[]; removals: number }, changelog: string): string;
