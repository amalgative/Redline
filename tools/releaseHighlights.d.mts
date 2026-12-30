/** Types for `releaseHighlights.mjs`. */

export declare function extractReleaseHighlights(
  changelog: string,
  displayVersion: string,
  opts?: { maxBullets?: number },
): string[];

export declare function buildGithubReleaseNotes(opts: {
  display: string;
  canonical: string;
  repo?: string;
  tag: string;
  changelog?: string;
}): string;

export declare function auditDocsSync(repoRoot: string): {
  display: string;
  canonical: string;
  highlights: string[];
  localDocsOk: boolean;
  supportDocsPresent: boolean;
  reminders: string[];
};
