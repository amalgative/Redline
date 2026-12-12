/**
 * Types for `door-census.mjs`, so `doorCensus.test.ts` can import the TOOL
 * itself rather than re-implementing its scan.
 *
 * ⚠ A hand-written `.d.ts` beside a `.mjs` is unusual here, and it is the
 * smaller of two evils: the alternative is a test carrying its own copy of the
 * logic, which could agree with itself while both drifted from what the tool
 * reports to a human.
 */
export interface DoorCensusOrphan {
  name: string;
  home: string;
  kind: "function" | "arrow" | "value" | "store method";
  inTest: number;
  hook?: string;
}
export interface DoorCensusResult {
  scanned: number;
  orphans: DoorCensusOrphan[];
}
export declare const census: () => DoorCensusResult;

/**
 * The enumerated test-only exemptions, copied out.
 *
 * ⚠ Exposed so `doorCensus.test.ts` can prove each row still names a real
 * export. An exemption is the one thing in the census that hides a defect
 * permanently, so a dead row must fail rather than linger.
 */
export function allowExact(): { name: string; home: string; why: string }[];
