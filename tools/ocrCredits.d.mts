type Entry = { name: string; libraries?: string[] };
export function libraryKey(file: string): string;
export function uncredited(files: string[], vendored: Entry[]): string[];
export function claimFor(file: string, vendored: Entry[]): { entry: string; claim: string; wildcard: boolean } | null;
export function wildcardMatches(files: string[], vendored: Entry[]): { file: string; entry: string; claim: string }[];
/** Why a .deb/.rpm build must refuse over its bundled libraries' licence texts, or "" to proceed. */
export function packageLicenceRefusal(s: {
  files: string[];
  libNewestMs: number;
  licNewestMs: number;
  libDir: string;
  licDir: string;
}): string;
export function refusal(missing: string[]): string;
export function stagedFiles(dir: string): string[];
export function checkStagedTree(dir: string, vendoredPath: string): { staged: string[]; missing: string[]; wildcards: { file: string; entry: string; claim: string }[] };
